const SUPABASE_URL = "https://ihcsodtizmkwhzkzmbxk.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_jXML1u1eUjEtCTqjLwukgQ_YspJOh1S";

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const $ = (id) => document.getElementById(id);
let currentUser = null;
let myDecks = [];
let selectedDeckId = null;
let myGroups = [];
let selectedGroupId = null;
let groupMembers = [];
let groupDecks = [];
const artworkCache = new Map();
const cardPriceCache = new Map();

// Scanner Server Configuration
const SCANNER_HTTP_BASE = "https://manastat-scanner-server.onrender.com";
const DEFAULT_SCANNER_WS_URL = "wss://manastat-scanner-server.onrender.com/ws/scan";
const STORAGE_SETS_KEY = "manastat_scanner_selected_sets";
const STORAGE_SCAN_QUEUE_KEY = "manastat_scanner_queue_v1";

// Version badge always visible above the bottom navigation bar
const APP_UI_VERSION = "v5.2";
let connectedServerVersion = "";

function renderVersionBadge() {
  if (!document.body) return;
  let badge = document.getElementById("manastat-version-badge");
  if (!badge) {
    badge = document.createElement("div");
    badge.id = "manastat-version-badge";
    badge.style.cssText =
      "position:fixed;bottom:calc(var(--nav-height, 62px) + env(safe-area-inset-bottom, 0px) + 6px);right:8px;z-index:40;pointer-events:none;" +
      "background:rgba(15,23,42,0.75);color:#94a3b8;border:1px solid rgba(148,163,184,0.22);" +
      "border-radius:6px;padding:2px 6px;font-size:10px;font-family:monospace;";
    document.body.appendChild(badge);
  }
  badge.textContent = connectedServerVersion
    ? `UI ${APP_UI_VERSION} · SRV ${connectedServerVersion}`
    : `UI ${APP_UI_VERSION}`;
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", renderVersionBadge);
} else {
  renderVersionBadge();
}

let cameraStream = null;
let wsConn = null;
let wsRetryTimer = null;
let sendFrameTimer = null;
let awaitingServerReply = false;
let lastFrameSentAt = 0;
let scannerActive = false;
let pendingProposalCard = null;
let proposalMatches = [];
let lockedAfterConfirmCard = null;
let unlockFramesCounter = 0;
let scanPauseUntil = 0;
const rejectedCardKeys = new Set();

// Scanner set filter state
let availableScannerSets = [];
let setsLoaded = false;
let setSelectorBound = false;
const selectedScannerSets = new Set(
  (() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_SETS_KEY) || "[]");
      return Array.isArray(saved) ? saved.map((s) => String(s).toUpperCase()) : [];
    } catch {
      return [];
    }
  })()
);

const PREFERRED_FORMATS = [
  "Commander",
  "Standard",
  "Modern",
  "Pioneer",
  "Pauper",
  "Legacy",
  "Vintage",
  "Brawl",
  "Draft / Sealed",
  "Casual",
];

const DEFAULT_TAG_PRESETS = [
  "#ramp",
  "#draw",
  "#removal",
  "#board-wipe",
  "#tutor",
  "#protection",
  "#finisher",
  "#synergy",
];

function normalizeTag(raw) {
  const s = String(raw || "").trim().replace(/\s+/g, "-").replace(/^#+/, "").trim();
  return s ? `#${s.toLowerCase()}` : "";
}

function extractManaCostFromScryfall(sc) {
  const direct = String(sc?.mana_cost || "").trim();
  if (direct) return direct;
  if (Array.isArray(sc?.card_faces)) {
    return sc.card_faces
      .map((f) => String(f?.mana_cost || "").trim())
      .filter(Boolean)
      .join(" // ");
  }
  return "";
}

function extractOracleTextFromScryfall(sc) {
  const direct = String(sc?.oracle_text || "").trim();
  if (direct) return direct;
  if (Array.isArray(sc?.card_faces)) {
    return sc.card_faces
      .map((f) => String(f?.oracle_text || "").trim())
      .filter(Boolean)
      .join("\n//\n");
  }
  return "";
}

function resolveCardColorIdentity(card) {
  const order = ["W", "U", "B", "R", "G"];
  if (!card || typeof card !== "object") return [];

  if (Array.isArray(card.color_identity) && card.color_identity.length > 0) {
    const found = new Set(
      card.color_identity.map((c) => String(c || "").toUpperCase()).filter((c) => order.includes(c))
    );
    return order.filter((c) => found.has(c));
  }

  const found = new Set();
  if (Array.isArray(card.colors)) {
    card.colors.forEach((c) => {
      const u = String(c || "").toUpperCase();
      if (order.includes(u)) found.add(u);
    });
  }
  const txt = `${card.mana_cost || ""} ${card.oracle_text || ""}`;
  const tokens = txt.match(/\{([^}]+)\}/g) || [];
  for (const t of tokens) {
    for (const ch of t.slice(1, -1).toUpperCase()) {
      if (order.includes(ch)) found.add(ch);
    }
  }
  return order.filter((c) => found.has(c));
}

