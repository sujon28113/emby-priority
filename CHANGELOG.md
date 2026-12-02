# Changelog

## [1.0.0] - 2026-12-02

### Added
- Server-side environment configuration (`lib/config.js`, `.env.example`, `.gitignore`) replacing URL-embedded base64 credentials.
- Token-first Emby authentication supporting passwordless Guest profiles, User Access Tokens, and API Keys (`EMBY_AUTH_TYPE`), plus `/Users/Public` username-to-ID resolution.
- Automatic server display name detection via `/System/Info/Public` formatted as `Emby · <Name>` (e.g., `Emby · RoarZone`), with `STREAM_NAME` override.
- Sanitized `/health` endpoint (`?checkEmby=true`) and `X-Emby-Priority-Status` response headers.
- Keep-alive HTTP/HTTPS connection pooling and graceful `SIGINT`/`SIGTERM` shutdown.
- Automated test suite (`test/emby-priority.test.js`) and syntax checker (`scripts/lint.js`).

### Changed
- Rebranded addon identity to **Emby Priority** (`org.embypriority.nuvio`, v`1.0.0`) with MIT `LICENSE`.
- Fixed `parseMediaId` to support `tmdb:id:season:episode`, `tvdb:id:season:episode`, `imdb:id:season:episode`, and `anidb:id:season:episode`.
- Reused inline `MediaSources` when `MediaStreams` are already present to eliminate redundant `/PlaybackInfo` calls.
- Filtered out non-text bitmap subtitle codecs (`pgssub`, `dvdsub`, etc.) so players receive valid text subtitle URLs.
- Expanded `lib/redact.js` to strip tokens, `api_key` parameters, authorization headers, and URL userinfo from logs and errors.

### Removed / Disabled
- Disabled write sync routes (`player` scrobbling, `library` watched/favorites/playlist modification) for strict read-only operation.
- Disabled legacy `/:cfg/manifest.json` URL-token routes (`410 Gone`) and unauthenticated proxy helper routes (`/api/get-emby-tokens`, `/api/get-emby-playlists`).
- Removed unused `stremio-addon-sdk`, `lib/jellyfinClient.js`, and third-party Ko-fi widget script.
