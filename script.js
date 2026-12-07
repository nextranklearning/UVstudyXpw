/**
 * 100% Pure Static PW Portal Client (Root Entry)
 * Direct browser fetch to https://apipw.cc.cd
 */

const API_WORKERS = [
  "https://api.lrnt-api1.workers.dev",
  "https://api.lrnt-api2.workers.dev",
  "https://api.lrnt-api3.workers.dev",
  "https://api.lrnt-api4.workers.dev",
  "https://api.lrnt-api5.workers.dev",
];
let apiWorkerCursor = 0;
const apiWorkerCooldownUntil = new Array(API_WORKERS.length).fill(0);

function getActiveApiBase() {
  const now = Date.now();
  for (let i = 0; i < API_WORKERS.length; i++) {
    const idx = (apiWorkerCursor + i) % API_WORKERS.length;
    if (now >= apiWorkerCooldownUntil[idx]) {
      apiWorkerCursor = idx;
      return API_WORKERS[idx];
    }
  }
  return API_WORKERS[apiWorkerCursor];
}

async function fetchWithApiFallback(endpointPath, options = {}) {
  const cleanPath = endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`;
  const now = Date.now();
  let lastError;
  for (let pass = 0; pass < 2; pass++) {
    for (let attempt = 0; attempt < API_WORKERS.length; attempt++) {
      const idx = (apiWorkerCursor + attempt) % API_WORKERS.length;
      if (pass === 0 && now < apiWorkerCooldownUntil[idx]) continue;
      const baseUrl = API_WORKERS[idx];
      try {
        const response = await fetch(`${baseUrl}${cleanPath}`, options);
        if (response.status === 429 || response.status >= 500) {
          apiWorkerCooldownUntil[idx] = Date.now() + 30 * 1000;
          continue;
        }
        apiWorkerCursor = idx;
        return response;
      } catch (err) {
        lastError = err;
        apiWorkerCooldownUntil[idx] = Date.now() + 30 * 1000;
      }
    }
  }
  throw lastError || new Error("All API fallback workers failed.");
}

const BATCHES_JSON_URL = "https://rarestudy.github.io/rarestudy/batches.json";
const HLS_JS_CDN = "https://cdn.jsdelivr.net/npm/hls.js@1.6.16/dist/hls.min.js";
const SHAKA_CDN = "https://cdn.jsdelivr.net/npm/shaka-player@4.12.6/dist/shaka-player.compiled.js";
const DASH_JS_CDN = "https://cdn.jsdelivr.net/npm/dashjs@4.7.4/dist/dash.all.min.js";
const getStreamUrl1Api = () => `${getActiveApiBase()}/url1/stream`;
const getStreamUrlApi = getStreamUrl1Api;

// Primary Cloudflare Worker pool for CDN / docx / Testwave HLS streams (rotates on failure)
const BUNNY_CDN_WORKERS = [
  "https://cdn.lrnt2.workers.dev",
  "https://cdn.lrnt3.workers.dev",
  "https://cdn.lrnt4.workers.dev",
  "https://cdn.lrnt5.workers.dev",
  "https://cdn.lrnt1.workers.dev",
];
const LECTURE_DOWNLOADER_BASE = "https://learntopper.in/downloader?";
const STREAM_PROXY_HOSTS = [
  "https://stream.lrnt2.workers.dev",
  "https://stream.lrnt3.workers.dev",
  "https://stream.lrnt4.workers.dev",
  "https://stream.lrnt5.workers.dev",
  "https://stream.lrnt1.workers.dev",
];
const DPP_QUIZ_API_BASE = "https://s4-cdn.samfygros.com/start-dpp-test/api.php";
// Primary HLS streaming worker pool (decodes playlists, fixes video/mp2t & CORS/Range)
const EXTERNAL_PLAYER_ENABLED = false;
const EXTERNAL_PLAYER_BASE = "https://pwplayer.ai.studio/";
const STREAM_WORKERS = [
  "https://1.lrnt2.workers.dev",
  "https://1.lrnt3.workers.dev",
  "https://1.lrnt4.workers.dev",
  "https://1.lrnt5.workers.dev",
  "https://1.lrnt1.workers.dev",
];
const streamWorkerCooldownUntil = new Array(STREAM_WORKERS.length).fill(0);
let streamWorkerCursor = 0;
const WATCH_PROGRESS_PREFIX = "pw_watch_progress_";
const BATCH_PAGE_SIZE = 48;
const ENROLLED_STORAGE_KEY = "pw_enrolled_batches";
const PREFERRED_QUALITY_KEY = "pw_preferred_quality";
const BATCH_IDB_NAME = "pw_portal_cache";
const BATCH_IDB_STORE = "kv";
const BATCH_IDB_KEY = "batches_v1";
const BATCH_SOFT_TTL_MS = 15 * 60 * 1000;
const API_CACHE_TTL_MS = 3 * 60 * 1000;
const STREAM_URL_CACHE_TTL_MS = 10 * 60 * 1000;

const apiResponseCache = new Map();
const inFlightApiGets = new Map();
const streamUrlCache = new Map();
const inFlightStreamUrlGets = new Map();
let hlsLoadPromise = null;
let shakaLoadPromise = null;
let dashLoadPromise = null;

function loadExternalScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve(true);
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

function ensureHlsLoaded() {
  if (window.Hls) return Promise.resolve(true);
  if (!hlsLoadPromise) {
    hlsLoadPromise = loadExternalScript(HLS_JS_CDN).catch(() => {
      hlsLoadPromise = null;
      return false;
    });
  }
  return hlsLoadPromise;
}

function ensureShakaLoaded() {
  if (window.shaka && window.shaka.Player) return Promise.resolve(true);
  if (!shakaLoadPromise) {
    shakaLoadPromise = loadExternalScript(SHAKA_CDN).catch(() => {
      shakaLoadPromise = null;
      return false;
    });
  }
  return shakaLoadPromise;
}

function ensureDashJsLoaded() {
  if (window.dashjs && window.dashjs.MediaPlayer) return Promise.resolve(true);
  if (!dashLoadPromise) {
    dashLoadPromise = loadExternalScript(DASH_JS_CDN).catch(() => {
      dashLoadPromise = null;
      return false;
    });
  }
  return dashLoadPromise;
}

function openBatchCacheDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(BATCH_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BATCH_IDB_STORE)) {
        db.createObjectStore(BATCH_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readCachedBatchesFromIdb() {
  try {
    const db = await openBatchCacheDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(BATCH_IDB_STORE, "readonly");
      const req = tx.objectStore(BATCH_IDB_STORE).get(BATCH_IDB_KEY);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function writeCachedBatchesToIdb(batches) {
  try {
    const db = await openBatchCacheDb();
    await new Promise((resolve) => {
      const tx = db.transaction(BATCH_IDB_STORE, "readwrite");
      tx.objectStore(BATCH_IDB_STORE).put({ savedAt: Date.now(), batches }, BATCH_IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore storage failures
  }
}

function loadEnrolledBatchesList() {
  try {
    const raw = localStorage.getItem(ENROLLED_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const initialEnrolled = loadEnrolledBatchesList();

// App State
const state = {
  batches: [],
  filteredBatches: [],
  batchViewTab: "all",
  enrolledBatches: initialEnrolled,
  enrolledIdSet: new Set(initialEnrolled.map((item) => item._id || item.id).filter(Boolean)),
  batchDisplayLimit: BATCH_PAGE_SIZE,
  currentRoute: { view: "batches", params: {} },
  routeToken: 0,
  currentTab: "videos",
  activePdf: null,
  hlsInstance: null,
  shakaInstance: null,
  dashInstance: null,
  nativeFallbackTimer: null,
  mpdPlayToken: 0,
  currentSpeed: 1,
  activePlayback: null,
  streamProxyIndex: 0,
  proxyVerified: false,
  proxyCooldownUntil: [0, 0, 0, 0, 0],
  bunnyWorkerIndex: 0,
  bunnyWorkerCooldownUntil: [0, 0, 0, 0, 0],
  subjectSlugToId: {},
  subjectIdToSlug: {},
  topicMetaCache: {},
  qualityMode: { type: "single" },
  // Pagination & Content State
  contentPagination: {
    batchId: "",
    subjectId: "",
    topicId: "",
    tab: "videos",
    page: 1,
    limit: 20,
    totalCount: 0,
    items: [],
    hasMore: false,
    loading: false,
  },
};

// DOM Elements
const el = {
  breadcrumbs: document.getElementById("breadcrumbs"),
  filterSection: document.getElementById("filterSection"),
  searchInput: document.getElementById("searchInput"),
  searchClearBtn: document.getElementById("searchClearBtn"),
  batchStats: document.getElementById("batchStats"),
  tabAllBatchesBtn: document.getElementById("tabAllBatchesBtn"),
  tabEnrolledBatchesBtn: document.getElementById("tabEnrolledBatchesBtn"),
  allBatchesCountPill: document.getElementById("allBatchesCountPill"),
  enrolledBatchesCountPill: document.getElementById("enrolledBatchesCountPill"),
  contentView: document.getElementById("contentView"),
  themeToggleBtn: document.getElementById("themeToggleBtn"),
  // Video Modal
  videoModal: document.getElementById("videoModal"),
  videoModalTitle: document.getElementById("videoModalTitle"),
  closeVideoBtn: document.getElementById("closeVideoBtn"),
  mainVideoPlayer: document.getElementById("mainVideoPlayer"),
  playerQualityContainer: document.getElementById("playerQualityContainer"),
  playerQualitySelect: document.getElementById("playerQualitySelect"),
  playerSpeedContainer: document.getElementById("playerSpeedContainer"),
  videoLoadingSpinner: document.getElementById("videoLoadingSpinner"),
  videoUnplayableOverlay: document.getElementById("videoUnplayableOverlay"),
  unplayableReasonText: document.getElementById("unplayableReasonText"),
  unplayableUrlInput: document.getElementById("unplayableUrlInput"),
  copyUnplayableUrlBtn: document.getElementById("copyUnplayableUrlBtn"),
  retryUnplayableBtn: document.getElementById("retryUnplayableBtn"),
  playerDurationText: document.getElementById("playerDurationText"),
  playerDownloadBtn: document.getElementById("playerDownloadBtn"),
  playerCopyUrlBtn: document.getElementById("playerCopyUrlBtn"),
  playerCopyUrlLabel: document.getElementById("playerCopyUrlLabel"),
  // PDF Modal
  pdfModal: document.getElementById("pdfModal"),
  pdfModalTopTitle: document.getElementById("pdfModalTopTitle"),
  pdfModalMainTitle: document.getElementById("pdfModalMainTitle"),
  pdfModalFilename: document.getElementById("pdfModalFilename"),
  closePdfBtn: document.getElementById("closePdfBtn"),
  seePdfBtn: document.getElementById("seePdfBtn"),
  downloadPdfBtn: document.getElementById("downloadPdfBtn"),
  downloadBtnLabel: document.getElementById("downloadBtnLabel"),
  // Player Choice Modal
  playerChoiceModal: document.getElementById("playerChoiceModal"),
  playerChoiceLectureTitle: document.getElementById("playerChoiceLectureTitle"),
  playerChoiceDuration: document.getElementById("playerChoiceDuration"),
  closePlayerChoiceBtn: document.getElementById("closePlayerChoiceBtn"),
  chooseInbuiltPlayerBtn: document.getElementById("chooseInbuiltPlayerBtn"),
  chooseExternalPlayerBtn: document.getElementById("chooseExternalPlayerBtn"),
  chooseExternalPlayerLabel: document.getElementById("chooseExternalPlayerLabel"),
};

if (el.mainVideoPlayer) {
  el.mainVideoPlayer.setAttribute("controlsList", "nodownload");
  el.mainVideoPlayer.oncontextmenu = () => false;
}

// Utility: Normalize API request with timeout, worker fallback, and graceful error handling
async function apiGet(endpoint, timeoutMs = 25000) {
  const isFullUrl = endpoint.startsWith("http");
  const cleanPath = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  const maxAttempts = isFullUrl ? 1 : API_WORKERS.length;
  const now = Date.now();
  let lastError = null;

  for (let pass = 0; pass < (isFullUrl ? 1 : 2); pass++) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const idx = (apiWorkerCursor + attempt) % API_WORKERS.length;
      if (!isFullUrl && pass === 0 && now < apiWorkerCooldownUntil[idx]) continue;
      const url = isFullUrl ? endpoint : `${API_WORKERS[idx]}${cleanPath}`;

      const controller = new AbortController();
      const timer = setTimeout(() => {
        try {
          controller.abort("timeout");
        } catch {
          controller.abort();
        }
      }, timeoutMs);

      try {
        const res = await fetch(url, {
          headers: { accept: "application/json" },
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (!isFullUrl && (res.status === 429 || res.status >= 500)) {
          apiWorkerCooldownUntil[idx] = Date.now() + 30 * 1000;
          lastError = new Error(`HTTP ${res.status}: ${res.statusText}`);
          continue;
        }

        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        if (!isFullUrl) apiWorkerCursor = idx;
        return await res.json();
      } catch (err) {
        clearTimeout(timer);
        if (!isFullUrl) {
          apiWorkerCooldownUntil[idx] = Date.now() + 30 * 1000;
        }
        const msg = String(err?.message || "").toLowerCase();
        if (err?.name === "AbortError" || msg.includes("abort") || msg.includes("timeout")) {
          lastError = new Error("Connection timed out. Please check your network and tap Retry.");
        } else {
          lastError = err;
        }
        if (isFullUrl) throw lastError;
      }
    }
  }

  throw lastError || new Error("All API fallback workers failed.");
}

function apiGetCached(endpoint, timeoutMs = 20000, ttlMs = API_CACHE_TTL_MS) {
  const cached = apiResponseCache.get(endpoint);
  if (cached && Date.now() - cached.ts < ttlMs) {
    return Promise.resolve(cached.data);
  }
  const existing = inFlightApiGets.get(endpoint);
  if (existing) return existing;

  const req = apiGet(endpoint, timeoutMs)
    .then((data) => {
      apiResponseCache.set(endpoint, { ts: Date.now(), data });
      inFlightApiGets.delete(endpoint);
      return data;
    })
    .catch((err) => {
      inFlightApiGets.delete(endpoint);
      throw err;
    });
  inFlightApiGets.set(endpoint, req);
  return req;
}

function normalizeStreamUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s) || s.startsWith("/")) return s;
  return `https://${s.replace(/^\/+/, "")}`;
}