// ---- CHANGELOG COMPATIBLE WITH DESKTOP APP (decks.changelog_json) ----
function parseChangeToken(token) {
  const s = String(token || "").trim();
  const m = s.match(/^(\d+)\s*x?\s+(.+)$/i);
  if (m) return { name: m[2].trim(), qty: Math.max(1, parseInt(m[1], 10)) };
  return { name: s, qty: 1 };
}

function formatCardQtyToken(cardName, qty) {
  return qty > 1 ? `${qty}x ${cardName}` : cardName;
}

function formatLocalNowTimestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function applyCardDeltaToChangelog(changelog, hist, cardName, oldQty, newQty) {
  const cleanName = String(cardName || "").trim();
  if (oldQty === newQty || !cleanName) {
    return (Array.isArray(changelog) ? changelog : []).map((e) => ({ ...e }));
  }

  const logs = (Array.isArray(changelog) ? changelog : [])
    .filter((e) => e && typeof e === "object")
    .map((e) => ({
      ...e,
      added: Array.isArray(e.added) ? [...e.added] : [],
      removed: Array.isArray(e.removed) ? [...e.removed] : [],
      changed: Array.isArray(e.changed) ? [...e.changed] : [],
    }));

  let maxMatchDay = "";
  for (const r of hist || []) {
    const dStr = String(r?.played_on || "").slice(0, 10);
    if (dStr.length === 10 && dStr > maxMatchDay) maxMatchDay = dStr;
  }

  const nowTs = formatLocalNowTimestamp();
  const todayYmd = nowTs.slice(0, 10);

  let canMergeTop = false;
  if (logs.length > 0) {
    const top = logs[0];
    const topDay = String(top.timestamp || "").trim().slice(0, 10);
    const locked = Boolean(top.locked_by_match);
    if (!locked && topDay === todayYmd && (!maxMatchDay || topDay >= maxMatchDay)) {
      canMergeTop = true;
    }
  }

  let entry;
  if (canMergeTop) {
    entry = logs[0];
  } else {
    entry = { timestamp: nowTs, added: [], removed: [], changed: [] };
    logs.unshift(entry);
  }

  const key = cleanName.toLowerCase();
  const added = entry.added;
  const removed = entry.removed;
  const changed = entry.changed;

  const addIdx = added.findIndex((tok) => parseChangeToken(tok).name.toLowerCase() === key);
  if (addIdx >= 0) {
    if (newQty <= 0) added.splice(addIdx, 1);
    else added[addIdx] = formatCardQtyToken(cleanName, newQty);
  } else {
    const remIdx = removed.findIndex((tok) => parseChangeToken(tok).name.toLowerCase() === key);
    if (remIdx >= 0) {
      const origQty = parseChangeToken(removed[remIdx]).qty;
      removed.splice(remIdx, 1);
      if (newQty === origQty) {
        // Net zero
      } else if (newQty <= 0) {
        removed.push(formatCardQtyToken(cleanName, origQty));
      } else {
        changed.push(`${cleanName}: ${origQty} -> ${newQty}`);
      }
    } else {
      let chgIdx = -1;
      let origQty = oldQty;
      for (let i = 0; i < changed.length; i++) {
        const m = String(changed[i] || "").trim().match(/^(.+?):\s*(\d+)\s*(?:->|→)\s*(\d+)$/);
        if (m && m[1].trim().toLowerCase() === key) {
          chgIdx = i;
          origQty = Math.max(0, parseInt(m[2], 10));
          break;
        }
      }
      if (chgIdx >= 0) {
        changed.splice(chgIdx, 1);
        if (newQty === origQty) {
          // Net zero
        } else if (newQty <= 0) {
          removed.push(formatCardQtyToken(cleanName, origQty));
        } else if (origQty <= 0) {
          added.push(formatCardQtyToken(cleanName, newQty));
        } else {
          changed.push(`${cleanName}: ${origQty} -> ${newQty}`);
        }
      } else {
        if (oldQty <= 0 && newQty > 0) added.push(formatCardQtyToken(cleanName, newQty));
        else if (oldQty > 0 && newQty <= 0) removed.push(formatCardQtyToken(cleanName, oldQty));
        else changed.push(`${cleanName}: ${oldQty} -> ${newQty}`);
      }
    }
  }

  entry.timestamp = nowTs;
  if (!entry.added.length && !entry.removed.length && !entry.changed.length) {
    logs.shift();
  }
  return logs;
}

