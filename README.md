# WhatsApp Service

Self-hosted WhatsApp sender used to push daily cleaning photos into a WhatsApp group. Built on
[Baileys](https://github.com/WhiskeySockets/Baileys), which drives WhatsApp's multi-device Web
protocol directly — no third-party paid gateway.

**Read before using:** this links a real WhatsApp number and automates it outside WhatsApp's
official Business API. That's against WhatsApp's Terms of Service; the number can be rate-limited
or banned. Use a number you're OK losing, not your primary one. Prefer the official
[Meta Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api) if that risk isn't
acceptable — note it cannot post into groups at all, only to individual verified numbers.

## Setup

```bash
cd whatsapp-service
npm install
cp .env.example .env
```

Edit `.env`:
- `API_TOKEN` — generate one with `openssl rand -hex 32`. Laravel must send this back as
  `Authorization: Bearer <token>` on every request.
- `PORT` — defaults to 3300.

## Running

```bash
npm start
```

On first run it prints a QR code in the terminal. Open WhatsApp on the phone you want to send
from → **Settings → Linked Devices → Link a Device** → scan it. The session is then persisted to
`AUTH_DIR` (`./auth_info` by default) so you don't need to re-scan on restart, until you get
logged out.

Keep this process running continuously (e.g. via `pm2 start src/server.js --name whatsapp-service`
or a systemd unit) — it's a long-lived WebSocket connection to WhatsApp, not a one-shot script.

## Finding your group ID

Once connected, the linked number must already be a member of the target WhatsApp group. Then:

```bash
curl -H "Authorization: Bearer <API_TOKEN>" http://127.0.0.1:3300/groups
```

Copy the `id` (looks like `123456789-1234567890@g.us`) of the group you want and set it as
`WHATSAPP_DAILY_LOGS_GROUP_ID` in the Laravel app's `.env`.

## API

All endpoints require `Authorization: Bearer <API_TOKEN>` (unless `API_TOKEN` is left empty, which
is only appropriate for local testing).

- `GET /status` — `{ status: "starting" | "awaiting_qr_scan" | "connected" | "disconnected" }`
- `GET /groups` — lists groups the linked number has joined.
- `POST /send-message` — `{ groupId, message }`
- `POST /send-images` — `{ groupId, caption?, images: [{ url, caption? } | url] }`. Each `url`
  must be publicly reachable (this service downloads it, it doesn't accept local file paths).

## Notes

- If the number gets logged out from the phone side, `/status` will report `disconnected` and the
  logs will say so — delete `AUTH_DIR` and restart to re-link.
- This service holds no business logic; it's a thin bridge between HTTP and the WhatsApp Web
  protocol. Keep it network-isolated (bind to localhost / internal network only) since anyone who
  can reach it with the token can send messages as your linked number.