async function copyTextToClipboard(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function hideUnplayableOverlay() {
  if (el.videoUnplayableOverlay) {
    el.videoUnplayableOverlay.style.display = "none";
  }
}

function isBunnyOrTestwaveUrl(url) {
  if (!url) return false;
  return /bunny-cdn|testwave\.cc|b-cdn\.net|\.de5\.net|qbg|\.(docx|pdf)(\?|#|$)/i.test(
    String(url),
  );
}

function unwrapBunnyTargetUrl(workerUrl) {
  if (!workerUrl) return "";
  try {
    const u = new URL(workerUrl, window.location.href);
    return u.searchParams.get("dnurl") || workerUrl;
  } catch {
    return workerUrl;
  }
}

function getStreamWorkerIndexFromUrl(url) {
  const s = String(url || "").trim();
  if (!s) return -1;
  return STREAM_WORKERS.findIndex((host) => s.startsWith(host));
}

function markStreamWorkerCooldown(workerIdx, durationMs = 30000) {
  if (workerIdx >= 0 && workerIdx < streamWorkerCooldownUntil.length) {
    streamWorkerCooldownUntil[workerIdx] = Date.now() + durationMs;
  }
}

function pickHealthyStreamWorkerIndex(preferredIdx = -1) {
  const now = Date.now();
  if (preferredIdx >= 0 && preferredIdx < STREAM_WORKERS.length) {
    return preferredIdx;
  }
  const total = STREAM_WORKERS.length;
  for (let offset = 0; offset < total; offset++) {
    const idx = (streamWorkerCursor + offset) % total;
    if ((streamWorkerCooldownUntil[idx] || 0) <= now) {
      streamWorkerCursor = (idx + 1) % total;
      return idx;
    }
  }
  const fallbackIdx = streamWorkerCursor % total;
  streamWorkerCursor = (fallbackIdx + 1) % total;
  return fallbackIdx;
}

function getNextHealthyStreamWorkerIndex(currentIdx) {
  const now = Date.now();
  const total = STREAM_WORKERS.length;
  for (let offset = 1; offset < total; offset++) {
    const idx = (currentIdx + offset) % total;
    if ((streamWorkerCooldownUntil[idx] || 0) <= now) return idx;
  }
  return (currentIdx + 1) % total;
}

function swapStreamWorkerHost(workerUrl, nextWorkerIdx) {
  try {
    const parsed = new URL(workerUrl);
    const streamIdx = STREAM_WORKERS.findIndex((host) => workerUrl.startsWith(host));
    if (streamIdx >= 0) {
      const nextOrigin = STREAM_WORKERS[nextWorkerIdx % STREAM_WORKERS.length];
      return `${nextOrigin}${parsed.pathname}${parsed.search}`;
    }
    const bunnyIdx = BUNNY_CDN_WORKERS.findIndex((host) => workerUrl.startsWith(host));
    if (bunnyIdx >= 0) {
      const nextOrigin = BUNNY_CDN_WORKERS[nextWorkerIdx % BUNNY_CDN_WORKERS.length];
      return `${nextOrigin}${parsed.pathname}${parsed.search}`;
    }
    const proxyIdx = STREAM_PROXY_HOSTS.findIndex((host) => workerUrl.startsWith(host));
    if (proxyIdx >= 0) {
      const nextOrigin = STREAM_PROXY_HOSTS[nextWorkerIdx % STREAM_PROXY_HOSTS.length];
      return `${nextOrigin}${parsed.pathname}${parsed.search}`;
    }
    return workerUrl;
  } catch {
    return workerUrl;
  }
}

function buildStreamWorkerMasterUrl(batchId, subjectId, lectureId, videoId = "", workerIdx = -1) {
  const idx = pickHealthyStreamWorkerIndex(workerIdx);
  const host = STREAM_WORKERS[idx];
  const params = new URLSearchParams();
  params.set("b", String(batchId || "").trim());
  params.set("s", String(subjectId || "").trim());
  params.set("l", String(lectureId || "").trim());
  const cleanVid = String(videoId || "").trim();
  if (cleanVid) params.set("v", cleanVid);
  return `${host}/master.m3u8?${params.toString()}`;
}

function buildStreamWorkerProxyHlsUrl(rawUrl, workerIdx = -1) {
  let clean = normalizeStreamUrl(rawUrl);
  if (!clean) return "";
  if (clean.includes("/api/stream-proxy?")) {
    clean = unwrapStreamProxyUrl(clean);
  }
  if (getStreamWorkerIndexFromUrl(clean) >= 0) return clean;
  const idx = pickHealthyStreamWorkerIndex(workerIdx);
  return `${STREAM_WORKERS[idx]}/proxy.m3u8?url=${encodeURIComponent(clean)}`;
}

function buildStreamWorkerSegUrl(rawUrl, workerIdx = -1) {
  const clean = normalizeStreamUrl(rawUrl);
  if (!clean) return "";
  if (getStreamWorkerIndexFromUrl(clean) >= 0) return clean;
  const idx = pickHealthyStreamWorkerIndex(workerIdx);
  return `${STREAM_WORKERS[idx]}/seg?url=${encodeURIComponent(clean)}`;
}

function toPlayableWorkerCopyUrl(url) {
  const clean = String(url || "").trim();
  if (!clean) return "";
  if (clean.includes("/api/stream-proxy?")) return clean;
  if (getBunnyWorkerIndexFromUrl(clean) >= 0) return clean;
  if (getStreamWorkerIndexFromUrl(clean) >= 0) return clean;
  if (isBunnyOrTestwaveUrl(clean)) {
    return buildBunnyWorkerUrl(clean, pickInitialBunnyWorkerIndex());
  }
  if (/\.m3u8(\?|#|$)/i.test(clean)) {
    return buildStreamProxyUrl(clean, pickInitialProxyIndex());
  }
  return clean;
}

function buildLectureDownloaderUrl(activeStreamUrl) {
  const targetUrl = toPlayableWorkerCopyUrl(activeStreamUrl);
  if (!targetUrl) return "";

  // learntopper.in/downloader runs decodeURIComponent(location.search.substring(1)) once.
  // Escaping "%" -> "%25" keeps the proxied worker URL readable and preserves nested query params.
  const safeQueryTarget = targetUrl.replace(/%/g, "%25").replace(/#/g, "%23");
  return `${LECTURE_DOWNLOADER_BASE}${safeQueryTarget}`;
}

function hidePlayerDownloadBtn() {
  if (!el.playerDownloadBtn) return;
  el.playerDownloadBtn.style.display = "none";
  el.playerDownloadBtn.setAttribute("href", "#");
}

function showPlayerDownloadBtn(activeStreamUrl) {
  if (!el.playerDownloadBtn) return;
  const redirectUrl = buildLectureDownloaderUrl(activeStreamUrl);
  if (!redirectUrl) {
    hidePlayerDownloadBtn();
    return;
  }
  el.playerDownloadBtn.setAttribute("href", redirectUrl);
  el.playerDownloadBtn.style.display = "inline-flex";
}

function encodeAttrArg(value) {
  return encodeURIComponent(String(value ?? "")).replace(/'/g, "%27");
}

function safeDecodeURIComponent(value) {
  const s = String(value ?? "");
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function showUnplayableOverlay(streamUrl, reason, rawApiResponse = "") {
  hidePlayerDownloadBtn();
  if (state.hlsInstance) {
    state.hlsInstance.destroy();
    state.hlsInstance = null;
  }
  if (el.mainVideoPlayer) {
    el.mainVideoPlayer.pause();
    el.mainVideoPlayer.style.display = "none";
  }
  if (el.unplayableReasonText) {
    if (rawApiResponse) {
      el.unplayableReasonText.textContent = rawApiResponse;
      el.unplayableReasonText.classList.add("is-api-error");
    } else {
      el.unplayableReasonText.textContent =
        reason || "This stream URL cannot be played directly in the browser player.";
      el.unplayableReasonText.classList.remove("is-api-error");
    }
  }
  const displayStreamUrl = toPlayableWorkerCopyUrl(streamUrl || "");
  const urlBox = el.unplayableUrlInput?.closest(".unplayable-url-box");
  if (el.unplayableUrlInput) {
    el.unplayableUrlInput.value = displayStreamUrl;
  }
  if (urlBox) {
    urlBox.style.display = displayStreamUrl ? "flex" : "none";
  }
  if (el.copyUnplayableUrlBtn) {
    el.copyUnplayableUrlBtn.textContent = "Copy URL";
  }
  if (el.videoUnplayableOverlay) {
    el.videoUnplayableOverlay.style.display = "flex";
  }
}

// Router: Parse hash route
function parseHash() {
  const rawHash = window.location.hash.replace(/^#\/?/, "") || "";
  const qIdx = rawHash.indexOf("?");
  const hashPath = qIdx >= 0 ? rawHash.slice(0, qIdx) : rawHash;
  const hashQuery = qIdx >= 0 ? new URLSearchParams(rawHash.slice(qIdx + 1)) : new URLSearchParams();
  const parts = hashPath.split("/").filter(Boolean);

  if (parts.length === 0) {
    return { view: "batches", params: {} };
  }
  if (parts[0] === "quiz" && parts[1]) {
    return {
      view: "dppQuiz",
      params: {
        testId: safeDecodeURIComponent(parts[1]),
        title: hashQuery.get("title") || "",
      },
    };
  }
  if (parts[0] === "batch" && parts[1] && !parts[2]) {
    return { view: "subjects", params: { batchId: parts[1] } };
  }
  if (parts[0] === "batch" && parts[1] && parts[2] === "subject" && parts[3] && !parts[4]) {
    return {
      view: "topics",
      params: { batchId: parts[1], subjectId: parts[3] },
    };
  }
  if (
    parts[0] === "batch" &&
    parts[1] &&
    parts[2] === "subject" &&
    parts[3] &&
    parts[4] === "topic" &&
    parts[5] &&
    parts[6] === "quiz" &&
    parts[7]
  ) {
    return {
      view: "dppQuiz",
      params: {
        batchId: parts[1],
        subjectId: parts[3],
        topicId: parts[5],
        testId: safeDecodeURIComponent(parts[7]),
        title: hashQuery.get("title") || "",
      },
    };
  }
  if (
    parts[0] === "batch" &&
    parts[1] &&
    parts[2] === "subject" &&
    parts[3] &&
    parts[4] === "quiz" &&
    parts[5]
  ) {
    return {
      view: "dppQuiz",
      params: {
        batchId: parts[1],
        subjectId: parts[3],
        testId: safeDecodeURIComponent(parts[5]),
        title: hashQuery.get("title") || "",
      },
    };
  }
  if (
    parts[0] === "batch" &&
    parts[1] &&
    parts[2] === "subject" &&
    parts[3] &&
    parts[4] === "topic" &&
    parts[5] &&
    parts[6] === "schedule" &&
    parts[7]
  ) {
    return {
      view: "scheduleDetails",
      params: {
        batchId: parts[1],
        subjectId: parts[3],
        topicId: parts[5],
        scheduleId: parts[7],
      },
    };
  }
  if (
    parts[0] === "batch" &&
    parts[1] &&
    parts[2] === "subject" &&
    parts[3] &&
    parts[4] === "schedule" &&
    parts[5]
  ) {
    return {
      view: "scheduleDetails",
      params: {
        batchId: parts[1],
        subjectId: parts[3],
        scheduleId: parts[5],
      },
    };
  }
  if (
    parts[0] === "batch" &&
    parts[1] &&
    parts[2] === "subject" &&
    parts[3] &&
    parts[4] === "topic" &&
    parts[5]
  ) {
    return {
      view: "topicContent",
      params: { batchId: parts[1], subjectId: parts[3], topicId: parts[5] },
    };
  }
  return { view: "batches", params: {} };
}

function navigate(path) {
  window.location.hash = path;
}

// Escape HTML to prevent XSS
function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Format date cleanly: "Uploaded on 16 Oct 2026"
function formatUploadedDate(dateStr) {
  if (!dateStr) return "Uploaded document";
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return "Uploaded document";
    const day = d.getDate();
    const months = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    return `Uploaded on ${day} ${months[d.getMonth()]} ${d.getFullYear()}`;
  } catch {
    return "Uploaded document";
  }
}

// Update Breadcrumbs
function updateBreadcrumbs(route) {
  const { view, params } = route;
  const crumbs = ['<a href="#/" class="crumb">Batches</a>'];

  if (view === "batches") {
    el.breadcrumbs.innerHTML = '<span class="crumb active">Batches</span>';
    return;
  }

  if (params.batchId) {
    if (view === "subjects") {
      crumbs.push('<span class="crumb active">Subjects</span>');
    } else {
      crumbs.push(`<a href="#/batch/${params.batchId}" class="crumb">Subjects</a>`);
    }
  }

  if (params.subjectId) {
    if (view === "topics") {
      crumbs.push('<span class="crumb active">Chapters</span>');
    } else {
      crumbs.push(
        `<a href="#/batch/${params.batchId}/subject/${params.subjectId}" class="crumb">Chapters</a>`,
      );
    }
  }

  if (params.topicId) {
    if (view === "topicContent") {
      crumbs.push('<span class="crumb active">Study Material</span>');
    } else {
      crumbs.push(
        `<a href="#/batch/${params.batchId}/subject/${params.subjectId}/topic/${params.topicId}" class="crumb">Study Material</a>`,
      );
    }
  }

  if (view === "scheduleDetails") {
    crumbs.push('<span class="crumb active">Notes &amp; More</span>');
  }

  el.breadcrumbs.innerHTML = crumbs.join(" <span>/</span> ");
}

// Format Name Filter: Checks if a name is an ID / UUID / Generic placeholder
function isIdOrGeneric(name) {
  if (!name) return true;
  const s = String(name).trim().toLowerCase();
  if (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(\.pdf)?$/i.test(s)) {
    return true;
  }
  if (/^[a-f0-9]{16,}(\.pdf)?$/i.test(s)) return true;
  if (/^(document|attachment|file|homework|notes|class notes|pdf)[-_0-9]*(\.pdf)?$/i.test(s)) {
    return true;
  }
  return false;
}

function cleanNotesTitle(rawName, fallback) {
  if (!isIdOrGeneric(rawName)) {
    return String(rawName)
      .replace(/\.pdf$/i, "")
      .trim();
  }
  return fallback || "Class Notes";
}

function cleanPdfFilename(title) {
  const sanitized = String(title)
    .replace(/[/\\?%*:|"<>#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const base = sanitized || "Class_Notes";
  return base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
}

function resolveBatchThumb(b) {
  if (typeof b.previewImage === "string") return b.previewImage;
  if (b.previewImage?.baseUrl && b.previewImage?.key) {
    return `${b.previewImage.baseUrl}${b.previewImage.key}`;
  }
  if (b.previewImageId?.baseUrl && b.previewImageId?.key) {
    return `${b.previewImageId.baseUrl}${b.previewImageId.key}`;
  }
  return "";
}

function compactBatchItem(b) {
  const id = b._id || b.id || "";
  const examStr = Array.isArray(b.exam) ? b.exam.join(" ") : b.exam || "";
  return {
    _id: id,
    id,
    name: b.name || "Untitled Batch",
    previewImage: resolveBatchThumb(b),
    class: b.class || "",
    byName: b.byName || "",
    language: b.language || "",
    feeTotal: Number(b.feeTotal ?? b.fee?.total ?? b.fee?.amount ?? 0),
    _searchText: `${b.name || ""} ${b.byName || ""} ${b.class || ""} ${examStr} ${b.slug || ""}`.toLowerCase(),
  };
}

// View: Batches
async function renderBatchesView() {
  const token = state.routeToken;
  el.filterSection.style.display = "block";
  updateBreadcrumbs({ view: "batches", params: {} });

  // Clean up legacy partial cache from older API if present
  try {
    localStorage.removeItem("pw_static_batches_cache");
  } catch {
    // Ignore storage error
  }

  // Fetch all batches from rarestudy batches.json when memory state is empty
  if (state.batches.length === 0) {
    const cached = await readCachedBatchesFromIdb();
    if (token !== state.routeToken) return;

    if (cached && Array.isArray(cached.batches) && cached.batches.length > 0) {
      state.batches = cached.batches;
      state.filteredBatches = cached.batches;
      applyBatchFilter(true);

      // Background refresh if older than soft TTL
      if (!cached.savedAt || Date.now() - cached.savedAt > BATCH_SOFT_TTL_MS) {
        apiGet(BATCHES_JSON_URL, 35000)
          .then((res) => {
            const rawList = Array.isArray(res)
              ? res
              : Array.isArray(res?.batches)
                ? res.batches
                : Array.isArray(res?.data)
                  ? res.data
                  : [];
            if (rawList.length > 0) {
              const compact = rawList.map(compactBatchItem);
              state.batches = compact;
              writeCachedBatchesToIdb(compact);
              if (state.currentRoute?.view === "batches") {
                applyBatchFilter(false);
              }
            }
          })
          .catch(() => {});
      }
      return;
    }

    el.contentView.innerHTML = `
      <div class="grid-cards">
        ${Array(8)
          .fill(
            '<div class="card"><div class="card-thumb skeleton"></div><div class="card-content"><div class="skeleton" style="height:18px;width:80%;margin-bottom:8px;"></div><div class="skeleton" style="height:14px;width:50%;"></div></div></div>',
          )
          .join("")}
      </div>
    `;

    try {
      const res = await apiGet(BATCHES_JSON_URL, 35000);
      if (token !== state.routeToken) return;

      const rawList = Array.isArray(res)
        ? res
        : Array.isArray(res?.batches)
          ? res.batches
          : Array.isArray(res?.data)
            ? res.data
            : [];

      if (rawList.length === 0) throw new Error("No batches found.");

      const compact = rawList.map(compactBatchItem);
      state.batches = compact;
      state.filteredBatches = compact;
      writeCachedBatchesToIdb(compact);
      applyBatchFilter(true);
    } catch (err) {
      if (token !== state.routeToken) return;
      if (state.batches.length === 0) {
        el.contentView.innerHTML = `
          <div class="item-row" style="flex-direction:column;text-align:center;padding:2rem;">
            <h3 style="color:#ef4444;margin-bottom:0.5rem;">Failed to load batches</h3>
            <p style="font-size:0.85rem;color:var(--text-muted);margin-bottom:1rem;">${escapeHtml(err.message)}</p>
            <button class="btn btn-primary" type="button" onclick="renderBatchesView()">Retry</button>
          </div>
        `;
        return;
      }
    }
  } else {
    applyBatchFilter(false);
  }
}

window.renderBatchesView = renderBatchesView;

function saveEnrolledBatchesList(list) {
  state.enrolledBatches = list;
  state.enrolledIdSet = new Set(list.map((item) => item._id || item.id).filter(Boolean));
  try {
    localStorage.setItem(ENROLLED_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore storage errors
  }
}

function isBatchEnrolled(batchId) {
  return state.enrolledIdSet.has(batchId);
}

function updateBatchTabCounts() {
  if (el.allBatchesCountPill) {
    el.allBatchesCountPill.textContent = state.batches.length.toLocaleString("en-IN");
  }
  if (el.enrolledBatchesCountPill) {
    el.enrolledBatchesCountPill.textContent = String(state.enrolledBatches.length);
  }
  if (el.tabAllBatchesBtn) {
    el.tabAllBatchesBtn.classList.toggle("active", state.batchViewTab === "all");
  }
  if (el.tabEnrolledBatchesBtn) {
    el.tabEnrolledBatchesBtn.classList.toggle("active", state.batchViewTab === "enrolled");
  }
}

window.switchBatchViewTab = function (tab) {
  state.batchViewTab = tab === "enrolled" ? "enrolled" : "all";
  updateBatchTabCounts();
  applyBatchFilter(true);
};

window.toggleBatchEnroll = function (batchId) {
  if (!batchId) return;
  const exists = isBatchEnrolled(batchId);
  if (exists) {
    const updated = state.enrolledBatches.filter((item) => (item._id || item.id) !== batchId);
    saveEnrolledBatchesList(updated);
  } else {
    const found =
      state.batches.find((b) => (b._id || b.id) === batchId) ||
      state.filteredBatches.find((b) => (b._id || b.id) === batchId);
    const entry = found
      ? {
          _id: found._id || found.id || batchId,
          id: found._id || found.id || batchId,
          name: found.name || "Untitled Batch",
          previewImage: resolveBatchThumb(found),
          class: found.class,
          byName: found.byName,
          language: found.language,
          feeTotal: found.feeTotal ?? found.fee?.total ?? found.fee?.amount ?? 0,
          enrolledAt: new Date().toISOString(),
        }
      : { _id: batchId, id: batchId, name: "Enrolled Batch", enrolledAt: new Date().toISOString() };
    saveEnrolledBatchesList([entry, ...state.enrolledBatches]);
  }
  updateBatchTabCounts();
  applyBatchFilter(false);
};

window.loadMoreBatches = function () {
  state.batchDisplayLimit += BATCH_PAGE_SIZE;
  applyBatchFilter(false);
};

function applyBatchFilter(resetLimit = true) {
  if (resetLimit !== false) {
    state.batchDisplayLimit = BATCH_PAGE_SIZE;
  }

  updateBatchTabCounts();

  const sourceList = state.batchViewTab === "enrolled" ? state.enrolledBatches : state.batches;

  const q = (el.searchInput.value || "").trim().toLowerCase();
  el.searchClearBtn.style.display = q ? "block" : "none";

  if (!q) {
    state.filteredBatches = sourceList;
  } else {
    state.filteredBatches = sourceList.filter((b) => {
      if (b._searchText !== undefined) {
        return b._searchText.includes(q);
      }
      const name = (b.name || "").toLowerCase();
      const byName = (b.byName || "").toLowerCase();
      const cls = (b.class || "").toLowerCase();
      const slug = (b.slug || "").toLowerCase();
      const exam = (Array.isArray(b.exam) ? b.exam.join(" ") : b.exam || "").toLowerCase();
      return (
        name.includes(q) ||
        byName.includes(q) ||
        cls.includes(q) ||
        exam.includes(q) ||
        slug.includes(q)
      );
    });
  }

  const visibleBatches = state.filteredBatches.slice(0, state.batchDisplayLimit);
  const totalMatching = state.filteredBatches.length;
  const totalAll = sourceList.length;

  if (state.batchViewTab === "enrolled") {
    el.batchStats.textContent =
      totalAll === 0
        ? "No enrolled batches yet"
        : `Showing ${visibleBatches.length} of ${totalMatching} enrolled batch${totalMatching === 1 ? "" : "es"}`;
  } else {
    el.batchStats.textContent =
      totalMatching === totalAll
        ? `Showing ${visibleBatches.length} of ${totalAll} batches`
        : `Showing ${visibleBatches.length} of ${totalMatching} matching batches (${totalAll} total)`;
  }

  if (totalMatching === 0) {
    el.contentView.innerHTML =
      state.batchViewTab === "enrolled" && !q
        ? `
          <div class="item-row" style="flex-direction:column;justify-content:center;text-align:center;padding:3rem;gap:0.85rem;color:var(--text-muted);">
            <p>You haven't enrolled in any batch yet. Click <strong>Enroll Now</strong> on any batch to save it here.</p>
            <button type="button" class="btn btn-primary" onclick="switchBatchViewTab('all')">Explore Batches</button>
          </div>
        `
        : `
          <div class="item-row" style="justify-content:center;padding:3rem;color:var(--text-muted);">
            No batches match your search "${escapeHtml(q)}".
          </div>
        `;
    return;
  }

  const remaining = totalMatching - visibleBatches.length;
  const loadMoreHtml =
    remaining > 0
      ? `
        <div class="load-more-wrapper">
          <button id="loadMoreBatchesBtn" class="btn-load-more" type="button" onclick="loadMoreBatches()">
            Load More Batches (${remaining} more)
          </button>
        </div>
      `
      : "";

  const studyCapIcon = `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 10v6M2 10l10-5 10 5-10 5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/></svg>`;
  const enrollBookmarkIcon = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/><line x1="12" x2="12" y1="7" y2="13"/><line x1="15" x2="9" y1="10" y2="10"/></svg>`;
  const enrolledCheckIcon = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`;

  el.contentView.innerHTML = `
    <div class="grid-cards">
      ${visibleBatches
        .map((b) => {
          const id = b._id || b.id;
          const thumb = resolveBatchThumb(b);
          const name = escapeHtml(b.name || "Untitled Batch");
          const cls = escapeHtml(b.class ? `Class ${b.class}` : b.byName || "");
          const lang = escapeHtml(b.language || "");
          const enrolled = isBatchEnrolled(id);
          const rawFee = Number(b.feeTotal ?? b.fee?.total ?? b.fee?.amount ?? 0);
          const strikeFeeHtml =
            rawFee > 0
              ? `<span class="batch-price-strike">â‚¹${rawFee.toLocaleString("en-IN")}</span>`
              : "";

          return `
            <div class="card">
              <a href="#/batch/${id}" class="card-thumb-link">
                ${
                  thumb
                    ? `<img src="${escapeHtml(thumb)}" alt="${name}" class="card-thumb" loading="lazy" decoding="async" />`
                    : `<div class="card-thumb-placeholder">PW</div>`
                }
                ${
                  enrolled
                    ? `<span class="card-enrolled-badge">${enrolledCheckIcon}<span>Enrolled</span></span>`
                    : ""
                }
              </a>
              <div class="card-content">
                <a href="#/batch/${id}" class="card-title-link">
                  <h2 class="card-title">${name}</h2>
                </a>
                ${
                  cls || lang
                    ? `<div class="card-meta">
                        ${cls ? `<span class="badge badge-primary">${cls}</span>` : ""}
                        ${lang ? `<span class="badge">${lang}</span>` : ""}
                      </div>`
                    : ""
                }
                <div class="card-footer-actions">
                  <div class="batch-price-row">
                    <span class="batch-price-free">â‚¹ FREE</span>
                    ${strikeFeeHtml}
                  </div>
                  <span class="batch-free-pill">100% Free For Students</span>
                  <a href="#/batch/${id}" class="batch-btn-study">
                    ${studyCapIcon}
                    <span>Study</span>
                  </a>
                  <button
                    type="button"
                    class="batch-btn-enroll ${enrolled ? "is-enrolled" : ""}"
                    onclick="toggleBatchEnroll('${escapeHtml(id)}')"
                  >
                    ${
                      enrolled
                        ? `${enrolledCheckIcon}<span>Enrolled</span>`
                        : `<span>Enroll Now</span>${enrollBookmarkIcon}`
                    }
                  </button>
                </div>
              </div>
            </div>
          `;
        })
        .join("")}
    </div>
    ${loadMoreHtml}
  `;
}

// View: Subjects
async function renderSubjectsView(batchId) {
  const token = state.routeToken;
  el.filterSection.style.display = "none";
  updateBreadcrumbs({ view: "subjects", params: { batchId } });

  el.contentView.innerHTML = `
    <div class="page-header">
      <div class="skeleton" style="height:28px;width:240px;margin-bottom:8px;"></div>
    </div>
    <div class="grid-cards">
      ${Array(4).fill('<div class="card" style="height:120px;"><div class="skeleton" style="height:100%;width:100%;"></div></div>').join("")}
    </div>
  `;

  try {
    let subjects = [];
    let batchName = "Batch Subjects";

    // Primary: /BatchInfo?BatchId={batchId}&Type=details
    try {
      const detRes = await apiGetCached(
        `/BatchInfo?BatchId=${encodeURIComponent(batchId)}&Type=details`,
      );
      if (detRes?.data?.name) batchName = detRes.data.name;
      if (Array.isArray(detRes?.data?.subjects) && detRes.data.subjects.length > 0) {
        subjects = detRes.data.subjects;
      }
    } catch {
      // ignore
    }

    if (token !== state.routeToken) return;

    if (subjects.length === 0) {
      el.contentView.innerHTML = `<div class="item-row" style="justify-content:center;padding:3rem;color:var(--text-muted);">No subjects available in this batch.</div>`;
      return;
    }

    subjects.forEach((s) => {
      cacheSubjectMeta(batchId, s);
    });

    el.contentView.innerHTML = `
      <div class="page-header">
        <h1 class="page-title">${escapeHtml(batchName)}</h1>
        <p class="page-subtitle">Select a subject to view chapters, lectures, and notes</p>
      </div>
      <div class="grid-cards">
        ${subjects
          .map((s) => {
            const subId = s.slug || s._id || s.id;
            const subName = escapeHtml(s.subject || s.subjectName || "Subject");
            const img = s.imageId?.key
              ? `${s.imageId.baseUrl || "https://static.pw.live/"}${s.imageId.key}`
              : "";
            const lecCount = s.lectureCount ? `${s.lectureCount} Lectures` : "";

            return `
              <a href="#/batch/${batchId}/subject/${encodeURIComponent(subId)}" class="card">
                <div class="card-content" style="flex-direction:row;align-items:center;gap:1rem;">
                  ${
                    img
                      ? `<img src="${escapeHtml(img)}" alt="${subName}" loading="lazy" decoding="async" style="width:52px;height:52px;border-radius:12px;object-fit:cover;flex-shrink:0;" />`
                      : `<div class="item-icon" style="width:52px;height:52px;font-weight:800;font-size:1.1rem;">${subName.slice(0, 2).toUpperCase()}</div>`
                  }
                  <div style="min-width:0;flex:1;">
                    <h2 class="card-title" style="margin-bottom:0.2rem;">${subName}</h2>
                    ${lecCount ? `<span class="badge">${lecCount}</span>` : ""}
                  </div>
                </div>
              </a>
            `;
          })
          .join("")}
      </div>
    `;
  } catch (err) {
    if (token !== state.routeToken) return;
    el.contentView.innerHTML = `<div class="item-row" style="justify-content:center;padding:2rem;color:#ef4444;">Error loading subjects: ${escapeHtml(err.message)}</div>`;
  }
}

// View: Topics (Chapters)
async function renderTopicsView(batchId, subjectId) {
  const token = state.routeToken;
  el.filterSection.style.display = "none";
  updateBreadcrumbs({ view: "topics", params: { batchId, subjectId } });

  el.contentView.innerHTML = `
    <div class="list-stack">
      ${Array(6).fill('<div class="item-row"><div class="skeleton" style="height:40px;width:100%;"></div></div>').join("")}
    </div>
  `;

  try {
    const cleanSubjectId = decodeURIComponent(subjectId);
    // Pre-warm subject hex ID & hls.js in background so lecture playback starts immediately
    resolveSubjectHexId(batchId, cleanSubjectId).catch(() => {});
    ensureHlsLoaded();
    const res = await apiGetCached(
      `/SubjectInfo?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(cleanSubjectId)}&page=1`,
    );

    if (token !== state.routeToken) return;

    let topics = Array.isArray(res?.data) ? res.data : [];
    const totalCount = res?.paginate?.totalCount || 0;
    const limit = res?.paginate?.limit || 20;

    if (totalCount > topics.length && limit > 0) {
      const totalPages = Math.ceil(totalCount / limit);
      const pagePromises = [];
      for (let p = 2; p <= totalPages; p++) {
        pagePromises.push(
          apiGetCached(
            `/SubjectInfo?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(cleanSubjectId)}&page=${p}`,
          ).catch(() => null),
        );
      }
      const morePages = await Promise.all(pagePromises);
      if (token !== state.routeToken) return;
      for (const pRes of morePages) {
        if (Array.isArray(pRes?.data)) {
          topics = topics.concat(pRes.data);
        }
      }
    }

    if (topics.length === 0) {
      el.contentView.innerHTML = `<div class="item-row" style="justify-content:center;padding:3rem;color:var(--text-muted);">No chapters found in this subject.</div>`;
      return;
    }

    const mappedSubjectHex = state.subjectSlugToId[`${batchId}::${cleanSubjectId}`] || "";
    const subjectCacheKeys = [cleanSubjectId, mappedSubjectHex].filter(Boolean);
    topics.forEach((t) => {
      cacheTopicMeta(batchId, subjectCacheKeys, t);
    });

    el.contentView.innerHTML = `
      <div class="page-header">
        <h1 class="page-title">Chapters</h1>
        <p class="page-subtitle">${topics.length} chapters available</p>
      </div>
      <div class="list-stack">
        ${topics
          .map((t) => {
            const topicId = t.slug || t._id || t.id;
            const title = escapeHtml(t.name || "Untitled Chapter");
            const videos = t.videos || t.lectureVideos || 0;
            const notes = t.notes || 0;

            return `
              <a href="#/batch/${batchId}/subject/${subjectId}/topic/${encodeURIComponent(topicId)}" class="item-row" style="text-decoration:none;color:inherit;">
                <div class="item-left">
                  <div class="item-icon">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
                  </div>
                  <div class="item-details">
                    <div class="item-title">${title}</div>
                    <div class="item-meta">
                      ${videos ? `<span>${videos} Lectures</span>` : ""}
                      ${notes ? `<span>Â· ${notes} Notes</span>` : ""}
                    </div>
                  </div>
                </div>
                <span class="btn btn-primary" style="padding:0.4rem 0.75rem;font-size:0.75rem;">Open</span>
              </a>
            `;
          })
          .join("")}
      </div>
    `;
  } catch (err) {
    if (token !== state.routeToken) return;
    el.contentView.innerHTML = `<div class="item-row" style="justify-content:center;padding:2rem;color:#ef4444;">Error loading chapters: ${escapeHtml(err.message)}</div>`;
  }
}

// View: Topic Content (Lectures / DPP Videos / Notes / DPP Notes) with Pagination
async function renderTopicContentView(batchId, subjectId, rawTopicId) {
  el.filterSection.style.display = "none";
  const topicId = decodeURIComponent(rawTopicId);
  updateBreadcrumbs({ view: "topicContent", params: { batchId, subjectId, topicId } });

  const tabs = [
    { key: "videos", label: "Lectures" },
    { key: "notes", label: "Notes" },
    { key: "DppNotes", label: "DPP PDF" },
    { key: "DppVideos", label: "DPP Video" },
    { key: "exercises", label: "DPP Quiz" },
  ];

  if (!tabs.some((t) => t.key === state.currentTab)) {
    state.currentTab = "videos";
  }

  el.contentView.innerHTML = `
    <div class="page-header">
      <h1 class="page-title">Chapter Resources</h1>
    </div>
    <div class="tabs-bar">
      ${tabs
        .map(
          (t) =>
            `<button class="tab-btn ${state.currentTab === t.key ? "active" : ""}" type="button" onclick="selectTab('${t.key}', '${encodeAttrArg(batchId)}', '${encodeAttrArg(subjectId)}', '${encodeAttrArg(topicId)}')">${t.label}</button>`,
        )
        .join("")}
    </div>
    <div id="tabContentArea" class="list-stack">
      <div class="item-row"><div class="skeleton" style="height:60px;width:100%;"></div></div>
      <div class="item-row"><div class="skeleton" style="height:60px;width:100%;"></div></div>
    </div>
  `;

  state.contentPagination = {
    batchId,
    subjectId,
    topicId,
    tab: state.currentTab,
    page: 1,
    limit: 20,
    totalCount: 0,
    items: [],
    hasMore: false,
    loading: false,
  };

  // Pre-warm subject & topic metadata (and hls.js when built-in player is active)
  const cleanSubjectId = safeDecodeURIComponent(subjectId || "");
  if (!EXTERNAL_PLAYER_ENABLED) {
    ensureHlsLoaded();
  }
  resolveSubjectMeta(batchId, cleanSubjectId).catch(() => {});
  resolveTopicMeta(batchId, cleanSubjectId, topicId).catch(() => {});

  await fetchAndRenderContentPage(1);
}

window.selectTab = function (tabKey, encodedBatchId, encodedSubjectId, encodedTopicId) {
  state.currentTab = tabKey;
  renderTopicContentView(
    safeDecodeURIComponent(encodedBatchId),
    safeDecodeURIComponent(encodedSubjectId),
    encodedTopicId,
  );
};

async function fetchAndRenderContentPage(page) {
  const area = document.getElementById("tabContentArea");
  if (!area) return;

  const pState = state.contentPagination;
  if (pState.loading) return;
  pState.loading = true;
  const token = state.routeToken;
  const activeTab = pState.tab;

  const loadMoreBtn = document.getElementById("loadMoreBtn");
  if (loadMoreBtn) {
    loadMoreBtn.disabled = true;
    loadMoreBtn.textContent = "Loading...";
  }

  try {
    const cleanSubjectId = decodeURIComponent(pState.subjectId);
    const res = await apiGetCached(
      `/TopicInfo?BatchId=${encodeURIComponent(pState.batchId)}&SubjectId=${encodeURIComponent(cleanSubjectId)}&TopicId=${encodeURIComponent(pState.topicId)}&ContentType=${encodeURIComponent(pState.tab)}&page=${page}`,
    );

    if (token !== state.routeToken || pState.tab !== activeTab) return;

    const newItems = Array.isArray(res?.data) ? res.data : [];
    const paginate = res?.paginate || {};
    const limit = paginate.limit || 20;
    const totalCount = paginate.totalCount || 0;

    if (page === 1) {
      pState.items = newItems;
    } else {
      pState.items = pState.items.concat(newItems);
    }

    pState.page = page;
    pState.limit = limit;
    pState.totalCount = totalCount;
    pState.hasMore =
      totalCount > 0 ? page * limit < totalCount : newItems.length >= limit && newItems.length > 0;

    renderContentsList(area);
  } catch (err) {
    if (page === 1) {
      area.innerHTML = `<div class="item-row" style="justify-content:center;padding:2rem;color:#ef4444;">Failed to load ${pState.tab}: ${escapeHtml(err.message)}</div>`;
    } else if (loadMoreBtn) {
      loadMoreBtn.disabled = false;
      loadMoreBtn.textContent = "Retry Load More";
    }
  } finally {
    pState.loading = false;
  }
}

window.loadMoreContents = function () {
  const nextPage = state.contentPagination.page + 1;
  fetchAndRenderContentPage(nextPage);
};

function extractScheduleAttachments(data, fallbackTitle = "Class Notes") {
  const attachments = [];
  const seenUrls = new Set();

  const pushAttachment = (att, groupTitle, badgeLabel) => {
    if (!att) return;
    const rawUrl =
      att.url ||
      att.download_url ||
      att.fileUrl ||
      (att.key ? `${att.baseUrl || "https://static.pw.live/"}${att.key}` : "");
    const directUrl = toDirectStaticPwUrl(rawUrl);
    if (!directUrl || seenUrls.has(directUrl)) return;
    seenUrls.add(directUrl);
    attachments.push({
      title: cleanNotesTitle(att.name, groupTitle || fallbackTitle),
      subtitle: groupTitle || "",
      badge: badgeLabel || "PDF",
      url: directUrl,
      createdAt: att.createdAt || "",
    });
  };

  for (const hw of data?.homeworkIds || []) {
    const badge = hw.note || "Class Notes";
    const groupTitle = hw.topic || fallbackTitle;
    for (const a of hw.attachmentIds || []) {
      pushAttachment(a, groupTitle, badge);
    }
  }

  for (const hw of data?.dppHomeworks || []) {
    const badge = hw.note || "DPP";
    const groupTitle = hw.topic || fallbackTitle;
    for (const a of hw.attachmentIds || []) {
      pushAttachment(a, groupTitle, badge);
    }
  }

  for (const a of data?.attachmentIds || []) {
    pushAttachment(a, fallbackTitle, "Attachment");
  }

  return attachments;
}

// View: Schedule Details (/v1/batches/:batchId/subject/:subjectId/schedule/:scheduleId/schedule-details)
async function renderScheduleDetailsView(batchId, subjectId, scheduleId, topicId = "") {
  const token = state.routeToken;
  el.filterSection.style.display = "none";
  updateBreadcrumbs({
    view: "scheduleDetails",
    params: { batchId, subjectId, topicId, scheduleId },
  });

  el.contentView.innerHTML = `
    <div class="list-stack">
      <div class="item-row"><div class="skeleton" style="height:110px;width:100%;"></div></div>
      <div class="item-row"><div class="skeleton" style="height:80px;width:100%;"></div></div>
    </div>
  `;

  try {
    const cleanSubjectId = decodeURIComponent(subjectId);
    const cleanTopicId = safeDecodeURIComponent(topicId || "");
    if (!EXTERNAL_PLAYER_ENABLED) {
      ensureHlsLoaded();
    }
    resolveSubjectMeta(batchId, cleanSubjectId).catch(() => {});
    if (cleanTopicId) {
      resolveTopicMeta(batchId, cleanSubjectId, cleanTopicId).catch(() => {});
    }
    const res = await apiGetCached(
      `/v1/batches/${batchId}/subject/${encodeURIComponent(cleanSubjectId)}/schedule/${encodeURIComponent(scheduleId)}/schedule-details`,
    );
    if (token !== state.routeToken) return;

    const data = res?.data;
    if (!data) {
      throw new Error("Schedule details not found.");
    }

    const title = data.topic || data.videoDetails?.name || "Lecture Details";
    const thumb = data.videoDetails?.image || "";
    const duration = data.videoDetails?.duration || "";
    const dateLabel = data.startTime ? formatUploadedDate(data.startTime) : "";
    const fallbackUrl = data.url || data.videoDetails?.videoUrl || "";
    const videoDetailsId = data.videoDetails?._id || data.videoDetails?.id || "";
    const attachments = extractScheduleAttachments(data, title);
    const backHash = topicId
      ? `#/batch/${batchId}/subject/${subjectId}/topic/${topicId}`
      : `#/batch/${batchId}/subject/${subjectId}`;

    const attachmentsHtml =
      attachments.length > 0
        ? `
          <div class="notes-grid">
            ${attachments
              .map(
                (att) => `
                  <div class="note-card">
                    <div class="note-card-top">
                      <span class="badge badge-primary" style="margin-bottom:0.45rem;">${escapeHtml(att.badge)}</span>
                      <h3 class="note-card-title" title="${escapeHtml(att.title)}">${escapeHtml(att.title)}</h3>
                      <span class="note-card-date">${escapeHtml(att.createdAt ? formatUploadedDate(att.createdAt) : "PDF Document")}</span>
                    </div>
                    <div class="note-card-actions">
                      <button class="note-action-btn" type="button" title="View Document" onclick="openPdfDialog('${encodeAttrArg(att.title)}', '${encodeAttrArg(att.url)}')">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
                      </button>
                      <button class="note-action-btn" type="button" title="Download Document" onclick="downloadDirectPdf('${encodeAttrArg(att.title)}', '${encodeAttrArg(att.url)}', this)">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                      </button>
                    </div>
                  </div>
                `,
              )
              .join("")}
          </div>
        `
        : `<div class="item-row" style="justify-content:center;padding:2rem;color:var(--text-muted);">No notes or attachments available for this lecture.</div>`;

    const timelineItems = Array.isArray(data.timeline) ? data.timeline : [];
    const timelineHtml =
      timelineItems.length > 0
        ? `
          <div class="schedule-section">
            <h2 class="schedule-section-title">Topics Covered</h2>
            <div class="list-stack">
              ${timelineItems
                .map(
                  (t) => `
                    <div class="item-row">
                      <div class="item-details">
                        <div class="item-title">${escapeHtml(t.topic || t.title || t.name || "Topic")}</div>
                        ${t.time !== undefined ? `<div class="item-meta"><span>${escapeHtml(String(t.time))}</span></div>` : ""}
                      </div>
                    </div>
                  `,
                )
                .join("")}
            </div>
          </div>
        `
        : "";

    el.contentView.innerHTML = `
      <div class="schedule-back-row">
        <a href="${backHash}" class="btn btn-secondary">â† Back</a>
      </div>
      <div class="schedule-hero-card">
        <div class="schedule-hero-main">
          <div class="item-video-thumb schedule-hero-thumb">
            ${thumb ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(title)}" decoding="async" />` : '<div class="card-thumb-placeholder">â–¶</div>'}
          </div>
          <div class="item-details">
            ${data.subject?.name ? `<span class="badge badge-primary" style="margin-bottom:0.4rem;">${escapeHtml(data.subject.name)}</span>` : ""}
            <h1 class="page-title" style="font-size:1.15rem;">${escapeHtml(title)}</h1>
            <div class="item-meta">
              ${duration ? `<span>${escapeHtml(duration)}</span>` : ""}
              ${dateLabel ? `<span>Â· ${escapeHtml(dateLabel)}</span>` : ""}
            </div>
          </div>
        </div>
        <div class="schedule-hero-actions">
          <button
            class="btn btn-primary"
            type="button"
            onpointerdown="prefetchLectureStream('${encodeAttrArg(batchId)}', '${encodeAttrArg(data._id || scheduleId)}', '${encodeAttrArg(cleanSubjectId)}')"
            onmouseenter="prefetchLectureStream('${encodeAttrArg(batchId)}', '${encodeAttrArg(data._id || scheduleId)}', '${encodeAttrArg(cleanSubjectId)}')"
            onclick="playVideoDirect('${encodeAttrArg(batchId)}', '${encodeAttrArg(data._id || scheduleId)}', '${encodeAttrArg(title)}', '${encodeAttrArg(videoDetailsId)}', '${encodeAttrArg(duration)}', '${encodeAttrArg(fallbackUrl)}', '${encodeAttrArg(cleanSubjectId)}', '${encodeAttrArg(safeDecodeURIComponent(topicId || (Array.isArray(data.tags) ? (typeof data.tags[0] === "string" ? data.tags[0] : data.tags[0]?._id || data.tags[0]?.name || "") : "")))}')"
          >
            â–¶ Watch Lecture
          </button>
        </div>
      </div>
      <div class="schedule-section">
        <h2 class="schedule-section-title">Notes &amp; Attachments (${attachments.length})</h2>
        ${attachmentsHtml}
      </div>
      ${timelineHtml}
    `;
  } catch (err) {
    if (token !== state.routeToken) return;
    el.contentView.innerHTML = `
      <div class="item-row" style="flex-direction:column;text-align:center;padding:2rem;">
        <h3 style="color:#ef4444;margin-bottom:0.5rem;">Failed to load lecture details</h3>
        <p style="font-size:0.85rem;color:var(--text-muted);margin-bottom:1rem;">${escapeHtml(err.message)}</p>
        <button class="btn btn-primary" type="button" onclick="window.location.reload()">Retry</button>
      </div>
    `;
  }
}

function renderContentsList(container) {
  const { items, tab, batchId, subjectId, topicId, hasMore } = state.contentPagination;

  if (!items || items.length === 0) {
    container.innerHTML = `<div class="item-row" style="justify-content:center;padding:3rem;color:var(--text-muted);">No ${tab} available in this chapter.</div>`;
    return;
  }

  // Videos (Lectures & DPP Videos)
  if (tab === "videos" || tab === "DppVideos") {
    const listHtml = items
      .map((item) => {
        const title = item.topic || item.name || item.videoDetails?.name || "Lecture Video";
        const thumb = item.videoDetails?.image || item.image || "";
        const duration = item.videoDetails?.duration || item.duration || "";
        const lectureId = item._id || item.id;
        const videoDetailsId = item.videoDetails?._id || item.videoDetails?.id || "";
        const fallbackUrl = item.url || item.videoDetails?.videoUrl || "";
        const scheduleHash = `#/batch/${batchId}/subject/${subjectId}/topic/${encodeURIComponent(topicId)}/schedule/${encodeURIComponent(lectureId)}`;

        return `
          <div class="item-row">
            <div class="item-left">
              <div class="item-video-thumb">
                ${thumb ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(title)}" loading="lazy" decoding="async" />` : '<div class="card-thumb-placeholder">â–¶</div>'}
              </div>
              <div class="item-details">
                <div class="item-title">${escapeHtml(title)}</div>
                <div class="item-meta">
                  ${duration ? `<span>${escapeHtml(duration)}</span>` : ""}
                  ${item.startTime ? `<span>Â· ${formatUploadedDate(item.startTime)}</span>` : ""}
                </div>
              </div>
            </div>
            <div class="item-actions-group">
              <button
                class="btn btn-primary"
                type="button"
                onpointerdown="prefetchLectureStream('${encodeAttrArg(batchId)}', '${encodeAttrArg(lectureId)}', '${encodeAttrArg(safeDecodeURIComponent(subjectId || ""))}')"
                onmouseenter="prefetchLectureStream('${encodeAttrArg(batchId)}', '${encodeAttrArg(lectureId)}', '${encodeAttrArg(safeDecodeURIComponent(subjectId || ""))}')"
                onclick="playVideoDirect('${encodeAttrArg(batchId)}', '${encodeAttrArg(lectureId)}', '${encodeAttrArg(title)}', '${encodeAttrArg(videoDetailsId)}', '${encodeAttrArg(duration)}', '${encodeAttrArg(fallbackUrl)}', '${encodeAttrArg(safeDecodeURIComponent(subjectId || ""))}', '${encodeAttrArg(topicId)}')"
              >
                â–¶ Play
              </button>
              <a class="btn btn-secondary" href="${scheduleHash}">
                Notes &amp; more
              </a>
            </div>
          </div>
        `;
      })
      .join("");

    const loadMoreHtml = hasMore
      ? `
        <div class="load-more-wrapper">
          <button id="loadMoreBtn" class="btn-load-more" type="button" onclick="loadMoreContents()">Load More</button>
        </div>
      `
      : "";

    container.innerHTML = listHtml + loadMoreHtml;
    return;
  }

  // DPP Quiz (exercises)
  if (tab === "exercises") {
    const quizzes = [];
    const seenQuizIds = new Set();

    const pushQuizEntry = (testId, title, details, dateVal) => {
      const cleanId = String(testId || "").trim();
      if (!cleanId || seenQuizIds.has(cleanId)) return;
      seenQuizIds.add(cleanId);
      quizzes.push({
        testId: cleanId,
        title: title || "DPP Quiz",
        totalQuestions: Number(details?.totalQuestions || 0),
        maxDuration: Number(details?.maxDuration || 0),
        totalMarks: Number(details?.totalMarks || 0),
        dateVal: dateVal || "",
      });
    };

    for (const item of items) {
      const fallbackTitle = item.topic || item.name || item.title || "DPP Quiz";
      const dateVal = item.startTime || item.date || item.createdAt || "";
      const exList = Array.isArray(item.exerciseIds) ? item.exerciseIds : [];

      if (exList.length > 0) {
        for (const ex of exList) {
          const exTitle = ex.title || ex.name || fallbackTitle;
          const contentArr = Array.isArray(ex.content) ? ex.content : [];
          if (contentArr.length > 0) {
            for (const c of contentArr) {
              const tid = c.exerciseId || c.exerciseDetails?._id || c._id;
              pushQuizEntry(tid, c.title || exTitle, c.exerciseDetails || c, dateVal);
            }
          } else if (ex.exerciseId || ex._id) {
            pushQuizEntry(ex.exerciseId || ex._id, exTitle, ex.exerciseDetails || ex, dateVal);
          }
        }
      } else if (item.exerciseId || item.testId || item._id) {
        pushQuizEntry(
          item.exerciseId || item.testId || item._id,
          fallbackTitle,
          item.exerciseDetails || item,
          dateVal,
        );
      }
    }

    if (quizzes.length === 0) {
      container.innerHTML =
        '<div class="item-row" style="justify-content:center;padding:3rem;color:var(--text-muted);">No DPP Quizzes available in this chapter.</div>';
      return;
    }

    const quizCardsHtml = quizzes
      .map((q) => {
        const quizHref = `#/batch/${batchId}/subject/${subjectId}/topic/${encodeURIComponent(topicId)}/quiz/${encodeURIComponent(q.testId)}?title=${encodeURIComponent(q.title)}`;
        const metaParts = [];
        if (q.totalQuestions > 0) metaParts.push(`${q.totalQuestions} Questions`);
        if (q.maxDuration > 0) metaParts.push(`${q.maxDuration} min`);
        if (q.totalMarks > 0) metaParts.push(`${q.totalMarks} Marks`);
        if (q.dateVal) metaParts.push(formatUploadedDate(q.dateVal));

        return `
          <div class="quiz-list-card">
            <div class="quiz-list-top">
              <div class="quiz-list-icon" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M9 11l3 3L22 4"></path>
                  <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path>
                </svg>
              </div>
              <div class="quiz-list-body">
                <div class="quiz-list-title">${escapeHtml(q.title)}</div>
                <div class="quiz-list-meta">
                  ${metaParts.map((m) => `<span class="quiz-list-meta-item">${escapeHtml(m)}</span>`).join("<span>Â·</span>")}
                </div>
              </div>
            </div>
            <div class="quiz-list-actions">
              <a class="btn-quiz-start" href="${quizHref}">
                Start Quiz
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M5 12h14"></path>
                  <path d="m12 5 7 7-7 7"></path>
                </svg>
              </a>
            </div>
          </div>
        `;
      })
      .join("");

    const loadMoreHtml = hasMore
      ? `
        <div class="load-more-wrapper">
          <button id="loadMoreBtn" class="btn-load-more" type="button" onclick="loadMoreContents()">Load More</button>
        </div>
      `
      : "";

    container.innerHTML = quizCardsHtml + loadMoreHtml;
    return;
  }

  // Notes & DPP Notes
  const cardsHtml = items
    .map((item) => {
      const fallbackTitle = item.topic || item.name || "Class Notes";
      const attachments = [];

      for (const hw of item.homeworkIds || []) {
        for (const a of hw.attachmentIds || []) {
          const rawUrl =
            a.url ||
            a.download_url ||
            a.fileUrl ||
            (a.key ? `${a.baseUrl || "https://static.pw.live/"}${a.key}` : "");
          const directUrl = toDirectStaticPwUrl(rawUrl);
          if (directUrl) {
            attachments.push({
              title: cleanNotesTitle(a.name, hw.topic || fallbackTitle),
              url: directUrl,
            });
          }
        }
      }

      for (const a of item.attachmentIds || []) {
        const rawUrl =
          a.url ||
          a.download_url ||
          a.fileUrl ||
          (a.key ? `${a.baseUrl || "https://static.pw.live/"}${a.key}` : "");
        const directUrl = toDirectStaticPwUrl(rawUrl);
        if (directUrl) {
          attachments.push({
            title: cleanNotesTitle(a.name, fallbackTitle),
            url: directUrl,
          });
        }
      }

      if (attachments.length === 0 && item.url && /^https?:\/\//i.test(item.url)) {
        attachments.push({ title: fallbackTitle, url: toDirectStaticPwUrl(item.url) });
      }

      const displayTitle = attachments[0]?.title || fallbackTitle;
      const pdfUrl = attachments[0]?.url || "";
      const dateText = formatUploadedDate(item.startTime || item.date);

      return `
        <div class="note-card">
          <div class="note-card-top">
            <h3 class="note-card-title" title="${escapeHtml(displayTitle)}">${escapeHtml(displayTitle)}</h3>
            <span class="note-card-date">${escapeHtml(dateText)}</span>
          </div>
          <div class="note-card-actions">
            ${
              pdfUrl
                ? `
                  <button class="note-action-btn" type="button" title="View Document" onclick="openPdfDialog('${encodeAttrArg(displayTitle)}', '${encodeAttrArg(pdfUrl)}')">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
                  </button>
                  <button class="note-action-btn" type="button" title="Download Document" onclick="downloadDirectPdf('${encodeAttrArg(displayTitle)}', '${encodeAttrArg(pdfUrl)}', this)">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                  </button>
                `
                : '<span style="font-size:0.75rem;color:var(--text-muted);">No File</span>'
            }
          </div>
        </div>
      `;
    })
    .join("");

  const loadMoreHtml = hasMore
    ? `
      <div class="load-more-wrapper">
        <button id="loadMoreBtn" class="btn-load-more" type="button" onclick="loadMoreContents()">Load More</button>
      </div>
    `
    : "";

  container.innerHTML = `
    <div class="notes-grid">
      ${cardsHtml}
    </div>
    ${loadMoreHtml}
  `;
}

// Download a PDF directly into user's device storage (always stripping cors.testfile.eu.org)
async function downloadPdfToDevice(rawUrl, title) {
  const directUrl = toDirectStaticPwUrl(rawUrl);
  const filename = cleanPdfFilename(title);
  if (!directUrl) return false;

  const fetchCandidates = [];
  for (let i = 0; i < STREAM_PROXY_HOSTS.length; i++) {
    fetchCandidates.push(buildStreamProxyUrl(directUrl, i));
  }
  fetchCandidates.push(directUrl);

  for (const candidateUrl of fetchCandidates) {
    try {
      const res = await fetch(candidateUrl, { mode: "cors" });
      if (!res.ok) continue;
      const rawBlob = await res.blob();
      if (!rawBlob || rawBlob.size === 0) continue;
      const mimeType =
        rawBlob.type && rawBlob.type !== "application/octet-stream"
          ? rawBlob.type
          : /\.pdf(\?|$)/i.test(directUrl)
            ? "application/pdf"
            : "application/octet-stream";
      const fileBlob = rawBlob.type === mimeType ? rawBlob : new Blob([rawBlob], { type: mimeType });
      const objectUrl = URL.createObjectURL(fileBlob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
      return true;
    } catch {
      // Try next proxy/direct candidate
    }
  }

  // Final fallback: direct static.pw.live URL (never cors.testfile.eu.org)
  const a = document.createElement("a");
  a.href = directUrl;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  return false;
}

// Direct Download from Card icon
window.downloadDirectPdf = async function (encodedTitle, encodedUrl, triggerBtn = null) {
  const title = safeDecodeURIComponent(encodedTitle);
  const url = safeDecodeURIComponent(encodedUrl);
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.style.opacity = "0.55";
  }
  try {
    await downloadPdfToDevice(url, title);
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.style.opacity = "";
    }
  }
};

function isBunnyWorkerCooldown(index) {
  const until = state.bunnyWorkerCooldownUntil?.[index] || 0;
  return Date.now() < until;
}

function markBunnyWorkerCooldown(index, ms = 30000) {
  if (!Array.isArray(state.bunnyWorkerCooldownUntil)) {
    state.bunnyWorkerCooldownUntil = new Array(BUNNY_CDN_WORKERS.length).fill(0);
  }
  state.bunnyWorkerCooldownUntil[index] = Date.now() + ms;
}

function pickInitialBunnyWorkerIndex() {
  const current = state.bunnyWorkerIndex || 0;
  if (!isBunnyWorkerCooldown(current)) return current;
  for (let offset = 1; offset <= BUNNY_CDN_WORKERS.length; offset++) {
    const idx = (current + offset) % BUNNY_CDN_WORKERS.length;
    if (!isBunnyWorkerCooldown(idx)) return idx;
  }
  return current;
}

function getNextHealthyBunnyWorkerIndex(currentIndex) {
  for (let offset = 1; offset <= BUNNY_CDN_WORKERS.length; offset++) {
    const idx = (currentIndex + offset) % BUNNY_CDN_WORKERS.length;
    if (!isBunnyWorkerCooldown(idx)) return idx;
  }
  return (currentIndex + 1) % BUNNY_CDN_WORKERS.length;
}

function getBunnyWorkerIndexFromUrl(url) {
  if (!url) return -1;
  return BUNNY_CDN_WORKERS.findIndex((host) => url.startsWith(`${host}/`));
}

function buildBunnyWorkerUrl(targetUrl, workerIndex = pickInitialBunnyWorkerIndex()) {
  let clean = normalizeStreamUrl(targetUrl);
  if (!clean) return "";
  if (clean.includes("/api/stream-proxy?")) {
    clean = unwrapStreamProxyUrl(clean);
  }
  if (getBunnyWorkerIndexFromUrl(clean) >= 0) return clean;
  const total = BUNNY_CDN_WORKERS.length;
  const idx = ((workerIndex % total) + total) % total;
  const host = BUNNY_CDN_WORKERS[idx] || BUNNY_CDN_WORKERS[0];
  return `${host}/stream.m3u8?dnurl=${encodeURIComponent(clean)}`;
}

function buildBunnyPlaybackSteps(rawBunnyUrl) {
  const steps = [];
  const workerIdx = pickInitialBunnyWorkerIndex();
  // HLS direct steps across all 5 cdn.lrntX.workers.dev mirrors
  for (let offset = 0; offset < BUNNY_CDN_WORKERS.length; offset++) {
    const idx = (workerIdx + offset) % BUNNY_CDN_WORKERS.length;
    const workerUrl = buildBunnyWorkerUrl(rawBunnyUrl, idx);
    steps.push({
      engine: "hls-direct",
      url: workerUrl,
      copyUrl: workerUrl,
      workerIndex: idx,
      isCdnWorker: true,
      longFragTimeout: true,
    });
  }
  // Safari/iOS native HLS fallback across the worker pool
  for (let offset = 0; offset < BUNNY_CDN_WORKERS.length; offset++) {
    const idx = (workerIdx + offset) % BUNNY_CDN_WORKERS.length;
    const workerUrl = buildBunnyWorkerUrl(rawBunnyUrl, idx);
    steps.push({
      engine: "native-direct",
      url: workerUrl,
      copyUrl: workerUrl,
      workerIndex: idx,
      isCdnWorker: true,
      longFragTimeout: true,
    });
  }
  return steps;
}

function getStreamProxyBase(proxyIndex = 0) {
  const host = STREAM_PROXY_HOSTS[proxyIndex] || STREAM_PROXY_HOSTS[0];
  return `${host}/api/stream-proxy?url=`;
}

function buildStreamProxyUrl(targetUrl, proxyIndex = 0) {
  if (!targetUrl) return "";
  const cleanTarget = targetUrl.includes("/api/stream-proxy?")
    ? unwrapStreamProxyUrl(targetUrl)
    : targetUrl;
  return `${getStreamProxyBase(proxyIndex)}${encodeURIComponent(cleanTarget)}`;
}

function unwrapStreamProxyUrl(maybeProxy, baseDirUrl = "") {
  if (!maybeProxy) return maybeProxy;
  if (maybeProxy.includes("/api/stream-proxy?")) {
    try {
      const u = new URL(maybeProxy, window.location.href);
      return u.searchParams.get("url") || maybeProxy;
    } catch {
      return maybeProxy;
    }
  }
  if (baseDirUrl) {
    for (const host of STREAM_PROXY_HOSTS) {
      const proxyPrefix = `${host}/api/`;
      if (maybeProxy.startsWith(proxyPrefix)) {
        const rel = maybeProxy.slice(proxyPrefix.length);
        if (!rel.startsWith("stream-proxy")) {
          return `${baseDirUrl}${rel}`;
        }
      }
    }
  }
  return maybeProxy;
}

function getBucketRootUrl(url) {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    let dir = parsed.pathname.slice(0, parsed.pathname.lastIndexOf("/") + 1);
    const hlsIdx = dir.toLowerCase().indexOf("/hls/");
    if (hlsIdx !== -1) {
      dir = dir.slice(0, hlsIdx + 1);
    }
    return `${parsed.origin}${dir}`;
  } catch {
    return "";
  }
}

function convertMpdToM3u8Url(url) {
  if (!url) return "";
  if (/\.mpd(\?|#|%3F|$)/i.test(url)) {
    return url.replace(/\.mpd(\?|#|%3F|$)/i, ".m3u8$1");
  }
  return url;
}

function isM3u8StreamUrl(url) {
  if (!url) return false;
  const s = String(url);
  return /\.m3u8(\?|#|%3F|$)/i.test(s) || s.includes(".m3u8");
}

function isMpdStreamUrl(url) {
  if (!url) return false;
  const s = String(url);
  return /\.mpd(\?|#|%3F|$)/i.test(s) || s.includes(".mpd");
}

function convertM3u8ToMpdUrl(url) {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    const root = getBucketRootUrl(url);
    if (!root) return "";
    if (/master\.m3u8$/i.test(parsed.pathname) || /\/hls\/\d+\/main\.m3u8$/i.test(parsed.pathname)) {
      return `${root}master.mpd${parsed.search}`;
    }
    return url.replace(/\.m3u8(\?|#|$)/i, ".mpd$1");
  } catch {
    return "";
  }
}

function appendQueryToSegment(url, query) {
  if (!url || !query) return url;
  const clean = query.startsWith("?") ? query.slice(1) : query;
  if (!clean || url.includes("Signature=") || url.includes(clean)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}${clean}`;
}


async function destroyActivePlayers() {
  let hadActiveMedia = false;
  if (state.nativeFallbackTimer) {
    clearTimeout(state.nativeFallbackTimer);
    state.nativeFallbackTimer = null;
  }
  if (state.hlsInstance) {
    hadActiveMedia = true;
    try {
      state.hlsInstance.destroy();
    } catch {
      // ignore
    }
    state.hlsInstance = null;
  }
  if (state.shakaInstance) {
    hadActiveMedia = true;
    try {
      await state.shakaInstance.destroy();
    } catch {
      // ignore
    }
    state.shakaInstance = null;
  }
  if (state.dashInstance) {
    hadActiveMedia = true;
    try {
      state.dashInstance.reset();
    } catch {
      // ignore
    }
    state.dashInstance = null;
  }
  if (el.mainVideoPlayer) {
    el.mainVideoPlayer.pause();
    if (hadActiveMedia || el.mainVideoPlayer.hasAttribute("src") || el.mainVideoPlayer.currentSrc) {
      el.mainVideoPlayer.removeAttribute("src");
      el.mainVideoPlayer.load();
    }
  }
}

function markStreamProxyCooldown(idx, durationMs = 60000) {
  if (!Array.isArray(state.proxyCooldownUntil)) {
    state.proxyCooldownUntil = new Array(STREAM_PROXY_HOSTS.length).fill(0);
  }
  state.proxyCooldownUntil[idx] = Date.now() + durationMs;
  if (state.streamProxyIndex === idx) {
    state.proxyVerified = false;
  }
}

function getNextHealthyProxyIndex(currentIdx) {
  const now = Date.now();
  const total = STREAM_PROXY_HOSTS.length;
  for (let offset = 1; offset <= total; offset++) {
    const candidate = (currentIdx + offset) % total;
    if (!state.proxyCooldownUntil || now >= (state.proxyCooldownUntil[candidate] || 0)) {
      return candidate;
    }
  }
  return (currentIdx + 1) % total;
}

function pickInitialProxyIndex() {
  const total = STREAM_PROXY_HOSTS.length;
  const current = ((state.streamProxyIndex || 0) % total + total) % total;
  const now = Date.now();
  if (!state.proxyCooldownUntil || now >= (state.proxyCooldownUntil[current] || 0)) {
    return current;
  }
  return getNextHealthyProxyIndex(current);
}

function buildPlaybackSteps(sources) {
  const steps = [];
  const seen = new Set();
  const pushStep = (step) => {
    if (!step.url) return;
    const key = `${step.engine}::${step.url}`;
    if (seen.has(key)) return;
    seen.add(key);
    steps.push(step);
  };

  sources.forEach((src) => {
    const raw = normalizeStreamUrl(src?.url);
    if (!raw) return;
    const isDirectStreamApi = Boolean(src?.directHlsOnly);

    if (isDirectStreamApi) {
      const longFragTimeout = Boolean(src?.longFragTimeout ?? true);
      pushStep({
        engine: "hls-direct",
        url: raw,
        copyUrl: raw,
        longFragTimeout,
      });
      pushStep({
        engine: "native-direct",
        url: raw,
        copyUrl: raw,
        longFragTimeout,
      });
      return;
    }

    // Raw Bunny CDN / Testwave URLs (.docx/.pdf) require Referer: https://vidcloud.eu.org/.
    // Route through cdn.lrnt1-5.workers.dev with automatic rotation and fallback.
    if (isBunnyOrTestwaveUrl(raw)) {
      buildBunnyPlaybackSteps(raw).forEach(pushStep);
      return;
    }

    const isMpd = /\.mpd(\?|#|$)/i.test(raw);
    const isM3u8 = /\.m3u8(\?|#|$)/i.test(raw);
    const m3u8Url = isMpd ? convertMpdToM3u8Url(raw) : isM3u8 ? raw : "";
    const mpdUrl = isMpd ? raw : isM3u8 ? convertM3u8ToMpdUrl(raw) : "";

    if (m3u8Url) {
      // 1. Primary: stream.lrnt(1-5).workers.dev (hls-proxy)
      const startProxy = pickInitialProxyIndex();
      for (let offset = 0; offset < STREAM_PROXY_HOSTS.length; offset++) {
        const idx = (startProxy + offset) % STREAM_PROXY_HOSTS.length;
        pushStep({
          engine: "hls-proxy",
          url: m3u8Url,
          copyUrl: raw,
          proxyIndex: idx,
        });
      }
      // 2. Secondary: cdn.lrnt(1-5).workers.dev
      buildBunnyPlaybackSteps(m3u8Url).forEach(pushStep);
      // 3. Last fallback: 1.lrnt(1-5).workers.dev (hls-worker)
      const startWorker = pickHealthyStreamWorkerIndex();
      for (let offset = 0; offset < STREAM_WORKERS.length; offset++) {
        const idx = (startWorker + offset) % STREAM_WORKERS.length;
        const workerUrl = buildStreamWorkerProxyHlsUrl(m3u8Url, idx);
        pushStep({
          engine: "hls-worker",
          url: workerUrl,
          copyUrl: workerUrl,
          workerIndex: idx,
        });
      }
      pushStep({ engine: "hls-direct", url: m3u8Url, copyUrl: raw });
    }
    if (mpdUrl) {
      pushStep({ engine: "shaka-proxy", url: mpdUrl, copyUrl: raw });
      pushStep({ engine: "shaka-direct", url: mpdUrl, copyUrl: raw });
      pushStep({ engine: "dashjs-proxy", url: mpdUrl, copyUrl: raw });
    }
    if (m3u8Url) {
      pushStep({ engine: "native-direct", url: m3u8Url, copyUrl: raw });
    } else if (!mpdUrl) {
      pushStep({ engine: "native-direct", url: raw, copyUrl: raw });
    }
  });

  return steps;
}

function isMongoObjectId(val) {
  return /^[a-f0-9]{24}$/i.test(String(val || "").trim());
}

function cacheSubjectMeta(batchId, subjectObj) {
  if (!batchId || !subjectObj) return;
  const hexId = String(subjectObj._id || subjectObj.id || "").trim();
  const slug = String(subjectObj.slug || "").trim();
  if (slug && isMongoObjectId(hexId)) {
    state.subjectSlugToId[`${batchId}::${slug}`] = hexId;
    state.subjectIdToSlug[`${batchId}::${hexId}`] = slug;
  }
}

function cacheTopicMeta(batchId, subjectKeys, topicObj) {
  if (!batchId || !topicObj) return;
  const hexId = String(topicObj._id || topicObj.id || "").trim();
  const slug = String(topicObj.slug || "").trim();
  const name = String(topicObj.name || "").trim();
  const meta = { id: hexId, slug, name };
  const keys = Array.isArray(subjectKeys) ? subjectKeys : [subjectKeys];
  const normalizedSubKeys = [...new Set(keys.map((k) => String(k || "").trim()).filter(Boolean))];
  if (normalizedSubKeys.length === 0) normalizedSubKeys.push("*");

  for (const subKey of normalizedSubKeys) {
    if (slug) state.topicMetaCache[`${batchId}::${subKey}::${slug}`] = meta;
    if (hexId) state.topicMetaCache[`${batchId}::${subKey}::${hexId}`] = meta;
    if (name) state.topicMetaCache[`${batchId}::${subKey}::name::${name.toLowerCase()}`] = meta;
  }
}

function lookupCachedTopicMeta(batchId, subjectKeys, topicRef, fallbackId = "", fallbackName = "") {
  const keys = [...new Set((Array.isArray(subjectKeys) ? subjectKeys : [subjectKeys]).filter(Boolean))];
  const ref = String(topicRef || "").trim();
  const fbId = String(fallbackId || "").trim();
  const fbName = String(fallbackName || "").trim();

  for (const subKey of keys) {
    if (ref && state.topicMetaCache[`${batchId}::${subKey}::${ref}`]) {
      return state.topicMetaCache[`${batchId}::${subKey}::${ref}`];
    }
    if (fbId && state.topicMetaCache[`${batchId}::${subKey}::${fbId}`]) {
      return state.topicMetaCache[`${batchId}::${subKey}::${fbId}`];
    }
    if (ref && state.topicMetaCache[`${batchId}::${subKey}::name::${ref.toLowerCase()}`]) {
      return state.topicMetaCache[`${batchId}::${subKey}::name::${ref.toLowerCase()}`];
    }
    if (fbName && state.topicMetaCache[`${batchId}::${subKey}::name::${fbName.toLowerCase()}`]) {
      return state.topicMetaCache[`${batchId}::${subKey}::name::${fbName.toLowerCase()}`];
    }
  }
  return null;
}

async function resolveSubjectMeta(batchId, subjectId) {
  const clean = String(subjectId || "").trim();
  if (!clean) return { id: "", slug: "" };

  const isHex = isMongoObjectId(clean);
  if (isHex && state.subjectIdToSlug[`${batchId}::${clean}`]) {
    return { id: clean, slug: state.subjectIdToSlug[`${batchId}::${clean}`] };
  }
  if (!isHex && state.subjectSlugToId[`${batchId}::${clean}`]) {
    return { id: state.subjectSlugToId[`${batchId}::${clean}`], slug: clean };
  }

  if (!batchId) {
    return { id: isHex ? clean : "", slug: isHex ? "" : clean };
  }

  let subjects = [];
  try {
    const detRes = await apiGetCached(
      `/BatchInfo?BatchId=${encodeURIComponent(batchId)}&Type=details`,
    );
    if (Array.isArray(detRes?.data?.subjects)) {
      subjects = detRes.data.subjects;
    }
  } catch {
    // ignore
  }

  subjects.forEach((s) => cacheSubjectMeta(batchId, s));

  if (isHex) {
    return { id: clean, slug: state.subjectIdToSlug[`${batchId}::${clean}`] || "" };
  }
  return { id: state.subjectSlugToId[`${batchId}::${clean}`] || clean, slug: clean };
}

async function resolveSubjectHexId(batchId, subjectId) {
  const clean = String(subjectId || "").trim();
  if (!clean) return "";
  if (isMongoObjectId(clean)) return clean;
  const meta = await resolveSubjectMeta(batchId, clean);
  return meta.id || clean;
}

async function resolveTopicMeta(
  batchId,
  subjectRef,
  topicRef = "",
  fallbackTopicId = "",
  fallbackTopicName = "",
) {
  const cleanSub = String(subjectRef || "").trim();
  const cleanTopic = String(topicRef || "").trim();
  const fbId = isMongoObjectId(fallbackTopicId) ? String(fallbackTopicId).trim() : "";
  const fbName = String(fallbackTopicName || "").trim();

  if (!batchId || !cleanSub) {
    return {
      id: fbId || (isMongoObjectId(cleanTopic) ? cleanTopic : ""),
      slug: !isMongoObjectId(cleanTopic) ? cleanTopic : "",
    };
  }

  const mappedSubId = state.subjectSlugToId[`${batchId}::${cleanSub}`] || "";
  const mappedSubSlug = state.subjectIdToSlug[`${batchId}::${cleanSub}`] || "";
  const subKeys = [cleanSub, mappedSubId, mappedSubSlug].filter(Boolean);

  const cached = lookupCachedTopicMeta(batchId, subKeys, cleanTopic, fbId, fbName);
  if (cached && cached.id && cached.slug) {
    return { id: cached.id, slug: cached.slug };
  }

  // If we already have both a 24-char hex ID and a slug from the inputs, no API call needed
  if (fbId && cleanTopic && !isMongoObjectId(cleanTopic) && cleanTopic.includes("-")) {
    return { id: fbId, slug: cleanTopic };
  }

  const apiSub = mappedSubSlug || cleanSub;
  try {
    const firstRes = await apiGetCached(
      `/SubjectInfo?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(apiSub)}&page=1`,
    );

    const firstTopics = Array.isArray(firstRes?.data) ? firstRes.data : [];
    firstTopics.forEach((t) => cacheTopicMeta(batchId, subKeys, t));

    let found = lookupCachedTopicMeta(batchId, subKeys, cleanTopic, fbId, fbName);
    if (!found) {
      const totalCount = firstRes?.paginate?.totalCount || 0;
      const limit = firstRes?.paginate?.limit || 20;
      if (totalCount > firstTopics.length && limit > 0) {
        const totalPages = Math.ceil(totalCount / limit);
        for (let p = 2; p <= totalPages; p++) {
          const pRes = await apiGetCached(
            `/SubjectInfo?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(apiSub)}&page=${p}`,
          ).catch(() => null);
          if (Array.isArray(pRes?.data)) {
            pRes.data.forEach((t) => cacheTopicMeta(batchId, subKeys, t));
            found = lookupCachedTopicMeta(batchId, subKeys, cleanTopic, fbId, fbName);
            if (found) break;
          }
        }
      }
    }

    if (found) {
      return {
        id: found.id || fbId || (isMongoObjectId(cleanTopic) ? cleanTopic : ""),
        slug: found.slug || (!isMongoObjectId(cleanTopic) ? cleanTopic : ""),
      };
    }
  } catch {
    // Fallback to whatever identifiers we already have
  }

  return {
    id: fbId || (isMongoObjectId(cleanTopic) ? cleanTopic : ""),
    slug: !isMongoObjectId(cleanTopic) ? cleanTopic : "",
  };
}

function encodeExternalParam(value) {
  return encodeURIComponent(String(value ?? "")).replace(/'/g, "%27");
}

function buildExternalPlayerUrl({
  bid = "",
  sid = "",
  vid = "",
  tid = "",
  subjectSlug = "",
  topicSlug = "",
  title = "",
}) {
  const parts = [];
  if (bid) parts.push(`bid=${encodeExternalParam(bid)}`);
  if (sid) parts.push(`sid=${encodeExternalParam(sid)}`);
  if (vid) parts.push(`vid=${encodeExternalParam(vid)}`);
  if (tid) parts.push(`tid=${encodeExternalParam(tid)}`);
  if (subjectSlug) parts.push(`subject_slug=${encodeExternalParam(subjectSlug)}`);
  if (topicSlug) parts.push(`topic_slug=${encodeExternalParam(topicSlug)}`);
  if (title) parts.push(`title=${encodeExternalParam(title)}`);
  return `${EXTERNAL_PLAYER_BASE}?${parts.join("&")}`;
}

async function fetchStreamUrlPayload(
  batchId,
  subjectId,
  lectureId,
  timeoutMs = 25000,
) {
  const routeSuffix = "/url1/stream";
  const targetId = String(lectureId || "").trim();

  const params = new URLSearchParams();
  if (batchId) params.set("batchId", batchId);
  if (subjectId) params.set("subjectId", subjectId);
  if (targetId) params.set("childId", targetId);

  const queryStr = params.toString();
  const proxyUrl = `/api/resolve-stream?api=url1&${queryStr}`;

  const fetchAttempt = async (targetEndpointUrl) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort("timeout");
      } catch {
        controller.abort();
      }
    }, timeoutMs);

    try {
      const res = await fetch(targetEndpointUrl, {
        method: "GET",
        mode: "cors",
        credentials: "omit",
        headers: { Accept: "application/json, text/plain;q=0.9, */*;q=0.8" },
        signal: controller.signal,
      });
      clearTimeout(timer);
      const rawText = (await res.text()).trim();
      const makeApiError = (message, rawBody = rawText) => {
        const apiErr = new Error(message);
        apiErr.httpStatus = res.status;
        apiErr.rawApiResponse = rawBody || `HTTP ${res.status} ${res.statusText || ""}`.trim();
        return apiErr;
      };

      if (!res.ok) {
        throw makeApiError(rawText || `HTTP ${res.status}`);
      }
      if (!rawText) {
        throw makeApiError("Stream resolver returned an empty response", `HTTP ${res.status} (empty body)`);
      }

      let data = null;
      if (rawText.startsWith("{") || rawText.startsWith("[")) {
        try {
          data = JSON.parse(rawText);
        } catch {
          data = null;
        }
      }

      if (data && typeof data === "object") {
        if (data.success === false) {
          throw makeApiError(
            data.error || data.message || "Stream API returned unsuccessful response",
            rawText,
          );
        }
        let rawStreamUrl = normalizeStreamUrl(
          data.video_url ||
            data.signedUrl ||
            data.rawTestwaveUrl ||
            data.bunnyStreamUrl ||
            data.actualStreamUrl ||
            data.streamUrl ||
            data.stream_url ||
            data.url ||
            data.data?.url ||
            data.data?.video_url ||
            "",
        );
        if (rawStreamUrl && !isBunnyOrTestwaveUrl(rawStreamUrl)) {
          rawStreamUrl = convertMpdToM3u8Url(rawStreamUrl);
        }
        if (!rawStreamUrl) {
          throw makeApiError(
            data.error || data.message || "Stream resolver returned no stream URL",
            rawText,
          );
        }
        const isCdn =
          Boolean(data.isTestwaveOrBunny) ||
          data.streamType === "testwave" ||
          isBunnyOrTestwaveUrl(rawStreamUrl);
        return {
          rawStreamUrl,
          streamType: data.streamType || (isCdn ? "cdn" : ""),
          details: data.details || null,
          isTestwaveOrBunny: isCdn,
          apiVersion: "url1",
        };
      }

      // Plain-text URL fallback
      const plainUrl = normalizeStreamUrl(rawText);
      if (!plainUrl) {
        throw makeApiError("Stream resolver returned an invalid URL", rawText);
      }
      const isPlainCdn = isBunnyOrTestwaveUrl(plainUrl);
      return {
        rawStreamUrl: plainUrl,
        streamType: isPlainCdn ? "cdn" : "",
        details: null,
        isTestwaveOrBunny: isPlainCdn,
        apiVersion: "url1",
      };
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  };

  let lastDirectErr = null;
  const now = Date.now();
  for (let pass = 0; pass < 2; pass++) {
    for (let attempt = 0; attempt < API_WORKERS.length; attempt++) {
      const idx = (apiWorkerCursor + attempt) % API_WORKERS.length;
      if (pass === 0 && now < apiWorkerCooldownUntil[idx]) continue;
      const directUrl = `${API_WORKERS[idx]}${routeSuffix}?${queryStr}`;
      try {
        const result = await fetchAttempt(directUrl);
        apiWorkerCursor = idx;
        return result;
      } catch (err) {
        lastDirectErr = err;
        const status = err?.httpStatus || 0;
        if (status === 0 || status === 429 || status >= 500) {
          apiWorkerCooldownUntil[idx] = Date.now() + 30 * 1000;
          continue;
        }
        // For non-retryable 4xx (except 429), still try remaining workers just in case
        apiWorkerCooldownUntil[idx] = Date.now() + 10 * 1000;
      }
    }
  }

  // If all direct API workers failed, try server proxy fallback
  try {
    return await fetchAttempt(proxyUrl);
  } catch {
    if (lastDirectErr && !lastDirectErr.rawApiResponse) {
      lastDirectErr.rawApiResponse = lastDirectErr.message || String(lastDirectErr);
    }
    throw lastDirectErr || new Error("All stream API fallback workers failed.");
  }
}

function getStreamUrlCacheKey(batchId, subjectId, lectureId, apiVersion = "url1") {
  return `${apiVersion}::${batchId || ""}::${subjectId || ""}::${lectureId || ""}`;
}

function warmBunnyProxyPlaylist(rawBunnyUrl) {
  if (!rawBunnyUrl || !isBunnyOrTestwaveUrl(rawBunnyUrl)) return;
  try {
    // Pre-warm primary cdn.lrntX.workers.dev edge connection
    fetch(buildBunnyWorkerUrl(rawBunnyUrl), {
      method: "GET",
      mode: "cors",
      credentials: "omit",
    }).catch(() => {});
  } catch {
    // ignore
  }
}

function resolveAndFetchStreamUrl(
  batchId,
  subjectId,
  lectureId,
  timeoutMs = 20000,
  forceRefresh = false,
  apiVersion = "url1",
) {
  const cacheKey = getStreamUrlCacheKey(batchId, subjectId, lectureId, apiVersion);
  if (!forceRefresh) {
    const cached = streamUrlCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < STREAM_URL_CACHE_TTL_MS) {
      return Promise.resolve(cached.data);
    }
    const existing = inFlightStreamUrlGets.get(cacheKey);
    if (existing) return existing;
  }

  const req = (async () => {
    const hexSub = await resolveSubjectHexId(batchId, subjectId);
    let data;
    try {
      data = await fetchStreamUrlPayload(batchId, hexSub, lectureId, timeoutMs, apiVersion);
    } catch (hexErr) {
      if (subjectId && subjectId !== hexSub) {
        data = await fetchStreamUrlPayload(batchId, subjectId, lectureId, timeoutMs, apiVersion);
      } else {
        throw hexErr;
      }
    }
    streamUrlCache.set(cacheKey, { ts: Date.now(), data });
    if (data?.rawStreamUrl && data?.isTestwaveOrBunny) {
      warmBunnyProxyPlaylist(data.rawStreamUrl);
    }
    return data;
  })().finally(() => {
    inFlightStreamUrlGets.delete(cacheKey);
  });

  inFlightStreamUrlGets.set(cacheKey, req);
  return req;
}

window.prefetchLectureStream = function (encodedBatchId, encodedLectureId, encodedSubjectId = "") {
  const batchId = safeDecodeURIComponent(encodedBatchId);
  const lectureId = safeDecodeURIComponent(encodedLectureId);
  if (!batchId || !lectureId) return;
  const subjectId = safeDecodeURIComponent(
    encodedSubjectId || state.contentPagination.subjectId || state.currentRoute?.params?.subjectId || "",
  );
  if (EXTERNAL_PLAYER_ENABLED) {
    resolveSubjectMeta(batchId, subjectId).catch(() => {});
    return;
  }
  ensureHlsLoaded();
  resolveSubjectMeta(batchId, subjectId).catch(() => {});
};

function advanceToNextPlaybackStep(token) {
  if (token !== state.mpdPlayToken || !state.activePlayback) return;
  const nextIdx = (state.activePlayback.stepIndex ?? 0) + 1;
  runPlaybackStep(nextIdx, token);
}

function getSavedPreferredQuality() {
  try {
    const raw = localStorage.getItem(PREFERRED_QUALITY_KEY);
    if (!raw || raw === "auto" || raw === "-1") return "auto";
    const num = parseInt(raw, 10);
    return Number.isFinite(num) && num > 0 ? num : "auto";
  } catch {
    return "auto";
  }
}

function savePreferredQuality(pref) {
  try {
    localStorage.setItem(
      PREFERRED_QUALITY_KEY,
      pref === "auto" || pref === -1 || pref === "-1" ? "auto" : String(pref),
    );
  } catch {
    // ignore storage errors
  }
}

function formatBitrateShort(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  if (bps >= 1000000) return `${(bps / 1000000).toFixed(1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

function updateAutoQualityLabel(height) {
  if (!el.playerQualitySelect) return;
  const autoOpt = el.playerQualitySelect.querySelector('option[value="-1"]');
  if (!autoOpt) return;
  autoOpt.textContent = height && height > 0 ? `Auto (${height}p)` : "Auto";
}

function updateSingleSourceQualityLabel(suffix = "Original") {
  if (!el.playerQualitySelect) return;
  const h = el.mainVideoPlayer?.videoHeight || 0;
  const label = h > 0 ? `${h}p (${suffix})` : suffix === "Native" ? "Auto / Native" : "Auto";
  el.playerQualitySelect.innerHTML = `<option value="-1">${label}</option>`;
  el.playerQualitySelect.value = "-1";
}

function pickPreferredQualityEntry(entries, preferredHeight) {
  if (preferredHeight === "auto" || !Number.isFinite(preferredHeight) || !entries.length) {
    return null;
  }
  const exact = entries.find((e) => e.height === preferredHeight);
  if (exact) return exact;
  // Pick closest available resolution (preferring <= preferredHeight when close)
  let best = entries[0];
  let bestDiff = Math.abs((best.height || 0) - preferredHeight);
  for (const e of entries) {
    const diff = Math.abs((e.height || 0) - preferredHeight);
    if (diff < bestDiff) {
      best = e;
      bestDiff = diff;
    }
  }
  return best;
}

function renderQualitySelectOptions(entries, selectedValue = "-1") {
  if (!el.playerQualitySelect) return;
  el.playerQualitySelect.innerHTML = '<option value="-1">Auto</option>';
  entries.forEach((entry) => {
    const opt = document.createElement("option");
    opt.value = String(entry.value);
    opt.dataset.height = entry.height ? String(entry.height) : "";
    opt.textContent = entry.label;
    el.playerQualitySelect.appendChild(opt);
  });
  el.playerQualitySelect.value = String(selectedValue);
}

function buildHlsQualityEntries(levels) {
  if (!Array.isArray(levels) || levels.length === 0) return [];
  const raw = levels
    .map((lvl, idx) => ({
      idx,
      height: Number(lvl?.height || 0),
      bitrate: Number(lvl?.bitrate || 0),
    }))
    .filter((lvl) => lvl.height > 0 || lvl.bitrate > 0);

  if (raw.length === 0) return [];

  raw.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);

  const heightCounts = new Map();
  raw.forEach((r) => {
    if (r.height > 0) {
      heightCounts.set(r.height, (heightCounts.get(r.height) || 0) + 1);
    }
  });

  return raw.map((r) => {
    const br = formatBitrateShort(r.bitrate);
    let label = "";
    if (r.height > 0) {
      label = (heightCounts.get(r.height) || 0) > 1 && br ? `${r.height}p (${br})` : `${r.height}p`;
    } else {
      label = br || `Level ${r.idx + 1}`;
    }
    return { value: r.idx, height: r.height, bitrate: r.bitrate, label };
  });
}

function playHlsStep(
  hlsUrl,
  copyUrl,
  token,
  useProxy = true,
  proxyIndex = pickInitialProxyIndex(),
  triedCount = 1,
  resumeTime = -1,
  longFragTimeout = false,
) {
  if (token !== state.mpdPlayToken) return;
  if (!window.Hls || !window.Hls.isSupported() || !el.mainVideoPlayer) {
    advanceToNextPlaybackStep(token);
    return;
  }

  const streamWorkerIdx = !useProxy ? getStreamWorkerIndexFromUrl(hlsUrl) : -1;
  const isStreamWorker = streamWorkerIdx >= 0;
  const bunnyWorkerIdx = !useProxy ? getBunnyWorkerIndexFromUrl(hlsUrl) : -1;
  const isBunnyWorker = bunnyWorkerIdx >= 0;
  const useProgressiveFetch = false;
  let baseDirUrl = "";
  let bucketRootUrl = "";
  let queryString = "";
  try {
    const parsed = new URL(hlsUrl, window.location.href);
    queryString = parsed.search;
    baseDirUrl = `${parsed.origin}${parsed.pathname.slice(0, parsed.pathname.lastIndexOf("/") + 1)}`;
    bucketRootUrl = getBucketRootUrl(parsed.href) || baseDirUrl;
  } catch {
    // ignore URL parse error
  }

  let mediaRetries = 0;
  let stepExited = false;
  const manifestPolicy = {
    maxTimeToFirstByteMs: longFragTimeout ? 25000 : 7000,
    maxLoadTimeMs: longFragTimeout ? 30000 : 11000,
    timeoutRetry: { maxNumRetry: isBunnyWorker ? 1 : longFragTimeout ? 1 : 0, retryDelayMs: 600, maxRetryDelayMs: 2000 },
    errorRetry: { maxNumRetry: isBunnyWorker ? 1 : 0, retryDelayMs: 600, maxRetryDelayMs: 2000 },
  };
  const fragPolicy = {
    maxTimeToFirstByteMs: longFragTimeout ? 30000 : 7000,
    maxLoadTimeMs: longFragTimeout ? 60000 : 11000,
    timeoutRetry: { maxNumRetry: isBunnyWorker ? 1 : longFragTimeout ? 2 : 0, retryDelayMs: 800, maxRetryDelayMs: 2500 },
    errorRetry: { maxNumRetry: isBunnyWorker ? 1 : 0, retryDelayMs: 800, maxRetryDelayMs: 2500 },
  };

  const hlsConfig = {
    enableSoftwareAES: true,
    enableWorker: true,
    lowLatencyMode: false,
    capLevelToPlayerSize: false,
    autoStartLoad: true,
    startFragPrefetch: true,
    startPosition: resumeTime > 0 ? resumeTime : -1,
    progressive: useProgressiveFetch,
    maxBufferLength: 30,
    maxMaxBufferLength: longFragTimeout ? 600 : 120,
    maxBufferSize: longFragTimeout ? 120 * 1000 * 1000 : 60 * 1000 * 1000,
    manifestLoadPolicy: { default: manifestPolicy },
    playlistLoadPolicy: { default: manifestPolicy },
    keyLoadPolicy: { default: manifestPolicy },
    fragLoadPolicy: { default: fragPolicy },
  };

  if (useProgressiveFetch) {
    hlsConfig.fetchSetup = (context, initParams) => {
      const reqUrl = String(context?.url || "");
      return new Request(reqUrl, {
        ...initParams,
        credentials: "omit",
      });
    };
  } else {
    hlsConfig.xhrSetup = (xhr, rawUrl) => {
      xhr.withCredentials = false;
      const unwrapped = unwrapStreamProxyUrl(rawUrl, baseDirUrl);
      const isSignedCloudFrontQuery = /Signature=|Key-Pair-Id=|Policy=/i.test(queryString);
      let finalUpstream = unwrapped;
      if (unwrapped.includes("get-hls-key")) {
        finalUpstream = appendQueryToSegment(
          `${bucketRootUrl}hls/enc.key`,
          isSignedCloudFrontQuery ? queryString : "",
        );
      } else if (
        unwrapped.includes("enc.key") &&
        (!bucketRootUrl || !unwrapped.startsWith(bucketRootUrl))
      ) {
        finalUpstream = appendQueryToSegment(
          `${bucketRootUrl}hls/enc.key`,
          isSignedCloudFrontQuery ? queryString : "",
        );
      } else if (isSignedCloudFrontQuery) {
        finalUpstream = appendQueryToSegment(unwrapped, queryString);
      }
      const transportUrl = useProxy ? buildStreamProxyUrl(finalUpstream, proxyIndex) : finalUpstream;
      if (transportUrl !== rawUrl) {
        xhr.open("GET", transportUrl, true);
      }
    };
  }

  const hls = new window.Hls(hlsConfig);

  const syncSingleVideoResolution = () => {
    if (token !== state.mpdPlayToken) return;
    if (state.qualityMode?.type === "single") {
      updateSingleSourceQualityLabel("Original");
    }
  };

  const hideSpinnerOnceReady = () => {
    if (token !== state.mpdPlayToken) return;
    if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
    showPlayerDownloadBtn(hlsUrl);
    syncSingleVideoResolution();
    if (el.mainVideoPlayer) {
      el.mainVideoPlayer.removeEventListener("loadeddata", hideSpinnerOnceReady);
      el.mainVideoPlayer.removeEventListener("canplay", hideSpinnerOnceReady);
      el.mainVideoPlayer.removeEventListener("playing", hideSpinnerOnceReady);
    }
  };

  const cleanupMediaListeners = () => {
    if (el.mainVideoPlayer) {
      el.mainVideoPlayer.removeEventListener("loadeddata", hideSpinnerOnceReady);
      el.mainVideoPlayer.removeEventListener("canplay", hideSpinnerOnceReady);
      el.mainVideoPlayer.removeEventListener("playing", hideSpinnerOnceReady);
      el.mainVideoPlayer.removeEventListener("loadedmetadata", syncSingleVideoResolution);
      el.mainVideoPlayer.removeEventListener("resize", syncSingleVideoResolution);
    }
  };

  state.hlsInstance = hls;
  state.qualityMode = { type: "single" };
  el.mainVideoPlayer.style.display = "block";
  el.mainVideoPlayer.addEventListener("loadeddata", hideSpinnerOnceReady);
  el.mainVideoPlayer.addEventListener("canplay", hideSpinnerOnceReady);
  el.mainVideoPlayer.addEventListener("playing", hideSpinnerOnceReady);
  el.mainVideoPlayer.addEventListener("loadedmetadata", syncSingleVideoResolution);
  el.mainVideoPlayer.addEventListener("resize", syncSingleVideoResolution);
  hls.attachMedia(el.mainVideoPlayer);
  hls.loadSource(useProxy ? buildStreamProxyUrl(hlsUrl, proxyIndex) : hlsUrl);

  hls.on(window.Hls.Events.MANIFEST_PARSED, (_event, data) => {
    if (token !== state.mpdPlayToken) return;
    if (useProxy) {
      state.streamProxyIndex = proxyIndex;
      state.proxyVerified = true;
    } else if (isBunnyWorker) {
      state.bunnyWorkerIndex = bunnyWorkerIdx;
    }

    const entries = buildHlsQualityEntries(data.levels || []);
    const cfVariantMatch = hlsUrl.match(/\/hls\/(\d{3,4})\/main\.m3u8/i);

    if (entries.length > 1) {
      state.qualityMode = { type: "hls", entries };
      const pref = getSavedPreferredQuality();
      const matched = pickPreferredQualityEntry(entries, pref);
      renderQualitySelectOptions(entries, matched ? matched.value : "-1");
      if (matched) {
        hls.startLevel = matched.value;
        hls.autoLevelCapping = -1;
        hls.currentLevel = matched.value;
      }
    } else if (cfVariantMatch && bucketRootUrl) {
      const currentHeight = parseInt(cfVariantMatch[1], 10);
      const renditionHeights = Array.from(new Set([720, 480, 360, 240, currentHeight])).sort(
        (a, b) => b - a,
      );
      const cfEntries = renditionHeights.map((h) => ({
        value: `cf:${h}`,
        height: h,
        label: `${h}p`,
        url: `${bucketRootUrl}hls/${h}/main.m3u8${queryString}`,
      }));
      state.qualityMode = {
        type: "hls-cloudfront-rendition",
        entries: cfEntries,
        useProxy,
        proxyIndex,
        copyUrl,
        longFragTimeout,
        masterUrl: `${bucketRootUrl}master.m3u8${queryString}`,
      };
      renderQualitySelectOptions(cfEntries, `cf:${currentHeight}`);
      updateAutoQualityLabel(currentHeight);
    } else if (entries.length === 1 && entries[0].height > 0) {
      state.qualityMode = { type: "single" };
      if (el.playerQualitySelect) {
        el.playerQualitySelect.innerHTML = `<option value="-1">${entries[0].height}p (Original)</option>`;
        el.playerQualitySelect.value = "-1";
      }
    } else {
      state.qualityMode = { type: "single" };
      updateSingleSourceQualityLabel("Original");
    }

    if (!hlsConfig.autoStartLoad) {
      hls.startLoad(resumeTime > 0 ? resumeTime : -1);
    }

    if (el.mainVideoPlayer) {
      el.mainVideoPlayer.playbackRate = state.currentSpeed || 1;
      el.mainVideoPlayer.play().catch(() => {});
    }
  });

  hls.on(window.Hls.Events.LEVEL_SWITCHED, (_event, data) => {
    if (token !== state.mpdPlayToken) return;
    const lvl = hls.levels?.[data?.level];
    if (lvl?.height && state.qualityMode?.type === "hls") {
      updateAutoQualityLabel(lvl.height);
    }
  });

  hls.on(window.Hls.Events.FRAG_BUFFERED, () => {
    if (token !== state.mpdPlayToken) return;
    hideSpinnerOnceReady();
    if (el.mainVideoPlayer && el.mainVideoPlayer.paused) {
      el.mainVideoPlayer.play().catch(() => {});
    }
  });

  const switchToNextProxy = (httpCode = 0) => {
    stepExited = true;
    hidePlayerDownloadBtn();
    cleanupMediaListeners();
    if (httpCode === 0 || httpCode === 429 || httpCode >= 500) {
      markStreamProxyCooldown(proxyIndex, httpCode === 429 ? 90000 : 30000);
    }
    const nextIdx = getNextHealthyProxyIndex(proxyIndex);
    const savedPos =
      el.mainVideoPlayer && Number.isFinite(el.mainVideoPlayer.currentTime)
        ? el.mainVideoPlayer.currentTime
        : -1;
    console.warn(
      `HLS proxy ${STREAM_PROXY_HOSTS[proxyIndex]} failed (${httpCode || "network"}), switching to ${STREAM_PROXY_HOSTS[nextIdx]}`,
    );
    state.streamProxyIndex = nextIdx;
    try {
      hls.destroy();
    } catch {
      // ignore
    }
    if (state.hlsInstance === hls) state.hlsInstance = null;
    playHlsStep(hlsUrl, copyUrl, token, true, nextIdx, triedCount + 1, savedPos, longFragTimeout);
  };

  const switchToNextBunnyWorker = (httpCode = 0) => {
    stepExited = true;
    hidePlayerDownloadBtn();
    cleanupMediaListeners();
    if (httpCode === 0 || httpCode === 403 || httpCode === 429 || httpCode >= 500) {
      markBunnyWorkerCooldown(bunnyWorkerIdx, httpCode === 429 ? 90000 : 30000);
    }
    const nextIdx = getNextHealthyBunnyWorkerIndex(bunnyWorkerIdx);
    const savedPos =
      el.mainVideoPlayer && Number.isFinite(el.mainVideoPlayer.currentTime)
        ? el.mainVideoPlayer.currentTime
        : -1;
    let rawTarget = copyUrl || "";
    try {
      const parsed = new URL(hlsUrl);
      rawTarget = parsed.searchParams.get("dnurl") || parsed.searchParams.get("url") || rawTarget;
    } catch {
      // keep copyUrl
    }
    const nextUrl = buildBunnyWorkerUrl(rawTarget, nextIdx);
    console.warn(
      `Bunny worker ${BUNNY_CDN_WORKERS[bunnyWorkerIdx]} failed (${httpCode || "network"}), falling back to ${BUNNY_CDN_WORKERS[nextIdx]}`,
    );
    state.bunnyWorkerIndex = nextIdx;
    if (state.activePlayback) {
      state.activePlayback.streamUrl = nextUrl;
      state.activePlayback.copyUrl = nextUrl;
    }
    try {
      hls.destroy();
    } catch {
      // ignore
    }
    if (state.hlsInstance === hls) state.hlsInstance = null;
    playHlsStep(nextUrl, nextUrl, token, false, proxyIndex, triedCount + 1, savedPos, longFragTimeout);
  };

  const switchToNextStreamWorker = (httpCode = 0) => {
    stepExited = true;
    hidePlayerDownloadBtn();
    cleanupMediaListeners();
    if (httpCode === 0 || httpCode === 403 || httpCode === 429 || httpCode >= 500) {
      markStreamWorkerCooldown(streamWorkerIdx, httpCode === 429 ? 90000 : 30000);
    }
    const nextIdx = getNextHealthyStreamWorkerIndex(streamWorkerIdx);
    const savedPos =
      el.mainVideoPlayer && Number.isFinite(el.mainVideoPlayer.currentTime)
        ? el.mainVideoPlayer.currentTime
        : -1;
    const nextUrl = swapStreamWorkerHost(hlsUrl, nextIdx);
    console.warn(
      `Stream worker ${STREAM_WORKERS[streamWorkerIdx]} failed (${httpCode || "network"}), rotating to ${STREAM_WORKERS[nextIdx]}`,
    );
    if (state.activePlayback) {
      state.activePlayback.streamUrl = nextUrl;
      state.activePlayback.copyUrl = nextUrl;
    }
    try {
      hls.destroy();
    } catch {
      // ignore
    }
    if (state.hlsInstance === hls) state.hlsInstance = null;
    playHlsStep(nextUrl, nextUrl, token, false, proxyIndex, triedCount + 1, savedPos, longFragTimeout);
  };

  hls.on(window.Hls.Events.ERROR, (_event, data) => {
    if (token !== state.mpdPlayToken || stepExited) return;

    const isNetworkErr = data.type === window.Hls.ErrorTypes.NETWORK_ERROR;
    const httpCode = data?.response?.code;
    const isCriticalLoadError =
      isNetworkErr &&
      (data.details === window.Hls.ErrorDetails.MANIFEST_LOAD_ERROR ||
        data.details === window.Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
        data.details === window.Hls.ErrorDetails.LEVEL_LOAD_ERROR ||
        data.details === window.Hls.ErrorDetails.LEVEL_LOAD_TIMEOUT ||
        data.details === window.Hls.ErrorDetails.KEY_LOAD_ERROR ||
        data.details === window.Hls.ErrorDetails.KEY_LOAD_TIMEOUT);

    if (data.fatal || isCriticalLoadError) {
      console.warn("HLS playback error:", data.type, data.details, httpCode || "", data.url || "");
      if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
        mediaRetries += 1;
        if (mediaRetries === 2) {
          hls.swapAudioCodec();
        }
        hls.recoverMediaError();
        return;
      }

      if (isStreamWorker && triedCount < STREAM_WORKERS.length) {
        switchToNextStreamWorker(httpCode);
        return;
      }

      if (isBunnyWorker && triedCount < BUNNY_CDN_WORKERS.length) {
        switchToNextBunnyWorker(httpCode);
        return;
      }

      if (useProxy && triedCount < STREAM_PROXY_HOSTS.length) {
        switchToNextProxy(httpCode);
        return;
      }

      stepExited = true;
      cleanupMediaListeners();
      try {
        hls.destroy();
      } catch {
        // ignore
      }
      if (state.hlsInstance === hls) state.hlsInstance = null;
      advanceToNextPlaybackStep(token);
    }
  });
}

async function playShakaStep(
  rawMpdUrl,
  token,
  useProxy = true,
  proxyIndex = pickInitialProxyIndex(),
  triedCount = 1,
) {
  if (token !== state.mpdPlayToken) return;

  let queryString = "";
  let baseDirUrl = "";
  let bucketRootUrl = "";
  try {
    const parsed = new URL(rawMpdUrl);
    queryString = parsed.search;
    baseDirUrl = `${parsed.origin}${parsed.pathname.slice(0, parsed.pathname.lastIndexOf("/") + 1)}`;
    bucketRootUrl = getBucketRootUrl(rawMpdUrl) || baseDirUrl;
  } catch {
    advanceToNextPlaybackStep(token);
    return;
  }

  const loaded = await ensureShakaLoaded();
  if (token !== state.mpdPlayToken) return;
  if (!loaded || !window.shaka || !window.shaka.Player || !el.mainVideoPlayer) {
    advanceToNextPlaybackStep(token);
    return;
  }

  try {
    if (window.shaka.polyfill) {
      window.shaka.polyfill.installAll();
    }
    const player = new window.shaka.Player();
    state.shakaInstance = player;
    await player.attach(el.mainVideoPlayer);
    if (token !== state.mpdPlayToken) {
      await player.destroy().catch(() => {});
      return;
    }

    player.configure({
      manifest: { retryParameters: { timeout: 8000, maxAttempts: 1 } },
      streaming: { retryParameters: { timeout: 8000, maxAttempts: 1 } },
    });

    player.getNetworkingEngine().registerRequestFilter((_type, request) => {
      request.uris = request.uris.map((rawU) => {
        const unwrapped = unwrapStreamProxyUrl(rawU, baseDirUrl);
        let modified = unwrapped;
        if (unwrapped.includes("get-hls-key")) {
          modified = appendQueryToSegment(`${bucketRootUrl}hls/enc.key`, queryString);
        } else if (
          unwrapped.includes("enc.key") &&
          (!bucketRootUrl || !unwrapped.startsWith(bucketRootUrl))
        ) {
          modified = appendQueryToSegment(`${bucketRootUrl}hls/enc.key`, queryString);
        } else if (queryString) {
          modified = appendQueryToSegment(unwrapped, queryString);
        }
        return useProxy ? buildStreamProxyUrl(modified, proxyIndex) : modified;
      });
    });

    el.mainVideoPlayer.style.display = "block";
    const entryUrl = useProxy ? buildStreamProxyUrl(rawMpdUrl, proxyIndex) : rawMpdUrl;
    await player.load(entryUrl, null, "application/dash+xml");
    if (token !== state.mpdPlayToken) return;

    if (useProxy) {
      state.streamProxyIndex = proxyIndex;
      state.proxyVerified = true;
    }
    if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
    const seenHeights = new Set();
    const shakaEntries = [];
    player
      .getVariantTracks()
      .filter((t) => t.height)
      .sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth)
      .forEach((t) => {
        if (seenHeights.has(t.height)) return;
        seenHeights.add(t.height);
        shakaEntries.push({
          value: t.height,
          height: t.height,
          label: `${t.height}p`,
        });
      });

    if (shakaEntries.length > 1) {
      state.qualityMode = { type: "shaka", entries: shakaEntries };
      const pref = getSavedPreferredQuality();
      const matched = pickPreferredQualityEntry(shakaEntries, pref);
      renderQualitySelectOptions(shakaEntries, matched ? matched.value : "-1");
      if (matched) {
        const candidates = player
          .getVariantTracks()
          .filter((t) => t.height === matched.height)
          .sort((a, b) => b.bandwidth - a.bandwidth);
        if (candidates[0]) {
          player.configure({ abr: { enabled: false } });
          player.selectVariantTrack(candidates[0], true);
        }
      }
      const syncActiveShakaTrack = () => {
        if (token !== state.mpdPlayToken) return;
        const active = player.getVariantTracks().find((t) => t.active && t.height);
        if (active?.height) updateAutoQualityLabel(active.height);
      };
      syncActiveShakaTrack();
      player.addEventListener("adaptation", syncActiveShakaTrack);
    } else if (shakaEntries.length === 1) {
      state.qualityMode = { type: "single" };
      if (el.playerQualitySelect) {
        el.playerQualitySelect.innerHTML = `<option value="-1">${shakaEntries[0].height}p (Original)</option>`;
        el.playerQualitySelect.value = "-1";
      }
    } else {
      state.qualityMode = { type: "single" };
      updateSingleSourceQualityLabel("Original");
    }

    showPlayerDownloadBtn(rawMpdUrl);
    el.mainVideoPlayer.playbackRate = state.currentSpeed || 1;
    el.mainVideoPlayer.play().catch(() => {});
  } catch (shakaErr) {
    console.warn(
      `Shaka ${useProxy ? STREAM_PROXY_HOSTS[proxyIndex] : "direct"} failed:`,
      shakaErr,
    );
    if (token !== state.mpdPlayToken) return;
    if (state.shakaInstance) {
      try {
        await state.shakaInstance.destroy();
      } catch {
        // ignore
      }
      state.shakaInstance = null;
    }

    const shakaHttpStatus = shakaErr?.data?.[1];
    if (useProxy && triedCount < STREAM_PROXY_HOSTS.length) {
      if (shakaHttpStatus === 0 || shakaHttpStatus === 429 || shakaHttpStatus >= 500) {
        markStreamProxyCooldown(proxyIndex, shakaHttpStatus === 429 ? 90000 : 30000);
      }
      const nextIdx = getNextHealthyProxyIndex(proxyIndex);
      state.streamProxyIndex = nextIdx;
      await playShakaStep(rawMpdUrl, token, true, nextIdx, triedCount + 1);
      return;
    }

    advanceToNextPlaybackStep(token);
  }
}

async function playDashJsStep(rawMpdUrl, token, proxyIndex = pickInitialProxyIndex()) {
  if (token !== state.mpdPlayToken) return;

  let queryString = "";
  let baseDirUrl = "";
  let bucketRootUrl = "";
  try {
    const parsed = new URL(rawMpdUrl);
    queryString = parsed.search;
    baseDirUrl = `${parsed.origin}${parsed.pathname.slice(0, parsed.pathname.lastIndexOf("/") + 1)}`;
    bucketRootUrl = getBucketRootUrl(rawMpdUrl) || baseDirUrl;
  } catch {
    advanceToNextPlaybackStep(token);
    return;
  }

  const loaded = await ensureDashJsLoaded();
  if (token !== state.mpdPlayToken) return;
  if (!loaded || !window.dashjs || !window.dashjs.MediaPlayer || !el.mainVideoPlayer) {
    advanceToNextPlaybackStep(token);
    return;
  }

  let settled = false;
  let safetyTimer = null;
  const failStep = () => {
    if (settled || token !== state.mpdPlayToken) return;
    settled = true;
    if (safetyTimer) clearTimeout(safetyTimer);
    if (state.dashInstance) {
      try {
        state.dashInstance.reset();
      } catch {
        // ignore
      }
      state.dashInstance = null;
    }
    advanceToNextPlaybackStep(token);
  };

  try {
    const player = window.dashjs.MediaPlayer().create();
    state.dashInstance = player;

    player.extend(
      "RequestModifier",
      () => ({
        modifyRequestURL(rawU) {
          const unwrapped = unwrapStreamProxyUrl(rawU, baseDirUrl);
          let modified = unwrapped;
          if (unwrapped.includes("get-hls-key")) {
            modified = appendQueryToSegment(`${bucketRootUrl}hls/enc.key`, queryString);
          } else if (queryString) {
            modified = appendQueryToSegment(unwrapped, queryString);
          }
          return buildStreamProxyUrl(modified, proxyIndex);
        },
      }),
      true,
    );

    const ev = window.dashjs.MediaPlayer.events;
    player.on(ev.STREAM_INITIALIZED, () => {
      if (settled || token !== state.mpdPlayToken) return;
      settled = true;
      if (safetyTimer) clearTimeout(safetyTimer);
      state.streamProxyIndex = proxyIndex;
      state.proxyVerified = true;
      if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";

      const bitrates = typeof player.getBitrateInfoListFor === "function"
        ? player.getBitrateInfoListFor("video") || []
        : [];
      const dashEntries = bitrates
        .map((info) => ({
          value: info.qualityIndex,
          height: Number(info.height || 0),
          bitrate: Number(info.bitrate || 0),
          label: info.height
            ? `${info.height}p`
            : formatBitrateShort(info.bitrate) || `Quality ${info.qualityIndex + 1}`,
        }))
        .sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);

      if (dashEntries.length > 1) {
        state.qualityMode = { type: "dash", entries: dashEntries };
        const pref = getSavedPreferredQuality();
        const matched = pickPreferredQualityEntry(dashEntries, pref);
        renderQualitySelectOptions(dashEntries, matched ? matched.value : "-1");
        if (matched) {
          player.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: false } } } });
          player.setQualityFor("video", matched.value);
        }
      } else {
        state.qualityMode = { type: "single" };
        updateSingleSourceQualityLabel("Original");
      }

      showPlayerDownloadBtn(rawMpdUrl);
      el.mainVideoPlayer.playbackRate = state.currentSpeed || 1;
      el.mainVideoPlayer.play().catch(() => {});
    });
    player.on(ev.QUALITY_CHANGE_RENDERED, (e) => {
      if (token !== state.mpdPlayToken || e?.mediaType !== "video") return;
      const list = typeof player.getBitrateInfoListFor === "function"
        ? player.getBitrateInfoListFor("video") || []
        : [];
      const active = list[e.newQuality];
      if (active?.height && state.qualityMode?.type === "dash") {
        updateAutoQualityLabel(active.height);
      }
    });
    player.on(ev.ERROR, () => failStep());

    el.mainVideoPlayer.style.display = "block";
    safetyTimer = setTimeout(failStep, 9000);
    player.initialize(el.mainVideoPlayer, buildStreamProxyUrl(rawMpdUrl, proxyIndex), true);
  } catch {
    failStep();
  }
}

