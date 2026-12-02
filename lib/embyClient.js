const http = require("http");
const https = require("https");
const axios = require("axios");
const common = require("./commonClient");
const { formatServerDisplayName } = require("./config");
const { redactSecrets } = require("./redact");
const {
  itemLookupCache,
  hierarchyCache,
  streamCache,
  serverInfoCache,
  userResolveCache
} = require("./cache");
const { version } = require("../package.json");

const HEADER_EMBY_TOKEN = "X-Emby-Token";
const DEVICE_ID = "emby-priority-nuvio";

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 20 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 20 });

function closeHttpAgents() {
  httpAgent.destroy();
  httpsAgent.destroy();
}

function buildAuthHeaders(config) {
  const token = config.accessToken || "";
  const baseAuth = `MediaBrowser Client="Emby Priority", Device="Nuvio", DeviceId="${DEVICE_ID}", Version="${version}"`;
  const authHeader = config.authType === "api_key"
    ? baseAuth
    : `${baseAuth}, Token="${token}"`;

  return {
    [HEADER_EMBY_TOKEN]: token,
    "X-Emby-Authorization": authHeader
  };
}

function classifyAxiosError(err, knownSecrets) {
  const code = err?.code || "";
  const msg = redactSecrets(err?.message || "Request failed", knownSecrets);

  if (code === "ECONNABORTED" || code === "ETIMEDOUT" || /timeout/i.test(msg)) {
    return {
      ok: false,
      status: 504,
      errorCode: "TIMEOUT",
      errorMessage: "Emby server request timed out"
    };
  }

  if (["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH"].includes(code)) {
    return {
      ok: false,
      status: 503,
      errorCode: "SERVER_UNAVAILABLE",
      errorMessage: "Emby server is unreachable"
    };
  }

  return {
    ok: false,
    status: 502,
    errorCode: "SERVER_UNAVAILABLE",
    errorMessage: msg || "Emby server request failed"
  };
}

/**
 * Performs a read-only GET request to the Emby API with timeouts, keep-alive,
 * error classification, and credential redaction.
 * @param {string} url
 * @param {object} [params={}]
 * @param {object} config
 * @param {object} [options={}]
 * @returns {Promise<{ok: boolean, status: number, data: any, errorCode: string|null, errorMessage: string|null}>}
 */
async function makeApiRequestDetailed(url, params = {}, config, options = {}) {
  const knownSecrets = [config?.accessToken, config?.serverUrl].filter(Boolean);
  const client = config?.httpClient || axios;

  try {
    const headers = options.skipAuth ? {} : buildAuthHeaders(config);
    const response = await client({
      method: "get",
      url,
      headers,
      params,
      timeout: config?.timeoutMs || 8000,
      httpAgent,
      httpsAgent,
      validateStatus: () => true
    });

    if (response.status >= 200 && response.status < 300) {
      return {
        ok: true,
        status: response.status,
        data: response.data !== undefined && response.data !== "" ? response.data : null,
        errorCode: null,
        errorMessage: null
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        status: response.status,
        data: null,
        errorCode: "AUTH_ERROR",
        errorMessage: "Invalid or expired Emby access token"
      };
    }

    if (response.status === 404) {
      return {
        ok: false,
        status: 404,
        data: null,
        errorCode: "NOT_FOUND",
        errorMessage: "Requested resource not found on Emby server"
      };
    }

    if (response.status >= 500) {
      return {
        ok: false,
        status: response.status,
        data: null,
        errorCode: "SERVER_UNAVAILABLE",
        errorMessage: `Emby server returned HTTP ${response.status}`
      };
    }

    return {
      ok: false,
      status: response.status,
      data: null,
      errorCode: "REQUEST_ERROR",
      errorMessage: `Emby request failed with HTTP ${response.status}`
    };
  } catch (err) {
    return classifyAxiosError(err, knownSecrets);
  }
}