function setStatus(el, msg, type = "") {
  if (!el) return;
  el.textContent = msg;
  const baseClass = el.id === "collection-status" ? "scanner-toast" : "status";
  el.className = `${baseClass} ${type}`.trim();
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function isCommanderFormat(fmt) {
  const f = String(fmt || "").toLowerCase();
  return f.includes("commander") || f.includes("edh") || f.includes("brawl");
}

function extractScryfallEurPrice(sc, isFoil = false) {
  const prices = sc?.prices || {};
  const raw = isFoil ? (prices.eur_foil || prices.eur) : (prices.eur || prices.eur_foil);
  if (raw !== undefined && raw !== null && raw !== "") {
    const num = parseFloat(raw);
    if (!Number.isNaN(num)) return num;
  }
  const usd = isFoil ? (prices.usd_foil || prices.usd) : (prices.usd || prices.usd_foil);
  if (usd !== undefined && usd !== null && usd !== "") {
    const num = parseFloat(usd);
    if (!Number.isNaN(num)) return Math.round(num * 0.92 * 100) / 100;
  }
  return null;
}

function formatEur(val) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return "—";
  return `€ ${Number(val).toFixed(2)}`;
}

if ($("deck-date")) {
  $("deck-date").value = new Date().toISOString().slice(0, 10);
}

function getScannerWsUrl() {
  return DEFAULT_SCANNER_WS_URL;
}

function setScannerConnectionUi(label, stateClass, isRunning) {
  scannerActive = isRunning;
  const badge = $("scannerStatusBadge");
  if (badge) {
    badge.textContent = label;
    badge.className = `status-badge ${stateClass}`;
  }
  const btn = $("btnToggleScanner");
  if (btn) {
    btn.textContent = isRunning ? "Stop" : "Start";
  }
}

function updateRejectedBadge() {
  if ($("rejected-count-badge")) {
    $("rejected-count-badge").textContent = `Rejected: ${rejectedCardKeys.size}`;
  }
}

function setScanStateBadge(text) {
  if ($("scan-state-badge")) {
    $("scan-state-badge").textContent = text;
  }
}

// ---- SCANNER SET FILTER ----
function saveSelectedSetsToStorage() {
  try {
    localStorage.setItem(STORAGE_SETS_KEY, JSON.stringify(Array.from(selectedScannerSets)));
  } catch {
    // ignore
  }
}

function sendSetFilterToWs() {
  if (!wsConn || wsConn.readyState !== WebSocket.OPEN) return;
  try {
    wsConn.send(
      JSON.stringify({
        type: "set_filter",
        sets: Array.from(selectedScannerSets),
      })
    );
  } catch {
    // ignore
  }
}

function updateSetFilterSummary() {
  const lbl = $("scanner-sets-summary");
  if (!lbl) return;
  if (selectedScannerSets.size === 0) {
    lbl.textContent = "All";
  } else if (selectedScannerSets.size <= 3) {
    lbl.textContent = Array.from(selectedScannerSets).join(", ");
  } else {
    lbl.textContent = `${selectedScannerSets.size} selected`;
  }
}