function playNativeDirectStep(streamUrl, token, timeoutMs = 6500) {
  if (token !== state.mpdPlayToken || !el.mainVideoPlayer) {
    advanceToNextPlaybackStep(token);
    return;
  }

  let settled = false;
  const finish = (ok) => {
    if (settled || token !== state.mpdPlayToken) return;
    settled = true;
    if (state.nativeFallbackTimer) {
      clearTimeout(state.nativeFallbackTimer);
      state.nativeFallbackTimer = null;
    }
    el.mainVideoPlayer.removeEventListener("loadedmetadata", onReady);
    el.mainVideoPlayer.removeEventListener("canplay", onReady);
    el.mainVideoPlayer.removeEventListener("error", onError);
    if (ok) {
      state.qualityMode = { type: "single" };
      if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
      showPlayerDownloadBtn(streamUrl);
      updateSingleSourceQualityLabel("Native");
      el.mainVideoPlayer.playbackRate = state.currentSpeed || 1;
      el.mainVideoPlayer.play().catch(() => {});
    } else {
      advanceToNextPlaybackStep(token);
    }
  };
  const onReady = () => finish(true);
  const onError = () => finish(false);

  el.mainVideoPlayer.style.display = "block";
  el.mainVideoPlayer.addEventListener("loadedmetadata", onReady, { once: true });
  el.mainVideoPlayer.addEventListener("canplay", onReady, { once: true });
  el.mainVideoPlayer.addEventListener("error", onError, { once: true });
  state.nativeFallbackTimer = setTimeout(() => finish(false), timeoutMs);
  el.mainVideoPlayer.src = streamUrl;
}

