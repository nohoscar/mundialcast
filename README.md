# ⚽ MundialCast

Transmite tu pantalla o cámara a todos tus dispositivos usando WebRTC.
Cualquier dispositivo con navegador (PC, celular, tablet, TV) puede ser
**emisor** o **receptor**. El video viaja directo entre dispositivos
(peer-to-peer), con baja latencia para ver en vivo.

## Uso en red local (misma WiFi)

```bash
npm install
npm start
```

Abre la URL que muestra la consola:
- En la PC: `https://localhost:3000`
- En el cel/otros: `https://TU_IP_LOCAL:3000`

Acepta la advertencia del certificado autofirmado (sale una vez).

## Usarlo FUERA de tu red

Cuando los dispositivos no están en la misma WiFi, hacen falta dos cosas:
una URL pública para el servidor y, casi siempre, un servidor **TURN**.

### Variables de entorno

| Variable          | Para qué sirve                                            |
|-------------------|-----------------------------------------------------------|
| `PORT`            | Puerto (por defecto 3000)                                 |
| `HTTP_ONLY=1`     | Sirve HTTP plano (cuando un proxy/tunnel ya da HTTPS)     |
| `TURN_URL`        | URL(s) del TURN, separadas por coma. Ej: `turn:host:3478` |
| `TURN_USERNAME`   | Usuario del TURN                                          |
| `TURN_CREDENTIAL` | Credencial del TURN                                       |

### Opción A — Cloudflare Tunnel (servidor en tu PC, URL pública)

1. Instala `cloudflared` y autentícate.
2. Corre el servidor en modo HTTP (el tunnel pone el HTTPS):

   ```bash
   # Windows (cmd)
   set HTTP_ONLY=1 && npm start
   ```

3. En otra terminal:

   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```

   Te da una URL pública `https://algo.trycloudflare.com` que funciona
   desde cualquier lado. (Para una URL fija usa un tunnel con nombre.)

### Opción B — Hospedar el servidor (Render, Railway, Fly.io…)

- Comando de inicio: `npm start`
- Variable: `HTTP_ONLY=1` (la plataforma ya da HTTPS)
- La plataforma asigna `PORT` automáticamente.

### TURN (importante para internet)

Sin TURN muchas conexiones entre redes distintas fallan (NAT simétrico,
datos móviles). Opciones:

- **Cloudflare Realtime TURN** u otro proveedor de TURN.
- Montar tu propio [coturn](https://github.com/coturn/coturn).

Configura `TURN_URL`, `TURN_USERNAME` y `TURN_CREDENTIAL`.

## ⚠️ Seguridad

La app **no tiene contraseña**: cualquiera con la URL puede ver y
transmitir. Para red local de casa va bien. Si la expones a internet,
agrégale autenticación antes (puedo ayudarte con eso).
