# SyncWave

**Turn every device into one loud speaker.**

SyncWave is a full-stack multi-device synchronized audio web application. A Host device creates a private 6-digit PIN room and connects multiple phones, tablets, and laptops over local Wi-Fi, mobile hotspot, or the web to play offline downloaded songs, direct audio streams, and YouTube videos in millisecond-level synchronization—with shared Bass Boost, 5-Band Equalizer, live FFT visualizers, QR/Barcode invites, and per-device hardware sync nudge.

---

## Key Features

- **Private 6-Digit PIN Rooms:** Scoped Socket.io rooms with cryptographic host session tokens so multiple independent parties run safely side-by-side.
- **QR Code & 1D Code128 Barcode Joining:** Auto-detects the host machine's LAN IPv4 address (`192.168.x.x`) and generates both a scannable QR code and a Code128 barcode, paired with an in-app camera scanner (`html5-qrcode`).
- **Millisecond NTP-Style Clock Sync:** Clients ping every 2 seconds and maintain a rolling median across the last 5 samples (`clockOffset = serverTime - (t0 + rtt / 2)`) to reject Wi-Fi jitter.
- **Synchronized Web Audio Engine:** Schedules `AudioBufferSourceNode.start(exactLocalStartTime)` with an 800 ms lead window so all devices start on the exact same millisecond, plus real-time **Manual Sync Nudge** (`-150 ms` to `+150 ms` in `5 ms` steps).
- **Shared Bass Boost & 5-Band Equalizer:** Real-time low-shelf Bass Boost (`0` to `+15 dB` at 90 Hz) and 5-band peaking EQ (`60 Hz`, `230 Hz`, `910 Hz`, `3.6 kHz`, `14 kHz`) with *Flat, Bass Boost, Club, Rock,* and *Vocal* presets applied simultaneously across every connected speaker.
- **Local Music Files & Folders, Online Audio & YouTube:** Pick individual audio files (`MP3`, `WAV`, `M4A`, `OGG`, `FLAC`, `AAC`, `OPUS`, `WEBM`) or an entire music folder from your device's file manager (or drag & drop files/folders), load the built-in 120 BPM sync test beat, or queue direct audio URLs and YouTube links.
- **Automatic Session Cleanup:** Ending a room or disconnecting cleans up all temporary uploaded audio files from disk automatically.

---

## Running in VS Code / Antigravity (Local Wi-Fi or Hotspot)

### 1. Prerequisites
- **Node.js 22.18+** (or **Node 24+**) and **npm**
- Host and Guest devices connected to the **same Wi-Fi network or mobile hotspot**

### 2. Open & Run
Open the repository folder in **VS Code** or **Antigravity**, open the integrated terminal, and run:
```bash
npm install
npm run dev
```
You can also press **F5** in VS Code / Antigravity using the included `.vscode/launch.json` configuration.

The server binds to `0.0.0.0:3000` and prints your local network URL in the terminal:
```text
[SyncWave] Server running on http://localhost:3000
[SyncWave] Local Wi-Fi / Hotspot URL: http://192.168.x.x:3000
```

Open the app on the Host device, click **Let's Rock** -> **Host a Party**, and scan the QR Code or Barcode (or enter the 6-digit Room PIN) from any other device on the same network.

> **Firewall Note (Windows / macOS / Linux):** Allow inbound TCP traffic on port `3000` so phones on the same Wi-Fi/hotspot can reach the Host server.

---

## Pushing to GitHub & Launching Live

### Push to Your GitHub Repository
```bash
git init
git add .
git commit -m "Initial commit: SyncWave multi-device synchronized speaker"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```
GitHub Actions (`.github/workflows/ci.yml`) will automatically verify TypeScript compilation and the production build on every push.

### Build & Run Locally in Production Mode
```bash
npm run build
# macOS / Linux:
NODE_ENV=production npm start
# Windows PowerShell:
$env:NODE_ENV="production"; npm start
```

### One-Click Deploy from GitHub
- **Render:** Connect your GitHub repo on [Render](https://render.com) — `render.yaml` is included and configures HTTPS, WebSockets, Node 22, and `/api/health` automatically.
- **Railway / Fly.io / Cloud Run / Docker:** Connect your GitHub repo directly using the included `Dockerfile`.

### Install as an App on Phones, Tablets & Desktops (PWA)
SyncWave is a full Progressive Web App (`standalone` display mode, Web App Manifest, Service Worker, and 180px / 192px / 512px / maskable icons):
- **Android (Chrome / Edge):** Open your live HTTPS URL and tap **Install App** inside SyncWave (or Chrome's *Add to Home screen*).
- **iPhone / iPad (Safari):** Open your live HTTPS URL, tap **Install on iPhone / iPad** (or Safari's **Share** -> **Add to Home Screen**).
- **Windows / macOS (Chrome / Edge):** Click **Install App** in SyncWave or the install icon in the address bar.

---

## Project Structure

```text
├── server.ts                       # Express, Socket.io rooms, Multer uploads, QR/Barcode & LAN IP detector
├── src/
│   ├── types/syncwave.ts           # Shared TypeScript interfaces and EQ presets
│   ├── context/SessionContext.tsx  # In-memory host token & audio unlock state
│   ├── utils/
│   │   ├── socket.ts               # Managed Socket.io client
│   │   ├── clockSync.ts            # NTP-style rolling-median clock synchronizer
│   │   ├── audioEngine.ts          # Web Audio API scheduler, 5-band EQ, Bass Boost, AnalyserNode
│   │   └── youtube.ts              # YouTube IFrame API loader & QR/Barcode PIN parser
│   ├── components/
│   │   ├── Visualizer.tsx          # Live FFT frequency bar visualizer
│   │   ├── EqualizerPanel.tsx      # Bass Boost + 5-Band EQ controls & presets
│   │   ├── InvitePanel.tsx         # 6-digit PIN, QR code, and 1D Barcode panel
│   │   └── YouTubeSyncPlayer.tsx   # Synchronized YouTube IFrame player with drift guard
│   └── pages/
│       ├── LandingPage.tsx         # "/" — Hero screen with "Let's Rock" CTA
│       ├── ModeSelect.tsx          # "/mode" — Host a Party / Join a Party
│       ├── JoinParty.tsx           # "/join" — PIN entry, QR/Barcode camera scanner & Audio unlock
│       ├── HostRoom.tsx            # "/host/:roomCode" — Host studio dashboard
│       └── ClientRoom.tsx          # "/room/:roomCode" — Synced speaker screen & Manual Sync Nudge
```

---

## License

MIT — see [LICENSE](./LICENSE).
