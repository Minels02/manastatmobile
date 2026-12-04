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
  btn.addEventListener("click", () => switchToBottomTab(btn, 0));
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
// Login, Sign Up & Password Reset (OTP)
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
  const email = ($("email")?.value || "").trim().toLowerCase();
  const password = $("password")?.value || "";
  if (!email || !password) {
    setStatus($("login-status"), "Please enter both email and password.", "err");
    return;
  }
  if (password.length < 6) {
    setStatus($("login-status"), "Password must be at least 6 characters.", "err");
    return;
  }

  setStatus($("login-status"), "Creating account...");
  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) {
    setStatus($("login-status"), `Registration error: ${error.message}`, "err");
    return;
  }

  if (data?.session && data?.user) {
    currentUser = data.user;
    await onAuthenticated();
  } else {
    setStatus(
      $("login-status"),
      "Account created! Check your email to confirm your account, then sign in.",
      "ok"
    );
  }
});

// Forgot Password Modal (OTP flow matching Desktop)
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
  setStatus($("reset-pw-status"), "Sending verification code...");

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
    setStatus($("reset-pw-status"), "Please fill in email, code, and new password.", "err");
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

    // Clear temporary recovery session so user signs in cleanly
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
// ---- CREATE NEW DECK (COMMANDER + PARTNER) ----
let newDeckSelectedCmd = null;
let newDeckSelectedPartner = null;
let newDeckActiveCmdSlot = 1;
let newDeckCmdResults = [];
let newDeckCmdTimer = null;

function toggleNewDeckCmdVisibility() {
  const fmt = $("new-deck-format")?.value || "";
  $("new-deck-cmd-section")?.classList.toggle("hidden", !isCommanderFormat(fmt));
}

function renderNewDeckCmdSlots() {
  const wrap = $("new-deck-cmd-slots");
  if (!wrap) return;

  const slot1Name = newDeckSelectedCmd?.name || "";
  const slot2Name = newDeckSelectedPartner?.name || "";

  wrap.innerHTML = `
    <div class="cmd-slot-card ${newDeckActiveCmdSlot === 1 ? "active" : ""}" onclick="selectNewDeckCmdSlot(1)">
      <div class="cmd-slot-top">
        <span class="cmd-slot-label">Commander</span>
        ${slot1Name ? `<button type="button" class="cmd-slot-clear" onclick="event.stopPropagation(); clearNewDeckCmdSlot(1)">×</button>` : ""}
      </div>
      <div class="cmd-slot-value ${slot1Name ? "" : "empty"}">${slot1Name ? `👑 ${escapeHtml(slot1Name)}` : "Tap to pick..."}</div>
    </div>
    <div class="cmd-slot-card ${newDeckActiveCmdSlot === 2 ? "active" : ""}" onclick="selectNewDeckCmdSlot(2)">
      <div class="cmd-slot-top">
        <span class="cmd-slot-label">Partner (opt.)</span>
        ${slot2Name ? `<button type="button" class="cmd-slot-clear" onclick="event.stopPropagation(); clearNewDeckCmdSlot(2)">×</button>` : ""}
      </div>
      <div class="cmd-slot-value ${slot2Name ? "" : "empty"}">${slot2Name ? `👑 ${escapeHtml(slot2Name)}` : "+ Add Partner"}</div>
    </div>
  `;

  const inp = $("new-deck-cmd-input");
  if (inp) {
    inp.placeholder = newDeckActiveCmdSlot === 1 ? "Search Commander..." : "Search Partner / Background...";
  }
}

window.selectNewDeckCmdSlot = function (slot) {
  newDeckActiveCmdSlot = slot === 2 ? 2 : 1;
  renderNewDeckCmdSlots();
  $("new-deck-cmd-input")?.focus();
};

window.clearNewDeckCmdSlot = function (slot) {
  if (slot === 1) {
    newDeckSelectedCmd = newDeckSelectedPartner;
    newDeckSelectedPartner = null;
    newDeckActiveCmdSlot = 1;
  } else {
    newDeckSelectedPartner = null;
    newDeckActiveCmdSlot = 2;
  }
  renderNewDeckCmdSlots();
};

window.pickNewDeckCmd = function (idx) {
  const sc = newDeckCmdResults[idx];
  if (!sc) return;

  const pickedName = String(sc.name || "").toLowerCase();
  if (newDeckActiveCmdSlot === 1) {
    if (newDeckSelectedPartner && String(newDeckSelectedPartner.name || "").toLowerCase() === pickedName) {
      newDeckSelectedPartner = null;
    }
    newDeckSelectedCmd = sc;
    if (!($("new-deck-name")?.value || "").trim()) {
      $("new-deck-name").value = sc.name || "";
    }
  } else {
    if (newDeckSelectedCmd && String(newDeckSelectedCmd.name || "").toLowerCase() === pickedName) {
      setStatus($("new-deck-cmd-status"), "Partner must be a different card.", "err");
      return;
    }
    if (!newDeckSelectedCmd) {
      newDeckSelectedCmd = sc;
    } else {
      newDeckSelectedPartner = sc;
    }
  }

  $("new-deck-cmd-results").innerHTML = "";
  setStatus($("new-deck-cmd-status"), "");
  if ($("new-deck-cmd-input")) $("new-deck-cmd-input").value = "";
  renderNewDeckCmdSlots();
};

async function searchNewDeckCommander() {
  const q = ($("new-deck-cmd-input")?.value || "").trim();
  const box = $("new-deck-cmd-results");
  if (q.length < 2) {
    newDeckCmdResults = [];
    box.innerHTML = "";
    setStatus($("new-deck-cmd-status"), "");
    return;
  }
  setStatus($("new-deck-cmd-status"), "Searching Scryfall...");
  try {
    const resp = await fetch(
      `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`${q} is:commander`)}&unique=cards`
    );
    let json = resp.ok ? await resp.json() : null;
    if (!json || !json.data?.length) {
      const fb = await fetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=cards`);
      json = fb.ok ? await fb.json() : { data: [] };
    }
    newDeckCmdResults = (json.data || []).slice(0, 12);
    if (!newDeckCmdResults.length) {
      box.innerHTML = "";
      setStatus($("new-deck-cmd-status"), "No cards found.");
      return;
    }
    setStatus($("new-deck-cmd-status"), "");
    const btnLabel = newDeckActiveCmdSlot === 2 ? "Set Partner" : "Select";
    box.innerHTML = newDeckCmdResults
      .map((c, i) => {
        const img = c.image_uris?.normal || c.card_faces?.[0]?.image_uris?.normal || "";
        const price = extractScryfallEurPrice(c, false);
        return `
          <div class="deck-search-tile">
            ${img ? `<img class="deck-search-tile-img" src="${escapeHtml(img)}" alt="${escapeHtml(c.name || "")}" loading="lazy" />` : `<div class="deck-search-tile-img"></div>`}
            <div class="deck-search-tile-name">${escapeHtml(c.name || "")}</div>
            <div class="deck-search-tile-price">${formatEur(price)}</div>
            <button type="button" class="deck-add-btn" onclick="pickNewDeckCmd(${i})">${btnLabel}</button>
          </div>
        `;
      })
      .join("");
  } catch {
    setStatus($("new-deck-cmd-status"), "Scryfall connection error.", "err");
  }
}

$("btn-open-new-deck")?.addEventListener("click", () => {
  newDeckSelectedCmd = null;
  newDeckSelectedPartner = null;
  newDeckActiveCmdSlot = 1;
  newDeckCmdResults = [];
  if ($("new-deck-name")) $("new-deck-name").value = "";
  if ($("new-deck-format")) $("new-deck-format").value = "Commander";
  if ($("new-deck-cmd-input")) $("new-deck-cmd-input").value = "";
  if ($("new-deck-cmd-results")) $("new-deck-cmd-results").innerHTML = "";
  setStatus($("new-deck-cmd-status"), "");
  setStatus($("new-deck-status"), "");
  renderNewDeckCmdSlots();
  toggleNewDeckCmdVisibility();
  $("new-deck-modal")?.classList.remove("hidden");
});

$("new-deck-format")?.addEventListener("change", toggleNewDeckCmdVisibility);
$("btn-new-deck-cmd-search")?.addEventListener("click", searchNewDeckCommander);
$("new-deck-cmd-input")?.addEventListener("input", () => {
  clearTimeout(newDeckCmdTimer);
  newDeckCmdTimer = setTimeout(searchNewDeckCommander, 350);
});
$("btn-cancel-new-deck")?.addEventListener("click", () => {
  $("new-deck-modal")?.classList.add("hidden");
});

$("btn-create-new-deck")?.addEventListener("click", async () => {
  const name = ($("new-deck-name")?.value || "").trim();
  const fmt = $("new-deck-format")?.value || "Commander";
  if (!name) {
    setStatus($("new-deck-status"), "Please enter a deck name.", "err");
    return;
  }

  setStatus($("new-deck-status"), "Creating deck...");
  const insertPayload = {
    owner_id: currentUser.id,
    name,
    type: fmt,
    format: fmt,
  };

  let { data, error } = await sb.from("decks").insert(insertPayload).select("*").single();
  if (error) {
    const fb = await sb
      .from("decks")
      .insert({ owner_id: currentUser.id, name, type: fmt })
      .select("*")
      .single();
    data = fb.data;
    error = fb.error;
  }

  if (error || !data) {
    setStatus($("new-deck-status"), error?.message || "Failed to create deck.", "err");
    return;
  }

  const createdDeck = data;
  const chosenCommanders = [newDeckSelectedCmd, newDeckSelectedPartner].filter(Boolean);

  if (chosenCommanders.length > 0 && isCommanderFormat(fmt)) {
    const dbRows = [];
    const cardsJson = [];
    let heroArtUrl = "";

    for (const sc of chosenCommanders) {
      const normalUrl = sc.image_uris?.normal || sc.card_faces?.[0]?.image_uris?.normal || "";
      const artUrl = sc.image_uris?.art_crop || sc.card_faces?.[0]?.image_uris?.art_crop || normalUrl;
      if (!heroArtUrl && artUrl) heroArtUrl = artUrl;
      const manaCost = extractManaCostFromScryfall(sc);
      const oracleText = extractOracleTextFromScryfall(sc);
      const colorIdentity = resolveCardColorIdentity({
        color_identity: sc.color_identity,
        colors: sc.colors,
        mana_cost: manaCost,
        oracle_text: oracleText,
      });
      const priceEur = extractScryfallEurPrice(sc, false);
      const setLower = String(sc.set || "").trim().toLowerCase();

      dbRows.push({
        deck_id: createdDeck.id,
        scryfall_id: sc.id || "",
        name: sc.name || "",
        type_line: sc.type_line || "",
        oracle_text: oracleText,
        mana_cost: manaCost,
        image_url: normalUrl,
        quantity: 1,
        is_commander: true,
      });

      cardsJson.push({
        scryfall_id: sc.id || "",
        name: sc.name || "",
        type_line: sc.type_line || "",
        oracle_text: oracleText,
        mana_cost: manaCost,
        image_url: artUrl,
        card_image_url: normalUrl,
        color_identity: colorIdentity,
        set: setLower,
        set_code: setLower.toUpperCase(),
        set_name: sc.set_name || "",
        collector_number: sc.collector_number || "",
        foil: false,
        price_eur: priceEur,
        quantity: 1,
        is_commander: true,
        is_proxy: false,
        tags: [],
      });
    }

    await sb.from("deck_cards").insert(dbRows);

    const { error: updErr } = await sb
      .from("decks")
      .update({ cards_json: cardsJson, bg_image_url: heroArtUrl })
      .eq("id", createdDeck.id);
    if (updErr) {
      await sb.from("decks").update({ cards_json: cardsJson }).eq("id", createdDeck.id);
    }
  }

  $("new-deck-modal")?.classList.add("hidden");
  await loadDecks();
  openDeckDetail(createdDeck.id);
});

// ---- DECKS PAGE ----
let decksStatsMap = new Map(); // deck_id -> { m, w }

function getDeckBannerColorIdentity(deck) {
  const cards = Array.isArray(deck?.cards_json) ? deck.cards_json : [];
  if (!cards.length) return [];
  const cmdCi = extractCommanderColorIdentity(cards);
  if (cmdCi.length > 0) return cmdCi;

  const order = ["W", "U", "B", "R", "G"];
  const found = new Set();
  for (const c of cards) {
    for (const col of resolveCardColorIdentity(c)) {
      if (order.includes(col)) found.add(col);
    }
  }
  const ordered = order.filter((c) => found.has(c));
  return ordered.length ? ordered : ["C"];
}

function renderDeckBannerCiHtml(deck) {
  const ci = getDeckBannerColorIdentity(deck);
  if (!ci.length) return "";
  return `<span class="deck-banner-ci">${ci
    .map((sym) => `<img class="mana-svg" src="${manaSymbolToSvgUrl(sym)}" alt="${sym}" loading="lazy" />`)
    .join("")}</span>`;
}

function renderDecksOverview(visibleDecks) {
  const panel = $("decks-overview-panel");
  const pieEl = $("decks-overview-pie");
  if (!panel || !pieEl) return;

  if (!visibleDecks.length) {
    panel.classList.add("hidden");
    return;
  }
  panel.classList.remove("hidden");

  let totalM = 0;
  let totalW = 0;
  let topDeck = null;
  let topWr = -1;
  let topM = 0;

  for (const d of visibleDecks) {
    const st = decksStatsMap.get(String(d.id)) || { m: 0, w: 0 };
    totalM += st.m;
    totalW += st.w;
    if (st.m > 0) {
      const wr = (st.w / st.m) * 100;
      if (wr > topWr || (wr === topWr && st.m > topM)) {
        topWr = wr;
        topM = st.m;
        topDeck = d;
      }
    }
  }

  if ($("decks-kpi-count")) $("decks-kpi-count").textContent = String(visibleDecks.length);
  if ($("decks-kpi-matches")) $("decks-kpi-matches").textContent = String(totalM);
  if ($("decks-kpi-wins")) $("decks-kpi-wins").textContent = `${totalW}W - ${Math.max(0, totalM - totalW)}L`;
  if ($("decks-kpi-top")) {
    $("decks-kpi-top").textContent = topDeck ? `${topDeck.name} (${Math.round(topWr)}%)` : "—";
  }

  const r = 34;
  const circ = 2 * Math.PI * r;
  if (!totalM) {
    pieEl.innerHTML = `
      <svg width="86" height="86" viewBox="0 0 86 86">
        <circle cx="43" cy="43" r="${r}" fill="none" stroke="rgba(148,163,184,0.22)" stroke-width="10"></circle>
        <text x="43" y="47" text-anchor="middle" fill="#94a3b8" font-size="12" font-weight="700">—</text>
      </svg>
    `;
    return;
  }

  const winPct = (totalW / totalM) * 100;
  const winDash = (winPct / 100) * circ;
  pieEl.innerHTML = `
    <svg width="86" height="86" viewBox="0 0 86 86">
      <circle cx="43" cy="43" r="${r}" fill="none" stroke="#ef4444" stroke-width="10"></circle>
      <circle cx="43" cy="43" r="${r}" fill="none" stroke="#22c55e" stroke-width="10"
        stroke-dasharray="${winDash.toFixed(1)} ${circ.toFixed(1)}"
        transform="rotate(-90 43 43)"></circle>
      <text x="43" y="47" text-anchor="middle" fill="#f8fafc" font-size="13" font-weight="800">${Math.round(winPct)}%</text>
    </svg>
  `;
}

async function loadDecks() {
  setStatus($("deck-list-status"), "Loading decks...");
  const { data, error } = await sb
    .from("decks")
    .select("*")
    .eq("owner_id", currentUser.id);

  if (error) {
    setStatus($("deck-list-status"), error.message, "err");
    return;
  }

  myDecks = (data || []).slice().sort((a, b) => {
    const ka = formatSortKey(a);
    const kb = formatSortKey(b);
    if (ka[0] !== kb[0]) return ka[0] - kb[0];
    if (ka[1] !== kb[1]) return ka[1] - kb[1];
    return ka[2].localeCompare(kb[2], "en");
  });

  decksStatsMap = new Map();
  const deckIds = myDecks.map((d) => d.id).filter(Boolean);
  if (deckIds.length) {
    const { data: histRows } = await sb
      .from("deck_history")
      .select("deck_id, match, win")
      .in("deck_id", deckIds);
    for (const r of histRows || []) {
      const key = String(r.deck_id);
      const prev = decksStatsMap.get(key) || { m: 0, w: 0 };
      const m = Math.max(0, Number(r.match || 0));
      const w = Math.max(0, Math.min(Number(r.win || 0), m));
      decksStatsMap.set(key, { m: prev.m + m, w: prev.w + w });
    }
  }

  setStatus($("deck-list-status"), "");
  renderDecksList();

  for (const d of myDecks) {
    if (!extractDeckImageUrl(d)) {
      resolveDeckArtwork(d).then((artUrl) => {
        if (artUrl) {
          d._resolvedArtUrl = artUrl;
          const el = document.querySelector(`[data-deck-card-id="${d.id}"]`);
          if (el) {
            el.style.backgroundImage = `url("${artUrl}")`;
          }
          if (selectedDeckId === d.id) {
            applyDeckHeroBg(artUrl);
          }
        }
      });
    }
  }
}

let decksFormatFilter = "ALL";

function getDeckFormatLabel(deck) {
  return String(deck.format || deck.type || "Other").trim() || "Other";
}

function renderDecksFormatFilter() {
  const bar = $("decks-format-filter");
  if (!bar) return;

  const formatsPresent = [];
  const seen = new Set();
  for (const d of myDecks) {
    const f = getDeckFormatLabel(d);
    if (!seen.has(f)) {
      seen.add(f);
      formatsPresent.push(f);
    }
  }

  if (formatsPresent.length <= 1) {
    decksFormatFilter = "ALL";
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }

  if (decksFormatFilter !== "ALL" && !seen.has(decksFormatFilter)) {
    decksFormatFilter = "ALL";
  }

  bar.classList.remove("hidden");
  const pills = ["ALL", ...formatsPresent];
  bar.innerHTML = pills
    .map((fmt) => {
      const label = fmt === "ALL" ? "All" : fmt;
      const active = decksFormatFilter === fmt ? "active" : "";
      return `<button type="button" class="format-pill ${active}" onclick="setDecksFormatFilter('${escapeHtml(fmt)}')">${escapeHtml(label)}</button>`;
    })
    .join("");
}

window.setDecksFormatFilter = function (fmt) {
  decksFormatFilter = fmt;
  renderDecksList();
};

function renderDecksList() {
  renderDecksFormatFilter();
  const container = $("decks-list-container");
  if (!myDecks.length) {
    renderDecksOverview([]);
    container.innerHTML = `<p class="muted">No decks found on your account. Tap + at the bottom left to create one.</p>`;
    return;
  }

  const visible =
    decksFormatFilter === "ALL"
      ? myDecks
      : myDecks.filter((d) => getDeckFormatLabel(d) === decksFormatFilter);

  renderDecksOverview(visible);

  if (!visible.length) {
    container.innerHTML = `<p class="muted">No decks in this format.</p>`;
    return;
  }

  const groups = [];
  const byFmt = new Map();
  for (const d of visible) {
    const f = getDeckFormatLabel(d);
    if (!byFmt.has(f)) {
      const arr = [];
      byFmt.set(f, arr);
      groups.push({ fmt: f, decks: arr });
    }
    byFmt.get(f).push(d);
  }

  const showDividers = groups.length > 1 || decksFormatFilter === "ALL";

  container.innerHTML = groups
    .map((g) => {
      const dividerHtml = showDividers
        ? `
            <div class="decks-format-divider">
              <span class="decks-format-divider-label">${escapeHtml(g.fmt)}</span>
              <span class="decks-format-divider-line"></span>
              <span class="decks-format-divider-count">${g.decks.length}</span>
            </div>
          `
        : "";

      const cardsHtml = g.decks
        .map((d) => {
          const bg = extractDeckImageUrl(d) || d._resolvedArtUrl || "";
          const bgStyle = bg ? `style="background-image: url('${escapeHtml(bg)}');"` : "";
          const fmtText = getDeckFormatLabel(d);
          const ciHtml = renderDeckBannerCiHtml(d);
          const st = decksStatsMap.get(String(d.id));
          const statsTxt = st && st.m > 0
            ? ` · ${st.w}W/${st.m}M (${Math.round((st.w / st.m) * 100)}%)`
            : "";
          return `
            <button type="button" class="deck-banner-card" data-deck-card-id="${escapeHtml(d.id)}" ${bgStyle} onclick="openDeckDetail('${escapeHtml(d.id)}')">
              <div class="deck-banner-content">
                <div style="min-width:0;">
                  <div class="deck-banner-title-row">
                    <div class="deck-banner-title">${escapeHtml(d.name || "Untitled")}</div>
                    ${ciHtml}
                  </div>
                  <div class="deck-banner-sub">${escapeHtml(fmtText)}${escapeHtml(statsTxt)}</div>
                </div>
                <div class="deck-banner-arrow">›</div>
              </div>
            </button>
          `;
        })
        .join("");

      return `${dividerHtml}${cardsHtml}`;
    })
    .join("");
}

function applyDeckHeroBg(bgUrl) {
  const hero = $("deck-detail-hero");
  if (bgUrl) {
    hero.style.backgroundImage = `url("${bgUrl}")`;
  } else {
    hero.style.backgroundImage = "none";
  }
}

let currentDeckHistory = [];
let currentDeckCards = [];
let currentDeckChangelog = [];
let deckGroupMode = "type";
let deckViewMode = "list";
let deckSortMode = "alpha";

document.querySelectorAll(".deck-subtab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const targetId = btn.dataset.subtab;
    document.querySelectorAll(".deck-subtab-btn").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".deck-subpanel").forEach((p) => {
      p.classList.toggle("hidden", p.id !== targetId);
      p.classList.toggle("active", p.id === targetId);
    });
    if (targetId === "deck-sub-stats") {
      const scroller = $("deck-trend-scroll");
      if (scroller) scroller.scrollLeft = scroller.scrollWidth;
    }
  });
});

function switchDeckSubtab(targetId) {
  const btn = document.querySelector(`.deck-subtab-btn[data-subtab="${targetId}"]`);
  if (btn) btn.click();
}

$("btn-group-type")?.addEventListener("click", () => {
  deckGroupMode = "type";
  $("btn-group-type").classList.add("active");
  $("btn-group-tag").classList.remove("active");
  renderDeckCardsList(currentDeckCards);
});

$("btn-group-tag")?.addEventListener("click", () => {
  deckGroupMode = "tag";
  $("btn-group-tag").classList.add("active");
  $("btn-group-type").classList.remove("active");
  renderDeckCardsList(currentDeckCards);
});

$("deck-sort-select")?.addEventListener("change", (e) => {
  deckSortMode = e.target.value || "alpha";
  renderDeckCardsList(currentDeckCards);
});

$("btn-view-list")?.addEventListener("click", () => {
  deckViewMode = "list";
  $("btn-view-list").classList.add("active");
  $("btn-view-grid").classList.remove("active");
  renderDeckCardsList(currentDeckCards);
});

$("btn-view-grid")?.addEventListener("click", () => {
  deckViewMode = "grid";
  $("btn-view-grid").classList.add("active");
  $("btn-view-list").classList.remove("active");
  renderDeckCardsList(currentDeckCards);
});

window.openDeckDetail = async function (deckId) {
  const deck = myDecks.find((d) => String(d.id) === String(deckId));
  if (!deck) return;

  selectedDeckId = deck.id;
  currentDeckChangelog = Array.isArray(deck.changelog_json)
    ? deck.changelog_json.map((e) => ({ ...e }))
    : [];
  const fmt = deck.format || deck.type || "Deck";
  $("deck-detail-title").textContent = deck.name || "Untitled";
  $("deck-detail-format").textContent = fmt;
  $("deck-detail-count").textContent = "";
  $("deck-detail-price")?.classList.add("hidden");
  applyDeckHeroBg(extractDeckImageUrl(deck) || deck._resolvedArtUrl || "");
  setStatus($("deck-status"), "");
  $("deck-search-dropdown")?.classList.add("hidden");

  $("decks-list-view").classList.add("hidden");
  $("deck-detail-view").classList.remove("hidden");
  switchDeckSubtab("deck-sub-stats");

  await Promise.all([
    loadDeckHistory(deck.id),
    loadDeckCards(deck),
  ]);
};

$("deck-detail-title")?.addEventListener("click", async () => {
  if (!selectedDeckId) return;
  const deck = myDecks.find((d) => String(d.id) === String(selectedDeckId));
  if (!deck) return;
  const nextName = prompt("Rename deck:", deck.name || "");
  if (nextName === null) return;
  const clean = nextName.trim();
  if (!clean || clean === deck.name) return;

  const { error } = await sb
    .from("decks")
    .update({ name: clean })
    .eq("id", selectedDeckId)
    .eq("owner_id", currentUser.id);
  if (error) {
    alert(`Failed to rename deck: ${error.message}`);
    return;
  }
  deck.name = clean;
  $("deck-detail-title").textContent = clean;
  renderDecksList();
});

$("btn-back-to-decks")?.addEventListener("click", () => {
  selectedDeckId = null;
  currentDeckChangelog = [];
  currentDeckHistory = [];
  currentDeckCards = [];
  $("deck-search-dropdown")?.classList.add("hidden");
  $("deck-detail-view").classList.add("hidden");
  $("decks-list-view").classList.remove("hidden");
  renderDecksList();
});

$("btn-delete-deck")?.addEventListener("click", async () => {
  if (!selectedDeckId) return;
  const deck = myDecks.find((d) => String(d.id) === String(selectedDeckId));
  const dName = deck?.name || "this deck";
  if (!confirm(`Permanently delete "${dName}"? All cards and match history will be removed.`)) {
    return;
  }

  const targetId = selectedDeckId;
  await sb.from("deck_history").delete().eq("deck_id", targetId);
  await sb.from("deck_cards").delete().eq("deck_id", targetId);
  const { error } = await sb.from("decks").delete().eq("id", targetId);

  if (error) {
    alert(`Failed to delete deck: ${error.message}`);
    return;
  }

  selectedDeckId = null;
  currentDeckChangelog = [];
  currentDeckHistory = [];
  currentDeckCards = [];
  $("deck-detail-view").classList.add("hidden");
  $("decks-list-view").classList.remove("hidden");
  await loadDecks();
});

// ---- STATS & MATCH HISTORY (deck_history) ----
async function loadDeckHistory(deckId) {
  const { data, error } = await sb
    .from("deck_history")
    .select("id, played_on, match, win, created_at")
    .eq("deck_id", deckId)
    .order("played_on", { ascending: true });

  if (error) {
    setStatus($("deck-status"), error.message, "err");
    return;
  }

  currentDeckHistory = data || [];
  let sumM = 0;
  let sumW = 0;
  for (const r of currentDeckHistory) {
    const m = Math.max(0, Number(r.match || 0));
    const w = Math.max(0, Math.min(Number(r.win || 0), m));
    sumM += m;
    sumW += w;
  }
  decksStatsMap.set(String(deckId), { m: sumM, w: sumW });
  initDeckCalendarFromHistory();
  renderDeckStats();
  renderDeckHistoryList();
}

function renderDeckStats() {
  let totalMatches = 0;
  let totalWins = 0;

  for (const r of currentDeckHistory) {
    const m = Math.max(0, Number(r.match || 0));
    const w = Math.max(0, Math.min(Number(r.win || 0), m));
    totalMatches += m;
    totalWins += w;
  }

  const totalLosses = Math.max(0, totalMatches - totalWins);
  renderWinLossPie(totalWins, totalLosses);
  renderWinrateTrend();
}

function renderWinLossPie(wins, losses) {
  const box = $("deck-pie-container");
  const total = wins + losses;
  if (!total) {
    box.innerHTML = `<p class="muted">No matches logged yet.</p>`;
    return;
  }

  const winPct = (wins / total) * 100;
  const r = 42;
  const circ = 2 * Math.PI * r;
  const winDash = (winPct / 100) * circ;

  box.innerHTML = `
    <div class="pie-row">
      <svg width="110" height="110" viewBox="0 0 110 110">
        <circle cx="55" cy="55" r="${r}" fill="none" stroke="#ef4444" stroke-width="14"></circle>
        <circle cx="55" cy="55" r="${r}" fill="none" stroke="#22c55e" stroke-width="14"
          stroke-dasharray="${winDash.toFixed(1)} ${circ.toFixed(1)}"
          transform="rotate(-90 55 55)"></circle>
        <text x="55" y="60" text-anchor="middle" fill="#f8fafc" font-size="16" font-weight="700">
          ${Math.round(winPct)}%
        </text>
      </svg>
      <div class="pie-legend">
        <div><span class="legend-dot" style="background:#22c55e"></span>Wins: <strong>${wins}</strong></div>
        <div><span class="legend-dot" style="background:#ef4444"></span>Losses: <strong>${losses}</strong></div>
        <div class="muted" style="font-size:12px;">Total matches: <strong>${total}</strong></div>
      </div>
    </div>
  `;
}

let trendChartPoints = [];
let selectedTrendIdx = -1;

function formatShortDate(ymd) {
  const parts = String(ymd || "").slice(0, 10).split("-");
  if (parts.length !== 3) return ymd;
  return `${parts[2]}/${parts[1]}`;
}

function formatFullDate(ymd) {
  const parts = String(ymd || "").slice(0, 10).split("-");
  if (parts.length !== 3) return ymd;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function updateTrendDetailBar(idx) {
  const bar = $("deck-trend-detail");
  if (!bar) return;
  const p = trendChartPoints[idx];
  if (!p) {
    bar.innerHTML = `<span class="muted">No data available</span>`;
    return;
  }
  bar.innerHTML = `
    <span><strong>${escapeHtml(formatFullDate(p.day))}</strong> · ${p.dayW}W/${p.dayM}M</span>
    <span class="trend-detail-wr">Total: ${p.cumW}W/${p.cumM}M (${Math.round(p.wr)}%)</span>
  `;
}

window.selectTrendPoint = function (idx) {
  if (idx < 0 || idx >= trendChartPoints.length) return;
  selectedTrendIdx = idx;
  renderWinrateTrendSvg(false);
  updateTrendDetailBar(idx);
};

function renderWinrateTrend() {
  const box = $("deck-trend-container");
  const bar = $("deck-trend-detail");
  const shell = $("deck-trend-shell");

  if (!currentDeckHistory.length) {
    trendChartPoints = [];
    selectedTrendIdx = -1;
    if (bar) bar.innerHTML = `<span class="muted">Log at least one session</span>`;
    if (shell) shell.classList.add("hidden");
    box.innerHTML = "";
    return;
  }

  if (shell) shell.classList.remove("hidden");

  const byDay = new Map();
  for (const r of currentDeckHistory) {
    const day = String(r.played_on || "").slice(0, 10);
    if (!day) continue;
    const prev = byDay.get(day) || { m: 0, w: 0 };
    const m = Math.max(0, Number(r.match || 0));
    const w = Math.max(0, Math.min(Number(r.win || 0), m));
    byDay.set(day, { m: prev.m + m, w: prev.w + w });
  }

  const days = Array.from(byDay.keys()).sort();
  let cumM = 0;
  let cumW = 0;
  trendChartPoints = days.map((day) => {
    const d = byDay.get(day);
    cumM += d.m;
    cumW += d.w;
    return {
      day,
      dayM: d.m,
      dayW: d.w,
      cumM,
      cumW,
      wr: cumM > 0 ? (cumW / cumM) * 100 : 0,
    };
  });

  selectedTrendIdx = trendChartPoints.length - 1;
  renderWinrateTrendSvg(true);
  updateTrendDetailBar(selectedTrendIdx);
}

function renderWinrateTrendSvg(autoScrollToEnd = false) {
  const box = $("deck-trend-container");
  const scroller = $("deck-trend-scroll");
  const points = trendChartPoints;
  if (!points.length || !box) return;

  const prevScrollLeft = scroller ? scroller.scrollLeft : 0;

  const visibleW = Math.max(240, scroller ? scroller.clientWidth : 280);
  const padL = 18;
  const padR = 18;
  const padT = 12;
  const padB = 22;
  const H = 132;
  const plotH = H - padT - padB;

  const stepX = points.length <= 10
    ? (points.length === 1 ? 0 : (visibleW - padL - padR) / (points.length - 1))
    : Math.max(30, (visibleW - padL - padR) / 9);

  const W = points.length <= 10
    ? visibleW
    : Math.round(padL + padR + (points.length - 1) * stepX);

  const coords = points.map((p, i) => {
    const x = points.length === 1 ? W / 2 : padL + i * stepX;
    const y = padT + plotH - (p.wr / 100) * plotH;
    return { x, y, ...p };
  });

  const gridHtml = [0, 50, 100]
    .map((pct) => {
      const y = padT + plotH - (pct / 100) * plotH;
      const dash = pct === 50
        ? `stroke-dasharray="4,3" stroke="rgba(148,163,184,0.35)"`
        : `stroke="rgba(255,255,255,0.08)"`;
      return `<line x1="0" y1="${y.toFixed(1)}" x2="${W}" y2="${y.toFixed(1)}" ${dash} />`;
    })
    .join("");

  let lastLabelX = -999;
  const xLabelsHtml = coords
    .map((c, i) => {
      const isEdge = i === 0 || i === coords.length - 1;
      if (!isEdge && c.x - lastLabelX < 44) return "";
      if (isEdge && i === coords.length - 1 && c.x - lastLabelX < 32) return "";
      lastLabelX = c.x;
      return `<text x="${c.x.toFixed(1)}" y="${H - 5}" text-anchor="middle" fill="#94a3b8" font-size="9">${escapeHtml(formatShortDate(c.day))}</text>`;
    })
    .join("");

  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaPath =
    points.length > 1
      ? `M ${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} L ${coords
          .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
          .join(" L ")} L ${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
      : "";

  const selectedC = coords[selectedTrendIdx];
  const guideLine = selectedC
    ? `<line x1="${selectedC.x.toFixed(1)}" y1="${padT}" x2="${selectedC.x.toFixed(1)}" y2="${padT + plotH}" stroke="rgba(56,189,248,0.45)" stroke-dasharray="3,3" />`
    : "";

  const dotsHtml = coords
    .map((c, i) => {
      const isSel = i === selectedTrendIdx;
      const r = isSel ? 5 : 3.2;
      const fill = isSel ? "#ffffff" : "#22c55e";
      const stroke = isSel ? "#38bdf8" : "#0f172a";
      return `
        <g onclick="selectTrendPoint(${i})" style="cursor:pointer;">
          <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="14" fill="transparent"></circle>
          <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="2"></circle>
        </g>
      `;
    })
    .join("");

  box.innerHTML = `
    <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="display:block;">
      <defs>
        <linearGradient id="wrAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#22c55e" stop-opacity="0.30" />
          <stop offset="100%" stop-color="#22c55e" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      ${gridHtml}
      ${areaPath ? `<path d="${areaPath}" fill="url(#wrAreaGrad)" />` : ""}
      ${points.length > 1 ? `<polyline fill="none" stroke="#22c55e" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" points="${polyline}" />` : ""}
      ${guideLine}
      ${dotsHtml}
      ${xLabelsHtml}
    </svg>
  `;

  if (scroller) {
    if (autoScrollToEnd) {
      scroller.scrollLeft = scroller.scrollWidth;
    } else {
      scroller.scrollLeft = prevScrollLeft;
    }
  }
}

let deckCalYear = new Date().getFullYear();
let deckCalMonth = new Date().getMonth(); // 0..11
let deckCalSelectedDay = new Date().toISOString().slice(0, 10);

function initDeckCalendarFromHistory() {
  if (currentDeckHistory.length > 0) {
    const last = currentDeckHistory[currentDeckHistory.length - 1];
    const ymd = String(last.played_on || "").slice(0, 10);
    const parts = ymd.split("-").map((n) => parseInt(n, 10));
    if (parts.length === 3 && !parts.some(Number.isNaN)) {
      deckCalYear = parts[0];
      deckCalMonth = parts[1] - 1;
      deckCalSelectedDay = ymd;
      return;
    }
  }
  const now = new Date();
  deckCalYear = now.getFullYear();
  deckCalMonth = now.getMonth();
  deckCalSelectedDay = now.toISOString().slice(0, 10);
}

window.shiftDeckCalMonth = function (delta) {
  deckCalMonth += delta;
  if (deckCalMonth < 0) {
    deckCalMonth = 11;
    deckCalYear -= 1;
  } else if (deckCalMonth > 11) {
    deckCalMonth = 0;
    deckCalYear += 1;
  }
  renderDeckHistoryList();
};

window.selectDeckCalDay = function (ymd) {
  deckCalSelectedDay = ymd;
  if ($("deck-date")) $("deck-date").value = ymd;
  renderDeckHistoryList();
};

function renderDeckHistoryList() {
  const container = $("deck-history-list");
  if (!container) return;
  container.classList.add("is-calendar");

  const byDay = new Map();
  for (const r of currentDeckHistory) {
    const day = String(r.played_on || "").slice(0, 10);
    if (!day) continue;
    if (!byDay.has(day)) byDay.set(day, { entries: [], m: 0, w: 0 });
    const rec = byDay.get(day);
    const m = Math.max(0, Number(r.match || 0));
    const w = Math.max(0, Math.min(Number(r.win || 0), m));
    rec.entries.push(r);
    rec.m += m;
    rec.w += w;
  }

  const monthDate = new Date(deckCalYear, deckCalMonth, 1);
  const monthLabel = monthDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const daysInMonth = new Date(deckCalYear, deckCalMonth + 1, 0).getDate();
  const firstDow = (monthDate.getDay() + 6) % 7; // Monday = 0

  const pad2 = (n) => String(n).padStart(2, "0");
  const cells = [];
  for (let i = 0; i < firstDow; i++) {
    cells.push(`<div class="ms-cal-cell empty"></div>`);
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const ymd = `${deckCalYear}-${pad2(deckCalMonth + 1)}-${pad2(d)}`;
    const rec = byDay.get(ymd);
    const hasGames = Boolean(rec && rec.m > 0);
    const isSel = deckCalSelectedDay === ymd;
    let badgeHtml = "";
    if (hasGames) {
      const wr = (rec.w / rec.m) * 100;
      const cls = wr >= 50 ? "win" : "loss";
      badgeHtml = `<span class="ms-cal-day-badge ${cls}">${rec.w}/${rec.m}</span>`;
    }
    cells.push(`
      <button type="button" class="ms-cal-cell ${hasGames ? "has-games" : ""} ${isSel ? "selected" : ""}" onclick="selectDeckCalDay('${ymd}')">
        <span class="ms-cal-day-num">${d}</span>
        ${badgeHtml}
      </button>
    `);
  }

  const selRec = byDay.get(deckCalSelectedDay);
  const selDateLabel = formatFullDate(deckCalSelectedDay);
  let detailBody = `<p class="muted" style="margin:0;font-size:12px;">No matches logged on this day.</p>`;
  let detailSummary = "";
  if (selRec && selRec.entries.length > 0) {
    const dayWr = selRec.m > 0 ? Math.round((selRec.w / selRec.m) * 100) : 0;
    detailSummary = `<strong style="color:#38bdf8;">${selRec.w}W / ${selRec.m}M (${dayWr}%)</strong>`;
    detailBody = selRec.entries
      .map((r) => {
        const m = Math.max(0, Number(r.match || 0));
        const w = Math.max(0, Math.min(Number(r.win || 0), m));
        const wr = m > 0 ? Math.round((w / m) * 100) : 0;
        return `
          <div class="history-row">
            <div class="history-score">${w}W / ${m}M (${wr}%)</div>
            <button type="button" class="history-del-btn" onclick="deleteDeckHistoryEntry('${escapeHtml(r.id)}')">Delete</button>
          </div>
        `;
      })
      .join("");
  }

  container.innerHTML = `
    <div class="ms-cal-header">
      <button type="button" class="ms-cal-nav-btn" onclick="shiftDeckCalMonth(-1)">‹</button>
      <span class="ms-cal-month-label">${escapeHtml(monthLabel)}</span>
      <button type="button" class="ms-cal-nav-btn" onclick="shiftDeckCalMonth(1)">›</button>
    </div>
    <div class="ms-cal-weekdays">
      <span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span>
    </div>
    <div class="ms-cal-grid">${cells.join("")}</div>
    <div class="ms-cal-day-detail">
      <div class="ms-cal-detail-head">
        <strong>${escapeHtml(selDateLabel)}</strong>
        <span>${detailSummary}</span>
      </div>
      ${detailBody}
    </div>
  `;
}

window.deleteDeckHistoryEntry = async function (entryId) {
  if (!entryId || !confirm("Delete this session?")) return;
  const { error } = await sb.from("deck_history").delete().eq("id", entryId);
  if (error) {
    setStatus($("deck-status"), error.message, "err");
    return;
  }
  await loadDeckHistory(selectedDeckId);
};

$("btn-save-deck-match")?.addEventListener("click", async () => {
  const matches = Math.max(1, parseInt($("deck-matches").value || "1", 10));
  const wins = Math.max(0, Math.min(parseInt($("deck-wins").value || "0", 10), matches));
  const playedOn = $("deck-date").value || new Date().toISOString().slice(0, 10);

  if (!selectedDeckId) {
    setStatus($("deck-status"), "Select a deck first.", "err");
    return;
  }

  setStatus($("deck-status"), "Saving...");

  const sameDayRows = currentDeckHistory.filter(
    (r) => String(r.played_on || "").slice(0, 10) === playedOn
  );

  let saveError = null;
  if (sameDayRows.length > 0) {
    const primary = sameDayRows[0];
    const existingM = sameDayRows.reduce((s, r) => s + Math.max(0, Number(r.match || 0)), 0);
    const existingW = sameDayRows.reduce(
      (s, r) => s + Math.max(0, Math.min(Number(r.win || 0), Number(r.match || 0))),
      0
    );

    const { error } = await sb
      .from("deck_history")
      .update({
        match: existingM + matches,
        win: existingW + wins,
      })
      .eq("id", primary.id);
    saveError = error;

    if (!saveError && sameDayRows.length > 1) {
      const extraIds = sameDayRows.slice(1).map((r) => r.id).filter(Boolean);
      if (extraIds.length) {
        await sb.from("deck_history").delete().in("id", extraIds);
      }
    }
  } else {
    const { error } = await sb.from("deck_history").insert({
      deck_id: selectedDeckId,
      user_id: currentUser.id,
      played_on: playedOn,
      match: matches,
      win: wins,
    });
    saveError = error;
  }

  if (saveError) {
    setStatus($("deck-status"), saveError.message, "err");
    return;
  }

  if (currentDeckChangelog.length > 0 && !currentDeckChangelog[0].locked_by_match) {
    currentDeckChangelog[0] = { ...currentDeckChangelog[0], locked_by_match: true };
    const deck = myDecks.find((d) => String(d.id) === String(selectedDeckId));
    if (deck) deck.changelog_json = currentDeckChangelog;
    await sb.from("decks").update({ changelog_json: currentDeckChangelog }).eq("id", selectedDeckId);
  }

  $("deck-wins").value = "0";
  setStatus(
    $("deck-status"),
    sameDayRows.length > 0 ? "Daily session updated!" : "Match saved!",
    "ok"
  );
  await loadDeckHistory(selectedDeckId);
});

// ---- MANA SVG, CARD LIST, PRICES, TAGS, PROXY & GRID ----
let deckSearchResults = [];
let deckSearchTimer = null;
let changeCmdResults = [];
let activeDetailCardIdx = -1;
let activeCardPrints = [];

function manaSymbolToSvgUrl(sym) {
  const clean = String(sym || "").toUpperCase().replaceAll("/", "");
  return `https://svgs.scryfall.io/card-symbols/${encodeURIComponent(clean)}.svg`;
}

function renderManaPipsHtml(manaCost) {
  const raw = String(manaCost || "");
  const tokens = raw.match(/\{([^}]+)\}/g) || [];
  return tokens
    .map((t) => {
      const sym = t.slice(1, -1).toUpperCase();
      const url = manaSymbolToSvgUrl(sym);
      return `<img class="mana-svg" src="${url}" alt="{${escapeHtml(sym)}}" loading="lazy" />`;
    })
    .join("");
}

function extractCommanderColorIdentity(cards) {
  const order = ["W", "U", "B", "R", "G"];
  const commanders = (cards || []).filter((c) => c && c.is_commander);
  if (!commanders.length) return [];

  const found = new Set();
  for (const cmd of commanders) {
    if (Array.isArray(cmd.color_identity) && cmd.color_identity.length > 0) {
      cmd.color_identity.forEach((col) => {
        const u = String(col || "").toUpperCase();
        if (order.includes(u)) found.add(u);
      });
    } else {
      const txt = `${cmd.mana_cost || ""} ${cmd.oracle_text || ""}`;
      const tokens = txt.match(/\{([^}]+)\}/g) || [];
      for (const t of tokens) {
        for (const ch of t.slice(1, -1).toUpperCase()) {
          if (order.includes(ch)) found.add(ch);
        }
      }
    }
  }
  const ordered = order.filter((c) => found.has(c));
  return ordered.length ? ordered : ["C"];
}

function updateDeckCommanderCiUi() {
  const ci = extractCommanderColorIdentity(currentDeckCards);
  const ciEl = $("deck-detail-ci");
  if (ciEl) {
    ciEl.innerHTML = ci
      .map((sym) => `<img class="mana-svg" src="${manaSymbolToSvgUrl(sym)}" alt="${sym}" />`)
      .join("");
  }
}

function mergeDeckCardsWithJson(dbRows, jsonRows) {
  const jsonById = new Map();
  const jsonByName = new Map();
  if (Array.isArray(jsonRows)) {
    for (const jc of jsonRows) {
      if (!jc || typeof jc !== "object") continue;
      if (jc.scryfall_id) jsonById.set(String(jc.scryfall_id), jc);
      if (jc.name) jsonByName.set(String(jc.name).toLowerCase(), jc);
    }
  }

  const normalizeTagsList = (rawTags) => {
    const arr = Array.isArray(rawTags) ? rawTags : [];
    return Array.from(new Set(arr.map(normalizeTag).filter(Boolean)));
  };

  if (Array.isArray(dbRows) && dbRows.length > 0) {
    return dbRows.map((r) => {
      const meta =
        (r.scryfall_id && jsonById.get(String(r.scryfall_id))) ||
        (r.name && jsonByName.get(String(r.name).toLowerCase())) ||
        {};
      const setCode = String(meta.set || meta.set_code || "").trim().toLowerCase();
      const merged = {
        ...meta,
        ...r,
        mana_cost: r.mana_cost || meta.mana_cost || "",
        oracle_text: r.oracle_text || meta.oracle_text || "",
        card_image_url: meta.card_image_url || toNormalCardUrl(r.image_url || ""),
        set: setCode,
        set_code: setCode.toUpperCase(),
        set_name: meta.set_name || "",
        collector_number: meta.collector_number || "",
        foil: Boolean(meta.foil),
        price_eur: meta.price_eur ?? null,
        is_proxy: Boolean(meta.is_proxy ?? meta.proxy),
        tags: normalizeTagsList(meta.tags),
      };
      merged.color_identity = resolveCardColorIdentity(merged);
      return merged;
    });
  }

  if (Array.isArray(jsonRows) && jsonRows.length > 0) {
    return jsonRows.map((jc) => {
      const setCode = String(jc.set || jc.set_code || "").trim().toLowerCase();
      const merged = {
        ...jc,
        card_image_url: jc.card_image_url || toNormalCardUrl(jc.image_url || ""),
        set: setCode,
        set_code: setCode.toUpperCase(),
        set_name: jc.set_name || "",
        collector_number: jc.collector_number || "",
        foil: Boolean(jc.foil),
        price_eur: jc.price_eur ?? null,
        is_proxy: Boolean(jc.is_proxy ?? jc.proxy),
        tags: normalizeTagsList(jc.tags),
      };
      merged.color_identity = resolveCardColorIdentity(merged);
      return merged;
    });
  }

  return [];
}

async function syncDeckCardsJson(deckId, extraFields = {}) {
  const deck = myDecks.find((d) => String(d.id) === String(deckId));
  const payload = currentDeckCards.map((c) => {
    const setLower = String(c.set || c.set_code || "").trim().toLowerCase();
    return {
      scryfall_id: c.scryfall_id || "",
      name: c.name || "",
      type_line: c.type_line || "",
      oracle_text: c.oracle_text || "",
      mana_cost: c.mana_cost || "",
      image_url: c.image_url || "",
      card_image_url: c.card_image_url || toNormalCardUrl(c.image_url || ""),
      color_identity: resolveCardColorIdentity(c),
      set: setLower,
      set_code: setLower.toUpperCase(),
      set_name: c.set_name || "",
      collector_number: c.collector_number || "",
      foil: Boolean(c.foil),
      price_eur: c.price_eur ?? null,
      quantity: Math.max(1, Number(c.quantity || 1)),
      is_commander: Boolean(c.is_commander),
      is_proxy: Boolean(c.is_proxy),
      tags: Array.from(new Set((Array.isArray(c.tags) ? c.tags : []).map(normalizeTag).filter(Boolean))),
    };
  });

  if (deck) {
    deck.cards_json = payload;
    deck.changelog_json = currentDeckChangelog;
    if (extraFields.bg_image_url) deck.bg_image_url = extraFields.bg_image_url;
  }

  const updateBody = {
    cards_json: payload,
    changelog_json: currentDeckChangelog,
    ...extraFields,
  };

  const { error } = await sb.from("decks").update(updateBody).eq("id", deckId);
  if (error) {
    await sb
      .from("decks")
      .update({ cards_json: payload, changelog_json: currentDeckChangelog })
      .eq("id", deckId);
  }
}

async function loadDeckCards(deck) {
  setStatus($("deck-cards-status"), "Loading card list...");
  $("deck-cards-list").innerHTML = "";
  $("deck-search-results").innerHTML = "";
  $("deck-search-dropdown")?.classList.add("hidden");
  setStatus($("deck-search-status"), "");
  if ($("deck-card-search-input")) $("deck-card-search-input").value = "";

  const { data, error } = await sb
    .from("deck_cards")
    .select("id, name, type_line, oracle_text, mana_cost, image_url, quantity, is_commander, scryfall_id")
    .eq("deck_id", deck.id);

  currentDeckCards = mergeDeckCardsWithJson(error ? [] : data, deck.cards_json);
  updateDeckCardCountAndCi();
  setStatus($("deck-cards-status"), "");
  renderDeckCardsList(currentDeckCards);

  fetchMissingDeckPrices(deck.id);
}

async function fetchMissingDeckPrices(deckId) {
  const missing = [];
  for (const c of currentDeckCards) {
    const key = String(c.scryfall_id || c.name || "").toLowerCase();
    if (c.price_eur !== null && c.price_eur !== undefined) continue;
    if (cardPriceCache.has(key)) {
      c.price_eur = cardPriceCache.get(key);
      continue;
    }
    missing.push(c);
  }

  updateDeckTotalPriceBadge();
  if (!missing.length) {
    renderDeckCardsList(currentDeckCards);
    return;
  }

  for (let i = 0; i < missing.length; i += 75) {
    if (selectedDeckId !== deckId) return;
    const chunk = missing.slice(i, i + 75);
    const identifiers = chunk
      .map((c) => {
        if (c.scryfall_id && /^[0-9a-f-]{36}$/i.test(c.scryfall_id)) {
          return { id: c.scryfall_id };
        }
        const cleanName = String(c.name || "").split("//")[0].trim();
        return cleanName ? { name: cleanName } : null;
      })
      .filter(Boolean);

    if (!identifiers.length) continue;

    try {
      const resp = await fetch("https://api.scryfall.com/cards/collection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifiers }),
      });
      if (!resp.ok) continue;
      const body = await resp.json();
      const byId = new Map();
      const byName = new Map();
      for (const sc of body.data || []) {
        const p = extractScryfallEurPrice(sc, false);
        if (sc.id) byId.set(String(sc.id), { p, sc });
        if (sc.name) {
          byName.set(String(sc.name).toLowerCase(), { p, sc });
          byName.set(String(sc.name).split("//")[0].trim().toLowerCase(), { p, sc });
        }
      }

      for (const c of chunk) {
        const hit =
          (c.scryfall_id && byId.get(String(c.scryfall_id))) ||
          byName.get(String(c.name || "").toLowerCase()) ||
          byName.get(String(c.name || "").split("//")[0].trim().toLowerCase());
        if (hit) {
          c.price_eur = hit.p;
          if (!c.card_image_url) {
            c.card_image_url =
              hit.sc.image_uris?.normal || hit.sc.card_faces?.[0]?.image_uris?.normal || "";
          }
          if (!c.set_code && hit.sc.set) {
            c.set = hit.sc.set.toLowerCase();
            c.set_code = hit.sc.set.toUpperCase();
          }
          if (!c.set_name && hit.sc.set_name) c.set_name = hit.sc.set_name;
          if (!c.collector_number && hit.sc.collector_number) c.collector_number = hit.sc.collector_number;
          if ((!c.color_identity || !c.color_identity.length) && Array.isArray(hit.sc.color_identity)) {
            c.color_identity = hit.sc.color_identity;
          }
          const key = String(c.scryfall_id || c.name || "").toLowerCase();
          cardPriceCache.set(key, hit.p);
        }
      }
    } catch {
      // ignore
    }
  }

  if (selectedDeckId === deckId) {
    updateDeckCardCountAndCi();
    renderDeckCardsList(currentDeckCards);
  }
}