async function runPlaybackStep(stepIndex = 0, expectedToken = null) {
  const playback = state.activePlayback;
  if (!playback) return;

  const steps = playback.steps || [];
  if (stepIndex >= steps.length) {
    if (expectedToken !== null && expectedToken !== state.mpdPlayToken) return;
    if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
    const apiErrText = playback.lastApiError || "";
    showUnplayableOverlay(
      playback.copyUrl || playback.streamUrl || "",
      "All fallback players and stream proxies failed in this browser. You can retry or copy the URL for VLC / MX Player / 1DM.",
      apiErrText,
    );
    return;
  }

  const token = ++state.mpdPlayToken;
  playback.stepIndex = stepIndex;
  const step = steps[stepIndex];
  playback.currentStepEngine = step.engine;
  if (step.url) {
    playback.streamUrl = step.url;
    playback.copyUrl = step.copyUrl || step.url;
  } else if (step.copyUrl) {
    playback.streamUrl = step.copyUrl;
  }

  hideUnplayableOverlay();
  hidePlayerDownloadBtn();
  if (el.playerQualityContainer) el.playerQualityContainer.style.display = "inline-flex";
  if (el.playerSpeedContainer) el.playerSpeedContainer.style.display = "inline-flex";
  if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "grid";

  await destroyActivePlayers();
  if (token !== state.mpdPlayToken) return;

  if (step.engine === "stream-url-api") {
    try {
      const resolved = playback.streamPrefetchPromise
        ? await playback.streamPrefetchPromise
        : await resolveAndFetchStreamUrl(step.batchId, step.subjectId, step.lectureId, 20000, false);
      if (token !== state.mpdPlayToken) return;

      const resolvedTitle = String(resolved.details?.title || "").trim();
      if (
        resolvedTitle &&
        !/^physics wallah lecture$/i.test(resolvedTitle) &&
        (!playback.title || /^lecture(\s+video)?$/i.test(playback.title.trim()))
      ) {
        playback.title = resolvedTitle;
        if (el.videoModalTitle) {
          el.videoModalTitle.textContent = resolvedTitle;
        }
      }

      const injected = [];
      // Play the raw upstream CDN URL (Bunny/Testwave via cdn.lrnt1-5.workers.dev, or CloudFront/HLS/DASH)
      if (resolved.rawStreamUrl) {
        if (
          resolved.isTestwaveOrBunny ||
          isBunnyOrTestwaveUrl(resolved.rawStreamUrl)
        ) {
          injected.push(...buildBunnyPlaybackSteps(resolved.rawStreamUrl));
        } else {
          injected.push(...buildPlaybackSteps([{ url: resolved.rawStreamUrl }]));
        }
      }
      const uniqueInjected = injected.filter(
        (inj) => !steps.some((existing) => existing.engine === inj.engine && existing.url === inj.url),
      );
      if (uniqueInjected.length > 0) {
        steps.splice(stepIndex + 1, 0, ...uniqueInjected);
      }
    } catch (err) {
      console.warn("/url1/stream-url lookup failed:", err);
      if (token !== state.mpdPlayToken) return;
      playback.lastApiError = err?.rawApiResponse || err?.message || String(err);
    }
    advanceToNextPlaybackStep(token);
    return;
  }

  if (step.engine === "hls-proxy" || step.engine === "hls-direct" || step.engine === "hls-worker") {
    const hlsLoaded = await ensureHlsLoaded();
    if (token !== state.mpdPlayToken) return;
    if (!hlsLoaded || !window.Hls || !window.Hls.isSupported()) {
      advanceToNextPlaybackStep(token);
      return;
    }
    playHlsStep(
      step.url,
      step.copyUrl || step.url,
      token,
      step.engine === "hls-proxy",
      pickInitialProxyIndex(),
      1,
      -1,
      Boolean(step.longFragTimeout),
    );
  } else if (step.engine === "shaka-proxy" || step.engine === "shaka-direct") {
    await playShakaStep(
      step.url,
      token,
      step.engine === "shaka-proxy",
      pickInitialProxyIndex(),
      1,
    );
  } else if (step.engine === "dashjs-proxy") {
    await playDashJsStep(step.url, token, pickInitialProxyIndex());
  } else if (step.engine === "native-direct") {
    playNativeDirectStep(step.url, token, step.longFragTimeout ? 25000 : 6500);
  } else {
    advanceToNextPlaybackStep(token);
  }
}

if (el.copyUnplayableUrlBtn) {
  el.copyUnplayableUrlBtn.addEventListener("click", async () => {
    const url = el.unplayableUrlInput?.value || state.activePlayback?.streamUrl || "";
    const ok = await copyTextToClipboard(url);
    el.copyUnplayableUrlBtn.textContent = ok ? "Copied!" : "Select & Copy";
    if (!ok && el.unplayableUrlInput) {
      el.unplayableUrlInput.focus();
      el.unplayableUrlInput.select();
    }
    setTimeout(() => {
      if (el.copyUnplayableUrlBtn) el.copyUnplayableUrlBtn.textContent = "Copy URL";
    }, 2000);
  });
}

if (el.retryUnplayableBtn) {
  el.retryUnplayableBtn.addEventListener("click", () => {
    if (!state.activePlayback) return;
    state.proxyCooldownUntil = new Array(STREAM_PROXY_HOSTS.length).fill(0);
    state.proxyVerified = false;
    state.bunnyWorkerCooldownUntil = new Array(BUNNY_CDN_WORKERS.length).fill(0);
    state.bunnyWorkerIndex = 0;
    state.activePlayback.lastApiError = "";
    const { batchId, subjectId, lectureId } = state.activePlayback;
    if (batchId && lectureId) {
      streamUrlCache.delete(getStreamUrlCacheKey(batchId, subjectId, lectureId));
      state.activePlayback.streamPrefetchPromise = resolveAndFetchStreamUrl(
        batchId,
        subjectId,
        lectureId,
        20000,
        true,
      );
      state.activePlayback.streamPrefetchPromise.catch(() => {});
    } else {
      state.activePlayback.streamPrefetchPromise = null;
    }
    runPlaybackStep(0);
  });
}

if (el.playerCopyUrlBtn) {
  el.playerCopyUrlBtn.addEventListener("click", async () => {
    const rawCandidate = state.activePlayback?.copyUrl || state.activePlayback?.streamUrl || "";
    const url = toPlayableWorkerCopyUrl(rawCandidate);
    const ok = await copyTextToClipboard(url);
    if (el.playerCopyUrlLabel) {
      el.playerCopyUrlLabel.textContent = ok ? "Copied!" : "Copy failed";
      setTimeout(() => {
        if (el.playerCopyUrlLabel) el.playerCopyUrlLabel.textContent = "Copy URL";
      }, 2000);
    }
  });
}

function closePlayerChoiceModal() {
  if (el.playerChoiceModal) el.playerChoiceModal.style.display = "none";
  if (el.chooseExternalPlayerBtn) el.chooseExternalPlayerBtn.disabled = false;
  if (el.chooseInbuiltPlayerBtn) el.chooseInbuiltPlayerBtn.disabled = false;
  if (el.chooseExternalPlayerLabel) el.chooseExternalPlayerLabel.textContent = "External Player";
  state.pendingPlayerChoice = null;
}

function launchInbuiltLecturePlayer(ctx) {
  const {
    batchId,
    subjectId,
    lectureId,
    videoDetailsId,
    title,
    duration,
    fallbackUrl,
    item,
  } = ctx;

  const metadataFallbackUrl = normalizeStreamUrl(
    fallbackUrl || item?.url || item?.videoDetails?.videoUrl || "",
  );

  const cachedHexSub = isMongoObjectId(subjectId)
    ? subjectId
    : state.subjectSlugToId[`${batchId}::${subjectId}`] || "";

  const params = new URLSearchParams();
  if (batchId) params.set("batchId", batchId);
  if (subjectId) params.set("subjectId", subjectId);
  if (cachedHexSub) params.set("hexSubjectId", cachedHexSub);
  if (lectureId) params.set("lectureId", lectureId);
  if (videoDetailsId) params.set("videoId", videoDetailsId);
  if (title) params.set("title", title);
  if (duration) params.set("duration", duration);
  if (metadataFallbackUrl) params.set("fallbackUrl", metadataFallbackUrl);
  if (window.location.hash) params.set("returnHash", window.location.hash);

  window.location.href = `./watch.html?${params.toString()}`;
}

