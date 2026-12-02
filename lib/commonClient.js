const path = require("path");

// --- Constants ---
const ITEM_TYPE_MOVIE = "Movie";
const ITEM_TYPE_EPISODE = "Episode";
const ITEM_TYPE_SERIES = "Series";
const DEFAULT_FIELDS = "ProviderIds,Name,MediaSources,Path,Id,IndexNumber,ParentIndexNumber,Type";

// Text subtitle codecs that Emby can serve directly as text streams
const CODEC_FORMAT_MAP = {
  subrip: "srt",
  srt: "srt",
  webvtt: "vtt",
  vtt: "vtt",
  ass: "ass",
  ssa: "ssa",
  smi: "smi",
  sami: "smi",
  mov_text: "srt",
  tx3g: "srt",
  subviewer: "srt",
  microdvd: "srt"
};

// Bitmap subtitle codecs that cannot be converted cleanly to .srt
const BITMAP_SUBTITLE_CODECS = new Set([
  "pgssub",
  "pgs",
  "hdmv_pgs_subtitle",
  "dvdsub",
  "dvd_subtitle",
  "dvbsub",
  "dvb_subtitle",
  "vobsub",
  "xsub"
]);

/**
 * Checks if provider IDs match any of the requested external IDs (case-insensitive keys).
 * @param {object} providerIds
 * @param {string|null} imdbIdToMatch
 * @param {string|null} tmdbIdToMatch
 * @param {string|null} tvdbIdToMatch
 * @param {string|null} anidbIdToMatch
 * @returns {boolean}
 */
function _isMatchingProviderId(providerIds, imdbIdToMatch, tmdbIdToMatch, tvdbIdToMatch, anidbIdToMatch) {
  if (!providerIds || typeof providerIds !== "object") return false;

  const normalized = {};
  for (const [k, v] of Object.entries(providerIds)) {
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      normalized[k.toLowerCase()] = String(v).trim();
    }
  }

  if (imdbIdToMatch) {
    const targetImdb = String(imdbIdToMatch).trim().toLowerCase();
    const numericImdb = targetImdb.replace(/^tt/, "");
    const foundImdb = (normalized.imdb || "").toLowerCase();
    if (foundImdb && (foundImdb === targetImdb || (numericImdb && foundImdb === numericImdb))) {
      return true;
    }
  }

  if (tmdbIdToMatch && normalized.tmdb === String(tmdbIdToMatch).trim()) {
    return true;
  }

  if (tvdbIdToMatch && normalized.tvdb === String(tvdbIdToMatch).trim()) {
    return true;
  }

  if (anidbIdToMatch && normalized.anidb === String(anidbIdToMatch).trim()) {
    return true;
  }

  return false;
}

/**
 * Parses a Stremio-style external ID into components.
 * Supports:
 * - "tt1234567", "tt1234567:1:2"
 * - "imdb:tt1234567", "imdb:1234567", "imdb:tt1234567:1:2"
 * - "tmdb:12345", "tmdb12345", "tmdb:12345:1:2", "tmdb12345:1:2"
 * - "tvdb:12345", "tvdb12345", "tvdb:12345:1:2", "tvdb12345:1:2"
 * - "anidb:12345", "anidb12345", "anidb:12345:1:2", "anidb12345:1:2"
 * @param {string} idOrExternalId
 * @param {string|null} [typeHint=null]
 * @returns {object|null}
 */