function updateDeckTotalPriceBadge() {
  const badge = $("deck-detail-price");
  if (!badge) return;
  let total = 0;
  let hasAny = false;
  for (const c of currentDeckCards) {
    if (c.is_proxy) continue;
    if (c.price_eur !== null && c.price_eur !== undefined && !Number.isNaN(Number(c.price_eur))) {
      total += Number(c.price_eur) * Math.max(1, Number(c.quantity || 1));
      hasAny = true;
    }
  }
  if (hasAny) {
    badge.textContent = `€ ${total.toFixed(2)}`;
    badge.classList.remove("hidden");
  } else {
    badge.classList.add("hidden");
  }
}

function updateDeckCardCountAndCi() {
  const totalCount = currentDeckCards.reduce((acc, c) => acc + Math.max(1, Number(c.quantity || 1)), 0);
  $("deck-detail-count").textContent = totalCount > 0 ? `${totalCount} cards` : "";
  updateDeckTotalPriceBadge();
  updateDeckCommanderCiUi();
}

function getCardCategory(card) {
  if (card.is_commander) return "Commander";
  const tl = String(card.type_line || "").toLowerCase();
  if (tl.includes("creature")) return "Creatures";
  if (tl.includes("planeswalker")) return "Planeswalkers";
  if (tl.includes("instant")) return "Instants";
  if (tl.includes("sorcery")) return "Sorceries";
  if (tl.includes("artifact")) return "Artifacts";
  if (tl.includes("enchantment")) return "Enchantments";
  if (tl.includes("battle")) return "Battles";
  if (tl.includes("land")) return "Lands";
  return "Other";
}

function buildGroupedDeckSections(cards) {
  const groups = new Map();

  if (deckGroupMode === "tag") {
    cards.forEach((c, idx) => {
      const item = { ...c, _idx: idx };
      if (c.is_commander) {
        if (!groups.has("Commander")) groups.set("Commander", []);
        groups.get("Commander").push(item);
        return;
      }
      const tags = Array.isArray(c.tags) && c.tags.length > 0 ? c.tags : ["Untagged"];
      tags.forEach((tg) => {
        if (!groups.has(tg)) groups.set(tg, []);
        groups.get(tg).push(item);
      });
    });

    const keys = Array.from(groups.keys()).sort((a, b) => {
      if (a === "Commander") return -1;
      if (b === "Commander") return 1;
      if (a === "Untagged") return 1;
      if (b === "Untagged") return -1;
      return a.localeCompare(b, "en");
    });

    return keys.map((k) => ({ title: k, list: groups.get(k) }));
  }

  const order = [
    "Commander", "Creatures", "Planeswalkers", "Instants",
    "Sorceries", "Artifacts", "Enchantments", "Battles", "Lands", "Other",
  ];
  cards.forEach((c, idx) => {
    const cat = getCardCategory(c);
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push({ ...c, _idx: idx });
  });

  return order
    .filter((cat) => groups.has(cat))
    .map((cat) => ({ title: cat, list: groups.get(cat) }));
}

function parseCmcFromManaCost(manaCost) {
  const front = String(manaCost || "").split("//")[0].trim();
  if (!front) return 0;
  const tokens = front.match(/\{([^}]+)\}/g) || [];
  let cmc = 0;
  for (const t of tokens) {
    const sym = t.slice(1, -1).toUpperCase();
    if (/^\d+$/.test(sym)) cmc += parseInt(sym, 10);
    else if (sym === "X" || sym === "Y" || sym === "Z") cmc += 0;
    else if (sym.includes("/") && sym.split("/").includes("2")) cmc += 2;
    else cmc += 1;
  }
  return cmc;
}

function sortDeckCardsSlice(list) {
  const arr = list.slice();
  if (deckSortMode === "cmc") {
    return arr.sort((a, b) => {
      const ca = parseCmcFromManaCost(a.mana_cost);
      const cb = parseCmcFromManaCost(b.mana_cost);
      if (ca !== cb) return ca - cb;
      return String(a.name || "").localeCompare(String(b.name || ""), "en");
    });
  }
  if (deckSortMode === "price") {
    return arr.sort((a, b) => {
      const pa = Number(a.price_eur || 0) * Math.max(1, Number(a.quantity || 1));
      const pb = Number(b.price_eur || 0) * Math.max(1, Number(b.quantity || 1));
      if (pb !== pa) return pb - pa;
      return String(a.name || "").localeCompare(String(b.name || ""), "en");
    });
  }
  return arr.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "en"));
}

function renderDeckCardsList(cards) {
  const container = $("deck-cards-list");
  const curDeck = myDecks.find((d) => String(d.id) === String(selectedDeckId));
  const isCmdDeck = isCommanderFormat(curDeck?.format || curDeck?.type || "");
  const commandersList = cards.filter((c) => c && c.is_commander);
  const hasCommander = commandersList.length > 0;

  if (!cards.length && !isCmdDeck) {
    container.innerHTML = `<p class="muted">No cards in this deck yet. Use the search bar above to add some.</p>`;
    return;
  }

  const sections = buildGroupedDeckSections(cards);

  if (isCmdDeck && !hasCommander) {
    sections.unshift({ title: "Commander", list: [] });
  }

  if (deckViewMode === "grid") {
    container.innerHTML = `<div class="deck-visual-columns">${sections
      .map((sec) => {
        const list = sortDeckCardsSlice(sec.list);
        const catCount = list.reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0);
        const isCmdCol = sec.title === "Commander";
        const cmdActionBtn =
          isCmdCol && isCmdDeck
            ? `<button type="button" class="deck-cat-mini-btn" onclick="openChangeCommanderModal(1)">${hasCommander ? "Edit" : "Choose"}</button>`
            : "";
        const stackItems = list.length
          ? list
              .map((c) => {
                const qty = Math.max(1, Number(c.quantity || 1));
                const imgUrl = c.card_image_url || toNormalCardUrl(c.image_url || "");
                return `
                  <div class="deck-stack-item" onclick="openCardPreview(${c._idx})">
                    ${imgUrl
                      ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(c.name || "")}" loading="lazy" />`
                      : `<div class="deck-stack-fallback">${escapeHtml(c.name || "")}</div>`}
                    ${qty > 1 ? `<span class="deck-stack-qty">${qty}x</span>` : ""}
                    ${c.is_proxy ? `<span class="deck-stack-proxy">PROXY</span>` : ""}
                  </div>
                `;
              })
              .join("")
          : `<p class="muted" style="font-size:12px;margin:4px 0;">No commander set.</p>`;

        return `
          <div class="deck-stack-col ${isCmdCol ? "is-commander-col" : ""}">
            <div class="deck-cat-title">
              <span>${escapeHtml(sec.title)}</span>
              <span class="deck-cat-right">${cmdActionBtn}<span>${catCount}</span></span>
            </div>
            <div class="deck-stack-cards">${stackItems}</div>
          </div>
        `;
      })
      .join("")}</div>`;
    return;
  }

  container.innerHTML = sections
    .map((sec) => {
      const list = sortDeckCardsSlice(sec.list);
      const catCount = list.reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0);
      const isCmdSec = sec.title === "Commander";
      const addPartnerBtn = "";

      let rows = "";
      if (isCmdSec && !list.length) {
        rows = `
          <div class="deck-card-row">
            <div class="deck-card-main">
              <span class="muted">No commander set</span>
            </div>
            <button type="button" class="deck-cmd-inline-btn" onclick="openChangeCommanderModal(1)">Choose</button>
          </div>
        `;
      } else {
        rows = list
          .map((c, rowIdx) => {
            const qty = Math.max(1, Number(c.quantity || 1));
            const crown = c.is_commander ? "👑 " : "";
            const manaHtml = renderManaPipsHtml(c.mana_cost);
            const linePrice =
              c.is_proxy
                ? ""
                : c.price_eur !== null && c.price_eur !== undefined
                  ? `<span class="card-price-inline">${formatEur(Number(c.price_eur) * qty)}</span>`
                  : "";
            const proxyBadge = c.is_proxy ? `<span class="card-proxy-tag">PROXY</span>` : "";
            const targetSlot = rowIdx === 0 ? 1 : 2;
            const rightControlsHtml = c.is_commander
              ? `<button type="button" class="deck-cmd-inline-btn" onclick="openChangeCommanderModal(${targetSlot})">Change</button>`
              : `
                  <div class="deck-qty-controls">
                    <button type="button" class="deck-qty-btn" onclick="changeDeckCardQty(${c._idx}, -1)">−</button>
                    <span class="deck-qty-num" data-card-qty-idx="${c._idx}">${qty}</span>
                    <button type="button" class="deck-qty-btn" onclick="changeDeckCardQty(${c._idx}, 1)">+</button>
                  </div>
                `;
            return `
              <div class="deck-card-row">
                <div class="deck-card-main" onclick="openCardPreview(${c._idx})">
                  <div class="deck-card-name-line">
                    <span class="deck-card-name">${crown}${escapeHtml(c.name || "")}</span>
                    ${proxyBadge}
                  </div>
                  <div class="deck-card-subline">
                    ${manaHtml ? `<div class="deck-card-mana">${manaHtml}</div>` : ""}
                    ${linePrice}
                  </div>
                </div>
                ${rightControlsHtml}
              </div>
            `;
          })
          .join("");
      }

      return `
        <div class="deck-cat-block">
          <div class="deck-cat-title">
            <span>${escapeHtml(sec.title)}</span>
            <span class="deck-cat-right">${addPartnerBtn}<span data-cat-count="${escapeHtml(sec.title)}">${catCount}</span></span>
          </div>
          ${rows}
        </div>
      `;
    })
    .join("");
}

window.changeDeckCardQty = async function (cardIdx, delta) {
  const card = currentDeckCards[cardIdx];
  if (!card || !selectedDeckId || card.is_commander) return;

  const curQty = Math.max(1, Number(card.quantity || 1));
  const newQty = curQty + delta;

  if (newQty <= 0) {
    if (!confirm(`Remove "${card.name}" from deck?`)) return;
    if (card.id) {
      const { error } = await sb.from("deck_cards").delete().eq("id", card.id);
      if (error) {
        setStatus($("deck-cards-status"), error.message, "err");
        return;
      }
    }
    currentDeckCards.splice(cardIdx, 1);
    currentDeckChangelog = applyCardDeltaToChangelog(
      currentDeckChangelog,
      currentDeckHistory,
      card.name,
      curQty,
      0
    );
    if (activeDetailCardIdx === cardIdx) {
      $("card-preview-modal")?.classList.add("hidden");
      activeDetailCardIdx = -1;
    }
    updateDeckCardCountAndCi();
    renderDeckCardsList(currentDeckCards);
    await syncDeckCardsJson(selectedDeckId);
    return;
  }

  card.quantity = newQty;
  document.querySelectorAll(`[data-card-qty-idx="${cardIdx}"]`).forEach((el) => {
    el.textContent = String(newQty);
  });
  if (activeDetailCardIdx === cardIdx && $("detail-qty-num")) {
    $("detail-qty-num").textContent = String(newQty);
  }

  const cat = getCardCategory(card);
  const catCount = currentDeckCards
    .filter((c) => getCardCategory(c) === cat)
    .reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0);
  const catEl = document.querySelector(`[data-cat-count="${cat}"]`);
  if (catEl) catEl.textContent = String(catCount);

  updateDeckCardCountAndCi();

  if (card.id) {
    const { error } = await sb.from("deck_cards").update({ quantity: newQty }).eq("id", card.id);
    if (error) {
      card.quantity = curQty;
      document.querySelectorAll(`[data-card-qty-idx="${cardIdx}"]`).forEach((el) => {
        el.textContent = String(curQty);
      });
      if (activeDetailCardIdx === cardIdx && $("detail-qty-num")) {
        $("detail-qty-num").textContent = String(curQty);
      }
      updateDeckCardCountAndCi();
      setStatus($("deck-cards-status"), error.message, "err");
      return;
    }
  }

  currentDeckChangelog = applyCardDeltaToChangelog(
    currentDeckChangelog,
    currentDeckHistory,
    card.name,
    curQty,
    newQty
  );
  await syncDeckCardsJson(selectedDeckId);
};

// ---- EDIT COMMANDERS (COMMANDER + PARTNER) ----
let changeCmdTimer = null;
let editCmdSlot1 = null;
let editCmdSlot2 = null;
let editActiveCmdSlot = 1;

function renderEditCommanderSlots() {
  const wrap = $("edit-cmd-slots");
  if (!wrap) return;

  const s1Name = editCmdSlot1?.name || "";
  const s2Name = editCmdSlot2?.name || "";

  wrap.innerHTML = `
    <div class="cmd-slot-card ${editActiveCmdSlot === 1 ? "active" : ""}" onclick="selectEditCmdSlot(1)">
      <div class="cmd-slot-top">
        <span class="cmd-slot-label">Commander</span>
        ${s1Name ? `<button type="button" class="cmd-slot-clear" onclick="event.stopPropagation(); clearEditCmdSlot(1)">×</button>` : ""}
      </div>
      <div class="cmd-slot-value ${s1Name ? "" : "empty"}">${s1Name ? `👑 ${escapeHtml(s1Name)}` : "Tap to pick..."}</div>
    </div>
    <div class="cmd-slot-card ${editActiveCmdSlot === 2 ? "active" : ""}" onclick="selectEditCmdSlot(2)">
      <div class="cmd-slot-top">
        <span class="cmd-slot-label">Partner (opt.)</span>
        ${s2Name ? `<button type="button" class="cmd-slot-clear" onclick="event.stopPropagation(); clearEditCmdSlot(2)">×</button>` : ""}
      </div>
      <div class="cmd-slot-value ${s2Name ? "" : "empty"}">${s2Name ? `👑 ${escapeHtml(s2Name)}` : "+ Add Partner"}</div>
    </div>
  `;

  const inp = $("change-cmd-input");
  if (inp) {
    inp.placeholder = editActiveCmdSlot === 1 ? "Search Commander..." : "Search Partner / Background...";
  }
}

window.selectEditCmdSlot = function (slot) {
  editActiveCmdSlot = slot === 2 ? 2 : 1;
  renderEditCommanderSlots();
  $("change-cmd-input")?.focus();
};

window.clearEditCmdSlot = function (slot) {
  if (slot === 1) {
    editCmdSlot1 = editCmdSlot2;
    editCmdSlot2 = null;
    editActiveCmdSlot = 1;
  } else {
    editCmdSlot2 = null;
    editActiveCmdSlot = 2;
  }
  renderEditCommanderSlots();
};

window.openChangeCommanderModal = function (initialSlot = 1) {
  const existingCmds = currentDeckCards.filter((c) => c && c.is_commander);
  editCmdSlot1 = existingCmds[0] || null;
  editCmdSlot2 = existingCmds[1] || null;
  editActiveCmdSlot = initialSlot === 2 ? 2 : 1;

  changeCmdResults = [];
  if ($("change-cmd-input")) $("change-cmd-input").value = "";
  if ($("change-cmd-results")) $("change-cmd-results").innerHTML = "";
  setStatus($("change-cmd-status"), "");
  renderEditCommanderSlots();
  $("commander-modal")?.classList.remove("hidden");
  setTimeout(() => $("change-cmd-input")?.focus(), 50);
};

$("btn-close-cmd-modal")?.addEventListener("click", () => {
  $("commander-modal")?.classList.add("hidden");
});