/**
 * Resolves a configured userId or username to an Emby 32-char User ID.
 * If already a 32-hex ID, returns immediately without network calls.
 * @param {object} config
 * @returns {Promise<{ok: boolean, userId: string|null, errorCode: string|null, errorMessage: string|null}>}
 */
async function resolveEffectiveUserId(config) {
  const raw = (config?.userId || "").trim();
  if (!raw) {
    return { ok: false, userId: null, errorCode: "UNCONFIGURED", errorMessage: "Emby userId is missing" };
  }

  // Standard Emby user IDs are 32-character hex strings (or UUID with hyphens)
  if (/^[a-f0-9]{32}$/i.test(raw) || /^[a-f0-9-]{36}$/i.test(raw)) {
    return { ok: true, userId: raw, errorCode: null, errorMessage: null };
  }

  const cacheKey = `${config.serverUrl}:${raw.toLowerCase()}`;
  const cached = userResolveCache.get(cacheKey);
  if (cached) {
    return { ok: true, userId: cached, errorCode: null, errorMessage: null };
  }

  // Try /Users/Public first (works for passwordless/visible profiles like Guest)
  const pubRes = await makeApiRequestDetailed(`${config.serverUrl}/Users/Public`, {}, config, { skipAuth: true });
  if (pubRes.ok && Array.isArray(pubRes.data)) {
    const match = pubRes.data.find(
      u => u?.Name && u.Name.toLowerCase() === raw.toLowerCase() && u.Id
    );
    if (match) {
      userResolveCache.set(cacheKey, match.Id);
      return { ok: true, userId: match.Id, errorCode: null, errorMessage: null };
    }
  }

  // Fallback to authenticated /Users (in case user is hidden from login screen, if token permits)
  const usersRes = await makeApiRequestDetailed(`${config.serverUrl}/Users`, {}, config);
  if (usersRes.ok && Array.isArray(usersRes.data)) {
    const match = usersRes.data.find(
      u => u?.Name && u.Name.toLowerCase() === raw.toLowerCase() && u.Id
    );
    if (match) {
      userResolveCache.set(cacheKey, match.Id);
      return { ok: true, userId: match.Id, errorCode: null, errorMessage: null };
    }
  }

  if (!pubRes.ok && pubRes.errorCode && pubRes.errorCode !== "NOT_FOUND") {
    return { ok: false, userId: null, errorCode: pubRes.errorCode, errorMessage: pubRes.errorMessage };
  }

  return { ok: false, userId: null, errorCode: "USER_NOT_FOUND", errorMessage: "Configured Emby user could not be resolved" };
}

/**
 * Fetches and caches the Emby server display name from /System/Info/Public.
 * Uses config.streamName directly if explicitly configured.
 * @param {object} config
 * @returns {Promise<string>}
 */
async function getServerDisplayName(config) {
  if (config?.streamName) {
    return config.streamName;
  }
  if (!config?.serverUrl) {
    return "Emby";
  }

  const cached = serverInfoCache.get(config.serverUrl);
  if (cached) return cached;

  const infoRes = await makeApiRequestDetailed(`${config.serverUrl}/System/Info/Public`, {}, config, { skipAuth: true });
  if (infoRes.ok && infoRes.data?.ServerName) {
    const display = formatServerDisplayName(infoRes.data.ServerName);
    serverInfoCache.set(config.serverUrl, display);
    return display;
  }

  return "Emby";
}

/**
 * Performs harmless read-only validation of connectivity, authentication, user access, and library access.
 * Never returns sensitive credentials.
 * @param {object} config
 * @returns {Promise<object>}
 */