function parseMediaId(idOrExternalId, typeHint = null) {
  if (!idOrExternalId || typeof idOrExternalId !== "string") return null;

  let decoded = idOrExternalId.trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // Keep original string if malformed percent encoding
  }
  if (!decoded) return null;

  const parts = decoded.split(":");
  let basePart = parts[0];
  let itemType = (typeHint === "series" || typeHint === "tv") ? ITEM_TYPE_SERIES : ITEM_TYPE_MOVIE;
  let seasonNumber = null;
  let episodeNumber = null;

  const parseEpisodePair = (sStr, eStr) => {
    if (!/^\d+$/.test(sStr) || !/^\d+$/.test(eStr)) return null;
    const s = parseInt(sStr, 10);
    const e = parseInt(eStr, 10);
    if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e < 0) return null;
    return { s, e };
  };

  if (parts.length === 4) {
    // prefix:id:season:episode (e.g., tmdb:108545:1:1 or imdb:tt13016388:1:1)
    const prefix = parts[0].toLowerCase();
    const idVal = parts[1];
    if (!idVal || !["imdb", "tmdb", "tvdb", "anidb"].includes(prefix)) return null;
    const se = parseEpisodePair(parts[2], parts[3]);
    if (!se) return null;
    itemType = ITEM_TYPE_EPISODE;
    seasonNumber = se.s;
    episodeNumber = se.e;
    basePart = `${prefix}:${idVal}`;
  } else if (parts.length === 3) {
    // baseId:season:episode (e.g., tt13016388:1:1 or tmdb108545:1:1)
    const se = parseEpisodePair(parts[1], parts[2]);
    if (!se) return null;
    itemType = ITEM_TYPE_EPISODE;
    seasonNumber = se.s;
    episodeNumber = se.e;
    basePart = parts[0];
  } else if (parts.length === 2) {
    // prefix:id (e.g., tmdb:108545 or imdb:tt13016388)
    const prefix = parts[0].toLowerCase();
    const idVal = parts[1];
    if (!idVal || !["imdb", "tmdb", "tvdb", "anidb"].includes(prefix)) return null;
    basePart = `${prefix}:${idVal}`;
  } else if (parts.length !== 1) {
    return null;
  }

  let baseId = "";
  let imdbId = null;
  let tmdbId = null;
  let tvdbId = null;
  let anidbId = null;

  const colonIdx = basePart.indexOf(":");
  if (colonIdx !== -1) {
    const prefix = basePart.slice(0, colonIdx).toLowerCase();
    const idVal = basePart.slice(colonIdx + 1).trim();
    if (!idVal) return null;

    if (prefix === "imdb") {
      const normalizedImdb = /^tt\d+$/i.test(idVal)
        ? idVal.toLowerCase()
        : (/^\d+$/.test(idVal) ? `tt${idVal}` : null);
      if (!normalizedImdb) return null;
      imdbId = normalizedImdb;
      baseId = normalizedImdb;
    } else if (prefix === "tmdb" && /^\d+$/.test(idVal)) {
      tmdbId = idVal;
      baseId = `tmdb${idVal}`;
    } else if (prefix === "tvdb" && /^\d+$/.test(idVal)) {
      tvdbId = idVal;
      baseId = `tvdb${idVal}`;
    } else if (prefix === "anidb" && /^\d+$/.test(idVal)) {
      anidbId = idVal;
      baseId = `anidb${idVal}`;
    } else {
      return null;
    }
  } else if (/^tt\d+$/i.test(basePart)) {
    imdbId = basePart.toLowerCase();
    baseId = imdbId;
  } else if (/^imdb(?:tt)?\d+$/i.test(basePart)) {
    const rest = basePart.slice(4);
    imdbId = rest.toLowerCase().startsWith("tt") ? rest.toLowerCase() : `tt${rest}`;
    baseId = imdbId;
  } else if (/^tmdb\d+$/i.test(basePart)) {
    tmdbId = basePart.slice(4);
    baseId = `tmdb${tmdbId}`;
  } else if (/^tvdb\d+$/i.test(basePart)) {
    tvdbId = basePart.slice(4);
    baseId = `tvdb${tvdbId}`;
  } else if (/^anidb\d+$/i.test(basePart)) {
    anidbId = basePart.slice(5);
    baseId = `anidb${anidbId}`;
  } else {
    return null;
  }

  return {
    baseId,
    itemType,
    seasonNumber,
    episodeNumber,
    imdbId,
    tmdbId,
    tvdbId,
    anidbId
  };
}

/**
 * Picks a clean single container extension for Emby's /Videos/{id}/stream.<ext> endpoint.
 * @param {string|null|undefined} container
 * @param {string|null|undefined} filePath
 * @returns {string}
 */
function normalizeContainer(container, filePath) {
  const pathExt = filePath ? path.extname(String(filePath)).replace(/^\./, "").toLowerCase() : "";
  if (container && typeof container === "string") {
    const parts = container.split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
    if (parts.length === 1) return parts[0];
    if (parts.length > 1) {
      if (pathExt && parts.includes(pathExt)) return pathExt;
      if (parts.includes("mp4")) return "mp4";
      if (parts.includes("mkv") || parts.includes("matroska")) return "mkv";
      return parts[0];
    }
  }
  return pathExt || "mkv";
}

