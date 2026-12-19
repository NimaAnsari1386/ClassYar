const WebSocket = require("ws");
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 8080;
const server = http.createServer((req, res) => {
  const file = req.url === "/" ? "/index.html" : decodeURIComponent(req.url.split("?")[0]);
  const full = path.join(__dirname, file);
  if (!full.startsWith(__dirname + path.sep) && full !== dirname__) { res.writeHead(403); return res.end("Forbidden"); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    const ext = path.extname(full);
    res.writeHead(200, {"Content-Type": ext === ".html" ? "text/html; charset=utf-8" : "application/octet-stream"});
    res.end(data);
  });
});
const wss = new WebSocket.Server({server});
const rooms = new Map();
const send = (ws, data) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); };
function peersIn(room) { return [...(rooms.get(room)?.values() || [])]; }
wss.on("connection", ws => {
  ws.id = Math.random().toString(36).slice(2, 10);
  ws.on("message", raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.type === "join") {
      const room = String(m.room || "classroom").slice(0, 60);
      const name = String(m.name || "دانشجو").slice(0, 40);
      const role = m.role === "teacher" ? "teacher" : "student";
      ws.room = room; ws.name = name; ws.role = role; ws.allowed = role === "teacher";
      if (!rooms.has(room)) rooms.set(room, new Map());
      const peers = rooms.get(room);
      const existing = [...peers.values()].map(p => ({id:p.id,name:p.name,role:p.role,allowed:p.allowed}));
      peers.set(ws.id, ws);
      send(ws, {type:"joined", id:ws.id, peers:existing, role, room});
      peers.forEach(p => { if (p !== ws) send(p, {type:"peer-joined", peer:{id:ws.id,name,role,allowed:ws.allowed}}); });
      return;
    }
    const peers = rooms.get(ws.room);
    if (!peers) return;
    if (m.type === "request-mic" && ws.role === "student") {
      const teacher = [...peers.values()].find(p => p.role === "teacher");
      if (teacher) send(teacher,{type:"mic-request",peer:{id:ws.id,name:ws.name}});
      else send(ws,{type:"notice",message:"هنوز استادی در این اتاق نیست."});
    } else if (m.type === "mic-decision" && ws.role === "teacher") {
      const target = peers.get(m.to);
      if (target && target.role === "student") {
        target.allowed = !!m.allow;
        send(target,{type:"mic-permission",allowed:target.allowed});
        peers.forEach(p => send(p,{type:"peer-update",peer:{id:target.id,name:target.name,role:target.role,allowed:target.allowed}}));
      }
    } else if (["offer","answer","ice"].includes(m.type) && typeof m.to === "string") {
      const target = peers.get(m.to);
      if (target) send(target,{...m,from:ws.id});
    } else if (m.type === "chat") {
      peers.forEach(p => send(p,{type:"chat",name:ws.name,message:String(m.message||"").slice(0,500)}));
    }
  });
  ws.on("close", () => {
    if (!ws.room) return;
    const peers = rooms.get(ws.room);
    if (!peers) return;
    peers.delete(ws.id);
    peers.forEach(p => send(p,{type:"peer-left",id:ws.id,name:ws.name}));
    if (!peers.size) rooms.delete(ws.room);
  });
});
server.listen(PORT, () => console.log(`Classyar running on http://localhost:${PORT}`));