async function validateConnection(config) {
  if (!config?.serverUrl || !config?.userId || !config?.accessToken) {
    return {
      ok: false,
      errorCode: "UNCONFIGURED",
      errorMessage: "EMBY_SERVER_URL, EMBY_USER_ID, and EMBY_ACCESS_TOKEN are required"
    };
  }

  const pubRes = await makeApiRequestDetailed(`${config.serverUrl}/System/Info/Public`, {}, config, { skipAuth: true });
  if (!pubRes.ok) {
    return {
      ok: false,
      errorCode: pubRes.errorCode,
      errorMessage: pubRes.errorMessage
    };
  }

  const userResolution = await resolveEffectiveUserId(config);
  if (!userResolution.ok) {
    return {
      ok: false,
      errorCode: userResolution.errorCode,
      errorMessage: userResolution.errorMessage
    };
  }

  const effectiveUserId = userResolution.userId;
  const userRes = await makeApiRequestDetailed(`${config.serverUrl}/Users/${encodeURIComponent(effectiveUserId)}`, {}, config);
  if (!userRes.ok) {
    return {
      ok: false,
      errorCode: userRes.errorCode,
      errorMessage: userRes.errorMessage
    };
  }

  const libRes = await makeApiRequestDetailed(
    `${config.serverUrl}/Users/${encodeURIComponent(effectiveUserId)}/Items`,
    { IncludeItemTypes: "Movie,Series", Recursive: true, Limit: 1, Fields: "ProviderIds" },
    config
  );
  if (!libRes.ok) {
    return {
      ok: false,
      errorCode: libRes.errorCode,
      errorMessage: libRes.errorMessage
    };
  }

  return {
    ok: true,
    serverName: pubRes.data?.ServerName || null,
    displayName: config.streamName || formatServerDisplayName(pubRes.data?.ServerName),
    embyVersion: pubRes.data?.Version || null,
    userName: userRes.data?.Name || null,
    userId: effectiveUserId,
    canAccessLibrary: true,
    totalItemsSampled: libRes.data?.TotalRecordCount ?? null,
    errorCode: null,
    errorMessage: null
  };
}

function buildProviderIdFormats(imdbId, tmdbId, tvdbId, anidbId) {
  const formats = [];
  if (imdbId) {
    formats.push(`imdb.${imdbId}`);
    const numeric = imdbId.replace(/^tt/i, "");
    if (numeric && numeric !== imdbId) {
      formats.push(`imdb.${numeric}`);
    }
  } else if (tmdbId) {
    formats.push(`tmdb.${tmdbId}`);
  } else if (tvdbId) {
    formats.push(`tvdb.${tvdbId}`);
  } else if (anidbId) {
    formats.push(`anidb.${anidbId}`);
  }
  return formats;
}

async function findMovieItems(imdbId, tmdbId, tvdbId, anidbId, config, effectiveUserId) {
  const primaryId = imdbId || tmdbId || tvdbId || anidbId;
  if (!primaryId) return { ok: true, items: [], errorCode: null, errorMessage: null };

  const cacheKey = `${effectiveUserId}:movie:${primaryId}`;
  const cached = itemLookupCache.get(cacheKey);
  if (cached) {
    return { ok: true, items: cached, errorCode: null, errorMessage: null };
  }

  const baseParams = {
    IncludeItemTypes: common.ITEM_TYPE_MOVIE,
    Recursive: true,
    Fields: common.DEFAULT_FIELDS,
    Limit: 10,
    Filters: "IsNotFolder"
  };

  const formats = buildProviderIdFormats(imdbId, tmdbId, tvdbId, anidbId);
  const foundItems = [];

  for (const fmt of formats) {
    const res = await makeApiRequestDetailed(
      `${config.serverUrl}/Users/${encodeURIComponent(effectiveUserId)}/Items`,
      { ...baseParams, AnyProviderIdEquals: fmt },
      config
    );
    if (!res.ok) {
      return { ok: false, items: [], errorCode: res.errorCode, errorMessage: res.errorMessage };
    }
    const items = res.data?.Items || [];
    const matches = items.filter(i => common._isMatchingProviderId(i.ProviderIds, imdbId, tmdbId, tvdbId, anidbId));
    if (matches.length > 0) {
      foundItems.push(...matches);
      break;
    }
  }

  if (foundItems.length > 0) {
    itemLookupCache.set(cacheKey, foundItems);
  }

  return { ok: true, items: foundItems, errorCode: null, errorMessage: null };
}