function isSupportedTextSubtitle(subStream) {
  if (!subStream || !subStream.Codec) return false;
  const codec = String(subStream.Codec).trim().toLowerCase();
  if (BITMAP_SUBTITLE_CODECS.has(codec)) return false;
  return Boolean(CODEC_FORMAT_MAP[codec]);
}

function getSubtitleFormat(subStream) {
  const codec = String(subStream?.Codec || "").trim().toLowerCase();
  return CODEC_FORMAT_MAP[codec] || "srt";
}

// --- Stream Enrichment Helpers ---

function getQualityTag(videoStream) {
  if (!videoStream) return "Unknown";

  const height = videoStream.Height;
  const width = videoStream.Width;
  const displayTitle = videoStream.DisplayTitle || "";

  const resolutionMatch = displayTitle.match(/\b(\d+k|4k|2160p|1440p|1080p|720p|576p|480p|sd)\b/i);
  if (resolutionMatch) {
    const resolution = resolutionMatch[1].toUpperCase();
    if (resolution.includes("4K") || resolution.includes("2160")) return "4K";
    if (resolution.includes("1440")) return "1440p";
    if (resolution.includes("1080")) return "1080p";
    if (resolution.includes("720")) return "720p";
    if (resolution.includes("576")) return "576p";
    if (resolution.includes("480")) return "480p";
    if (resolution.includes("SD")) return "SD";
  }

  if (!width && !height) return "Unknown";

  if (width >= 3840 || height >= 2160) {
    if (width >= 4096) return "4K DCI";
    if (width >= 3840) return "4K";
    return "2160p";
  }

  if (height >= 1440) return "1440p";
  if (height >= 1080) return "1080p";
  if (height >= 720) return "720p";
  if (height >= 576) return "576p";
  if (height >= 480) return "480p";

  return "SD";
}

function getResolutionDimensions(videoStream) {
  if (!videoStream) return null;
  const width = videoStream.Width;
  const height = videoStream.Height;
  return (width && height) ? `${width}x${height}` : null;
}

function getVideoTag(videoStream) {
  if (!videoStream) return "";

  const codec = videoStream.Codec?.toUpperCase();
  const profile = videoStream.Profile;

  const codecMap = {
    H264: "H.264",
    H265: "HEVC",
    HEVC: "HEVC",
    VP8: "VP8",
    VP9: "VP9",
    AV1: "AV1",
    MPEG2VIDEO: "MPEG-2",
    VC1: "VC-1"
  };

  const displayCodec = codecMap[codec] || codec || "";
  if (!displayCodec) return "";

  if (profile && ["Main10", "High10", "Main 10"].some(p => profile.includes(p))) {
    return `${displayCodec} 10bit`;
  }

  return displayCodec;
}

function getHdrTag(videoStream) {
  if (!videoStream) return null;

  switch (videoStream.ExtendedVideoType) {
    case "Hdr10": return "HDR10";
    case "Hdr10Plus": return "HDR10+";
    case "HyperLogGamma": return "HLG";
    case "DolbyVision": return "DV";
    default: break;
  }

  if (videoStream.ColorTransfer === "smpte2084") return "HDR10";
  if (videoStream.ColorTransfer === "arib-std-b67") return "HLG";
  if (videoStream.IsHDR === true) return "HDR";

  return null;
}

function getAudioTag(audioStream) {
  if (!audioStream) return "";

  const codec = audioStream.Codec?.toUpperCase();
  const channels = audioStream.Channels;

  const codecMap = {
    AAC: "AAC",
    AC3: "DD",
    EAC3: "DD+",
    DTS: "DTS",
    DTSHD: "DTS-HD",
    TRUEHD: "TrueHD",
    FLAC: "FLAC",
    OPUS: "Opus",
    MP3: "MP3",
    VORBIS: "Vorbis",
    PCM: "PCM"
  };

  const displayCodec = codecMap[codec] || codec || "";
  if (!displayCodec && !channels) return "";

  let channelStr = "";
  if (channels === 1) channelStr = "Mono";
  else if (channels === 2) channelStr = "2.0";
  else if (channels === 6) channelStr = "5.1";
  else if (channels === 8) channelStr = "7.1";
  else if (channels) channelStr = `${channels}ch`;

  if (displayCodec && channelStr) return `${displayCodec} ${channelStr}`;
  return displayCodec || channelStr;
}

