// MundialCast - cliente WebRTC
// Cada dispositivo puede transmitir (a varios) y ver una transmision a la vez.

// Config de servidores ICE (STUN/TURN). Se pide al servidor al cargar,
// para que funcione tambien fuera de la red local.
let ICE = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

async function loadIceConfig() {
  try {
    const res = await fetch("/ice-config");
    if (res.ok) ICE = await res.json();
  } catch {
    // si falla, queda el STUN por defecto
  }
}

// --- Estado ---
let myId = null;
let localStream = null;
const outgoing = new Map(); // viewerId -> RTCPeerConnection (yo emito hacia ellos)
let incoming = null;        // { peerId, pc } (yo veo a alguien)

// --- Elementos ---
const $ = (id) => document.getElementById(id);
const nameInput = $("name");
const localVideo = $("localVideo");
const localStatus = $("localStatus");
const broadcastersEl = $("broadcasters");
const viewerEl = $("viewer");
const viewerTitle = $("viewerTitle");
const remoteVideo = $("remoteVideo");

// --- WebSocket de senalizacion ---
const wsProto = location.protocol === "https:" ? "wss" : "ws";
const ws = new WebSocket(`${wsProto}://${location.host}`);

// Pedir la config ICE antes de cualquier conexion
loadIceConfig();

function sendWS(msg) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

ws.onmessage = async (ev) => {
  const msg = JSON.parse(ev.data);
  switch (msg.type) {
    case "welcome":
      myId = msg.id;
      // Reenviar nombre guardado si existe
      if (nameInput.value.trim()) sendWS({ type: "set-name", name: nameInput.value.trim() });
      break;
    case "broadcasters":
      renderBroadcasters(msg.list);
      break;
    case "watch-request": // alguien quiere ver mi transmision
      await startOutgoing(msg.from);
      break;
    case "signal":
      await handleSignal(msg.from, msg.data);
      break;
    case "peer-left":
      handlePeerLeft(msg.id);
      break;
  }
};

ws.onclose = () => {
  localStatus.textContent = "Conexion perdida con el servidor. Recarga la pagina.";
};

// --- Nombre del dispositivo ---
const savedName = localStorage.getItem("mc-name");
if (savedName) nameInput.value = savedName;
nameInput.addEventListener("change", () => {
  const name = nameInput.value.trim() || "Dispositivo";
  localStorage.setItem("mc-name", name);
  sendWS({ type: "set-name", name });
});

// --- Transmitir ---
$("shareScreen").addEventListener("click", () => startBroadcast("screen"));
$("shareCamera").addEventListener("click", () => startBroadcast("camera"));
$("stopShare").addEventListener("click", stopBroadcast);

async function startBroadcast(kind) {
  try {
    if (kind === "screen") {
      localStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30 },
        audio: true,
      });
    } else {
      localStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: true,
      });
    }
  } catch (err) {
    localStatus.textContent = "No se pudo iniciar: " + err.message;
    return;
  }

  // Si el usuario detiene desde el dialogo del navegador
  localStream.getVideoTracks()[0].addEventListener("ended", stopBroadcast);

  localVideo.srcObject = localStream;
  localVideo.hidden = false;
  $("stopShare").hidden = false;
  $("shareScreen").disabled = true;
  $("shareCamera").disabled = true;
  localStatus.textContent = "Transmitiendo… otros dispositivos ya pueden verte.";

  sendWS({ type: "broadcast-start", kind });
}

function stopBroadcast() {
  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
  }
  for (const pc of outgoing.values()) pc.close();
  outgoing.clear();

  localVideo.hidden = true;
  localVideo.srcObject = null;
  $("stopShare").hidden = true;
  $("shareScreen").disabled = false;
  $("shareCamera").disabled = false;
  localStatus.textContent = "";

  sendWS({ type: "broadcast-stop" });
}

// Crear conexion saliente hacia un espectador que la solicito
async function startOutgoing(viewerId) {
  if (!localStream) return;
  const pc = new RTCPeerConnection(ICE);
  outgoing.set(viewerId, pc);

  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));

  pc.onicecandidate = (e) => {
    if (e.candidate) sendWS({ type: "signal", target: viewerId, data: { candidate: e.candidate } });
  };
  pc.onconnectionstatechange = () => {
    if (["failed", "closed", "disconnected"].includes(pc.connectionState)) {
      pc.close();
      outgoing.delete(viewerId);
    }
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  sendWS({ type: "signal", target: viewerId, data: { sdp: pc.localDescription } });
}

