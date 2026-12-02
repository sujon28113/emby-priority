/**
 * Emby Priority – Read-only Emby to Stremio/Nuvio addon
 * Lightweight Express server with server-side credential configuration.
 */

const express = require("express");
const path = require("path");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const embyClient = require("./lib/embyClient");
const { loadConfig } = require("./lib/config");
const { shouldFilterStream } = require("./lib/commonClient");
const { redactSecrets } = require("./lib/redact");
const { version } = require("./package.json");

require("dotenv").config({ quiet: true });

const ADDON_ID = "org.embypriority.nuvio";
const ADDON_NAME = "Emby Priority";
const ADDON_DESCRIPTION = "Access movies and TV shows from your connected Emby media server.";

function buildManifest(config, req = null) {
  let assetBase = "";
  if (req && typeof req.get === "function") {
    const forwardedHost = req.get("x-forwarded-host");
    const host = (forwardedHost || req.get("host") || "").split(",")[0].trim();
    if (host && host.includes(".")) {
      const proto = req.get("x-forwarded-proto") || req.protocol || "https";
      assetBase = `${proto.split(",")[0].trim()}://${host}`;
    }
  }

  return {
    id: ADDON_ID,
    version,
    name: ADDON_NAME,
    description: ADDON_DESCRIPTION,
    logo: `${assetBase}/logo.svg`,
    icon: `${assetBase}/logo.svg`,
    catalogs: [],
    resources: [
      {
        name: "stream",
        types: ["movie", "series"],
        idPrefixes: ["tt", "imdb:", "tmdb:", "tvdb:", "anidb:"]
      }
    ],
    types: ["movie", "series"],
    behaviorHints: {
      configurable: !config.configured,
      configurationRequired: !config.configured
    }
  };
}