function getContainerTag(container) {
  if (!container) return "";
  return String(container).toUpperCase();
}

function isRemux(source) {
  if (!source) return false;
  const srcPath = source.Path?.toLowerCase() || "";
  const srcName = source.Name?.toLowerCase() || "";
  return srcPath.includes("remux") || srcName.includes("remux");
}

function formatBitrate(bps) {
  if (!bps || bps <= 0) return null;
  const mbps = (bps / 1000000).toFixed(1);
  return `${mbps}Mbps`;
}

function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return null;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = bytes;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }

  const decimals = unitIndex >= 3 ? 1 : 0;
  return `${size.toFixed(decimals)}${units[unitIndex]}`;
}

function buildStreamDescription(mediaInfo) {
  const lines = [];

  const resolutionLine = [];
  if (mediaInfo.qualityTag && mediaInfo.qualityTag !== "Unknown") {
    resolutionLine.push(mediaInfo.qualityTag);
  }
  if (mediaInfo.resolutionDimensions) {
    resolutionLine.push(mediaInfo.resolutionDimensions);
  }
  if (resolutionLine.length > 0) {
    lines.push(resolutionLine.join(" • "));
  }

  const typeLine = [];
  if (mediaInfo.hdrTag) {
    typeLine.push(mediaInfo.hdrTag);
  }
  if (mediaInfo.videoTag) {
    typeLine.push(mediaInfo.videoTag);
  }
  if (typeLine.length > 0) {
    lines.push(typeLine.join(" • "));
  }

  if (mediaInfo.isRemux) {
    lines.push("REMUX");
  }

  if (mediaInfo.audioTag) {
    lines.push(mediaInfo.audioTag);
  }

  const fileLine = [];
  if (mediaInfo.container) {
    fileLine.push(mediaInfo.container);
  }
  if (mediaInfo.bitrateFormatted) {
    fileLine.push(mediaInfo.bitrateFormatted);
  }
  if (mediaInfo.sizeFormatted) {
    fileLine.push(mediaInfo.sizeFormatted);
  }
  if (fileLine.length > 0) {
    lines.push(fileLine.join(" • "));
  }

  return lines.join("\n") || "Direct Play";
}

function safeExtractMediaInfo(source, videoStream, audioStream) {
  const cleanContainer = normalizeContainer(source?.Container, source?.Path);
  try {
    return {
      qualityTag: getQualityTag(videoStream),
      resolutionDimensions: getResolutionDimensions(videoStream),
      videoTag: getVideoTag(videoStream),
      videoCodec: videoStream?.Codec || null,
      hdrTag: getHdrTag(videoStream),
      audioTag: getAudioTag(audioStream),
      audioCodec: audioStream?.Codec || null,
      container: getContainerTag(cleanContainer),
      isRemux: isRemux(source),
      bitrate: source?.Bitrate || null,
      bitrateFormatted: formatBitrate(source?.Bitrate),
      size: source?.Size || null,
      sizeFormatted: formatFileSize(source?.Size),
      filename: source?.Path?.split(/[\\/]/).pop() || source?.Name || undefined,
      supportsDirectPlay: source?.SupportsDirectPlay === true,
      supportsDirectStream: source?.SupportsDirectStream === true
    };
  } catch {
    return {
      qualityTag: "Unknown",
      resolutionDimensions: null,
      videoTag: "",
      hdrTag: null,
      audioTag: "",
      container: getContainerTag(cleanContainer),
      isRemux: false,
      bitrateFormatted: null,
      sizeFormatted: null,
      filename: source?.Path?.split(/[\\/]/).pop() || source?.Name || undefined,
      supportsDirectPlay: source?.SupportsDirectPlay === true,
      supportsDirectStream: source?.SupportsDirectStream === true
    };
  }
}

