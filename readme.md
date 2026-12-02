# Emby Priority

> Lightweight, read-only Emby stream resolver for **Nuvio** and **Stremio**, forked from [StreamBridge](https://github.com/h4harsimran/streambridge).

## Overview

**Emby Priority** connects a remote or shared Emby server to Nuvio/Stremio as an independent Stremio-protocol addon (`org.embypriority.nuvio`). It is designed for passwordless/token-based Emby access (`User ID` + `Access Token` or `API Key`) with server-side secret configuration and read-only Emby API queries.

### Key Changes from StreamBridge
- **Token-Only Authentication (No Password Required):** Supports User Access Tokens and Emby API Keys via server-side environment variables, plus automatic username-to-User-ID resolution via `/Users/Public`.
- **No Credentials in URLs:** Replaces StreamBridge's base64-url `/:cfg/manifest.json` pattern with server-side environment variables (`EMBY_SERVER_URL`, `EMBY_USER_ID`, `EMBY_ACCESS_TOKEN`) so tokens are never embedded in the manifest URL.
- **Read-Only by Default:** Disables Stremio `player` scrobbling and `library` favorites/playlist write endpoints.
- **Nuvio-Friendly Display & Ordering:** Automatically formats server display names (e.g., `Emby · RoarZone`), fixes `tmdb:id:season:episode` and `tvdb:id:season:episode` ID parsing, reuses inline `MediaSources` to cut extra HTTP round-trips, and filters unsupported bitmap subtitle tracks.
- **Hardened Error Handling & Redaction:** Classifies auth failures, timeouts, and unreachable servers without exposing tokens or server URLs in logs or responses.

---

## Requirements

- **Node.js** `>= 18.0.0`
- An Emby server reachable over HTTPS (or HTTP for native apps)
- Emby **Server URL**, **User ID** (or public username), and **Access Token** / **API Key**

---

## Configuration

Set environment variables locally in `.env` (never commit `.env`) or via your hosting provider's secret manager:

| Variable | Required | Default | Description |
|---|---|---|---|
| `EMBY_SERVER_URL` | Yes | — | Base Emby URL (e.g. `https://emby.example.com`) |
| `EMBY_USER_ID` | Yes | — | Emby User GUID (or public username such as `guest_user`) |
| `EMBY_ACCESS_TOKEN` | Yes | — | Emby User Access Token or API Key (`EMBY_API_KEY` also accepted) |
| `EMBY_AUTH_TYPE` | No | `auto` | `auto`, `user_token`, or `api_key` |
| `STREAM_NAME` | No | Auto (`Emby · <ServerName>`) | Custom stream source label |
| `INCLUDE_SUBTITLES` | No | `true` | Set `false` to omit subtitle tracks |
| `HIDE_STREAM_TYPES` | No | `""` | Comma-separated tags to hide (`4K`, `1080p`, `HDR`, `DV`) |
| `EMBY_TIMEOUT_MS` | No | `8000` | Emby HTTP request timeout in milliseconds |
| `PORT` | No | `7000` | HTTP listen port |

---

## Local Development & Testing

```bash
npm install
cp .env.example .env
# Populate EMBY_SERVER_URL, EMBY_USER_ID, EMBY_ACCESS_TOKEN in .env
npm run lint
npm test
npm start
```

Endpoints:
- `GET /manifest.json` — Stremio/Nuvio addon manifest
- `GET /stream/:type/:id.json` — Direct-play Emby streams + text subtitles
- `GET /health` — Sanitized addon status (`?checkEmby=true` verifies live Emby connectivity & auth)

---

## Deployment (BeamUp)

1. Install the BeamUp CLI:
   ```bash
   npm install -g beamup-cli
   ```
2. Ensure your SSH key is registered with your GitHub account.
3. Initialize and deploy from the repository root:
   ```bash
   beamup
   ```
4. Configure Emby secrets securely on BeamUp (never commit them):
   ```bash
   beamup secrets EMBY_SERVER_URL https://your-emby-server.example.com
   beamup secrets EMBY_USER_ID your-user-id
   beamup secrets EMBY_ACCESS_TOKEN your-access-token
   beamup secrets STREAM_NAME "Emby · RoarZone"
   ```
5. Verify the deployed endpoints:
   - `https://<your-addon-host>/manifest.json`
   - `https://<your-addon-host>/health?checkEmby=true`

---

## Nuvio Installation & Priority Notes

1. Open **Nuvio** → **Addons** → **Install via URL** and paste:
   `https://<your-addon-host>/manifest.json`
2. Move **Emby Priority** to the top of your installed addons list.
3. In Nuvio's stream ordering (`StreamAutoPlaySelector.orderAddonStreams`), installed Stremio addons are ranked above JS plugins (such as MovieBox or PenguPlay), while direct debrid entries and user autoplay/filtering preferences still govern final selection.

---

## License

MIT License — preserves original attribution from [StreamBridge](https://github.com/h4harsimran/streambridge). See [LICENSE](LICENSE).