function createApp(options = {}) {
  const getConfig = typeof options.getConfig === "function"
    ? options.getConfig
    : () => loadConfig(process.env);

  const client = options.embyClient || embyClient;
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(cors({ origin: "*", methods: ["GET", "HEAD", "OPTIONS"] }));
  app.use(express.static(path.join(__dirname, "public"), { maxAge: "1h" }));

  const healthLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    message: { error: "Too many health check requests. Try again shortly." },
    standardHeaders: true,
    legacyHeaders: false
  });

  app.get(["/", "/configure"], (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.sendFile(path.join(__dirname, "public", "configure.html"));
  });

  app.get("/manifest.json", (req, res) => {
    const cfg = getConfig();
    res.set("Cache-Control", cfg.configured ? "public, max-age=300" : "no-store");
    res.json(buildManifest(cfg, req));
  });

  app.get("/stream/:type/:id.json", async (req, res) => {
    const cfg = getConfig();
    const { type, id } = req.params;

    if (!["movie", "series"].includes(type)) {
      res.set("Cache-Control", "no-store");
      res.set("X-Emby-Priority-Status", "unsupported_type");
      return res.json({ streams: [] });
    }

    if (!cfg.configured) {
      res.set("Cache-Control", "no-store");
      res.set("X-Emby-Priority-Status", "unconfigured");
      return res.json({ streams: [] });
    }

    try {
      const result = await client.getStreamDetailed(id, cfg, type);
      const streamName = cfg.streamName || result.serverDisplayName || "Emby";
      const hideTypes = cfg.hideStreamTypes || [];

      const streams = (result.streams || [])
        .filter(s => s.directPlayUrl)
        .filter(s => !shouldFilterStream(s, hideTypes))
        .map(s => ({
          name: streamName,
          description: s.streamDescription || s.qualityTitle || "Direct Play",
          url: s.directPlayUrl,
          behaviorHints: {
            filename: s.mediaInfo?.filename ?? undefined,
            videoSize: s.mediaInfo?.size ?? undefined,
            notWebReady: true,
            bingeGroup: `${streamName}-${(s.qualityTitle || "Direct Play").trim()}`
          },
          subtitles: cfg.includeSubtitles === false ? [] : (s.subtitles || [])
        }));

      res.set("X-Emby-Priority-Status", result.status || (streams.length > 0 ? "ok" : "not_found"));

      if (streams.length > 0) {
        res.set("Cache-Control", "private, max-age=120");
      } else {
        res.set("Cache-Control", "no-store");
      }

      if (!result.ok && result.errorMessage) {
        const safeErr = redactSecrets(result.errorMessage, [cfg.accessToken, cfg.serverUrl]);
        console.warn(`[stream] ${type} ${id} -> ${result.status}: ${safeErr}`);
      }

      return res.json({ streams });
    } catch (err) {
      const safeErr = redactSecrets(err, [cfg.accessToken, cfg.serverUrl]);
      console.error(`[stream] unexpected error: ${safeErr}`);
      res.set("Cache-Control", "no-store");
      res.set("X-Emby-Priority-Status", "error");
      return res.json({ streams: [] });
    }
  });

  app.get("/health", healthLimiter, async (req, res) => {
    const cfg = getConfig();
    res.set("Cache-Control", "no-store");

    const payload = {
      status: cfg.configured ? "ok" : "unconfigured",
      addon: ADDON_NAME,
      id: ADDON_ID,
      version,
      readOnly: !cfg.enableSyncWrites,
      configured: cfg.configured
    };

    if (req.query.checkEmby === "true" || req.query.checkEmby === "1") {
      const check = await client.validateConnection(cfg);
      payload.emby = {
        ok: check.ok,
        serverName: check.serverName || null,
        displayName: check.displayName || null,
        embyVersion: check.embyVersion || null,
        canAccessLibrary: Boolean(check.canAccessLibrary),
        errorCode: check.errorCode || null,
        errorMessage: check.errorMessage
          ? redactSecrets(check.errorMessage, [cfg.accessToken, cfg.serverUrl])
          : null
      };

      if (!check.ok) {
        const httpStatus = check.errorCode === "AUTH_ERROR"
          ? 401
          : (check.errorCode === "TIMEOUT" ? 504 : 503);
        payload.status = "degraded";
        return res.status(httpStatus).json(payload);
      }
    }

    return res.status(cfg.configured ? 200 : 503).json(payload);
  });

  // Explicitly disable URL-embedded credential routes and write-sync routes
  app.get(["/:cfg/manifest.json", "/:cfg/stream/:type/:id.json", "/:cfg/configure"], (_req, res) => {
    res.set("Cache-Control", "no-store");
    return res.status(410).json({
      err: "URL-embedded configuration is disabled for security. Use /manifest.json with server-side environment variables."
    });
  });

  app.get([
    "/:cfg/player/:type/:videoID/:extraArgs.json",
    "/:cfg/player/:type/:videoID.json",
    "/:cfg/library/:type/:id/:extraArgs.json",
    "/:cfg/library/:type/:id.json",
    "/player/:type/:videoID/:extraArgs.json",
    "/player/:type/:videoID.json",
    "/library/:type/:id/:extraArgs.json",
    "/library/:type/:id.json"
  ], (_req, res) => {
    res.set("Cache-Control", "no-store");
    return res.status(403).json({
      success: false,
      err: "Write sync operations are disabled in read-only mode."
    });
  });

  return app;
}

function startServer() {
  const port = process.env.PORT || 7000;
  const app = createApp();
  const server = app.listen(port, () => {
    const cfg = loadConfig(process.env);
    console.log(`Emby Priority v${version} listening on port ${port} (configured=${cfg.configured}, readOnly=${!cfg.enableSyncWrites})`);
  });

  const shutdown = (signal) => {
    console.log(`Received ${signal}, shutting down gracefully...`);
    server.close(() => {
      embyClient.closeHttpAgents();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = {
  ADDON_ID,
  ADDON_NAME,
  ADDON_DESCRIPTION,
  buildManifest,
  createApp,
  startServer
};