function buildStreamFingerprint(stream) {
  const info = stream?.mediaInfo || {};
  return [
    info.qualityTag || "",
    info.resolutionDimensions || "",
    info.hdrTag || "",
    info.videoTag || "",
    info.isRemux ? "remux" : "",
    info.audioTag || "",
    info.container || "",
    info.size ?? (info.filename || "")
  ].join("|");
}

function deduplicateAndSortStreams(streams) {
  if (!streams || streams.length === 0) return [];

  const uniqueBySource = Array.from(
    new Map(streams.map(stream => [stream.mediaSourceId || stream.directPlayUrl, stream])).values()
  );

  const resOrder = {
    "4K DCI": 0,
    "4K": 1,
    "2160p": 2,
    "1440p": 3,
    "1080p": 4,
    "720p": 5,
    "576p": 6,
    "480p": 7,
    "360p": 8,
    "SD": 9,
    "Unknown": 10
  };

  uniqueBySource.sort((a, b) => {
    const aDirectPlay = a.mediaInfo?.supportsDirectPlay ?? false;
    const bDirectPlay = b.mediaInfo?.supportsDirectPlay ?? false;
    if (aDirectPlay !== bDirectPlay) return bDirectPlay ? 1 : -1;

    const aRes = resOrder[a.mediaInfo?.qualityTag] ?? 10;
    const bRes = resOrder[b.mediaInfo?.qualityTag] ?? 10;
    if (aRes !== bRes) return aRes - bRes;

    const aHdr = a.mediaInfo?.hdrTag ? 1 : 0;
    const bHdr = b.mediaInfo?.hdrTag ? 1 : 0;
    if (aHdr !== bHdr) return bHdr - aHdr;

    const aRemux = a.mediaInfo?.isRemux ? 1 : 0;
    const bRemux = b.mediaInfo?.isRemux ? 1 : 0;
    if (aRemux !== bRemux) return bRemux - aRemux;

    const bitrateDiff = (b.mediaInfo?.bitrate || 0) - (a.mediaInfo?.bitrate || 0);
    if (bitrateDiff !== 0) return bitrateDiff;

    return (b.subtitles?.length || 0) - (a.subtitles?.length || 0);
  });

  // Deduplicate identical releases indexed across multiple Emby library items
  const seenFingerprints = new Set();
  const deduped = [];
  for (const stream of uniqueBySource) {
    const fp = buildStreamFingerprint(stream);
    if (seenFingerprints.has(fp)) continue;
    seenFingerprints.add(fp);
    deduped.push(stream);
  }

  return deduped;
}

function shouldFilterStream(stream, hideStreamTypes) {
  if (!hideStreamTypes || hideStreamTypes.length === 0) return false;

  const mediaInfo = stream.mediaInfo || {};
  const qualityTag = mediaInfo.qualityTag || "";
  const hdrTag = mediaInfo.hdrTag || "";

  if (hideStreamTypes.includes("4K") && (qualityTag.includes("4K") || qualityTag === "2160p")) {
    return true;
  }
  if (hideStreamTypes.includes("1080p") && qualityTag === "1080p") {
    return true;
  }
  if (hideStreamTypes.includes("DV") && (hdrTag === "DV" || hdrTag === "DolbyVision")) {
    return true;
  }
  if (hideStreamTypes.includes("HDR") && hdrTag && (hdrTag.includes("HDR") || hdrTag === "HLG" || hdrTag === "DV" || hdrTag === "DolbyVision")) {
    return true;
  }
  return false;
}

module.exports = {
  ITEM_TYPE_MOVIE,
  ITEM_TYPE_EPISODE,
  ITEM_TYPE_SERIES,
  DEFAULT_FIELDS,
  CODEC_FORMAT_MAP,
  parseMediaId,
  _isMatchingProviderId,
  normalizeContainer,
  isSupportedTextSubtitle,
  getSubtitleFormat,
  getQualityTag,
  getResolutionDimensions,
  getVideoTag,
  getHdrTag,
  getAudioTag,
  getContainerTag,
  isRemux,
  formatBitrate,
  formatFileSize,
  buildStreamDescription,
  safeExtractMediaInfo,
  deduplicateAndSortStreams,
  shouldFilterStream
};
