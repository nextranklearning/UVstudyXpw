/**
 * 100% Pure Static PW Portal Client (Root Entry)
 * Direct browser fetch to https://apipw.cc.cd
 */

const API_BASE = "https://apipw.cc.cd";
const BATCHES_JSON_URL = "https://rarestudy.github.io/rarestudy/batches.json";
const HLS_JS_CDN = "https://cdn.jsdelivr.net/npm/hls.js@1.6.16/dist/hls.min.js";
const SHAKA_CDN = "https://cdn.jsdelivr.net/npm/shaka-player@4.12.6/dist/shaka-player.compiled.js";
const STREAM_PROXY_HOSTS = [
  "https://stream.lrnt1.workers.dev",
  "https://stream.lrnt2.workers.dev",
  "https://stream.lrnt3.workers.dev",
  "https://stream.lrnt4.workers.dev",
];
const BATCH_PAGE_SIZE = 48;
const ENROLLED_STORAGE_KEY = "pw_enrolled_batches";
const BATCH_IDB_NAME = "pw_portal_cache";
const BATCH_IDB_STORE = "kv";
const BATCH_IDB_KEY = "batches_v1";
const BATCH_SOFT_TTL_MS = 15 * 60 * 1000;
const API_CACHE_TTL_MS = 3 * 60 * 1000;

const apiResponseCache = new Map();
const inFlightApiGets = new Map();
let hlsLoadPromise = null;
let shakaLoadPromise = null;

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
  mpdPlayToken: 0,
  currentSpeed: 1,
  activePlayback: null,
  streamProxyIndex: 0,
  proxyVerified: false,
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
  playerDurationText: document.getElementById("playerDurationText"),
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
};

if (el.mainVideoPlayer) {
  el.mainVideoPlayer.setAttribute("controlsList", "nodownload");
  el.mainVideoPlayer.oncontextmenu = () => false;
}

// Utility: Normalize API request with timeout and graceful error handling
async function apiGet(endpoint, timeoutMs = 25000) {
  const url = endpoint.startsWith("http") ? endpoint : `${API_BASE}${endpoint}`;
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
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return await res.json();
  } catch (err) {
    clearTimeout(timer);
    const msg = String(err?.message || "").toLowerCase();
    if (err?.name === "AbortError" || msg.includes("abort") || msg.includes("timeout")) {
      throw new Error("Connection timed out. Please check your network and tap Retry.");
    }
    throw err;
  }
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

// Fetch plain-text or JSON video URL from /url1/get-video-url
async function fetchVideoUrlText(endpoint, timeoutMs = 25000) {
  const url = endpoint.startsWith("http") ? endpoint : `${API_BASE}${endpoint}`;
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
      headers: { accept: "text/plain, application/json, */*" },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);

    const raw = (await res.text()).trim();
    if (!raw) return "";

    if (raw.startsWith("{") || raw.startsWith("[")) {
      try {
        const parsed = JSON.parse(raw);
        return normalizeStreamUrl(
          parsed?.data?.url ||
            parsed?.data?.videoUrl ||
            parsed?.video_url ||
            parsed?.videoUrl ||
            parsed?.url ||
            "",
        );
      } catch {
        return "";
      }
    }

    if (/^https?:\/\//i.test(raw) || raw.startsWith("/stream/") || raw.includes(".cloudfront.net/")) {
      return normalizeStreamUrl(raw);
    }

    return "";
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

// Fetch video_url and optional clearKeys from /url2/video
async function fetchUrl2VideoPayload(batchId, scheduleId, subjectId, timeoutMs = 25000) {
  const params = new URLSearchParams();
  if (batchId) params.set("batchId", batchId);
  if (scheduleId) params.set("scheduleId", scheduleId);
  if (subjectId) params.set("subjectId", subjectId);

  const url = `${API_BASE}/url2/video?${params.toString()}`;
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
      headers: { accept: "application/json, text/plain, */*" },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);

    const data = await res.json();
    const videoUrl = normalizeStreamUrl(
      data?.video_url ||
        data?.videoUrl ||
        data?.url ||
        data?.data?.video_url ||
        data?.data?.url ||
        "",
    );
    const clearKeys =
      data?.clearKeys &&
      typeof data.clearKeys === "object" &&
      Object.keys(data.clearKeys).length > 0
        ? data.clearKeys
        : null;

    if (!videoUrl) throw new Error("Empty video_url from /url2/video");
    return { url: videoUrl, clearKeys };
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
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