async function findSeriesItems(imdbId, tmdbId, tvdbId, anidbId, config, effectiveUserId) {
  const primaryId = imdbId || tmdbId || tvdbId || anidbId;
  if (!primaryId) return { ok: true, items: [], errorCode: null, errorMessage: null };

  const cacheKey = `${effectiveUserId}:series:${primaryId}`;
  const cached = itemLookupCache.get(cacheKey);
  if (cached) {
    return { ok: true, items: cached, errorCode: null, errorMessage: null };
  }

  const baseParams = {
    IncludeItemTypes: common.ITEM_TYPE_SERIES,
    Recursive: true,
    Fields: "ProviderIds,Name,Id,Type",
    Limit: 5
  };

  const formats = buildProviderIdFormats(imdbId, tmdbId, tvdbId, anidbId);
  const foundSeries = [];

  for (const fmt of formats) {
    const res = await makeApiRequestDetailed(
      `${config.serverUrl}/Users/${encodeURIComponent(effectiveUserId)}/Items`,
      { ...baseParams, AnyProviderIdEquals: fmt },
      config
    );
    if (!res.ok) {
      return { ok: false, items: [], errorCode: res.errorCode, errorMessage: res.errorMessage };
    }
    const items = res.data?.Items || [];
    const matches = items.filter(s => common._isMatchingProviderId(s.ProviderIds, imdbId, tmdbId, tvdbId, anidbId));
    if (matches.length > 0) {
      foundSeries.push(...matches);
      break;
    }
  }

  if (foundSeries.length > 0) {
    itemLookupCache.set(cacheKey, foundSeries);
  }

  return { ok: true, items: foundSeries, errorCode: null, errorMessage: null };
}

async function findEpisodeItems(parentSeriesItem, seasonNumber, episodeNumber, config, effectiveUserId) {
  const episodesCacheKey = `${effectiveUserId}:${parentSeriesItem.Id}:s${seasonNumber}:episodes`;
  let episodesData = hierarchyCache.get(episodesCacheKey);

  if (!episodesData) {
    const epRes = await makeApiRequestDetailed(
      `${config.serverUrl}/Shows/${encodeURIComponent(parentSeriesItem.Id)}/Episodes`,
      { Season: seasonNumber, UserId: effectiveUserId, Fields: common.DEFAULT_FIELDS },
      config
    );
    if (!epRes.ok && epRes.errorCode !== "NOT_FOUND") {
      return { ok: false, items: [], errorCode: epRes.errorCode, errorMessage: epRes.errorMessage };
    }
    episodesData = epRes.data;

    if (!episodesData?.Items?.length) {
      const seasonsCacheKey = `${effectiveUserId}:${parentSeriesItem.Id}:seasons`;
      let seasonsData = hierarchyCache.get(seasonsCacheKey);
      if (!seasonsData) {
        const sRes = await makeApiRequestDetailed(
          `${config.serverUrl}/Shows/${encodeURIComponent(parentSeriesItem.Id)}/Seasons`,
          { UserId: effectiveUserId, Fields: "Id,IndexNumber,Name" },
          config
        );
        if (!sRes.ok && sRes.errorCode !== "NOT_FOUND") {
          return { ok: false, items: [], errorCode: sRes.errorCode, errorMessage: sRes.errorMessage };
        }
        seasonsData = sRes.data;
        if (seasonsData?.Items?.length > 0) {
          hierarchyCache.set(seasonsCacheKey, seasonsData);
        }
      }

      const targetSeason = seasonsData?.Items?.find(s => s.IndexNumber === seasonNumber);
      if (targetSeason) {
        const sEpRes = await makeApiRequestDetailed(
          `${config.serverUrl}/Shows/${encodeURIComponent(parentSeriesItem.Id)}/Episodes`,
          { SeasonId: targetSeason.Id, UserId: effectiveUserId, Fields: common.DEFAULT_FIELDS },
          config
        );
        if (!sEpRes.ok && sEpRes.errorCode !== "NOT_FOUND") {
          return { ok: false, items: [], errorCode: sEpRes.errorCode, errorMessage: sEpRes.errorMessage };
        }
        episodesData = sEpRes.data;
      }
    }

    if (episodesData?.Items?.length > 0) {
      hierarchyCache.set(episodesCacheKey, episodesData);
    }
  }

  if (!episodesData?.Items?.length) {
    return { ok: true, items: [], errorCode: null, errorMessage: null };
  }

  const matches = episodesData.Items.filter(ep =>
    ep.IndexNumber === episodeNumber &&
    (ep.ParentIndexNumber === seasonNumber || ep.ParentIndexNumber === undefined)
  );

  return { ok: true, items: matches, errorCode: null, errorMessage: null };
}

