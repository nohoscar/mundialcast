// MundialCast - Servidor de senalizacion WebRTC para red local
// Sirve la pagina web y conecta a los dispositivos entre si.
// El video NO pasa por aqui: viaja directo entre dispositivos (peer-to-peer).

import express from "express";
import { WebSocketServer } from "ws";
import https from "https";
import http from "http";
import os from "os";
import fs from "fs";
import selfsigned from "selfsigned";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { randomUUID } from "crypto";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

// HTTP_ONLY=1 -> servir HTTP plano (cuando hay un proxy delante que ya
// da HTTPS: Cloudflare Tunnel, Render, Railway, Fly, etc.).
// Por defecto: HTTPS con certificado autofirmado para uso en red local.
const HTTP_ONLY = process.env.HTTP_ONLY === "1";

const app = express();

// Endpoint con la configuracion de servidores ICE (STUN/TURN).
// Asi el cliente sabe como atravesar los routers cuando NO esta en la
// misma red. El TURN se configura por variables de entorno.
app.get("/ice-config", (_req, res) => {
  const iceServers = [{ urls: "stun:stun.l.google.com:19302" }];
  if (process.env.TURN_URL) {
    iceServers.push({
      urls: process.env.TURN_URL.split(",").map((u) => u.trim()),
      username: process.env.TURN_USERNAME || undefined,
      credential: process.env.TURN_CREDENTIAL || undefined,
    });
  }
  res.json({ iceServers });
});

app.use(express.static(join(__dirname, "public")));

// Certificado HTTPS autofirmado (necesario para capturar pantalla/camara
// desde el cel y otros dispositivos que no sean localhost).
function getCredentials() {
  const certPath = join(__dirname, "cert.pem");
  const keyPath = join(__dirname, "key.pem");
  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
  }
  const attrs = [{ name: "commonName", value: "MundialCast" }];
  const pems = selfsigned.generate(attrs, { days: 3650, keySize: 2048 });
  fs.writeFileSync(certPath, pems.cert);
  fs.writeFileSync(keyPath, pems.private);
  return { cert: pems.cert, key: pems.private };
}

const server = HTTP_ONLY
  ? http.createServer(app)
  : https.createServer(getCredentials(), app);
const wss = new WebSocketServer({ server });

// Mapa de clientes conectados: id -> { ws, name, broadcasting }
const clients = new Map();

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

// Lista de quienes estan transmitiendo ahora mismo
function broadcastersList() {
  const list = [];
  for (const [id, c] of clients) {
    if (c.broadcasting) list.push({ id, name: c.name, kind: c.kind });
  }
  return list;
}

// Avisar a todos la lista actualizada de transmisiones
function notifyBroadcasters() {
  const list = broadcastersList();
  for (const [, c] of clients) {
    send(c.ws, { type: "broadcasters", list });
  }
}

wss.on("connection", (ws) => {
  const id = randomUUID();
  clients.set(id, { ws, name: "Dispositivo", broadcasting: false, kind: null });

  send(ws, { type: "welcome", id });
  send(ws, { type: "broadcasters", list: broadcastersList() });

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    const me = clients.get(id);
    if (!me) return;

    switch (msg.type) {
      case "set-name":
        me.name = String(msg.name || "Dispositivo").slice(0, 40);
        if (me.broadcasting) notifyBroadcasters();
        break;

      case "broadcast-start":
        me.broadcasting = true;
        me.kind = msg.kind === "camera" ? "camera" : "screen";
        notifyBroadcasters();
        break;

      case "broadcast-stop":
        me.broadcasting = false;
        me.kind = null;
        notifyBroadcasters();
        break;

      // Un espectador pide ver una transmision -> avisamos al emisor
      case "watch": {
        const target = clients.get(msg.target);
        if (target && target.broadcasting) {
          send(target.ws, { type: "watch-request", from: id });
        }
        break;
      }

      // Relay de mensajes WebRTC (oferta / respuesta / candidatos ICE)
      case "signal": {
        const target = clients.get(msg.target);
        if (target) {
          send(target.ws, { type: "signal", from: id, data: msg.data });
        }
        break;
      }
    }
  });

  ws.on("close", () => {
    clients.delete(id);
    // Avisar a los demas que este peer se fue (para cerrar conexiones)
    for (const [, c] of clients) {
      send(c.ws, { type: "peer-left", id });
    }
    notifyBroadcasters();
  });
});

// Mostrar las IPs locales para que sepas que abrir desde el cel
function localIPs() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) ips.push(net.address);
    }
  }
  return ips;
}

server.listen(PORT, "0.0.0.0", () => {
  const proto = HTTP_ONLY ? "http" : "https";
  console.log("\n  MundialCast esta corriendo!\n");
  if (HTTP_ONLY) {
    console.log("  Modo HTTP (detras de proxy/tunnel que da HTTPS).");
    console.log("  Local: http://localhost:" + PORT + "\n");
  } else {
    console.log("  En esta PC:         https://localhost:" + PORT);
    for (const ip of localIPs()) {
      console.log("  Desde el cel/otros: https://" + ip + ":" + PORT);
    }
    console.log("\n  Nota: al abrirlo veras una advertencia de seguridad");
    console.log("  (es el certificado autofirmado). Acepta y continua.");
    console.log("  Todos los dispositivos deben estar en la misma red WiFi.\n");
  }
});
