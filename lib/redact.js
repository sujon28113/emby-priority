/**
 * Redaction utilities to prevent leaking server URLs, tokens, or credentials
 * in logs, error messages, and HTTP responses.
 */

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Redacts an Emby server URL.
 * @param {string} url
 * @returns {string}
 */
function redactServerUrl(url) {
  if (url == null || typeof url !== "string" || url.trim() === "") {
    return "[SERVER]";
  }
  return "[SERVER]";
}

/**
 * Redacts sensitive tokens, query parameters, authorization headers, and explicit
 * secret values from arbitrary strings or Error objects.
 * @param {string|Error|unknown} input
 * @param {Array<string>} [knownSecrets=[]]
 * @returns {string}
 */
function redactSecrets(input, knownSecrets = []) {
  let text = input instanceof Error ? input.message : String(input ?? "");

  // Redact explicit secrets first (and hostnames of secret URLs, longest first)
  const expanded = new Set();
  for (const raw of (knownSecrets || [])) {
    if (typeof raw !== "string" || raw.trim().length === 0) continue;
    const trimmed = raw.trim();
    expanded.add(trimmed);
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const u = new URL(trimmed);
        if (u.hostname) expanded.add(u.hostname);
        if (u.host) expanded.add(u.host);
      } catch {
        // Ignore unparseable URL
      }
    }
  }

  const secrets = Array.from(expanded).sort((a, b) => b.length - a.length);

  for (const secret of secrets) {
    text = text.replace(new RegExp(escapeRegExp(secret), "g"), "[REDACTED]");
  }

  // Redact query parameters commonly carrying credentials
  text = text.replace(/([?&](?:api_key|token|access_token|x-emby-token|password|pw)=)[^&\s"'`]+/gi, "$1[REDACTED]");

  // Redact Token="..." inside MediaBrowser/X-Emby-Authorization headers
  text = text.replace(/(Token=")[^"]*(")/gi, "$1[REDACTED]$2");

  // Redact Bearer or X-Emby-Token header-like strings
  text = text.replace(/(X-Emby-Token\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]");
  text = text.replace(/(Authorization\s*[:=]\s*Bearer\s+)[^\s,;]+/gi, "$1[REDACTED]");

  // Redact userinfo in URLs (http://user:pass@host)
  text = text.replace(/(https?:\/\/)([^/\s:@]+:[^/\s@]+@)/gi, "$1[REDACTED]@");

  return text;
}

module.exports = {
  redactServerUrl,
  redactSecrets
};