function renderScannerSetsList() {
  const listEl = $("scanner-sets-list");
  if (!listEl) return;
  const q = ($("scanner-sets-search")?.value || "").trim().toLowerCase();

  if (!setsLoaded) {
    listEl.innerHTML = `<div class="scanner-sets-empty">Loading sets...</div>`;
    return;
  }

  const filtered = availableScannerSets.filter((s) => {
    if (!q) return true;
    return s.name.toLowerCase().includes(q) || s.code.toLowerCase().includes(q);
  });

  if (!filtered.length) {
    listEl.innerHTML = `<div class="scanner-sets-empty">No sets found.</div>`;
    return;
  }

  const ordered = filtered.slice().sort((a, b) => {
    const aSel = selectedScannerSets.has(a.code) ? 0 : 1;
    const bSel = selectedScannerSets.has(b.code) ? 0 : 1;
    if (aSel !== bSel) return aSel - bSel;
    return a.name.localeCompare(b.name);
  });

  listEl.innerHTML = ordered
    .slice(0, 120)
    .map((s) => {
      const checked = selectedScannerSets.has(s.code) ? "checked" : "";
      return `
        <label class="scanner-set-row">
          <input type="checkbox" class="scanner-set-chk" value="${escapeHtml(s.code)}" ${checked} />
          <span class="scanner-set-code">${escapeHtml(s.code)}</span>
          <span class="scanner-set-name">${escapeHtml(s.name)}</span>
          <span class="scanner-set-count">${s.count}</span>
        </label>
      `;
    })
    .join("");

  listEl.querySelectorAll(".scanner-set-chk").forEach((chk) => {
    chk.addEventListener("change", () => {
      const code = String(chk.value || "").toUpperCase();
      if (chk.checked) {
        selectedScannerSets.add(code);
      } else {
        selectedScannerSets.delete(code);
      }
      saveSelectedSetsToStorage();
      updateSetFilterSummary();
      sendSetFilterToWs();
    });
  });
}

function bindSetSelectorUi() {
  updateSetFilterSummary();
  if (setSelectorBound) return;
  setSelectorBound = true;

  $("btn-toggle-sets-panel")?.addEventListener("click", () => {
    const panel = $("scanner-sets-panel");
    if (!panel) return;
    panel.classList.toggle("hidden");
    if (!panel.classList.contains("hidden")) {
      loadAvailableScannerSets();
    }
  });

  $("btn-clear-scanner-sets")?.addEventListener("click", () => {
    selectedScannerSets.clear();
    saveSelectedSetsToStorage();
    updateSetFilterSummary();
    renderScannerSetsList();
    sendSetFilterToWs();
  });

  $("scanner-sets-search")?.addEventListener("input", renderScannerSetsList);
}

async function loadAvailableScannerSets() {
  if (setsLoaded && availableScannerSets.length > 0) {
    renderScannerSetsList();
    return;
  }
  renderScannerSetsList();
  try {
    const resp = await fetch(`${SCANNER_HTTP_BASE}/sets`);
    if (!resp.ok) return;
    const data = await resp.json();
    if (Array.isArray(data)) {
      availableScannerSets = data;
      setsLoaded = true;
      renderScannerSetsList();
    }
  } catch {
    // will retry on next open
  }
}

// Bottom tab navigation with smooth directional animation
let currentNavIdx = 0;
let tabAnimTimer = null;

async function switchToBottomTab(btn, explicitDir = 0) {
  const navBtns = Array.from(document.querySelectorAll(".bottom-nav .nav-btn"));
  const nextIdx = navBtns.indexOf(btn);
  if (nextIdx === -1) return;

  const prevIdx = currentNavIdx;
  const dir = explicitDir !== 0 ? explicitDir : (nextIdx > prevIdx ? 1 : nextIdx < prevIdx ? -1 : 0);
  currentNavIdx = nextIdx;

  navBtns.forEach((b) => b.classList.remove("active"));
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.remove("active", "tab-anim-in-right", "tab-anim-in-left");
    p.style.transform = "";
    p.style.opacity = "";
    p.style.transition = "";
  });

  btn.classList.add("active");
  const targetTab = btn.dataset.tab;
  const targetPanel = $(targetTab);
  if (targetPanel) {
    targetPanel.classList.add("active");
    if (dir !== 0 && targetTab !== "tab-collection") {
      const animCls = dir > 0 ? "tab-anim-in-right" : "tab-anim-in-left";
      targetPanel.classList.add(animCls);
      clearTimeout(tabAnimTimer);
      tabAnimTimer = setTimeout(() => {
        targetPanel.classList.remove("tab-anim-in-right", "tab-anim-in-left");
      }, 260);
    }
  }

  if (targetTab === "tab-collection") {
    document.body.classList.add("scanner-mode");
    bindSetSelectorUi();
    loadAvailableScannerSets();
    if (typeof updateScanQueueBadge === "function") updateScanQueueBadge();
    await ensureCameraAndWs();
  } else {
    document.body.classList.remove("scanner-mode");
    stopScannerSession();
    if (targetTab === "tab-my-collection" && typeof loadUserCollection === "function") {
      await loadUserCollection();
    } else if (targetTab === "tab-profile" && typeof loadProfile === "function") {
      await loadProfile();
    } else if (targetTab === "tab-search" && typeof initSearchTab === "function") {
      await initSearchTab();
    }
  }
}

