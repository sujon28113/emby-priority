/**
 * Server-side configuration loader for Emby Priority.
 * Keeps credentials out of installation URLs and source code.
 */

function parseBoolean(value, defaultValue) {
  if (value === undefined || value === null || value === "") return defaultValue;
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return defaultValue;
}

/**
 * Validates and normalizes an Emby server URL.
 * @param {string} rawUrl
 * @returns {string}
 */
function normalizeServerUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return "";

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "";
  }

  return trimmed;
}

/**
 * Formats an Emby ServerName into a clean display name like "Emby · RoarZone".
 * @param {string|null|undefined} serverName
 * @returns {string}
 */
function formatServerDisplayName(serverName) {
  if (!serverName || typeof serverName !== "string") return "Emby";
  const cleaned = serverName
    .trim()
    .replace(/\s+Media\s+Server$/i, "")
    .replace(/\s+Server$/i, "")
    .trim();
  return cleaned ? `Emby · ${cleaned}` : "Emby";
}

/**
 * Builds runtime configuration from environment variables (or optional overrides).
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {object}
 */
function loadConfig(env = process.env) {
  const serverUrl = normalizeServerUrl(env.EMBY_SERVER_URL || "");
  const userId = typeof env.EMBY_USER_ID === "string" ? env.EMBY_USER_ID.trim() : "";
  const accessToken = typeof env.EMBY_ACCESS_TOKEN === "string" && env.EMBY_ACCESS_TOKEN.trim()
    ? env.EMBY_ACCESS_TOKEN.trim()
    : (typeof env.EMBY_API_KEY === "string" ? env.EMBY_API_KEY.trim() : "");

  const authTypeRaw = typeof env.EMBY_AUTH_TYPE === "string" ? env.EMBY_AUTH_TYPE.trim().toLowerCase() : "auto";
  const authType = ["auto", "user_token", "api_key"].includes(authTypeRaw) ? authTypeRaw : "auto";

  const streamName = typeof env.STREAM_NAME === "string" && env.STREAM_NAME.trim()
    ? env.STREAM_NAME.trim()
    : "";

  const hideStreamTypes = typeof env.HIDE_STREAM_TYPES === "string" && env.HIDE_STREAM_TYPES.trim()
    ? env.HIDE_STREAM_TYPES.split(",").map(s => s.trim()).filter(Boolean)
    : [];

  const timeoutRaw = Number(env.EMBY_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw >= 1000 && timeoutRaw <= 30000
    ? Math.floor(timeoutRaw)
    : 8000;

  return {
    serverUrl,
    userId,
    accessToken,
    authType,
    streamName,
    includeSubtitles: parseBoolean(env.INCLUDE_SUBTITLES, true),
    hideStreamTypes,
    timeoutMs,
    enableSyncWrites: parseBoolean(env.ENABLE_SYNC_WRITES, false),
    allowLegacyUrlConfig: parseBoolean(env.ALLOW_LEGACY_URL_CONFIG, false),
    configured: Boolean(serverUrl && userId && accessToken)
  };
}

module.exports = {
  loadConfig,
  normalizeServerUrl,
  formatServerDisplayName,
  parseBoolean
};