function buildStreamsFromMediaSources(item, mediaSources, seriesName, config) {
  const streams = [];
  for (const source of mediaSources) {
    if (!source || !source.Id) continue;

    const videoStream = source.MediaStreams?.find(ms => ms.Type === "Video");
    const audioStream = source.MediaStreams?.find(ms => ms.Type === "Audio" && ms.IsDefault)
                     || source.MediaStreams?.find(ms => ms.Type === "Audio");
    const subtitleStreams = (source.MediaStreams || [])
      .filter(ms => ms.Type === "Subtitle" && common.isSupportedTextSubtitle(ms));

    const mediaInfo = common.safeExtractMediaInfo(source, videoStream, audioStream);
    const streamDescription = common.buildStreamDescription(mediaInfo);
    const container = common.normalizeContainer(source.Container, source.Path);

    let qualityTitle = "";
    if (videoStream) {
      qualityTitle = videoStream.DisplayTitle || "";
      if (videoStream.Width && videoStream.Height) {
        if (!qualityTitle.toLowerCase().includes(`${videoStream.Height}p`) && !qualityTitle.toLowerCase().includes(`${videoStream.Width}x${videoStream.Height}`)) {
          qualityTitle = (qualityTitle ? `${qualityTitle} ` : "") + `${videoStream.Height}p`;
        }
      }
      if (videoStream.Codec && !qualityTitle.toLowerCase().includes(videoStream.Codec.toLowerCase())) {
        qualityTitle = (qualityTitle ? `${qualityTitle} ` : "") + videoStream.Codec.toUpperCase();
      }
    } else if (container) {
      qualityTitle = container.toUpperCase();
    }
    qualityTitle = qualityTitle || source.Name || "Direct Play";

    const directPlayUrl = `${config.serverUrl}/Videos/${encodeURIComponent(item.Id)}/stream.${encodeURIComponent(container)}?MediaSourceId=${encodeURIComponent(source.Id)}&Static=true&api_key=${encodeURIComponent(config.accessToken)}&DeviceId=${DEVICE_ID}`;

    const subtitles = subtitleStreams.map(sub => {
      const format = common.getSubtitleFormat(sub);
      return {
        id: `sub-${item.Id}-${source.Id}-${sub.Index}`,
        lang: sub.Language || "und",
        url: `${config.serverUrl}/Videos/${encodeURIComponent(item.Id)}/${encodeURIComponent(source.Id)}/Subtitles/${sub.Index}/Stream.${format}?api_key=${encodeURIComponent(config.accessToken)}`
      };
    });

    streams.push({
      directPlayUrl,
      itemName: item.Name,
      seriesName,
      seasonNumber: item.Type === common.ITEM_TYPE_EPISODE ? item.ParentIndexNumber : null,
      episodeNumber: item.Type === common.ITEM_TYPE_EPISODE ? item.IndexNumber : null,
      itemId: item.Id,
      itemType: item.Type,
      mediaSourceId: source.Id,
      container,
      videoCodec: videoStream?.Codec || source.VideoCodec || null,
      audioCodec: audioStream?.Codec || null,
      qualityTitle,
      subtitles,
      streamDescription,
      mediaInfo
    });
  }
  return streams;
}