document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    switchToBottomTab(btn, 0);
    if (typeof refreshNotifications === "function") refreshNotifications();
  });
});

// Fluid real-time drag-to-swipe left/right between bottom tabs
let swipeStartX = 0;
let swipeStartY = 0;
let swipeStartTime = 0;
let swipeAllowed = false;
let swipeLock = null; // null | "h" | "v"
let swipeDraggingPanel = null;
let swipeLastDx = 0;

function resetDraggedPanel(panel, animate = true) {
  if (!panel) return;
  if (animate) {
    panel.style.transition = "transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease";
    panel.style.transform = "translate3d(0, 0, 0)";
    panel.style.opacity = "1";
    setTimeout(() => {
      panel.style.transition = "";
      panel.style.transform = "";
      panel.style.opacity = "";
    }, 210);
  } else {
    panel.style.transition = "";
    panel.style.transform = "";
    panel.style.opacity = "";
  }
}

document.addEventListener("touchstart", (e) => {
  if (!currentUser || e.touches.length !== 1) {
    swipeAllowed = false;
    return;
  }
  const target = e.target;
  const modalOpen = Array.from(document.querySelectorAll(".proposal-overlay")).some(
    (m) => !m.classList.contains("hidden")
  );
  if (
    modalOpen ||
    target.closest("input, textarea, select, .trend-scroll-wrap, .format-filter-bar, .scanner-sets-panel")
  ) {
    swipeAllowed = false;
    return;
  }
  swipeAllowed = true;
  swipeLock = null;
  swipeLastDx = 0;
  swipeStartX = e.touches[0].clientX;
  swipeStartY = e.touches[0].clientY;
  swipeStartTime = Date.now();
  const activePanel = document.querySelector(".tab-panel.active");
  swipeDraggingPanel = activePanel && activePanel.id !== "tab-collection" ? activePanel : null;
}, { passive: true });