// --- Ver una transmision ---
function renderBroadcasters(list) {
  const others = list.filter((b) => b.id !== myId);
  broadcastersEl.innerHTML = "";
  if (others.length === 0) {
    broadcastersEl.innerHTML = '<p class="empty">Nadie está transmitiendo todavía…</p>';
    return;
  }
  for (const b of others) {
    const row = document.createElement("div");
    row.className = "broadcaster";
    const icon = b.kind === "camera" ? "📷" : "📺";
    row.innerHTML = `
      <div class="info"><span class="dot"></span><span>${icon} ${escapeHtml(b.name)}</span></div>
      <button class="btn small primary">▶ Ver</button>`;
    row.querySelector("button").addEventListener("click", () => watch(b));
    broadcastersEl.appendChild(row);
  }
}

async function watch(broadcaster) {
  closeViewer(); // cerrar lo que estuviera viendo

  const pc = new RTCPeerConnection(ICE);
  incoming = { peerId: broadcaster.id, pc };

  pc.ontrack = (e) => {
    remoteVideo.srcObject = e.streams[0];
  };
  pc.onicecandidate = (e) => {
    if (e.candidate)
      sendWS({ type: "signal", target: broadcaster.id, data: { candidate: e.candidate } });
  };
  pc.onconnectionstatechange = () => {
    if (["failed", "closed", "disconnected"].includes(pc.connectionState)) closeViewer();
  };

  viewerTitle.textContent = broadcaster.name;
  viewerEl.hidden = false;
  // Empezar en silencio para que el navegador permita el autoplay;
  // el usuario activa el audio con el boton (eso cuenta como "gesto").
  remoteVideo.muted = true;
  updateAudioBtn();

  // Avisar al emisor que queremos ver -> el nos mandara la oferta
  sendWS({ type: "watch", target: broadcaster.id });
}

$("closeViewer").addEventListener("click", closeViewer);

// --- Controles de audio / pantalla del visor ---
const audioToggle = $("audioToggle");
const volume = $("volume");

function updateAudioBtn() {
  audioToggle.textContent = remoteVideo.muted ? "🔇 Activar audio" : "🔊 Audio del partido";
}

audioToggle.addEventListener("click", () => {
  remoteVideo.muted = !remoteVideo.muted;
  if (!remoteVideo.muted) {
    if (remoteVideo.volume === 0) remoteVideo.volume = 1;
    remoteVideo.play().catch(() => {});
    volume.value = remoteVideo.volume;
  }
  updateAudioBtn();
});

volume.addEventListener("input", () => {
  remoteVideo.volume = parseFloat(volume.value);
  if (remoteVideo.volume > 0 && remoteVideo.muted) {
    remoteVideo.muted = false;
    updateAudioBtn();
  }
});

$("fsToggle").addEventListener("click", () => {
  if (!document.fullscreenElement) {
    viewerEl.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.();
  }
});

function closeViewer() {
  if (incoming) {
    incoming.pc.close();
    incoming = null;
  }
  remoteVideo.srcObject = null;
  viewerEl.hidden = true;
}

// --- Enrutado de mensajes WebRTC ---
async function handleSignal(from, data) {
  if (data.sdp) {
    if (data.sdp.type === "offer") {
      // Soy espectador recibiendo la oferta del emisor
      if (!incoming || incoming.peerId !== from) return;
      await incoming.pc.setRemoteDescription(data.sdp);
      const answer = await incoming.pc.createAnswer();
      await incoming.pc.setLocalDescription(answer);
      sendWS({ type: "signal", target: from, data: { sdp: incoming.pc.localDescription } });
    } else if (data.sdp.type === "answer") {
      // Soy emisor recibiendo la respuesta de un espectador
      const pc = outgoing.get(from);
      if (pc) await pc.setRemoteDescription(data.sdp);
    }
  } else if (data.candidate) {
    const pc =
      incoming && incoming.peerId === from ? incoming.pc : outgoing.get(from);
    if (pc) {
      try {
        await pc.addIceCandidate(data.candidate);
      } catch {}
    }
  }
}

function handlePeerLeft(id) {
  if (incoming && incoming.peerId === id) closeViewer();
  const pc = outgoing.get(id);
  if (pc) {
    pc.close();
    outgoing.delete(id);
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}