async function launchExternalLecturePlayer(ctx) {
  const { batchId, subjectId, lectureId, topicId, title, item } = ctx;
  const firstTag = Array.isArray(item?.tags) ? item.tags[0] : null;
  const itemTagId =
    firstTag && typeof firstTag === "object"
      ? String(firstTag._id || firstTag.id || "").trim()
      : "";
  const itemTagName =
    firstTag && typeof firstTag === "object"
      ? String(firstTag.name || "").trim()
      : typeof firstTag === "string"
        ? firstTag.trim()
        : "";

  const subjectMeta = await resolveSubjectMeta(batchId, subjectId);
  const topicMeta = await resolveTopicMeta(
    batchId,
    subjectMeta.slug || subjectId,
    topicId,
    itemTagId,
    itemTagName,
  );

  const externalUrl = buildExternalPlayerUrl({
    bid: batchId,
    sid: subjectMeta.id || subjectId,
    vid: lectureId,
    tid: topicMeta.id || itemTagId,
    subjectSlug: subjectMeta.slug || (!isMongoObjectId(subjectId) ? subjectId : ""),
    topicSlug: topicMeta.slug || (!isMongoObjectId(topicId) ? topicId : ""),
    title,
  });

  window.location.href = externalUrl;
}

window.playVideoDirect = async function (
  encodedBatchId,
  encodedLectureId,
  encodedTitle,
  encodedVideoDetailsId = "",
  encodedDuration = "",
  encodedFallbackUrl = "",
  encodedSubjectId = "",
  encodedTopicId = "",
) {
  const batchId = safeDecodeURIComponent(encodedBatchId);
  const lectureId = safeDecodeURIComponent(encodedLectureId);
  const videoDetailsId = safeDecodeURIComponent(encodedVideoDetailsId || "");
  const title = safeDecodeURIComponent(encodedTitle);
  const duration = safeDecodeURIComponent(encodedDuration || "");
  const fallbackUrl = safeDecodeURIComponent(encodedFallbackUrl || "");
  const subjectId = safeDecodeURIComponent(
    encodedSubjectId || state.contentPagination.subjectId || state.currentRoute?.params?.subjectId || "",
  );
  const topicId = safeDecodeURIComponent(
    encodedTopicId || state.contentPagination.topicId || state.currentRoute?.params?.topicId || "",
  );

  const item = state.contentPagination.items.find(
    (i) =>
      (i._id || i.id) === lectureId ||
      (i.videoDetails?._id || i.videoDetails?.id) === videoDetailsId,
  );

  const ctx = {
    batchId,
    subjectId,
    lectureId,
    videoDetailsId,
    topicId,
    title: title || "Lecture Video",
    duration,
    fallbackUrl,
    item,
  };

  launchInbuiltLecturePlayer(ctx);
};

// Quality change event (supports HLS multi-level, CloudFront renditions, Shaka, Dash.js)
if (el.playerQualitySelect) {
  el.playerQualitySelect.addEventListener("change", (e) => {
    const rawVal = String(e.target.value || "-1");
    const selectedOpt = e.target.selectedOptions?.[0];
    const selectedHeight = parseInt(selectedOpt?.dataset?.height || "", 10);

    if (rawVal === "-1") {
      savePreferredQuality("auto");
    } else if (Number.isFinite(selectedHeight) && selectedHeight > 0) {
      savePreferredQuality(selectedHeight);
    }

    const mode = state.qualityMode || { type: "single" };

    if (mode.type === "hls-cloudfront-rendition") {
      const targetUrl =
        rawVal === "-1"
          ? mode.masterUrl
          : mode.entries?.find((entry) => String(entry.value) === rawVal)?.url;
      if (targetUrl) {
        const resumePos =
          el.mainVideoPlayer && Number.isFinite(el.mainVideoPlayer.currentTime)
            ? el.mainVideoPlayer.currentTime
            : -1;
        const token = ++state.mpdPlayToken;
        if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "grid";
        destroyActivePlayers().then(() => {
          if (token !== state.mpdPlayToken) return;
          playHlsStep(
            targetUrl,
            mode.copyUrl || targetUrl,
            token,
            Boolean(mode.useProxy),
            mode.proxyIndex ?? pickInitialProxyIndex(),
            1,
            resumePos,
            Boolean(mode.longFragTimeout),
          );
        });
      }
      return;
    }

    const val = parseInt(rawVal, 10);
    if (state.hlsInstance) {
      if (val === -1) {
        state.hlsInstance.autoLevelCapping = -1;
        state.hlsInstance.currentLevel = -1;
        state.hlsInstance.loadLevel = -1;
      } else {
        state.hlsInstance.autoLevelCapping = -1;
        state.hlsInstance.currentLevel = val;
      }
    } else if (state.shakaInstance) {
      if (val === -1) {
        state.shakaInstance.configure({ abr: { enabled: true } });
      } else {
        const candidates = state.shakaInstance
          .getVariantTracks()
          .filter((t) => t.height === val)
          .sort((a, b) => b.bandwidth - a.bandwidth);
        if (candidates[0]) {
          state.shakaInstance.configure({ abr: { enabled: false } });
          state.shakaInstance.selectVariantTrack(candidates[0], true);
        }
      }
    } else if (state.dashInstance) {
      if (val === -1) {
        state.dashInstance.updateSettings({
          streaming: { abr: { autoSwitchBitrate: { video: true } } },
        });
      } else {
        state.dashInstance.updateSettings({
          streaming: { abr: { autoSwitchBitrate: { video: false } } },
        });
        state.dashInstance.setQualityFor("video", val);
      }
    }
  });
}

// Speed buttons event
document.querySelectorAll(".speed-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const speed = parseFloat(btn.dataset.speed || "1");
    state.currentSpeed = speed;
    if (el.mainVideoPlayer) {
      el.mainVideoPlayer.playbackRate = speed;
    }
    document.querySelectorAll(".speed-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
  });
});

if (el.closeVideoBtn) {
  el.closeVideoBtn.addEventListener("click", () => {
    state.mpdPlayToken += 1;
    el.videoModal.style.display = "none";
    hideUnplayableOverlay();
    hidePlayerDownloadBtn();
    destroyActivePlayers();
    if (el.mainVideoPlayer) {
      el.mainVideoPlayer.style.display = "none";
    }
    state.activePlayback = null;
  });
}

if (el.videoModal) {
  el.videoModal.addEventListener("click", (e) => {
    if (e.target === el.videoModal) {
      el.closeVideoBtn.click();
    }
  });
}

// PDF Dialog Logic
window.openPdfDialog = function (encodedTitle, encodedUrl) {
  const title = safeDecodeURIComponent(encodedTitle);
  const url = toDirectStaticPwUrl(safeDecodeURIComponent(encodedUrl));
  const filename = cleanPdfFilename(title);

  state.activePdf = { title, url, filename };

  el.pdfModalTopTitle.textContent = title;
  el.pdfModalMainTitle.textContent = title;
  el.pdfModalFilename.textContent = filename;
  el.downloadBtnLabel.textContent = "Download";
  el.downloadPdfBtn.disabled = false;

  el.pdfModal.style.display = "flex";
};

if (el.closePdfBtn) {
  el.closePdfBtn.addEventListener("click", () => {
    el.pdfModal.style.display = "none";
    state.activePdf = null;
  });
}

function toDirectStaticPwUrl(url) {
  if (!url) return "";
  let cleaned = String(url).trim();
  cleaned = cleaned.replace(/^https?:\/\/cors\.testfile\.eu\.org\/(https?:\/\/)/i, "$1");
  cleaned = cleaned.replace(
    /^https?:\/\/cors\.testfile\.eu\.org\/([a-z0-9.-]+\.[a-z]{2,}\/)/i,
    "https://$1",
  );
  return cleaned;
}

if (el.seePdfBtn) {
  el.seePdfBtn.addEventListener("click", () => {
    if (!state.activePdf?.url) return;
    const openUrl = toDirectStaticPwUrl(state.activePdf.url);
    const a = document.createElement("a");
    a.href = openUrl;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    el.pdfModal.style.display = "none";
  });
}

if (el.downloadPdfBtn) {
  el.downloadPdfBtn.addEventListener("click", async () => {
    if (!state.activePdf?.url) return;
    const { url, title } = state.activePdf;

    el.downloadBtnLabel.textContent = "Saving...";
    el.downloadPdfBtn.disabled = true;

    try {
      await downloadPdfToDevice(url, title);
    } finally {
      el.downloadBtnLabel.textContent = "Download";
      el.downloadPdfBtn.disabled = false;
    }
  });
}

if (el.pdfModal) {
  el.pdfModal.addEventListener("click", (e) => {
    if (e.target === el.pdfModal) {
      el.pdfModal.style.display = "none";
      state.activePdf = null;
    }
  });
}

// Search events (debounced for fast typing across thousands of batches)
let searchDebounceTimer = null;
if (el.searchInput) {
  el.searchInput.addEventListener("input", () => {
    const hasQuery = Boolean((el.searchInput.value || "").trim());
    if (el.searchClearBtn) el.searchClearBtn.style.display = hasQuery ? "block" : "none";
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => applyBatchFilter(true), 75);
  });
}
if (el.searchClearBtn) {
  el.searchClearBtn.addEventListener("click", () => {
    clearTimeout(searchDebounceTimer);
    if (el.searchInput) el.searchInput.value = "";
    applyBatchFilter(true);
  });
}

// Theme Toggle
function initTheme() {
  const saved = localStorage.getItem("pw_static_theme") || "dark";
  if (saved === "light") {
    document.documentElement.setAttribute("data-theme", "light");
  }
}

function toggleAppTheme() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  if (isLight) {
    document.documentElement.removeAttribute("data-theme");
    localStorage.setItem("pw_static_theme", "dark");
  } else {
    document.documentElement.setAttribute("data-theme", "light");
    localStorage.setItem("pw_static_theme", "light");
  }
}

if (el.themeToggleBtn) {
  el.themeToggleBtn.addEventListener("click", toggleAppTheme);
}

/* ==================== DPP QUIZ PLAYER VIEW ==================== */

const dppQuizState = {
  active: false,
  testId: "",
  title: "",
  backHash: "#/",
  questions: [],
  currentIndex: 0,
  answers: {}, // { [qId]: string[] | string }
  submittedQuestions: {}, // { [qId]: true }
  bookmarks: {}, // { [qId]: true }
  quizSubmitted: false,
  mode: "quiz", // "quiz" | "summary" | "review"
  elapsedSec: 0,
  timerInterval: null,
  moreMenuOpen: false,
  paletteOpen: false,
  submitConfirmOpen: false,
  toastTimer: null,
  keyHandler: null,
  docClickHandler: null,
};

function cleanupDppQuiz() {
  if (dppQuizState.timerInterval) {
    clearInterval(dppQuizState.timerInterval);
    dppQuizState.timerInterval = null;
  }
  if (dppQuizState.toastTimer) {
    clearTimeout(dppQuizState.toastTimer);
    dppQuizState.toastTimer = null;
  }
  if (dppQuizState.keyHandler) {
    document.removeEventListener("keydown", dppQuizState.keyHandler);
    dppQuizState.keyHandler = null;
  }
  if (dppQuizState.docClickHandler) {
    document.removeEventListener("click", dppQuizState.docClickHandler);
    dppQuizState.docClickHandler = null;
  }
  dppQuizState.active = false;
  document.body.classList.remove("quiz-mode");
}