document.addEventListener("touchmove", (e) => {
  if (!swipeAllowed || !e.touches.length) return;
  const dx = e.touches[0].clientX - swipeStartX;
  const dy = e.touches[0].clientY - swipeStartY;

  if (!swipeLock) {
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
    if (Math.abs(dx) > Math.abs(dy) * 1.25) {
      swipeLock = "h";
    } else {
      swipeLock = "v";
      swipeAllowed = false;
      return;
    }
  }

  if (swipeLock === "h") {
    swipeLastDx = dx;
    if (swipeDraggingPanel) {
      const navBtns = Array.from(document.querySelectorAll(".bottom-nav .nav-btn"));
      const curIdx = navBtns.findIndex((b) => b.classList.contains("active"));
      const atEdge = (curIdx === 0 && dx > 0) || (curIdx === navBtns.length - 1 && dx < 0);
      const damp = atEdge ? 0.16 : 0.42;
      const offset = Math.max(-120, Math.min(120, dx * damp));
      const opacity = atEdge ? 1 : Math.max(0.7, 1 - Math.abs(offset) / 360);
      swipeDraggingPanel.style.transition = "none";
      swipeDraggingPanel.style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`;
      swipeDraggingPanel.style.opacity = opacity.toFixed(2);
    }
  }
}, { passive: true });

function handleSwipeEnd(e) {
  if (!swipeAllowed) {
    swipeLock = null;
    swipeDraggingPanel = null;
    return;
  }
  swipeAllowed = false;
  const wasHorizontal = swipeLock === "h";
  swipeLock = null;

  const touch = e.changedTouches && e.changedTouches[0];
  const dx = touch ? touch.clientX - swipeStartX : swipeLastDx;
  const elapsed = Math.max(1, Date.now() - swipeStartTime);
  const velocity = Math.abs(dx) / elapsed;
  const panel = swipeDraggingPanel;
  swipeDraggingPanel = null;

  if (!wasHorizontal) {
    resetDraggedPanel(panel, false);
    return;
  }

  const navBtns = Array.from(document.querySelectorAll(".bottom-nav .nav-btn"));
  const curIdx = navBtns.findIndex((b) => b.classList.contains("active"));
  const triggered = Math.abs(dx) >= 52 || (Math.abs(dx) >= 28 && velocity > 0.35);

  if (triggered && curIdx !== -1) {
    const nextIdx = dx < 0 ? curIdx + 1 : curIdx - 1;
    if (nextIdx >= 0 && nextIdx < navBtns.length) {
      resetDraggedPanel(panel, false);
      switchToBottomTab(navBtns[nextIdx], dx < 0 ? 1 : -1);
      return;
    }
  }
  resetDraggedPanel(panel, true);
}

document.addEventListener("touchend", handleSwipeEnd, { passive: true });
document.addEventListener("touchcancel", handleSwipeEnd, { passive: true });

// Login, Sign Up (Nickname + 8-digit OTP), Google OAuth & Password Reset
let pendingSignupEmail = "";
let pendingSignupNick = "";

function setAuthTab(mode) {
  const isSignUp = mode === "signup";
  $("btn-auth-tab-signin")?.classList.toggle("active", !isSignUp);
  $("btn-auth-tab-signup")?.classList.toggle("active", isSignUp);
  $("auth-signin-panel")?.classList.toggle("hidden", isSignUp);
  $("auth-signup-panel")?.classList.toggle("hidden", !isSignUp);
  if (!isSignUp) {
    $("signup-form-step")?.classList.remove("hidden");
    $("signup-otp-step")?.classList.add("hidden");
  }
  setStatus($("login-status"), "");
}

$("btn-auth-tab-signin")?.addEventListener("click", () => setAuthTab("signin"));
$("btn-auth-tab-signup")?.addEventListener("click", () => setAuthTab("signup"));

async function handleLogin() {
  const email = ($("email")?.value || "").trim().toLowerCase();
  const password = $("password")?.value || "";
  if (!email || !password) {
    setStatus($("login-status"), "Please enter both email and password.", "err");
    return;
  }

  setStatus($("login-status"), "Signing in...");
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) {
    const msg = String(error.message || "").includes("Invalid login credentials")
      ? "Invalid email or password."
      : error.message;
    setStatus($("login-status"), msg, "err");
    return;
  }
  currentUser = data.user;
  await onAuthenticated();
}

$("btn-login")?.addEventListener("click", handleLogin);
$("password")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") handleLogin();
});
$("email")?.addEventListener("input", () => setStatus($("login-status"), ""));
$("password")?.addEventListener("input", () => setStatus($("login-status"), ""));

$("btn-signup")?.addEventListener("click", async () => {
  const nickname = ($("signup-nickname")?.value || "").trim();
  const email = ($("signup-email")?.value || "").trim().toLowerCase();
  const password = $("signup-password")?.value || "";

  if (!nickname) {
    setStatus($("login-status"), "Please choose a nickname.", "err");
    return;
  }
  if (!email || !password) {
    setStatus($("login-status"), "Please enter both email and password.", "err");
    return;
  }
  if (password.length < 6) {
    setStatus($("login-status"), "Password must be at least 6 characters.", "err");
    return;
  }

  setStatus($("login-status"), "Creating account...");
  const { data, error } = await sb.auth.signUp({
    email,
    password,
    options: { data: { nickname } },
  });
  if (error) {
    setStatus($("login-status"), `Registration error: ${error.message}`, "err");
    return;
  }

  if (data?.session && data?.user) {
    currentUser = data.user;
    await sb.from("profiles").upsert({ id: currentUser.id, nickname }, { onConflict: "id" });
    await onAuthenticated();
  } else {
    pendingSignupEmail = email;
    pendingSignupNick = nickname;
    if ($("signup-otp-email-lbl")) $("signup-otp-email-lbl").textContent = email;
    if ($("signup-otp-code")) $("signup-otp-code").value = "";
    $("signup-form-step")?.classList.add("hidden");
    $("signup-otp-step")?.classList.remove("hidden");
    setStatus($("login-status"), "Enter the 8-digit code sent to your email.", "ok");
    $("signup-otp-code")?.focus();
  }
});

$("btn-signup-otp-back")?.addEventListener("click", () => {
  $("signup-otp-step")?.classList.add("hidden");
  $("signup-form-step")?.classList.remove("hidden");
  setStatus($("login-status"), "");
});

$("btn-signup-otp-verify")?.addEventListener("click", async () => {
  const token = ($("signup-otp-code")?.value || "").trim();
  if (!pendingSignupEmail || !token) {
    setStatus($("login-status"), "Please enter the 8-digit verification code.", "err");
    return;
  }

  setStatus($("login-status"), "Verifying code...");
  const { data, error } = await sb.auth.verifyOtp({
    email: pendingSignupEmail,
    token,
    type: "signup",
  });
  if (error) {
    setStatus($("login-status"), `Invalid or expired code: ${error.message}`, "err");
    return;
  }

  if (data?.user) {
    currentUser = data.user;
    if (pendingSignupNick) {
      await sb
        .from("profiles")
        .upsert({ id: currentUser.id, nickname: pendingSignupNick }, { onConflict: "id" });
    }
    await onAuthenticated();
  }
});

$("btn-google-login")?.addEventListener("click", async () => {
  setStatus($("login-status"), "Redirecting to Google...");
  const redirectTo = window.location.origin + window.location.pathname;
  const { error } = await sb.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo },
  });
  if (error) {
    setStatus($("login-status"), error.message, "err");
  }
});

// Forgot Password Modal (8-digit OTP)
$("btn-forgot-pw")?.addEventListener("click", () => {
  const curEmail = ($("email")?.value || "").trim().toLowerCase();
  if ($("reset-email")) $("reset-email").value = curEmail;
  if ($("reset-code")) $("reset-code").value = "";
  if ($("reset-new-password")) $("reset-new-password").value = "";
  setStatus($("reset-pw-status"), "");
  $("reset-pw-modal")?.classList.remove("hidden");
  setTimeout(() => ($("reset-email")?.value ? $("btn-reset-send-code") : $("reset-email"))?.focus(), 50);
});

$("btn-reset-cancel")?.addEventListener("click", () => {
  $("reset-pw-modal")?.classList.add("hidden");
});

$("btn-reset-send-code")?.addEventListener("click", async () => {
  const email = ($("reset-email")?.value || "").trim().toLowerCase();
  if (!email) {
    setStatus($("reset-pw-status"), "Please enter your email address first.", "err");
    return;
  }

  const btn = $("btn-reset-send-code");
  if (btn) btn.disabled = true;
  setStatus($("reset-pw-status"), "Sending 8-digit code...");

  try {
    const { error } = await sb.auth.resetPasswordForEmail(email);
    if (error) {
      setStatus($("reset-pw-status"), error.message, "err");
      return;
    }
    setStatus($("reset-pw-status"), "Code sent! Check your inbox (and spam folder).", "ok");
    $("reset-code")?.focus();
  } finally {
    if (btn) btn.disabled = false;
  }
});

$("btn-reset-confirm")?.addEventListener("click", async () => {
  const email = ($("reset-email")?.value || "").trim().toLowerCase();
  const token = ($("reset-code")?.value || "").trim();
  const newPassword = $("reset-new-password")?.value || "";

  if (!email || !token || !newPassword) {
    setStatus($("reset-pw-status"), "Please fill in email, 8-digit code, and new password.", "err");
    return;
  }
  if (newPassword.length < 6) {
    setStatus($("reset-pw-status"), "New password must be at least 6 characters.", "err");
    return;
  }

  const btn = $("btn-reset-confirm");
  if (btn) btn.disabled = true;
  setStatus($("reset-pw-status"), "Verifying code...");

  try {
    const { error: verErr } = await sb.auth.verifyOtp({
      email,
      token,
      type: "recovery",
    });
    if (verErr) {
      setStatus($("reset-pw-status"), `Invalid or expired code: ${verErr.message}`, "err");
      return;
    }

    const { error: updErr } = await sb.auth.updateUser({ password: newPassword });
    if (updErr) {
      setStatus($("reset-pw-status"), updErr.message, "err");
      return;
    }

    await sb.auth.signOut();

    $("reset-pw-modal")?.classList.add("hidden");
    if ($("email")) $("email").value = email;
    if ($("password")) {
      $("password").value = "";
      $("password").focus();
    }
    setStatus($("login-status"), "Password updated! You can now sign in.", "ok");
  } finally {
    if (btn) btn.disabled = false;
  }
});

$("btn-logout")?.addEventListener("click", async () => {
  document.body.classList.remove("scanner-mode");
  stopScannerSession();
  await sb.auth.signOut();
  currentUser = null;
  selectedDeckId = null;
  selectedGroupId = null;
  $("main-view")?.classList.add("hidden");
  $("login-view")?.classList.remove("hidden");
});

async function onAuthenticated() {
  $("login-view")?.classList.add("hidden");
  $("main-view")?.classList.remove("hidden");
  if ($("user-badge") && currentUser?.email) {
    $("user-badge").textContent = currentUser.email;
  }
  const tasks = [loadDecks(), loadGroups()];
  if (typeof loadUserCollection === "function") tasks.push(loadUserCollection());
  if (typeof loadProfile === "function") tasks.push(loadProfile());
  if (typeof updateScanQueueBadge === "function") updateScanQueueBadge();
  if (typeof refreshNotifications === "function") tasks.push(refreshNotifications());
  await Promise.all(tasks);
}

function formatSortKey(deck) {
  const fmt = String(deck.format || deck.type || "").trim();
  if (!fmt) return [2, 999, String(deck.name || "").toLowerCase()];
  const idx = PREFERRED_FORMATS.findIndex((p) => p.toLowerCase() === fmt.toLowerCase());
  if (idx !== -1) return [0, idx, String(deck.name || "").toLowerCase()];
  return [1, 0, `${fmt.toLowerCase()}__${String(deck.name || "").toLowerCase()}`];
}

function toArtCropIfPossible(url) {
  const u = String(url || "").trim();
  if (!u) return "";
  for (const variant of ["/normal/", "/large/", "/png/", "/border_crop/", "/small/"]) {
    if (u.includes(variant)) {
      return u.replace(variant, "/art_crop/");
    }
  }
  return u;
}

function toNormalCardUrl(url) {
  const u = String(url || "").trim();
  if (!u) return "";
  if (u.includes("/art_crop/")) return u.replace("/art_crop/", "/normal/");
  return u;
}

function extractDeckImageUrl(deck) {
  if (!deck || typeof deck !== "object") return "";
  const candidates = [
    deck.bg_image_url,
    deck.background_url,
    deck.bg_url,
    deck.image_url,
    deck.card_image_url,
    deck.art_crop_url,
    deck.banner_url,
    deck.commander_image_url,
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.startsWith("http")) {
      return toArtCropIfPossible(val);
    }
  }
  return "";
}

async function resolveDeckArtwork(deck) {
  const direct = extractDeckImageUrl(deck);
  if (direct) return direct;

  const candidates = [];
  if (deck.commander) candidates.push(String(deck.commander).trim());
  if (deck.name) candidates.push(String(deck.name).trim());
  if (Array.isArray(deck.cards_json)) {
    const cmd = deck.cards_json.find((c) => c && c.is_commander && c.name);
    if (cmd) candidates.unshift(cmd.name.trim());
    const firstCard = deck.cards_json.find((c) => c && typeof c.name === "string" && c.name.trim());
    if (firstCard) candidates.push(firstCard.name.trim());
  }

  for (const queryName of candidates) {
    if (!queryName) continue;
    if (artworkCache.has(queryName)) {
      const cached = artworkCache.get(queryName);
      if (cached) return cached;
      continue;
    }

    try {
      const url = `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(queryName)}`;
      const resp = await fetch(url);
      if (!resp.ok) {
        artworkCache.set(queryName, "");
        continue;
      }
      const card = await resp.json();
      const art =
        card?.image_uris?.art_crop ||
        card?.card_faces?.[0]?.image_uris?.art_crop ||
        card?.image_uris?.normal ||
        "";
      artworkCache.set(queryName, art);
      if (art) return art;
    } catch {
      artworkCache.set(queryName, "");
    }
  }
  return "";
}

document.addEventListener(
  "touchmove",
  (e) => {
    const openModal = document.querySelector(".proposal-overlay:not(.hidden)");
    if (!openModal) return;
    if (!e.target.closest(".proposal-card")) {
      e.preventDefault();
    }
  },
  { passive: false }
);