async function searchChangeCommander() {
  const q = ($("change-cmd-input")?.value || "").trim();
  const box = $("change-cmd-results");
  if (q.length < 2) {
    changeCmdResults = [];
    box.innerHTML = "";
    setStatus($("change-cmd-status"), "");
    return;
  }
  setStatus($("change-cmd-status"), "Searching Scryfall...");
  try {
    const resp = await fetch(
      `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`${q} is:commander`)}&unique=cards`
    );
    let json = resp.ok ? await resp.json() : null;
    if (!json || !json.data?.length) {
      const fb = await fetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=cards`);
      json = fb.ok ? await fb.json() : { data: [] };
    }
    changeCmdResults = (json.data || []).slice(0, 12);
    if (!changeCmdResults.length) {
      box.innerHTML = "";
      setStatus($("change-cmd-status"), "No commanders found.");
      return;
    }
    setStatus($("change-cmd-status"), "");
    const btnLabel = editActiveCmdSlot === 2 ? "Set Partner" : "Set Commander";
    box.innerHTML = changeCmdResults
      .map((c, i) => {
        const img = c.image_uris?.normal || c.card_faces?.[0]?.image_uris?.normal || "";
        const price = extractScryfallEurPrice(c, false);
        return `
          <div class="deck-search-tile">
            ${img ? `<img class="deck-search-tile-img" src="${escapeHtml(img)}" alt="${escapeHtml(c.name || "")}" loading="lazy" />` : `<div class="deck-search-tile-img"></div>`}
            <div class="deck-search-tile-name">${escapeHtml(c.name || "")}</div>
            <div class="deck-search-tile-price">${formatEur(price)}</div>
            <button type="button" class="deck-add-btn" onclick="pickEditCommander(${i})">${btnLabel}</button>
          </div>
        `;
      })
      .join("");
  } catch {
    setStatus($("change-cmd-status"), "Scryfall connection error.", "err");
  }
}

$("btn-change-cmd-search")?.addEventListener("click", searchChangeCommander);
$("change-cmd-input")?.addEventListener("input", () => {
  clearTimeout(changeCmdTimer);
  changeCmdTimer = setTimeout(searchChangeCommander, 350);
});

window.pickEditCommander = function (idx) {
  const sc = changeCmdResults[idx];
  if (!sc) return;

  const pickedName = String(sc.name || "").toLowerCase();
  if (editActiveCmdSlot === 1) {
    if (editCmdSlot2 && String(editCmdSlot2.name || "").toLowerCase() === pickedName) {
      editCmdSlot2 = null;
    }
    editCmdSlot1 = { _fromScryfall: true, sc, name: sc.name };
  } else {
    if (editCmdSlot1 && String(editCmdSlot1.name || "").toLowerCase() === pickedName) {
      setStatus($("change-cmd-status"), "Partner must be a different card.", "err");
      return;
    }
    if (!editCmdSlot1) {
      editCmdSlot1 = { _fromScryfall: true, sc, name: sc.name };
    } else {
      editCmdSlot2 = { _fromScryfall: true, sc, name: sc.name };
    }
  }

  $("change-cmd-results").innerHTML = "";
  if ($("change-cmd-input")) $("change-cmd-input").value = "";
  setStatus($("change-cmd-status"), "");
  renderEditCommanderSlots();
};

$("btn-save-commanders")?.addEventListener("click", async () => {
  if (!selectedDeckId) return;
  const chosenSlots = [editCmdSlot1, editCmdSlot2].filter(Boolean);
  const chosenNames = new Set(chosenSlots.map((s) => String(s.name || "").toLowerCase()));

  setStatus($("change-cmd-status"), "Saving commanders...");

  for (const c of currentDeckCards) {
    if (c.is_commander && !chosenNames.has(String(c.name || "").toLowerCase())) {
      c.is_commander = false;
      if (c.id) {
        await sb.from("deck_cards").update({ is_commander: false }).eq("id", c.id);
      }
    }
  }

  let newHeroArtUrl = "";

  for (let i = 0; i < chosenSlots.length; i++) {
    const slotObj = chosenSlots[i];
    if (!slotObj._fromScryfall) {
      slotObj.is_commander = true;
      slotObj.quantity = 1;
      if (i === 0 && !newHeroArtUrl) {
        newHeroArtUrl = toArtCropIfPossible(slotObj.image_url || slotObj.card_image_url || "");
      }
      continue;
    }

    const sc = slotObj.sc;
    const normalUrl = sc.image_uris?.normal || sc.card_faces?.[0]?.image_uris?.normal || "";
    const artUrl = sc.image_uris?.art_crop || sc.card_faces?.[0]?.image_uris?.art_crop || normalUrl;
    if (i === 0 && artUrl) newHeroArtUrl = artUrl;

    const manaCost = extractManaCostFromScryfall(sc);
    const oracleText = extractOracleTextFromScryfall(sc);
    const colorIdentity = resolveCardColorIdentity({
      color_identity: sc.color_identity,
      colors: sc.colors,
      mana_cost: manaCost,
      oracle_text: oracleText,
    });
    const priceEur = extractScryfallEurPrice(sc, false);
    const setLower = String(sc.set || "").trim().toLowerCase();

    const existing = currentDeckCards.find(
      (c) => String(c.name || "").toLowerCase() === String(sc.name || "").toLowerCase()
    );

    if (existing) {
      existing.is_commander = true;
      existing.quantity = 1;
      existing.mana_cost = manaCost || existing.mana_cost || "";
      existing.oracle_text = oracleText || existing.oracle_text || "";
      existing.color_identity = colorIdentity;
      if (existing.id) {
        await sb
          .from("deck_cards")
          .update({
            is_commander: true,
            quantity: 1,
            mana_cost: existing.mana_cost,
            oracle_text: existing.oracle_text,
          })
          .eq("id", existing.id);
      }
    } else {
      const newRow = {
        deck_id: selectedDeckId,
        scryfall_id: sc.id || "",
        name: sc.name || "",
        type_line: sc.type_line || "",
        oracle_text: oracleText,
        mana_cost: manaCost,
        image_url: normalUrl,
        quantity: 1,
        is_commander: true,
      };
      const { data: inserted } = await sb
        .from("deck_cards")
        .insert(newRow)
        .select("id, name, type_line, oracle_text, mana_cost, image_url, quantity, is_commander, scryfall_id")
        .single();

      currentDeckCards.unshift({
        ...(inserted || newRow),
        card_image_url: normalUrl,
        color_identity: colorIdentity,
        set: setLower,
        set_code: setLower.toUpperCase(),
        set_name: sc.set_name || "",
        collector_number: sc.collector_number || "",
        foil: false,
        price_eur: priceEur,
        is_proxy: false,
        tags: [],
      });

      currentDeckChangelog = applyCardDeltaToChangelog(
        currentDeckChangelog,
        currentDeckHistory,
        sc.name,
        0,
        1
      );
    }
  }

  if (newHeroArtUrl) applyDeckHeroBg(newHeroArtUrl);
  updateDeckCardCountAndCi();
  renderDeckCardsList(currentDeckCards);
  await syncDeckCardsJson(selectedDeckId, newHeroArtUrl ? { bg_image_url: newHeroArtUrl } : {});
  $("commander-modal")?.classList.add("hidden");
});

// ---- CARD SEARCH GRID & ADD CARD FROM SCRYFALL ----
async function performDeckCardSearch() {
  const input = $("deck-card-search-input");
  const rawQuery = (input?.value || "").trim();
  const dropdown = $("deck-search-dropdown");
  const resBox = $("deck-search-results");

  if (rawQuery.length < 2) {
    deckSearchResults = [];
    resBox.innerHTML = "";
    setStatus($("deck-search-status"), "");
    dropdown?.classList.add("hidden");
    return;
  }

  dropdown?.classList.remove("hidden");

  let q = rawQuery;
  const ci = extractCommanderColorIdentity(currentDeckCards);
  if (ci.length > 0) {
    const ciToken = ci.join("").toLowerCase();
    q = `${rawQuery} id<=${ciToken}`;
  }

  setStatus($("deck-search-status"), "Searching Scryfall...");
  try {
    const resp = await fetch(
      `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=cards`
    );
    if (!resp.ok) {
      deckSearchResults = [];
      resBox.innerHTML = "";
      setStatus($("deck-search-status"), "No cards found.");
      return;
    }
    const json = await resp.json();
    deckSearchResults = (json.data || []).slice(0, 12);
    setStatus($("deck-search-status"), "");

    resBox.innerHTML = deckSearchResults
      .map((c, i) => {
        const img =
          c.image_uris?.normal ||
          c.image_uris?.small ||
          c.card_faces?.[0]?.image_uris?.normal ||
          c.card_faces?.[0]?.image_uris?.small ||
          "";
        const price = extractScryfallEurPrice(c, false);
        return `
          <div class="deck-search-tile">
            ${img ? `<img class="deck-search-tile-img" src="${escapeHtml(img)}" alt="${escapeHtml(c.name || "")}" loading="lazy" />` : `<div class="deck-search-tile-img"></div>`}
            <div class="deck-search-tile-name">${escapeHtml(c.name || "")}</div>
            <div class="deck-search-tile-price">${formatEur(price)}</div>
            <button type="button" class="deck-add-btn" onclick="addCardToCurrentDeck(${i})">Add</button>
          </div>
        `;
      })
      .join("");
  } catch {
    setStatus($("deck-search-status"), "Scryfall connection error.", "err");
  }
}

$("btn-deck-card-search")?.addEventListener("click", performDeckCardSearch);
$("deck-card-search-input")?.addEventListener("input", () => {
  clearTimeout(deckSearchTimer);
  deckSearchTimer = setTimeout(performDeckCardSearch, 350);
});

$("deck-card-search-input")?.addEventListener("focus", () => {
  const val = ($("deck-card-search-input")?.value || "").trim();
  const dropdown = $("deck-search-dropdown");
  if (val.length >= 2 && dropdown) {
    dropdown.classList.remove("hidden");
    if (!deckSearchResults.length) {
      performDeckCardSearch();
    }
  }
});

document.addEventListener("click", (e) => {
  const searchCard = $("deck-search-card");
  const dropdown = $("deck-search-dropdown");
  if (!searchCard || !dropdown) return;
  if (!searchCard.contains(e.target)) {
    dropdown.classList.add("hidden");
  }
});

window.addCardToCurrentDeck = async function (resultIdx) {
  const sc = deckSearchResults[resultIdx];
  if (!sc || !selectedDeckId) return;

  const existingIdx = currentDeckCards.findIndex(
    (c) =>
      (sc.id && c.scryfall_id === sc.id) ||
      String(c.name || "").toLowerCase() === String(sc.name || "").toLowerCase()
  );

  if (existingIdx !== -1) {
    await changeDeckCardQty(existingIdx, 1);
    setStatus($("deck-search-status"), `Increased quantity of ${sc.name}.`, "ok");
    return;
  }

  const imageUrl =
    sc.image_uris?.normal ||
    sc.card_faces?.[0]?.image_uris?.normal ||
    sc.image_uris?.art_crop ||
    "";
  const manaCost = extractManaCostFromScryfall(sc);
  const oracleText = extractOracleTextFromScryfall(sc);
  const colorIdentity = resolveCardColorIdentity({
    color_identity: sc.color_identity,
    colors: sc.colors,
    mana_cost: manaCost,
    oracle_text: oracleText,
  });
  const priceEur = extractScryfallEurPrice(sc, false);
  const setLower = String(sc.set || "").trim().toLowerCase();

  const newRow = {
    deck_id: selectedDeckId,
    scryfall_id: sc.id || "",
    name: sc.name || "",
    type_line: sc.type_line || "",
    oracle_text: oracleText,
    mana_cost: manaCost,
    image_url: imageUrl,
    quantity: 1,
    is_commander: false,
  };

  setStatus($("deck-search-status"), `Adding ${sc.name}...`);
  const { data: inserted, error } = await sb
    .from("deck_cards")
    .insert(newRow)
    .select("id, name, type_line, oracle_text, mana_cost, image_url, quantity, is_commander, scryfall_id")
    .single();

  if (error) {
    setStatus($("deck-search-status"), error.message, "err");
    return;
  }

  currentDeckCards.push({
    ...(inserted || newRow),
    card_image_url: imageUrl,
    color_identity: colorIdentity,
    set: setLower,
    set_code: setLower.toUpperCase(),
    set_name: sc.set_name || "",
    collector_number: sc.collector_number || "",
    foil: false,
    price_eur: priceEur,
    is_proxy: false,
    tags: [],
  });

  currentDeckChangelog = applyCardDeltaToChangelog(
    currentDeckChangelog,
    currentDeckHistory,
    sc.name,
    0,
    1
  );

  updateDeckCardCountAndCi();
  renderDeckCardsList(currentDeckCards);
  await syncDeckCardsJson(selectedDeckId);
  setStatus($("deck-search-status"), `${sc.name} added to deck!`, "ok");
};

// ---- CARD DETAIL MODAL: INFO, EDITION, PROXY & TAGS ----
function renderCardTagsModalUi(card) {
  const chipsEl = $("card-tags-chips");
  const suggEl = $("card-tag-suggestions");
  const curTags = Array.isArray(card.tags) ? card.tags : [];

  if (!curTags.length) {
    chipsEl.innerHTML = `<span class="muted" style="font-size:11px;">No tags assigned</span>`;
  } else {
    chipsEl.innerHTML = curTags
      .map((tg, i) => `
        <span class="tag-chip">
          ${escapeHtml(tg)}
          <button type="button" onclick="removeTagFromActiveCard(${i})">×</button>
        </span>
      `)
      .join("");
  }

  const allKnown = new Set(DEFAULT_TAG_PRESETS);
  currentDeckCards.forEach((c) => {
    (c.tags || []).forEach((t) => allKnown.add(t));
  });
  const suggestions = Array.from(allKnown).filter(
    (t) => !curTags.some((ct) => ct.toLowerCase() === t.toLowerCase())
  );

  suggEl.innerHTML = suggestions
    .slice(0, 10)
    .map((tg) => `<button type="button" class="tag-suggest-btn" onclick="addTagToActiveCard('${escapeHtml(tg)}')">+ ${escapeHtml(tg)}</button>`)
    .join("");
}

window.addTagToActiveCard = async function (rawTag) {
  const card = currentDeckCards[activeDetailCardIdx];
  const tag = normalizeTag(rawTag);
  if (!card || !tag) return;
  if (!Array.isArray(card.tags)) card.tags = [];
  if (card.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) return;

  card.tags.push(tag);
  renderCardTagsModalUi(card);
  renderDeckCardsList(currentDeckCards);
  await syncDeckCardsJson(selectedDeckId);
};

window.removeTagFromActiveCard = async function (tagIdx) {
  const card = currentDeckCards[activeDetailCardIdx];
  if (!card || !Array.isArray(card.tags)) return;
  card.tags.splice(tagIdx, 1);
  renderCardTagsModalUi(card);
  renderDeckCardsList(currentDeckCards);
  await syncDeckCardsJson(selectedDeckId);
};

$("btn-add-card-tag")?.addEventListener("click", async () => {
  const inp = $("card-tag-input");
  const val = (inp?.value || "").trim();
  if (!val) return;
  inp.value = "";
  await window.addTagToActiveCard(val);
});

$("card-proxy-chk")?.addEventListener("change", async (e) => {
  const card = currentDeckCards[activeDetailCardIdx];
  if (!card) return;
  card.is_proxy = Boolean(e.target.checked);
  $("card-preview-proxy-badge")?.classList.toggle("hidden", !card.is_proxy);
  $("card-preview-price").textContent = card.is_proxy ? "PROXY" : formatEur(card.price_eur);
  updateDeckTotalPriceBadge();
  renderDeckCardsList(currentDeckCards);
  await syncDeckCardsJson(selectedDeckId);
});

$("btn-detail-qty-minus")?.addEventListener("click", () => {
  if (activeDetailCardIdx >= 0) changeDeckCardQty(activeDetailCardIdx, -1);
});

$("btn-detail-qty-plus")?.addEventListener("click", () => {
  if (activeDetailCardIdx >= 0) changeDeckCardQty(activeDetailCardIdx, 1);
});

$("card-edition-select")?.addEventListener("change", async (e) => {
  const idx = parseInt(e.target.value, 10);
  const card = currentDeckCards[activeDetailCardIdx];
  const pr = activeCardPrints[idx];
  if (!card || !pr) return;

  const newImg = pr.image_uris?.normal || pr.card_faces?.[0]?.image_uris?.normal || "";
  const newPrice = extractScryfallEurPrice(pr, false);

  card.scryfall_id = pr.id || card.scryfall_id;
  card.set = (pr.set || "").toLowerCase();
  card.set_code = (pr.set || "").toUpperCase();
  card.set_name = pr.set_name || "";
  card.collector_number = pr.collector_number || "";
  if (newImg) {
    card.image_url = newImg;
    card.card_image_url = newImg;
    $("card-preview-img").src = newImg;
  }
  card.price_eur = newPrice;
  $("card-preview-price").textContent = card.is_proxy ? "PROXY" : formatEur(newPrice);

  setStatus($("card-detail-status"), "Updating edition...");
  if (card.id) {
    await sb
      .from("deck_cards")
      .update({ scryfall_id: card.scryfall_id, image_url: card.image_url })
      .eq("id", card.id);
  }
  updateDeckTotalPriceBadge();
  renderDeckCardsList(currentDeckCards);
  await syncDeckCardsJson(selectedDeckId);
  setStatus($("card-detail-status"), `Edition updated: [${card.set_code}]`, "ok");
});

window.openCardPreview = async function (cardIdx) {
  const card = currentDeckCards[cardIdx];
  if (!card) return;
  activeDetailCardIdx = cardIdx;
  activeCardPrints = [];

  $("card-preview-name").textContent = card.name || "";
  $("card-preview-mana").innerHTML = renderManaPipsHtml(card.mana_cost);
  $("card-preview-meta").textContent = card.type_line || "";
  $("card-preview-price").textContent = card.is_proxy ? "PROXY" : formatEur(card.price_eur);
  $("card-preview-proxy-badge")?.classList.toggle("hidden", !card.is_proxy);
  $("card-proxy-chk").checked = Boolean(card.is_proxy);
  $("card-preview-qty-wrap")?.classList.toggle("hidden", Boolean(card.is_commander));
  $("detail-qty-num").textContent = String(Math.max(1, Number(card.quantity || 1)));
  $("card-preview-oracle").textContent = card.oracle_text || "Loading card text...";
  $("card-tag-input").value = "";
  setStatus($("card-detail-status"), "");
  renderCardTagsModalUi(card);

  const imgEl = $("card-preview-img");
  const initialImg = card.card_image_url || toNormalCardUrl(card.image_url || "");
  imgEl.src = initialImg || "";

  const edSel = $("card-edition-select");
  edSel.innerHTML = `<option value="">Loading editions...</option>`;

  $("card-preview-modal").classList.remove("hidden");

  if (card.name) {
    try {
      const cleanName = String(card.name).split("//")[0].trim();
      const resp = await fetch(
        `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`!"${cleanName}"`)}&unique=prints&order=released&dir=desc`
      );
      if (resp.ok) {
        const json = await resp.json();
        activeCardPrints = json.data || [];
        if (activeCardPrints.length > 0 && activeDetailCardIdx === cardIdx) {
          let selectedIdx = activeCardPrints.findIndex((p) => p.id === card.scryfall_id);
          if (selectedIdx === -1 && card.set_code) {
            selectedIdx = activeCardPrints.findIndex(
              (p) => (p.set || "").toUpperCase() === card.set_code.toUpperCase()
            );
          }
          if (selectedIdx === -1) selectedIdx = 0;

          const curPrint = activeCardPrints[selectedIdx];
          if (!imgEl.src) {
            const u = curPrint.image_uris?.normal || curPrint.card_faces?.[0]?.image_uris?.normal || "";
            if (u) imgEl.src = u;
          }
          if (!card.oracle_text) {
            const ot =
              curPrint.oracle_text ||
              (curPrint.card_faces || []).map((f) => f.oracle_text).filter(Boolean).join("\n---\n") ||
              "";
            card.oracle_text = ot;
            $("card-preview-oracle").textContent = ot || "No rules text.";
          }

          edSel.innerHTML = activeCardPrints
            .map((p, i) => {
              const scode = (p.set || "").toUpperCase();
              const cn = p.collector_number ? `#${p.collector_number}` : "";
              const prEur = extractScryfallEurPrice(p, false);
              const prTxt = prEur !== null ? ` · €${prEur.toFixed(2)}` : "";
              return `<option value="${i}">[${escapeHtml(scode)}] ${escapeHtml(p.set_name || scode)} ${escapeHtml(cn)}${prTxt}</option>`;
            })
            .join("");
          edSel.value = String(selectedIdx);
        }
      } else {
        edSel.innerHTML = `<option value="">No alternative editions</option>`;
      }
    } catch {
      edSel.innerHTML = `<option value="">Error loading editions</option>`;
    }
  }
};

$("btn-close-card-preview")?.addEventListener("click", () => {
  activeDetailCardIdx = -1;
  $("card-preview-modal").classList.add("hidden");
});

// ---- IMPORT DECKLIST (TEXT / MOXFIELD / ARCHIDEKT / MANABOX) ----
function parseDecklistText(rawText) {
  const lines = String(rawText || "").split(/\r?\n/);
  const parsed = [];
  let inCommander = false;
  let skipSection = false;

  const sectionRx =
    /^(commander|deck|mainboard|main|sideboard|maybeboard|considering|companion|creatures?|planeswalkers?|instants?|sorceries|sorcery|artifacts?|enchantments?|battles?|lands?|other|about)\b/i;

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) {
      if (inCommander && parsed.some((p) => p.is_commander)) inCommander = false;
      continue;
    }
    if (line.startsWith("//") || line.startsWith("#")) continue;

    if (!/^\d/.test(line) && sectionRx.test(line)) {
      const lower = line.toLowerCase();
      inCommander = lower.startsWith("commander");
      skipSection =
        lower.startsWith("sideboard") ||
        lower.startsWith("maybeboard") ||
        lower.startsWith("considering");
      continue;
    }
    if (skipSection) continue;

    let isFoil = false;
    let isCommander = inCommander;

    if (/\*f\*|\(foil\)|\[foil\]/i.test(line)) {
      isFoil = true;
      line = line.replace(/\*f\*|\(foil\)|\[foil\]/gi, "").trim();
    }
    if (/\*cmdr\*|\(commander\)|#commander\b/i.test(line)) {
      isCommander = true;
      line = line.replace(/\*cmdr\*|\(commander\)|#commander\b/gi, "").trim();
    }

    line = line.replace(/\s+#\S+/g, "").replace(/\^[^^]+\^/g, "").trim();

    let qty = 1;
    const qtyMatch = line.match(/^(\d+)\s*x?\s+(.+)$/i);
    if (qtyMatch) {
      qty = Math.max(1, parseInt(qtyMatch[1], 10));
      line = qtyMatch[2].trim();
    }

    let setCode = "";
    let collectorNumber = "";
    const setNumMatch = line.match(/^(.+?)\s*\(([a-z0-9]{2,6})\)\s*#?([a-z0-9\-★]+)?\s*$/i);
    if (setNumMatch) {
      line = setNumMatch[1].trim();
      setCode = setNumMatch[2].toLowerCase();
      collectorNumber = (setNumMatch[3] || "").trim();
    }

    const name = line.trim();
    if (!name) continue;

    parsed.push({ qty, name, setCode, collectorNumber, isFoil, isCommander });
  }

  const merged = new Map();
  for (const item of parsed) {
    const key = `${item.name.toLowerCase()}|${item.setCode}|${item.collectorNumber}|${item.isFoil ? 1 : 0}|${item.isCommander ? 1 : 0}`;
    if (merged.has(key)) {
      merged.get(key).qty += item.qty;
    } else {
      merged.set(key, { ...item });
    }
  }
  return Array.from(merged.values());
}

async function fetchScryfallBatchForImport(items, useSetAndNum) {
  const bySetNum = new Map();
  const byName = new Map();

  for (let i = 0; i < items.length; i += 75) {
    const chunk = items.slice(i, i + 75);
    const identifiers = chunk
      .map((it) => {
        if (useSetAndNum && it.setCode && it.collectorNumber) {
          return { set: it.setCode, collector_number: it.collectorNumber };
        }
        const front = it.name.split("//")[0].trim();
        return front ? { name: front } : null;
      })
      .filter(Boolean);

    if (!identifiers.length) continue;

    const resp = await fetch("https://api.scryfall.com/cards/collection", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifiers }),
    });
    if (!resp.ok) continue;
    const json = await resp.json();

    for (const sc of json.data || []) {
      const scSet = String(sc.set || "").toLowerCase();
      const scNum = String(sc.collector_number || "").toLowerCase();
      if (scSet && scNum) bySetNum.set(`${scSet}|${scNum}`, sc);
      if (sc.name) {
        byName.set(sc.name.toLowerCase(), sc);
        byName.set(sc.name.split("//")[0].trim().toLowerCase(), sc);
      }
    }
  }

  return { bySetNum, byName };
}

$("btn-open-import-deck")?.addEventListener("click", () => {
  if (!selectedDeckId) return;
  if ($("import-deck-textarea")) $("import-deck-textarea").value = "";
  setStatus($("import-deck-status"), "");
  $("import-deck-modal")?.classList.remove("hidden");
  setTimeout(() => $("import-deck-textarea")?.focus(), 50);
});

$("btn-cancel-import-deck")?.addEventListener("click", () => {
  $("import-deck-modal")?.classList.add("hidden");
});

$("btn-run-import-deck")?.addEventListener("click", async () => {
  if (!selectedDeckId) return;
  const raw = ($("import-deck-textarea")?.value || "").trim();
  const items = parseDecklistText(raw);

  if (!items.length) {
    setStatus($("import-deck-status"), "Paste at least one valid card.", "err");
    return;
  }

  const mode = document.querySelector('input[name="import-deck-mode"]:checked')?.value || "merge";
  if (mode === "replace" && currentDeckCards.length > 0) {
    if (!confirm(`Replace all ${currentDeckCards.length} current cards with the imported list?`)) {
      return;
    }
  }

  const btnRun = $("btn-run-import-deck");
  if (btnRun) btnRun.disabled = true;

  try {
    setStatus($("import-deck-status"), `Looking up ${items.length} cards on Scryfall...`);

    const pass1 = await fetchScryfallBatchForImport(items, true);
    const resolved = [];
    const retryByName = [];

    for (const it of items) {
      const frontLower = it.name.split("//")[0].trim().toLowerCase();
      const sc =
        (it.setCode && it.collectorNumber && pass1.bySetNum.get(`${it.setCode}|${it.collectorNumber.toLowerCase()}`)) ||
        pass1.byName.get(it.name.toLowerCase()) ||
        pass1.byName.get(frontLower);

      if (sc) {
        resolved.push({ it, sc });
      } else {
        retryByName.push(it);
      }
    }

    const notFound = [];
    if (retryByName.length > 0) {
      const pass2 = await fetchScryfallBatchForImport(retryByName, false);
      for (const it of retryByName) {
        const frontLower = it.name.split("//")[0].trim().toLowerCase();
        const sc = pass2.byName.get(it.name.toLowerCase()) || pass2.byName.get(frontLower);
        if (sc) resolved.push({ it, sc });
        else notFound.push(it.name);
      }
    }

    if (!resolved.length) {
      setStatus($("import-deck-status"), "No cards matched on Scryfall.", "err");
      return;
    }

    setStatus($("import-deck-status"), `Saving ${resolved.length} cards to Supabase...`);

    const prevQtyMap = new Map();
    for (const c of currentDeckCards) {
      const k = String(c.name || "").trim().toLowerCase();
      if (!k) continue;
      const cur = prevQtyMap.get(k) || { name: c.name, qty: 0 };
      cur.qty += Math.max(1, Number(c.quantity || 1));
      prevQtyMap.set(k, cur);
    }

    const curDeck = myDecks.find((d) => String(d.id) === String(selectedDeckId));
    const isCmdFmt = isCommanderFormat(curDeck?.format || curDeck?.type || "");

    const buildCardObj = (it, sc) => {
      const normalUrl = sc.image_uris?.normal || sc.card_faces?.[0]?.image_uris?.normal || "";
      const manaCost = extractManaCostFromScryfall(sc);
      const oracleText = extractOracleTextFromScryfall(sc);
      const colorIdentity = resolveCardColorIdentity({
        color_identity: sc.color_identity,
        colors: sc.colors,
        mana_cost: manaCost,
        oracle_text: oracleText,
      });
      const setLower = String(sc.set || it.setCode || "").trim().toLowerCase();
      return {
        deck_id: selectedDeckId,
        scryfall_id: sc.id || "",
        name: sc.name || it.name,
        type_line: sc.type_line || "",
        oracle_text: oracleText,
        mana_cost: manaCost,
        image_url: normalUrl,
        card_image_url: normalUrl,
        color_identity: colorIdentity,
        set: setLower,
        set_code: setLower.toUpperCase(),
        set_name: sc.set_name || "",
        collector_number: sc.collector_number || it.collectorNumber || "",
        foil: Boolean(it.isFoil),
        price_eur: extractScryfallEurPrice(sc, Boolean(it.isFoil)),
        quantity: it.isCommander ? 1 : it.qty,
        is_commander: Boolean(isCmdFmt && it.isCommander),
        is_proxy: false,
        tags: [],
      };
    };

    let cmdArtUrl = "";
    const importedObjs = resolved.map(({ it, sc }) => {
      const obj = buildCardObj(it, sc);
      if (obj.is_commander && !cmdArtUrl) {
        cmdArtUrl = sc.image_uris?.art_crop || sc.card_faces?.[0]?.image_uris?.art_crop || obj.image_url;
      }
      return obj;
    });

    if (mode === "replace") {
      await sb.from("deck_cards").delete().eq("deck_id", selectedDeckId);
      const insertedAll = [];
      for (let i = 0; i < importedObjs.length; i += 100) {
        const chunk = importedObjs.slice(i, i + 100);
        const dbRows = chunk.map((c) => ({
          deck_id: c.deck_id,
          scryfall_id: c.scryfall_id,
          name: c.name,
          type_line: c.type_line,
          oracle_text: c.oracle_text,
          mana_cost: c.mana_cost,
          image_url: c.image_url,
          quantity: c.quantity,
          is_commander: c.is_commander,
        }));
        const { data: ins, error: insErr } = await sb
          .from("deck_cards")
          .insert(dbRows)
          .select("id, name, scryfall_id");
        if (insErr) throw insErr;

        chunk.forEach((c, idx) => {
          insertedAll.push({ ...c, id: ins?.[idx]?.id || undefined });
        });
      }
      currentDeckCards = insertedAll;
    } else {
      const toInsert = [];
      for (const imp of importedObjs) {
        const existing = currentDeckCards.find(
          (c) =>
            (imp.scryfall_id && c.scryfall_id === imp.scryfall_id) ||
            String(c.name || "").toLowerCase() === String(imp.name || "").toLowerCase()
        );
        if (existing) {
          if (!existing.is_commander) {
            existing.quantity = Math.max(1, Number(existing.quantity || 1)) + imp.quantity;
            if (existing.id) {
              await sb.from("deck_cards").update({ quantity: existing.quantity }).eq("id", existing.id);
            }
          }
        } else {
          toInsert.push(imp);
        }
      }

      if (toInsert.length > 0) {
        for (let i = 0; i < toInsert.length; i += 100) {
          const chunk = toInsert.slice(i, i + 100);
          const dbRows = chunk.map((c) => ({
            deck_id: c.deck_id,
            scryfall_id: c.scryfall_id,
            name: c.name,
            type_line: c.type_line,
            oracle_text: c.oracle_text,
            mana_cost: c.mana_cost,
            image_url: c.image_url,
            quantity: c.quantity,
            is_commander: c.is_commander,
          }));
          const { data: ins, error: insErr } = await sb
            .from("deck_cards")
            .insert(dbRows)
            .select("id");
          if (insErr) throw insErr;

          chunk.forEach((c, idx) => {
            currentDeckCards.push({ ...c, id: ins?.[idx]?.id || undefined });
          });
        }
      }
    }

    const nextQtyMap = new Map();
    for (const c of currentDeckCards) {
      const k = String(c.name || "").trim().toLowerCase();
      if (!k) continue;
      const cur = nextQtyMap.get(k) || { name: c.name, qty: 0 };
      cur.qty += Math.max(1, Number(c.quantity || 1));
      nextQtyMap.set(k, cur);
    }

    const allKeys = new Set([...prevQtyMap.keys(), ...nextQtyMap.keys()]);
    for (const k of allKeys) {
      const oldQty = prevQtyMap.get(k)?.qty || 0;
      const newQty = nextQtyMap.get(k)?.qty || 0;
      const cardName = nextQtyMap.get(k)?.name || prevQtyMap.get(k)?.name || "";
      if (oldQty !== newQty && cardName) {
        currentDeckChangelog = applyCardDeltaToChangelog(
          currentDeckChangelog,
          currentDeckHistory,
          cardName,
          oldQty,
          newQty
        );
      }
    }

    const extra = cmdArtUrl && (!extractDeckImageUrl(curDeck) || mode === "replace")
      ? { bg_image_url: cmdArtUrl }
      : {};
    if (extra.bg_image_url) applyDeckHeroBg(extra.bg_image_url);

    updateDeckCardCountAndCi();
    renderDeckCardsList(currentDeckCards);
    await syncDeckCardsJson(selectedDeckId, extra);

    if (notFound.length > 0) {
      setStatus(
        $("import-deck-status"),
        `Imported ${resolved.length} cards. Not found (${notFound.length}): ${notFound.slice(0, 5).join(", ")}${notFound.length > 5 ? "…" : ""}`,
        "err"
      );
    } else {
      $("import-deck-modal")?.classList.add("hidden");
      setStatus($("deck-cards-status"), `Imported ${resolved.length} cards!`, "ok");
    }
  } catch (err) {
    setStatus($("import-deck-status"), `Import error: ${err.message || err}`, "err");
  } finally {
    if (btnRun) btnRun.disabled = false;
  }
});

// ---- EXPORT DECKLIST ----
function buildExportDecklistText(includeSet = false) {
  const commanders = currentDeckCards
    .filter((c) => c && c.is_commander)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "en"));
  const mainCards = currentDeckCards
    .filter((c) => c && !c.is_commander)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "en"));

  const formatLine = (c) => {
    const qty = Math.max(1, Number(c.quantity || 1));
    let line = `${qty} ${c.name || ""}`;
    if (includeSet && (c.set_code || c.set)) {
      const sc = String(c.set_code || c.set || "").toUpperCase();
      line += ` (${sc})${c.collector_number ? ` ${c.collector_number}` : ""}`;
    }
    return line;
  };

  const parts = [];
  if (commanders.length) {
    parts.push("Commander");
    commanders.forEach((c) => parts.push(formatLine(c)));
    parts.push("");
    parts.push("Deck");
  }
  mainCards.forEach((c) => parts.push(formatLine(c)));
  return parts.join("\n").trim();
}

function refreshExportDeckTextarea() {
  const includeSet = Boolean($("export-include-set-chk")?.checked);
  if ($("export-deck-textarea")) {
    $("export-deck-textarea").value = buildExportDecklistText(includeSet);
  }
}

$("btn-open-export-deck")?.addEventListener("click", () => {
  if (!selectedDeckId) return;
  if ($("export-include-set-chk")) $("export-include-set-chk").checked = false;
  setStatus($("export-deck-status"), "");
  refreshExportDeckTextarea();
  $("export-deck-modal")?.classList.remove("hidden");
});

$("export-include-set-chk")?.addEventListener("change", refreshExportDeckTextarea);

$("btn-close-export-deck")?.addEventListener("click", () => {
  $("export-deck-modal")?.classList.add("hidden");
});

$("btn-copy-export-deck")?.addEventListener("click", async () => {
  const txt = $("export-deck-textarea")?.value || "";
  if (!txt) {
    setStatus($("export-deck-status"), "Deck list is empty.", "err");
    return;
  }
  try {
    await navigator.clipboard.writeText(txt);
    setStatus($("export-deck-status"), "Copied to clipboard!", "ok");
  } catch {
    $("export-deck-textarea")?.select();
    document.execCommand("copy");
    setStatus($("export-deck-status"), "Copied to clipboard!", "ok");
  }
});

$("btn-download-export-deck")?.addEventListener("click", () => {
  const txt = $("export-deck-textarea")?.value || "";
  if (!txt) {
    setStatus($("export-deck-status"), "Deck list is empty.", "err");
    return;
  }
  const deck = myDecks.find((d) => String(d.id) === String(selectedDeckId));
  const safeName = String(deck?.name || "decklist").replace(/[^a-z0-9-_]+/gi, "_");
  const blob = new Blob([txt], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${safeName}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  setStatus($("export-deck-status"), "Downloaded .txt file!", "ok");
});

// ---- GROUPS PAGE (DESKTOP PARITY) ----
let groupInvitations = [];
let groupMatchesData = { matches: [], players: [] };
let groupPlayerLb = [];
let groupDeckLb = [];
let groupProfilesMap = {};

document.querySelectorAll(".group-subtab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const targetId = btn.dataset.gsubtab;
    document.querySelectorAll(".group-subtab-btn").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".group-subpanel").forEach((p) => {
      p.classList.toggle("hidden", p.id !== targetId);
      p.classList.toggle("active", p.id === targetId);
    });
  });
});

function switchGroupSubtab(targetId) {
  const btn = document.querySelector(`.group-subtab-btn[data-gsubtab="${targetId}"]`);
  if (btn) btn.click();
}

function renderMiniAvatarHtml(name, avatarUrl) {
  const cleanUrl = String(avatarUrl || "").trim();
  if (cleanUrl) {
    return `<span class="mini-avatar"><img src="${escapeHtml(cleanUrl)}" alt="" loading="lazy" /></span>`;
  }
  const initial = (String(name || "?").trim().slice(0, 1) || "?").toUpperCase();
  return `<span class="mini-avatar">${escapeHtml(initial)}</span>`;
}