function formatDppClock(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function resolvePwImageObj(imgObj) {
  if (!imgObj) return "";
  if (typeof imgObj === "string") {
    const trimmed = imgObj.trim();
    if (!trimmed) return "";
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return `https://static.pw.live/${trimmed.replace(/^\/+/, "")}`;
  }
  const key = imgObj.key || imgObj.path || "";
  const url = imgObj.url || imgObj.src || "";
  if (url && /^https?:\/\//i.test(url)) return url;
  if (!key) return "";
  const base = (imgObj.baseUrl || "https://static.pw.live/").replace(/\/?$/, "/");
  return `${base}${String(key).replace(/^\/+/, "")}`;
}

function cleanQuizHtmlText(raw) {
  if (!raw || typeof raw !== "string") return "";
  const stripped = raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim();
  return stripped;
}

function normalizeDppDifficulty(raw) {
  if (raw === null || raw === undefined || raw === "") return "";
  const val = String(raw).trim().toLowerCase();
  if (val === "1" || val === "easy") return "easy";
  if (val === "2" || val === "medium" || val === "moderate") return "medium";
  if (val === "3" || val === "hard" || val === "difficult") return "hard";
  return "";
}

function parseFiniteMark(val, fallback) {
  if (val === null || val === undefined || val === "") return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

function roundDppNumber(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function formatDppPercent(numerator, denominator) {
  if (!denominator || denominator <= 0) return "0%";
  const pct = (numerator / denominator) * 100;
  const rounded = Math.round(pct * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

function normalizeDppQuizQuestions(payload) {
  const root = payload?.data || payload || {};
  const rawQuestions = [];

  if (Array.isArray(root.sections)) {
    for (const sec of root.sections) {
      if (Array.isArray(sec?.questions)) {
        for (const q of sec.questions) {
          rawQuestions.push({
            ...q,
            _sectionName: sec.name || "",
            _sectionPositiveMarks: sec.positiveMarks,
            _sectionNegativeMarks: sec.negativeMarks,
          });
        }
      }
    }
  } else if (Array.isArray(root.questions)) {
    rawQuestions.push(...root.questions);
  } else if (Array.isArray(root)) {
    rawQuestions.push(...root);
  }

  return rawQuestions.map((q, idx) => {
    const qId = String(q._id || q.id || `q_${idx + 1}`);
    const rawOptions = Array.isArray(q.options) ? q.options : [];
    const rawType = String(q.type || "Single").trim();
    const lowerType = rawType.toLowerCase();
    const kind = lowerType.includes("multi")
      ? "multiple"
      : lowerType.includes("num") ||
          lowerType.includes("int") ||
          (rawOptions.length === 0 && (q.correctText !== undefined || q.correctAnswer !== undefined))
        ? "numeric"
        : "single";

    const imageUrl =
      resolvePwImageObj(q.imageIds?.en) ||
      resolvePwImageObj(q.imageId) ||
      resolvePwImageObj(q.images?.en) ||
      resolvePwImageObj(q.image) ||
      resolvePwImageObj(q.imageIds?.hi) ||
      "";

    const text = cleanQuizHtmlText(q.texts?.en || q.text || q.texts?.hi || "");
    const options = rawOptions.map((opt, oIdx) => {
      const optId = String(opt._id || opt.id || `opt_${oIdx + 1}`);
      const optText =
        cleanQuizHtmlText(opt.texts?.en || opt.text || opt.texts?.hi || "") ||
        String.fromCharCode(65 + oIdx);
      const optImg =
        resolvePwImageObj(opt.imageIds?.en) ||
        resolvePwImageObj(opt.imageId) ||
        resolvePwImageObj(opt.image) ||
        "";
      return {
        id: optId,
        index: oIdx + 1,
        label: optText,
        imageUrl: optImg,
        markedPercentile:
          typeof opt.markedPercentile === "number" ? Math.round(opt.markedPercentile) : null,
      };
    });

    const extractSolVal = (s) => {
      if (s === null || s === undefined) return "";
      if (typeof s === "object") {
        return String(s._id || s.id || s.optionId || s.value || s.text || "").trim();
      }
      return String(s).trim();
    };

    let correctIds = [];
    if (Array.isArray(q.solutions) && q.solutions.length > 0) {
      correctIds = q.solutions.map(extractSolVal).filter(Boolean);
    } else if (q.solution !== undefined && q.solution !== null && q.solution !== "") {
      correctIds = [extractSolVal(q.solution)].filter(Boolean);
    }

    if (kind === "numeric") {
      const numericCandidates = [q.correctText, q.correctAnswer, q.solutionText]
        .map((v) => (v !== null && v !== undefined ? String(v).trim() : ""))
        .filter(Boolean);
      for (const cand of numericCandidates) {
        if (!correctIds.includes(cand)) correctIds.push(cand);
      }
    } else {
      if (correctIds.length === 0) {
        correctIds = rawOptions
          .filter((o) => o && (o.isCorrect === true || o.is_correct === true))
          .map((o) => String(o._id || o.id));
      }
      // If solutions used option labels ("A"/"B" or "1"/"2") instead of option _id, map them to option.id
      if (correctIds.length > 0 && options.length > 0) {
        const optIdSet = new Set(options.map((o) => o.id));
        const hasDirectMatch = correctIds.some((cid) => optIdSet.has(cid));
        if (!hasDirectMatch) {
          const mapped = correctIds
            .map((cid) => {
              const lower = cid.toLowerCase();
              const byLabel = options.find(
                (o) => o.label.toLowerCase() === lower || String(o.index) === lower,
              );
              return byLabel ? byLabel.id : cid;
            })
            .filter(Boolean);
          correctIds = mapped;
        }
      }
    }

    const solDescs = Array.isArray(q.solutionDescription)
      ? q.solutionDescription
      : q.solutionDescription
        ? [q.solutionDescription]
        : [];

    const solutionImages = [];
    const solutionTexts = [];
    let solutionVideoUrl = "";
    let solutionVideoDuration = "";

    for (const sd of solDescs) {
      if (!sd) continue;
      const sImg =
        resolvePwImageObj(sd.imageIds?.en) ||
        resolvePwImageObj(sd.images?.en) ||
        resolvePwImageObj(sd.imageId) ||
        resolvePwImageObj(sd.image) ||
        resolvePwImageObj(sd.imageIds?.hi) ||
        "";
      if (sImg && !solutionImages.includes(sImg)) solutionImages.push(sImg);

      const sTxt = cleanQuizHtmlText(sd.texts?.en || sd.text || sd.description || "");
      if (sTxt) solutionTexts.push(sTxt);

      if (!solutionVideoUrl) {
        const vUrl =
          sd.videoUrl ||
          sd.videoDetails?.videoUrl ||
          sd.videoDetails?.embedCode ||
          sd.video_url ||
          "";
        if (vUrl && /^https?:\/\//i.test(String(vUrl).trim())) {
          solutionVideoUrl = String(vUrl).trim();
          solutionVideoDuration = sd.videoDetails?.duration || "";
        }
      }
    }

    const sectionPos = parseFiniteMark(q._sectionPositiveMarks, 4);
    const sectionNeg = parseFiniteMark(q._sectionNegativeMarks, 0);
    const positiveMarks = parseFiniteMark(q.positiveMarks, sectionPos);
    const negativeMarks = Math.abs(parseFiniteMark(q.negativeMarks, sectionNeg));

    return {
      id: qId,
      order: Number(q.displayOrder || q.questionNumber || idx + 1),
      kind,
      rawType,
      difficulty: normalizeDppDifficulty(q.difficultyLevel ?? q.difficulty ?? q.level),
      positiveMarks,
      negativeMarks,
      imageUrl,
      text,
      options,
      correctIds,
      solutionImages,
      solutionText: solutionTexts.join("\n\n"),
      solutionVideoUrl,
      solutionVideoDuration,
    };
  });
}

async function fetchDppQuizData(testId) {
  const targetUrl = `${DPP_QUIZ_API_BASE}?action=init&test_id=${encodeURIComponent(testId)}`;
  const attempts = [];
  for (let i = 0; i < STREAM_PROXY_HOSTS.length; i++) {
    attempts.push({
      label: STREAM_PROXY_HOSTS[i],
      url: buildStreamProxyUrl(targetUrl, i),
    });
  }
  attempts.push({ label: "direct", url: targetUrl });

  let lastRawError = "";
  for (const attempt of attempts) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 16000);
    try {
      const res = await fetch(attempt.url, {
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      const rawText = await res.text();
      let parsed = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = null;
      }

      if (parsed && typeof parsed === "object") {
        if (parsed.success === false) {
          // Authentic API response from samfygros â€” return exact raw response immediately
          throw Object.assign(new Error(parsed.message || "Quiz API returned an error"), {
            rawResponse: JSON.stringify(parsed, null, 2),
            isApiResponse: true,
          });
        }
        const questions = normalizeDppQuizQuestions(parsed);
        if (questions.length > 0) {
          return {
            payload: parsed,
            questions,
            title:
              parsed?.data?.name ||
              parsed?.data?.title ||
              parsed?.data?.testName ||
              parsed?.title ||
              "",
          };
        }
        throw Object.assign(new Error("No questions found in API response"), {
          rawResponse: JSON.stringify(parsed, null, 2),
          isApiResponse: true,
        });
      }

      lastRawError = `HTTP ${res.status} (${attempt.label}): ${rawText.slice(0, 500)}`;
    } catch (err) {
      clearTimeout(timeoutId);
      if (err && err.isApiResponse) {
        throw err;
      }
      lastRawError = `${attempt.label}: ${err?.message || String(err)}`;
    }
  }

  throw Object.assign(new Error("Failed to fetch DPP Quiz data"), {
    rawResponse: lastRawError || "Unknown network error while contacting DPP Quiz API.",
  });
}

function isDppQuestionAnswered(q) {
  const ans = dppQuizState.answers[q.id];
  if (q.kind === "numeric") {
    return typeof ans === "string" && ans.trim() !== "";
  }
  return Array.isArray(ans) && ans.length > 0;
}

function evaluateDppQuestion(q) {
  const answered = isDppQuestionAnswered(q);
  if (!answered) {
    return { status: "skipped", marks: 0 };
  }
  const ans = dppQuizState.answers[q.id];
  if (q.kind === "numeric") {
    const userVal = String(ans).trim();
    const userNum = parseFloat(userVal);
    const matched = q.correctIds.some((c) => {
      const cTrim = String(c).trim();
      if (cTrim.toLowerCase() === userVal.toLowerCase()) return true;
      const cNum = parseFloat(cTrim);
      return Number.isFinite(userNum) && Number.isFinite(cNum) && Math.abs(userNum - cNum) < 0.01;
    });
    return {
      status: matched ? "correct" : "wrong",
      marks: matched ? q.positiveMarks : 0,
    };
  }

  const picked = Array.isArray(ans) ? [...new Set(ans)].sort() : [];
  const expected = [...new Set(q.correctIds)].sort();
  const isCorrect =
    expected.length > 0 &&
    picked.length === expected.length &&
    picked.every((id, i) => id === expected[i]);

  return {
    status: isCorrect ? "correct" : "wrong",
    marks: isCorrect ? q.positiveMarks : 0,
  };
}

function computeDppSummary() {
  let correct = 0;
  let wrong = 0;
  let skipped = 0;
  let bookmarked = 0;
  let score = 0;
  let maxScore = 0;

  for (const q of dppQuizState.questions) {
    maxScore += q.positiveMarks;
    if (dppQuizState.bookmarks[q.id]) bookmarked += 1;
    const res = evaluateDppQuestion(q);
    if (res.status === "correct") {
      correct += 1;
      score += res.marks;
    } else if (res.status === "wrong") {
      wrong += 1;
    } else {
      skipped += 1;
    }
  }

  const attempted = correct + wrong;
  const accuracyLabel = formatDppPercent(correct, attempted);
  return {
    correct,
    wrong,
    skipped,
    attempted,
    bookmarked,
    score: roundDppNumber(score),
    maxScore: roundDppNumber(maxScore),
    accuracyLabel,
  };
}

function showDppToast(msg) {
  const toast = document.getElementById("dppQuizToast");
  if (!toast) return;
  toast.textContent = msg;
  toast.classList.add("is-visible");
  if (dppQuizState.toastTimer) clearTimeout(dppQuizState.toastTimer);
  dppQuizState.toastTimer = setTimeout(() => {
    toast.classList.remove("is-visible");
  }, 2000);
}

function getDppPillStatusClass(q, idx) {
  const classes = ["dpp-q-pill"];
  const isRevealed = Boolean(dppQuizState.submittedQuestions[q.id] || dppQuizState.quizSubmitted);

  if (isRevealed) {
    const ev = evaluateDppQuestion(q);
    if (ev.status === "correct") classes.push("is-correct");
    else if (ev.status === "wrong") classes.push("is-wrong");
  } else if (isDppQuestionAnswered(q)) {
    classes.push("is-answered");
  }

  if (dppQuizState.bookmarks[q.id]) {
    classes.push("is-bookmarked");
  }
  if (idx === dppQuizState.currentIndex && dppQuizState.mode !== "summary") {
    classes.push("is-active");
  }
  return classes.join(" ");
}

function getCorrectAnswerLabel(q) {
  if (q.kind === "numeric") {
    return q.correctIds.join(" or ") || "N/A";
  }
  const labels = q.options
    .filter((o) => q.correctIds.includes(o.id))
    .map((o) => o.label || String(o.index));
  return labels.length > 0 ? labels.join(", ") : "N/A";
}

function buildSolutionVideoHref(videoUrl, qOrder) {
  const title = `${dppQuizState.title || "DPP"} - Q${qOrder} Solution`;
  const params = new URLSearchParams();
  params.set("fallbackUrl", videoUrl);
  params.set("title", title);
  params.set("returnHash", window.location.hash || `#/quiz/${encodeURIComponent(dppQuizState.testId)}`);
  return `./watch.html?${params.toString()}`;
}

function renderDppQuizShell() {
  if (!dppQuizState.active) return;

  const total = dppQuizState.questions.length;
  const q = dppQuizState.questions[dppQuizState.currentIndex];
  const isSummary = dppQuizState.mode === "summary";
  const isRevealed = q ? Boolean(dppQuizState.submittedQuestions[q.id] || dppQuizState.quizSubmitted) : false;

  const topRightBtnHtml = dppQuizState.quizSubmitted
    ? isSummary
      ? `<button type="button" class="dpp-quiz-submit-top-btn" onclick="dppEnterReview(0)">Review Qs</button>`
      : `<button type="button" class="dpp-quiz-submit-top-btn" onclick="dppShowSummary()">View Result</button>`
    : `<button type="button" class="dpp-quiz-submit-top-btn" onclick="dppOpenSubmitConfirm()">Submit DPP</button>`;

  const stripHtml = isSummary
    ? ""
    : `
      <div class="dpp-quiz-strip-wrap">
        <div class="dpp-quiz-strip-inner">
          <div id="dppQuizNumStrip" class="dpp-quiz-num-strip" role="tablist" aria-label="Questions">
            ${dppQuizState.questions
              .map(
                (item, idx) => `
                  <button
                    type="button"
                    class="${getDppPillStatusClass(item, idx)}"
                    data-qidx="${idx}"
                    onclick="dppGoToQuestion(${idx})"
                    aria-label="Question ${idx + 1}"
                  >
                    ${idx + 1}
                  </button>
                `,
              )
              .join("")}
          </div>
          <button
            type="button"
            class="dpp-palette-trigger"
            title="Question Overview"
            aria-label="Question Overview"
            onclick="dppTogglePalette(true)"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="1"></rect>
              <rect x="14" y="3" width="7" height="7" rx="1"></rect>
              <rect x="14" y="14" width="7" height="7" rx="1"></rect>
              <rect x="3" y="14" width="7" height="7" rx="1"></rect>
            </svg>
          </button>
        </div>
      </div>
    `;

  let mainBodyHtml = "";

  if (isSummary) {
    const sum = computeDppSummary();
    const samplePos = dppQuizState.questions[0]?.positiveMarks ?? 4;
    const schemeNote = `${sum.correct} Correct Ã— +${samplePos} = ${sum.score} Marks Â· No negative marking`;

    mainBodyHtml = `
      <main class="dpp-quiz-main" style="padding-bottom:2.5rem;">
        <div class="dpp-result-hero">
          <div class="dpp-quiz-title-caption">${escapeHtml(dppQuizState.title || "DPP Quiz Summary")}</div>
          <div class="dpp-result-score-row">
            <div class="dpp-result-score-big">${sum.score} <span>/ ${sum.maxScore} Marks</span></div>
            <div class="dpp-q-marks">Accuracy: <strong style="color:#fff;">${sum.accuracyLabel}</strong> (${sum.correct}/${sum.attempted}) Â· Time: <strong style="color:#fff;">${formatDppClock(dppQuizState.elapsedSec)}</strong></div>
          </div>
          <div class="dpp-marks-breakdown">${escapeHtml(schemeNote)}</div>
          <div class="dpp-summary-stats">
            <div class="dpp-stat-box">
              <span class="dpp-stat-val" style="color:#4ade80;">${sum.correct}</span>
              <span class="dpp-stat-label">Correct (+${sum.score})</span>
            </div>
            <div class="dpp-stat-box">
              <span class="dpp-stat-val" style="color:#f87171;">${sum.wrong}</span>
              <span class="dpp-stat-label">Incorrect (0)</span>
            </div>
            <div class="dpp-stat-box">
              <span class="dpp-stat-val" style="color:#cbd5e1;">${sum.skipped}</span>
              <span class="dpp-stat-label">Skipped (0)</span>
            </div>
            <div class="dpp-stat-box">
              <span class="dpp-stat-val" style="color:#fbbf24;">${sum.bookmarked}</span>
              <span class="dpp-stat-label">Bookmarked</span>
            </div>
          </div>
          <div style="display:flex;gap:0.65rem;flex-wrap:wrap;margin-top:0.25rem;">
            <button type="button" class="dpp-primary-submit-btn" style="flex:1;min-width:160px;" onclick="dppEnterReview(0)">
              Review Solutions
            </button>
            <button type="button" class="dpp-primary-submit-btn is-secondary" style="flex:1;min-width:140px;" onclick="dppRetakeQuiz()">
              Retake DPP
            </button>
          </div>
        </div>

        <div class="dpp-solution-card">
          <div class="dpp-solution-header">
            <span class="dpp-solution-title">Question Breakdown (${total})</span>
            <span class="dpp-q-marks">Tap any number to view solution</span>
          </div>
          <div class="dpp-palette-grid">
            ${dppQuizState.questions
              .map((item, idx) => {
                const ev = evaluateDppQuestion(item);
                const cls =
                  ev.status === "correct"
                    ? "is-correct"
                    : ev.status === "wrong"
                      ? "is-wrong"
                      : "";
                const bm = dppQuizState.bookmarks[item.id] ? "is-bookmarked" : "";
                return `<button type="button" class="dpp-q-pill ${cls} ${bm}" style="width:100%;" onclick="dppEnterReview(${idx})">${idx + 1}</button>`;
              })
              .join("")}
          </div>
        </div>
      </main>
    `;
  } else if (q) {
    const isBookmarked = Boolean(dppQuizState.bookmarks[q.id]);
    const diffLabel = q.difficulty ? q.difficulty.toUpperCase() : "";
    const marksText = `+${q.positiveMarks} / 0`;
    const userAns = dppQuizState.answers[q.id];
    const pickedArr = Array.isArray(userAns) ? userAns : [];

    let optionsHtml = "";
    if (q.kind === "numeric") {
      const val = typeof userAns === "string" ? userAns : "";
      optionsHtml = `
        <div class="dpp-numeric-box">
          <label class="dpp-numeric-label" for="dppNumericInput">Enter Numeric Answer</label>
          <input
            id="dppNumericInput"
            type="text"
            inputmode="decimal"
            class="dpp-numeric-input"
            placeholder="Type your answer..."
            value="${escapeHtml(val)}"
            ${isRevealed ? "disabled" : ""}
            oninput="dppSetNumericAnswer(this.value)"
          />
        </div>
      `;
    } else {
      optionsHtml = `
        <div class="dpp-options-list">
          ${q.options
            .map((opt) => {
              const selected = pickedArr.includes(opt.id);
              const isCorrectOpt = q.correctIds.includes(opt.id);
              let rowState = "";
              let indicatorInner = "";

              if (isRevealed) {
                if (isCorrectOpt) {
                  rowState = "is-correct";
                  indicatorInner =
                    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
                } else if (selected && !isCorrectOpt) {
                  rowState = "is-wrong";
                  indicatorInner =
                    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
                }
              } else if (selected) {
                rowState = "is-selected";
              }

              const optContentHtml = opt.imageUrl
                ? `<img class="dpp-option-img" src="${escapeHtml(opt.imageUrl)}" alt="${escapeHtml(opt.label)}" referrerpolicy="no-referrer" />`
                : `<span>${escapeHtml(opt.label)}</span>`;

              const pctHtml =
                isRevealed && opt.markedPercentile !== null
                  ? `<span class="dpp-option-pct">${opt.markedPercentile}%</span>`
                  : "";

              return `
                <button
                  type="button"
                  class="dpp-option-row ${rowState}"
                  ${isRevealed ? "disabled" : ""}
                  onclick="dppSelectOption('${encodeAttrArg(opt.id)}')"
                >
                  <div class="dpp-option-left">
                    <span class="dpp-option-num">${opt.index}</span>
                    <span class="dpp-option-sep" aria-hidden="true"></span>
                    <div class="dpp-option-content">${optContentHtml}</div>
                  </div>
                  <div class="dpp-option-right">
                    ${pctHtml}
                    <span class="dpp-radio-circle ${q.kind === "multiple" ? "is-checkbox" : ""}">
                      ${indicatorInner}
                    </span>
                  </div>
                </button>
              `;
            })
            .join("")}
        </div>
      `;
    }

    let solutionHtml = "";
    if (isRevealed) {
      const ev = evaluateDppQuestion(q);
      const verdictLabel =
        ev.status === "correct"
          ? `Correct (+${q.positiveMarks})`
          : ev.status === "wrong"
            ? `Incorrect (${ev.marks})`
            : "Not Attempted (0)";
      const correctAnsLabel = getCorrectAnswerLabel(q);
      const hasSolBody =
        q.solutionImages.length > 0 || Boolean(q.solutionText) || Boolean(q.solutionVideoUrl);

      solutionHtml = `
        <div id="dppSolutionSection" class="dpp-solution-section">
          <div class="dpp-verdict-banner ${ev.status}">
            <span>${escapeHtml(verdictLabel)}</span>
            <span>Answer: <strong>${escapeHtml(correctAnsLabel)}</strong></span>
          </div>
          ${
            hasSolBody
              ? `
                <div class="dpp-solution-card">
                  <div class="dpp-solution-header">
                    <span class="dpp-solution-title">Solution</span>
                    ${
                      q.solutionVideoUrl
                        ? `
                          <a
                            class="dpp-video-sol-btn"
                            href="${escapeHtml(buildSolutionVideoHref(q.solutionVideoUrl, q.order))}"
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                            Watch Video Solution${q.solutionVideoDuration ? ` (${escapeHtml(q.solutionVideoDuration)})` : ""}
                          </a>
                        `
                        : ""
                    }
                  </div>
                  ${q.solutionImages
                    .map(
                      (src) => `
                        <div class="dpp-solution-img-wrap">
                          <img src="${escapeHtml(src)}" alt="Solution for Question ${q.order}" referrerpolicy="no-referrer" loading="lazy" />
                        </div>
                      `,
                    )
                    .join("")}
                  ${q.solutionText ? `<div class="dpp-solution-text">${escapeHtml(q.solutionText)}</div>` : ""}
                </div>
              `
              : ""
          }
        </div>
      `;
    }

    const moreMenuHtml = dppQuizState.moreMenuOpen
      ? `
        <div class="dpp-more-menu" onclick="event.stopPropagation()">
          ${
            !isRevealed
              ? `
                <button type="button" class="dpp-more-menu-item" onclick="dppClearCurrentResponse()">
                  Clear Response
                </button>
              `
              : ""
          }
          <button type="button" class="dpp-more-menu-item" onclick="dppToggleBookmark(); dppCloseMoreMenu();">
            ${isBookmarked ? "Remove Bookmark" : "Bookmark Question"}
          </button>
          ${
            isRevealed && q.solutionVideoUrl
              ? `
                <a class="dpp-more-menu-item" style="text-decoration:none;" href="${escapeHtml(buildSolutionVideoHref(q.solutionVideoUrl, q.order))}">
                  Watch Video Solution
                </a>
              `
              : ""
          }
          <button type="button" class="dpp-more-menu-item" onclick="dppRetakeQuiz()">
            Restart Quiz
          </button>
        </div>
      `
      : "";

    mainBodyHtml = `
      <main class="dpp-quiz-main">
        ${dppQuizState.title ? `<div class="dpp-quiz-title-caption" title="${escapeHtml(dppQuizState.title)}">${escapeHtml(dppQuizState.title)}</div>` : ""}

        <div class="dpp-q-meta-row">
          <div class="dpp-q-meta-left">
            <span class="dpp-q-index-box">${dppQuizState.currentIndex + 1}</span>
            ${diffLabel ? `<span class="dpp-q-tag ${q.difficulty}">${diffLabel}</span>` : ""}
            <span class="dpp-q-marks">${escapeHtml(marksText)}${q.kind === "multiple" ? " Â· Multi-Select" : ""}</span>
          </div>
          <div class="dpp-q-meta-right">
            <button
              type="button"
              class="dpp-meta-icon-btn ${isBookmarked ? "is-bookmarked" : ""}"
              title="${isBookmarked ? "Remove Bookmark" : "Bookmark Question"}"
              aria-label="Bookmark Question"
              onclick="dppToggleBookmark()"
            >
              <svg width="19" height="19" viewBox="0 0 24 24" fill="${isBookmarked ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"></path>
              </svg>
            </button>
            <button
              type="button"
              class="dpp-meta-icon-btn"
              title="More Options"
              aria-label="More Options"
              onclick="event.stopPropagation(); dppToggleMoreMenu();"
            >
              <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="12" cy="5" r="1.75"></circle>
                <circle cx="12" cy="12" r="1.75"></circle>
                <circle cx="12" cy="19" r="1.75"></circle>
              </svg>
            </button>
            ${moreMenuHtml}
          </div>
        </div>

        <div class="dpp-question-card">
          ${q.text ? `<div class="dpp-question-text">${escapeHtml(q.text).replace(/\n/g, "<br>")}</div>` : ""}
          ${
            q.imageUrl
              ? `<img class="dpp-question-img" src="${escapeHtml(q.imageUrl)}" alt="Question ${dppQuizState.currentIndex + 1}" referrerpolicy="no-referrer" />`
              : !q.text
                ? '<div class="dpp-question-text" style="color:#64748b;">Question content unavailable.</div>'
                : ""
          }
        </div>

        ${optionsHtml}
        ${solutionHtml}
      </main>
    `;
  }

  let bottomBarHtml = "";
  if (!isSummary && q) {
    const isFirst = dppQuizState.currentIndex === 0;
    const isLast = dppQuizState.currentIndex >= total - 1;
    let centerBtnHtml = "";
    if (!isRevealed) {
      centerBtnHtml = `<button type="button" class="dpp-primary-submit-btn" onclick="dppSubmitCurrentQuestion()">Submit Qs.</button>`;
    } else if (!isLast) {
      centerBtnHtml = `<button type="button" class="dpp-primary-submit-btn" onclick="dppGoToQuestion(${dppQuizState.currentIndex + 1})">Next Question</button>`;
    } else {
      centerBtnHtml = `<button type="button" class="dpp-primary-submit-btn" onclick="${dppQuizState.quizSubmitted ? "dppShowSummary()" : "dppOpenSubmitConfirm()"}">${dppQuizState.quizSubmitted ? "View Result" : "Finish & View Result"}</button>`;
    }

    bottomBarHtml = `
      <div class="dpp-bottom-bar">
        <div class="dpp-bottom-bar-inner">
          <button
            type="button"
            class="dpp-nav-sq-btn"
            aria-label="Previous Question"
            ${isFirst ? "disabled" : ""}
            onclick="dppGoToQuestion(${dppQuizState.currentIndex - 1})"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <path d="M19 12H5"></path>
              <path d="m12 19-7-7 7-7"></path>
            </svg>
          </button>
          ${centerBtnHtml}
          <button
            type="button"
            class="dpp-nav-sq-btn"
            aria-label="Next Question"
            ${isLast ? "disabled" : ""}
            onclick="dppGoToQuestion(${dppQuizState.currentIndex + 1})"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
              <path d="M5 12h14"></path>
              <path d="m12 5 7 7-7 7"></path>
            </svg>
          </button>
        </div>
      </div>
    `;
  }

  let modalHtml = "";
  if (dppQuizState.paletteOpen) {
    const sum = computeDppSummary();
    modalHtml = `
      <div class="dpp-modal-backdrop" onclick="dppTogglePalette(false)">
        <div class="dpp-modal-card" onclick="event.stopPropagation()">
          <div class="dpp-modal-head">
            <h3 class="dpp-modal-title">Question Overview (${total})</h3>
            <button type="button" class="dpp-meta-icon-btn" onclick="dppTogglePalette(false)" aria-label="Close">âœ•</button>
          </div>
          <div class="dpp-palette-legend">
            <span class="dpp-legend-item"><span class="dpp-legend-dot" style="background:#3b82f6;"></span>Current</span>
            <span class="dpp-legend-item"><span class="dpp-legend-dot" style="background:#22c55e;"></span>Correct</span>
            <span class="dpp-legend-item"><span class="dpp-legend-dot" style="background:#ef4444;"></span>Wrong</span>
            <span class="dpp-legend-item"><span class="dpp-legend-dot" style="background:#6366f1;"></span>Answered (${sum.attempted})</span>
            <span class="dpp-legend-item"><span class="dpp-legend-dot" style="background:#f59e0b;"></span>Bookmarked (${sum.bookmarked})</span>
          </div>
          <div class="dpp-palette-grid">
            ${dppQuizState.questions
              .map(
                (item, idx) => `
                  <button
                    type="button"
                    class="${getDppPillStatusClass(item, idx)}"
                    style="width:100%;"
                    onclick="dppTogglePalette(false); dppGoToQuestion(${idx});"
                  >
                    ${idx + 1}
                  </button>
                `,
              )
              .join("")}
          </div>
        </div>
      </div>
    `;
  } else if (dppQuizState.submitConfirmOpen) {
    const sum = computeDppSummary();
    modalHtml = `
      <div class="dpp-modal-backdrop" onclick="dppCloseSubmitConfirm()">
        <div class="dpp-modal-card" onclick="event.stopPropagation()">
          <div class="dpp-modal-head">
            <h3 class="dpp-modal-title">Submit DPP Quiz?</h3>
            <button type="button" class="dpp-meta-icon-btn" onclick="dppCloseSubmitConfirm()" aria-label="Close">âœ•</button>
          </div>
          <div class="dpp-summary-stats" style="grid-template-columns:repeat(3, minmax(0, 1fr));">
            <div class="dpp-stat-box">
              <span class="dpp-stat-val">${sum.attempted}</span>
              <span class="dpp-stat-label">Attempted</span>
            </div>
            <div class="dpp-stat-box">
              <span class="dpp-stat-val">${sum.skipped}</span>
              <span class="dpp-stat-label">Unattempted</span>
            </div>
            <div class="dpp-stat-box">
              <span class="dpp-stat-val" style="color:#fbbf24;">${sum.bookmarked}</span>
              <span class="dpp-stat-label">Bookmarked</span>
            </div>
          </div>
          <div style="display:flex;gap:0.65rem;">
            <button type="button" class="dpp-primary-submit-btn is-secondary" onclick="dppCloseSubmitConfirm()">Cancel</button>
            <button type="button" class="dpp-primary-submit-btn" onclick="dppConfirmSubmitQuiz()">Submit Now</button>
          </div>
        </div>
      </div>
    `;
  }

  el.contentView.innerHTML = `
    <div class="dpp-quiz-shell">
      <header class="dpp-quiz-topbar">
        <div class="dpp-quiz-topbar-inner">
          <div class="dpp-quiz-top-left">
            <button type="button" class="dpp-quiz-back-btn" aria-label="Go Back" onclick="dppExitQuiz()">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 18 9 12 15 6"></polyline>
              </svg>
            </button>
            <div class="dpp-quiz-timer" aria-label="Elapsed Time">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="9"></circle>
                <polyline points="12 7 12 12 15 14"></polyline>
              </svg>
              <span id="dppQuizClockLabel">${formatDppClock(dppQuizState.elapsedSec)}</span>
            </div>
          </div>
          ${topRightBtnHtml}
        </div>
      </header>
      ${stripHtml}
      ${mainBodyHtml}
      ${bottomBarHtml}
      ${modalHtml}
      <div id="dppQuizToast" class="dpp-quiz-toast" role="status" aria-live="polite"></div>
    </div>
  `;

  // Keep active question pill scrolled into view
  const strip = document.getElementById("dppQuizNumStrip");
  if (strip) {
    const activePill = strip.querySelector(".dpp-q-pill.is-active");
    if (activePill && typeof activePill.scrollIntoView === "function") {
      activePill.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
    }
  }
}

window.dppExitQuiz = function () {
  const dest = dppQuizState.backHash || "#/";
  cleanupDppQuiz();
  navigate(dest);
};

window.dppGoToQuestion = function (index) {
  if (!dppQuizState.active) return;
  if (index < 0 || index >= dppQuizState.questions.length) return;
  dppQuizState.currentIndex = index;
  dppQuizState.moreMenuOpen = false;
  if (dppQuizState.mode === "summary") {
    dppQuizState.mode = "review";
  }
  renderDppQuizShell();
  window.scrollTo({ top: 0, behavior: "instant" });
};

window.dppSelectOption = function (encodedOptId) {
  const q = dppQuizState.questions[dppQuizState.currentIndex];
  if (!q) return;
  if (dppQuizState.submittedQuestions[q.id] || dppQuizState.quizSubmitted) return;
  const optId = safeDecodeURIComponent(encodedOptId);

  if (q.kind === "multiple") {
    const current = Array.isArray(dppQuizState.answers[q.id]) ? [...dppQuizState.answers[q.id]] : [];
    const pos = current.indexOf(optId);
    if (pos >= 0) current.splice(pos, 1);
    else current.push(optId);
    dppQuizState.answers[q.id] = current;
  } else {
    dppQuizState.answers[q.id] = [optId];
  }
  renderDppQuizShell();
};

window.dppSetNumericAnswer = function (val) {
  const q = dppQuizState.questions[dppQuizState.currentIndex];
  if (!q) return;
  if (dppQuizState.submittedQuestions[q.id] || dppQuizState.quizSubmitted) return;
  dppQuizState.answers[q.id] = String(val || "");
};

window.dppSubmitCurrentQuestion = function () {
  const q = dppQuizState.questions[dppQuizState.currentIndex];
  if (!q) return;
  if (!isDppQuestionAnswered(q)) {
    showDppToast(q.kind === "numeric" ? "Enter an answer first" : "Select an option first");
    return;
  }
  dppQuizState.submittedQuestions[q.id] = true;
  dppQuizState.moreMenuOpen = false;
  renderDppQuizShell();
  const sol = document.getElementById("dppSolutionSection");
  if (sol && typeof sol.scrollIntoView === "function") {
    sol.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
};

window.dppClearCurrentResponse = function () {
  const q = dppQuizState.questions[dppQuizState.currentIndex];
  if (!q) return;
  delete dppQuizState.answers[q.id];
  dppQuizState.moreMenuOpen = false;
  renderDppQuizShell();
};

window.dppToggleBookmark = function () {
  const q = dppQuizState.questions[dppQuizState.currentIndex];
  if (!q) return;
  if (dppQuizState.bookmarks[q.id]) {
    delete dppQuizState.bookmarks[q.id];
  } else {
    dppQuizState.bookmarks[q.id] = true;
  }
  renderDppQuizShell();
};

window.dppToggleMoreMenu = function () {
  dppQuizState.moreMenuOpen = !dppQuizState.moreMenuOpen;
  renderDppQuizShell();
};

window.dppCloseMoreMenu = function () {
  if (!dppQuizState.moreMenuOpen) return;
  dppQuizState.moreMenuOpen = false;
  renderDppQuizShell();
};

window.dppTogglePalette = function (open) {
  dppQuizState.paletteOpen = Boolean(open);
  dppQuizState.moreMenuOpen = false;
  renderDppQuizShell();
};

window.dppOpenSubmitConfirm = function () {
  dppQuizState.submitConfirmOpen = true;
  dppQuizState.moreMenuOpen = false;
  renderDppQuizShell();
};

window.dppCloseSubmitConfirm = function () {
  dppQuizState.submitConfirmOpen = false;
  renderDppQuizShell();
};

window.dppConfirmSubmitQuiz = function () {
  dppQuizState.submitConfirmOpen = false;
  dppQuizState.quizSubmitted = true;
  dppQuizState.mode = "summary";
  for (const q of dppQuizState.questions) {
    dppQuizState.submittedQuestions[q.id] = true;
  }
  if (dppQuizState.timerInterval) {
    clearInterval(dppQuizState.timerInterval);
    dppQuizState.timerInterval = null;
  }
  renderDppQuizShell();
  window.scrollTo({ top: 0, behavior: "instant" });
};

window.dppShowSummary = function () {
  dppQuizState.mode = "summary";
  dppQuizState.moreMenuOpen = false;
  renderDppQuizShell();
  window.scrollTo({ top: 0, behavior: "instant" });
};

window.dppEnterReview = function (idx = 0) {
  dppQuizState.mode = "review";
  dppQuizState.currentIndex = Math.max(0, Math.min(idx, dppQuizState.questions.length - 1));
  dppQuizState.moreMenuOpen = false;
  renderDppQuizShell();
  window.scrollTo({ top: 0, behavior: "instant" });
};

window.dppRetakeQuiz = function () {
  dppQuizState.currentIndex = 0;
  dppQuizState.answers = {};
  dppQuizState.submittedQuestions = {};
  dppQuizState.bookmarks = {};
  dppQuizState.quizSubmitted = false;
  dppQuizState.mode = "quiz";
  dppQuizState.elapsedSec = 0;
  dppQuizState.moreMenuOpen = false;
  dppQuizState.paletteOpen = false;
  dppQuizState.submitConfirmOpen = false;
  if (dppQuizState.timerInterval) clearInterval(dppQuizState.timerInterval);
  dppQuizState.timerInterval = setInterval(() => {
    dppQuizState.elapsedSec += 1;
    const clockEl = document.getElementById("dppQuizClockLabel");
    if (clockEl) clockEl.textContent = formatDppClock(dppQuizState.elapsedSec);
  }, 1000);
  renderDppQuizShell();
  window.scrollTo({ top: 0, behavior: "instant" });
};

async function renderDppQuizView(params) {
  cleanupDppQuiz();
  const token = state.routeToken;
  const testId = String(params?.testId || "").trim();
  const backHash =
    params?.batchId && params?.subjectId && params?.topicId
      ? `#/batch/${params.batchId}/subject/${params.subjectId}/topic/${params.topicId}`
      : params?.batchId && params?.subjectId
        ? `#/batch/${params.batchId}/subject/${params.subjectId}`
        : "#/";

  document.body.classList.add("quiz-mode");
  if (el.filterSection) el.filterSection.style.display = "none";

  dppQuizState.active = true;
  dppQuizState.testId = testId;
  dppQuizState.title = params?.title || "";
  dppQuizState.backHash = backHash;
  dppQuizState.questions = [];
  dppQuizState.currentIndex = 0;
  dppQuizState.answers = {};
  dppQuizState.submittedQuestions = {};
  dppQuizState.bookmarks = {};
  dppQuizState.quizSubmitted = false;
  dppQuizState.mode = "quiz";
  dppQuizState.elapsedSec = 0;
  dppQuizState.moreMenuOpen = false;
  dppQuizState.paletteOpen = false;
  dppQuizState.submitConfirmOpen = false;

  el.contentView.innerHTML = `
    <div class="dpp-quiz-shell">
      <header class="dpp-quiz-topbar">
        <div class="dpp-quiz-topbar-inner">
          <div class="dpp-quiz-top-left">
            <button type="button" class="dpp-quiz-back-btn" aria-label="Go Back" onclick="dppExitQuiz()">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="15 18 9 12 15 6"></polyline>
              </svg>
            </button>
            <div class="dpp-quiz-timer">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="9"></circle>
                <polyline points="12 7 12 12 15 14"></polyline>
              </svg>
              <span>00:00:00</span>
            </div>
          </div>
        </div>
      </header>
      <main class="dpp-quiz-main" style="justify-content:center;align-items:center;min-height:60vh;">
        <div class="watch-spinner"></div>
        <div style="color:#94a3b8;font-size:0.88rem;">Loading DPP Quiz...</div>
      </main>
    </div>
  `;

  try {
    if (!testId) {
      throw Object.assign(new Error("Missing test_id"), {
        rawResponse: "No test_id was provided in the route.",
      });
    }

    const result = await fetchDppQuizData(testId);
    if (token !== state.routeToken || !dppQuizState.active) return;

    dppQuizState.questions = result.questions;
    if (!dppQuizState.title && result.title) {
      dppQuizState.title = result.title;
    }

    dppQuizState.timerInterval = setInterval(() => {
      dppQuizState.elapsedSec += 1;
      const clockEl = document.getElementById("dppQuizClockLabel");
      if (clockEl) clockEl.textContent = formatDppClock(dppQuizState.elapsedSec);
    }, 1000);

    dppQuizState.docClickHandler = () => {
      if (dppQuizState.moreMenuOpen) {
        dppQuizState.moreMenuOpen = false;
        renderDppQuizShell();
      }
    };
    document.addEventListener("click", dppQuizState.docClickHandler);

    dppQuizState.keyHandler = (e) => {
      if (!dppQuizState.active || dppQuizState.mode === "summary") return;
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
      if (e.key === "ArrowLeft" && dppQuizState.currentIndex > 0) {
        e.preventDefault();
        window.dppGoToQuestion(dppQuizState.currentIndex - 1);
      } else if (
        e.key === "ArrowRight" &&
        dppQuizState.currentIndex < dppQuizState.questions.length - 1
      ) {
        e.preventDefault();
        window.dppGoToQuestion(dppQuizState.currentIndex + 1);
      } else if (e.key === "Escape") {
        if (dppQuizState.paletteOpen) window.dppTogglePalette(false);
        if (dppQuizState.submitConfirmOpen) window.dppCloseSubmitConfirm();
        if (dppQuizState.moreMenuOpen) window.dppCloseMoreMenu();
      }
    };
    document.addEventListener("keydown", dppQuizState.keyHandler);

    renderDppQuizShell();
  } catch (err) {
    if (token !== state.routeToken || !dppQuizState.active) return;
    const rawMsg = err?.rawResponse || err?.message || "Unknown error";
    el.contentView.innerHTML = `
      <div class="dpp-quiz-shell">
        <header class="dpp-quiz-topbar">
          <div class="dpp-quiz-topbar-inner">
            <div class="dpp-quiz-top-left">
              <button type="button" class="dpp-quiz-back-btn" aria-label="Go Back" onclick="dppExitQuiz()">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="15 18 9 12 15 6"></polyline>
                </svg>
              </button>
              <span style="font-weight:600;font-size:0.94rem;">DPP Quiz</span>
            </div>
          </div>
        </header>
        <main class="dpp-quiz-main">
          <div class="dpp-raw-error-box">
            <h2 style="font-size:1rem;font-weight:700;color:#fff;margin:0;">Unable to load DPP Quiz</h2>
            <div class="dpp-q-marks">Test ID: ${escapeHtml(testId || "N/A")}</div>
            <pre class="dpp-raw-error-pre">${escapeHtml(rawMsg)}</pre>
            <div style="display:flex;gap:0.65rem;flex-wrap:wrap;">
              <button type="button" class="dpp-primary-submit-btn" style="flex:1;min-width:130px;" onclick="handleRoute()">Retry</button>
              <button type="button" class="dpp-primary-submit-btn is-secondary" style="flex:1;min-width:130px;" onclick="dppExitQuiz()">Go Back</button>
            </div>
          </div>
        </main>
      </div>
    `;
  }
}

// Route Dispatcher
function handleRoute() {
  state.routeToken += 1;
  cleanupDppQuiz();
  const route = parseHash();
  state.currentRoute = route;
  window.scrollTo(0, 0);

  if (route.view === "batches") {
    renderBatchesView();
  } else if (route.view === "subjects") {
    renderSubjectsView(route.params.batchId);
  } else if (route.view === "topics") {
    renderTopicsView(route.params.batchId, route.params.subjectId);
  } else if (route.view === "topicContent") {
    renderTopicContentView(route.params.batchId, route.params.subjectId, route.params.topicId);
  } else if (route.view === "scheduleDetails") {
    renderScheduleDetailsView(
      route.params.batchId,
      route.params.subjectId,
      route.params.scheduleId,
      route.params.topicId,
    );
  } else if (route.view === "dppQuiz") {
    renderDppQuizView(route.params);
  } else {
    navigate("#/");
  }
}

/* ==================== DEDICATED WATCH PAGE (watch.html) ==================== */

function initWatchPage() {
  const SPEED_OPTIONS = [
    { value: 0.5, label: "0.5x" },
    { value: 0.75, label: "0.75x" },
    { value: 1, label: "Normal" },
    { value: 1.25, label: "1.25x" },
    { value: 1.5, label: "1.5x" },
    { value: 1.75, label: "1.75x" },
    { value: 2, label: "2x" },
  ];

  const SLEEP_OPTIONS = [
    { value: 0, label: "Off" },
    { value: 10, label: "10 min" },
    { value: 15, label: "15 min" },
    { value: 30, label: "30 min" },
    { value: 45, label: "45 min" },
    { value: 60, label: "60 min" },
    { value: -1, label: "End of lecture" },
  ];

  const dom = {
    playerStage: document.getElementById("playerStage"),
    video: document.getElementById("watchVideo"),
    backBtn: document.getElementById("backBtn"),
    lectureTitle: document.getElementById("lectureTitle"),
    topDownloadBtn: document.getElementById("topDownloadBtn"),
    moreMenuBtn: document.getElementById("moreMenuBtn"),
    moreMenuPopover: document.getElementById("moreMenuPopover"),
    copyStreamUrlBtn: document.getElementById("copyStreamUrlBtn"),
    toggleFitBtn: document.getElementById("toggleFitBtn"),
    toggleFitLabel: document.getElementById("toggleFitLabel"),
    reloadStreamBtn: document.getElementById("reloadStreamBtn"),
    screenLockBtn: document.getElementById("screenLockBtn"),
    lockIconSvg: document.getElementById("lockIconSvg"),
    audioModeOverlay: document.getElementById("audioModeOverlay"),
    audioModeTitle: document.getElementById("audioModeTitle"),
    stageLoading: document.getElementById("stageLoading"),
    stageLoadingText: document.getElementById("stageLoadingText"),
    stageError: document.getElementById("stageError"),
    stageErrorMessage: document.getElementById("stageErrorMessage"),
    retryStreamBtn: document.getElementById("retryStreamBtn"),
    copyErrorUrlBtn: document.getElementById("copyErrorUrlBtn"),
    openSignApiBtn: document.getElementById("openSignApiBtn"),
    openUrl2ApiBtn: document.getElementById("openUrl2ApiBtn"),
    settingsMenuBackdrop: document.getElementById("settingsMenuBackdrop"),
    settingsMenuCard: document.getElementById("settingsMenuCard"),
    currentTimeLabel: document.getElementById("currentTimeLabel"),
    durationLabel: document.getElementById("durationLabel"),
    sleepBadgeText: document.getElementById("sleepBadgeText"),
    seekTrack: document.getElementById("seekTrack"),
    seekBuffered: document.getElementById("seekBuffered"),
    seekPlayed: document.getElementById("seekPlayed"),
    seekThumb: document.getElementById("seekThumb"),
    playPauseBtn: document.getElementById("playPauseBtn"),
    playPauseIcon: document.getElementById("playPauseIcon"),
    rewindBtn: document.getElementById("rewindBtn"),
    forwardBtn: document.getElementById("forwardBtn"),
    muteBtn: document.getElementById("muteBtn"),
    volumeIcon: document.getElementById("volumeIcon"),
    volumeSlider: document.getElementById("volumeSlider"),
    audioModeBtn: document.getElementById("audioModeBtn"),
    settingsBtn: document.getElementById("settingsBtn"),
    pipBtn: document.getElementById("pipBtn"),
    fullscreenBtn: document.getElementById("fullscreenBtn"),
    resourcePanel: document.getElementById("resourcePanel"),
    panelHeading: document.getElementById("panelHeading"),
    closePanelBtn: document.getElementById("closePanelBtn"),
    panelRestoreBar: document.getElementById("panelRestoreBar"),
    restorePanelBtn: document.getElementById("restorePanelBtn"),
    tabTimeline: document.getElementById("tabTimeline"),
    tabSlides: document.getElementById("tabSlides"),
    tabAttachments: document.getElementById("tabAttachments"),
    resourceBody: document.getElementById("resourceBody"),
    slideLightbox: document.getElementById("slideLightbox"),
    lightboxMeta: document.getElementById("lightboxMeta"),
    lightboxJumpBtn: document.getElementById("lightboxJumpBtn"),
    lightboxDownloadBtn: document.getElementById("lightboxDownloadBtn"),
    lightboxCloseBtn: document.getElementById("lightboxCloseBtn"),
    lightboxPrevBtn: document.getElementById("lightboxPrevBtn"),
    lightboxNextBtn: document.getElementById("lightboxNextBtn"),
    lightboxImg: document.getElementById("lightboxImg"),
    watchToast: document.getElementById("watchToast"),
  };

  const wState = {
    batchId: "",
    subjectId: "",
    hexSubjectId: "",
    lectureId: "",
    videoId: "",
    title: "Lecture Video",
    durationText: "",
    fallbackUrl: "",
    returnHash: "",
    lastSavedProgressAt: 0,
    restoredResumeOnce: false,
    activeTab: "attachments",
    settingsView: "root",
    serverMode: "auto",
    speed: 1,
    audioMode: false,
    isLocked: false,
    isFillZoom: false,
    sleepMinutes: 0,
    sleepEndsAt: 0,
    sleepIntervalId: null,
    controlsHideTimer: null,
    toastTimer: null,
    playToken: 0,
    hlsInstance: null,
    shakaInstance: null,
    nativeTimer: null,
    steps: [],
    stepIndex: 0,
    activeStreamUrl: "",
    activeCopyUrl: "",
    lastApiError: "",
    qualityMode: { type: "single", entries: [], selectedValue: "-1" },
    attachments: [],
    attachmentsLoaded: false,
    attachmentsError: "",
    timeline: [],
    slides: [],
    slidesLoaded: false,
    slidesError: "",
    currentSlideIdx: -1,
    lightboxIdx: 0,
  };

  function showToast(msg) {
    if (!dom.watchToast) return;
    dom.watchToast.textContent = msg;
    dom.watchToast.classList.add("is-visible");
    clearTimeout(wState.toastTimer);
    wState.toastTimer = setTimeout(() => {
      dom.watchToast.classList.remove("is-visible");
    }, 2200);
  }

  function formatSeconds(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(rem)}` : `${mins}:${pad(rem)}`;
  }

  function parseTimestampToSeconds(val) {
    if (val === null || val === undefined || val === "") return null;
    if (typeof val === "number" && Number.isFinite(val)) return Math.max(0, Math.floor(val));
    const str = String(val).trim();
    if (/^\d+(\.\d+)?$/.test(str)) return Math.max(0, Math.floor(Number(str)));
    const parts = str.split(":").map((p) => Number(p));
    if (parts.every((n) => Number.isFinite(n))) {
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
      if (parts.length === 2) return parts[0] * 60 + parts[1];
    }
    return null;
  }

  function setLectureTitle(title) {
    const clean = String(title || "Lecture Video").trim();
    wState.title = clean;
    if (dom.lectureTitle) dom.lectureTitle.textContent = clean;
    if (dom.audioModeTitle) dom.audioModeTitle.textContent = clean;
    document.title = `${clean} â€” Watch`;
  }

  function hideTopDownloadBtn() {
    if (!dom.topDownloadBtn) return;
    dom.topDownloadBtn.style.display = "none";
    dom.topDownloadBtn.setAttribute("href", "#");
  }

  function showTopDownloadBtn(activeUrl) {
    if (!dom.topDownloadBtn) return;
    const targetUrl = toPlayableWorkerCopyUrl(activeUrl || wState.activeStreamUrl || wState.cachedStreamUrl || "");
    const href = buildLectureDownloaderUrl(targetUrl);
    if (!href) {
      hideTopDownloadBtn();
      return;
    }
    dom.topDownloadBtn.setAttribute("href", href);
    dom.topDownloadBtn.style.display = "inline-flex";
  }

  function showStageLoading(msg = "Loading lecture stream...") {
    if (dom.stageError) dom.stageError.style.display = "none";
    if (dom.stageLoadingText) dom.stageLoadingText.textContent = msg;
    if (dom.stageLoading) dom.stageLoading.style.display = "flex";
  }

  function hideStageLoading() {
    if (dom.stageLoading) dom.stageLoading.style.display = "none";
  }

  function showStageError(message, copyUrl = "") {
    hideStageLoading();
    hideTopDownloadBtn();
    if (dom.stageErrorMessage) dom.stageErrorMessage.textContent = message;
    const printableCopy = toPlayableWorkerCopyUrl(copyUrl);
    if (dom.copyErrorUrlBtn) {
      dom.copyErrorUrlBtn.style.display = printableCopy ? "inline-flex" : "none";
      dom.copyErrorUrlBtn.dataset.url = printableCopy;
    }
    if (dom.openSignApiBtn) {
      if (wState.batchId && wState.lectureId) {
        const signApiUrl = `https://apipw.cc.cd/url1/stream?batchId=${encodeURIComponent(wState.batchId)}&subjectId=${encodeURIComponent(wState.hexSubjectId || wState.subjectId || "")}&childId=${encodeURIComponent(wState.lectureId)}`;
        dom.openSignApiBtn.href = signApiUrl;
        dom.openSignApiBtn.style.display = "inline-flex";
      } else {
        dom.openSignApiBtn.style.display = "none";
      }
    }
    if (dom.openUrl2ApiBtn) {
      dom.openUrl2ApiBtn.style.display = "none";
    }
    if (dom.stageError) dom.stageError.style.display = "flex";
  }

  async function destroyWatchPlayers() {
    if (wState.nativeTimer) {
      clearTimeout(wState.nativeTimer);
      wState.nativeTimer = null;
    }
    if (wState.hlsInstance) {
      try {
        wState.hlsInstance.destroy();
      } catch {
        // ignore
      }
      wState.hlsInstance = null;
    }
    if (wState.shakaInstance) {
      try {
        await wState.shakaInstance.destroy();
      } catch {
        // ignore
      }
      wState.shakaInstance = null;
    }
    if (dom.video) {
      try {
        dom.video.pause();
        dom.video.removeAttribute("src");
        dom.video.load();
      } catch {
        // ignore
      }
    }
  }

  function buildWatchGenericSteps(rawUrl) {
    const clean = normalizeStreamUrl(rawUrl);
    if (!clean) return [];
    if (isBunnyOrTestwaveUrl(clean)) return buildBunnyPlaybackSteps(clean);

    const steps = [];
    const isMpd = isMpdStreamUrl(clean);
    const isM3u8 = isM3u8StreamUrl(clean);
    const m3u8Url = isMpd ? convertMpdToM3u8Url(clean) : isM3u8 ? clean : "";

    if (m3u8Url) {
      // 1. Primary: stream.lrnt(1-5).workers.dev (hls-proxy)
      const startProxy = pickInitialProxyIndex();
      for (let offset = 0; offset < STREAM_PROXY_HOSTS.length; offset++) {
        const idx = (startProxy + offset) % STREAM_PROXY_HOSTS.length;
        steps.push({ engine: "hls-proxy", url: m3u8Url, copyUrl: clean, proxyIndex: idx });
      }
      // 2. Secondary: cdn.lrnt(1-5).workers.dev
      steps.push(...buildBunnyPlaybackSteps(m3u8Url));
      // 3. Last fallback: 1.lrnt(1-5).workers.dev (hls-worker)
      const startWorker = pickHealthyStreamWorkerIndex();
      for (let offset = 0; offset < STREAM_WORKERS.length; offset++) {
        const idx = (startWorker + offset) % STREAM_WORKERS.length;
        const workerUrl = buildStreamWorkerProxyHlsUrl(m3u8Url, idx);
        steps.push({
          engine: "hls-worker",
          url: workerUrl,
          copyUrl: workerUrl,
          workerIndex: idx,
        });
      }
      steps.push({ engine: "hls-direct", url: m3u8Url, copyUrl: clean });
    }
    if (isMpd) {
      steps.push({ engine: "shaka-proxy", url: clean, copyUrl: clean });
      steps.push({ engine: "shaka-direct", url: clean, copyUrl: clean });
    }
    steps.push({ engine: "native-direct", url: m3u8Url || clean, copyUrl: clean });
    return steps;
  }

  function advanceWatchStep(token) {
    if (token !== wState.playToken) return;
    runWatchStep(wState.stepIndex + 1, token);
  }

  async function runWatchStep(stepIndex = 0, expectedToken = null) {
    if (expectedToken !== null && expectedToken !== wState.playToken) return;
    if (stepIndex >= wState.steps.length) {
      const msg =
        wState.lastApiError ||
        "All stream workers and fallback players failed in this browser. Try Retry or copy the stream URL.";
      showStageError(msg, wState.activeCopyUrl || wState.activeStreamUrl);
      return;
    }

    const token = ++wState.playToken;
    wState.stepIndex = stepIndex;
    const step = wState.steps[stepIndex];

    hideTopDownloadBtn();
    const isApi1Step = step.engine === "stream-url1-api" || step.engine === "stream-url-api";
    showStageLoading(
      isApi1Step
        ? "Fetching stream..."
        : "Loading lecture stream...",
    );
    await destroyWatchPlayers();
    if (token !== wState.playToken) return;

    if (isApi1Step) {
      try {
        const hexSub = wState.hexSubjectId || wState.subjectId;
        let resolved;
        try {
          resolved = await fetchStreamUrlPayload(wState.batchId, hexSub, wState.lectureId, 20000);
        } catch (firstErr) {
          if (wState.subjectId && wState.subjectId !== hexSub) {
            resolved = await fetchStreamUrlPayload(
              wState.batchId,
              wState.subjectId,
              wState.lectureId,
              20000,
            );
          } else {
            throw firstErr;
          }
        }
        if (token !== wState.playToken) return;

        const resolvedTitle = String(resolved.details?.title || "").trim();
        if (
          resolvedTitle &&
          !/^physics wallah lecture$/i.test(resolvedTitle) &&
          (!wState.title || wState.title === "Lecture Video")
        ) {
          setLectureTitle(resolvedTitle);
        }

        const rawStreamUrl = normalizeStreamUrl(resolved.rawStreamUrl);
        wState.cachedStreamUrl = rawStreamUrl;
        const injected = [];
        const isCdn =
          resolved.isTestwaveOrBunny ||
          isBunnyOrTestwaveUrl(rawStreamUrl);

        const targetWorkerIdx =
          step.targetWorkerIndex !== undefined && step.targetWorkerIndex >= 0
            ? step.targetWorkerIndex
            : Number.isInteger(Number(wState.serverMode)) &&
              Number(wState.serverMode) >= 0 &&
              Number(wState.serverMode) < STREAM_WORKERS.length
              ? Number(wState.serverMode)
              : -1;

        if (isCdn) {
          // /url2 Testwave / Bunny CDN stream:
          // 1. Primary: cdn.lrnt(1-5).workers.dev
          injected.push(...buildBunnyPlaybackSteps(rawStreamUrl));
          // 2. Secondary: stream.lrnt(1-5).workers.dev
          for (let i = 0; i < STREAM_PROXY_HOSTS.length; i++) {
            injected.push({
              engine: "hls-proxy",
              url: rawStreamUrl,
              copyUrl: rawStreamUrl,
              proxyIndex: i,
            });
          }
          // 3. Last fallback: 1.lrnt(1-5).workers.dev
          for (let i = 0; i < STREAM_WORKERS.length; i++) {
            const workerUrl = buildStreamWorkerProxyHlsUrl(rawStreamUrl, i);
            injected.push({
              engine: "hls-worker",
              url: workerUrl,
              copyUrl: workerUrl,
              workerIndex: i,
            });
          }
          injected.push({ engine: "native-direct", url: rawStreamUrl, copyUrl: rawStreamUrl });
        } else {
          // /url1 CloudFront URL:
          // 1. Primary: stream.lrnt(1-5).workers.dev
          const startProxy = targetWorkerIdx >= 0 ? targetWorkerIdx : pickInitialProxyIndex();
          const count = targetWorkerIdx >= 0 ? 1 : STREAM_PROXY_HOSTS.length;
          for (let offset = 0; offset < count; offset++) {
            const i = (startProxy + offset) % STREAM_PROXY_HOSTS.length;
            injected.push({
              engine: "hls-proxy",
              url: rawStreamUrl,
              copyUrl: rawStreamUrl,
              proxyIndex: i,
            });
          }

          if (targetWorkerIdx >= 0) {
            for (let offset = 1; offset < STREAM_PROXY_HOSTS.length; offset++) {
              const i = (targetWorkerIdx + offset) % STREAM_PROXY_HOSTS.length;
              injected.push({
                engine: "hls-proxy",
                url: rawStreamUrl,
                copyUrl: rawStreamUrl,
                proxyIndex: i,
              });
            }
          }



          // Also try cdn.lrnt(1-5).workers.dev directly for current URL
          for (let i = 0; i < BUNNY_CDN_WORKERS.length; i++) {
            const workerUrl = buildBunnyWorkerUrl(rawStreamUrl, i);
            injected.push({
              engine: "hls-direct",
              url: workerUrl,
              copyUrl: workerUrl,
              workerIndex: i,
              isCdnWorker: true,
              longFragTimeout: true,
            });
          }

          // 3. Last fallback: 1.lrnt(1-5).workers.dev
          for (let i = 0; i < STREAM_WORKERS.length; i++) {
            const workerUrl = buildStreamWorkerProxyHlsUrl(rawStreamUrl, i);
            injected.push({
              engine: "hls-worker",
              url: workerUrl,
              copyUrl: workerUrl,
              workerIndex: i,
            });
          }

          // 4. Native / Direct fallback
          injected.push({ engine: "native-direct", url: rawStreamUrl, copyUrl: rawStreamUrl });
        }
        if (injected.length > 0) {
          wState.steps.splice(stepIndex + 1, 0, ...injected);
        }
      } catch (err) {
        if (token !== wState.playToken) return;
        wState.lastApiError = err?.rawApiResponse || err?.message || String(err);
      }
      advanceWatchStep(token);
      return;
    }

    wState.activeStreamUrl = step.url;
    wState.activeCopyUrl = step.copyUrl || step.url;

    if (step.engine === "hls-worker") {
      const ok = await ensureHlsLoaded();
      if (token !== wState.playToken) return;
      if (!ok || !window.Hls || !window.Hls.isSupported()) {
        advanceWatchStep(token);
        return;
      }
      playWatchWorkerHlsStep(
        step.url,
        token,
        getStreamWorkerIndexFromUrl(step.url),
        1,
        typeof step.resumeTime === "number" ? step.resumeTime : -1,
        Boolean(step.lockWorker),
      );
    } else if (step.engine === "hls-direct" || step.engine === "hls-proxy") {
      const ok = await ensureHlsLoaded();
      if (token !== wState.playToken) return;
      if (!ok || !window.Hls || !window.Hls.isSupported()) {
        advanceWatchStep(token);
        return;
      }
      playWatchHlsStep(
        step.url,
        step.copyUrl || step.url,
        token,
        step.engine === "hls-proxy",
        0,
        1,
        -1,
        Boolean(step.longFragTimeout),
      );
    } else if (step.engine === "shaka-proxy" || step.engine === "shaka-direct") {
      await playWatchShakaStep(step.url, token, step.engine === "shaka-proxy", 0, 1);
    } else if (step.engine === "native-direct") {
      playWatchNativeStep(step.url, token, step.longFragTimeout ? 20000 : 7000);
    } else {
      advanceWatchStep(token);
    }
  }

  function getWatchProgressKey() {
    const id = wState.lectureId || wState.videoId || wState.fallbackUrl;
    return id ? `${WATCH_PROGRESS_PREFIX}${id}` : "";
  }

  function readSavedWatchProgress() {
    try {
      const key = getWatchProgressKey();
      if (!key) return 0;
      const raw = localStorage.getItem(key);
      const sec = Number(raw);
      return Number.isFinite(sec) && sec > 5 ? sec : 0;
    } catch {
      return 0;
    }
  }

  function saveWatchProgress(sec, dur = 0) {
    try {
      const key = getWatchProgressKey();
      if (!key) return;
      if (dur > 0 && sec >= dur - 15) {
        localStorage.removeItem(key);
        return;
      }
      if (sec > 5) {
        localStorage.setItem(key, String(Math.floor(sec)));
      }
    } catch {
      // ignore storage errors
    }
  }

  function playWatchWorkerHlsStep(
    workerUrl,
    token,
    workerIdx = 0,
    triedCount = 1,
    resumeTime = -1,
    lockWorker = false,
  ) {
    if (token !== wState.playToken) return;

    const savedResumeSec =
      resumeTime > 0 ? resumeTime : !wState.restoredResumeOnce ? readSavedWatchProgress() : 0;
    let mediaRetries = 0;
    let networkRetries = 0;
    let exited = false;

    const hlsConfig = {
      enableWorker: true,
      enableSoftwareAES: true,
      lowLatencyMode: false,
      autoStartLoad: true,
      startFragPrefetch: true,
      progressive: false,
      startPosition: savedResumeSec > 5 ? savedResumeSec : -1,
      backBufferLength: 60,
      maxBufferLength: 60,
      maxMaxBufferLength: 300,
      maxBufferSize: 80 * 1000 * 1000,
      maxBufferHole: 1.5,
      highBufferWatchdogPeriod: 1,
      nudgeOffset: 0.15,
      nudgeMaxRetry: 10,
      xhrSetup: (xhr) => {
        xhr.withCredentials = false;
      },
      fetchSetup: (context, initParams) =>
        new Request(String(context?.url || ""), { ...initParams, credentials: "omit" }),
      manifestLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: 25000,
          maxLoadTimeMs: 30000,
          timeoutRetry: { maxNumRetry: 1, retryDelayMs: 600, maxRetryDelayMs: 2000 },
          errorRetry: { maxNumRetry: 1, retryDelayMs: 600, maxRetryDelayMs: 2000 },
        },
      },
      fragLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: 25000,
          maxLoadTimeMs: 90000,
          timeoutRetry: { maxNumRetry: 2, retryDelayMs: 800, maxRetryDelayMs: 3000 },
          errorRetry: { maxNumRetry: 2, retryDelayMs: 800, maxRetryDelayMs: 3000 },
        },
      },
    };

    const hls = new window.Hls(hlsConfig);
    wState.hlsInstance = hls;
    wState.activeStreamUrl = workerUrl;
    wState.activeCopyUrl = workerUrl;

    const markReady = () => {
      if (token !== wState.playToken) return;
      hideStageLoading();
      showTopDownloadBtn(workerUrl);
      if (savedResumeSec > 5 && !wState.restoredResumeOnce && resumeTime <= 0) {
        wState.restoredResumeOnce = true;
        showToast(`Resumed from ${formatSeconds(savedResumeSec)}`);
      }
      dom.video.removeEventListener("loadeddata", markReady);
      dom.video.removeEventListener("canplay", markReady);
      dom.video.removeEventListener("playing", markReady);
    };

    dom.video.addEventListener("loadeddata", markReady);
    dom.video.addEventListener("canplay", markReady);
    dom.video.addEventListener("playing", markReady);
    hls.attachMedia(dom.video);
    hls.loadSource(workerUrl);

    hls.on(window.Hls.Events.MANIFEST_PARSED, (_e, data) => {
      if (token !== wState.playToken) return;
      const levels = (data.levels || []).map((lvl, idx) => ({
        value: String(idx),
        height: Number(lvl.height || 0),
        label: lvl.height ? `${lvl.height}p` : `Level ${idx + 1}`,
      }));
      const unique = [];
      const seenH = new Set();
      levels
        .sort((a, b) => b.height - a.height)
        .forEach((l) => {
          if (l.height > 0 && seenH.has(l.height)) return;
          if (l.height > 0) seenH.add(l.height);
          unique.push(l);
        });

      if (unique.length > 1) {
        wState.qualityMode = { type: "hls", entries: unique, selectedValue: "-1" };
      } else if (unique.length === 1 && unique[0].height > 0) {
        wState.qualityMode = { type: "single", entries: unique, selectedValue: unique[0].value };
      } else {
        wState.qualityMode = { type: "single", entries: [], selectedValue: "-1" };
      }
      if (dom.settingsMenuBackdrop.style.display === "flex") renderSettingsMenu();

      showTopDownloadBtn(workerUrl);
      dom.video.playbackRate = wState.speed;
      dom.video.play().catch(() => {});
    });

    hls.on(window.Hls.Events.BUFFER_APPENDED, () => {
      markReady();
      if (dom.video.paused && dom.video.readyState >= 2 && dom.video.currentTime === 0) {
        dom.video.play().catch(() => {});
      }
    });

    hls.on(window.Hls.Events.FRAG_BUFFERED, () => {
      markReady();
    });

    hls.on(window.Hls.Events.ERROR, (_e, data) => {
      if (token !== wState.playToken || exited) return;
      const isNet = data.type === window.Hls.ErrorTypes.NETWORK_ERROR;
      const code = data?.response?.code || 0;
      const isManifestFail =
        isNet &&
        [
          window.Hls.ErrorDetails.MANIFEST_LOAD_ERROR,
          window.Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT,
          window.Hls.ErrorDetails.MANIFEST_PARSING_ERROR,
          window.Hls.ErrorDetails.LEVEL_LOAD_ERROR,
        ].includes(data.details);

      if (!data.fatal && !isManifestFail) return;

      if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 3) {
        mediaRetries += 1;
        if (mediaRetries === 2) hls.swapAudioCodec();
        hls.recoverMediaError();
        return;
      }

      // Rotate across 1.lrnt1â€“5.workers.dev on failure while keeping timestamp
      if (!lockWorker && workerIdx >= 0 && triedCount < STREAM_WORKERS.length) {
        exited = true;
        markStreamWorkerCooldown(workerIdx, code === 429 ? 90000 : 30000);
        const nextIdx = getNextHealthyStreamWorkerIndex(workerIdx);
        const nextUrl = swapStreamWorkerHost(workerUrl, nextIdx);
        const savedPos = Number.isFinite(dom.video.currentTime) && dom.video.currentTime > 1
          ? dom.video.currentTime
          : resumeTime;
        try {
          hls.destroy();
        } catch {
          // ignore
        }
        if (wState.hlsInstance === hls) wState.hlsInstance = null;
        playWatchWorkerHlsStep(nextUrl, token, nextIdx, triedCount + 1, savedPos, false);
        return;
      }

      if (isNet && !isManifestFail && networkRetries < 2) {
        networkRetries += 1;
        hls.startLoad();
        return;
      }

      exited = true;
      try {
        hls.destroy();
      } catch {
        // ignore
      }
      if (wState.hlsInstance === hls) wState.hlsInstance = null;
      advanceWatchStep(token);
    });
  }

  function playWatchHlsStep(
    hlsUrl,
    copyUrl,
    token,
    useProxy = false,
    proxyIndex = 0,
    triedCount = 1,
    resumeTime = -1,
    longFragTimeout = false,
  ) {
    if (token !== wState.playToken) return;

    const bunnyWorkerIdx = !useProxy ? getBunnyWorkerIndexFromUrl(hlsUrl) : -1;
    const isBunnyWorker = bunnyWorkerIdx >= 0;
    const useProgressive =
      !useProxy && (isBunnyWorker || longFragTimeout) && typeof window.fetch === "function";

    let baseDirUrl = "";
    let bucketRootUrl = "";
    let queryString = "";
    try {
      const parsed = new URL(hlsUrl, window.location.href);
      queryString = parsed.search;
      baseDirUrl = `${parsed.origin}${parsed.pathname.slice(0, parsed.pathname.lastIndexOf("/") + 1)}`;
      bucketRootUrl = getBucketRootUrl(parsed.href) || baseDirUrl;
    } catch {
      // ignore
    }

    let mediaRetries = 0;
    let exited = false;

    const hlsConfig = {
      enableSoftwareAES: true,
      enableWorker: true,
      lowLatencyMode: false,
      autoStartLoad: true,
      startFragPrefetch: true,
      startPosition: resumeTime > 0 ? resumeTime : -1,
      progressive: useProgressive,
      maxBufferLength: 30,
      maxMaxBufferLength: longFragTimeout ? 600 : 120,
      manifestLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: longFragTimeout ? 25000 : 8000,
          maxLoadTimeMs: longFragTimeout ? 30000 : 12000,
          timeoutRetry: { maxNumRetry: isBunnyWorker ? 1 : 0, retryDelayMs: 600, maxRetryDelayMs: 2000 },
          errorRetry: { maxNumRetry: isBunnyWorker ? 1 : 0, retryDelayMs: 600, maxRetryDelayMs: 2000 },
        },
      },
      fragLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: longFragTimeout ? 30000 : 8000,
          maxLoadTimeMs: longFragTimeout ? 60000 : 12000,
          timeoutRetry: { maxNumRetry: isBunnyWorker ? 1 : 2, retryDelayMs: 800, maxRetryDelayMs: 2500 },
          errorRetry: { maxNumRetry: isBunnyWorker ? 1 : 0, retryDelayMs: 800, maxRetryDelayMs: 2500 },
        },
      },
    };

    if (useProgressive) {
      hlsConfig.fetchSetup = (context, initParams) =>
        new Request(String(context?.url || ""), { ...initParams, credentials: "omit" });
    } else {
      hlsConfig.xhrSetup = (xhr, rawUrl) => {
        xhr.withCredentials = false;
        const unwrapped = unwrapStreamProxyUrl(rawUrl, baseDirUrl);
        const isSignedCf = /Signature=|Key-Pair-Id=|Policy=/i.test(queryString);
        let finalUpstream = unwrapped;
        if (
          unwrapped.includes("get-hls-key") ||
          (unwrapped.includes("enc.key") && bucketRootUrl && !unwrapped.startsWith(bucketRootUrl))
        ) {
          finalUpstream = appendQueryToSegment(`${bucketRootUrl}hls/enc.key`, isSignedCf ? queryString : "");
        } else if (isSignedCf) {
          finalUpstream = appendQueryToSegment(unwrapped, queryString);
        }
        const transport = (useProxy && !finalUpstream.includes("/api/stream-proxy?")) ? buildStreamProxyUrl(finalUpstream, proxyIndex) : finalUpstream;
        if (transport !== rawUrl) xhr.open("GET", transport, true);
      };
    }

    const hls = new window.Hls(hlsConfig);
    wState.hlsInstance = hls;
    wState.activeStreamUrl = hlsUrl;
    wState.activeCopyUrl = isBunnyWorker ? hlsUrl : copyUrl;

    const markReady = () => {
      if (token !== wState.playToken) return;
      hideStageLoading();
      showTopDownloadBtn(hlsUrl);
      dom.video.removeEventListener("loadeddata", markReady);
      dom.video.removeEventListener("canplay", markReady);
      dom.video.removeEventListener("playing", markReady);
    };

    dom.video.addEventListener("loadeddata", markReady);
    dom.video.addEventListener("canplay", markReady);
    dom.video.addEventListener("playing", markReady);
    hls.attachMedia(dom.video);
    const initialSource = (useProxy && !hlsUrl.includes("/api/stream-proxy?")) ? buildStreamProxyUrl(hlsUrl, proxyIndex) : hlsUrl;
    hls.loadSource(initialSource);

    hls.on(window.Hls.Events.MANIFEST_PARSED, (_e, data) => {
      if (token !== wState.playToken) return;
      if (isBunnyWorker) state.bunnyWorkerIndex = bunnyWorkerIdx;

      const levels = (data.levels || []).map((lvl, idx) => ({
        value: String(idx),
        height: Number(lvl.height || 0),
        label: lvl.height ? `${lvl.height}p` : `Level ${idx + 1}`,
      }));
      const unique = [];
      const seenH = new Set();
      levels
        .sort((a, b) => b.height - a.height)
        .forEach((l) => {
          if (l.height > 0 && seenH.has(l.height)) return;
          if (l.height > 0) seenH.add(l.height);
          unique.push(l);
        });

      if (unique.length > 1) {
        wState.qualityMode = { type: "hls", entries: unique, selectedValue: "-1" };
      } else if (unique.length === 1 && unique[0].height > 0) {
        wState.qualityMode = { type: "single", entries: unique, selectedValue: unique[0].value };
      } else {
        wState.qualityMode = { type: "single", entries: [], selectedValue: "-1" };
      }
      if (dom.settingsMenuBackdrop.style.display === "flex") renderSettingsMenu();

      dom.video.playbackRate = wState.speed;
      dom.video.play().catch(() => {});
    });

    hls.on(window.Hls.Events.FRAG_BUFFERED, () => {
      markReady();
    });

    hls.on(window.Hls.Events.ERROR, (_e, data) => {
      if (token !== wState.playToken || exited) return;
      const isNet = data.type === window.Hls.ErrorTypes.NETWORK_ERROR;
      const code = data?.response?.code || 0;
      const isCritical =
        isNet &&
        [
          window.Hls.ErrorDetails.MANIFEST_LOAD_ERROR,
          window.Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT,
          window.Hls.ErrorDetails.LEVEL_LOAD_ERROR,
          window.Hls.ErrorDetails.KEY_LOAD_ERROR,
        ].includes(data.details);

      if (!data.fatal && !isCritical) return;

      if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
        mediaRetries += 1;
        if (mediaRetries === 2) hls.swapAudioCodec();
        hls.recoverMediaError();
        return;
      }

      if (isBunnyWorker && triedCount < BUNNY_CDN_WORKERS.length) {
        exited = true;
        hideTopDownloadBtn();
        if (code === 0 || code === 403 || code === 429 || code >= 500) {
          markBunnyWorkerCooldown(bunnyWorkerIdx, code === 429 ? 90000 : 30000);
        }
        const nextIdx = getNextHealthyBunnyWorkerIndex(bunnyWorkerIdx);
        const savedPos = Number.isFinite(dom.video.currentTime) ? dom.video.currentTime : -1;
        let rawTarget = copyUrl;
        try {
          const parsed = new URL(hlsUrl);
          rawTarget = parsed.searchParams.get("dnurl") || parsed.searchParams.get("url") || rawTarget;
        } catch {
          // keep copyUrl
        }
        const nextUrl = buildBunnyWorkerUrl(rawTarget, nextIdx);
        state.bunnyWorkerIndex = nextIdx;
        wState.activeStreamUrl = nextUrl;
        wState.activeCopyUrl = nextUrl;
        try {
          hls.destroy();
        } catch {
          // ignore
        }
        if (wState.hlsInstance === hls) wState.hlsInstance = null;
        playWatchHlsStep(nextUrl, nextUrl, token, false, proxyIndex, triedCount + 1, savedPos, longFragTimeout);
        return;
      }

      if (useProxy && triedCount < STREAM_PROXY_HOSTS.length) {
        exited = true;
        const nextProxy = (proxyIndex + 1) % STREAM_PROXY_HOSTS.length;
        const savedPos = Number.isFinite(dom.video.currentTime) ? dom.video.currentTime : -1;
        try {
          hls.destroy();
        } catch {
          // ignore
        }
        if (wState.hlsInstance === hls) wState.hlsInstance = null;
        playWatchHlsStep(hlsUrl, copyUrl, token, true, nextProxy, triedCount + 1, savedPos, longFragTimeout);
        return;
      }

      exited = true;
      try {
        hls.destroy();
      } catch {
        // ignore
      }
      if (wState.hlsInstance === hls) wState.hlsInstance = null;
      advanceWatchStep(token);
    });
  }

  async function playWatchShakaStep(rawMpdUrl, token, useProxy = true, proxyIndex = 0, triedCount = 1) {
    if (token !== wState.playToken) return;
    const loaded = await ensureShakaLoaded();
    if (token !== wState.playToken) return;
    if (!loaded || !window.shaka?.Player) {
      advanceWatchStep(token);
      return;
    }

    let queryString = "";
    let baseDirUrl = "";
    let bucketRootUrl = "";
    try {
      const parsed = new URL(rawMpdUrl);
      queryString = parsed.search;
      baseDirUrl = `${parsed.origin}${parsed.pathname.slice(0, parsed.pathname.lastIndexOf("/") + 1)}`;
      bucketRootUrl = getBucketRootUrl(rawMpdUrl) || baseDirUrl;
    } catch {
      advanceWatchStep(token);
      return;
    }

    try {
      window.shaka.polyfill?.installAll();
      const player = new window.shaka.Player();
      wState.shakaInstance = player;
      await player.attach(dom.video);

      player.getNetworkingEngine().registerRequestFilter((_type, request) => {
        request.uris = request.uris.map((u) => {
          const unwrapped = unwrapStreamProxyUrl(u, baseDirUrl);
          let modified = unwrapped;
          if (unwrapped.includes("get-hls-key")) {
            modified = appendQueryToSegment(`${bucketRootUrl}hls/enc.key`, queryString);
          } else if (queryString) {
            modified = appendQueryToSegment(unwrapped, queryString);
          }
          return useProxy ? buildStreamProxyUrl(modified, proxyIndex) : modified;
        });
      });

      await player.load(useProxy ? buildStreamProxyUrl(rawMpdUrl, proxyIndex) : rawMpdUrl);
      if (token !== wState.playToken) return;

      const heights = Array.from(
        new Set(
          player
            .getVariantTracks()
            .map((t) => Number(t.height || 0))
            .filter((h) => h > 0),
        ),
      ).sort((a, b) => b - a);
      wState.qualityMode = {
        type: heights.length > 1 ? "shaka" : "single",
        entries: heights.map((h) => ({ value: String(h), height: h, label: `${h}p` })),
        selectedValue: "-1",
      };

      hideStageLoading();
      showTopDownloadBtn(rawMpdUrl);
      dom.video.playbackRate = wState.speed;
      dom.video.play().catch(() => {});
    } catch {
      if (token !== wState.playToken) return;
      if (useProxy && triedCount < STREAM_PROXY_HOSTS.length) {
        await playWatchShakaStep(
          rawMpdUrl,
          token,
          true,
          (proxyIndex + 1) % STREAM_PROXY_HOSTS.length,
          triedCount + 1,
        );
        return;
      }
      advanceWatchStep(token);
    }
  }

  function playWatchNativeStep(streamUrl, token, timeoutMs = 7000) {
    if (token !== wState.playToken) return;
    let settled = false;
    const finish = (ok) => {
      if (settled || token !== wState.playToken) return;
      settled = true;
      clearTimeout(wState.nativeTimer);
      wState.nativeTimer = null;
      dom.video.removeEventListener("loadedmetadata", onReady);
      dom.video.removeEventListener("canplay", onReady);
      dom.video.removeEventListener("error", onError);
      if (ok) {
        hideStageLoading();
        showTopDownloadBtn(streamUrl);
        dom.video.playbackRate = wState.speed;
        dom.video.play().catch(() => {});
      } else {
        advanceWatchStep(token);
      }
    };
    const onReady = () => finish(true);
    const onError = () => finish(false);
    dom.video.addEventListener("loadedmetadata", onReady, { once: true });
    dom.video.addEventListener("canplay", onReady, { once: true });
    dom.video.addEventListener("error", onError, { once: true });
    wState.nativeTimer = setTimeout(() => finish(false), timeoutMs);
    dom.video.src = streamUrl;
  }

  async function fetchScheduleDetailsAndAttachments() {
    const { batchId, hexSubjectId, subjectId, lectureId } = wState;
    if (!batchId || !lectureId) {
      wState.attachmentsLoaded = true;
      renderResourceBody();
      return;
    }

    const sub = hexSubjectId || subjectId;
    try {
      const res = await fetchWithApiFallback(
        `/v1/batches/${encodeURIComponent(batchId)}/subject/${encodeURIComponent(sub)}/schedule/${encodeURIComponent(lectureId)}/schedule-details`,
      );
      const json = await res.json();
      const data = json?.data || {};

      const resolvedTitle = data.topic || data.videoDetails?.name || "";
      if (resolvedTitle && (!wState.title || wState.title === "Lecture Video")) {
        setLectureTitle(resolvedTitle);
      }

      const list = [];
      const seen = new Set();
      const pushAtt = (title, url, groupLabel, subtitle) => {
        const clean = String(url || "").trim();
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        list.push({ title: title || "Class Notes", url: clean, groupLabel, subtitle });
      };

      for (const hw of data.homeworkIds || []) {
        const groupLabel = /dpp/i.test(hw.note || hw.topic || "") ? "DPP" : "NOTES";
        const subtitle = hw.note || (groupLabel === "DPP" ? "Daily Practice Problems" : "Class Notes");
        for (const a of hw.attachmentIds || []) {
          const rawUrl =
            a.url ||
            a.download_url ||
            a.fileUrl ||
            (a.key ? `${a.baseUrl || "https://static.pw.live/"}${a.key}` : "");
          const directUrl = toDirectStaticPwUrl(rawUrl);
          const name = (a.name || hw.topic || "Class Notes").replace(/\.pdf$/i, "");
          pushAtt(name, directUrl, groupLabel, subtitle);
        }
      }

      for (const a of data.attachmentIds || []) {
        const rawUrl =
          a.url ||
          a.download_url ||
          a.fileUrl ||
          (a.key ? `${a.baseUrl || "https://static.pw.live/"}${a.key}` : "");
        const directUrl = toDirectStaticPwUrl(rawUrl);
        const name = (a.name || data.topic || "Class Notes").replace(/\.pdf$/i, "");
        pushAtt(name, directUrl, "NOTES", "Class Notes");
      }

      wState.attachments = list;
      wState.timeline = Array.isArray(data.timeline) ? data.timeline : [];
      wState.attachmentsLoaded = true;
      wState.attachmentsError = "";
    } catch (err) {
      wState.attachmentsLoaded = true;
      wState.attachmentsError = err?.message || "Failed to load attachments";
    }
    renderResourceBody();
  }

  async function fetchLectureSlides() {
    const { batchId, hexSubjectId, subjectId, lectureId } = wState;
    if (!batchId || !lectureId) {
      wState.slidesLoaded = true;
      renderResourceBody();
      return;
    }

    const sub = hexSubjectId || subjectId;
    const endpoint = `/v1/batches/${encodeURIComponent(batchId)}/subject/${encodeURIComponent(sub)}/schedule/${encodeURIComponent(lectureId)}/slides`;

    try {
      const res = await fetchWithApiFallback(endpoint);
      const json = await res.json();
      const data = json?.data || {};
      const rawSlides = Array.isArray(data.slides) ? data.slides : [];

      const parsedSlides = rawSlides
        .map((s, i) => {
          const imgObj = s?.img || {};
          const fullUrl =
            imgObj.baseUrl && imgObj.key
              ? `${imgObj.baseUrl}${imgObj.key}`
              : s?.imageUrl && /^https?:\/\//i.test(s.imageUrl)
                ? s.imageUrl
                : "";
          const seconds = parseTimestampToSeconds(s?.timeStamp);
          return {
            id: s?._id || `slide-${i}`,
            serialNumber: Number(s?.serialNumber) || i + 1,
            name: s?.name || `Slide ${i + 1}`,
            imgUrl: fullUrl,
            seconds,
          };
        })
        .filter((s) => s.imgUrl || s.seconds !== null)
        .sort((a, b) => a.serialNumber - b.serialNumber);

      wState.slides = parsedSlides;
      if (wState.timeline.length === 0 && Array.isArray(data.timeline) && data.timeline.length > 0) {
        wState.timeline = data.timeline;
      }
      wState.slidesLoaded = true;
      wState.slidesError = "";
    } catch (err) {
      wState.slidesLoaded = true;
      wState.slidesError = err?.message || "Failed to load slides";
    }
    renderResourceBody();
  }

  function updatePlayPauseIcon() {
    if (!dom.playPauseIcon) return;
    dom.playPauseIcon.innerHTML = dom.video.paused
      ? '<polygon points="6 4 20 12 6 20 6 4"></polygon>'
      : '<rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect>';
  }

  function updateVolumeIcon() {
    if (!dom.volumeIcon) return;
    const muted = dom.video.muted || dom.video.volume === 0;
    dom.volumeIcon.innerHTML = muted
      ? '<path d="M11 5L6 9H2v6h4l5 4V5z"></path><line x1="23" y1="9" x2="17" y2="15" stroke="currentColor" stroke-width="2" stroke-linecap="round"></line><line x1="17" y1="9" x2="23" y2="15" stroke="currentColor" stroke-width="2" stroke-linecap="round"></line>'
      : '<path d="M11 5L6 9H2v6h4l5 4V5z"></path><path d="M15.54 8.46a5 5 0 0 1 0 7.07" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path>';
  }

  function scheduleHideStageChrome() {
    clearTimeout(wState.controlsHideTimer);
    dom.playerStage.classList.remove("controls-hidden");
    if (!dom.video.paused && !wState.isLocked && dom.settingsMenuBackdrop.style.display === "none") {
      wState.controlsHideTimer = setTimeout(() => {
        dom.playerStage.classList.add("controls-hidden");
      }, 3500);
    }
  }

  function toggleAudioMode(forceVal = null) {
    wState.audioMode = forceVal !== null ? Boolean(forceVal) : !wState.audioMode;
    dom.video.classList.toggle("is-audio-hidden", wState.audioMode);
    dom.audioModeOverlay.style.display = wState.audioMode ? "flex" : "none";
    dom.audioModeBtn.classList.toggle("is-active", wState.audioMode);
    showToast(wState.audioMode ? "Audio Mode On" : "Audio Mode Off");
    if (dom.settingsMenuBackdrop.style.display === "flex") renderSettingsMenu();
  }

  function toggleScreenLock() {
    wState.isLocked = !wState.isLocked;
    dom.playerStage.classList.toggle("is-locked", wState.isLocked);
    dom.screenLockBtn.classList.toggle("is-locked", wState.isLocked);
    dom.lockIconSvg.innerHTML = wState.isLocked
      ? '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path>'
      : '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 9.9-1"></path>';
    if (wState.isLocked) {
      closeSettingsMenu();
      dom.moreMenuPopover.style.display = "none";
      showToast("Screen Locked");
    } else {
      scheduleHideStageChrome();
      showToast("Screen Unlocked");
    }
  }

  function setSleepTimer(minutes) {
    clearInterval(wState.sleepIntervalId);
    wState.sleepIntervalId = null;
    wState.sleepMinutes = minutes;
    wState.sleepEndsAt = 0;

    if (minutes === 0) {
      dom.sleepBadgeText.style.display = "none";
      dom.sleepBadgeText.textContent = "";
      dom.settingsBtn?.classList.remove("is-active");
      showToast("Sleep Timer Off");
      return;
    }
    if (minutes === -1) {
      dom.sleepBadgeText.style.display = "inline";
      dom.sleepBadgeText.textContent = "Sleep: End of lecture";
      dom.settingsBtn?.classList.add("is-active");
      showToast("Sleep timer set for end of lecture");
      return;
    }

    wState.sleepEndsAt = Date.now() + minutes * 60 * 1000;
    dom.settingsBtn?.classList.add("is-active");
    const tick = () => {
      const remainingSec = Math.ceil((wState.sleepEndsAt - Date.now()) / 1000);
      if (remainingSec <= 0) {
        clearInterval(wState.sleepIntervalId);
        wState.sleepIntervalId = null;
        wState.sleepMinutes = 0;
        wState.sleepEndsAt = 0;
        dom.sleepBadgeText.style.display = "none";
        dom.settingsBtn?.classList.remove("is-active");
        dom.video.pause();
        showToast("Sleep timer ended â€” playback paused");
        if (dom.settingsMenuBackdrop.style.display === "flex") renderSettingsMenu();
        return;
      }
      dom.sleepBadgeText.style.display = "inline";
      dom.sleepBadgeText.textContent = `Sleep ${formatSeconds(remainingSec)}`;
      const liveVal = dom.settingsMenuCard?.querySelector("[data-sleep-live-label]");
      if (liveVal) liveVal.textContent = formatSeconds(remainingSec);
    };
    tick();
    wState.sleepIntervalId = setInterval(tick, 1000);
    showToast(`Sleep timer set for ${minutes} min`);
  }

  function getSpeedLabel() {
    const match = SPEED_OPTIONS.find((s) => s.value === wState.speed);
    return match ? match.label : `${wState.speed}x`;
  }

  function getQualityLabel() {
    const q = wState.qualityMode;
    if (!q || q.selectedValue === "-1") return "Auto";
    const found = q.entries.find((e) => e.value === q.selectedValue);
    return found ? found.label : "Auto";
  }

  function getSleepLabel() {
    if (wState.sleepMinutes === 0) return "Off";
    if (wState.sleepMinutes === -1) return "End";
    if (wState.sleepEndsAt > Date.now()) {
      return formatSeconds(Math.ceil((wState.sleepEndsAt - Date.now()) / 1000));
    }
    return `${wState.sleepMinutes}m`;
  }

  function applyQuality(val) {
    wState.qualityMode.selectedValue = String(val);
    const num = Number(val);
    if (wState.hlsInstance) {
      wState.hlsInstance.currentLevel = num === -1 ? -1 : num;
    } else if (wState.shakaInstance) {
      if (num === -1) {
        wState.shakaInstance.configure({ abr: { enabled: true } });
      } else {
        const tracks = wState.shakaInstance
          .getVariantTracks()
          .filter((t) => Number(t.height) === num)
          .sort((a, b) => b.bandwidth - a.bandwidth);
        if (tracks[0]) {
          wState.shakaInstance.configure({ abr: { enabled: false } });
          wState.shakaInstance.selectVariantTrack(tracks[0], true);
        }
      }
    }
    showToast(`Quality: ${getQualityLabel()}`);
    wState.settingsView = "root";
    renderSettingsMenu();
  }

  function openSettingsMenu() {
    wState.settingsView = "root";
    renderSettingsMenu();
    dom.settingsMenuBackdrop.style.display = "flex";
    dom.moreMenuPopover.style.display = "none";
  }

  function closeSettingsMenu() {
    dom.settingsMenuBackdrop.style.display = "none";
  }

  function getServerLabel() {
    if (wState.serverMode === "auto") return "Auto";
    if (wState.serverMode === "url1") return "Priority 1 (Sign)";
    if (wState.serverMode === "fallback") return "Fallback";
    const idx = Number(wState.serverMode);
    return Number.isFinite(idx) && idx >= 0 && idx < STREAM_WORKERS.length
      ? `Server ${idx + 1}`
      : "Auto";
  }

  function renderSettingsMenu() {
    const chevron =
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="9 18 15 12 9 6"></polyline></svg>';
    const backArrow =
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>';

    if (wState.settingsView === "root") {
      dom.settingsMenuCard.innerHTML = `
        <button type="button" class="settings-row" data-settings-nav="speed">
          <span>Speed</span>
          <span class="settings-row-value ${wState.speed !== 1 ? "is-active" : ""}">${escapeHtml(getSpeedLabel())} ${chevron}</span>
        </button>
        <button type="button" class="settings-row" data-settings-nav="quality">
          <span>Quality</span>
          <span class="settings-row-value ${wState.qualityMode.selectedValue !== "-1" ? "is-active" : ""}">${escapeHtml(getQualityLabel())} ${chevron}</span>
        </button>
        <button type="button" class="settings-row" data-settings-nav="server">
          <span>Stream Server</span>
          <span class="settings-row-value ${wState.serverMode !== "auto" ? "is-active" : ""}">${escapeHtml(getServerLabel())} ${chevron}</span>
        </button>
        <button type="button" class="settings-row" data-settings-action="audio">
          <span>Audio Mode</span>
          <span class="settings-row-value ${wState.audioMode ? "is-active" : ""}">${wState.audioMode ? "On" : "Off"} ${chevron}</span>
        </button>
        <button type="button" class="settings-row" data-settings-nav="sleep">
          <span>Sleep Timer</span>
          <span class="settings-row-value ${wState.sleepMinutes !== 0 ? "is-active" : ""}"><span data-sleep-live-label>${escapeHtml(getSleepLabel())}</span> ${chevron}</span>
        </button>
      `;
      return;
    }

    if (wState.settingsView === "server") {
      const serverOptions = [
        { value: "auto", label: "Auto (Master Workers â†’ CDN Stream)" },
        { value: "url1", label: "Priority 1: Sign Player (URL 1)" },
        ...STREAM_WORKERS.map((w, i) => ({ value: String(i), label: `Master Server ${i + 1} (${w.replace("https://", "")})` })),
        { value: "fallback", label: "Fallback Direct Stream" },
      ];
      dom.settingsMenuCard.innerHTML = `
        <div class="settings-submenu-header">
          <button type="button" class="settings-back-btn" data-settings-nav="root" aria-label="Back">${backArrow}</button>
          <span class="settings-submenu-title">Stream Server</span>
        </div>
        ${serverOptions
          .map(
            (opt) => `
          <button type="button" class="settings-row" data-set-server="${escapeHtml(opt.value)}">
            <span>${escapeHtml(opt.label)}</span>
            <span class="settings-option-check">${wState.serverMode === opt.value ? "âœ“" : ""}</span>
          </button>
        `,
          )
          .join("")}
      `;
      return;
    }

    if (wState.settingsView === "speed") {
      dom.settingsMenuCard.innerHTML = `
        <div class="settings-submenu-header">
          <button type="button" class="settings-back-btn" data-settings-nav="root" aria-label="Back">${backArrow}</button>
          <span class="settings-submenu-title">Playback Speed</span>
        </div>
        ${SPEED_OPTIONS.map(
          (opt) => `
          <button type="button" class="settings-row" data-set-speed="${opt.value}">
            <span>${opt.label}</span>
            <span class="settings-option-check">${wState.speed === opt.value ? "âœ“" : ""}</span>
          </button>
        `,
        ).join("")}
      `;
      return;
    }

    if (wState.settingsView === "quality") {
      const items = [{ value: "-1", label: "Auto" }, ...(wState.qualityMode.entries || [])];
      dom.settingsMenuCard.innerHTML = `
        <div class="settings-submenu-header">
          <button type="button" class="settings-back-btn" data-settings-nav="root" aria-label="Back">${backArrow}</button>
          <span class="settings-submenu-title">Video Quality</span>
        </div>
        ${items
          .map(
            (opt) => `
          <button type="button" class="settings-row" data-set-quality="${escapeHtml(opt.value)}">
            <span>${escapeHtml(opt.label)}</span>
            <span class="settings-option-check">${wState.qualityMode.selectedValue === opt.value ? "âœ“" : ""}</span>
          </button>
        `,
          )
          .join("")}
      `;
      return;
    }

    if (wState.settingsView === "sleep") {
      const isCustomActive =
        wState.sleepMinutes > 0 && !SLEEP_OPTIONS.some((o) => o.value === wState.sleepMinutes);
      dom.settingsMenuCard.innerHTML = `
        <div class="settings-submenu-header">
          <button type="button" class="settings-back-btn" data-settings-nav="root" aria-label="Back">${backArrow}</button>
          <span class="settings-submenu-title">Sleep Timer</span>
        </div>
        ${SLEEP_OPTIONS.map(
          (opt) => `
          <button type="button" class="settings-row" data-set-sleep="${opt.value}">
            <span>${opt.label}</span>
            <span class="settings-option-check">${wState.sleepMinutes === opt.value ? "âœ“" : ""}</span>
          </button>
        `,
        ).join("")}
        <form class="settings-custom-sleep" data-custom-sleep-form>
          <input
            type="number"
            min="1"
            max="300"
            inputmode="numeric"
            placeholder="Custom minutes (1-300)"
            value="${isCustomActive ? wState.sleepMinutes : ""}"
            aria-label="Custom sleep timer minutes"
          />
          <button type="submit" class="watch-btn watch-btn-primary">Set</button>
        </form>
      `;
    }
  }

  function setActiveTab(tab) {
    wState.activeTab = tab;
    const headingMap = { timeline: "Timeline", slides: "Slides", attachments: "Attachments" };
    dom.panelHeading.textContent = headingMap[tab] || "Attachments";

    [
      [dom.tabTimeline, "timeline"],
      [dom.tabSlides, "slides"],
      [dom.tabAttachments, "attachments"],
    ].forEach(([btn, key]) => {
      const isActive = key === tab;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", String(isActive));
    });
    renderResourceBody();
  }

  function seekVideoTo(seconds) {
    if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return;
    dom.video.currentTime = Math.max(0, seconds);
    dom.video.play().catch(() => {});
    showToast(`Jumped to ${formatSeconds(seconds)}`);
  }

  async function downloadAttachmentPdf(url, title) {
    showToast("Downloading PDF...");
    const saved = await downloadPdfToDevice(url, title);
    if (saved) showToast("PDF saved to device");
  }

  function renderAttachmentsTab() {
    if (!wState.attachmentsLoaded) {
      dom.resourceBody.innerHTML = '<div class="skeleton-row"></div><div class="skeleton-row"></div>';
      return;
    }
    if (wState.attachmentsError && wState.attachments.length === 0) {
      dom.resourceBody.innerHTML = `<div class="empty-state-box">${escapeHtml(wState.attachmentsError)}</div>`;
      return;
    }
    if (wState.attachments.length === 0) {
      dom.resourceBody.innerHTML = '<div class="empty-state-box">No notes or attachments available for this lecture.</div>';
      return;
    }

    const grouped = new Map();
    wState.attachments.forEach((att, idx) => {
      const key = att.groupLabel || "NOTES";
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push({ ...att, idx });
    });

    let html = "";
    for (const [groupName, items] of grouped.entries()) {
      html += `<div class="section-label">${escapeHtml(groupName)} (${items.length})</div>`;
      html += `<div class="attachment-list">`;
      for (const att of items) {
        const directOpenUrl = toDirectStaticPwUrl(att.url);
        html += `
          <div class="attachment-card">
            <div class="pdf-icon-box" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                <polyline points="14 2 14 8 20 8"></polyline>
                <line x1="16" y1="13" x2="8" y2="13"></line>
                <line x1="16" y1="17" x2="8" y2="17"></line>
              </svg>
              <span class="pdf-mini-tag">PDF</span>
            </div>
            <div class="attachment-info">
              <div class="attachment-title" title="${escapeHtml(att.title)}">${escapeHtml(att.title)}</div>
              <div class="attachment-sub">${escapeHtml(att.subtitle)}</div>
            </div>
            <div class="attachment-actions">
              <a class="att-icon-btn" href="${escapeHtml(directOpenUrl)}" target="_blank" rel="noopener noreferrer" title="View PDF" aria-label="View PDF">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
                  <circle cx="12" cy="12" r="3"></circle>
                </svg>
              </a>
              <a class="att-icon-btn" href="${escapeHtml(directOpenUrl)}" target="_blank" rel="noopener noreferrer" title="Open in new tab" aria-label="Open in new tab">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
                  <polyline points="15 3 21 3 21 9"></polyline>
                  <line x1="10" y1="14" x2="21" y2="3"></line>
                </svg>
              </a>
              <button class="att-icon-btn" type="button" data-download-att="${att.idx}" title="Download PDF" aria-label="Download PDF">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                  <polyline points="7 10 12 15 17 10"></polyline>
                  <line x1="12" y1="15" x2="12" y2="3"></line>
                </svg>
              </button>
            </div>
          </div>
        `;
      }
      html += `</div>`;
    }
    dom.resourceBody.innerHTML = html;
  }

  function renderSlidesTab() {
    if (!wState.slidesLoaded) {
      dom.resourceBody.innerHTML = '<div class="skeleton-row"></div><div class="skeleton-row"></div>';
      return;
    }
    if (wState.slidesError && wState.slides.length === 0) {
      dom.resourceBody.innerHTML = `<div class="empty-state-box">${escapeHtml(wState.slidesError)}</div>`;
      return;
    }
    if (wState.slides.length === 0) {
      dom.resourceBody.innerHTML = '<div class="empty-state-box">No board slides available for this lecture.</div>';
      return;
    }

    dom.resourceBody.innerHTML = `
      <div class="slides-toolbar">
        <div class="section-label" style="margin:0;">SLIDES (${wState.slides.length})</div>
      </div>
      <div class="slides-grid">
        ${wState.slides
          .map(
            (slide, idx) => `
            <article class="slide-card ${wState.currentSlideIdx === idx ? "is-current" : ""}" data-slide-card="${idx}">
              <button type="button" class="slide-thumb-btn" data-open-slide="${idx}" aria-label="Open slide ${slide.serialNumber}">
                ${
                  slide.imgUrl
                    ? `<img src="${escapeHtml(slide.imgUrl)}" alt="Slide ${slide.serialNumber}" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`
                    : `<div class="slide-thumb-fallback">Slide ${slide.serialNumber}</div>`
                }
              </button>
              <div class="slide-footer">
                <span class="slide-index">Slide ${slide.serialNumber}</span>
                ${
                  slide.seconds !== null
                    ? `<button type="button" class="slide-seek-btn" data-seek-sec="${slide.seconds}">${formatSeconds(slide.seconds)}</button>`
                    : ""
                }
              </div>
            </article>
          `,
          )
          .join("")}
      </div>
    `;
  }

  function renderTimelineTab() {
    if (!wState.attachmentsLoaded && !wState.slidesLoaded) {
      dom.resourceBody.innerHTML = '<div class="skeleton-row"></div><div class="skeleton-row"></div>';
      return;
    }

    const rawTopics = wState.timeline || [];
    if (rawTopics.length > 0) {
      dom.resourceBody.innerHTML = `
        <div class="section-label">TIMELINE (${rawTopics.length})</div>
        <div class="timeline-list">
          ${rawTopics
            .map((item, idx) => {
              const label = item.topic || item.title || item.name || `Topic ${idx + 1}`;
              const sec = parseTimestampToSeconds(item.time ?? item.timeStamp ?? item.startTime);
              return `
                <button type="button" class="timeline-item" ${sec !== null ? `data-seek-sec="${sec}"` : ""}>
                  <span class="timeline-title">${escapeHtml(label)}</span>
                  ${sec !== null ? `<span class="timeline-time">${formatSeconds(sec)}</span>` : ""}
                </button>
              `;
            })
            .join("")}
        </div>
      `;
      return;
    }

    const slideMarkers = wState.slides.filter((s) => s.seconds !== null);
    if (slideMarkers.length > 0) {
      dom.resourceBody.innerHTML = `
        <div class="section-label">SLIDE TIMELINE (${slideMarkers.length})</div>
        <div class="timeline-list">
          ${slideMarkers
            .map(
              (s) => `
            <button type="button" class="timeline-item" data-seek-sec="${s.seconds}">
              <span class="timeline-title">Slide ${s.serialNumber}</span>
              <span class="timeline-time">${formatSeconds(s.seconds)}</span>
            </button>
          `,
            )
            .join("")}
        </div>
      `;
      return;
    }

    dom.resourceBody.innerHTML = '<div class="empty-state-box">No timeline timestamps available for this lecture.</div>';
  }

  function renderResourceBody() {
    if (wState.activeTab === "slides") renderSlidesTab();
    else if (wState.activeTab === "timeline") renderTimelineTab();
    else renderAttachmentsTab();
  }

  function syncActiveSlideHighlight(currentSec) {
    if (!wState.slides.length) return;
    let activeIdx = -1;
    for (let i = 0; i < wState.slides.length; i++) {
      const s = wState.slides[i];
      if (s.seconds !== null && currentSec >= s.seconds) activeIdx = i;
    }
    if (activeIdx !== wState.currentSlideIdx) {
      wState.currentSlideIdx = activeIdx;
      if (wState.activeTab === "slides") {
        document.querySelectorAll("[data-slide-card]").forEach((card) => {
          card.classList.toggle("is-current", Number(card.dataset.slideCard) === activeIdx);
        });
      }
    }
  }

  function openSlideLightbox(idx) {
    if (!wState.slides.length) return;
    wState.lightboxIdx = Math.max(0, Math.min(idx, wState.slides.length - 1));
    const slide = wState.slides[wState.lightboxIdx];
    dom.lightboxImg.src = slide.imgUrl || "";
    dom.lightboxMeta.textContent = `Slide ${slide.serialNumber} / ${wState.slides.length}${slide.seconds !== null ? ` Â· ${formatSeconds(slide.seconds)}` : ""}`;
    dom.lightboxDownloadBtn.setAttribute("href", slide.imgUrl || "#");
    dom.lightboxJumpBtn.style.display = slide.seconds !== null ? "inline-flex" : "none";
    dom.slideLightbox.style.display = "flex";
  }

  function closeSlideLightbox() {
    dom.slideLightbox.style.display = "none";
  }

  function startLecturePlayback(resetCooldowns = false, resumeAtSec = -1) {
    if (resetCooldowns) {
      streamWorkerCooldownUntil.fill(0);
      state.bunnyWorkerCooldownUntil = new Array(BUNNY_CDN_WORKERS.length).fill(0);
      state.bunnyWorkerIndex = 0;
      state.proxyCooldownUntil = new Array(STREAM_PROXY_HOSTS.length).fill(0);
    }
    wState.lastApiError = "";
    const steps = [];
    const preferFallbackOnly = wState.serverMode === "fallback";
    const specificServerIdx =
      Number.isInteger(Number(wState.serverMode)) &&
      Number(wState.serverMode) >= 0 &&
      Number(wState.serverMode) < STREAM_WORKERS.length
        ? Number(wState.serverMode)
        : -1;

    // Explicit server selection by user from Settings menu
    if (specificServerIdx >= 0 && (wState.cachedStreamUrl || wState.fallbackUrl)) {
      const targetStream = wState.cachedStreamUrl || wState.fallbackUrl;
      steps.push({
        engine: "hls-proxy",
        url: targetStream,
        copyUrl: targetStream,
        proxyIndex: specificServerIdx,
        resumeTime: resumeAtSec,
      });
      const workerUrl = buildStreamWorkerProxyHlsUrl(targetStream, specificServerIdx);
      steps.push({
        engine: "hls-worker",
        url: workerUrl,
        copyUrl: workerUrl,
        resumeTime: resumeAtSec,
        lockWorker: true,
        workerIndex: specificServerIdx,
      });
    }

    // PRIORITY 1: Sign player (API 1: /url1/stream)
    if (!preferFallbackOnly && wState.batchId && wState.lectureId) {
      steps.push({
        engine: "stream-url1-api",
        batchId: wState.batchId,
        subjectId: wState.hexSubjectId || wState.subjectId,
        lectureId: wState.lectureId,
        targetWorkerIndex: specificServerIdx,
      });
    }

    if (wState.fallbackUrl && isBunnyOrTestwaveUrl(wState.fallbackUrl)) {
      steps.push(...buildBunnyPlaybackSteps(wState.fallbackUrl));
    }
    if (wState.fallbackUrl && !isBunnyOrTestwaveUrl(wState.fallbackUrl)) {
      steps.push(...buildWatchGenericSteps(wState.fallbackUrl));
    }
    wState.steps = steps;
    if (steps.length === 0) {
      showStageError("Missing lecture parameters (?batchId=...&subjectId=...&lectureId=...).");
      return;
    }
    runWatchStep(0);
  }

  function bindWatchEvents() {
    dom.backBtn.addEventListener("click", () => {
      if (wState.returnHash) {
        window.location.href = `./index.html${wState.returnHash}`;
      } else if (window.history.length > 1 && document.referrer.includes(window.location.host)) {
        window.history.back();
      } else {
        window.location.href = "./index.html";
      }
    });

    dom.moreMenuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dom.moreMenuPopover.style.display = dom.moreMenuPopover.style.display === "block" ? "none" : "block";
    });

    document.addEventListener("click", (e) => {
      if (!dom.moreMenuPopover.contains(e.target) && e.target !== dom.moreMenuBtn) {
        dom.moreMenuPopover.style.display = "none";
      }
    });

    dom.copyStreamUrlBtn.addEventListener("click", async () => {
      dom.moreMenuPopover.style.display = "none";
      const url = toPlayableWorkerCopyUrl(wState.activeCopyUrl || wState.activeStreamUrl);
      if (!url) {
        showToast("No active stream URL yet");
        return;
      }
      const ok = await copyTextToClipboard(url);
      showToast(ok ? "Copied worker stream URL" : "Copy failed");
    });

    dom.toggleFitBtn.addEventListener("click", () => {
      dom.moreMenuPopover.style.display = "none";
      wState.isFillZoom = !wState.isFillZoom;
      dom.video.style.objectFit = wState.isFillZoom ? "cover" : "contain";
      dom.toggleFitLabel.textContent = wState.isFillZoom ? "Fit to Screen" : "Zoom to Fill";
      showToast(wState.isFillZoom ? "Zoomed to Fill" : "Fit to Screen");
    });

    dom.reloadStreamBtn.addEventListener("click", () => {
      dom.moreMenuPopover.style.display = "none";
      startLecturePlayback(true);
    });

    dom.screenLockBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleScreenLock();
    });

    dom.playerStage.addEventListener("mousemove", scheduleHideStageChrome);
    dom.video.addEventListener("click", () => {
      if (wState.isLocked) {
        showToast("Screen locked â€” tap lock icon to unlock");
        return;
      }
      if (dom.video.paused) dom.video.play().catch(() => {});
      else dom.video.pause();
      scheduleHideStageChrome();
    });

    dom.playPauseBtn.addEventListener("click", () => {
      if (wState.isLocked) return;
      if (dom.video.paused) dom.video.play().catch(() => {});
      else dom.video.pause();
    });

    dom.rewindBtn.addEventListener("click", () => {
      if (wState.isLocked) return;
      dom.video.currentTime = Math.max(0, (dom.video.currentTime || 0) - 10);
    });

    dom.forwardBtn.addEventListener("click", () => {
      if (wState.isLocked) return;
      const max = Number.isFinite(dom.video.duration) ? dom.video.duration : Infinity;
      dom.video.currentTime = Math.min(max, (dom.video.currentTime || 0) + 10);
    });

    dom.muteBtn.addEventListener("click", () => {
      dom.video.muted = !dom.video.muted;
      dom.volumeSlider.value = dom.video.muted ? "0" : String(dom.video.volume);
      updateVolumeIcon();
    });

    dom.volumeSlider.addEventListener("input", () => {
      const vol = Number(dom.volumeSlider.value);
      dom.video.volume = vol;
      dom.video.muted = vol === 0;
      updateVolumeIcon();
    });

    dom.audioModeBtn.addEventListener("click", () => toggleAudioMode());
    dom.settingsBtn.addEventListener("click", () => {
      if (dom.settingsMenuBackdrop.style.display === "flex") closeSettingsMenu();
      else openSettingsMenu();
    });

    dom.pipBtn.addEventListener("click", async () => {
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else if (document.pictureInPictureEnabled && dom.video.requestPictureInPicture) {
          await dom.video.requestPictureInPicture();
        } else {
          showToast("Picture-in-Picture not supported");
        }
      } catch {
        showToast("Play video first for PiP");
      }
    });

    dom.fullscreenBtn.addEventListener("click", async () => {
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen();
        } else if (dom.playerStage.requestFullscreen) {
          await dom.playerStage.requestFullscreen();
        } else if (dom.video.webkitEnterFullscreen) {
          dom.video.webkitEnterFullscreen();
        }
      } catch {
        showToast("Fullscreen unavailable");
      }
    });

    document.addEventListener("fullscreenchange", () => {
      dom.playerStage.classList.toggle("is-fullscreen", Boolean(document.fullscreenElement));
    });

    dom.settingsMenuBackdrop.addEventListener("click", (e) => {
      if (e.target === dom.settingsMenuBackdrop) closeSettingsMenu();
    });

    dom.settingsMenuCard.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      if (btn.dataset.settingsNav) {
        wState.settingsView = btn.dataset.settingsNav;
        renderSettingsMenu();
        return;
      }
      if (btn.dataset.settingsAction === "audio") {
        toggleAudioMode();
        return;
      }
      if (btn.dataset.setSpeed !== undefined) {
        wState.speed = Number(btn.dataset.setSpeed) || 1;
        dom.video.playbackRate = wState.speed;
        showToast(`Speed: ${getSpeedLabel()}`);
        wState.settingsView = "root";
        renderSettingsMenu();
        return;
      }
      if (btn.dataset.setQuality !== undefined) {
        applyQuality(btn.dataset.setQuality);
        return;
      }
      if (btn.dataset.setServer !== undefined) {
        const nextMode = String(btn.dataset.setServer || "auto");
        wState.serverMode = nextMode;
        const curSec =
          Number.isFinite(dom.video.currentTime) && dom.video.currentTime > 1
            ? dom.video.currentTime
            : -1;
        closeSettingsMenu();
        showToast(`Stream Server: ${getServerLabel()}`);
        startLecturePlayback(true, curSec);
        return;
      }
      if (btn.dataset.setSleep !== undefined) {
        setSleepTimer(Number(btn.dataset.setSleep));
        wState.settingsView = "root";
        renderSettingsMenu();
      }
    });

    dom.settingsMenuCard.addEventListener("submit", (e) => {
      const form = e.target.closest("[data-custom-sleep-form]");
      if (!form) return;
      e.preventDefault();
      const input = form.querySelector("input");
      const mins = Math.floor(Number(input?.value || 0));
      if (!Number.isFinite(mins) || mins < 1 || mins > 300) {
        showToast("Enter minutes between 1 and 300");
        return;
      }
      setSleepTimer(mins);
      wState.settingsView = "root";
      renderSettingsMenu();
    });

    let isScrubbing = false;
    const scrubToClientX = (clientX) => {
      const rect = dom.seekTrack.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      if (Number.isFinite(dom.video.duration) && dom.video.duration > 0) {
        dom.video.currentTime = pct * dom.video.duration;
      }
      dom.seekPlayed.style.width = `${pct * 100}%`;
      dom.seekThumb.style.left = `${pct * 100}%`;
    };

    dom.seekTrack.addEventListener("pointerdown", (e) => {
      if (wState.isLocked) return;
      isScrubbing = true;
      dom.seekTrack.setPointerCapture?.(e.pointerId);
      scrubToClientX(e.clientX);
    });
    dom.seekTrack.addEventListener("pointermove", (e) => {
      if (isScrubbing) scrubToClientX(e.clientX);
    });
    const endScrub = () => {
      isScrubbing = false;
    };
    dom.seekTrack.addEventListener("pointerup", endScrub);
    dom.seekTrack.addEventListener("pointercancel", endScrub);

    dom.video.addEventListener("play", () => {
      updatePlayPauseIcon();
      scheduleHideStageChrome();
    });
    dom.video.addEventListener("pause", () => {
      updatePlayPauseIcon();
      dom.playerStage.classList.remove("controls-hidden");
    });
    dom.video.addEventListener("ended", () => {
      updatePlayPauseIcon();
      if (wState.sleepMinutes === -1) setSleepTimer(0);
    });
    dom.video.addEventListener("timeupdate", () => {
      const cur = dom.video.currentTime || 0;
      const dur = Number.isFinite(dom.video.duration) && dom.video.duration > 0 ? dom.video.duration : 0;
      dom.currentTimeLabel.textContent = formatSeconds(cur);
      if (dur > 0) {
        dom.durationLabel.textContent = formatSeconds(dur);
        if (!isScrubbing) {
          const pct = Math.max(0, Math.min(100, (cur / dur) * 100));
          dom.seekPlayed.style.width = `${pct}%`;
          dom.seekThumb.style.left = `${pct}%`;
          dom.seekTrack.setAttribute("aria-valuenow", String(Math.round(pct)));
        }
      }
      syncActiveSlideHighlight(cur);
      const now = Date.now();
      if (cur > 5 && now - wState.lastSavedProgressAt >= 5000) {
        wState.lastSavedProgressAt = now;
        saveWatchProgress(cur, dur);
      }
    });
    dom.video.addEventListener("progress", () => {
      const dur = dom.video.duration;
      if (!Number.isFinite(dur) || dur <= 0 || dom.video.buffered.length === 0) return;
      const end = dom.video.buffered.end(dom.video.buffered.length - 1);
      dom.seekBuffered.style.width = `${Math.min(100, (end / dur) * 100)}%`;
    });

    dom.retryStreamBtn.addEventListener("click", () => startLecturePlayback(true));
    dom.copyErrorUrlBtn.addEventListener("click", async () => {
      const url = dom.copyErrorUrlBtn.dataset.url || "";
      if (!url) return;
      const ok = await copyTextToClipboard(url);
      showToast(ok ? "Copied stream URL" : "Copy failed");
    });

    [dom.tabTimeline, dom.tabSlides, dom.tabAttachments].forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => setActiveTab(tabBtn.dataset.tab));
    });

    dom.closePanelBtn.addEventListener("click", () => {
      dom.resourcePanel.classList.add("is-collapsed");
      dom.panelRestoreBar.classList.add("is-visible");
    });
    dom.restorePanelBtn.addEventListener("click", () => {
      dom.resourcePanel.classList.remove("is-collapsed");
      dom.panelRestoreBar.classList.remove("is-visible");
    });

    dom.resourceBody.addEventListener("click", (e) => {
      const seekBtn = e.target.closest("[data-seek-sec]");
      if (seekBtn) {
        seekVideoTo(Number(seekBtn.dataset.seekSec));
        return;
      }
      const slideBtn = e.target.closest("[data-open-slide]");
      if (slideBtn) {
        openSlideLightbox(Number(slideBtn.dataset.openSlide));
        return;
      }
      const dlBtn = e.target.closest("[data-download-att]");
      if (dlBtn) {
        const att = wState.attachments[Number(dlBtn.dataset.downloadAtt)];
        if (att) downloadAttachmentPdf(att.url, att.title);
      }
    });

    dom.lightboxCloseBtn.addEventListener("click", closeSlideLightbox);
    dom.slideLightbox.addEventListener("click", (e) => {
      if (e.target === dom.slideLightbox) closeSlideLightbox();
    });
    dom.lightboxPrevBtn.addEventListener("click", () => openSlideLightbox(wState.lightboxIdx - 1));
    dom.lightboxNextBtn.addEventListener("click", () => openSlideLightbox(wState.lightboxIdx + 1));
    dom.lightboxJumpBtn.addEventListener("click", () => {
      const slide = wState.slides[wState.lightboxIdx];
      if (slide && slide.seconds !== null) {
        closeSlideLightbox();
        seekVideoTo(slide.seconds);
      }
    });

    document.addEventListener("keydown", (e) => {
      if (dom.slideLightbox.style.display === "flex") {
        if (e.key === "Escape") closeSlideLightbox();
        if (e.key === "ArrowLeft") openSlideLightbox(wState.lightboxIdx - 1);
        if (e.key === "ArrowRight") openSlideLightbox(wState.lightboxIdx + 1);
        return;
      }
      if (e.key === "Escape") {
        closeSettingsMenu();
        dom.moreMenuPopover.style.display = "none";
        return;
      }
      if (wState.isLocked || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) return;
      if (e.code === "Space") {
        e.preventDefault();
        if (dom.video.paused) dom.video.play().catch(() => {});
        else dom.video.pause();
      } else if (e.key === "ArrowLeft") {
        dom.video.currentTime = Math.max(0, (dom.video.currentTime || 0) - 10);
      } else if (e.key === "ArrowRight") {
        dom.video.currentTime = (dom.video.currentTime || 0) + 10;
      } else if (e.key.toLowerCase() === "m") {
        dom.muteBtn.click();
      } else if (e.key.toLowerCase() === "f") {
        dom.fullscreenBtn.click();
      }
    });
  }

  (async () => {
    bindWatchEvents();
    ensureHlsLoaded();

    const params = new URLSearchParams(window.location.search);
    wState.batchId = (params.get("batchId") || "").trim();
    wState.subjectId = (params.get("subjectId") || "").trim();
    wState.lectureId = (params.get("lectureId") || params.get("scheduleId") || "").trim();
    wState.videoId = (params.get("videoId") || "").trim();
    wState.title = (params.get("title") || "Lecture Video").trim();
    wState.durationText = (params.get("duration") || "").trim();
    wState.fallbackUrl = normalizeStreamUrl(params.get("fallbackUrl") || params.get("url") || "");
    wState.returnHash = (params.get("returnHash") || "").trim();

    setLectureTitle(wState.title);
    if (wState.durationText) {
      dom.durationLabel.textContent = wState.durationText;
    }

    const passedHexSub = (params.get("hexSubjectId") || "").trim();
    if (isMongoObjectId(passedHexSub)) {
      wState.hexSubjectId = passedHexSub;
    } else if (isMongoObjectId(wState.subjectId)) {
      wState.hexSubjectId = wState.subjectId;
    } else if (wState.batchId && wState.subjectId) {
      wState.hexSubjectId = await resolveSubjectHexId(wState.batchId, wState.subjectId);
    } else {
      wState.hexSubjectId = wState.subjectId;
    }

    startLecturePlayback(false);
    fetchScheduleDetailsAndAttachments();
    fetchLectureSlides();
  })();
}

