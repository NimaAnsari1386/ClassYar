const WebSocket = require("ws");
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 8080;
const PUBLIC = __dirname;
const TEACHER_USERNAME = process.env.TEACHER_USERNAME;
const TEACHER_PASSWORD = process.env.TEACHER_PASSWORD;

const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent((req.url || "/").split("?")[0]);
  const filename = path.basename(pathname);

  if (filename !== "index.html" || (pathname !== "/" && pathname !== "/index.html")) {
    res.writeHead(404);
    return res.end("Not found");
  }

  const file = path.join(PUBLIC, "index.html");

  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end("Not found");
    }

    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8"
    });
    res.end(data);
  });
});

const wss = new WebSocket.Server({ server });
const rooms = new Map();

// تاریخچه در حافظهٔ سرور نگه داشته می‌شود؛ حداکثر ۱۰۰ پیام برای هر کلاس.
const chatHistory = new Map();
const MAX_HISTORY = 100;

const send = (ws, data) => {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
};

const roomPeers = room => [...(rooms.get(room)?.values() || [])];

function broadcast(room, data, except = null) {
  for (const p of roomPeers(room)) {
    if (p !== except) send(p, data);
  }
}

function removePeer(ws) {
  if (!ws.room) return;

  const room = ws.room;
  const peers = rooms.get(room);

  if (peers) {
    peers.delete(ws.id);
    broadcast(room, { type: "peer-left", id: ws.id });

    if (peers.size === 0) {
      rooms.delete(room);
    }
  }

  ws.room = null;
}

wss.on("connection", ws => {
  ws.id = Math.random().toString(36).slice(2, 12);
  ws.authenticatedTeacher = false;

  ws.on("message", raw => {
    let m;

    try {
      m = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (m.type === "teacher_login") {
      const configured = Boolean(TEACHER_USERNAME && TEACHER_PASSWORD);
      const ok =
        configured &&
        String(m.username || "") === TEACHER_USERNAME &&
        String(m.password || "") === TEACHER_PASSWORD;

      ws.authenticatedTeacher = ok;

      send(ws, {
        type: "teacher_login_result",
        ok,
        message: ok
          ? "ورود تأیید شد."
          : !configured
            ? "نام کاربری و رمز استاد در تنظیمات Render تنظیم نشده است."
            : "نام کاربری یا رمز عبور اشتباه است."
      });

      return;
    }

    if (m.type === "join") {
      // اگر همین اتصال قبلاً در اتاق دیگری بوده، ابتدا آن را خارج کن.
      removePeer(ws);

      const room = String(m.room || "daneshgah-1").slice(0, 60);
      const name = String(m.name || "دانشجو").trim().slice(0, 40) || "دانشجو";
      const role =
        m.role === "teacher" && ws.authenticatedTeacher
          ? "teacher"
          : "student";

      ws.room = room;
      ws.name = name;
      ws.role = role;
      ws.allowed = role === "teacher";

      if (!rooms.has(room)) rooms.set(room, new Map());

      const peers = rooms.get(room);
      const existing = [...peers.values()].map(p => ({
        id: p.id,
        name: p.name,
        role: p.role,
        allowed: !!p.allowed
      }));

      peers.set(ws.id, ws);

      send(ws, {
        type: "joined",
        id: ws.id,
        room,
        role,
        peers: existing
      });

      // ارسال تاریخچه به کسی که وارد کلاس می‌شود.
      send(ws, {
        type: "chat-history",
        messages: chatHistory.get(room) || []
      });

      broadcast(
        room,
        {
          type: "peer-joined",
          peer: {
            id: ws.id,
            name,
            role,
            allowed: ws.allowed
          }
        },
        ws
      );

      return;
    }

    if (!ws.room) return;

    const peers = rooms.get(ws.room);
    if (!peers) return;

    if (m.type === "request-mic" || m.type === "request_mic") {
      if (ws.role !== "student") return;

      const teacher = roomPeers(ws.room).find(p => p.role === "teacher");

      if (teacher) {
        send(teacher, {
          type: "mic-request",
          peer: { id: ws.id, name: ws.name }
        });
      } else {
        send(ws, {
          type: "notice",
          message: "استاد هنوز وارد کلاس نشده است."
        });
      }

      return;
    }

    if (m.type === "mic-decision") {
      if (ws.role !== "teacher") return;

      const target = peers.get(String(m.to || ""));
      if (!target || target.role !== "student") return;

      target.allowed = !!m.allowed;

      send(target, {
        type: "mic-decision",
        allowed: target.allowed
      });

      send(ws, {
        type: "mic-decision",
        to: target.id,
        allowed: target.allowed
      });

      broadcast(ws.room, {
        type: "peer-updated",
        peer: {
          id: target.id,
          name: target.name,
          role: target.role,
          allowed: target.allowed
        }
      });

      return;
    }

    if (m.type === "chat") {
      const text = String(m.text || "").trim().slice(0, 500);
      if (!text) return;

      const message = {
        name: ws.name || "مهمان",
        text,
        time: Date.now()
      };

      if (!chatHistory.has(ws.room)) {
        chatHistory.set(ws.room, []);
      }

      const history = chatHistory.get(ws.room);
      history.push(message);

      if (history.length > MAX_HISTORY) {
        history.splice(0, history.length - MAX_HISTORY);
      }

      // فرستنده پیام را در صفحه خودش نمایش می‌دهد؛ پیام برای دیگران پخش می‌شود.
      broadcast(ws.room, {
        type: "chat",
        ...message
      }, ws);

      return;
    }

    if (["offer", "answer", "candidate"].includes(m.type)) {
      const target = peers.get(String(m.to || ""));
      if (!target) return;

      send(target, {
        ...m,
        from: ws.id
      });
    }
  });

  ws.on("close", () => removePeer(ws));
  ws.on("error", () => removePeer(ws));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`ClassYar running on port ${PORT}`);
});