async function loadGroupInvitations() {
  const box = $("group-invites-section");
  const listEl = $("group-invites-list");
  if (!box || !listEl || !currentUser) return;

  try {
    const { data, error } = await sb
      .from("group_invitations")
      .select("id, group_id, inviter_id, status, created_at")
      .eq("invitee_id", currentUser.id)
      .eq("status", "pending")
      .order("created_at", { ascending: false });

    if (error || !data || !data.length) {
      groupInvitations = [];
      box.classList.add("hidden");
      listEl.innerHTML = "";
      return;
    }

    const gIds = Array.from(new Set(data.map((r) => r.group_id).filter(Boolean)));
    const inviterIds = Array.from(new Set(data.map((r) => r.inviter_id).filter(Boolean)));

    const [{ data: gRows }, { data: pRows }] = await Promise.all([
      gIds.length ? sb.from("groups").select("id, name").in("id", gIds) : { data: [] },
      inviterIds.length ? sb.from("profiles").select("id, nickname").in("id", inviterIds) : { data: [] },
    ]);

    const gMap = Object.fromEntries((gRows || []).map((g) => [g.id, g.name || "Group"]));
    const pMap = Object.fromEntries((pRows || []).map((p) => [p.id, p.nickname || "Player"]));

    groupInvitations = data.map((inv) => ({
      ...inv,
      group_name: gMap[inv.group_id] || "Group",
      inviter_name: pMap[inv.inviter_id] || "Player",
    }));

    box.classList.remove("hidden");
    listEl.innerHTML = groupInvitations
      .map(
        (inv) => `
          <div class="group-invite-row">
            <div style="min-width:0;">
              <div class="lb-name">${escapeHtml(inv.group_name)}</div>
              <div class="lb-sub">Invited by ${escapeHtml(inv.inviter_name)}</div>
            </div>
            <div class="group-invite-actions">
              <button type="button" class="group-invite-btn accept" onclick="respondGroupInvite('${escapeHtml(inv.id)}', true)">Accept</button>
              <button type="button" class="group-invite-btn decline" onclick="respondGroupInvite('${escapeHtml(inv.id)}', false)">Decline</button>
            </div>
          </div>
        `
      )
      .join("");
  } catch {
    box.classList.add("hidden");
  }
}

window.respondGroupInvite = async function (inviteId, accept) {
  const inv = groupInvitations.find((i) => String(i.id) === String(inviteId));
  if (!inv) return;

  setStatus($("group-list-status"), accept ? "Joining group..." : "Declining invitation...");
  if (accept) {
    const { error: memErr } = await sb
      .from("group_members")
      .insert({ group_id: inv.group_id, user_id: currentUser.id });
    if (memErr && !String(memErr.message || "").toLowerCase().includes("duplicate")) {
      setStatus($("group-list-status"), memErr.message, "err");
      return;
    }
  }

  await sb
    .from("group_invitations")
    .update({ status: accept ? "accepted" : "declined" })
    .eq("id", inviteId);

  setStatus($("group-list-status"), accept ? `Joined ${inv.group_name}!` : "Invitation declined.", "ok");
  await loadGroups();
};

async function loadGroups() {
  setStatus($("group-list-status"), "Loading groups...");
  await loadGroupInvitations();

  const { data: memberships, error } = await sb
    .from("group_members")
    .select("group_id")
    .eq("user_id", currentUser.id);

  if (error) {
    setStatus($("group-list-status"), error.message, "err");
    return;
  }

  const groupIds = (memberships || []).map((m) => m.group_id);
  if (!groupIds.length) {
    myGroups = [];
    setStatus($("group-list-status"), "");
    $("groups-list-container").innerHTML = `<p class="muted">You are not part of any group yet. Tap + at the bottom left to create one.</p>`;
    return;
  }

  const [{ data: groupsData, error: gErr }, { data: allMembers }, { data: allMatches }] = await Promise.all([
    sb.from("groups").select("id, name, owner_id, created_at").in("id", groupIds).order("name", { ascending: true }),
    sb.from("group_members").select("group_id, user_id").in("group_id", groupIds),
    sb.from("matches").select("group_id, created_at").in("group_id", groupIds),
  ]);

  if (gErr) {
    setStatus($("group-list-status"), gErr.message, "err");
    return;
  }

  const memberCountByGroup = {};
  for (const m of allMembers || []) {
    memberCountByGroup[m.group_id] = (memberCountByGroup[m.group_id] || 0) + 1;
  }

  const matchStatsByGroup = {};
  for (const mt of allMatches || []) {
    const gid = mt.group_id;
    if (!matchStatsByGroup[gid]) matchStatsByGroup[gid] = { count: 0, last: "" };
    matchStatsByGroup[gid].count += 1;
    const dt = String(mt.created_at || "").slice(0, 10);
    if (dt > matchStatsByGroup[gid].last) matchStatsByGroup[gid].last = dt;
  }

  myGroups = (groupsData || []).map((g) => ({
    ...g,
    members_count: memberCountByGroup[g.id] || 1,
    matches_count: matchStatsByGroup[g.id]?.count || 0,
    last_match: matchStatsByGroup[g.id]?.last || "",
  }));

  setStatus($("group-list-status"), "");
  renderGroupsList();
}

function renderGroupsList() {
  const container = $("groups-list-container");
  const q = ($("groups-search-input")?.value || "").trim().toLowerCase();

  if (!myGroups.length) {
    container.innerHTML = `<p class="muted">No groups found.</p>`;
    return;
  }

  const filtered = q
    ? myGroups.filter((g) => String(g.name || "").toLowerCase().includes(q))
    : myGroups;

  if (!filtered.length) {
    container.innerHTML = `<p class="muted">No groups match your search.</p>`;
    return;
  }

  container.innerHTML = filtered
    .map((g) => {
      const isOwner = String(g.owner_id || "") === String(currentUser?.id || "");
      const roleHtml = `<span class="group-role-pill ${isOwner ? "owner" : ""}">${isOwner ? "Owner" : "Member"}</span>`;
      const memTxt = g.members_count === 1 ? "1 member" : `${g.members_count} members`;
      const matTxt = g.matches_count === 1 ? "1 match" : `${g.matches_count} matches`;
      const lastTxt = g.last_match ? ` · Last: ${formatFullDate(g.last_match)}` : "";
      return `
        <div class="group-card" onclick="openGroupDetail('${escapeHtml(g.id)}')">
          <div style="min-width:0;">
            <div class="group-card-title">${escapeHtml(g.name || "Group")}${roleHtml}</div>
            <div class="group-card-meta">${memTxt} · ${matTxt}${escapeHtml(lastTxt)}</div>
          </div>
          <div class="deck-banner-arrow">›</div>
        </div>
      `;
    })
    .join("");
}

$("groups-search-input")?.addEventListener("input", renderGroupsList);

// ---- CREATE NEW GROUP ----
$("btn-open-new-group")?.addEventListener("click", () => {
  if ($("new-group-name")) $("new-group-name").value = "";
  setStatus($("new-group-status"), "");
  $("new-group-modal")?.classList.remove("hidden");
  setTimeout(() => $("new-group-name")?.focus(), 50);
});

$("btn-cancel-new-group")?.addEventListener("click", () => {
  $("new-group-modal")?.classList.add("hidden");
});

$("btn-create-new-group")?.addEventListener("click", async () => {
  const name = ($("new-group-name")?.value || "").trim();
  if (!name) {
    setStatus($("new-group-status"), "Group name cannot be empty.", "err");
    return;
  }

  setStatus($("new-group-status"), "Creating group...");
  const { data: grp, error } = await sb
    .from("groups")
    .insert({ name, owner_id: currentUser.id })
    .select("*")
    .single();

  if (error || !grp) {
    setStatus($("new-group-status"), error?.message || "Error creating group.", "err");
    return;
  }

  await sb.from("group_members").insert({ group_id: grp.id, user_id: currentUser.id });

  $("new-group-modal")?.classList.add("hidden");
  await loadGroups();
  openGroupDetail(grp.id);
});

// ---- GROUP DETAIL ----
window.openGroupDetail = async function (groupId) {
  const grp = myGroups.find((g) => String(g.id) === String(groupId));
  if (!grp) return;

  selectedGroupId = grp.id;
  const isOwner = String(grp.owner_id || "") === String(currentUser?.id || "");
  $("group-detail-title").textContent = grp.name || "Group";
  $("group-detail-role").textContent = isOwner ? "Owner" : "Member";
  $("btn-rename-group")?.classList.toggle("hidden", !isOwner);
  if ($("btn-leave-group")) {
    $("btn-leave-group").textContent = grp.members_count <= 1 ? "Delete" : "Leave";
  }

  setStatus($("group-status"), "");
  setStatus($("group-decks-status"), "");
  setStatus($("group-members-status"), "");

  $("groups-list-view").classList.add("hidden");
  $("group-detail-view").classList.remove("hidden");
  switchGroupSubtab("group-sub-stats");

  await loadGroupDetails(grp.id);
};

$("btn-back-to-groups")?.addEventListener("click", () => {
  selectedGroupId = null;
  $("group-detail-view").classList.add("hidden");
  $("groups-list-view").classList.remove("hidden");
});

$("btn-rename-group")?.addEventListener("click", async () => {
  if (!selectedGroupId) return;
  const grp = myGroups.find((g) => String(g.id) === String(selectedGroupId));
  const newName = prompt("New group name:", grp?.name || "");
  if (newName === null) return;
  const clean = newName.trim();
  if (!clean) return;

  const { error } = await sb.from("groups").update({ name: clean }).eq("id", selectedGroupId);
  if (error) {
    alert(`Error renaming group: ${error.message}`);
    return;
  }
  if (grp) grp.name = clean;
  $("group-detail-title").textContent = clean;
  renderGroupsList();
});

$("btn-leave-group")?.addEventListener("click", async () => {
  if (!selectedGroupId) return;
  const grp = myGroups.find((g) => String(g.id) === String(selectedGroupId));
  const isLastMember = (grp?.members_count || 1) <= 1;
  const msg = isLastMember
    ? `Permanently delete "${grp?.name || "this group"}"?`
    : `Leave "${grp?.name || "this group"}"? The group will remain active for other members.`;
  if (!confirm(msg)) return;

  const targetId = selectedGroupId;
  const { error: rpcErr } = await sb.rpc("leave_group_safe", { p_group_id: targetId });
  if (rpcErr) {
    await sb.from("group_members").delete().eq("group_id", targetId).eq("user_id", currentUser.id);
    if (isLastMember) {
      await sb.from("groups").delete().eq("id", targetId);
    }
  }

  selectedGroupId = null;
  $("group-detail-view").classList.add("hidden");
  $("groups-list-view").classList.remove("hidden");
  await loadGroups();
});

async function loadGroupDetails(groupId) {
  if (!groupId) return;

  const [
    { data: members },
    { data: decks },
    { data: matches },
    playerLbRes,
    deckLbRes,
  ] = await Promise.all([
    sb.from("group_members").select("user_id, role").eq("group_id", groupId),
    sb.from("group_decks").select("*").eq("group_id", groupId).order("name", { ascending: true }),
    sb.from("matches").select("id, created_at, played_on, notes").eq("group_id", groupId).order("created_at", { ascending: false }).limit(200),
    sb.rpc("group_player_leaderboard", { group_id_in: groupId }),
    sb.rpc("group_deck_leaderboard", { group_id_in: groupId }),
  ]);

  const matchRows = matches || [];
  const matchIds = matchRows.map((m) => m.id).filter(Boolean);
  let matchPlayers = [];
  if (matchIds.length) {
    const { data: mpData } = await sb
      .from("match_players")
      .select("match_id, user_id, group_deck_id, is_winner, seat")
      .in("match_id", matchIds);
    matchPlayers = mpData || [];
  }

  groupDecks = decks || [];
  groupMatchesData = { matches: matchRows, players: matchPlayers };

  const allUserIds = Array.from(
    new Set([
      ...(members || []).map((m) => m.user_id),
      ...matchPlayers.map((p) => p.user_id),
      ...groupDecks.map((d) => d.owner_id || d.user_id),
    ].filter(Boolean))
  );

  let profiles = [];
  if (allUserIds.length) {
    const { data: profData } = await sb
      .from("profiles")
      .select("id, nickname, avatar_url")
      .in("id", allUserIds);
    profiles = profData || [];
  }

  groupProfilesMap = Object.fromEntries(
    profiles.map((p) => [
      p.id,
      {
        name: (p.nickname || "").trim() || p.id.slice(0, 6),
        avatar_url: (p.avatar_url || "").trim(),
      },
    ])
  );

  const memberIds = (members || []).map((m) => m.user_id);
  groupMembers = memberIds.map((uid) => ({
    user_id: uid,
    name: groupProfilesMap[uid]?.name || uid.slice(0, 6),
    avatar_url: groupProfilesMap[uid]?.avatar_url || "",
  }));

  if (!playerLbRes.error && Array.isArray(playerLbRes.data)) {
    groupPlayerLb = playerLbRes.data.map((r) => {
      const games = Number(r.games || 0);
      const wins = Number(r.wins || 0);
      return {
        user_id: r.user_id,
        matches: games,
        wins,
        winrate: games > 0 ? (wins / games) * 100 : 0,
      };
    });
  } else {
    const byUser = new Map();
    for (const p of matchPlayers) {
      const cur = byUser.get(p.user_id) || { user_id: p.user_id, matches: 0, wins: 0 };
      cur.matches += 1;
      if (p.is_winner) cur.wins += 1;
      byUser.set(p.user_id, cur);
    }
    groupPlayerLb = Array.from(byUser.values())
      .map((r) => ({ ...r, winrate: r.matches > 0 ? (r.wins / r.matches) * 100 : 0 }))
      .sort((a, b) => b.winrate - a.winrate || b.wins - a.wins);
  }

  if (!deckLbRes.error && Array.isArray(deckLbRes.data)) {
    groupDeckLb = deckLbRes.data.map((r) => {
      const games = Number(r.games || 0);
      const wins = Number(r.wins || 0);
      return {
        deck_id: r.deck_id,
        matches: games,
        wins,
        winrate: games > 0 ? (wins / games) * 100 : 0,
      };
    });
  } else {
    const byDeck = new Map();
    for (const p of matchPlayers) {
      if (!p.group_deck_id) continue;
      const cur = byDeck.get(p.group_deck_id) || { deck_id: p.group_deck_id, matches: 0, wins: 0 };
      cur.matches += 1;
      if (p.is_winner) cur.wins += 1;
      byDeck.set(p.group_deck_id, cur);
    }
    groupDeckLb = Array.from(byDeck.values())
      .map((r) => ({ ...r, winrate: r.matches > 0 ? (r.wins / r.matches) * 100 : 0 }))
      .sort((a, b) => b.winrate - a.winrate || b.wins - a.wins);
  }

  const grp = myGroups.find((g) => String(g.id) === String(groupId));
  if (grp) {
    grp.members_count = groupMembers.length;
    grp.matches_count = matchRows.length;
  }
  const activeDecksCount = groupDecks.filter((d) => !d.archived_at).length;
  if ($("group-detail-meta")) {
    $("group-detail-meta").textContent =
      `${groupMembers.length} members · ${activeDecksCount} decks · ${matchRows.length} matches`;
  }
  if ($("btn-leave-group")) {
    $("btn-leave-group").textContent = groupMembers.length <= 1 ? "Delete" : "Leave";
  }

  renderGroupLeaderboards();
  renderGroupMatchesHistory();
  renderGroupPlayers();
  renderGroupDecksSection();
  renderGroupMembersSection();
}

function renderGroupLeaderboards() {
  const pBox = $("group-player-lb");
  if (!groupPlayerLb.length) {
    pBox.innerHTML = `<p class="muted">No matches logged yet.</p>`;
  } else {
    pBox.innerHTML = groupPlayerLb
      .map((r, i) => {
        const prof = groupProfilesMap[r.user_id] || { name: r.user_id?.slice(0, 6) || "Player", avatar_url: "" };
        const rankCls = i === 0 ? "top1" : i === 1 ? "top2" : i === 2 ? "top3" : "";
        return `
          <div class="lb-row">
            <span class="lb-rank ${rankCls}">#${i + 1}</span>
            ${renderMiniAvatarHtml(prof.name, prof.avatar_url)}
            <div class="lb-main">
              <div class="lb-name">${escapeHtml(prof.name)}</div>
              <div class="lb-sub">${r.wins}W / ${r.matches}M</div>
              <div class="lb-bar-wrap"><div class="lb-bar-fill" style="width:${Math.round(r.winrate)}%;"></div></div>
            </div>
            <span class="lb-wr">${r.winrate.toFixed(1)}%</span>
          </div>
        `;
      })
      .join("");
  }

  const dBox = $("group-deck-lb");
  if (!groupDeckLb.length) {
    dBox.innerHTML = `<p class="muted">No deck stats yet.</p>`;
  } else {
    const deckMap = Object.fromEntries(groupDecks.map((d) => [d.id, d]));
    dBox.innerHTML = groupDeckLb
      .map((r, i) => {
        const dObj = deckMap[r.deck_id];
        const dName = dObj?.name || "Archived Deck";
        const ownerId = dObj?.owner_id || dObj?.user_id || "";
        const ownerName = ownerId ? (groupProfilesMap[ownerId]?.name || "") : "";
        const rankCls = i === 0 ? "top1" : i === 1 ? "top2" : i === 2 ? "top3" : "";
        return `
          <div class="lb-row">
            <span class="lb-rank ${rankCls}">#${i + 1}</span>
            <div class="lb-main">
              <div class="lb-name">${escapeHtml(dName)}</div>
              <div class="lb-sub">${ownerName ? `${escapeHtml(ownerName)} · ` : ""}${r.wins}W / ${r.matches}M</div>
              <div class="lb-bar-wrap"><div class="lb-bar-fill" style="width:${Math.round(r.winrate)}%;"></div></div>
            </div>
            <span class="lb-wr">${r.winrate.toFixed(1)}%</span>
          </div>
        `;
      })
      .join("");
  }
}

function renderGroupMatchesHistory() {
  const box = $("group-matches-list");
  const { matches, players } = groupMatchesData;
  if (!matches.length) {
    box.innerHTML = `<p class="muted">No matches recorded in this group yet.</p>`;
    return;
  }

  const deckMap = Object.fromEntries(groupDecks.map((d) => [d.id, d.name || "Deck"]));
  const playersByMatch = new Map();
  for (const p of players) {
    if (!playersByMatch.has(p.match_id)) playersByMatch.set(p.match_id, []);
    playersByMatch.get(p.match_id).push(p);
  }

  const byDay = new Map();
  for (const m of matches) {
    const day = String(m.played_on || m.created_at || "").slice(0, 10) || "Unknown";
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(m);
  }

  box.innerHTML = Array.from(byDay.entries())
    .map(([day, list]) => {
      const dayLabel = day === "Unknown" ? day : formatFullDate(day);
      const countLbl = list.length === 1 ? "1 match" : `${list.length} matches`;
      const cardsHtml = list
        .map((m) => {
          const plist = playersByMatch.get(m.id) || [];
          const winner = plist.find((p) => p.is_winner);
          const winnerName = winner ? (groupProfilesMap[winner.user_id]?.name || "Player") : "—";
          const winnerDeck = winner?.group_deck_id ? deckMap[winner.group_deck_id] || "" : "";

          const playersLines = plist
            .map((p) => {
              const pName = groupProfilesMap[p.user_id]?.name || "Player";
              const dName = p.group_deck_id ? deckMap[p.group_deck_id] || "Deck" : "—";
              const crown = p.is_winner ? "🏆 " : "• ";
              return `<div>${crown}<strong>${escapeHtml(pName)}</strong> — ${escapeHtml(dName)}</div>`;
            })
            .join("");

          return `
            <div class="group-match-card">
              <div class="group-match-top">
                <span class="group-match-winner">🏆 ${escapeHtml(winnerName)}${winnerDeck ? ` (${escapeHtml(winnerDeck)})` : ""}</span>
                <button type="button" class="history-del-btn" onclick="deleteGroupMatch('${escapeHtml(m.id)}')">Delete</button>
              </div>
              <div class="group-match-players">${playersLines}</div>
              ${m.notes ? `<div class="group-match-notes">"${escapeHtml(m.notes)}"</div>` : ""}
            </div>
          `;
        })
        .join("");

      return `
        <div class="match-day-header"><span>${escapeHtml(dayLabel)}</span><span>${countLbl}</span></div>
        ${cardsHtml}
      `;
    })
    .join("");
}

window.deleteGroupMatch = async function (matchId) {
  if (!matchId || !confirm("Delete this match from group history?")) return;
  await sb.from("match_players").delete().eq("match_id", matchId);
  const { error } = await sb.from("matches").delete().eq("id", matchId);
  if (error) {
    alert(`Failed to delete match: ${error.message}`);
    return;
  }
  await loadGroupDetails(selectedGroupId);
};

function getActiveDecksForMember(userId) {
  const active = groupDecks.filter((d) => !d.archived_at);
  const owned = active.filter((d) => {
    const owner = d.owner_id ?? d.user_id ?? null;
    return owner && String(owner) === String(userId);
  });
  if (owned.length) return owned;
  return active.filter((d) => !(d.owner_id ?? d.user_id));
}

function renderGroupPlayers() {
  if (!groupMembers.length) {
    $("group-players-container").innerHTML = `<p class="muted">No members found.</p>`;
    return;
  }

  $("group-players-container").innerHTML = groupMembers
    .map((m, idx) => {
      const memberDecks = getActiveDecksForMember(m.user_id);
      const deckOpts = memberDecks.length
        ? memberDecks.map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name)}</option>`).join("")
        : `<option value="" disabled>No decks assigned to ${escapeHtml(m.name)}</option>`;

      return `
        <div class="player-box">
          <div class="group-member-left" style="margin-bottom:6px;">
            ${renderMiniAvatarHtml(m.name, m.avatar_url)}
            <strong>${escapeHtml(m.name)}</strong>
          </div>
          <label style="margin-top:4px;">Deck played</label>
          <select class="gp-deck" data-user-id="${escapeHtml(m.user_id)}">
            <option value="">— Not playing / Select deck —</option>
            ${deckOpts}
          </select>
          <label class="winner-row">
            <input type="radio" name="winner" value="${escapeHtml(m.user_id)}" ${idx === 0 ? "checked" : ""} />
            <span>Winner</span>
          </label>
        </div>
      `;
    })
    .join("");
}

$("btn-save-group-match")?.addEventListener("click", async () => {
  const notes = $("group-notes").value.trim() || null;
  const winnerEl = document.querySelector('input[name="winner"]:checked');
  const winnerId = winnerEl ? winnerEl.value : null;

  if (!selectedGroupId || !winnerId) {
    setStatus($("group-status"), "Select a group and a winner.", "err");
    return;
  }

  const rows = [];
  document.querySelectorAll(".gp-deck").forEach((sel, i) => {
    const deckVal = sel.value || null;
    if (deckVal) {
      rows.push({
        user_id: sel.dataset.userId,
        group_deck_id: deckVal,
        is_winner: sel.dataset.userId === winnerId,
        seat: i + 1,
      });
    }
  });

  if (rows.length < 2) {
    setStatus($("group-status"), "Select a deck for at least 2 participating players.", "err");
    return;
  }
  if (!rows.some((r) => r.is_winner)) {
    setStatus($("group-status"), "The selected winner must have a deck chosen.", "err");
    return;
  }

  setStatus($("group-status"), "Saving match...");
  const { data: matchRow, error: matchErr } = await sb
    .from("matches")
    .insert({
      group_id: selectedGroupId,
      played_on: new Date().toISOString(),
      created_by: currentUser.id,
      notes,
    })
    .select("id")
    .single();

  if (matchErr) {
    setStatus($("group-status"), matchErr.message, "err");
    return;
  }

  const playersPayload = rows.map((r) => ({ ...r, match_id: matchRow.id }));
  const { error: mpErr } = await sb.from("match_players").insert(playersPayload);

  if (mpErr) {
    setStatus($("group-status"), mpErr.message, "err");
    return;
  }

  $("group-notes").value = "";
  setStatus($("group-status"), "Match saved! Leaderboards updated.", "ok");
  await loadGroupDetails(selectedGroupId);
  switchGroupSubtab("group-sub-stats");
});

function renderGroupDecksSection() {
  const sel = $("group-import-personal-deck");
  if (sel) {
    sel.innerHTML =
      `<option value="">— Select personal deck —</option>` +
      myDecks
        .map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name || "Untitled")} (${escapeHtml(getDeckFormatLabel(d))})</option>`)
        .join("");
  }

  const listEl = $("group-decks-list");
  const activeDecks = groupDecks.filter((d) => !d.archived_at);
  if (!activeDecks.length) {
    listEl.innerHTML = `<p class="muted">No active decks in this group yet.</p>`;
    return;
  }

  const byOwner = new Map();
  for (const d of activeDecks) {
    const oid = String(d.owner_id || d.user_id || "shared");
    if (!byOwner.has(oid)) byOwner.set(oid, []);
    byOwner.get(oid).push(d);
  }

  const ownerKeys = Array.from(byOwner.keys()).sort((a, b) => {
    if (a === String(currentUser.id)) return -1;
    if (b === String(currentUser.id)) return 1;
    const na = groupProfilesMap[a]?.name || "Shared";
    const nb = groupProfilesMap[b]?.name || "Shared";
    return na.localeCompare(nb, "en");
  });

  listEl.innerHTML = ownerKeys
    .map((oid) => {
      const ownerName = oid === String(currentUser.id)
        ? `${groupProfilesMap[oid]?.name || "You"} (You)`
        : groupProfilesMap[oid]?.name || "Shared";
      const decks = byOwner.get(oid);
      const isMine = oid === String(currentUser.id);
      const rows = decks
        .map(
          (d) => `
            <div class="group-deck-row">
              <div class="lb-main">
                <div class="lb-name">${escapeHtml(d.name || "Deck")}</div>
                ${d.deck_id ? `<div class="lb-sub">Linked to personal deck</div>` : ""}
              </div>
              ${isMine ? `<button type="button" class="history-del-btn" onclick="removeGroupDeck('${escapeHtml(d.id)}')">Remove</button>` : ""}
            </div>
          `
        )
        .join("");
      return `
        <div class="match-day-header"><span>${escapeHtml(ownerName)}</span><span>${decks.length}</span></div>
        ${rows}
      `;
    })
    .join("");
}

async function addDeckToGroup(deckName, personalDeckId = null) {
  const cleanName = String(deckName || "").trim();
  if (!selectedGroupId || !cleanName) return;

  setStatus($("group-decks-status"), "Adding deck...");

  const archived = groupDecks.find(
    (d) =>
      d.archived_at &&
      String(d.owner_id || d.user_id || "") === String(currentUser.id) &&
      String(d.name || "").trim().toLowerCase() === cleanName.toLowerCase()
  );

  if (archived) {
    const upd = { archived_at: null, name: cleanName };
    if (personalDeckId) upd.deck_id = personalDeckId;
    const { error } = await sb.from("group_decks").update(upd).eq("id", archived.id);
    if (error) {
      setStatus($("group-decks-status"), error.message, "err");
      return;
    }
    setStatus($("group-decks-status"), `Restored "${cleanName}" with its history!`, "ok");
    await loadGroupDetails(selectedGroupId);
    return;
  }

  const payload = {
    group_id: selectedGroupId,
    owner_id: currentUser.id,
    name: cleanName,
  };
  if (personalDeckId) payload.deck_id = personalDeckId;

  const { error } = await sb.from("group_decks").insert(payload);
  if (error) {
    setStatus($("group-decks-status"), error.message, "err");
    return;
  }

  setStatus($("group-decks-status"), `"${cleanName}" added to group!`, "ok");
  await loadGroupDetails(selectedGroupId);
}

$("btn-add-personal-group-deck")?.addEventListener("click", async () => {
  const deckId = $("group-import-personal-deck")?.value || "";
  if (!deckId) {
    setStatus($("group-decks-status"), "Select a personal deck first.", "err");
    return;
  }
  const d = myDecks.find((x) => String(x.id) === String(deckId));
  if (!d) return;
  await addDeckToGroup(d.name, d.id);
});

$("btn-add-custom-group-deck")?.addEventListener("click", async () => {
  const inp = $("group-custom-deck-name");
  const name = (inp?.value || "").trim();
  if (!name) {
    setStatus($("group-decks-status"), "Enter a deck name.", "err");
    return;
  }
  inp.value = "";
  await addDeckToGroup(name, null);
});

window.removeGroupDeck = async function (groupDeckId) {
  const d = groupDecks.find((x) => String(x.id) === String(groupDeckId));
  if (!d || !confirm(`Remove "${d.name}" from this group?`)) return;

  const { data: used } = await sb
    .from("match_players")
    .select("match_id")
    .eq("group_deck_id", groupDeckId)
    .limit(1);

  if (used && used.length > 0) {
    const { error } = await sb
      .from("group_decks")
      .update({ archived_at: new Date().toISOString() })
      .eq("id", groupDeckId);
    if (error) {
      setStatus($("group-decks-status"), error.message, "err");
      return;
    }
    setStatus($("group-decks-status"), `"${d.name}" archived (match stats preserved).`, "ok");
  } else {
    const { error } = await sb.from("group_decks").delete().eq("id", groupDeckId);
    if (error) {
      setStatus($("group-decks-status"), error.message, "err");
      return;
    }
    setStatus($("group-decks-status"), `"${d.name}" removed.`, "ok");
  }

  await loadGroupDetails(selectedGroupId);
};

function renderGroupMembersSection() {
  const listEl = $("group-members-list");
  const grp = myGroups.find((g) => String(g.id) === String(selectedGroupId));
  const ownerId = String(grp?.owner_id || "");
  const amIOwner = ownerId === String(currentUser?.id || "");

  if (!groupMembers.length) {
    listEl.innerHTML = `<p class="muted">No members found.</p>`;
    return;
  }

  listEl.innerHTML = groupMembers
    .map((m) => {
      const isMemberOwner = String(m.user_id) === ownerId;
      const isMe = String(m.user_id) === String(currentUser?.id || "");
      const badge = isMemberOwner ? `<span class="group-role-pill owner">Owner</span>` : "";
      const removeBtn =
        amIOwner && !isMe
          ? `<button type="button" class="history-del-btn" onclick="removeGroupMember('${escapeHtml(m.user_id)}')">Remove</button>`
          : "";
      return `
        <div class="group-member-row">
          <div class="group-member-left">
            ${renderMiniAvatarHtml(m.name, m.avatar_url)}
            <div class="lb-name">${escapeHtml(m.name)}${isMe ? " (You)" : ""}${badge}</div>
          </div>
          ${removeBtn}
        </div>
      `;
    })
    .join("");
}

window.removeGroupMember = async function (targetUserId) {
  if (!selectedGroupId || !targetUserId) return;
  const member = groupMembers.find((m) => String(m.user_id) === String(targetUserId));
  if (!confirm(`Remove "${member?.name || "this member"}" from the group?`)) return;

  const { error } = await sb
    .from("group_members")
    .delete()
    .eq("group_id", selectedGroupId)
    .eq("user_id", targetUserId);

  if (error) {
    setStatus($("group-members-status"), error.message, "err");
    return;
  }
  setStatus($("group-members-status"), "Member removed.", "ok");
  await loadGroupDetails(selectedGroupId);
};

$("btn-send-group-invite")?.addEventListener("click", async () => {
  if (!selectedGroupId) return;
  const inp = $("group-invite-input");
  const query = (inp?.value || "").trim();
  if (!query) {
    setStatus($("group-members-status"), "Enter a username or email.", "err");
    return;
  }

  setStatus($("group-members-status"), "Looking up player...");
  let targetId = null;

  if (query.includes("@")) {
    const { data: emailRes } = await sb.rpc("get_user_id_by_email", { email_in: query.toLowerCase() });
    if (Array.isArray(emailRes) && emailRes.length > 0) {
      targetId = emailRes[0].id;
    }
  }

  if (!targetId) {
    const { data: prof } = await sb
      .from("profiles")
      .select("id, nickname")
      .ilike("nickname", query)
      .limit(1);
    if (Array.isArray(prof) && prof.length > 0) {
      targetId = prof[0].id;
    }
  }

  if (!targetId) {
    setStatus($("group-members-status"), `No player found matching "${query}".`, "err");
    return;
  }

  if (groupMembers.some((m) => String(m.user_id) === String(targetId))) {
    setStatus($("group-members-status"), "This player is already in the group.", "err");
    return;
  }

  const { error: invErr } = await sb.from("group_invitations").upsert(
    {
      group_id: selectedGroupId,
      inviter_id: currentUser.id,
      invitee_id: targetId,
      status: "pending",
    },
    { onConflict: "group_id,invitee_id" }
  );

  if (invErr) {
    setStatus($("group-members-status"), invErr.message, "err");
    return;
  }

  inp.value = "";
  setStatus($("group-members-status"), "Invitation sent!", "ok");
});

// ---- SEARCH PAGE (INSTAGRAM-STYLE PLAYERS & PUBLIC DECKS) ----
const STORAGE_RECENT_PROFILES_KEY = "manastat_recent_profiles_v1";
let searchMode = "players"; // "players" | "decks"
let globalSearchTimer = null;
let lastSearchDecks = [];
let publicProfileShowcase = [];
let publicProfileWishlist = [];
let publicProfileCardsTab = "showcase";
let publicDeckReturnTarget = "search";
let activeWishlistCardList = [];

function getRecentProfiles() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_RECENT_PROFILES_KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}
const STORAGE_RECENT_DECKS_KEY = "manastat_recent_decks_v1";

function getRecentDecks() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORAGE_RECENT_DECKS_KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveRecentDeck(deck, ownerName = "") {
  if (!deck || !deck.id) return;
  const list = getRecentDecks().filter((d) => String(d.id) !== String(deck.id));
  list.unshift({
    id: deck.id,
    name: deck.name || "Untitled",
    format: getDeckFormatLabel(deck),
    owner_name: ownerName || deck.owner_name || "Player",
    bg_image_url: extractDeckImageUrl(deck) || deck._resolvedArtUrl || "",
  });
  try {
    localStorage.setItem(STORAGE_RECENT_DECKS_KEY, JSON.stringify(list.slice(0, 10)));
  } catch {
    // ignore
  }
}

window.clearRecentDecks = function () {
  localStorage.removeItem(STORAGE_RECENT_DECKS_KEY);
  runGlobalSearch();
};
function saveRecentProfile(prof) {
  if (!prof || !prof.id) return;
  const list = getRecentProfiles().filter((p) => String(p.id) !== String(prof.id));
  list.unshift({
    id: prof.id,
    nickname: (prof.nickname || "Player").trim(),
    bio: (prof.bio || "").trim(),
    avatar_url: (prof.avatar_url || "").trim(),
  });
  try {
    localStorage.setItem(STORAGE_RECENT_PROFILES_KEY, JSON.stringify(list.slice(0, 10)));
  } catch {
    // ignore
  }
}

window.clearRecentProfiles = function () {
  localStorage.removeItem(STORAGE_RECENT_PROFILES_KEY);
  runGlobalSearch();
};

async function fetchWishlistForUser(uid, profileRow) {
  if (Array.isArray(profileRow?.wishlist) && profileRow.wishlist.length > 0) {
    return profileRow.wishlist.filter((c) => c && (c.name || c.image_url || c.card_image_url));
  }
  try {
    const { data, error } = await sb
      .from("user_wishlist")
      .select("*")
      .eq("user_id", uid)
      .order("name", { ascending: true });
    if (!error && Array.isArray(data)) {
      return data.filter((c) => c && (c.name || c.image_url || c.card_image_url));
    }
  } catch {
    // ignore if table does not exist
  }
  return [];
}