async function getPlaybackStreams(item, seriesName, config, effectiveUserId) {
  // Reuse MediaSources already returned with MediaStreams to avoid extra HTTP round-trips
  const inlineSources = Array.isArray(item.MediaSources) ? item.MediaSources : [];
  const hasCompleteInlineSources = inlineSources.length > 0 &&
    inlineSources.some(s => Array.isArray(s.MediaStreams) && s.MediaStreams.length > 0);

  if (hasCompleteInlineSources) {
    return {
      ok: true,
      streams: buildStreamsFromMediaSources(item, inlineSources, seriesName, config),
      errorCode: null,
      errorMessage: null
    };
  }

  const pbRes = await makeApiRequestDetailed(
    `${config.serverUrl}/Items/${encodeURIComponent(item.Id)}/PlaybackInfo`,
    { UserId: effectiveUserId },
    config
  );

  if (!pbRes.ok) {
    return { ok: false, streams: [], errorCode: pbRes.errorCode || "PLAYBACK_ERROR", errorMessage: pbRes.errorMessage };
  }

  const sources = pbRes.data?.MediaSources || [];
  if (sources.length === 0) {
    return { ok: true, streams: [], errorCode: null, errorMessage: null };
  }

  return {
    ok: true,
    streams: buildStreamsFromMediaSources(item, sources, seriesName, config),
    errorCode: null,
    errorMessage: null
  };
}

/**
 * Resolves streams for a Stremio movie or episode ID with full status reporting.
 * Strictly read-only.
 * @param {string} idOrExternalId
 * @param {object} config
 * @param {string|null} [typeHint=null]
 * @returns {Promise<{ok: boolean, streams: Array<object>, status: string, serverDisplayName: string, errorMessage: string|null}>}
 */