function showUnplayableOverlay(streamUrl, reason) {
  if (state.hlsInstance) {
    state.hlsInstance.destroy();
    state.hlsInstance = null;
  }
  if (el.mainVideoPlayer) {
    el.mainVideoPlayer.pause();
    el.mainVideoPlayer.style.display = "none";
  }
  if (el.unplayableReasonText && reason) {
    el.unplayableReasonText.textContent = reason;
  }
  if (el.unplayableUrlInput) {
    el.unplayableUrlInput.value = streamUrl || "";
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
  const hash = window.location.hash.replace(/^#\/?/, "") || "";
  const parts = hash.split("/").filter(Boolean);

  if (parts.length === 0) {
    return { view: "batches", params: {} };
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
              ? `<span class="batch-price-strike">₹${rawFee.toLocaleString("en-IN")}</span>`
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
                    <span class="batch-price-free">₹ FREE</span>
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

    // Primary: /v3/batches/{batchId}/details
    try {
      const detRes = await apiGetCached(`/v3/batches/${batchId}/details`);
      if (detRes?.data?.name) batchName = detRes.data.name;
      if (Array.isArray(detRes?.data?.subjects) && detRes.data.subjects.length > 0) {
        subjects = detRes.data.subjects;
      }
    } catch {
      // ignore and try fallback
    }

    if (token !== state.routeToken) return;

    if (subjects.length === 0) {
      try {
        const subRes = await apiGetCached(`/batches/${batchId}/subject`);
        if (Array.isArray(subRes?.data) && subRes.data.length > 0) {
          subjects = subRes.data;
        }
      } catch {
        // ignore
      }
    }

    if (token !== state.routeToken) return;

    if (subjects.length === 0) {
      el.contentView.innerHTML = `<div class="item-row" style="justify-content:center;padding:3rem;color:var(--text-muted);">No subjects available in this batch.</div>`;
      return;
    }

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
    let res;
    try {
      res = await apiGetCached(
        `/v2/batches/${batchId}/subject/${encodeURIComponent(cleanSubjectId)}/topics?page=1`,
      );
    } catch {
      res = await apiGetCached(
        `/v1/${batchId}/subject/${encodeURIComponent(cleanSubjectId)}/topics?page=1`,
      );
    }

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
            `/v2/batches/${batchId}/subject/${encodeURIComponent(cleanSubjectId)}/topics?page=${p}`,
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
                      ${notes ? `<span>· ${notes} Notes</span>` : ""}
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
            `<button class="tab-btn ${state.currentTab === t.key ? "active" : ""}" type="button" onclick="selectTab('${t.key}', '${batchId}', '${subjectId}', '${encodeURIComponent(topicId)}')">${t.label}</button>`,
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

  await fetchAndRenderContentPage(1);
}

window.selectTab = function (tabKey, batchId, subjectId, encodedTopicId) {
  state.currentTab = tabKey;
  renderTopicContentView(batchId, subjectId, encodedTopicId);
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
    let res;
    try {
      res = await apiGetCached(
        `/v2/batches/${pState.batchId}/subject/${encodeURIComponent(cleanSubjectId)}/contents?page=${page}&contentType=${pState.tab}&tag=${encodeURIComponent(pState.topicId)}`,
      );
    } catch {
      res = await apiGetCached(
        `/v1/${pState.batchId}/subject/${encodeURIComponent(cleanSubjectId)}/contents?page=${page}&contentType=${pState.tab}&tag=${encodeURIComponent(pState.topicId)}`,
      );
    }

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
    const directUrl =
      att.url ||
      att.download_url ||
      att.fileUrl ||
      (att.key ? `${att.baseUrl || "https://static.pw.live/"}${att.key}` : "");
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
                      <button class="note-action-btn" type="button" title="View Document" onclick="openPdfDialog('${encodeURIComponent(att.title)}', '${encodeURIComponent(att.url)}')">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
                      </button>
                      <button class="note-action-btn" type="button" title="Download Document" onclick="downloadDirectPdf('${encodeURIComponent(att.title)}', '${encodeURIComponent(att.url)}')">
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
        <a href="${backHash}" class="btn btn-secondary">← Back</a>
      </div>
      <div class="schedule-hero-card">
        <div class="schedule-hero-main">
          <div class="item-video-thumb schedule-hero-thumb">
            ${thumb ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(title)}" decoding="async" />` : '<div class="card-thumb-placeholder">▶</div>'}
          </div>
          <div class="item-details">
            ${data.subject?.name ? `<span class="badge badge-primary" style="margin-bottom:0.4rem;">${escapeHtml(data.subject.name)}</span>` : ""}
            <h1 class="page-title" style="font-size:1.15rem;">${escapeHtml(title)}</h1>
            <div class="item-meta">
              ${duration ? `<span>${escapeHtml(duration)}</span>` : ""}
              ${dateLabel ? `<span>· ${escapeHtml(dateLabel)}</span>` : ""}
            </div>
          </div>
        </div>
        <div class="schedule-hero-actions">
          <button
            class="btn btn-primary"
            type="button"
            onclick="playVideoDirect('${batchId}', '${escapeHtml(data._id || scheduleId)}', '${encodeURIComponent(title)}', '${escapeHtml(videoDetailsId)}', '${encodeURIComponent(duration)}', '${encodeURIComponent(fallbackUrl)}', '${encodeURIComponent(cleanSubjectId)}')"
          >
            ▶ Watch Lecture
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
                ${thumb ? `<img src="${escapeHtml(thumb)}" alt="${escapeHtml(title)}" loading="lazy" decoding="async" />` : '<div class="card-thumb-placeholder">▶</div>'}
              </div>
              <div class="item-details">
                <div class="item-title">${escapeHtml(title)}</div>
                <div class="item-meta">
                  ${duration ? `<span>${escapeHtml(duration)}</span>` : ""}
                  ${item.startTime ? `<span>· ${formatUploadedDate(item.startTime)}</span>` : ""}
                </div>
              </div>
            </div>
            <div class="item-actions-group">
              <button class="btn btn-primary" type="button" onclick="playVideoDirect('${batchId}', '${lectureId}', '${encodeURIComponent(title)}', '${videoDetailsId}', '${encodeURIComponent(duration)}', '${encodeURIComponent(fallbackUrl)}')">
                ▶ Play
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

  // Notes & DPP Notes
  const cardsHtml = items
    .map((item) => {
      const fallbackTitle = item.topic || item.name || "Class Notes";
      const attachments = [];

      for (const hw of item.homeworkIds || []) {
        for (const a of hw.attachmentIds || []) {
          const directUrl =
            a.url ||
            a.download_url ||
            a.fileUrl ||
            (a.key ? `${a.baseUrl || "https://static.pw.live/"}${a.key}` : "");
          if (directUrl) {
            attachments.push({
              title: cleanNotesTitle(a.name, hw.topic || fallbackTitle),
              url: directUrl,
            });
          }
        }
      }

      for (const a of item.attachmentIds || []) {
        const directUrl =
          a.url ||
          a.download_url ||
          a.fileUrl ||
          (a.key ? `${a.baseUrl || "https://static.pw.live/"}${a.key}` : "");
        if (directUrl) {
          attachments.push({
            title: cleanNotesTitle(a.name, fallbackTitle),
            url: directUrl,
          });
        }
      }

      if (attachments.length === 0 && item.url && /^https?:\/\//i.test(item.url)) {
        attachments.push({ title: fallbackTitle, url: item.url });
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
                  <button class="note-action-btn" type="button" title="View Document" onclick="openPdfDialog('${encodeURIComponent(displayTitle)}', '${encodeURIComponent(pdfUrl)}')">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
                  </button>
                  <button class="note-action-btn" type="button" title="Download Document" onclick="downloadDirectPdf('${encodeURIComponent(displayTitle)}', '${encodeURIComponent(pdfUrl)}')">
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

// Direct Download from Card icon
window.downloadDirectPdf = async function (encodedTitle, encodedUrl) {
  const title = decodeURIComponent(encodedTitle);
  const url = decodeURIComponent(encodedUrl);
  const filename = cleanPdfFilename(title);

  try {
    const res = await fetch(url, { mode: "cors" });
    if (!res.ok) throw new Error("Fetch failed");
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
  } catch {
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
};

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

function convertMpdToM3u8Url(url) {
  if (!url) return "";
  return url.replace(/\.mpd(\?|#|$)/i, ".m3u8$1");
}

function appendQueryToSegment(url, query) {
  if (!url || !query) return url;
  const clean = query.startsWith("?") ? query.slice(1) : query;
  if (!clean || url.includes("Signature=") || url.includes(clean)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}${clean}`;
}

async function destroyActivePlayers() {
  if (state.hlsInstance) {
    try {
      state.hlsInstance.destroy();
    } catch {
      // ignore
    }
    state.hlsInstance = null;
  }
  if (state.shakaInstance) {
    try {
      await state.shakaInstance.destroy();
    } catch {
      // ignore
    }
    state.shakaInstance = null;
  }
  if (el.mainVideoPlayer) {
    el.mainVideoPlayer.pause();
    el.mainVideoPlayer.removeAttribute("src");
    el.mainVideoPlayer.load();
  }
}

async function selectWorkingStreamProxy(targetUrl, startIdx = state.streamProxyIndex || 0) {
  const probeProxy = async (idx, timeoutMs, externalController = null) => {
    const controller = externalController || new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort("timeout");
      } catch {
        controller.abort();
      }
    }, timeoutMs);
    try {
      const res = await fetch(buildStreamProxyUrl(targetUrl, idx), {
        method: "GET",
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        try {
          res.body?.cancel?.().catch(() => {});
        } catch {
          // ignore
        }
        return idx;
      }
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      clearTimeout(timer);
      throw err;
    }
  };

  // Fast path: if a working proxy was already verified this session, check it directly first
  const primaryIdx = startIdx % STREAM_PROXY_HOSTS.length;
  if (state.proxyVerified) {
    try {
      await probeProxy(primaryIdx, 2800);
      state.streamProxyIndex = primaryIdx;
      return primaryIdx;
    } catch {
      state.proxyVerified = false;
    }
  }

  // Parallel race across all stream proxies to pick the fastest working host
  const controllers = STREAM_PROXY_HOSTS.map(() => new AbortController());
  try {
    const winnerIdx = await Promise.any(
      STREAM_PROXY_HOSTS.map((_, i) => {
        const idx = (primaryIdx + i) % STREAM_PROXY_HOSTS.length;
        return probeProxy(idx, 4000, controllers[i]);
      }),
    );
    controllers.forEach((ctrl, i) => {
      const idx = (primaryIdx + i) % STREAM_PROXY_HOSTS.length;
      if (idx !== winnerIdx) {
        try {
          ctrl.abort("winner-found");
        } catch {
          ctrl.abort();
        }
      }
    });
    state.streamProxyIndex = winnerIdx;
    state.proxyVerified = true;
    return winnerIdx;
  } catch {
    return primaryIdx;
  }
}

function playHlsViaStreamProxy(
  hlsUrl,
  baseDirUrl,
  queryString,
  fallbackCopyUrl,
  token,
  onFallbackMpd = null,
  proxyIndex = state.streamProxyIndex || 0,
  triedCount = 1,
  resumeTime = -1,
) {
  if (token !== state.mpdPlayToken) return;
  if (!window.Hls || !window.Hls.isSupported() || !el.mainVideoPlayer) {
    if (typeof onFallbackMpd === "function") {
      onFallbackMpd();
      return;
    }
    showUnplayableOverlay(
      fallbackCopyUrl || hlsUrl,
      "Your browser does not support HLS/MSE playback for this stream. Copy the URL below to play in VLC, MX Player, or 1DM.",
    );
    return;
  }

  let mediaRetries = 0;
  let fallbackTriggered = false;
  const noRetryPolicy = {
    maxTimeToFirstByteMs: 8000,
    maxLoadTimeMs: 12000,
    timeoutRetry: { maxNumRetry: 0, retryDelayMs: 0, maxRetryDelayMs: 0 },
    errorRetry: { maxNumRetry: 0, retryDelayMs: 0, maxRetryDelayMs: 0 },
  };

  const hls = new window.Hls({
    enableSoftwareAES: true,
    capLevelToPlayerSize: false,
    autoStartLoad: true,
    startPosition: resumeTime > 0 ? resumeTime : -1,
    manifestLoadPolicy: { default: noRetryPolicy },
    playlistLoadPolicy: { default: noRetryPolicy },
    keyLoadPolicy: { default: noRetryPolicy },
    fragLoadPolicy: { default: noRetryPolicy },
    xhrSetup(xhr, rawUrl) {
      const unwrapped = unwrapStreamProxyUrl(rawUrl, baseDirUrl);
      let finalUpstream = unwrapped;
      if (unwrapped.includes("get-hls-key")) {
        finalUpstream = appendQueryToSegment(`${baseDirUrl}hls/enc.key`, queryString);
      } else if (
        unwrapped.includes("enc.key") &&
        (!baseDirUrl || !unwrapped.startsWith(baseDirUrl))
      ) {
        finalUpstream = appendQueryToSegment(`${baseDirUrl}hls/enc.key`, queryString);
      } else if (queryString) {
        finalUpstream = appendQueryToSegment(unwrapped, queryString);
      }
      const transportUrl = buildStreamProxyUrl(finalUpstream, proxyIndex);
      if (transportUrl !== rawUrl) {
        xhr.open("GET", transportUrl, true);
      }
    },
  });

  state.hlsInstance = hls;
  el.mainVideoPlayer.style.display = "block";
  hls.loadSource(buildStreamProxyUrl(hlsUrl, proxyIndex));
  hls.attachMedia(el.mainVideoPlayer);

  hls.on(window.Hls.Events.MANIFEST_PARSED, (_event, data) => {
    if (token !== state.mpdPlayToken) return;
    state.streamProxyIndex = proxyIndex;
    if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
    if (el.playerQualitySelect) {
      el.playerQualitySelect.innerHTML = '<option value="-1">Auto</option>';
      if (data.levels && data.levels.length > 0) {
        data.levels.forEach((lvl, idx) => {
          const label = lvl.height ? `${lvl.height}p` : `${Math.round(lvl.bitrate / 1000)}k`;
          const opt = document.createElement("option");
          opt.value = idx;
          opt.textContent = label;
          el.playerQualitySelect.appendChild(opt);
        });
      }
    }
    if (el.mainVideoPlayer) {
      el.mainVideoPlayer.playbackRate = state.currentSpeed || 1;
      el.mainVideoPlayer.play().catch(() => {});
    }
  });

  const switchToNextProxy = () => {
    fallbackTriggered = true;
    const nextIdx = (proxyIndex + 1) % STREAM_PROXY_HOSTS.length;
    const savedPos =
      el.mainVideoPlayer && Number.isFinite(el.mainVideoPlayer.currentTime)
        ? el.mainVideoPlayer.currentTime
        : -1;
    console.warn(
      `HLS proxy ${STREAM_PROXY_HOSTS[proxyIndex]} failed, switching to ${STREAM_PROXY_HOSTS[nextIdx]}`,
    );
    state.streamProxyIndex = nextIdx;
    try {
      hls.destroy();
    } catch {
      // ignore
    }
    if (state.hlsInstance === hls) state.hlsInstance = null;
    playHlsViaStreamProxy(
      hlsUrl,
      baseDirUrl,
      queryString,
      fallbackCopyUrl,
      token,
      onFallbackMpd,
      nextIdx,
      triedCount + 1,
      savedPos,
    );
  };

  hls.on(window.Hls.Events.ERROR, (_event, data) => {
    if (token !== state.mpdPlayToken || fallbackTriggered) return;

    const isNetworkErr = data.type === window.Hls.ErrorTypes.NETWORK_ERROR;
    const httpCode = data?.response?.code;
    const isProxyHttpFailure = isNetworkErr && (httpCode === 0 || httpCode === 429 || httpCode >= 500);

    if (isNetworkErr && (data.fatal || isProxyHttpFailure)) {
      if (triedCount < STREAM_PROXY_HOSTS.length) {
        switchToNextProxy();
        return;
      }
      if (typeof onFallbackMpd === "function") {
        fallbackTriggered = true;
        onFallbackMpd();
        return;
      }
      if (state.activePlayback?.altStreamUrl) {
        fallbackTriggered = true;
        const nextUrl = state.activePlayback.altStreamUrl;
        state.activePlayback.altStreamUrl = "";
        state.activePlayback.clearKeys = null;
        state.activePlayback.streamUrl = nextUrl;
        state.activePlayback.mpdFallbackUrl = /\.mpd(\?|#|$)/i.test(nextUrl) ? nextUrl : "";
        startStreamPlayback();
        return;
      }
      if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
      showUnplayableOverlay(
        fallbackCopyUrl || hlsUrl,
        "Unable to play this proxied stream in the browser. Copy the URL below to open it in VLC, MX Player, or 1DM.",
      );
      return;
    }

    if (data.fatal) {
      if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 1) {
        mediaRetries += 1;
        hls.recoverMediaError();
      } else if (triedCount < STREAM_PROXY_HOSTS.length) {
        switchToNextProxy();
      } else if (typeof onFallbackMpd === "function") {
        fallbackTriggered = true;
        onFallbackMpd();
      } else if (state.activePlayback?.altStreamUrl) {
        fallbackTriggered = true;
        const nextUrl = state.activePlayback.altStreamUrl;
        state.activePlayback.altStreamUrl = "";
        state.activePlayback.clearKeys = null;
        state.activePlayback.streamUrl = nextUrl;
        state.activePlayback.mpdFallbackUrl = /\.mpd(\?|#|$)/i.test(nextUrl) ? nextUrl : "";
        startStreamPlayback();
      } else {
        if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
        showUnplayableOverlay(
          fallbackCopyUrl || hlsUrl,
          "Unable to play this proxied stream in the browser. Copy the URL below to open it in VLC, MX Player, or 1DM.",
        );
      }
    }
  });
}

async function playProxiedMpdStream(
  rawMpdUrl,
  proxyIndex = null,
  triedCount = 1,
  clearKeys = state.activePlayback?.clearKeys || null,
) {
  const token = ++state.mpdPlayToken;
  await destroyActivePlayers();
  if (token !== state.mpdPlayToken) return;

  if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "grid";

  let queryString = "";
  let baseDirUrl = "";
  try {
    const parsed = new URL(rawMpdUrl);
    queryString = parsed.search;
    const base = parsed.origin + parsed.pathname;
    baseDirUrl = base.slice(0, base.lastIndexOf("/") + 1);
  } catch {
    if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
    showUnplayableOverlay(rawMpdUrl, "Invalid stream URL format. Copy the URL below.");
    return;
  }

  if (proxyIndex === null) {
    const [selectedIdx] = await Promise.all([selectWorkingStreamProxy(rawMpdUrl), ensureShakaLoaded()]);
    proxyIndex = selectedIdx;
    if (token !== state.mpdPlayToken) return;
  } else {
    await ensureShakaLoaded();
    if (token !== state.mpdPlayToken) return;
  }

  // Play DASH .mpd directly via Shaka Player + stream-proxy request filter (fallback for .m3u8)
  if (window.shaka && window.shaka.Player && el.mainVideoPlayer) {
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

      if (clearKeys && typeof clearKeys === "object" && Object.keys(clearKeys).length > 0) {
        player.configure({ drm: { clearKeys } });
      }

      player.getNetworkingEngine().registerRequestFilter((_type, request) => {
        request.uris = request.uris.map((rawU) => {
          const unwrapped = unwrapStreamProxyUrl(rawU, baseDirUrl);
          let modified = unwrapped;
          if (unwrapped.includes("get-hls-key")) {
            modified = appendQueryToSegment(`${baseDirUrl}hls/enc.key`, queryString);
          } else if (
            unwrapped.includes("enc.key") &&
            (!baseDirUrl || !unwrapped.startsWith(baseDirUrl))
          ) {
            modified = appendQueryToSegment(`${baseDirUrl}hls/enc.key`, queryString);
          } else if (queryString) {
            modified = appendQueryToSegment(unwrapped, queryString);
          }
          return buildStreamProxyUrl(modified, proxyIndex);
        });
      });

      el.mainVideoPlayer.style.display = "block";
      await player.load(buildStreamProxyUrl(rawMpdUrl, proxyIndex));
      if (token !== state.mpdPlayToken) return;

      state.streamProxyIndex = proxyIndex;
      if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
      if (el.playerQualitySelect) {
        el.playerQualitySelect.innerHTML = '<option value="-1">Auto</option>';
        const seenHeights = new Set();
        player
          .getVariantTracks()
          .filter((t) => t.height)
          .sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth)
          .forEach((t) => {
            if (seenHeights.has(t.height)) return;
            seenHeights.add(t.height);
            const opt = document.createElement("option");
            opt.value = String(t.height);
            opt.textContent = `${t.height}p`;
            el.playerQualitySelect.appendChild(opt);
          });
      }

      el.mainVideoPlayer.playbackRate = state.currentSpeed || 1;
      el.mainVideoPlayer.play().catch(() => {});
      return;
    } catch (shakaErr) {
      console.warn(`Shaka proxied MPD failed on ${STREAM_PROXY_HOSTS[proxyIndex]}:`, shakaErr);
      if (token !== state.mpdPlayToken) return;
      if (state.shakaInstance) {
        try {
          await state.shakaInstance.destroy();
        } catch {
          // ignore
        }
        state.shakaInstance = null;
      }
      if (triedCount < STREAM_PROXY_HOSTS.length) {
        const nextIdx = (proxyIndex + 1) % STREAM_PROXY_HOSTS.length;
        state.streamProxyIndex = nextIdx;
        await playProxiedMpdStream(rawMpdUrl, nextIdx, triedCount + 1, clearKeys);
        return;
      }
    }
  }

  // If primary failed and an alternate stream URL from the other API exists, try it next
  if (state.activePlayback?.altStreamUrl) {
    const nextUrl = state.activePlayback.altStreamUrl;
    state.activePlayback.altStreamUrl = "";
    state.activePlayback.clearKeys = null;
    state.activePlayback.streamUrl = nextUrl;
    state.activePlayback.mpdFallbackUrl = /\.mpd(\?|#|$)/i.test(nextUrl) ? nextUrl : "";
    await startStreamPlayback();
    return;
  }

  if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
  showUnplayableOverlay(
    rawMpdUrl,
    "Unable to play this stream in the browser. Copy the URL below to open it in VLC, MX Player, or 1DM.",
  );
}

// Video Player logic: .m3u8 primary, .mpd fallback (or Shaka ClearKey .mpd directly when clearKeys exist)
async function startStreamPlayback() {
  const streamUrl = state.activePlayback?.streamUrl;
  const mpdFallbackUrl = state.activePlayback?.mpdFallbackUrl || "";
  const clearKeys = state.activePlayback?.clearKeys || null;

  hideUnplayableOverlay();

  if (el.playerQualityContainer) el.playerQualityContainer.style.display = "inline-flex";
  if (el.playerSpeedContainer) el.playerSpeedContainer.style.display = "inline-flex";

  if (!streamUrl) return;

  if (/\.mpd(\?|#|$)/i.test(streamUrl)) {
    if (clearKeys && Object.keys(clearKeys).length > 0) {
      await playProxiedMpdStream(streamUrl, null, 1, clearKeys);
      return;
    }
    const m3u8PrimaryUrl = convertMpdToM3u8Url(streamUrl);
    if (state.activePlayback) {
      state.activePlayback.mpdFallbackUrl = streamUrl;
      state.activePlayback.streamUrl = m3u8PrimaryUrl;
    }
    await startStreamPlayback();
    return;
  }

  state.mpdPlayToken += 1;
  const playToken = state.mpdPlayToken;
  await destroyActivePlayers();
  if (playToken !== state.mpdPlayToken) return;
  if (el.mainVideoPlayer) el.mainVideoPlayer.style.display = "block";

  if (streamUrl.includes(".m3u8")) {
    let queryString = "";
    let baseDirUrl = "";
    try {
      const parsed = new URL(streamUrl);
      queryString = parsed.search;
      const base = parsed.origin + parsed.pathname;
      baseDirUrl = base.slice(0, base.lastIndexOf("/") + 1);
    } catch {
      // ignore URL parse error
    }

    const triggerMpdFallback = mpdFallbackUrl
      ? () => {
          console.warn("Primary .m3u8 playback failed, falling back to .mpd:", mpdFallbackUrl);
          if (state.activePlayback) {
            state.activePlayback.streamUrl = mpdFallbackUrl;
            state.activePlayback.mpdFallbackUrl = "";
          }
          playProxiedMpdStream(mpdFallbackUrl);
        }
      : null;

    if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "grid";
    const [hlsLoaded, workingProxyIdx] = await Promise.all([
      ensureHlsLoaded(),
      selectWorkingStreamProxy(streamUrl),
    ]);
    if (playToken !== state.mpdPlayToken) return;

    if (hlsLoaded && window.Hls && window.Hls.isSupported()) {
      playHlsViaStreamProxy(
        streamUrl,
        baseDirUrl,
        queryString,
        streamUrl,
        playToken,
        triggerMpdFallback,
        workingProxyIdx,
        1,
      );
      return;
    }

    if (el.mainVideoPlayer && el.mainVideoPlayer.canPlayType("application/vnd.apple.mpegurl")) {
      if (playToken !== state.mpdPlayToken) return;
      if (state.activePlayback) {
        state.activePlayback.nativeProxyIndex = workingProxyIdx;
        state.activePlayback.nativeProxyTried = 1;
      }
      el.mainVideoPlayer.src = buildStreamProxyUrl(streamUrl, workingProxyIdx);
      el.mainVideoPlayer.playbackRate = state.currentSpeed || 1;
      el.mainVideoPlayer.play().catch(() => {});
      return;
    }

    if (triggerMpdFallback) {
      triggerMpdFallback();
      return;
    }

    showUnplayableOverlay(
      streamUrl,
      "Your browser does not support HLS playback. Copy the URL below to open it in VLC, MX Player, or 1DM.",
    );
  } else if (el.mainVideoPlayer) {
    if (el.playerQualitySelect) {
      el.playerQualitySelect.innerHTML = '<option value="-1">Original / MP4</option>';
    }
    el.mainVideoPlayer.src = streamUrl;
    el.mainVideoPlayer.playbackRate = state.currentSpeed || 1;
    el.mainVideoPlayer.play().catch(() => {});
  }
}

if (el.mainVideoPlayer) {
  el.mainVideoPlayer.addEventListener("error", () => {
    if (state.activePlayback?.streamUrl && el.mainVideoPlayer.getAttribute("src")) {
      if (/\.m3u8(\?|#|$)/i.test(state.activePlayback.streamUrl)) {
        const tried = state.activePlayback.nativeProxyTried ?? 1;
        const nextIdx = ((state.activePlayback.nativeProxyIndex ?? 0) + 1) % STREAM_PROXY_HOSTS.length;
        if (
          !state.hlsInstance &&
          !state.shakaInstance &&
          tried < STREAM_PROXY_HOSTS.length
        ) {
          state.activePlayback.nativeProxyIndex = nextIdx;
          state.activePlayback.nativeProxyTried = tried + 1;
          state.streamProxyIndex = nextIdx;
          el.mainVideoPlayer.src = buildStreamProxyUrl(state.activePlayback.streamUrl, nextIdx);
          el.mainVideoPlayer.playbackRate = state.currentSpeed || 1;
          el.mainVideoPlayer.play().catch(() => {});
          return;
        }
      }
      const mpdFallbackUrl = state.activePlayback?.mpdFallbackUrl;
      if (mpdFallbackUrl && /\.m3u8(\?|#|$)/i.test(state.activePlayback.streamUrl)) {
        console.warn("Native .m3u8 playback failed, falling back to .mpd:", mpdFallbackUrl);
        state.activePlayback.streamUrl = mpdFallbackUrl;
        state.activePlayback.mpdFallbackUrl = "";
        playProxiedMpdStream(mpdFallbackUrl);
        return;
      }
      if (state.activePlayback?.altStreamUrl) {
        const nextUrl = state.activePlayback.altStreamUrl;
        state.activePlayback.altStreamUrl = "";
        state.activePlayback.clearKeys = null;
        state.activePlayback.streamUrl = nextUrl;
        state.activePlayback.mpdFallbackUrl = /\.mpd(\?|#|$)/i.test(nextUrl) ? nextUrl : "";
        startStreamPlayback();
        return;
      }
      if (el.videoLoadingSpinner) el.videoLoadingSpinner.style.display = "none";
      showUnplayableOverlay(
        state.activePlayback.streamUrl,
        "This video URL could not be played in the browser player. Copy the URL below to open it in an external player.",
      );
    }
  });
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

if (el.playerCopyUrlBtn) {
  el.playerCopyUrlBtn.addEventListener("click", async () => {
    const url = state.activePlayback?.streamUrl || "";
    const ok = await copyTextToClipboard(url);
    if (el.playerCopyUrlLabel) {
      el.playerCopyUrlLabel.textContent = ok ? "Copied!" : "Copy failed";
      setTimeout(() => {
        if (el.playerCopyUrlLabel) el.playerCopyUrlLabel.textContent = "Copy URL";
      }, 2000);
    }
  });
}

window.playVideoDirect = async function (
  batchId,
  lectureId,
  encodedTitle,
  _videoDetailsId = "",
  encodedDuration = "",
  encodedFallbackUrl = "",
  encodedSubjectId = "",
) {
  const title = decodeURIComponent(encodedTitle);
  const duration = decodeURIComponent(encodedDuration || "");
  const fallbackUrl = decodeURIComponent(encodedFallbackUrl || "");
  const subjectId = decodeURIComponent(
    encodedSubjectId || state.contentPagination.subjectId || state.currentRoute?.params?.subjectId || "",
  );

  hideUnplayableOverlay();
  el.videoModalTitle.textContent = title;
  el.videoModal.style.display = "flex";
  el.videoLoadingSpinner.style.display = "grid";

  if (el.mainVideoPlayer) el.mainVideoPlayer.style.display = "none";
  if (el.playerCopyUrlBtn) el.playerCopyUrlBtn.style.display = "none";

  if (el.playerDurationText) {
    el.playerDurationText.textContent = duration ? `Duration: ${duration}` : "";
  }

  let streamUrl = "";
  let altStreamUrl = "";
  let clearKeys = null;

  // Preload hls.js concurrently while fetching both video URL APIs
  ensureHlsLoaded();

  // 1. PRIMARY: Fetch lecture stream URL from BOTH /url1/get-video-url and /url2/video in parallel.
  // If either endpoint errors or returns empty, play whichever one succeeded.
  const url1Endpoint = `/url1/get-video-url?batch_id=${encodeURIComponent(batchId)}&childId=${encodeURIComponent(lectureId)}&subject_id=${encodeURIComponent(subjectId)}`;
  const [url1Res, url2Res] = await Promise.allSettled([
    fetchVideoUrlText(url1Endpoint, 15000),
    fetchUrl2VideoPayload(batchId, lectureId, subjectId, 15000),
  ]);

  const url1Stream =
    url1Res.status === "fulfilled" ? normalizeStreamUrl(url1Res.value) : "";
  const url2Stream =
    url2Res.status === "fulfilled" ? normalizeStreamUrl(url2Res.value?.url) : "";
  const url2ClearKeys =
    url2Res.status === "fulfilled" ? url2Res.value?.clearKeys || null : null;

  if (url1Res.status === "rejected") {
    console.warn("/url1/get-video-url failed:", url1Res.reason);
  }
  if (url2Res.status === "rejected") {
    console.warn("/url2/video failed:", url2Res.reason);
  }

  if (url2ClearKeys && url2Stream) {
    // Prefer /url2/video when ClearKey DRM keys are returned for Shaka playback
    streamUrl = url2Stream;
    clearKeys = url2ClearKeys;
    altStreamUrl = url1Stream && url1Stream !== url2Stream ? url1Stream : "";
  } else if (url1Stream) {
    streamUrl = url1Stream;
    altStreamUrl = url2Stream && url2Stream !== url1Stream ? url2Stream : "";
  } else if (url2Stream) {
    streamUrl = url2Stream;
    clearKeys = url2ClearKeys;
  }

  // 2. FALLBACK: Check schedule-details or lecture item metadata if both APIs failed
  if (!streamUrl) {
    const item = state.contentPagination.items.find(
      (i) =>
        (i._id || i.id) === lectureId ||
        (i.videoDetails?._id || i.videoDetails?.id) === _videoDetailsId,
    );

    const candidateFallback = normalizeStreamUrl(
      fallbackUrl || item?.url || item?.videoDetails?.videoUrl || "",
    );
    if (candidateFallback) {
      streamUrl = candidateFallback;
    } else if (batchId && subjectId && lectureId) {
      try {
        const detRes = await apiGet(
          `/v1/batches/${batchId}/subject/${encodeURIComponent(subjectId)}/schedule/${encodeURIComponent(lectureId)}/schedule-details`,
          15000,
        );
        streamUrl = normalizeStreamUrl(detRes?.data?.url || detRes?.data?.videoDetails?.videoUrl || "");
      } catch {
        // ignore fallback error
      }
    }
  }

  if (!streamUrl) {
    el.videoLoadingSpinner.style.display = "none";
    if (el.playerDurationText) {
      el.playerDurationText.innerHTML = `<span style="color:#ef4444;">Stream URL not available for this lecture.</span>`;
    }
    return;
  }

  const isMpd = /\.mpd(\?|#|$)/i.test(streamUrl);
  const useDirectMpdClearKey = isMpd && clearKeys && Object.keys(clearKeys).length > 0;
  const mpdFallbackUrl = isMpd && !useDirectMpdClearKey ? streamUrl : "";
  const primaryStreamUrl = mpdFallbackUrl ? convertMpdToM3u8Url(streamUrl) : streamUrl;

  state.activePlayback = {
    batchId,
    lectureId,
    title,
    duration,
    streamUrl: primaryStreamUrl,
    mpdFallbackUrl,
    altStreamUrl,
    clearKeys,
  };

  if (el.playerCopyUrlBtn) {
    el.playerCopyUrlBtn.style.display = "inline-flex";
    if (el.playerCopyUrlLabel) el.playerCopyUrlLabel.textContent = "Copy URL";
  }

  el.videoLoadingSpinner.style.display = "none";

  startStreamPlayback();
};

// Quality change event
if (el.playerQualitySelect) {
  el.playerQualitySelect.addEventListener("change", (e) => {
    const val = parseInt(e.target.value, 10);
    if (state.hlsInstance) {
      state.hlsInstance.currentLevel = val;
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

el.closeVideoBtn.addEventListener("click", () => {
  state.mpdPlayToken += 1;
  el.videoModal.style.display = "none";
  hideUnplayableOverlay();
  destroyActivePlayers();
  if (el.mainVideoPlayer) {
    el.mainVideoPlayer.style.display = "none";
  }
  state.activePlayback = null;
});

el.videoModal.addEventListener("click", (e) => {
  if (e.target === el.videoModal) {
    el.closeVideoBtn.click();
  }
});

// PDF Dialog Logic
window.openPdfDialog = function (encodedTitle, encodedUrl) {
  const title = decodeURIComponent(encodedTitle);
  const url = decodeURIComponent(encodedUrl);
  const filename = cleanPdfFilename(title);

  state.activePdf = { title, url, filename };

  el.pdfModalTopTitle.textContent = title;
  el.pdfModalMainTitle.textContent = title;
  el.pdfModalFilename.textContent = filename;
  el.downloadBtnLabel.textContent = "Download";
  el.downloadPdfBtn.disabled = false;

  el.pdfModal.style.display = "flex";
};

el.closePdfBtn.addEventListener("click", () => {
  el.pdfModal.style.display = "none";
  state.activePdf = null;
});

function toDirectStaticPwUrl(url) {
  if (!url) return "";
  return String(url).replace(
    /^https?:\/\/cors\.testfile\.eu\.org\/static\.pw\.live/i,
    "https://static.pw.live",
  );
}

el.seePdfBtn.addEventListener("click", () => {
  if (!state.activePdf?.url) return;
  const openUrl = toDirectStaticPwUrl(state.activePdf.url);
  window.open(openUrl, "_blank", "noopener,noreferrer");
  el.pdfModal.style.display = "none";
});

el.downloadPdfBtn.addEventListener("click", async () => {
  if (!state.activePdf?.url) return;
  const { url, filename } = state.activePdf;

  el.downloadBtnLabel.textContent = "Saving...";
  el.downloadPdfBtn.disabled = true;

  try {
    const res = await fetch(url, { mode: "cors" });
    if (!res.ok) throw new Error("Fetch failed");
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
  } catch {
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    el.downloadBtnLabel.textContent = "Download";
    el.downloadPdfBtn.disabled = false;
  }
});

el.pdfModal.addEventListener("click", (e) => {
  if (e.target === el.pdfModal) {
    el.pdfModal.style.display = "none";
    state.activePdf = null;
  }
});

// Search events (debounced for fast typing across thousands of batches)
let searchDebounceTimer = null;
el.searchInput.addEventListener("input", () => {
  const hasQuery = Boolean((el.searchInput.value || "").trim());
  el.searchClearBtn.style.display = hasQuery ? "block" : "none";
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => applyBatchFilter(true), 75);
});
el.searchClearBtn.addEventListener("click", () => {
  clearTimeout(searchDebounceTimer);
  el.searchInput.value = "";
  applyBatchFilter(true);
});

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

el.themeToggleBtn.addEventListener("click", toggleAppTheme);

// Route Dispatcher
function handleRoute() {
  state.routeToken += 1;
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
  } else {
    navigate("#/");
  }
}

// Init
initTheme();
window.addEventListener("hashchange", handleRoute);
handleRoute();