function renderCardGridInto(el, cards, emptyMsg) {
  if (!el) return;
  if (!cards || !cards.length) {
    el.innerHTML = `<p class="muted" style="grid-column:1 / -1;margin:4px 0;">${escapeHtml(emptyMsg)}</p>`;
    return;
  }
  activeWishlistCardList = cards;
  el.innerHTML = cards
    .map((c, idx) => {
      const img = c.card_image_url || c.image_url || "";
      const isFoil = Boolean(c.foil);
      const setInfo = [
        (c.set_code || c.set || "").toUpperCase(),
        c.collector_number ? `#${c.collector_number}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      return `
        <div class="flex-card-slot ${isFoil ? "is-foil" : ""}" onclick="openWishlistCardDetail(${idx})">
          <div class="flex-card-img-wrap">
            ${isFoil ? `<span class="flex-foil-badge">✨ Foil</span>` : ""}
            ${img ? `<img src="${escapeHtml(img)}" alt="${escapeHtml(c.name || "Card")}" loading="lazy" />` : ""}
          </div>
          <div class="flex-card-name">${escapeHtml(c.name || "Card")}</div>
          ${setInfo ? `<div class="flex-card-set">${escapeHtml(setInfo)}</div>` : ""}
        </div>
      `;
    })
    .join("");
}

window.openWishlistCardDetail = async function (idx) {
  const card = activeWishlistCardList[idx];
  if (!card) return;

  const isFoil = Boolean(card.foil);
  const initialImg = card.card_image_url || toNormalCardUrl(card.image_url || "");

  let setCode = String(card.set_code || card.set || "").trim().toLowerCase();
  if (!setCode && card.set_name) {
    const m = String(card.set_name).match(/\(([a-z0-9]{2,6})\)/i);
    if (m) setCode = m[1].toLowerCase();
  }
  const collectorNum = String(card.collector_number || "").trim();

  let scryfallId = String(card.scryfall_id || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(scryfallId)) {
    const urlMatch = String(initialImg || "").match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    scryfallId = urlMatch ? urlMatch[1] : "";
  }

  $("wl-detail-img").src = initialImg || "";
  $("wl-detail-img-wrap")?.classList.toggle("is-foil", isFoil);
  $("wl-detail-foil-badge")?.classList.toggle("hidden", !isFoil);
  $("wl-detail-name").textContent = card.name || "Card";
  $("wl-detail-mana").innerHTML = renderManaPipsHtml(card.mana_cost || "");
  $("wl-detail-type").textContent = card.type_line || "";
  $("wl-detail-set").textContent = [
    setCode ? `[${setCode.toUpperCase()}]` : "",
    card.set_name || "",
    collectorNum ? `#${collectorNum}` : "",
  ].filter(Boolean).join(" ");
  $("wl-detail-prices").innerHTML = "";
  $("wl-detail-oracle").textContent = "Loading card details...";
  setStatus($("wl-detail-status"), "");
  $("wishlist-detail-modal")?.classList.remove("hidden");

  try {
    const candidates = [];
    if (scryfallId) {
      candidates.push(`https://api.scryfall.com/cards/${encodeURIComponent(scryfallId)}`);
    }
    if (setCode && collectorNum) {
      candidates.push(`https://api.scryfall.com/cards/${encodeURIComponent(setCode)}/${encodeURIComponent(collectorNum)}`);
    }
    if (card.name && setCode) {
      candidates.push(`https://api.scryfall.com/cards/named?exact=${encodeURIComponent(card.name)}&set=${encodeURIComponent(setCode)}`);
      candidates.push(`https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(card.name)}&set=${encodeURIComponent(setCode)}`);
    }
    if (card.name) {
      candidates.push(`https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(card.name)}`);
    }

    let sc = null;
    for (const url of candidates) {
      const resp = await fetch(url);
      if (resp.ok) {
        sc = await resp.json();
        break;
      }
    }

    if (!sc) {
      $("wl-detail-oracle").textContent = "Card details not available on Scryfall.";
      return;
    }

    const img = sc.image_uris?.normal || sc.card_faces?.[0]?.image_uris?.normal || initialImg;
    if (img) $("wl-detail-img").src = img;

    $("wl-detail-name").textContent = sc.name || card.name || "Card";
    $("wl-detail-mana").innerHTML = renderManaPipsHtml(extractManaCostFromScryfall(sc));
    $("wl-detail-type").textContent = sc.type_line || "";

    const rar = sc.rarity ? sc.rarity.charAt(0).toUpperCase() + sc.rarity.slice(1) : "";
    $("wl-detail-set").textContent = [
      sc.set ? `[${sc.set.toUpperCase()}]` : "",
      sc.set_name || "",
      sc.collector_number ? `#${sc.collector_number}` : "",
      rar,
    ].filter(Boolean).join(" · ");

    const pEur = sc.prices?.eur ? `€ ${Number(sc.prices.eur).toFixed(2)}` : "—";
    const pFoil = sc.prices?.eur_foil ? `€ ${Number(sc.prices.eur_foil).toFixed(2)}` : "—";
    const pUsd = sc.prices?.usd ? `$ ${Number(sc.prices.usd).toFixed(2)}` : "—";

    $("wl-detail-prices").innerHTML = `
      <div class="wl-price-box"><div class="wl-price-lbl">EUR</div><div class="wl-price-val">${pEur}</div></div>
      <div class="wl-price-box"><div class="wl-price-lbl">EUR Foil</div><div class="wl-price-val">${pFoil}</div></div>
      <div class="wl-price-box"><div class="wl-price-lbl">USD</div><div class="wl-price-val">${pUsd}</div></div>
    `;

    const oracle = extractOracleTextFromScryfall(sc);
    const pt = sc.power && sc.toughness ? `\n\n${sc.power}/${sc.toughness}` : (sc.loyalty ? `\n\nLoyalty: ${sc.loyalty}` : "");
    $("wl-detail-oracle").textContent = (oracle || "No rules text.") + pt;
  } catch {
    $("wl-detail-oracle").textContent = "Failed to load card details.";
  }
};

$("btn-close-wl-detail")?.addEventListener("click", () => {
  $("wishlist-detail-modal")?.classList.add("hidden");
});

$("wishlist-detail-modal")?.addEventListener("click", (e) => {
  if (e.target === $("wishlist-detail-modal")) {
    $("wishlist-detail-modal")?.classList.add("hidden");
  }
});

function updateSearchDeckFiltersUi() {
  const filtersBox = $("search-deck-filters");
  const fmtSel = $("search-deck-format-select");
  const cmdInp = $("search-deck-commander-input");
  const cardFilters = $("search-card-filters");
  const cardsGrid = $("search-cards-grid");
  const loadMoreBtn = $("btn-scf-load-more");
  const resultsList = $("global-search-results");
  const searchInp = $("global-search-input");

  const isDecks = searchMode === "decks";
  const isCards = searchMode === "cards";

  if (filtersBox && fmtSel && cmdInp) {
    if (isDecks) {
      filtersBox.classList.remove("hidden");
      const isCmd = isCommanderFormat(fmtSel.value);
      cmdInp.classList.toggle("hidden", !isCmd);
      if (!isCmd) cmdInp.value = "";
    } else {
      filtersBox.classList.add("hidden");
    }
  }

  cardFilters?.classList.toggle("hidden", !isCards);
  cardsGrid?.classList.toggle("hidden", !isCards);
  resultsList?.classList.toggle("hidden", isCards);

  if (!isCards) {
    loadMoreBtn?.classList.add("hidden");
  } else {
    loadMoreBtn?.classList.toggle("hidden", !searchCardNextPage);
  }

  if (searchInp) {
    if (isCards) searchInp.placeholder = "Search card name...";
    else if (isDecks) searchInp.placeholder = "Search public decks...";
    else searchInp.placeholder = "Search players...";
  }
}

async function initSearchTab() {
  $("public-profile-view")?.classList.add("hidden");
  $("public-deck-view")?.classList.add("hidden");
  $("search-main-view")?.classList.remove("hidden");
  updateSearchDeckFiltersUi();
  await runGlobalSearch();
}

function setSearchModeTab(mode) {
  searchMode = mode;
  $("btn-search-tab-players")?.classList.toggle("active", mode === "players");
  $("btn-search-tab-decks")?.classList.toggle("active", mode === "decks");
  $("btn-search-tab-cards")?.classList.toggle("active", mode === "cards");
  setStatus($("global-search-status"), "");
  updateSearchDeckFiltersUi();
  if (mode !== "cards") {
    runGlobalSearch();
  }
}

$("btn-search-tab-players")?.addEventListener("click", () => setSearchModeTab("players"));
$("btn-search-tab-decks")?.addEventListener("click", () => setSearchModeTab("decks"));
$("btn-search-tab-cards")?.addEventListener("click", () => setSearchModeTab("cards"));

$("global-search-input")?.addEventListener("input", () => {
  clearTimeout(globalSearchTimer);
  globalSearchTimer = setTimeout(() => {
    if (searchMode === "cards") runCardSearch();
    else runGlobalSearch();
  }, 320);
});

$("global-search-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && searchMode === "cards") {
    clearTimeout(globalSearchTimer);
    runCardSearch();
  }
});
$("search-deck-format-select")?.addEventListener("change", () => {
  updateSearchDeckFiltersUi();
  runGlobalSearch();
});

$("search-deck-commander-input")?.addEventListener("input", () => {
  clearTimeout(globalSearchTimer);
  globalSearchTimer = setTimeout(runGlobalSearch, 260);
});

function renderPlayerRowsHtml(rows) {
  return rows
    .map((p) => {
      const nick = (p.nickname || "Player").trim();
      const bio = (p.bio || "").trim();
      const av = (p.avatar_url || "").trim();
      const avHtml = av
        ? `<img src="${escapeHtml(av)}" alt="${escapeHtml(nick)}" loading="lazy" />`
        : escapeHtml(nick.slice(0, 1).toUpperCase());
      return `
        <div class="search-player-row" onclick="openPublicProfile('${escapeHtml(p.id)}')">
          <div class="search-player-avatar">${avHtml}</div>
          <div class="search-player-info">
            <div class="search-player-name">${escapeHtml(nick)}</div>
            <div class="search-player-bio">${bio ? escapeHtml(bio) : "Tap to view profile"}</div>
          </div>
          <div class="deck-banner-arrow">›</div>
        </div>
      `;
    })
    .join("");
}

async function runGlobalSearch() {
  if (!currentUser) return;
  const q = ($("global-search-input")?.value || "").trim();
  const listEl = $("global-search-results");
  if (!listEl) return;
  if (searchMode === "cards") {
    await runCardSearch();
    return;
  }

  if (searchMode === "players") {
    if (!q) {
      setStatus($("global-search-status"), "");
      const recents = getRecentProfiles();
      if (!recents.length) {
        listEl.innerHTML = `<p class="muted">Start typing a username to search players.</p>`;
        return;
      }
      listEl.innerHTML = `
        <div class="search-recent-header">
          <span>Recent</span>
          <button type="button" class="search-recent-clear" onclick="clearRecentProfiles()">Clear</button>
        </div>
        ${renderPlayerRowsHtml(recents)}
      `;
      return;
    }

    setStatus($("global-search-status"), "Searching...");
    const { data, error } = await sb
      .from("profiles")
      .select("id, nickname, bio, avatar_url")
      .ilike("nickname", `%${q}%`)
      .order("nickname", { ascending: true })
      .limit(25);

    if (error) {
      setStatus($("global-search-status"), error.message, "err");
      return;
    }
    const rows = (data || []).filter((p) => (p.nickname || "").trim() !== "");
    setStatus($("global-search-status"), "");
    if (!rows.length) {
      listEl.innerHTML = `<p class="muted">No players found.</p>`;
      return;
    }
    listEl.innerHTML = renderPlayerRowsHtml(rows);
    return;
  }

  // Public decks search with Format + optional Commander filter
  const fmtFilter = $("search-deck-format-select")?.value || "ALL";
  const cmdFilter = ($("search-deck-commander-input")?.value || "").trim().toLowerCase();
  if (!q && fmtFilter === "ALL" && !cmdFilter) {
    setStatus($("global-search-status"), "");
    const recents = getRecentDecks();
    if (!recents.length) {
      listEl.innerHTML = `<p class="muted">Start typing or select a format to search public decks.</p>`;
      return;
    }
    listEl.innerHTML = `
      <div class="search-recent-header">
        <span>Recent</span>
        <button type="button" class="search-recent-clear" onclick="clearRecentDecks()">Clear</button>
      </div>
      ${recents
        .map((d) => {
          const bgStyle = d.bg_image_url ? `style="background-image: url('${escapeHtml(d.bg_image_url)}');"` : "";
          return `
            <button type="button" class="deck-banner-card" ${bgStyle} onclick="openPublicDeck('${escapeHtml(d.id)}', 'search', '${escapeHtml(d.owner_name || "Player")}')">
              <div class="deck-banner-content">
                <div>
                  <div class="deck-banner-title">${escapeHtml(d.name || "Untitled")}</div>
                  <div class="deck-banner-sub">${escapeHtml(d.format || "Deck")} · by ${escapeHtml(d.owner_name || "Player")}</div>
                </div>
                <div class="deck-banner-arrow">›</div>
              </div>
            </button>
          `;
        })
        .join("")}
    `;
    return;
  }

  setStatus($("global-search-status"), "Searching...");
  let deckQuery = sb
    .from("decks")
    .select("*")
    .eq("is_public", true)
    .order("name", { ascending: true })
    .limit(60);
  if (q) {
    deckQuery = deckQuery.ilike("name", `%${q}%`);
  }
  const { data: decksData, error: dErr } = await deckQuery;
  if (dErr) {
    setStatus($("global-search-status"), dErr.message, "err");
    return;
  }

  let filteredDecks = decksData || [];
  if (fmtFilter !== "ALL") {
    filteredDecks = filteredDecks.filter(
      (d) => getDeckFormatLabel(d).toLowerCase() === fmtFilter.toLowerCase()
    );
  }
  if (cmdFilter && isCommanderFormat(fmtFilter)) {
    filteredDecks = filteredDecks.filter((d) => {
      if (String(d.commander || "").toLowerCase().includes(cmdFilter)) return true;
      if (Array.isArray(d.cards_json)) {
        return d.cards_json.some(
          (c) => c && c.is_commander && String(c.name || "").toLowerCase().includes(cmdFilter)
        );
      }
      return false;
    });
  }

  lastSearchDecks = filteredDecks;
  setStatus($("global-search-status"), "");
  if (!lastSearchDecks.length) {
    listEl.innerHTML = `<p class="muted">No public decks found.</p>`;
    return;
  }

  const ownerIds = Array.from(new Set(lastSearchDecks.map((d) => d.owner_id).filter(Boolean)));
  let ownerMap = {};
  if (ownerIds.length) {
    const { data: profs } = await sb.from("profiles").select("id, nickname").in("id", ownerIds);
    ownerMap = Object.fromEntries((profs || []).map((p) => [p.id, p.nickname || "Player"]));
  }

  listEl.innerHTML = lastSearchDecks
    .map((d) => {
      const bg = extractDeckImageUrl(d) || d._resolvedArtUrl || "";
      const bgStyle = bg ? `style="background-image: url('${escapeHtml(bg)}');"` : "";
      const fmtText = getDeckFormatLabel(d);
      const ownerName = ownerMap[d.owner_id] || "Player";
      const ciHtml = renderDeckBannerCiHtml(d);
      return `
        <button type="button" class="deck-banner-card" data-pub-deck-id="${escapeHtml(d.id)}" ${bgStyle} onclick="openPublicDeck('${escapeHtml(d.id)}', 'search', '${escapeHtml(ownerName)}')">
          <div class="deck-banner-content">
            <div style="min-width:0;">
              <div class="deck-banner-title-row">
                <div class="deck-banner-title">${escapeHtml(d.name || "Untitled")}</div>
                ${ciHtml}
              </div>
              <div class="deck-banner-sub">${escapeHtml(fmtText)} · by ${escapeHtml(ownerName)}</div>
            </div>
            <div class="deck-banner-arrow">›</div>
          </div>
        </button>
      `;
    })
    .join("");

  for (const d of lastSearchDecks) {
    if (!extractDeckImageUrl(d)) {
      resolveDeckArtwork(d).then((artUrl) => {
        if (artUrl) {
          d._resolvedArtUrl = artUrl;
          const el = document.querySelector(`[data-pub-deck-id="${d.id}"]`);
          if (el) el.style.backgroundImage = `url("${artUrl}")`;
        }
      });
    }
  }
}


// ---- SEARCH: SPECIFIC CARDS (SCRYFALL) ----
let searchCardResults = [];
let searchCardNextPage = null;
const selectedCardColors = new Set();

function buildScryfallCardQuery() {
  const parts = [];

  // 1. Nome (usa la barra di ricerca principale #global-search-input)
  const nameVal = ($("global-search-input")?.value || "").trim();
  if (nameVal) parts.push(nameVal);

  // 2. Tipo
  const typeVal = ($("scf-type")?.value || "").trim();
  if (typeVal) parts.push(`t:${typeVal}`);

  // 3. Colori (W, U, B, R, G, C)
  if (selectedCardColors.size > 0) {
    if (selectedCardColors.has("c") && selectedCardColors.size === 1) {
      parts.push("c:c");
    } else {
      const colors = [...selectedCardColors].filter((c) => c !== "c").join("");
      if (colors) parts.push(`c:${colors}`);
    }
  }

  // 4. Parole chiave / testo regole (separate da virgola)
  const kwRaw = ($("scf-keywords")?.value || "").trim();
  if (kwRaw) {
    kwRaw
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean)
      .forEach((k) => parts.push(`o:"${k.replace(/"/g, "")}"`));
  }

  // 5. Costo di mana (MV / CMC)
  const cmcVal = ($("scf-cmc")?.value || "").trim();
  const cmcOp = $("scf-cmc-op")?.value || "=";
  if (cmcVal !== "") parts.push(`mv${cmcOp}${cmcVal}`);

  // 6. Set (codice espansione, es. mh3, blb)
  const setVal = ($("scf-set")?.value || "").trim().toLowerCase();
  if (setVal) parts.push(`e:${setVal}`);

  // 7. Rarità
  const rarityVal = ($("scf-rarity")?.value || "").trim();
  if (rarityVal) parts.push(`r:${rarityVal}`);

  return parts.join(" ");
}

function renderSearchedCards() {
  const grid = $("search-cards-grid");
  const loadMoreBtn = $("btn-scf-load-more");
  if (!grid) return;

  if (!searchCardResults.length) {
    grid.innerHTML = `<p class="muted" style="grid-column:1/-1;text-align:center;">No cards found.</p>`;
    loadMoreBtn?.classList.add("hidden");
    return;
  }

  grid.innerHTML = searchCardResults
    .map((c, idx) => {
      const img =
        c.image_uris?.normal ||
        c.image_uris?.small ||
        c.card_faces?.[0]?.image_uris?.normal ||
        c.card_faces?.[0]?.image_uris?.small ||
        "";
      const eur = c.prices?.eur ? `€${Number(c.prices.eur).toFixed(2)}` : "—";
      const setCode = (c.set || "").toUpperCase();
      return `
        <div class="scf-card-tile" onclick="openSearchedCardDetail(${idx})">
          ${img ? `<img src="${escapeHtml(img)}" alt="${escapeHtml(c.name || "")}" loading="lazy" />` : ""}
          <div class="scf-card-name">${escapeHtml(c.name || "")}</div>
          <div class="scf-card-meta">
            <span>${escapeHtml(setCode)}</span>
            <span>${eur}</span>
          </div>
        </div>
      `;
    })
    .join("");

  loadMoreBtn?.classList.toggle("hidden", !searchCardNextPage);
}

async function runCardSearch(nextPageUrl = null) {
  const grid = $("search-cards-grid");
  const loadMoreBtn = $("btn-scf-load-more");
  if (!grid) return;

  let url = nextPageUrl;
  if (!url) {
    const q = buildScryfallCardQuery();
    if (!q) {
      searchCardResults = [];
      searchCardNextPage = null;
      grid.innerHTML = `<p class="muted" style="grid-column:1/-1;text-align:center;">Enter a card name or select at least one filter.</p>`;
      loadMoreBtn?.classList.add("hidden");
      setStatus($("global-search-status"), "");
      return;
    }
    url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=cards`;
    searchCardResults = [];
    setStatus($("global-search-status"), "Searching Scryfall...");
  } else {
    setStatus($("global-search-status"), "Loading more cards...");
  }

  try {
    const resp = await fetch(url);
    if (!resp.ok) {
      if (!nextPageUrl) {
        searchCardResults = [];
        searchCardNextPage = null;
        renderSearchedCards();
      }
      setStatus($("global-search-status"), "");
      return;
    }
    const json = await resp.json();
    const incoming = json.data || [];
    searchCardResults = nextPageUrl ? searchCardResults.concat(incoming) : incoming;
    searchCardNextPage = json.has_more ? json.next_page : null;
    setStatus($("global-search-status"), "");
    renderSearchedCards();
  } catch {
    setStatus($("global-search-status"), "Scryfall connection error.", "err");
  }
}

let activeSearchedScryfallCard = null;
let activeSearchedFaceIdx = 0;

function renderSearchedCardFace() {
  const sc = activeSearchedScryfallCard;
  if (!sc) return;
  const faces = Array.isArray(sc.card_faces) && sc.card_faces.length > 1 ? sc.card_faces : null;
  const face = faces ? faces[activeSearchedFaceIdx % faces.length] : sc;

  const img =
    face.image_uris?.normal ||
    sc.image_uris?.normal ||
    sc.card_faces?.[0]?.image_uris?.normal ||
    "";

  if ($("scd-img")) $("scd-img").src = img;
  $("btn-scd-flip")?.classList.toggle("hidden", !faces || !faces[1]?.image_uris?.normal);

  if ($("scd-name")) $("scd-name").textContent = face.name || sc.name || "Card";
  if ($("scd-mana")) {
    $("scd-mana").innerHTML = renderManaPipsHtml(face.mana_cost || extractManaCostFromScryfall(sc));
  }
  if ($("scd-type")) $("scd-type").textContent = face.type_line || sc.type_line || "";

  const oracle = face.oracle_text || extractOracleTextFromScryfall(sc);
  const pt =
    face.power && face.toughness
      ? `\n\n${face.power}/${face.toughness}`
      : face.loyalty
        ? `\n\nLoyalty: ${face.loyalty}`
        : "";
  if ($("scd-oracle")) $("scd-oracle").textContent = (oracle || "No rules text.") + pt;

  const flavorEl = $("scd-flavor");
  if (flavorEl) {
    const fl = face.flavor_text || sc.flavor_text || "";
    flavorEl.textContent = fl;
    flavorEl.classList.toggle("hidden", !fl);
  }
}

window.openSearchedCardDetail = async function (idx) {
  const sc = searchCardResults[idx];
  if (!sc) return;

  activeSearchedScryfallCard = sc;
  activeSearchedFaceIdx = 0;
  renderSearchedCardFace();

  const rar = sc.rarity ? sc.rarity.charAt(0).toUpperCase() + sc.rarity.slice(1) : "";
  const year = sc.released_at ? sc.released_at.slice(0, 4) : "";
  if ($("scd-meta")) {
    $("scd-meta").textContent = [
      sc.set ? `[${sc.set.toUpperCase()}]` : "",
      sc.set_name || "",
      sc.collector_number ? `#${sc.collector_number}` : "",
      rar,
      sc.artist ? `Art: ${sc.artist}` : "",
      year,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  if ($("scd-prices")) {
    const pEur = sc.prices?.eur ? `€ ${Number(sc.prices.eur).toFixed(2)}` : "—";
    const pFoil = sc.prices?.eur_foil ? `€ ${Number(sc.prices.eur_foil).toFixed(2)}` : "—";
    const pUsd = sc.prices?.usd ? `$ ${Number(sc.prices.usd).toFixed(2)}` : "—";
    $("scd-prices").innerHTML = `
      <div class="wl-price-box"><div class="wl-price-lbl">EUR</div><div class="wl-price-val">${pEur}</div></div>
      <div class="wl-price-box"><div class="wl-price-lbl">EUR Foil</div><div class="wl-price-val">${pFoil}</div></div>
      <div class="wl-price-box"><div class="wl-price-lbl">USD</div><div class="wl-price-val">${pUsd}</div></div>
    `;
  }

  const cmBtn = $("btn-scd-cardmarket");
  if (cmBtn) {
    cmBtn.href =
      sc.purchase_uris?.cardmarket ||
      `https://www.cardmarket.com/en/Magic/Products/Search?searchString=${encodeURIComponent(sc.name || "")}`;
  }

  const legBox = $("scd-legalities");
  if (legBox) {
    const formats = [
      ["commander", "Commander"],
      ["standard", "Standard"],
      ["modern", "Modern"],
      ["pioneer", "Pioneer"],
      ["pauper", "Pauper"],
      ["legacy", "Legacy"],
      ["vintage", "Vintage"],
      ["brawl", "Brawl"],
    ];
    const legs = sc.legalities || {};
    legBox.innerHTML = formats
      .map(([key, label]) => {
        const st = String(legs[key] || "not_legal").toLowerCase();
        const txt = st === "legal" ? "Legal" : st === "banned" ? "Banned" : st === "restricted" ? "Restr." : "No";
        return `
          <div class="scd-leg-pill">
            <span>${label}</span>
            <span class="scd-leg-badge ${escapeHtml(st)}">${txt}</span>
          </div>
        `;
      })
      .join("");
  }

  if ($("scd-col-finish")) $("scd-col-finish").value = "nonfoil";
  if ($("scd-col-qty")) $("scd-col-qty").value = "1";
  if ($("scd-deck-qty")) $("scd-deck-qty").value = "1";
  setStatus($("scd-status"), "");
  if (!myBinders.length && currentUser && typeof loadUserBinders === "function") {
    await loadUserBinders();
  }
  const binderSel = $("scd-col-binder");
  if (binderSel) {
    binderSel.innerHTML =
      `<option value="">No Binder</option>` +
      myBinders
        .map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name || "Binder")}</option>`)
        .join("");
  }
  if (!myDecks.length && currentUser) {
    await loadDecks();
  }
  const deckSel = $("scd-deck-select");
  if (deckSel) {
    if (myDecks.length) {
      deckSel.innerHTML = myDecks
        .map(
          (d) =>
            `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name || "Untitled")} (${escapeHtml(getDeckFormatLabel(d))})</option>`
        )
        .join("");
    } else {
      deckSel.innerHTML = `<option value="">No decks found</option>`;
    }
  }

  $("search-card-detail-modal")?.classList.remove("hidden");
};

$("btn-scd-flip")?.addEventListener("click", () => {
  activeSearchedFaceIdx += 1;
  renderSearchedCardFace();
});

$("btn-close-scd")?.addEventListener("click", () => {
  $("search-card-detail-modal")?.classList.add("hidden");
});

$("search-card-detail-modal")?.addEventListener("click", (e) => {
  if (e.target === $("search-card-detail-modal")) {
    $("search-card-detail-modal")?.classList.add("hidden");
  }
});

$("btn-scd-add-col")?.addEventListener("click", async () => {
  const sc = activeSearchedScryfallCard;
  if (!sc || !currentUser) return;

  const isFoil = $("scd-col-finish")?.value === "foil";
  const qty = Math.max(1, parseInt($("scd-col-qty")?.value || "1", 10));
  const binderId = ($("scd-col-binder")?.value || "").trim();
  const row = buildCollectionRowFromScryfall(sc, isFoil, qty);

  const btn = $("btn-scd-add-col");
  if (btn) btn.disabled = true;
  setStatus($("scd-status"), `Adding ${qty}x ${row.name} to Collection...`);

  try {
    const { data: existing, error: selErr } = await sb
      .from("user_collection")
      .select("id, quantity")
      .eq("user_id", currentUser.id)
      .eq("scryfall_id", row.scryfall_id)
      .eq("foil", row.foil)
      .maybeSingle();

    if (selErr) throw selErr;

    let colItemId = null;
    if (existing) {
      const { error } = await sb
        .from("user_collection")
        .update({
          quantity: (existing.quantity || 0) + qty,
          price_eur: row.price_eur,
          price_eur_foil: row.price_eur_foil,
          updated_at: new Date().toISOString(),
        })
        .eq("id", existing.id);
      if (error) throw error;
      colItemId = existing.id;
    } else {
      const { data: inserted, error } = await sb
        .from("user_collection")
        .insert(row)
        .select("id")
        .single();
      if (error) throw error;
      colItemId = inserted?.id || null;
    }

    if (binderId && colItemId) {
      await sb
        .from("user_binder_items")
        .upsert({ binder_id: binderId, collection_item_id: colItemId });
      if (!binderItemsMap.has(binderId)) binderItemsMap.set(binderId, new Set());
      binderItemsMap.get(binderId).add(String(colItemId));
    }

    const bName = binderId ? myBinders.find((b) => String(b.id) === binderId)?.name : "";
    const extraTxt = bName ? ` & "${bName}"` : "";
    setStatus($("scd-status"), `Added ${qty}x ${row.name}${isFoil ? " (Foil)" : ""} to Collection${extraTxt}!`, "ok");
    if (typeof loadUserCollection === "function") loadUserCollection();
  } catch (err) {
    setStatus($("scd-status"), `Error: ${err.message || err}`, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
});

$("btn-scd-add-deck")?.addEventListener("click", async () => {
  const sc = activeSearchedScryfallCard;
  const targetDeckId = $("scd-deck-select")?.value || "";
  if (!sc || !currentUser) return;
  if (!targetDeckId) {
    setStatus($("scd-status"), "Create or select a deck first.", "err");
    return;
  }

  const qty = Math.max(1, parseInt($("scd-deck-qty")?.value || "1", 10));
  const payload = {
    ...buildCollectionRowFromScryfall(sc, false, qty),
    oracle_text: extractOracleTextFromScryfall(sc),
  };

  const btn = $("btn-scd-add-deck");
  if (btn) btn.disabled = true;
  setStatus($("scd-status"), `Adding ${qty}x ${sc.name} to deck...`);

  try {
    const deckName = await saveScanQueueToDeck(targetDeckId, [payload]);
    setStatus($("scd-status"), `Added ${qty}x ${sc.name} to "${deckName}"!`, "ok");
  } catch (err) {
    setStatus($("scd-status"), `Error: ${err.message || err}`, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.querySelectorAll("#scf-colors .scf-color-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const col = btn.dataset.color;
    if (selectedCardColors.has(col)) {
      selectedCardColors.delete(col);
      btn.classList.remove("active");
    } else {
      selectedCardColors.add(col);
      btn.classList.add("active");
    }
  });
});

$("btn-scf-apply")?.addEventListener("click", () => runCardSearch());
$("btn-scf-load-more")?.addEventListener("click", () => {
  if (searchCardNextPage) runCardSearch(searchCardNextPage);
});

$("btn-scf-reset")?.addEventListener("click", () => {
  if ($("global-search-input")) $("global-search-input").value = "";
  if ($("scf-type")) $("scf-type").value = "";
  if ($("scf-rarity")) $("scf-rarity").value = "";
  if ($("scf-keywords")) $("scf-keywords").value = "";
  if ($("scf-cmc")) $("scf-cmc").value = "";
  if ($("scf-cmc-op")) $("scf-cmc-op").value = "=";
  if ($("scf-set")) $("scf-set").value = "";
  selectedCardColors.clear();
  document.querySelectorAll("#scf-colors .scf-color-btn").forEach((b) => b.classList.remove("active"));
  searchCardResults = [];
  searchCardNextPage = null;
  if ($("search-cards-grid")) $("search-cards-grid").innerHTML = "";
  $("btn-scf-load-more")?.classList.add("hidden");
  setStatus($("global-search-status"), "");
});
let pubProfileTargetUid = null;
let pubProfileFriendship = null;

async function refreshPublicFriendButton(targetUid) {
  const btn = $("btn-pub-friend-action");
  if (!btn || !currentUser || !targetUid || String(targetUid) === String(currentUser.id)) {
    btn?.classList.add("hidden");
    pubProfileFriendship = null;
    return;
  }

  btn.classList.remove("hidden", "primary", "success-btn", "is-friends", "is-pending");
  btn.disabled = true;
  btn.textContent = "...";

  const { data } = await sb
    .from("friendships")
    .select("id, requester_id, addressee_id, status")
    .or(
      `and(requester_id.eq.${currentUser.id},addressee_id.eq.${targetUid}),and(requester_id.eq.${targetUid},addressee_id.eq.${currentUser.id})`
    )
    .maybeSingle();

  pubProfileFriendship = data || null;
  btn.disabled = false;

  if (!pubProfileFriendship) {
    btn.textContent = "+ Add Friend";
    btn.classList.add("primary");
  } else if (pubProfileFriendship.status === "accepted") {
    btn.textContent = "Friends ✓";
    btn.classList.add("is-friends");
  } else if (String(pubProfileFriendship.requester_id) === String(currentUser.id)) {
    btn.textContent = "Request Sent";
    btn.classList.add("is-pending");
  } else {
    btn.textContent = "Accept Request";
    btn.classList.add("success-btn");
  }
}

$("btn-pub-friend-action")?.addEventListener("click", async () => {
  if (!currentUser || !pubProfileTargetUid) return;
  const btn = $("btn-pub-friend-action");
  btn.disabled = true;

  try {
    if (!pubProfileFriendship) {
      await sb.from("friendships").insert({
        requester_id: currentUser.id,
        addressee_id: pubProfileTargetUid,
        status: "pending",
      });
    } else if (pubProfileFriendship.status === "accepted") {
      if (!confirm("Remove this player from your friends?")) return;
      await sb.from("friendships").delete().eq("id", pubProfileFriendship.id);
    } else if (String(pubProfileFriendship.requester_id) === String(currentUser.id)) {
      if (!confirm("Cancel pending friend request?")) return;
      await sb.from("friendships").delete().eq("id", pubProfileFriendship.id);
    } else {
      await sb
        .from("friendships")
        .update({ status: "accepted" })
        .eq("id", pubProfileFriendship.id);
    }
  } finally {
    await refreshPublicFriendButton(pubProfileTargetUid);
  }
});
window.openPublicProfile = async function (targetUid) {
  if (!targetUid) return;
  pubProfileTargetUid = targetUid;
  refreshPublicFriendButton(targetUid);
  $("search-main-view")?.classList.add("hidden");
  $("public-deck-view")?.classList.add("hidden");
  $("public-profile-view")?.classList.remove("hidden");

  $("pub-profile-nickname").textContent = "Loading...";
  $("pub-profile-bio").textContent = "";
  $("pub-profile-since").textContent = "";
  $("pub-profile-decks-list").innerHTML = `<p class="muted">Loading public decks...</p>`;
  $("pub-profile-cards-grid").innerHTML = "";

  const pRes = await sb
    .from("profiles")
    .select("id, nickname, bio, avatar_url, favorite_cards, created_at")
    .eq("id", targetUid)
    .maybeSingle();
  const profile = pRes.data || {};

  const [pubDecksRes, mpRes, wishlistCards] = await Promise.all([
    sb.from("decks").select("*").eq("owner_id", targetUid).eq("is_public", true).order("name", { ascending: true }),
    sb.from("match_players").select("is_winner").eq("user_id", targetUid),
    fetchWishlistForUser(targetUid, profile),
  ]);

  const pubDecks = pubDecksRes.data || [];
  lastSearchDecks = pubDecks;
  const deckIds = pubDecks.map((d) => d.id).filter(Boolean);

  let histRows = [];
  if (deckIds.length) {
    const hRes = await sb.from("deck_history").select("deck_id, match, win").in("deck_id", deckIds);
    histRows = hRes.data || [];
  }

  const byDeck = {};
  let personalMatches = 0;
  let personalWins = 0;
  for (const r of histRows) {
    const m = Math.max(0, parseInt(r.match || 0, 10));
    const w = Math.max(0, Math.min(parseInt(r.win || 0, 10), m));
    personalMatches += m;
    personalWins += w;
    if (r.deck_id) {
      if (!byDeck[r.deck_id]) byDeck[r.deck_id] = [0, 0];
      byDeck[r.deck_id][0] += m;
      byDeck[r.deck_id][1] += w;
    }
  }

  let groupMatches = 0;
  let groupWins = 0;
  for (const r of mpRes.data || []) {
    groupMatches += 1;
    if (r.is_winner) groupWins += 1;
  }

  const totalMatches = personalMatches + groupMatches;
  const totalWins = personalWins + groupWins;
  const globalWr = totalMatches > 0 ? (totalWins / totalMatches) * 100 : 0;

  const nick = (profile.nickname || "Player").trim();
  saveRecentProfile(profile);
  $("pub-profile-nickname").textContent = nick;
  $("pub-profile-bio").textContent = (profile.bio || "").trim() || "No bio set.";

  if (profile.created_at) {
    const dt = new Date(profile.created_at);
    if (!Number.isNaN(dt.getTime())) {
      $("pub-profile-since").textContent = `Member since ${dt.toLocaleDateString("en-US")}`;
    }
  }

  const avEl = $("pub-profile-avatar");
  const avUrl = (profile.avatar_url || "").trim();
  if (avUrl) {
    avEl.innerHTML = `<img src="${escapeHtml(avUrl)}" alt="Profile avatar" />`;
  } else {
    avEl.textContent = nick.slice(0, 1).toUpperCase();
  }

  $("pub-kpi-winrate").textContent = totalMatches > 0 ? `${globalWr.toFixed(1)}%` : "—";
  $("pub-kpi-winrate-sub").textContent = `${totalWins}W / ${totalMatches}M`;
  $("pub-kpi-matches").textContent = String(totalMatches);
  $("pub-kpi-matches-sub").textContent = `${personalMatches} pers. · ${groupMatches} group`;

  if (pubDecks.length) {
    const best = pubDecks.reduce((b, d) => {
      const [bm, bw] = byDeck[b.id] || [0, 0];
      const [dm, dw] = byDeck[d.id] || [0, 0];
      if (dm !== bm) return dm > bm ? d : b;
      return dw > bw ? d : b;
    }, pubDecks[0]);
    const [bm, bw] = byDeck[best.id] || [0, 0];
    $("pub-fav-deck-name").textContent = best.name || "Deck";
    $("pub-fav-deck-sub").textContent =
      bm > 0 ? `${bm} matches · ${((bw / bm) * 100).toFixed(1)}% WR` : getDeckFormatLabel(best);

    $("pub-profile-decks-list").innerHTML = pubDecks
      .map((d) => {
        const bg = extractDeckImageUrl(d) || d._resolvedArtUrl || "";
        const bgStyle = bg ? `style="background-image: url('${escapeHtml(bg)}');"` : "";
        const ciHtml = renderDeckBannerCiHtml(d);
        return `
          <button type="button" class="deck-banner-card" data-pub-deck-id="${escapeHtml(d.id)}" ${bgStyle} onclick="openPublicDeck('${escapeHtml(d.id)}', 'profile', '${escapeHtml(nick)}')">
            <div class="deck-banner-content">
              <div style="min-width:0;">
                <div class="deck-banner-title-row">
                  <div class="deck-banner-title">${escapeHtml(d.name || "Untitled")}</div>
                  ${ciHtml}
                </div>
                <div class="deck-banner-sub">${escapeHtml(getDeckFormatLabel(d))}</div>
              </div>
              <div class="deck-banner-arrow">›</div>
            </div>
          </button>
        `;
      })
      .join("");

    for (const d of pubDecks) {
      if (!extractDeckImageUrl(d)) {
        resolveDeckArtwork(d).then((artUrl) => {
          if (artUrl) {
            d._resolvedArtUrl = artUrl;
            const el = document.querySelector(`[data-pub-deck-id="${d.id}"]`);
            if (el) el.style.backgroundImage = `url("${artUrl}")`;
          }
        });
      }
    }
  } else {
    $("pub-fav-deck-name").textContent = "None";
    $("pub-fav-deck-sub").textContent = "No public decks";
    $("pub-profile-decks-list").innerHTML = `<p class="muted">This player has no public decks.</p>`;
  }

  publicProfileShowcase = Array.isArray(profile.favorite_cards)
    ? profile.favorite_cards.filter((c) => c && (c.name || c.image_url || c.card_image_url))
    : [];
  publicProfileWishlist = wishlistCards;
  setPublicProfileTab("decks");
};

function setPublicProfileTab(tab) {
  publicProfileCardsTab = tab;
  $("btn-pub-tab-decks")?.classList.toggle("active", tab === "decks");
  $("btn-pub-tab-showcase")?.classList.toggle("active", tab === "showcase");
  $("btn-pub-tab-wishlist")?.classList.toggle("active", tab === "wishlist");
  $("pub-profile-decks-list")?.classList.toggle("hidden", tab !== "decks");
  $("pub-profile-cards-grid")?.classList.toggle("hidden", tab === "decks");
  if (tab !== "decks") {
    renderPublicProfileCardsGrid();
  }
}

function renderPublicProfileCardsGrid() {
  const grid = $("pub-profile-cards-grid");
  if (publicProfileCardsTab === "wishlist") {
    renderCardGridInto(grid, publicProfileWishlist, "No cards in wishlist.");
  } else {
    renderCardGridInto(grid, publicProfileShowcase.slice(0, 4), "No showcase cards.");
  }
}

$("btn-pub-tab-decks")?.addEventListener("click", () => setPublicProfileTab("decks"));
$("btn-pub-tab-showcase")?.addEventListener("click", () => setPublicProfileTab("showcase"));
$("btn-pub-tab-wishlist")?.addEventListener("click", () => setPublicProfileTab("wishlist"));

$("btn-back-to-search")?.addEventListener("click", () => {
  $("public-profile-view")?.classList.add("hidden");
  $("search-main-view")?.classList.remove("hidden");
});

let currentPublicDeck = null;
let currentPublicDeckCards = [];
let currentPublicDeckOwnerName = "";

window.openPublicDeck = async function (deckId, returnTo = "search", ownerName = "") {
  publicDeckReturnTarget = returnTo;
  let deck = lastSearchDecks.find((d) => String(d.id) === String(deckId));
  if (!deck) {
    const { data } = await sb.from("decks").select("*").eq("id", deckId).maybeSingle();
    deck = data;
  }
  if (!deck) return;
  if (!ownerName && deck.owner_id) {
    const { data: op } = await sb.from("profiles").select("nickname").eq("id", deck.owner_id).maybeSingle();
    ownerName = (op?.nickname || "").trim();
  }
  currentPublicDeck = deck;
  currentPublicDeckCards = [];
  currentPublicDeckOwnerName = ownerName || "Player";
  saveRecentDeck(deck, currentPublicDeckOwnerName);

  $("search-main-view")?.classList.add("hidden");
  $("public-profile-view")?.classList.add("hidden");
  $("public-deck-view")?.classList.remove("hidden");

  $("pub-deck-title").textContent = deck.name || "Deck";
  $("pub-deck-format").textContent = getDeckFormatLabel(deck);
  $("pub-deck-owner").textContent = ownerName ? `by ${ownerName}` : "";
  const hero = $("pub-deck-hero");
  const bg = extractDeckImageUrl(deck) || deck._resolvedArtUrl || "";
  if (hero) hero.style.backgroundImage = bg ? `url("${bg}")` : "none";

  setStatus($("pub-deck-status"), "Loading card list...");
  $("pub-deck-cards-list").innerHTML = "";

  const { data: dbRows } = await sb
    .from("deck_cards")
    .select("id, name, type_line, mana_cost, image_url, quantity, is_commander, scryfall_id")
    .eq("deck_id", deck.id);

  const cards = mergeDeckCardsWithJson(dbRows || [], deck.cards_json);
  currentPublicDeckCards = cards;
  const total = cards.reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0);
  $("pub-deck-count").textContent = total > 0 ? `${total} cards` : "";

  const ci = extractCommanderColorIdentity(cards);
  if ($("pub-deck-ci")) {
    $("pub-deck-ci").innerHTML = ci
      .map((sym) => `<img class="mana-svg" src="${manaSymbolToSvgUrl(sym)}" alt="${sym}" />`)
      .join("");
  }

  setStatus($("pub-deck-status"), "");
  if (!cards.length) {
    $("pub-deck-cards-list").innerHTML = `<p class="muted">No cards in this deck.</p>`;
    return;
  }

  const order = [
    "Commander", "Creatures", "Planeswalkers", "Instants",
    "Sorceries", "Artifacts", "Enchantments", "Battles", "Lands", "Other",
  ];
  const groups = new Map();
  for (const c of cards) {
    const cat = getCardCategory(c);
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(c);
  }

  $("pub-deck-cards-list").innerHTML = order
    .filter((cat) => groups.has(cat))
    .map((cat) => {
      const list = groups.get(cat).sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "en"));
      const catCount = list.reduce((s, c) => s + Math.max(1, Number(c.quantity || 1)), 0);
      const rows = list
        .map((c) => {
          const qty = Math.max(1, Number(c.quantity || 1));
          const crown = c.is_commander ? "👑 " : "";
          const manaHtml = renderManaPipsHtml(c.mana_cost);
          return `
            <div class="deck-card-row">
              <div class="deck-card-main">
                <div class="deck-card-name-line">
                  <span class="deck-card-name">${crown}${escapeHtml(c.name || "")}</span>
                </div>
                ${manaHtml ? `<div class="deck-card-mana">${manaHtml}</div>` : ""}
              </div>
              <span class="deck-qty-num">${qty}x</span>
            </div>
          `;
        })
        .join("");
      return `
        <div class="deck-cat-block">
          <div class="deck-cat-title"><span>${escapeHtml(cat)}</span><span>${catCount}</span></div>
          ${rows}
        </div>
      `;
    })
    .join("");
};

$("btn-copy-pub-deck")?.addEventListener("click", async () => {
  if (!currentPublicDeck || !currentUser) return;
  const btn = $("btn-copy-pub-deck");
  if (btn) btn.disabled = true;

  try {
    const baseName = String(currentPublicDeck.name || "Untitled").trim();
    const creator = String(currentPublicDeckOwnerName || "").trim();
    const newName = creator ? `${baseName} (by ${creator})` : `${baseName} (Copy)`;
    const fmt = getDeckFormatLabel(currentPublicDeck);
    const bgUrl = extractDeckImageUrl(currentPublicDeck) || currentPublicDeck._resolvedArtUrl || "";

    const cardsJsonPayload = currentPublicDeckCards.map((c) => {
      const setLower = String(c.set || c.set_code || "").trim().toLowerCase();
      return {
        scryfall_id: c.scryfall_id || "",
        name: c.name || "",
        type_line: c.type_line || "",
        oracle_text: c.oracle_text || "",
        mana_cost: c.mana_cost || "",
        image_url: c.image_url || "",
        card_image_url: c.card_image_url || toNormalCardUrl(c.image_url || ""),
        color_identity: resolveCardColorIdentity(c),
        set: setLower,
        set_code: setLower.toUpperCase(),
        set_name: c.set_name || "",
        collector_number: c.collector_number || "",
        foil: Boolean(c.foil),
        price_eur: c.price_eur ?? null,
        quantity: Math.max(1, Number(c.quantity || 1)),
        is_commander: Boolean(c.is_commander),
        is_proxy: false,
        tags: Array.isArray(c.tags) ? c.tags : [],
      };
    });

    setStatus($("pub-deck-status"), `Copying "${baseName}" to your decks...`);

    const insertPayload = {
      owner_id: currentUser.id,
      name: newName,
      type: fmt,
      format: fmt,
      cards_json: cardsJsonPayload,
      is_public: false,
    };
    if (bgUrl) insertPayload.bg_image_url = bgUrl;

    let { data: created, error: cErr } = await sb
      .from("decks")
      .insert(insertPayload)
      .select("*")
      .single();

    if (cErr) {
      const fb = await sb
        .from("decks")
        .insert({
          owner_id: currentUser.id,
          name: newName,
          type: fmt,
          cards_json: cardsJsonPayload,
        })
        .select("*")
        .single();
      created = fb.data;
      cErr = fb.error;
    }

    if (cErr || !created) {
      setStatus($("pub-deck-status"), cErr?.message || "Failed to copy deck.", "err");
      return;
    }

    if (cardsJsonPayload.length > 0) {
      for (let i = 0; i < cardsJsonPayload.length; i += 100) {
        const chunk = cardsJsonPayload.slice(i, i + 100).map((c) => ({
          deck_id: created.id,
          scryfall_id: c.scryfall_id,
          name: c.name,
          type_line: c.type_line,
          oracle_text: c.oracle_text,
          mana_cost: c.mana_cost,
          image_url: c.card_image_url || c.image_url,
          quantity: c.quantity,
          is_commander: c.is_commander,
        }));
        await sb.from("deck_cards").insert(chunk);
      }
    }

    await loadDecks();
    setStatus($("pub-deck-status"), `Copied as "${newName}" in My Decks!`, "ok");
  } catch (err) {
    setStatus($("pub-deck-status"), `Copy error: ${err.message || err}`, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
});

$("btn-back-from-pub-deck")?.addEventListener("click", () => {
  $("public-deck-view")?.classList.add("hidden");
  if (publicDeckReturnTarget === "profile") {
    $("public-profile-view")?.classList.remove("hidden");
  } else {
    $("search-main-view")?.classList.remove("hidden");
  }
});

// ---- MY COLLECTION PAGE ----
let myCollectionItems = [];
let myBinders = [];
let binderItemsMap = new Map(); // binder_id -> Set(collection_item_id)
let colViewTab = "all"; // "all" | "sets" | "binders"
let colActiveSetCode = null;
let colActiveBinderId = null;
let colCompletionMode = false;
let colCompletionFilter = "all"; // "all" | "owned" | "missing"
let colCompletionCards = [];
let colCompletionCache = new Map();
let colViewMode = "list";
let colSortMode = "set";
let colActiveDetailId = null;
let colDetailPrints = [];
let colRealtimeChannel = null;
let colLiveToastTimer = null;

let colAddSearchResults = [];
let colAddSearchTimer = null;
let colAddPrints = [];
let colAddSelectedPrint = null;

function showColLiveToast(msg) {
  let el = document.getElementById("col-live-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "col-live-toast";
    el.className = "live-toast hidden";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(colLiveToastTimer);
  colLiveToastTimer = setTimeout(() => el.classList.add("hidden"), 2800);
}

function subscribeCollectionRealtime() {
  if (!currentUser || colRealtimeChannel) return;
  colRealtimeChannel = sb
    .channel(`user_collection_live_${currentUser.id}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "user_collection",
        filter: `user_id=eq.${currentUser.id}`,
      },
      (payload) => {
        if (payload.eventType === "INSERT" && payload.new) {
          const row = payload.new;
          if (!myCollectionItems.some((x) => String(x.id) === String(row.id))) {
            myCollectionItems.push(row);
          }
          showColLiveToast(`Added ${row.name} [${row.set_code || ""}]`);
        } else if (payload.eventType === "UPDATE" && payload.new) {
          const row = payload.new;
          const idx = myCollectionItems.findIndex((x) => String(x.id) === String(row.id));
          if (idx !== -1) myCollectionItems[idx] = row;
          else myCollectionItems.push(row);
        } else if (payload.eventType === "DELETE" && payload.old) {
          myCollectionItems = myCollectionItems.filter((x) => String(x.id) !== String(payload.old.id));
        }
        updateCollectionKpis();
        renderCollectionList();
      }
    )
    .subscribe();
}

