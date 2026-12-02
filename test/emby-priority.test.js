const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { createApp, ADDON_ID, ADDON_NAME, ADDON_DESCRIPTION } = require("../index");
const { clearAllCaches } = require("../lib/cache");
const { parseMediaId, _isMatchingProviderId } = require("../lib/commonClient");
const { loadConfig, normalizeServerUrl, formatServerDisplayName } = require("../lib/config");
const { redactSecrets, redactServerUrl } = require("../lib/redact");
const embyClient = require("../lib/embyClient");

const SECRET_TOKEN = "super_secret_token_9876543210abcdef";
const TEST_USER_ID = "00112233445566778899aabbccddeeff";
const TEST_SERVER_URL = "https://emby.example.test";

async function startTestServer(app) {
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

function makeMockConfig(httpClient, overrides = {}) {
  return {
    serverUrl: TEST_SERVER_URL,
    userId: TEST_USER_ID,
    accessToken: SECRET_TOKEN,
    authType: "auto",
    streamName: "",
    includeSubtitles: true,
    hideStreamTypes: [],
    timeoutMs: 3000,
    enableSyncWrites: false,
    allowLegacyUrlConfig: false,
    configured: true,
    httpClient,
    ...overrides
  };
}

function createMockEmbyHttpClient() {
  return async ({ url, params }) => {
    if (url.endsWith("/System/Info/Public")) {
      return {
        status: 200,
        data: { ServerName: "RoarZone Media Server", Version: "4.9.3.0" }
      };
    }

    if (url.endsWith(`/Users/${TEST_USER_ID}`)) {
      return { status: 200, data: { Id: TEST_USER_ID, Name: "Test_Guest" } };
    }

    if (url.endsWith(`/Users/${TEST_USER_ID}/Items`)) {
      const providerQuery = params?.AnyProviderIdEquals || "";
      if (params?.Limit === 1) {
        return { status: 200, data: { Items: [], TotalRecordCount: 10 } };
      }
      if (params?.IncludeItemTypes === "Movie" && (providerQuery === "imdb.tt0092086" || providerQuery === "tmdb.8388")) {
        return {
          status: 200,
          data: {
            Items: [
              {
                Id: "mov100",
                Name: "Three Amigos",
                Type: "Movie",
                ProviderIds: { Imdb: "tt0092086", Tmdb: "8388" },
                MediaSources: [
                  {
                    Id: "ms_mov100_4k",
                    Container: "mkv",
                    Path: "/media/Three.Amigos.2160p.REMUX.mkv",
                    Size: 21474836480,
                    Bitrate: 45000000,
                    SupportsDirectPlay: true,
                    MediaStreams: [
                      { Type: "Video", Codec: "hevc", Profile: "Main 10", Width: 3840, Height: 2160, ExtendedVideoType: "Hdr10" },
                      { Type: "Audio", Codec: "truehd", Channels: 8, IsDefault: true },
                      { Type: "Subtitle", Index: 2, Codec: "subrip", Language: "eng" },
                      { Type: "Subtitle", Index: 3, Codec: "pgssub", Language: "eng" },
                      { Type: "Subtitle", Index: 4, Codec: "webvtt", Language: "spa" }
                    ]
                  }
                ]
              }
            ]
          }
        };
      }

      if (params?.IncludeItemTypes === "Series" && (providerQuery === "imdb.tt13016388" || providerQuery === "tmdb.108545" || providerQuery === "tvdb.411959")) {
        return {
          status: 200,
          data: {
            Items: [
              {
                Id: "ser200",
                Name: "3 Body Problem",
                Type: "Series",
                ProviderIds: { IMDB: "tt13016388", Tmdb: "108545", Tvdb: "411959" }
              }
            ]
          }
        };
      }

      return { status: 200, data: { Items: [] } };
    }

    if (url.endsWith("/Shows/ser200/Episodes")) {
      if (Number(params?.Season) === 1) {
        return {
          status: 200,
          data: {
            Items: [
              {
                Id: "ep101",
                Name: "Countdown",
                Type: "Episode",
                ParentIndexNumber: 1,
                IndexNumber: 1,
                MediaSources: [
                  {
                    Id: "ms_ep101",
                    Container: "mkv",
                    Size: 1500000000,
                    Bitrate: 5000000,
                    SupportsDirectPlay: true,
                    MediaStreams: [
                      { Type: "Video", Codec: "h264", Width: 1920, Height: 1080 },
                      { Type: "Audio", Codec: "eac3", Channels: 6, IsDefault: true }
                    ]
                  }
                ]
              },
              {
                Id: "ep102",
                Name: "Red Coast",
                Type: "Episode",
                ParentIndexNumber: 1,
                IndexNumber: 2,
                MediaSources: [
                  {
                    Id: "ms_ep102",
                    Container: "mp4",
                    Size: 1800000000,
                    Bitrate: 6000000,
                    SupportsDirectPlay: true,
                    MediaStreams: [
                      { Type: "Video", Codec: "hevc", Width: 1920, Height: 1080 },
                      { Type: "Audio", Codec: "aac", Channels: 2, IsDefault: true },
                      { Type: "Subtitle", Index: 5, Codec: "ass", Language: "eng" }
                    ]
                  }
                ]
              }
            ]
          }
        };
      }
      return { status: 200, data: { Items: [] } };
    }

    if (url.endsWith("/Shows/ser200/Seasons")) {
      return { status: 200, data: { Items: [{ Id: "sea1", IndexNumber: 1 }] } };
    }

    return { status: 404, data: {} };
  };
}

test.beforeEach(() => {
  clearAllCaches();
});

test("1. Manifest endpoint returns valid read-only Emby Priority manifest and blocks legacy/write routes", async () => {
  const cfg = makeMockConfig(createMockEmbyHttpClient());
  const app = createApp({ getConfig: () => cfg });
  const srv = await startTestServer(app);
  try {
    const res = await fetch(`${srv.baseUrl}/manifest.json`);
    assert.equal(res.status, 200);
    const manifest = await res.json();

    assert.equal(manifest.id, ADDON_ID);
    assert.equal(manifest.name, ADDON_NAME);
    assert.equal(manifest.description, ADDON_DESCRIPTION);
    assert.equal(manifest.version, "1.0.0");
    assert.deepEqual(manifest.types, ["movie", "series"]);
    assert.equal(manifest.resources.length, 1);
    assert.equal(manifest.resources[0].name, "stream");
    assert.equal(manifest.behaviorHints.configurationRequired, false);

    const legacyRes = await fetch(`${srv.baseUrl}/abc123/manifest.json`);
    assert.equal(legacyRes.status, 410);

    const writeRes = await fetch(`${srv.baseUrl}/player/movie/tt0092086/action=start.json`);
    assert.equal(writeRes.status, 403);
  } finally {
    await srv.close();
  }
});

test("2. Movie stream requests match IMDb and TMDb IDs with server display name and metadata", async () => {
  const cfg = makeMockConfig(createMockEmbyHttpClient());
  const app = createApp({ getConfig: () => cfg });
  const srv = await startTestServer(app);
  try {
    const imdbRes = await fetch(`${srv.baseUrl}/stream/movie/tt0092086.json`);
    assert.equal(imdbRes.status, 200);
    assert.equal(imdbRes.headers.get("cache-control"), "private, max-age=120");
    const imdbBody = await imdbRes.json();

    assert.equal(imdbBody.streams.length, 1);
    const stream = imdbBody.streams[0];
    assert.equal(stream.name, "Emby · RoarZone");
    assert.match(stream.description, /4K • 3840x2160/);
    assert.match(stream.description, /HDR10 • HEVC 10bit/);
    assert.match(stream.description, /REMUX/);
    assert.match(stream.description, /TrueHD 7\.1/);
    assert.match(stream.description, /MKV • 45\.0Mbps • 20\.0GB/);
    assert.match(stream.url, /Static=true/);
    assert.equal(stream.behaviorHints.videoSize, 21474836480);
    assert.equal(stream.behaviorHints.filename, "Three.Amigos.2160p.REMUX.mkv");

    const tmdbRes = await fetch(`${srv.baseUrl}/stream/movie/tmdb:8388.json`);
    assert.equal(tmdbRes.status, 200);
    const tmdbBody = await tmdbRes.json();
    assert.equal(tmdbBody.streams.length, 1);
    assert.equal(tmdbBody.streams[0].url, stream.url);
  } finally {
    await srv.close();
  }
});

test("3 & 4. Series stream requests match IMDb/TMDb/TVDB and return exact episode only", async () => {
  const cfg = makeMockConfig(createMockEmbyHttpClient());
  const app = createApp({ getConfig: () => cfg });
  const srv = await startTestServer(app);
  try {
    const res1 = await fetch(`${srv.baseUrl}/stream/series/tt13016388:1:2.json`);
    assert.equal(res1.status, 200);
    const body1 = await res1.json();
    assert.equal(body1.streams.length, 1);
    assert.match(body1.streams[0].url, /\/Videos\/ep102\/stream\.mp4/);
    assert.doesNotMatch(body1.streams[0].url, /ep101/);

    const res2 = await fetch(`${srv.baseUrl}/stream/series/tmdb:108545:1:1.json`);
    const body2 = await res2.json();
    assert.equal(body2.streams.length, 1);
    assert.match(body2.streams[0].url, /\/Videos\/ep101\/stream\.mkv/);

    const res3 = await fetch(`${srv.baseUrl}/stream/series/tvdb:411959:1:2.json`);
    const body3 = await res3.json();
    assert.equal(body3.streams.length, 1);
    assert.match(body3.streams[0].url, /\/Videos\/ep102\/stream\.mp4/);
  } finally {
    await srv.close();
  }
});

test("5. Invalid external IDs are handled cleanly", async () => {
  assert.equal(parseMediaId("bad_id"), null);
  assert.equal(parseMediaId("tt12345:-1:2"), null);
  assert.equal(parseMediaId("tmdb:abc:1:2"), null);
  assert.ok(parseMediaId("tmdb:108545:1:2"));
  assert.equal(_isMatchingProviderId({ IMDB: "tt13016388" }, "tt13016388", null, null, null), true);

  const cfg = makeMockConfig(createMockEmbyHttpClient());
  const app = createApp({ getConfig: () => cfg });
  const srv = await startTestServer(app);
  try {
    const res = await fetch(`${srv.baseUrl}/stream/movie/invalid_xyz.json`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-emby-priority-status"), "invalid_id");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), { streams: [] });
  } finally {
    await srv.close();
  }
});

test("6. Invalid authentication returns clean error without exposing token", async () => {
  const authFailClient = async ({ url }) => {
    if (url.endsWith("/System/Info/Public")) {
      return { status: 200, data: { ServerName: "RoarZone Media Server", Version: "4.9.3.0" } };
    }
    return { status: 401, data: { Message: `Unauthorized token ${SECRET_TOKEN}` } };
  };

  const cfg = makeMockConfig(authFailClient);
  const app = createApp({ getConfig: () => cfg });
  const srv = await startTestServer(app);
  try {
    const healthRes = await fetch(`${srv.baseUrl}/health?checkEmby=true`);
    assert.equal(healthRes.status, 401);
    const healthText = await healthRes.text();
    assert.doesNotMatch(healthText, new RegExp(SECRET_TOKEN));
    const healthBody = JSON.parse(healthText);
    assert.equal(healthBody.emby.errorCode, "AUTH_ERROR");

    const streamRes = await fetch(`${srv.baseUrl}/stream/movie/tt0092086.json`);
    assert.equal(streamRes.status, 200);
    assert.equal(streamRes.headers.get("x-emby-priority-status"), "auth_error");
    assert.equal(streamRes.headers.get("cache-control"), "no-store");
    assert.deepEqual(await streamRes.json(), { streams: [] });
  } finally {
    await srv.close();
  }
});

test("7. Unavailable Emby server and timeouts are handled cleanly", async () => {
  const downClient = async () => {
    const err = new Error(`connect ECONNREFUSED ${TEST_SERVER_URL}?api_key=${SECRET_TOKEN}`);
    err.code = "ECONNREFUSED";
    throw err;
  };

  const cfg = makeMockConfig(downClient);
  const app = createApp({ getConfig: () => cfg });
  const srv = await startTestServer(app);
  try {
    const healthRes = await fetch(`${srv.baseUrl}/health?checkEmby=true`);
    assert.equal(healthRes.status, 503);
    const healthText = await healthRes.text();
    assert.doesNotMatch(healthText, new RegExp(SECRET_TOKEN));
    const healthBody = JSON.parse(healthText);
    assert.equal(healthBody.emby.errorCode, "SERVER_UNAVAILABLE");

    const streamRes = await fetch(`${srv.baseUrl}/stream/movie/tt0092086.json`);
    assert.equal(streamRes.status, 200);
    assert.equal(streamRes.headers.get("x-emby-priority-status"), "server_unavailable");
    assert.deepEqual(await streamRes.json(), { streams: [] });
  } finally {
    await srv.close();
  }
});

test("8. Missing movie or episode returns empty streams with not_found status", async () => {
  const cfg = makeMockConfig(createMockEmbyHttpClient());
  const app = createApp({ getConfig: () => cfg });
  const srv = await startTestServer(app);
  try {
    const missingMovie = await fetch(`${srv.baseUrl}/stream/movie/tt9999999.json`);
    assert.equal(missingMovie.status, 200);
    assert.equal(missingMovie.headers.get("x-emby-priority-status"), "not_found");
    assert.deepEqual(await missingMovie.json(), { streams: [] });

    const missingEp = await fetch(`${srv.baseUrl}/stream/series/tt13016388:1:99.json`);
    assert.equal(missingEp.status, 200);
    assert.equal(missingEp.headers.get("x-emby-priority-status"), "not_found");
    assert.deepEqual(await missingEp.json(), { streams: [] });
  } finally {
    await srv.close();
  }
});

test("9. Subtitle handling includes text codecs, excludes bitmap codecs, and respects INCLUDE_SUBTITLES=false", async () => {
  const cfgWithSubs = makeMockConfig(createMockEmbyHttpClient(), { includeSubtitles: true });
  const app1 = createApp({ getConfig: () => cfgWithSubs });
  const srv1 = await startTestServer(app1);
  try {
    const res = await fetch(`${srv1.baseUrl}/stream/movie/tt0092086.json`);
    const body = await res.json();
    const subs = body.streams[0].subtitles;
    assert.equal(subs.length, 2);
    assert.match(subs[0].url, /\/Subtitles\/2\/Stream\.srt/);
    assert.match(subs[1].url, /\/Subtitles\/4\/Stream\.vtt/);
    assert.ok(subs.every(s => !s.url.includes("/Subtitles/3/")));
  } finally {
    await srv1.close();
  }

  clearAllCaches();
  const cfgNoSubs = makeMockConfig(createMockEmbyHttpClient(), { includeSubtitles: false });
  const app2 = createApp({ getConfig: () => cfgNoSubs });
  const srv2 = await startTestServer(app2);
  try {
    const res = await fetch(`${srv2.baseUrl}/stream/movie/tt0092086.json`);
    const body = await res.json();
    assert.deepEqual(body.streams[0].subtitles, []);
  } finally {
    await srv2.close();
  }
});

test("10. Credential redaction and config helpers never leak secrets", async () => {
  assert.equal(redactServerUrl("https://secret.host:8920"), "[SERVER]");

  const leaked = `GET https://user:pass@emby.example.test/Items?api_key=${SECRET_TOKEN} Token="${SECRET_TOKEN}" X-Emby-Token: ${SECRET_TOKEN}`;
  const sanitized = redactSecrets(leaked, [SECRET_TOKEN, TEST_SERVER_URL]);
  assert.doesNotMatch(sanitized, new RegExp(SECRET_TOKEN));
  assert.doesNotMatch(sanitized, /user:pass@/);
  assert.doesNotMatch(sanitized, /emby\.example\.test/);

  assert.equal(normalizeServerUrl("https://emby.example.test///"), "https://emby.example.test");
  assert.equal(normalizeServerUrl("ftp://invalid"), "");
  assert.equal(formatServerDisplayName("RoarZone Media Server"), "Emby · RoarZone");

  const loaded = loadConfig({
    EMBY_SERVER_URL: "https://emby.example.test/",
    EMBY_USER_ID: TEST_USER_ID,
    EMBY_ACCESS_TOKEN: SECRET_TOKEN
  });
  assert.equal(loaded.configured, true);
  assert.equal(loaded.enableSyncWrites, false);
  assert.equal(loaded.allowLegacyUrlConfig, false);

  // Verify resolveEffectiveUserId maps username via /Users/Public
  const mockForUser = makeMockConfig(async ({ url }) => {
    if (url.endsWith("/Users/Public")) {
      return { status: 200, data: [{ Name: "Test_Guest", Id: TEST_USER_ID }] };
    }
    return { status: 404, data: {} };
  }, { userId: "test_guest" });
  const resolved = await embyClient.resolveEffectiveUserId(mockForUser);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.userId, TEST_USER_ID);
});

test("11. Duplicate library items with identical technical fingerprint collapse to 1 stream while distinct qualities stay", () => {
  const { deduplicateAndSortStreams } = require("../lib/commonClient");
  const baseInfo = {
    qualityTag: "1080p",
    resolutionDimensions: "1920x816",
    hdrTag: null,
    videoTag: "HEVC 10bit",
    isRemux: false,
    audioTag: "AAC 7.1",
    container: "MKV",
    bitrate: 3500000,
    size: 4476846492,
    filename: "Movie.1080p.mkv",
    supportsDirectPlay: true
  };

  const streams = [
    { mediaSourceId: "ms_1", directPlayUrl: "https://e/1", subtitles: [], mediaInfo: { ...baseInfo } },
    { mediaSourceId: "ms_2", directPlayUrl: "https://e/2", subtitles: [{ id: "s1", lang: "eng", url: "https://e/s1" }], mediaInfo: { ...baseInfo } },
    { mediaSourceId: "ms_3", directPlayUrl: "https://e/3", subtitles: [], mediaInfo: { ...baseInfo, qualityTag: "720p", resolutionDimensions: "1280x544", size: 1135437304 } }
  ];

  const result = deduplicateAndSortStreams(streams);
  assert.equal(result.length, 2);
  assert.equal(result[0].mediaSourceId, "ms_2"); // Same specs -> prefers entry with subtitles
  assert.equal(result[1].mediaSourceId, "ms_3"); // Distinct 720p version preserved
});