async function getStreamDetailed(idOrExternalId, config, typeHint = null) {
  if (!config?.serverUrl || !config?.userId || !config?.accessToken) {
    return {
      ok: false,
      streams: [],
      status: "unconfigured",
      serverDisplayName: config?.streamName || "Emby",
      errorMessage: "Addon is not configured with Emby server credentials"
    };
  }

  const parsedId = common.parseMediaId(idOrExternalId, typeHint);
  if (!parsedId) {
    return {
      ok: false,
      streams: [],
      status: "invalid_id",
      serverDisplayName: config?.streamName || "Emby",
      errorMessage: "Unsupported or invalid external ID format"
    };
  }

  if (typeHint === "series" && parsedId.itemType !== common.ITEM_TYPE_EPISODE) {
    return {
      ok: true,
      streams: [],
      status: "not_found",
      serverDisplayName: config?.streamName || "Emby",
      errorMessage: null
    };
  }

  const userRes = await resolveEffectiveUserId(config);
  if (!userRes.ok) {
    return {
      ok: false,
      streams: [],
      status: userRes.errorCode.toLowerCase(),
      serverDisplayName: config?.streamName || "Emby",
      errorMessage: userRes.errorMessage
    };
  }
  const effectiveUserId = userRes.userId;

  const cacheKey = `${effectiveUserId}:${typeHint || "any"}:${idOrExternalId}`;
  const cached = streamCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const serverDisplayName = await getServerDisplayName(config);
  let allStreams = [];

  if (parsedId.itemType === common.ITEM_TYPE_MOVIE) {
    const movieRes = await findMovieItems(parsedId.imdbId, parsedId.tmdbId, parsedId.tvdbId, parsedId.anidbId, config, effectiveUserId);
    if (!movieRes.ok) {
      return { ok: false, streams: [], status: movieRes.errorCode.toLowerCase(), serverDisplayName, errorMessage: movieRes.errorMessage };
    }
    if (movieRes.items.length === 0) {
      return { ok: true, streams: [], status: "not_found", serverDisplayName, errorMessage: null };
    }

    const pbResults = await Promise.all(
      movieRes.items.map(item => getPlaybackStreams(item, null, config, effectiveUserId))
    );
    let firstErr = null;
    for (const r of pbResults) {
      if (r.ok) allStreams.push(...r.streams);
      else if (!firstErr) firstErr = r;
    }
    if (allStreams.length === 0 && firstErr) {
      return { ok: false, streams: [], status: firstErr.errorCode.toLowerCase(), serverDisplayName, errorMessage: firstErr.errorMessage };
    }
  } else if (parsedId.itemType === common.ITEM_TYPE_EPISODE) {
    const seriesRes = await findSeriesItems(parsedId.imdbId, parsedId.tmdbId, parsedId.tvdbId, parsedId.anidbId, config, effectiveUserId);
    if (!seriesRes.ok) {
      return { ok: false, streams: [], status: seriesRes.errorCode.toLowerCase(), serverDisplayName, errorMessage: seriesRes.errorMessage };
    }
    if (seriesRes.items.length === 0) {
      return { ok: true, streams: [], status: "not_found", serverDisplayName, errorMessage: null };
    }

    const episodeGroups = await Promise.all(
      seriesRes.items.map(series =>
        findEpisodeItems(series, parsedId.seasonNumber, parsedId.episodeNumber, config, effectiveUserId)
          .then(res => ({ series, res }))
      )
    );

    const matchedEpisodes = [];
    let firstErr = null;
    for (const { series, res } of episodeGroups) {
      if (!res.ok && !firstErr) firstErr = res;
      if (res.ok && res.items.length > 0) {
        for (const ep of res.items.slice(0, 5)) {
          matchedEpisodes.push({ ep, seriesName: series.Name });
        }
      }
    }

    if (matchedEpisodes.length === 0) {
      if (firstErr) {
        return { ok: false, streams: [], status: firstErr.errorCode.toLowerCase(), serverDisplayName, errorMessage: firstErr.errorMessage };
      }
      return { ok: true, streams: [], status: "not_found", serverDisplayName, errorMessage: null };
    }

    const pbResults = await Promise.all(
      matchedEpisodes.map(({ ep, seriesName }) => getPlaybackStreams(ep, seriesName, config, effectiveUserId))
    );
    for (const r of pbResults) {
      if (r.ok) allStreams.push(...r.streams);
      else if (!firstErr) firstErr = r;
    }
    if (allStreams.length === 0 && firstErr) {
      return { ok: false, streams: [], status: firstErr.errorCode.toLowerCase(), serverDisplayName, errorMessage: firstErr.errorMessage };
    }
  }

  const sorted = common.deduplicateAndSortStreams(allStreams);
  const result = {
    ok: true,
    streams: sorted,
    status: sorted.length > 0 ? "ok" : "not_found",
    serverDisplayName,
    errorMessage: null
  };

  if (sorted.length > 0) {
    streamCache.set(cacheKey, result);
  }

  return result;
}

/**
 * Simplified wrapper returning array of streams or null.
 * @param {string} idOrExternalId
 * @param {object} config
 * @param {string|null} [typeHint=null]
 * @returns {Promise<Array<object>|null>}
 */
async function getStream(idOrExternalId, config, typeHint = null) {
  const result = await getStreamDetailed(idOrExternalId, config, typeHint);
  return result.streams.length > 0 ? result.streams : null;
}

module.exports = {
  makeApiRequestDetailed,
  resolveEffectiveUserId,
  getServerDisplayName,
  validateConnection,
  findMovieItems,
  findSeriesItems,
  findEpisodeItems,
  getPlaybackStreams,
  getStreamDetailed,
  getStream,
  closeHttpAgents,
  parseMediaId: common.parseMediaId,
  deduplicateAndSortStreams: common.deduplicateAndSortStreams
};