function getCollectionUnitPrice(item) {
  if (!item) return null;
  const raw = item.foil
    ? (item.price_eur_foil ?? item.price_eur)
    : (item.price_eur ?? item.price_eur_foil);
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number(raw);
  return Number.isNaN(num) ? null : num;
}

function parseCollectorNumSort(cn) {
  const s = String(cn || "").trim();
  const m = s.match(/^(\d+)/);
  return [m ? parseInt(m[1], 10) : 999999, s.toLowerCase()];
}

async function loadUserBinders() {
  if (!currentUser) return;
  const { data: bRows, error: bErr } = await sb
    .from("user_binders")
    .select("*")
    .eq("user_id", currentUser.id)
    .order("name", { ascending: true });

  if (bErr) return;
  myBinders = bRows || [];
  binderItemsMap = new Map();
  for (const b of myBinders) binderItemsMap.set(String(b.id), new Set());

  const bIds = myBinders.map((b) => b.id);
  if (bIds.length) {
    const { data: biRows } = await sb
      .from("user_binder_items")
      .select("binder_id, collection_item_id")
      .in("binder_id", bIds);
    for (const r of biRows || []) {
      const k = String(r.binder_id);
      if (!binderItemsMap.has(k)) binderItemsMap.set(k, new Set());
      binderItemsMap.get(k).add(String(r.collection_item_id));
    }
  }
}

async function loadUserCollection() {
  if (!currentUser) return;
  setStatus($("col-page-status"), "Loading collection...");

  const [colRes] = await Promise.all([
    sb
      .from("user_collection")
      .select("*")
      .eq("user_id", currentUser.id)
      .order("set_name", { ascending: true })
      .order("name", { ascending: true }),
    loadUserBinders(),
  ]);

  if (colRes.error) {
    setStatus($("col-page-status"), colRes.error.message, "err");
    return;
  }

  myCollectionItems = colRes.data || [];
  setStatus($("col-page-status"), "");
  updateCollectionKpis();
  syncCollectionFloatingBar();
  renderCollectionList();
  subscribeCollectionRealtime();
}

function updateCollectionKpis() {
  let totalCopies = 0;
  let totalVal = 0;
  const sets = new Set();

  for (const it of myCollectionItems) {
    const qty = Math.max(1, Number(it.quantity || 1));
    totalCopies += qty;
    if (it.set_code) sets.add(String(it.set_code).toUpperCase());
    const p = getCollectionUnitPrice(it);
    if (p !== null) totalVal += p * qty;
  }

  if ($("col-kpi-total")) $("col-kpi-total").textContent = String(totalCopies);
  if ($("col-kpi-unique")) $("col-kpi-unique").textContent = `${myCollectionItems.length} unique`;
  if ($("col-kpi-value")) $("col-kpi-value").textContent = `€ ${totalVal.toFixed(2)}`;
  if ($("col-kpi-sets")) $("col-kpi-sets").textContent = String(sets.size);
}

function getFilteredCollectionItems() {
  const q = ($("col-search-input")?.value || "").trim().toLowerCase();
  const activeBinderSet = colActiveBinderId ? (binderItemsMap.get(String(colActiveBinderId)) || new Set()) : null;

  return myCollectionItems.filter((it) => {
    if (colActiveSetCode && String(it.set_code || "").toUpperCase() !== colActiveSetCode) {
      return false;
    }
    if (activeBinderSet && !activeBinderSet.has(String(it.id))) {
      return false;
    }
    if (q) {
      const hay = `${it.name || ""} ${it.set_name || ""} ${it.set_code || ""} ${it.collector_number || ""} ${it.type_line || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function compareByCollectorNumber(a, b) {
  const [na, sa] = parseCollectorNumSort(a.collector_number);
  const [nb, sbStr] = parseCollectorNumSort(b.collector_number);
  if (na !== nb) return na - nb;
  if (sa !== sbStr) return sa.localeCompare(sbStr);
  return String(a.name || "").localeCompare(String(b.name || ""), "en");
}

function getColorGroupInfo(colors) {
  const arr = Array.isArray(colors) ? colors.map((c) => String(c).toUpperCase()) : [];
  if (arr.length === 0) return { rank: 6, label: "Colorless" };
  if (arr.length > 1) return { rank: 5, label: "Multicolor" };
  const map = {
    W: { rank: 0, label: "White" },
    U: { rank: 1, label: "Blue" },
    B: { rank: 2, label: "Black" },
    R: { rank: 3, label: "Red" },
    G: { rank: 4, label: "Green" },
  };
  return map[arr[0]] || { rank: 7, label: "Other" };
}

function getTypeGroupInfo(typeLine) {
  const tl = String(typeLine || "").toLowerCase();
  if (tl.includes("creature")) return { rank: 0, label: "Creatures" };
  if (tl.includes("planeswalker")) return { rank: 1, label: "Planeswalkers" };
  if (tl.includes("instant")) return { rank: 2, label: "Instants" };
  if (tl.includes("sorcery")) return { rank: 3, label: "Sorceries" };
  if (tl.includes("artifact")) return { rank: 4, label: "Artifacts" };
  if (tl.includes("enchantment")) return { rank: 5, label: "Enchantments" };
  if (tl.includes("battle")) return { rank: 6, label: "Battles" };
  if (tl.includes("land")) return { rank: 7, label: "Lands" };
  return { rank: 8, label: "Other" };
}

function getRarityGroupInfo(rarity) {
  const r = String(rarity || "").toLowerCase();
  if (r === "mythic") return { rank: 0, label: "Mythic" };
  if (r === "rare") return { rank: 1, label: "Rare" };
  if (r === "uncommon") return { rank: 2, label: "Uncommon" };
  if (r === "common") return { rank: 3, label: "Common" };
  return { rank: 4, label: "Other" };
}

function buildCollectionSections(list, sortMode) {
  if (sortMode === "price") {
    const sorted = list.slice().sort((a, b) => {
      const pa = (getCollectionUnitPrice(a) || 0) * Math.max(1, Number(a.quantity || 1));
      const pb = (getCollectionUnitPrice(b) || 0) * Math.max(1, Number(b.quantity || 1));
      if (pb !== pa) return pb - pa;
      return compareByCollectorNumber(a, b);
    });
    return [{ title: null, items: sorted }];
  }

  if (sortMode === "color" || sortMode === "type" || sortMode === "rarity") {
    const groups = new Map();
    for (const it of list) {
      const info =
        sortMode === "color"
          ? getColorGroupInfo(it.colors)
          : sortMode === "type"
            ? getTypeGroupInfo(it.type_line)
            : getRarityGroupInfo(it.rarity);
      if (!groups.has(info.label)) {
        groups.set(info.label, { rank: info.rank, title: info.label, items: [] });
      }
      groups.get(info.label).items.push(it);
    }
    return Array.from(groups.values())
      .sort((a, b) => a.rank - b.rank)
      .map((g) => ({
        title: g.title,
        items: g.items.sort(compareByCollectorNumber),
      }));
  }

  return [{ title: null, items: list.slice().sort(compareByCollectorNumber) }];
}

function syncCollectionFloatingBar() {
  const showBar = (colActiveSetCode && !colCompletionMode) || Boolean(colActiveBinderId) || colViewTab === "all";
  $("col-floating-bar")?.classList.toggle("hidden", !showBar);
  $("btn-open-col-add")?.classList.toggle("above-bar", showBar);
}

function setCollectionModeTab(mode) {
  colViewTab = mode;
  colActiveSetCode = null;
  colActiveBinderId = null;
  colCompletionMode = false;
  $("btn-col-mode-sets")?.classList.toggle("active", mode === "sets");
  $("btn-col-mode-all")?.classList.toggle("active", mode === "all");
  $("btn-col-mode-binders")?.classList.toggle("active", mode === "binders");
  $("col-overview-top")?.classList.remove("hidden");
  syncCollectionFloatingBar();
  renderCollectionList();
}

$("btn-col-mode-sets")?.addEventListener("click", () => setCollectionModeTab("sets"));
$("btn-col-mode-all")?.addEventListener("click", () => setCollectionModeTab("all"));
$("btn-col-mode-binders")?.addEventListener("click", () => setCollectionModeTab("binders"));

window.openCollectionSet = function (setCode) {
  colActiveSetCode = String(setCode || "").toUpperCase();
  colActiveBinderId = null;
  colCompletionMode = false;
  $("col-overview-top")?.classList.add("hidden");
  syncCollectionFloatingBar();
  renderCollectionList();
  window.scrollTo({ top: 0, behavior: "instant" });
};

window.closeCollectionSet = function () {
  colActiveSetCode = null;
  colCompletionMode = false;
  $("col-overview-top")?.classList.remove("hidden");
  syncCollectionFloatingBar();
  renderCollectionList();
};

window.openCollectionBinder = function (binderId) {
  colActiveBinderId = String(binderId);
  colActiveSetCode = null;
  colCompletionMode = false;
  $("col-overview-top")?.classList.add("hidden");
  syncCollectionFloatingBar();
  renderCollectionList();
  window.scrollTo({ top: 0, behavior: "instant" });
};

window.closeCollectionBinder = function () {
  colActiveBinderId = null;
  $("col-overview-top")?.classList.remove("hidden");
  syncCollectionFloatingBar();
  renderCollectionList();
};

window.createNewBinder = async function () {
  const name = prompt("New binder name:");
  if (!name || !name.trim() || !currentUser) return;
  const { data, error } = await sb
    .from("user_binders")
    .insert({ user_id: currentUser.id, name: name.trim() })
    .select("*")
    .single();
  if (error) {
    setStatus($("col-page-status"), error.message, "err");
    return;
  }
  myBinders.push(data);
  myBinders.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  binderItemsMap.set(String(data.id), new Set());
  renderCollectionList();
};

window.deleteCollectionBinder = async function (binderId) {
  const b = myBinders.find((x) => String(x.id) === String(binderId));
  if (!b || !confirm(`Delete binder "${b.name}"? (Your cards will remain in your collection)`)) return;
  const { error } = await sb
    .from("user_binders")
    .delete()
    .eq("id", b.id)
    .eq("user_id", currentUser.id);
  if (error) {
    setStatus($("col-page-status"), error.message, "err");
    return;
  }
  myBinders = myBinders.filter((x) => String(x.id) !== String(b.id));
  binderItemsMap.delete(String(b.id));
  if (String(colActiveBinderId) === String(b.id)) {
    closeCollectionBinder();
  } else {
    renderCollectionList();
  }
};

window.openSetCompletionView = async function () {
  if (!colActiveSetCode) return;
  colCompletionMode = true;
  colCompletionFilter = "all";
  syncCollectionFloatingBar();
  const container = $("col-cards-container");
  container.innerHTML = `<p class="muted" style="text-align:center;padding:20px 0;">Loading full set [${escapeHtml(colActiveSetCode)}] from Scryfall...</p>`;

  if (colCompletionCache.has(colActiveSetCode)) {
    colCompletionCards = colCompletionCache.get(colActiveSetCode);
    renderCollectionList();
    return;
  }

  try {
    let url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`e:${colActiveSetCode.toLowerCase()}`)}&unique=prints&order=set`;
    const all = [];
    let pages = 0;
    while (url && pages < 4) {
      const resp = await fetch(url);
      if (!resp.ok) break;
      const json = await resp.json();
      if (Array.isArray(json.data)) all.push(...json.data);
      url = json.has_more ? json.next_page : null;
      pages += 1;
    }
    colCompletionCache.set(colActiveSetCode, all);
    colCompletionCards = all;
    renderCollectionList();
  } catch {
    container.innerHTML = `<p class="muted">Failed to load set from Scryfall.</p>`;
  }
};

window.closeSetCompletionView = function () {
  colCompletionMode = false;
  syncCollectionFloatingBar();
  renderCollectionList();
};

window.setCompletionFilter = function (f) {
  colCompletionFilter = f;
  renderCollectionList();
};

function renderCollectionList() {
  const container = $("col-cards-container");
  if (!container) return;

  // BINDERS LIST VIEW
  if (!colActiveBinderId && colViewTab === "binders") {
    container.classList.remove("in-set-view");
    const q = ($("col-search-input")?.value || "").trim().toLowerCase();
    const visibleBinders = q
      ? myBinders.filter((b) => String(b.name || "").toLowerCase().includes(q))
      : myBinders;

    const newBtnHtml = `<button type="button" class="col-new-binder-btn" onclick="createNewBinder()">+ New Binder</button>`;

    if (!visibleBinders.length) {
      container.innerHTML = `${newBtnHtml}<p class="muted">No binders yet. Create one above, then tap any card in your collection to add it to a binder.</p>`;
      return;
    }

    const itemsById = new Map(myCollectionItems.map((it) => [String(it.id), it]));
    const bindersHtml = visibleBinders
      .map((b) => {
        const idSet = binderItemsMap.get(String(b.id)) || new Set();
        let copies = 0;
        let val = 0;
        for (const cid of idSet) {
          const it = itemsById.get(cid);
          if (!it) continue;
          const qty = Math.max(1, Number(it.quantity || 1));
          copies += qty;
          const p = getCollectionUnitPrice(it);
          if (p !== null) val += p * qty;
        }
        return `
          <div class="col-set-card" onclick="openCollectionBinder('${escapeHtml(b.id)}')">
            <div class="col-set-card-left">
              <span class="col-set-card-name">${escapeHtml(b.name || "Binder")}</span>
            </div>
            <span class="col-set-card-meta">${copies} · € ${val.toFixed(2)}</span>
          </div>
        `;
      })
      .join("");

    container.innerHTML = `${newBtnHtml}${bindersHtml}`;
    return;
  }

  if (!myCollectionItems.length) {
    container.classList.remove("in-set-view");
    container.innerHTML = `<p class="muted">Your collection is empty. Tap + at the bottom left to add cards, Import a CSV, or use the Scanner tab.</p>`;
    return;
  }

  // SET COMPLETION VIEW (Owned in color, Missing in grayscale)
  if (colActiveSetCode && colCompletionMode) {
    container.classList.remove("in-set-view");
    const ownedInSet = myCollectionItems.filter(
      (it) => String(it.set_code || "").toUpperCase() === colActiveSetCode
    );
    const ownedById = new Map();
    const ownedByNum = new Map();
    for (const it of ownedInSet) {
      if (it.scryfall_id) ownedById.set(String(it.scryfall_id), it);
      if (it.collector_number) ownedByNum.set(String(it.collector_number).toLowerCase(), it);
    }

    const totalSet = colCompletionCards.length;
    let ownedCount = 0;
    const enriched = colCompletionCards.map((sc) => {
      const owned =
        ownedById.get(String(sc.id)) ||
        ownedByNum.get(String(sc.collector_number || "").toLowerCase()) ||
        null;
      if (owned) ownedCount += 1;
      return { sc, owned };
    });

    const pct = totalSet > 0 ? Math.round((ownedCount / totalSet) * 100) : 0;
    const shown = enriched.filter((e) => {
      if (colCompletionFilter === "owned") return Boolean(e.owned);
      if (colCompletionFilter === "missing") return !e.owned;
      return true;
    });

    const headerHtml = `
      <div class="col-completion-header">
        <div class="col-completion-top">
          <button type="button" class="col-back-sets-btn" onclick="closeSetCompletionView()">← Back</button>
          <span class="col-set-name">${escapeHtml(colActiveSetCode)} · ${ownedCount}/${totalSet} (${pct}%)</span>
        </div>
        <div class="col-completion-bar-bg">
          <div class="col-completion-bar-fill" style="width:${pct}%;"></div>
        </div>
        <div class="col-completion-filters">
          <button type="button" class="col-mode-btn ${colCompletionFilter === "all" ? "active" : ""}" onclick="setCompletionFilter('all')">All (${totalSet})</button>
          <button type="button" class="col-mode-btn ${colCompletionFilter === "owned" ? "active" : ""}" onclick="setCompletionFilter('owned')">Owned (${ownedCount})</button>
          <button type="button" class="col-mode-btn ${colCompletionFilter === "missing" ? "active" : ""}" onclick="setCompletionFilter('missing')">Missing (${Math.max(0, totalSet - ownedCount)})</button>
        </div>
      </div>
    `;

    const gridHtml = shown
      .map(({ sc, owned }) => {
        const img = sc.image_uris?.normal || sc.card_faces?.[0]?.image_uris?.normal || "";
        const price = extractScryfallEurPrice(sc, false);
        const clickAttr = owned
          ? `onclick="openCollectionCardDetail('${escapeHtml(owned.id)}')"`
          : "";
        return `
          <div class="col-grid-tile ${owned ? (owned.foil ? "is-foil" : "") : "is-missing"}">
            <div class="col-grid-img-wrap" ${clickAttr}>
              ${img ? `<img src="${escapeHtml(img)}" alt="${escapeHtml(sc.name || "")}" loading="lazy" />` : `<div class="deck-stack-fallback">${escapeHtml(sc.name || "")}</div>`}
              ${owned ? `<span class="col-qty-overlay-badge">${Math.max(1, Number(owned.quantity || 1))}x</span>` : ""}
              ${price !== null ? `<span class="col-price-overlay-badge">${formatEur(price)}</span>` : ""}
            </div>
            <div class="col-grid-card-name">${escapeHtml(sc.name || "")}</div>
          </div>
        `;
      })
      .join("");

    container.innerHTML = `${headerHtml}<div class="col-grid">${gridHtml}</div>`;
    return;
  }

  const filtered = getFilteredCollectionItems();

  // EXPANSIONS LIST VIEW
  if (!colActiveSetCode && !colActiveBinderId && colViewTab === "sets") {
    container.classList.remove("in-set-view");

    const bySet = new Map();
    for (const it of filtered) {
      const code = String(it.set_code || "OTHER").toUpperCase();
      if (!bySet.has(code)) {
        bySet.set(code, {
          code,
          name: it.set_name || code,
          copies: 0,
          unique: 0,
          value: 0,
        });
      }
      const sec = bySet.get(code);
      const qty = Math.max(1, Number(it.quantity || 1));
      const p = getCollectionUnitPrice(it);
      sec.copies += qty;
      sec.unique += 1;
      if (p !== null) sec.value += p * qty;
    }

    const setsList = Array.from(bySet.values()).sort((a, b) =>
      a.name.localeCompare(b.name, "en")
    );

    if (!setsList.length) {
      container.innerHTML = `<p class="muted">No sets match your search.</p>`;
      return;
    }

    container.innerHTML = setsList
      .map(
        (sec) => `
          <div class="col-set-card" onclick="openCollectionSet('${escapeHtml(sec.code)}')">
            <div class="col-set-card-left">
              <span class="col-set-code">${escapeHtml(sec.code)}</span>
              <span class="col-set-card-name">${escapeHtml(sec.name)}</span>
            </div>
            <span class="col-set-card-meta">${sec.copies} · € ${sec.value.toFixed(2)}</span>
          </div>
        `
      )
      .join("");
    return;
  }

  container.classList.add("in-set-view");

  let backBarHtml = "";
  if (colActiveSetCode) {
    const setName = filtered[0]?.set_name || colActiveSetCode;
    backBarHtml = `
      <div class="col-active-set-bar">
        <button type="button" class="col-back-sets-btn" onclick="closeCollectionSet()">← Sets</button>
        <div class="col-set-left" style="min-width:0;">
          <span class="col-set-code">${escapeHtml(colActiveSetCode)}</span>
          <span class="col-set-name">${escapeHtml(setName)}</span>
        </div>
        <button type="button" class="col-completion-btn" onclick="openSetCompletionView()">Completion</button>
      </div>
    `;
  } else if (colActiveBinderId) {
    const bObj = myBinders.find((x) => String(x.id) === String(colActiveBinderId));
    backBarHtml = `
      <div class="col-active-set-bar">
        <button type="button" class="col-back-sets-btn" onclick="closeCollectionBinder()">← Binders</button>
        <div class="col-set-left" style="min-width:0;">
          <span class="col-set-name">${escapeHtml(bObj?.name || "Binder")}</span>
        </div>
        <button type="button" class="history-del-btn" onclick="deleteCollectionBinder('${escapeHtml(colActiveBinderId)}')">Delete</button>
      </div>
    `;
  }

  if (!filtered.length) {
    container.innerHTML = `${backBarHtml}<p class="muted">${colActiveBinderId ? "This binder is empty. Tap any card in All Cards or Expansions to add it here." : "No cards found."}</p>`;
    return;
  }

  const sections = buildCollectionSections(filtered, colSortMode);

  const renderSectionDivider = (sec) => {
    if (!sec.title) return "";
    const count = sec.items.reduce((s, it) => s + Math.max(1, Number(it.quantity || 1)), 0);
    return `
      <div class="col-group-divider">
        <span class="col-group-divider-label">${escapeHtml(sec.title)}</span>
        <span class="col-group-divider-line"></span>
        <span class="col-group-divider-count">${count}</span>
      </div>
    `;
  };

  if (colViewMode === "grid") {
    const html = sections
      .map((sec) => {
        const tiles = sec.items
          .map((it) => {
            const qty = Math.max(1, Number(it.quantity || 1));
            const img = it.card_image_url || toNormalCardUrl(it.image_url || "");
            const p = getCollectionUnitPrice(it);
            const priceTxt = p !== null ? formatEur(p * qty) : "";
            return `
              <div class="col-grid-tile ${it.foil ? "is-foil" : ""}">
                <div class="col-grid-img-wrap" onclick="openCollectionCardDetail('${escapeHtml(it.id)}')">
                  ${img ? `<img src="${escapeHtml(img)}" alt="${escapeHtml(it.name || "")}" loading="lazy" />` : `<div class="deck-stack-fallback">${escapeHtml(it.name || "")}</div>`}
                  ${it.foil ? `<span class="col-foil-overlay-badge">FOIL</span>` : ""}
                  <span class="col-qty-overlay-badge" data-col-qty-id="${escapeHtml(it.id)}">${qty}x</span>
                  ${priceTxt ? `<span class="col-price-overlay-badge" data-col-price-id="${escapeHtml(it.id)}">${priceTxt}</span>` : ""}
                </div>
                <div class="col-grid-card-name" onclick="openCollectionCardDetail('${escapeHtml(it.id)}')">${escapeHtml(it.name || "")}</div>
              </div>
            `;
          })
          .join("");
        return `${renderSectionDivider(sec)}<div class="col-grid">${tiles}</div>`;
      })
      .join("");
    container.innerHTML = `${backBarHtml}${html}`;
    return;
  }

  const html = sections
    .map((sec) => {
      const rows = sec.items
        .map((it) => {
          const qty = Math.max(1, Number(it.quantity || 1));
          const p = getCollectionUnitPrice(it);
          const priceTxt = p !== null ? formatEur(p * qty) : "";
          const rarCls = String(it.rarity || "common").toLowerCase();
          const setMeta = `${String(it.set_code || "").toUpperCase()}${it.collector_number ? ` #${it.collector_number}` : ""}`;
          return `
            <div class="deck-card-row">
              <div class="deck-card-main" onclick="openCollectionCardDetail('${escapeHtml(it.id)}')">
                <div class="deck-card-name-line">
                  <span class="col-rarity-dot ${escapeHtml(rarCls)}"></span>
                  <span class="deck-card-name">${escapeHtml(it.name || "")}</span>
                  ${it.foil ? `<span class="col-foil-pill">FOIL</span>` : ""}
                </div>
                <div class="deck-card-subline">
                  <span class="muted" style="font-size:11px;">${escapeHtml(setMeta)}</span>
                  ${renderManaPipsHtml(it.mana_cost) ? `<div class="deck-card-mana">${renderManaPipsHtml(it.mana_cost)}</div>` : ""}
                  ${priceTxt ? `<span class="card-price-inline" data-col-price-id="${escapeHtml(it.id)}">${priceTxt}</span>` : ""}
                </div>
              </div>
              <div class="deck-qty-controls">
                <button type="button" class="deck-qty-btn" onclick="changeCollectionQty('${escapeHtml(it.id)}', -1)">−</button>
                <span class="deck-qty-num" data-col-qty-id="${escapeHtml(it.id)}">${qty}</span>
                <button type="button" class="deck-qty-btn" onclick="changeCollectionQty('${escapeHtml(it.id)}', 1)">+</button>
              </div>
            </div>
          `;
        })
        .join("");
      return `${renderSectionDivider(sec)}${rows}`;
    })
    .join("");

  container.innerHTML = `${backBarHtml}${html}`;
}

window.changeCollectionQty = async function (itemId, delta) {
  const idx = myCollectionItems.findIndex((x) => String(x.id) === String(itemId));
  if (idx === -1) return;
  const item = myCollectionItems[idx];
  const curQty = Math.max(1, Number(item.quantity || 1));
  const newQty = curQty + delta;

  if (newQty <= 0) {
    if (!confirm(`Remove "${item.name}" from your collection?`)) return;
    const { error } = await sb
      .from("user_collection")
      .delete()
      .eq("id", item.id)
      .eq("user_id", currentUser.id);
    if (error) {
      setStatus($("col-page-status"), error.message, "err");
      return;
    }
    myCollectionItems.splice(idx, 1);
    if (String(colActiveDetailId) === String(item.id)) {
      $("col-detail-modal")?.classList.add("hidden");
      colActiveDetailId = null;
    }
    updateCollectionKpis();
    renderCollectionList();
    return;
  }

  item.quantity = newQty;
  document.querySelectorAll(`[data-col-qty-id="${item.id}"]`).forEach((el) => {
    el.textContent = el.classList.contains("col-qty-overlay-badge") ? `${newQty}x` : String(newQty);
  });
  const unitP = getCollectionUnitPrice(item);
  if (unitP !== null) {
    document.querySelectorAll(`[data-col-price-id="${item.id}"]`).forEach((el) => {
      el.textContent = formatEur(unitP * newQty);
    });
  }
  if (String(colActiveDetailId) === String(item.id)) {
    if ($("col-detail-qty")) $("col-detail-qty").textContent = String(newQty);
    if ($("col-detail-price")) {
      $("col-detail-price").textContent = unitP !== null ? `${formatEur(unitP)} · Tot ${formatEur(unitP * newQty)}` : "—";
    }
  }
  updateCollectionKpis();

  const { error } = await sb
    .from("user_collection")
    .update({ quantity: newQty, updated_at: new Date().toISOString() })
    .eq("id", item.id)
    .eq("user_id", currentUser.id);

  if (error) {
    item.quantity = curQty;
    updateCollectionKpis();
    renderCollectionList();
    setStatus($("col-page-status"), error.message, "err");
  }
};

$("col-search-input")?.addEventListener("input", renderCollectionList);
$("btn-col-sort-trigger")?.addEventListener("click", (e) => {
  e.stopPropagation();
  $("col-sort-menu")?.classList.toggle("hidden");
});

document.querySelectorAll(".col-dropup-item").forEach((btn) => {
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    colSortMode = btn.dataset.sort || "set";
    if ($("col-sort-label")) $("col-sort-label").textContent = `Sort: ${btn.textContent}`;
    document.querySelectorAll(".col-dropup-item").forEach((b) => b.classList.toggle("active", b === btn));
    $("col-sort-menu")?.classList.add("hidden");
    renderCollectionList();
  });
});