function initSessionCountdown() {
  const wrap = document.getElementById("sessionCountdown");
  const label = document.getElementById("sessionCountdownText");
  if (!wrap || !label) return;

  const pad = (n) => String(Math.max(0, Math.floor(n))).padStart(2, "0");

  const renderTick = () => {
    try {
      const isAdmin = localStorage.getItem("learntopper_admin_access") === "1";
      if (isAdmin) {
        label.textContent = "Admin";
        wrap.title = "Admin access active";
        return false;
      }

      const expiry = Number(localStorage.getItem("learntopper_access_until") || 0);
      const remainingMs = expiry - Date.now();

      if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
        localStorage.removeItem("learntopper_access_until");
        localStorage.removeItem("learntopper_session_token");
        label.textContent = "00:00:00";
        const nextPath = "./index.html" + window.location.search + window.location.hash;
        window.location.replace("./key.html?next=" + encodeURIComponent(nextPath));
        return false;
      }

      const totalSec = Math.floor(remainingMs / 1000);
      const hrs = Math.floor(totalSec / 3600);
      const mins = Math.floor((totalSec % 3600) / 60);
      const secs = totalSec % 60;
      label.textContent = `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
      wrap.title = `Access key expires in ${pad(hrs)}h ${pad(mins)}m ${pad(secs)}s`;
      return true;
    } catch {
      return false;
    }
  };

  if (renderTick()) {
    const timerId = setInterval(() => {
      if (!renderTick()) clearInterval(timerId);
    }, 1000);
  }
}

async function logoutAndClearCache() {
  try {
    apiResponseCache.clear();
    inFlightApiGets.clear();
    streamUrlCache.clear();
    inFlightStreamUrlGets.clear();
  } catch {
    // ignore memory cache errors
  }

  try {
    localStorage.clear();
  } catch {
    // ignore storage errors
  }

  try {
    sessionStorage.clear();
  } catch {
    // ignore sessionStorage errors
  }

  try {
    if (typeof indexedDB !== "undefined") {
      await new Promise((resolve) => {
        const req = indexedDB.deleteDatabase(BATCH_IDB_NAME);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
        setTimeout(resolve, 600);
      });
    }
  } catch {
    // ignore IndexedDB errors
  }

  try {
    if ("caches" in window && typeof caches.keys === "function") {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => {})));
    }
  } catch {
    // ignore Cache Storage errors
  }

  window.location.replace("./key.html");
}

window.logoutAndClearCache = logoutAndClearCache;

function initLogoutButton() {
  const btn = document.getElementById("logoutBtn");
  if (!btn) return;
  btn.addEventListener("click", () => {
    btn.disabled = true;
    logoutAndClearCache();
  });
}

// Bootstrap either watch.html or index.html
if (document.getElementById("watchVideo")) {
  initWatchPage();
} else {
  initTheme();
  initSessionCountdown();
  initLogoutButton();
  const initialQuery = new URLSearchParams(window.location.search);
  const directTestId = (initialQuery.get("test_id") || initialQuery.get("testId") || "").trim();
  if (directTestId && !window.location.hash) {
    const directTitle = (initialQuery.get("title") || "").trim();
    const titleSuffix = directTitle ? `?title=${encodeURIComponent(directTitle)}` : "";
    window.location.hash = `#/quiz/${encodeURIComponent(directTestId)}${titleSuffix}`;
  }
  window.addEventListener("hashchange", handleRoute);
  handleRoute();
}