document.addEventListener("click", (e) => {
  const wrap = $("col-sort-dropup");
  const menu = $("col-sort-menu");
  if (!wrap || !menu || menu.classList.contains("hidden")) return;
  if (!wrap.contains(e.target)) {
    menu.classList.add("hidden");
  }
});

$("btn-col-view-list")?.addEventListener("click", () => {
  colViewMode = "list";
  $("btn-col-view-list").classList.add("active");
  $("btn-col-view-grid").classList.remove("active");
  renderCollectionList();
});

$("btn-col-view-grid")?.addEventListener("click", () => {
  colViewMode = "grid";
  $("btn-col-view-grid").classList.add("active");
  $("btn-col-view-list").classList.remove("active");
  renderCollectionList();
});

window.toggleCardInBinder = async function (itemId, binderId) {
  const bKey = String(binderId);
  const cKey = String(itemId);
  if (!binderItemsMap.has(bKey)) binderItemsMap.set(bKey, new Set());
  const set = binderItemsMap.get(bKey);
  const isIn = set.has(cKey);

  if (isIn) {
    set.delete(cKey);
    await sb
      .from("user_binder_items")
      .delete()
      .eq("binder_id", binderId)
      .eq("collection_item_id", itemId);
  } else {
    set.add(cKey);
    await sb
      .from("user_binder_items")
      .upsert({ binder_id: binderId, collection_item_id: itemId });
  }

  const item = myCollectionItems.find((x) => String(x.id) === cKey);
  if (item) refreshColDetailModalUi(item);
  renderCollectionList();
};

function refreshColDetailModalUi(item) {
  const qty = Math.max(1, Number(item.quantity || 1));
  const unitP = getCollectionUnitPrice(item);
  const img = item.card_image_url || toNormalCardUrl(item.image_url || "");
  $("col-detail-img").src = img || "";
  $("col-detail-img-wrap")?.classList.toggle("is-foil", Boolean(item.foil));
  $("col-detail-foil-badge")?.classList.toggle("hidden", !item.foil);
  $("col-detail-name").textContent = item.name || "";
  const rar = item.rarity ? item.rarity.charAt(0).toUpperCase() + item.rarity.slice(1) : "";
  $("col-detail-meta").textContent = [
    `[${String(item.set_code || "").toUpperCase()}] ${item.set_name || ""}`.trim(),
    item.collector_number ? `#${item.collector_number}` : "",
    rar,
  ].filter(Boolean).join(" · ");
  $("col-detail-qty").textContent = String(qty);
  $("col-detail-price").textContent =
    unitP !== null ? `${formatEur(unitP)} · Tot ${formatEur(unitP * qty)}` : "—";

  const cmBtn = $("btn-col-cardmarket");
  if (cmBtn) {
    cmBtn.href = `https://www.cardmarket.com/en/Magic/Products/Search?searchString=${encodeURIComponent(item.name || "")}`;
  }
  if ($("col-detail-condition")) $("col-detail-condition").value = item.condition || "NM";
  if ($("col-detail-lang")) $("col-detail-lang").value = item.language || "EN";
  const foilBtn = $("btn-col-detail-foil");
  if (foilBtn) {
    foilBtn.textContent = item.foil ? "✨ Foil" : "Non-Foil";
    foilBtn.classList.toggle("active", Boolean(item.foil));
  }

  const bWrap = $("col-detail-binders");
  if (bWrap) {
    if (!myBinders.length) {
      bWrap.innerHTML = `<span class="muted" style="font-size:11px;">No binders created yet.</span>`;
    } else {
      bWrap.innerHTML = myBinders
        .map((b) => {
          const active = binderItemsMap.get(String(b.id))?.has(String(item.id));
          return `<button type="button" class="detail-binder-chip ${active ? "active" : ""}" onclick="toggleCardInBinder('${escapeHtml(item.id)}', '${escapeHtml(b.id)}')">${active ? "✓ " : "+ "}${escapeHtml(b.name)}</button>`;
        })
        .join("");
    }
  }
}

window.openCollectionCardDetail = async function (itemId) {
  const item = myCollectionItems.find((x) => String(x.id) === String(itemId));
  if (!item) return;
  colActiveDetailId = item.id;
  colDetailPrints = [];
  setStatus($("col-detail-status"), "");
  refreshColDetailModalUi(item);

  const edSel = $("col-detail-edition");
  if (edSel) edSel.innerHTML = `<option value="">Loading printings...</option>`;
  $("col-detail-modal")?.classList.remove("hidden");

  if (item.name && edSel) {
    try {
      const cleanName = String(item.name).split("//")[0].trim();
      const resp = await fetch(
        `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`!"${cleanName}"`)}&unique=prints&order=released&dir=desc`
      );
      if (resp.ok) {
        const json = await resp.json();
        colDetailPrints = json.data || [];
        if (colDetailPrints.length && String(colActiveDetailId) === String(item.id)) {
          let selIdx = colDetailPrints.findIndex((p) => p.id === item.scryfall_id);
          if (selIdx === -1) selIdx = 0;
          edSel.innerHTML = colDetailPrints
            .map((p, i) => {
              const sc = String(p.set || "").toUpperCase();
              const cn = p.collector_number ? `#${p.collector_number}` : "";
              return `<option value="${i}">[${escapeHtml(sc)}] ${escapeHtml(p.set_name || sc)} ${escapeHtml(cn)}</option>`;
            })
            .join("");
          edSel.value = String(selIdx);
        }
      }
    } catch {
      edSel.innerHTML = `<option value="">No alternative printings</option>`;
    }
  }
};

async function updateActiveCollectionItem(patch) {
  const item = myCollectionItems.find((x) => String(x.id) === String(colActiveDetailId));
  if (!item) return;
  setStatus($("col-detail-status"), "Saving...");
  const { error } = await sb
    .from("user_collection")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", item.id)
    .eq("user_id", currentUser.id);
  if (error) {
    setStatus($("col-detail-status"), error.message, "err");
    return;
  }
  Object.assign(item, patch);
  refreshColDetailModalUi(item);
  updateCollectionKpis();
  renderCollectionList();
  setStatus($("col-detail-status"), "Saved!", "ok");
}

$("col-detail-edition")?.addEventListener("change", async (e) => {
  const pr = colDetailPrints[parseInt(e.target.value, 10)];
  if (!pr) return;
  const normalUrl = pr.image_uris?.normal || pr.card_faces?.[0]?.image_uris?.normal || "";
  const artUrl = pr.image_uris?.art_crop || pr.card_faces?.[0]?.image_uris?.art_crop || normalUrl;
  await updateActiveCollectionItem({
    scryfall_id: pr.id || "",
    set_code: String(pr.set || "").toUpperCase(),
    set_name: pr.set_name || "",
    collector_number: String(pr.collector_number || ""),
    released_at: pr.released_at || "",
    rarity: String(pr.rarity || "").toLowerCase(),
    image_url: artUrl,
    card_image_url: normalUrl,
    price_eur: extractScryfallEurPrice(pr, false),
    price_eur_foil: extractScryfallEurPrice(pr, true),
  });
});

$("col-detail-condition")?.addEventListener("change", (e) => {
  updateActiveCollectionItem({ condition: e.target.value });
});

$("col-detail-lang")?.addEventListener("change", (e) => {
  updateActiveCollectionItem({ language: e.target.value });
});

$("btn-col-detail-foil")?.addEventListener("click", () => {
  const item = myCollectionItems.find((x) => String(x.id) === String(colActiveDetailId));
  if (!item) return;
  updateActiveCollectionItem({ foil: !item.foil });
});

$("btn-col-detail-minus")?.addEventListener("click", () => {
  if (colActiveDetailId) changeCollectionQty(colActiveDetailId, -1);
});

$("btn-col-detail-plus")?.addEventListener("click", () => {
  if (colActiveDetailId) changeCollectionQty(colActiveDetailId, 1);
});

$("btn-close-col-detail")?.addEventListener("click", () => {
  colActiveDetailId = null;
  $("col-detail-modal")?.classList.add("hidden");
});

$("col-detail-modal")?.addEventListener("click", (e) => {
  if (e.target === $("col-detail-modal")) {
    colActiveDetailId = null;
    $("col-detail-modal")?.classList.add("hidden");
  }
});
// ---- ADD CARD TO COLLECTION MODAL ----
$("btn-open-col-add")?.addEventListener("click", () => {
  colAddSearchResults = [];
  colAddPrints = [];
  colAddSelectedPrint = null;
  if ($("col-add-search-input")) $("col-add-search-input").value = "";
  if ($("col-add-results")) $("col-add-results").innerHTML = "";
  $("col-add-results")?.classList.remove("hidden");
  $("col-add-picker")?.classList.add("hidden");
  setStatus($("col-add-status"), "");
  $("col-add-modal")?.classList.remove("hidden");
  setTimeout(() => $("col-add-search-input")?.focus(), 50);
});

$("btn-close-col-add")?.addEventListener("click", () => {
  $("col-add-modal")?.classList.add("hidden");
});

$("btn-col-add-back")?.addEventListener("click", () => {
  $("col-add-picker")?.classList.add("hidden");
  $("col-add-results")?.classList.remove("hidden");
  setStatus($("col-add-status"), "");
});

async function searchCollectionAddCards() {
  const q = ($("col-add-search-input")?.value || "").trim();
  const box = $("col-add-results");
  if (q.length < 2) {
    colAddSearchResults = [];
    box.innerHTML = "";
    setStatus($("col-add-status"), "");
    return;
  }
  $("col-add-picker")?.classList.add("hidden");
  box.classList.remove("hidden");
  setStatus($("col-add-status"), "Searching Scryfall...");
  try {
    const resp = await fetch(
      `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=cards`
    );
    if (!resp.ok) {
      colAddSearchResults = [];
      box.innerHTML = "";
      setStatus($("col-add-status"), "No cards found.");
      return;
    }
    const json = await resp.json();
    colAddSearchResults = (json.data || []).slice(0, 12);
    setStatus($("col-add-status"), "");
    box.innerHTML = colAddSearchResults
      .map((c, i) => {
        const img = c.image_uris?.normal || c.card_faces?.[0]?.image_uris?.normal || "";
        const price = extractScryfallEurPrice(c, false);
        return `
          <div class="deck-search-tile">
            ${img ? `<img class="deck-search-tile-img" src="${escapeHtml(img)}" alt="${escapeHtml(c.name || "")}" loading="lazy" />` : `<div class="deck-search-tile-img"></div>`}
            <div class="deck-search-tile-name">${escapeHtml(c.name || "")}</div>
            <div class="deck-search-tile-price">${formatEur(price)}</div>
            <button type="button" class="deck-add-btn" onclick="openColAddEditionPicker(${i})">Select</button>
          </div>
        `;
      })
      .join("");
  } catch {
    setStatus($("col-add-status"), "Scryfall connection error.", "err");
  }
}

$("btn-col-add-search")?.addEventListener("click", searchCollectionAddCards);
$("col-add-search-input")?.addEventListener("input", () => {
  clearTimeout(colAddSearchTimer);
  colAddSearchTimer = setTimeout(searchCollectionAddCards, 350);
});

function updateColAddPickerPreview() {
  const pr = colAddSelectedPrint;
  if (!pr) return;
  const isFoil = $("col-add-finish-select")?.value === "foil";
  const img = pr.image_uris?.normal || pr.card_faces?.[0]?.image_uris?.normal || "";
  const p = extractScryfallEurPrice(pr, isFoil);

  $("col-add-preview-img").src = img;
  $("col-add-card-name").textContent = pr.name || "";
  $("col-add-card-price").textContent = formatEur(p);
  $("col-add-foil-badge")?.classList.toggle("hidden", !isFoil);
}

window.openColAddEditionPicker = async function (idx) {
  const sc = colAddSearchResults[idx];
  if (!sc) return;

  colAddPrints = [sc];
  colAddSelectedPrint = sc;
  $("col-add-results")?.classList.add("hidden");
  $("col-add-picker")?.classList.remove("hidden");
  if ($("col-add-finish-select")) $("col-add-finish-select").value = "nonfoil";
  if ($("col-add-qty-input")) $("col-add-qty-input").value = "1";
  updateColAddPickerPreview();

  const edSel = $("col-add-edition-select");
  edSel.innerHTML = `<option value="0">Loading all printings...</option>`;

  try {
    const cleanName = String(sc.name || "").split("//")[0].trim();
    const resp = await fetch(
      `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`!"${cleanName}"`)}&unique=prints&order=released&dir=desc`
    );
    if (resp.ok) {
      const json = await resp.json();
      if (Array.isArray(json.data) && json.data.length > 0) {
        colAddPrints = json.data;
        colAddSelectedPrint = colAddPrints[0];
        edSel.innerHTML = colAddPrints
          .map((p, i) => {
            const scode = String(p.set || "").toUpperCase();
            const cn = p.collector_number ? `#${p.collector_number}` : "";
            const prEur = extractScryfallEurPrice(p, false);
            const prTxt = prEur !== null ? ` · €${prEur.toFixed(2)}` : "";
            return `<option value="${i}">[${escapeHtml(scode)}] ${escapeHtml(p.set_name || scode)} ${escapeHtml(cn)}${prTxt}</option>`;
          })
          .join("");
        edSel.value = "0";
        updateColAddPickerPreview();
      }
    }
  } catch {
    // keep default print
  }
};

$("col-add-edition-select")?.addEventListener("change", (e) => {
  const i = parseInt(e.target.value, 10);
  if (!Number.isNaN(i) && colAddPrints[i]) {
    colAddSelectedPrint = colAddPrints[i];
    updateColAddPickerPreview();
  }
});

$("col-add-finish-select")?.addEventListener("change", updateColAddPickerPreview);

function buildCollectionRowFromScryfall(sc, isFoil, qty) {
  const normalUrl = sc.image_uris?.normal || sc.card_faces?.[0]?.image_uris?.normal || "";
  const artUrl = sc.image_uris?.art_crop || sc.card_faces?.[0]?.image_uris?.art_crop || normalUrl;
  return {
    user_id: currentUser.id,
    scryfall_id: sc.id || "",
    name: sc.name || "",
    set_code: String(sc.set || "").toUpperCase(),
    set_name: sc.set_name || "",
    collector_number: String(sc.collector_number || ""),
    released_at: sc.released_at || "",
    rarity: String(sc.rarity || "").toLowerCase(),
    type_line: sc.type_line || "",
    mana_cost: extractManaCostFromScryfall(sc),
    cmc: Number(sc.cmc || 0),
    colors: Array.isArray(sc.colors) ? sc.colors : (Array.isArray(sc.color_identity) ? sc.color_identity : []),
    image_url: artUrl,
    card_image_url: normalUrl,
    price_eur: extractScryfallEurPrice(sc, false),
    price_eur_foil: extractScryfallEurPrice(sc, true),
    foil: Boolean(isFoil),
    quantity: Math.max(1, Number(qty || 1)),
  };
}

$("btn-col-add-confirm")?.addEventListener("click", async () => {
  if (!colAddSelectedPrint || !currentUser) return;
  const isFoil = $("col-add-finish-select")?.value === "foil";
  const qty = Math.max(1, parseInt($("col-add-qty-input")?.value || "1", 10));
  const row = buildCollectionRowFromScryfall(colAddSelectedPrint, isFoil, qty);

  setStatus($("col-add-status"), `Adding ${row.name}...`);

  const { data: existing, error: selErr } = await sb
    .from("user_collection")
    .select("id, quantity")
    .eq("user_id", currentUser.id)
    .eq("scryfall_id", row.scryfall_id)
    .eq("foil", row.foil)
    .maybeSingle();

  if (selErr) {
    setStatus($("col-add-status"), selErr.message, "err");
    return;
  }

  let saveErr = null;
  if (existing) {
    const { error } = await sb
      .from("user_collection")
      .update({
        quantity: (existing.quantity || 0) + qty,
        price_eur: row.price_eur,
        price_eur_foil: row.price_eur_foil,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id);
    saveErr = error;
  } else {
    const { error } = await sb.from("user_collection").insert(row);
    saveErr = error;
  }

  if (saveErr) {
    setStatus($("col-add-status"), saveErr.message, "err");
    return;
  }

  $("col-add-modal")?.classList.add("hidden");
  await loadUserCollection();
 
});

// ---- IMPORT COLLECTION (CSV / TEXT) ----
function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseCollectionCsvOrText(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];

  const firstCols = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/^"|"$/g, ""));
  const hasNameCol = firstCols.includes("name") || firstCols.includes("card name");
  if (firstCols.length >= 3 && hasNameCol) {
    const idxName = firstCols.findIndex((h) => h === "name" || h === "card name");
    const idxQty = firstCols.findIndex((h) => h === "quantity" || h === "count" || h === "tradelist count");
    const idxSet = firstCols.findIndex((h) => h === "set code" || h === "edition" || h === "set");
    const idxNum = firstCols.findIndex((h) => h === "collector number" || h === "card number" || h === "number");
    const idxFoil = firstCols.findIndex((h) => h === "foil" || h === "finish");
    const idxScryfall = firstCols.findIndex((h) => h === "scryfall id");

    const parsed = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const name = (cols[idxName] || "").trim();
      if (!name) continue;
      const qty = Math.max(1, parseInt(cols[idxQty] || "1", 10) || 1);
      const setCode = idxSet >= 0 ? String(cols[idxSet] || "").trim().toLowerCase() : "";
      const collectorNumber = idxNum >= 0 ? String(cols[idxNum] || "").trim() : "";
      const foilRaw = idxFoil >= 0 ? String(cols[idxFoil] || "").trim().toLowerCase() : "";
      const isFoil = foilRaw === "foil" || foilRaw === "etched" || foilRaw === "true" || foilRaw === "1" || foilRaw === "yes";
      const scryfallId = idxScryfall >= 0 ? String(cols[idxScryfall] || "").trim() : "";
      parsed.push({ qty, name, setCode, collectorNumber, isFoil, scryfallId });
    }
    return parsed;
  }

  return parseDecklistText(text).map((it) => ({
    qty: it.qty,
    name: it.name,
    setCode: it.setCode,
    collectorNumber: it.collectorNumber,
    isFoil: it.isFoil,
    scryfallId: "",
  }));
}

$("btn-open-col-import")?.addEventListener("click", () => {
  if ($("col-import-file")) $("col-import-file").value = "";
  if ($("col-import-textarea")) $("col-import-textarea").value = "";
  setStatus($("col-import-status"), "");
  $("col-import-modal")?.classList.remove("hidden");
});

$("btn-cancel-col-import")?.addEventListener("click", () => {
  $("col-import-modal")?.classList.add("hidden");
});

$("col-import-file")?.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    if ($("col-import-textarea")) $("col-import-textarea").value = String(reader.result || "");
    setStatus($("col-import-status"), `Loaded "${file.name}". Tap Import to continue.`, "ok");
  };
  reader.readAsText(file);
});

$("btn-run-col-import")?.addEventListener("click", async () => {
  const raw = ($("col-import-textarea")?.value || "").trim();
  const items = parseCollectionCsvOrText(raw);
  if (!items.length) {
    setStatus($("col-import-status"), "Upload a CSV or paste at least one card.", "err");
    return;
  }

  const btn = $("btn-run-col-import");
  if (btn) btn.disabled = true;

  try {
    setStatus($("col-import-status"), `Looking up ${items.length} cards on Scryfall...`);

    const byId = new Map();
    const bySetNum = new Map();
    const byName = new Map();

    for (let i = 0; i < items.length; i += 75) {
      const chunk = items.slice(i, i + 75);
      const identifiers = chunk
        .map((it) => {
          if (it.scryfallId && /^[0-9a-f-]{36}$/i.test(it.scryfallId)) return { id: it.scryfallId };
          if (it.setCode && it.collectorNumber) return { set: it.setCode, collector_number: it.collectorNumber };
          const front = it.name.split("//")[0].trim();
          return front ? { name: front } : null;
        })
        .filter(Boolean);

      if (!identifiers.length) continue;
      const resp = await fetch("https://api.scryfall.com/cards/collection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifiers }),
      });
      if (!resp.ok) continue;
      const json = await resp.json();
      for (const sc of json.data || []) {
        if (sc.id) byId.set(String(sc.id), sc);
        if (sc.set && sc.collector_number) {
          bySetNum.set(`${String(sc.set).toLowerCase()}|${String(sc.collector_number).toLowerCase()}`, sc);
        }
        if (sc.name) {
          byName.set(sc.name.toLowerCase(), sc);
          byName.set(sc.name.split("//")[0].trim().toLowerCase(), sc);
        }
      }
    }

    const merged = new Map();
    const notFound = [];

    for (const it of items) {
      const frontLower = it.name.split("//")[0].trim().toLowerCase();
      const sc =
        (it.scryfallId && byId.get(it.scryfallId)) ||
        (it.setCode && it.collectorNumber && bySetNum.get(`${it.setCode}|${it.collectorNumber.toLowerCase()}`)) ||
        byName.get(it.name.toLowerCase()) ||
        byName.get(frontLower);

      if (!sc) {
        notFound.push(it.name);
        continue;
      }

      const key = `${sc.id}|${it.isFoil ? 1 : 0}`;
      if (merged.has(key)) {
        merged.get(key).quantity += it.qty;
      } else {
        merged.set(key, buildCollectionRowFromScryfall(sc, it.isFoil, it.qty));
      }
    }

    if (!merged.size) {
      setStatus($("col-import-status"), "No cards matched on Scryfall.", "err");
      return;
    }

    setStatus($("col-import-status"), `Saving ${merged.size} entries to Supabase...`);

    const existingMap = new Map(
      myCollectionItems.map((r) => [`${r.scryfall_id}|${r.foil ? 1 : 0}`, Number(r.quantity || 0)])
    );

    const payload = Array.from(merged.entries()).map(([key, row]) => ({
      ...row,
      quantity: row.quantity + (existingMap.get(key) || 0),
      updated_at: new Date().toISOString(),
    }));

    for (let i = 0; i < payload.length; i += 200) {
      const chunk = payload.slice(i, i + 200);
      const { error } = await sb
        .from("user_collection")
        .upsert(chunk, { onConflict: "user_id,scryfall_id,foil" });
      if (error) throw error;
    }

    await loadUserCollection();

    if (notFound.length > 0) {
      setStatus(
        $("col-import-status"),
        `Imported ${merged.size} entries. Not found (${notFound.length}): ${notFound.slice(0, 5).join(", ")}${notFound.length > 5 ? "…" : ""}`,
        "err"
      );
    } else {
      $("col-import-modal")?.classList.add("hidden");
      setStatus($("col-page-status"), `Imported ${merged.size} entries into your collection!`, "ok");
    }
  } catch (err) {
    setStatus($("col-import-status"), `Import error: ${err.message || err}`, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
});

// ---- PROFILE PAGE (ENGLISH + SHOWCASE / WISHLIST TABS) ----
let myProfileShowcase = [];
let myProfileWishlist = [];
let myProfileCardsTab = "showcase";

function renderMyProfileCardsGrid() {
  const flexGrid = $("profile-flex-grid");
  if (myProfileCardsTab === "wishlist") {
    renderCardGridInto(flexGrid, myProfileWishlist, "No cards in your wishlist yet.");
  } else {
    renderCardGridInto(flexGrid, myProfileShowcase.slice(0, 4), "No showcase cards yet (you can add them from the desktop app).");
  }
}

$("btn-profile-tab-showcase")?.addEventListener("click", () => {
  myProfileCardsTab = "showcase";
  $("btn-profile-tab-showcase").classList.add("active");
  $("btn-profile-tab-wishlist").classList.remove("active");
  renderMyProfileCardsGrid();
});

$("btn-profile-tab-wishlist")?.addEventListener("click", () => {
  myProfileCardsTab = "wishlist";
  $("btn-profile-tab-wishlist").classList.add("active");
  $("btn-profile-tab-showcase").classList.remove("active");
  renderMyProfileCardsGrid();
});
async function renderProfileFriendRequests(friendRows) {
  const box = $("profile-friend-requests-section");
  const listEl = $("profile-friend-requests-list");
  if (!box || !listEl || !currentUser) return;

  const incoming = (friendRows || []).filter(
    (f) => f.status === "pending" && String(f.addressee_id) === String(currentUser.id)
  );

  if (!incoming.length) {
    box.classList.add("hidden");
    listEl.innerHTML = "";
    return;
  }

  const reqIds = Array.from(new Set(incoming.map((f) => f.requester_id).filter(Boolean)));
  const { data: profs } = reqIds.length
    ? await sb.from("profiles").select("id, nickname").in("id", reqIds)
    : { data: [] };
  const pMap = Object.fromEntries((profs || []).map((p) => [p.id, (p.nickname || "Player").trim()]));

  box.classList.remove("hidden");
  listEl.innerHTML = incoming
    .map(
      (req) => `
        <div class="group-invite-row">
          <div style="min-width:0;">
            <div class="lb-name">${escapeHtml(pMap[req.requester_id] || "Player")}</div>
            <div class="lb-sub">Wants to be your friend</div>
          </div>
          <div class="group-invite-actions">
            <button type="button" class="group-invite-btn accept" onclick="respondFriendRequest('${escapeHtml(req.id)}', true)">Accept</button>
            <button type="button" class="group-invite-btn decline" onclick="respondFriendRequest('${escapeHtml(req.id)}', false)">Decline</button>
          </div>
        </div>
      `
    )
    .join("");
}

window.respondFriendRequest = async function (friendshipId, accept) {
  if (!friendshipId) return;
  if (accept) {
    await sb.from("friendships").update({ status: "accepted" }).eq("id", friendshipId);
  } else {
    await sb.from("friendships").delete().eq("id", friendshipId);
  }
  await loadProfile();
};
async function loadProfile() {
  if (!currentUser) return;
  const uid = currentUser.id;
  setStatus($("profile-status"), "");

  const profRes = await sb
    .from("profiles")
    .select("id, nickname, bio, avatar_url, favorite_cards, created_at")
    .eq("id", uid)
    .maybeSingle();
  const profile = profRes.data || {};

  
  const [decksRes, mpRes, friendsRes, wishlistCards] = await Promise.all([
    sb.from("decks").select("id, name, type, format").eq("owner_id", uid),
    sb.from("match_players").select("is_winner").eq("user_id", uid),
    sb
      .from("friendships")
      .select("id, requester_id, addressee_id, status")
      .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`),
    fetchWishlistForUser(uid, profile),
  ]);

  const decks = decksRes.data || [];
  const deckIds = decks.map((d) => d.id).filter(Boolean);

  let histRows = [];
  if (deckIds.length) {
    const hRes = await sb
      .from("deck_history")
      .select("deck_id, match, win")
      .in("deck_id", deckIds);
    histRows = hRes.data || [];
  }

  const byDeck = {};
  let personalMatches = 0;
  let personalWins = 0;
  for (const r of histRows) {
    const m = Math.max(0, parseInt(r.match || 0, 10));
    const w = Math.max(0, Math.min(parseInt(r.win || 0, 10), m));
    personalMatches += m;
    personalWins += w;
    if (r.deck_id) {
      if (!byDeck[r.deck_id]) byDeck[r.deck_id] = [0, 0];
      byDeck[r.deck_id][0] += m;
      byDeck[r.deck_id][1] += w;
    }
  }

  let groupMatches = 0;
  let groupWins = 0;
  for (const r of mpRes.data || []) {
    groupMatches += 1;
    if (r.is_winner) groupWins += 1;
  }

  const totalMatches = personalMatches + groupMatches;
  const totalWins = personalWins + groupWins;
  const globalWr = totalMatches > 0 ? (totalWins / totalMatches) * 100 : 0;

  let favDeckName = "None";
  let favDeckSub = "0 matches";
  if (decks.length) {
    const bestDeck = decks.reduce((best, d) => {
      const [bm, bw] = byDeck[best.id] || [0, 0];
      const [dm, dw] = byDeck[d.id] || [0, 0];
      if (dm !== bm) return dm > bm ? d : best;
      return dw > bw ? d : best;
    }, decks[0]);
    const [bm, bw] = byDeck[bestDeck.id] || [0, 0];
    favDeckName = bestDeck.name || "Deck";
    if (bm > 0) {
      favDeckSub = `${bm} matches · ${((bw / bm) * 100).toFixed(1)}% WR`;
    } else {
      favDeckSub = (bestDeck.format || bestDeck.type || "Main deck").trim();
    }
  }

  const friendRows = friendsRes.error ? [] : (friendsRes.data || []);
  const friendsCount = friendRows.filter((f) => f.status === "accepted").length;
  const pendingIncoming = friendRows.filter(
    (f) => f.status === "pending" && f.addressee_id === uid
  ).length;
  renderProfileFriendRequests(friendRows);
  const nickname = (profile.nickname || "").trim() || (currentUser.email || "Player").split("@")[0];
  $("profile-nickname").textContent = nickname;
  $("profile-email").textContent = currentUser.email || "";

  if (profile.created_at) {
    const dt = new Date(profile.created_at);
    if (!Number.isNaN(dt.getTime())) {
      $("profile-since").textContent = `Member since ${dt.toLocaleDateString("en-US")}`;
    }
  } else {
    $("profile-since").textContent = "";
  }

  const avatarEl = $("profile-avatar");
  const avatarUrl = (profile.avatar_url || "").trim();
  if (avatarUrl) {
    avatarEl.innerHTML = `<img src="${escapeHtml(avatarUrl)}" alt="Profile avatar" />`;
  } else {
    avatarEl.textContent = nickname.slice(0, 1).toUpperCase();
  }

  const bio = (profile.bio || "").trim();
  $("profile-bio").textContent = bio || "No bio set.";

  $("kpi-winrate").textContent = totalMatches > 0 ? `${globalWr.toFixed(1)}%` : "—";
  $("kpi-winrate-sub").textContent = `${totalWins}W / ${totalMatches}M`;

  $("kpi-matches").textContent = String(totalMatches);
  $("kpi-matches-sub").textContent = `${personalMatches} pers. · ${groupMatches} group`;

  $("kpi-decks").textContent = String(decks.length);
  $("kpi-decks-sub").textContent = decks.length === 1 ? "Personal deck" : "Personal decks";

  $("kpi-friends").textContent = String(friendsCount);
  $("kpi-friends-sub").textContent =
    pendingIncoming > 0 ? `${pendingIncoming} pending requests` : "Connected";

  $("profile-fav-deck-name").textContent = favDeckName;
  $("profile-fav-deck-sub").textContent = favDeckSub;

  myProfileShowcase = Array.isArray(profile.favorite_cards)
    ? profile.favorite_cards.filter((c) => c && (c.name || c.image_url || c.card_image_url))
    : [];
  myProfileWishlist = wishlistCards;
  renderMyProfileCardsGrid();
}

// ---- SCANNER QUEUE FOLDER (REVIEW, FOIL, EXPANSION, BINDER / DECK, QTY -> SAVE ALL) ----
let scanQueue = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_SCAN_QUEUE_KEY) || "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
})();
const scanQueuePrintsCache = new Map();
let scanQueueDest = "collection"; // "collection" | "deck"
let scanQueueTargetDeckId = "";

function saveScanQueueToStorage() {
  try {
    localStorage.setItem(STORAGE_SCAN_QUEUE_KEY, JSON.stringify(scanQueue));
  } catch {
    // ignore
  }
}

function getScanQueueTotalCount() {
  return scanQueue.reduce((s, it) => s + Math.max(1, Number(it.quantity || 1)), 0);
}

function updateScanQueueBadge() {
  const total = getScanQueueTotalCount();
  if ($("scan-queue-count")) $("scan-queue-count").textContent = String(total);
  if ($("scan-queue-modal-count")) $("scan-queue-modal-count").textContent = String(total);
}

function renderScanQueueDestControls() {
  $("btn-scan-dest-col")?.classList.toggle("active", scanQueueDest === "collection");
  $("btn-scan-dest-deck")?.classList.toggle("active", scanQueueDest === "deck");

  const deckSel = $("scan-queue-deck-select");
  if (deckSel) {
    deckSel.classList.toggle("hidden", scanQueueDest !== "deck");
    if (myDecks.length > 0) {
      if (!scanQueueTargetDeckId || !myDecks.some((d) => String(d.id) === String(scanQueueTargetDeckId))) {
        scanQueueTargetDeckId = String(myDecks[0].id);
      }
      deckSel.innerHTML = myDecks
        .map(
          (d) =>
            `<option value="${escapeHtml(d.id)}" ${String(d.id) === String(scanQueueTargetDeckId) ? "selected" : ""}>${escapeHtml(d.name || "Untitled")} (${escapeHtml(getDeckFormatLabel(d))})</option>`
        )
        .join("");
    } else {
      scanQueueTargetDeckId = "";
      deckSel.innerHTML = `<option value="">No decks available</option>`;
    }
  }

  const okBtn = $("btn-scan-queue-ok");
  if (okBtn) {
    okBtn.textContent = scanQueueDest === "deck" ? "OK · Add to Deck" : "OK · Save to Collection";
  }
}

$("btn-scan-dest-col")?.addEventListener("click", () => {
  scanQueueDest = "collection";
  renderScanQueueDestControls();
  renderScanQueueModalList();
});

$("btn-scan-dest-deck")?.addEventListener("click", async () => {
  scanQueueDest = "deck";
  if (!myDecks.length && currentUser) {
    await loadDecks();
  }
  renderScanQueueDestControls();
  renderScanQueueModalList();
});

$("scan-queue-deck-select")?.addEventListener("change", (e) => {
  scanQueueTargetDeckId = String(e.target.value || "");
});

function addCardToScanQueue(cardPayload) {
  const sid = String(cardPayload.scryfall_id || "");
  const existing = scanQueue.find(
    (it) => it.scryfall_id === sid && !it.foil
  );
  if (existing) {
    existing.quantity = Math.max(1, Number(existing.quantity || 1)) + 1;
  } else {
    scanQueue.push({
      scryfall_id: sid,
      name: cardPayload.name || "",
      set_code: String(cardPayload.set_code || "").toUpperCase(),
      set_name: cardPayload.set_name || "",
      collector_number: String(cardPayload.collector_number || ""),
      released_at: cardPayload.released_at || "",
      rarity: String(cardPayload.rarity || "").toLowerCase(),
      type_line: cardPayload.type_line || "",
      mana_cost: cardPayload.mana_cost || "",
      cmc: Number(cardPayload.cmc || 0),
      colors: Array.isArray(cardPayload.colors) ? cardPayload.colors : [],
      image_url: cardPayload.image_url || "",
      card_image_url: cardPayload.card_image_url || cardPayload.image_url || "",
      price_eur: cardPayload.price_eur ?? null,
      price_eur_foil: cardPayload.price_eur_foil ?? null,
      foil: false,
      quantity: 1,
      binder_id: "",
    });
  }
  saveScanQueueToStorage();
  updateScanQueueBadge();
}

async function ensurePrintsForQueueItem(cardName) {
  const cleanName = String(cardName || "").split("//")[0].trim();
  const key = cleanName.toLowerCase();
  if (!key) return [];
  if (scanQueuePrintsCache.has(key)) return scanQueuePrintsCache.get(key);
  try {
    const resp = await fetch(
      `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`!"${cleanName}"`)}&unique=prints&order=released&dir=desc`
    );
    if (!resp.ok) {
      scanQueuePrintsCache.set(key, []);
      return [];
    }
    const json = await resp.json();
    const prints = Array.isArray(json.data) ? json.data : [];
    scanQueuePrintsCache.set(key, prints);
    return prints;
  } catch {
    return [];
  }
}

function renderScanQueueModalList() {
  const listEl = $("scan-queue-list");
  if (!listEl) return;
  updateScanQueueBadge();

  if (!scanQueue.length) {
    listEl.innerHTML = `<p class="muted" style="text-align:center;margin:12px 0;">No scanned cards yet. Scan a card and tap Yes to add it here.</p>`;
    return;
  }

  listEl.innerHTML = scanQueue
    .map((it, idx) => {
      const cleanKey = String(it.name || "").split("//")[0].trim().toLowerCase();
      const prints = scanQueuePrintsCache.get(cleanKey);
      const img = it.card_image_url || it.image_url || "";
      const setMeta = `[${escapeHtml(it.set_code || "?")}] ${escapeHtml(it.set_name || "")}${it.collector_number ? ` #${escapeHtml(it.collector_number)}` : ""}`;

      let expansionHtml = "";
      if (prints === undefined) {
        expansionHtml = `<div class="scan-queue-sub">Loading printings...</div>`;
      } else if (prints.length > 1) {
        const opts = prints
          .map((p, pi) => {
            const sc = String(p.set || "").toUpperCase();
            const cn = p.collector_number ? `#${p.collector_number}` : "";
            const sel =
              (p.id && p.id === it.scryfall_id) ||
              (!it.scryfall_id && sc === it.set_code)
                ? "selected"
                : "";
            return `<option value="${pi}" ${sel}>[${escapeHtml(sc)}] ${escapeHtml(p.set_name || sc)} ${escapeHtml(cn)}</option>`;
          })
          .join("");
        expansionHtml = `
          <select class="scan-queue-set-select" onchange="changeScanQueuePrint(${idx}, this.value)">
            ${opts}
          </select>
        `;
      }

      let binderHtml = "";
      if (scanQueueDest === "collection") {
        const curBinder = String(it.binder_id || "");
        const binderOpts = myBinders
          .map(
            (b) =>
              `<option value="${escapeHtml(b.id)}" ${String(b.id) === curBinder ? "selected" : ""}>Binder: ${escapeHtml(b.name || "Binder")}</option>`
          )
          .join("");
        const emptyLabel = myBinders.length ? "Collection only (No Binder)" : "Collection only (No binders yet)";
        binderHtml = `
          <select class="scan-queue-set-select scan-queue-binder-select" onchange="changeScanQueueBinder(${idx}, this.value)">
            <option value="" ${!curBinder ? "selected" : ""}>${emptyLabel}</option>
            ${binderOpts}
          </select>
        `;
      }

      return `
        <div class="scan-queue-item">
          <div class="scan-queue-item-top">
            ${img ? `<img class="scan-queue-thumb" src="${escapeHtml(img)}" alt="${escapeHtml(it.name)}" />` : `<div class="scan-queue-thumb"></div>`}
            <div class="scan-queue-info">
              <div class="scan-queue-name">${escapeHtml(it.name || "Card")}</div>
              <div class="scan-queue-sub">${setMeta}</div>
            </div>
          </div>
          ${expansionHtml}
          ${binderHtml}
          <div class="scan-queue-controls-row">
            <label class="scan-queue-foil-label">
              <input type="checkbox" ${it.foil ? "checked" : ""} onchange="toggleScanQueueFoil(${idx}, this.checked)" />
              <span>✨ Foil</span>
            </label>
            <div class="deck-qty-controls">
              <button type="button" class="deck-qty-btn" onclick="changeScanQueueQty(${idx}, -1)">−</button>
              <span class="deck-qty-num">${Math.max(1, Number(it.quantity || 1))}</span>
              <button type="button" class="deck-qty-btn" onclick="changeScanQueueQty(${idx}, 1)">+</button>
            </div>
          </div>
        </div>
      `;
    })
    .join("");
}

window.changeScanQueueBinder = function (idx, binderId) {
  if (!scanQueue[idx]) return;
  scanQueue[idx].binder_id = String(binderId || "");
  saveScanQueueToStorage();
};

window.toggleScanQueueFoil = function (idx, isFoil) {
  if (!scanQueue[idx]) return;
  scanQueue[idx].foil = Boolean(isFoil);
  saveScanQueueToStorage();
};

window.changeScanQueueQty = function (idx, delta) {
  if (!scanQueue[idx]) return;
  const next = Math.max(0, Number(scanQueue[idx].quantity || 1) + delta);
  if (next <= 0) {
    scanQueue.splice(idx, 1);
  } else {
    scanQueue[idx].quantity = next;
  }
  saveScanQueueToStorage();
  renderScanQueueModalList();
};

window.changeScanQueuePrint = function (idx, printIdxRaw) {
  const item = scanQueue[idx];
  if (!item) return;
  const cleanKey = String(item.name || "").split("//")[0].trim().toLowerCase();
  const prints = scanQueuePrintsCache.get(cleanKey) || [];
  const pr = prints[parseInt(printIdxRaw, 10)];
  if (!pr) return;

  const normalUrl = pr.image_uris?.normal || pr.card_faces?.[0]?.image_uris?.normal || "";
  const artUrl = pr.image_uris?.art_crop || pr.card_faces?.[0]?.image_uris?.art_crop || normalUrl;
  item.scryfall_id = pr.id || item.scryfall_id;
  item.set_code = String(pr.set || "").toUpperCase();
  item.set_name = pr.set_name || "";
  item.collector_number = String(pr.collector_number || "");
  item.released_at = pr.released_at || "";
  item.rarity = String(pr.rarity || "").toLowerCase();
  item.type_line = pr.type_line || item.type_line;
  item.mana_cost = extractManaCostFromScryfall(pr) || item.mana_cost;
  item.cmc = Number(pr.cmc ?? item.cmc ?? 0);
  item.colors = Array.isArray(pr.colors) ? pr.colors : item.colors;
  if (normalUrl) item.card_image_url = normalUrl;
  if (artUrl) item.image_url = artUrl;
  item.price_eur = extractScryfallEurPrice(pr, false);
  item.price_eur_foil = extractScryfallEurPrice(pr, true);

  saveScanQueueToStorage();
  renderScanQueueModalList();
};

$("btn-open-scan-queue")?.addEventListener("click", async () => {
  setStatus($("scan-queue-status"), "");
  $("scan-queue-modal")?.classList.remove("hidden");

  if (currentUser) {
    const preload = [];
    if (!myBinders.length) preload.push(loadUserBinders());
    if (!myDecks.length) preload.push(loadDecks());
    if (preload.length) await Promise.all(preload);
  }

  renderScanQueueDestControls();
  renderScanQueueModalList();

  const uniqueNames = Array.from(new Set(scanQueue.map((it) => it.name).filter(Boolean)));
  let fetchedAny = false;
  for (const name of uniqueNames) {
    const key = String(name).split("//")[0].trim().toLowerCase();
    if (!scanQueuePrintsCache.has(key)) {
      await ensurePrintsForQueueItem(name);
      fetchedAny = true;
    }
  }
  if (fetchedAny && !$("scan-queue-modal")?.classList.contains("hidden")) {
    renderScanQueueModalList();
  }
});

$("btn-close-scan-queue")?.addEventListener("click", () => {
  $("scan-queue-modal")?.classList.add("hidden");
});

$("btn-clear-scan-queue")?.addEventListener("click", () => {
  if (!scanQueue.length) return;
  if (!confirm("Clear all scanned cards from this folder?")) return;
  scanQueue = [];
  saveScanQueueToStorage();
  renderScanQueueModalList();
  setStatus($("scan-queue-status"), "Folder cleared.");
});

async function saveCardPayloadToCollection(cardPayload, isFoil, qty = 1) {
  const addQty = Math.max(1, Number(qty || 1));
  const rowToInsert = {
    user_id: currentUser.id,
    scryfall_id: cardPayload.scryfall_id,
    name: cardPayload.name || "",
    set_code: (cardPayload.set_code || "").toUpperCase(),
    set_name: cardPayload.set_name || "",
    collector_number: cardPayload.collector_number || "",
    released_at: cardPayload.released_at || "",
    rarity: cardPayload.rarity || "",
    type_line: cardPayload.type_line || "",
    mana_cost: cardPayload.mana_cost || "",
    cmc: cardPayload.cmc ?? 0,
    colors: Array.isArray(cardPayload.colors) ? cardPayload.colors : [],
    image_url: cardPayload.image_url || "",
    card_image_url: cardPayload.card_image_url || cardPayload.image_url || "",
    price_eur: cardPayload.price_eur ?? null,
    price_eur_foil: cardPayload.price_eur_foil ?? null,
    foil: Boolean(isFoil),
    quantity: addQty,
  };

  const { data: existing, error: selErr } = await sb
    .from("user_collection")
    .select("id, quantity")
    .eq("user_id", currentUser.id)
    .eq("scryfall_id", cardPayload.scryfall_id)
    .eq("foil", Boolean(isFoil))
    .maybeSingle();

  if (selErr) throw new Error(selErr.message);

  if (existing) {
    const { error } = await sb
      .from("user_collection")
      .update({
        quantity: (existing.quantity || 0) + addQty,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id);
    if (error) throw new Error(error.message);
    return existing.id;
  }

  const { data: inserted, error } = await sb
    .from("user_collection")
    .insert(rowToInsert)
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return inserted?.id || null;
}

async function saveScanQueueToDeck(targetDeckId, queueItems) {
  const deck = myDecks.find((d) => String(d.id) === String(targetDeckId));
  if (!deck) throw new Error("Selected deck not found.");

  const [{ data: dbRows }, { data: histRows }] = await Promise.all([
    sb
      .from("deck_cards")
      .select("id, name, type_line, oracle_text, mana_cost, image_url, quantity, is_commander, scryfall_id")
      .eq("deck_id", deck.id),
    sb.from("deck_history").select("played_on").eq("deck_id", deck.id),
  ]);

  const deckCards = mergeDeckCardsWithJson(dbRows || [], deck.cards_json);
  let changelog = Array.isArray(deck.changelog_json)
    ? deck.changelog_json.map((e) => ({ ...e }))
    : [];

  // Merge scanned items by scryfall_id or name
  const merged = new Map();
  for (const it of queueItems) {
    const k = String(it.scryfall_id || it.name || "").toLowerCase();
    if (!k) continue;
    const qty = Math.max(1, Number(it.quantity || 1));
    if (merged.has(k)) {
      merged.get(k).quantity += qty;
    } else {
      merged.set(k, { ...it, quantity: qty });
    }
  }

  const toInsert = [];
  for (const item of merged.values()) {
    const existing = deckCards.find(
      (c) =>
        (item.scryfall_id && c.scryfall_id === item.scryfall_id) ||
        String(c.name || "").toLowerCase() === String(item.name || "").toLowerCase()
    );

    if (existing) {
      if (!existing.is_commander) {
        const oldQty = Math.max(1, Number(existing.quantity || 1));
        const newQty = oldQty + item.quantity;
        existing.quantity = newQty;
        if (existing.id) {
          const { error: uErr } = await sb
            .from("deck_cards")
            .update({ quantity: newQty })
            .eq("id", existing.id);
          if (uErr) throw new Error(uErr.message);
        }
        changelog = applyCardDeltaToChangelog(changelog, histRows || [], existing.name, oldQty, newQty);
      }
    } else {
      const normalUrl = item.card_image_url || toNormalCardUrl(item.image_url || "");
      const setLower = String(item.set_code || "").trim().toLowerCase();
      const newCardObj = {
        deck_id: deck.id,
        scryfall_id: item.scryfall_id || "",
        name: item.name || "",
        type_line: item.type_line || "",
        oracle_text: item.oracle_text || "",
        mana_cost: item.mana_cost || "",
        image_url: normalUrl,
        card_image_url: normalUrl,
        color_identity: resolveCardColorIdentity({
          colors: item.colors,
          mana_cost: item.mana_cost,
        }),
        set: setLower,
        set_code: setLower.toUpperCase(),
        set_name: item.set_name || "",
        collector_number: item.collector_number || "",
        foil: Boolean(item.foil),
        price_eur: item.foil ? (item.price_eur_foil ?? item.price_eur ?? null) : (item.price_eur ?? null),
        quantity: item.quantity,
        is_commander: false,
        is_proxy: false,
        tags: [],
      };
      toInsert.push(newCardObj);
      changelog = applyCardDeltaToChangelog(changelog, histRows || [], newCardObj.name, 0, newCardObj.quantity);
    }
  }

  if (toInsert.length > 0) {
    const dbInsertRows = toInsert.map((c) => ({
      deck_id: c.deck_id,
      scryfall_id: c.scryfall_id,
      name: c.name,
      type_line: c.type_line,
      oracle_text: c.oracle_text,
      mana_cost: c.mana_cost,
      image_url: c.image_url,
      quantity: c.quantity,
      is_commander: false,
    }));
    const { data: ins, error: insErr } = await sb
      .from("deck_cards")
      .insert(dbInsertRows)
      .select("id");
    if (insErr) throw new Error(insErr.message);

    toInsert.forEach((c, idx) => {
      deckCards.push({ ...c, id: ins?.[idx]?.id || undefined });
    });
  }

  const cardsJsonPayload = deckCards.map((c) => {
    const setLower = String(c.set || c.set_code || "").trim().toLowerCase();
    return {
      scryfall_id: c.scryfall_id || "",
      name: c.name || "",
      type_line: c.type_line || "",
      oracle_text: c.oracle_text || "",
      mana_cost: c.mana_cost || "",
      image_url: c.image_url || "",
      card_image_url: c.card_image_url || toNormalCardUrl(c.image_url || ""),
      color_identity: resolveCardColorIdentity(c),
      set: setLower,
      set_code: setLower.toUpperCase(),
      set_name: c.set_name || "",
      collector_number: c.collector_number || "",
      foil: Boolean(c.foil),
      price_eur: c.price_eur ?? null,
      quantity: Math.max(1, Number(c.quantity || 1)),
      is_commander: Boolean(c.is_commander),
      is_proxy: Boolean(c.is_proxy),
      tags: Array.isArray(c.tags) ? c.tags : [],
    };
  });

  deck.cards_json = cardsJsonPayload;
  deck.changelog_json = changelog;

  const { error: updDeckErr } = await sb
    .from("decks")
    .update({ cards_json: cardsJsonPayload, changelog_json: changelog })
    .eq("id", deck.id);
  if (updDeckErr) throw new Error(updDeckErr.message);

  if (String(selectedDeckId) === String(deck.id)) {
    currentDeckChangelog = changelog;
    await loadDeckCards(deck);
  }
  return deck.name || "Deck";
}

$("btn-scan-queue-ok")?.addEventListener("click", async () => {
  if (!scanQueue.length) {
    $("scan-queue-modal")?.classList.add("hidden");
    return;
  }

  const btnOk = $("btn-scan-queue-ok");
  if (btnOk) btnOk.disabled = true;

  try {
    const totalSaved = getScanQueueTotalCount();

    if (scanQueueDest === "deck") {
      if (!scanQueueTargetDeckId) {
        setStatus($("scan-queue-status"), "Please select a deck first.", "err");
        return;
      }
      setStatus($("scan-queue-status"), `Adding ${totalSaved} card${totalSaved === 1 ? "" : "s"} to deck...`);
      const deckName = await saveScanQueueToDeck(scanQueueTargetDeckId, scanQueue);

      scanQueue = [];
      saveScanQueueToStorage();
      updateScanQueueBadge();
      $("scan-queue-modal")?.classList.add("hidden");
      setStatus(
        $("collection-status"),
        `Added ${totalSaved} card${totalSaved === 1 ? "" : "s"} to "${deckName}"!`,
        "ok"
      );
      await loadDecks();
      return;
    }

    // Destination: Collection (+ optional per-card Binder)
    const merged = new Map();
    for (const it of scanQueue) {
      const k = `${it.scryfall_id}|${it.foil ? 1 : 0}`;
      const qty = Math.max(1, Number(it.quantity || 1));
      const bid = String(it.binder_id || "").trim();
      if (merged.has(k)) {
        const cur = merged.get(k);
        cur.quantity += qty;
        if (bid) cur._binderIds.add(bid);
      } else {
        const binderIds = new Set();
        if (bid) binderIds.add(bid);
        merged.set(k, { ...it, quantity: qty, _binderIds: binderIds });
      }
    }

    const items = Array.from(merged.values());
    setStatus($("scan-queue-status"), `Saving ${items.length} entries to your collection...`);

    for (const item of items) {
      const colItemId = await saveCardPayloadToCollection(item, Boolean(item.foil), item.quantity);
      if (colItemId && item._binderIds && item._binderIds.size > 0) {
        for (const bid of item._binderIds) {
          await sb
            .from("user_binder_items")
            .upsert({ binder_id: bid, collection_item_id: colItemId });
          if (!binderItemsMap.has(bid)) binderItemsMap.set(bid, new Set());
          binderItemsMap.get(bid).add(String(colItemId));
        }
      }
    }

    scanQueue = [];
    saveScanQueueToStorage();
    updateScanQueueBadge();
    $("scan-queue-modal")?.classList.add("hidden");
    setStatus($("collection-status"), `Saved ${totalSaved} card${totalSaved === 1 ? "" : "s"} to Collection!`, "ok");

    if (typeof loadUserCollection === "function") {
      loadUserCollection();
    }
  } catch (err) {
    setStatus($("scan-queue-status"), `Save error: ${err.message}`, "err");
  } finally {
    if (btnOk) btnOk.disabled = false;
  }
});

// ---- QUAD OVERLAY DRAWING ----
function clearQuadOverlay() {
  const canvas = $("quad-overlay");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function drawQuadOverlay(normQuad, matched = false) {
  const canvas = $("quad-overlay");
  const video = $("scan-video");
  if (!canvas || !video || !video.videoWidth || !video.videoHeight) return;

  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  const dpr = window.devicePixelRatio || 1;
  const targetW = Math.floor(rect.width * dpr);
  const targetH = Math.floor(rect.height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!Array.isArray(normQuad) || normQuad.length !== 4) return;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const scale = Math.max(canvas.width / vw, canvas.height / vh);
  const renderedW = vw * scale;
  const renderedH = vh * scale;
  const offsetX = (canvas.width - renderedW) / 2;
  const offsetY = (canvas.height - renderedH) / 2;

  const pts = normQuad.map(([nx, ny]) => ({
    x: offsetX + nx * renderedW,
    y: offsetY + ny * renderedH,
  }));

  ctx.save();
  ctx.lineWidth = 3.5 * dpr;
  ctx.strokeStyle = matched ? "#22c55e" : "#38bdf8";
  ctx.fillStyle = matched ? "rgba(34, 197, 94, 0.14)" : "rgba(56, 189, 248, 0.10)";

  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = matched ? "#4ade80" : "#7dd3fc";
  for (const p of pts) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// ---- WEBSOCKET + FRAME STREAMING ----
function stopFrameLoop() {
  if (sendFrameTimer) {
    clearInterval(sendFrameTimer);
    sendFrameTimer = null;
  }
  awaitingServerReply = false;
  lastFrameSentAt = 0;
}

function stopScannerSession() {
  if (wsRetryTimer) {
    clearTimeout(wsRetryTimer);
    wsRetryTimer = null;
  }
  stopFrameLoop();
  clearQuadOverlay();
  lockedAfterConfirmCard = null;
  unlockFramesCounter = 0;
  scanPauseUntil = 0;
  if (wsConn) {
    try {
      wsConn.onclose = null;
      wsConn.onerror = null;
      wsConn.close();
    } catch {
      // ignore
    }
    wsConn = null;
  }
  if (cameraStream) {
    cameraStream.getTracks().forEach((t) => t.stop());
    cameraStream = null;
  }
  $("camera-placeholder")?.classList.remove("hidden");
  setScannerConnectionUi("Offline", "disconnected", false);
}

function captureJpegBlobFromVideo(callback) {
  const video = $("scan-video");
  if (!video || !video.videoWidth || !video.videoHeight) {
    callback(null);
    return;
  }

  const maxW = 480;
  const ratio = Math.min(1, maxW / video.videoWidth);
  const w = Math.max(1, Math.floor(video.videoWidth * ratio));
  const h = Math.max(1, Math.floor(video.videoHeight * ratio));

  const canvas = $("frame-send-canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(video, 0, 0, w, h);
  canvas.toBlob((blob) => callback(blob), "image/jpeg", 0.72);
}

function startFrameLoop() {
  stopFrameLoop();
  sendFrameTimer = setInterval(() => {
    if (pendingProposalCard) return;
    if (!$("scan-queue-modal")?.classList.contains("hidden")) return;
    if (awaitingServerReply && Date.now() - lastFrameSentAt < 5000) return;
    if (!wsConn || wsConn.readyState !== WebSocket.OPEN) return;
    const video = $("scan-video");
    if (!video || video.readyState < 2) return;

    awaitingServerReply = true;
    lastFrameSentAt = Date.now();
    captureJpegBlobFromVideo((blob) => {
      if (!blob || !wsConn || wsConn.readyState !== WebSocket.OPEN) {
        awaitingServerReply = false;
        return;
      }
      blob
        .arrayBuffer()
        .then((buf) => {
          try {
            wsConn.send(buf);
          } catch {
            awaitingServerReply = false;
          }
        })
        .catch(() => {
          awaitingServerReply = false;
        });
    });
  }, 240);
}

function connectScannerWs() {
  if (wsRetryTimer) {
    clearTimeout(wsRetryTimer);
    wsRetryTimer = null;
  }

  const url = getScannerWsUrl();

  if (wsConn) {
    try {
      wsConn.onclose = null;
      wsConn.onerror = null;
      wsConn.close();
    } catch {
      // ignore
    }
    wsConn = null;
  }

  setScanStateBadge("Connecting...");
  setScannerConnectionUi("Starting...", "connecting", true);

  const socket = new WebSocket(url);
  wsConn = socket;

  socket.onopen = () => {
    if (wsRetryTimer) {
      clearTimeout(wsRetryTimer);
      wsRetryTimer = null;
    }
    setScanStateBadge("Point at a card");
    setScannerConnectionUi("Ready", "connected", true);
    setStatus($("collection-status"), "");
    sendSetFilterToWs();
    startFrameLoop();
  };

  socket.onmessage = (ev) => {
    let payload = null;
    try {
      payload = JSON.parse(ev.data);
    } catch {
      awaitingServerReply = false;
      return;
    }

    if (payload && payload.type === "filter_ack") {
      return;
    }

    if (payload && payload.type === "hello") {
      connectedServerVersion = payload.server_version || "";
      renderVersionBadge();
      return;
    }

    awaitingServerReply = false;
    if (pendingProposalCard) return;
    if (!$("scan-queue-modal")?.classList.contains("hidden")) return;

    if (Date.now() < scanPauseUntil) {
      if (payload && payload.detected) {
        drawQuadOverlay(payload.quad, true);
      } else {
        drawQuadOverlay(null, false);
      }
      setScanStateBadge("Added! Switch card...");
      return;
    }

    if (!payload || !payload.detected) {
      drawQuadOverlay(null, false);
      if (lockedAfterConfirmCard) {
        unlockFramesCounter += 1;
        if (unlockFramesCounter >= 3) {
          lockedAfterConfirmCard = null;
          unlockFramesCounter = 0;
          setScanStateBadge("Point at next card");
        } else {
          setScanStateBadge("Switch card to continue");
        }
      } else {
        setScanStateBadge("Point at a card");
      }
      return;
    }

    const matches = Array.isArray(payload.matches) ? payload.matches : [];

    if (lockedAfterConfirmCard) {
      const stillSameCard = matches.some((m) => {
        const idKey = String(m.scryfall_id || "").toLowerCase();
        const nameKey = String(m.name || "").toLowerCase();
        return (
          (lockedAfterConfirmCard.idKey && idKey === lockedAfterConfirmCard.idKey) ||
          (lockedAfterConfirmCard.nameKey && nameKey === lockedAfterConfirmCard.nameKey)
        );
      });

      if (stillSameCard) {
        unlockFramesCounter = 0;
        drawQuadOverlay(payload.quad, true);
        setScanStateBadge("Switch card to continue");
        return;
      }

      unlockFramesCounter += 1;
      if (unlockFramesCounter < 3) {
        drawQuadOverlay(payload.quad, false);
        setScanStateBadge("Switch card to continue");
        return;
      }

      lockedAfterConfirmCard = null;
      unlockFramesCounter = 0;
    }

    const filtered = matches.filter((m) => {
      const idKey = String(m.scryfall_id || "").toLowerCase();
      const nameKey = String(m.name || "").toLowerCase();
      return !rejectedCardKeys.has(idKey) && !rejectedCardKeys.has(nameKey);
    });

    drawQuadOverlay(payload.quad, filtered.length > 0);

    if (filtered.length > 0) {
      showCardProposal(filtered);
    } else {
      setScanStateBadge("Card detected...");
    }
  };

  socket.onerror = () => {
    awaitingServerReply = false;
  };

  socket.onclose = () => {
    awaitingServerReply = false;
    stopFrameLoop();
    clearQuadOverlay();

    const isCollectionActive = $("tab-collection")?.classList.contains("active");
    if (isCollectionActive && cameraStream) {
      setScanStateBadge("Waking server (~25s)...");
      setScannerConnectionUi("Starting...", "connecting", true);
      wsRetryTimer = setTimeout(() => {
        if ($("tab-collection")?.classList.contains("active") && cameraStream) {
          connectScannerWs();
        }
      }, 4000);
    } else {
      setScannerConnectionUi("Offline", "disconnected", false);
      if (isCollectionActive && !pendingProposalCard) {
        setScanStateBadge("Paused");
      }
    }
  };
}

// ---- YES / NO PROPOSAL ----
function applyMatchToProposal(matchItem) {
  if (!pendingProposalCard || !matchItem) return;
  pendingProposalCard.payload = matchItem;

  $("proposal-name").textContent = matchItem.name || "Card";
  const confPct = matchItem.confidence ? ` · ${Math.round(matchItem.confidence * 100)}%` : "";
  $("proposal-meta").textContent =
    `${matchItem.set_code || ""}${matchItem.collector_number ? ` #${matchItem.collector_number}` : ""} · ${matchItem.set_name || ""}${confPct}`;

  const imgEl = $("proposal-img");
  if (matchItem.image_url) {
    imgEl.src = matchItem.image_url;
    imgEl.classList.remove("hidden");
  } else {
    imgEl.classList.add("hidden");
  }
}

function showCardProposal(matches) {
  const best = matches[0];
  if (!best) return;

  const idKey = String(best.scryfall_id || "").toLowerCase();
  const nameKey = String(best.name || "").toLowerCase();
  if (rejectedCardKeys.has(idKey) || rejectedCardKeys.has(nameKey)) return;

  pendingProposalCard = {
    payload: best,
    idKey,
    nameKey,
  };
  proposalMatches = matches;
  setScanStateBadge("Card found");

  applyMatchToProposal(best);

  const sel = $("proposal-edition-select");
  sel.innerHTML = matches
    .map((m, idx) => {
      const code = (m.set_code || "").toUpperCase();
      const cn = m.collector_number ? `#${m.collector_number}` : "";
      const sname = m.set_name || code;
      const pct = m.confidence ? ` (${Math.round(m.confidence * 100)}%)` : "";
      return `<option value="${idx}">${escapeHtml(`${sname} [${code}] ${cn}${pct}`.trim())}</option>`;
    })
    .join("");
  sel.value = "0";

  $("proposal-modal")?.classList.remove("hidden");
}

$("proposal-edition-select")?.addEventListener("change", (e) => {
  const idx = parseInt(e.target.value, 10);
  if (!Number.isNaN(idx) && proposalMatches[idx]) {
    applyMatchToProposal(proposalMatches[idx]);
  }
});

function hideCardProposalAndResume() {
  pendingProposalCard = null;
  proposalMatches = [];
  clearQuadOverlay();
  $("proposal-modal")?.classList.add("hidden");
  setScanStateBadge(lockedAfterConfirmCard ? "Added! Switch card..." : "Point at a card");
}

$("btn-proposal-no")?.addEventListener("click", () => {
  if (pendingProposalCard) {
    if (pendingProposalCard.idKey) rejectedCardKeys.add(pendingProposalCard.idKey);
    if (pendingProposalCard.nameKey) rejectedCardKeys.add(pendingProposalCard.nameKey);
    updateRejectedBadge();
  }
  setStatus($("collection-status"), "Rejected.", "");
  hideCardProposalAndResume();
});

$("btn-proposal-yes")?.addEventListener("click", () => {
  if (!pendingProposalCard) return;
  const c = pendingProposalCard.payload;
  const confirmedLock = {
    idKey: String(c.scryfall_id || "").toLowerCase(),
    nameKey: String(c.name || "").toLowerCase(),
  };

  rejectedCardKeys.clear();
  updateRejectedBadge();

  addCardToScanQueue(c);
  lockedAfterConfirmCard = confirmedLock;
  unlockFramesCounter = 0;
  scanPauseUntil = Date.now() + 1200;
  setStatus($("collection-status"), `${c.name} [${c.set_code}] added to Scanned folder!`, "ok");
  hideCardProposalAndResume();
});

$("btn-reset-rejected")?.addEventListener("click", () => {
  rejectedCardKeys.clear();
  updateRejectedBadge();
  setStatus($("collection-status"), "Rejected cards reset.", "ok");
});

async function ensureCameraAndWs() {
  bindSetSelectorUi();
  updateRejectedBadge();
  updateScanQueueBadge();

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus($("collection-status"), "Camera not available on this browser.", "err");
    return;
  }

  if (!cameraStream) {
    try {
      setScanStateBadge("Starting camera...");
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      const video = $("scan-video");
      video.srcObject = cameraStream;
      video.setAttribute("playsinline", "true");
      video.muted = true;
      await video.play().catch(() => {});
      $("camera-placeholder")?.classList.add("hidden");
    } catch (err) {
      setScanStateBadge("Camera blocked");
      $("camera-placeholder")?.classList.remove("hidden");
      setScannerConnectionUi("Offline", "disconnected", false);
      setStatus($("collection-status"), `Camera error: ${err.message}`, "err");
      return;
    }
  }

  if (!wsConn || wsConn.readyState === WebSocket.CLOSED || wsConn.readyState === WebSocket.CLOSING) {
    connectScannerWs();
  } else if (wsConn.readyState === WebSocket.OPEN) {
    setScannerConnectionUi("Ready", "connected", true);
    sendSetFilterToWs();
    startFrameLoop();
  }
}

$("btn-start-camera")?.addEventListener("click", ensureCameraAndWs);

$("btnToggleScanner")?.addEventListener("click", async () => {
  if (scannerActive) {
    stopScannerSession();
    setScanStateBadge("Paused");
    setStatus($("collection-status"), "");
  } else {
    await ensureCameraAndWs();
  }
});

// Restore existing session
(async () => {
  const { data } = await sb.auth.getSession();
  if (data?.session?.user) {
    currentUser = data.session.user;
    onAuthenticated();
  }
})();

