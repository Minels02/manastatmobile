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
const SCRYFALL_SETS_CACHE_KEY = "lotusstat_scryfall_sets_v1";
const SCRYFALL_SETS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
let scryfallSetsMeta = null; // { [CODE]: { parent: "EOE", name: "Edge of Eternities" } }
let scryfallSetsLoading = false;
const colExpandedSetGroups = new Set();

function loadScryfallSetsMetaFromStorage() {
  if (scryfallSetsMeta) return scryfallSetsMeta;
  try {
    const raw = localStorage.getItem(SCRYFALL_SETS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.ts && Date.now() - parsed.ts < SCRYFALL_SETS_TTL_MS && parsed.map) {
      scryfallSetsMeta = parsed.map;
      return scryfallSetsMeta;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

async function ensureScryfallSetsMeta() {
  if (loadScryfallSetsMetaFromStorage() || scryfallSetsLoading) return;
  scryfallSetsLoading = true;
  try {
    const resp = await fetch("https://api.scryfall.com/sets");
    if (!resp.ok) return;
    const json = await resp.json();
    const map = {};
    for (const s of json.data || []) {
      const code = String(s.code || "").toUpperCase();
      if (!code) continue;
      map[code] = {
        parent: s.parent_set_code ? String(s.parent_set_code).toUpperCase() : "",
        name: s.name || code,
      };
    }
    scryfallSetsMeta = map;
    try {
      localStorage.setItem(SCRYFALL_SETS_CACHE_KEY, JSON.stringify({ ts: Date.now(), map }));
    } catch {
      // ignore quota errors
    }
    if (colViewTab === "sets" && !colActiveSetCode && !colActiveBinderId) {
      renderCollectionList();
    }
  } catch {
    // fallback heuristic will still group sets by name
  } finally {
    scryfallSetsLoading = false;
  }
}

function getBaseSetNameFallback(name) {
  return String(name || "")
    .replace(/\s*:\s*.*$/, "")
    .replace(/\s+(Commander|Promos?|Art Series|Tokens?|Minigames|Front Cards|Substitute Cards)$/i, "")
    .trim();
}

function resolveSetGroupRoot(code, name, allByCode) {
  const meta = loadScryfallSetsMetaFromStorage();
  if (meta && meta[code]) {
    let cur = code;
    for (let i = 0; i < 3; i++) {
      const p = meta[cur]?.parent;
      if (!p || p === cur) break;
      cur = p;
    }
    const rootName = meta[cur]?.name || allByCode.get(cur)?.name || getBaseSetNameFallback(name);
    return { key: cur, code: cur, name: rootName };
  }

  const baseName = getBaseSetNameFallback(name) || name || code;
  return { key: `NAME:${baseName.toLowerCase()}`, code, name: baseName };
}

window.toggleCollectionSetGroup = function (groupKey) {
  if (colExpandedSetGroups.has(groupKey)) {
    colExpandedSetGroups.delete(groupKey);
  } else {
    colExpandedSetGroups.add(groupKey);
  }
  renderCollectionList();
};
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
  ensureScryfallSetsMeta();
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

  // EXPANSIONS LIST VIEW (GROUPED BY PARENT SET)
  if (!colActiveSetCode && !colActiveBinderId && colViewTab === "sets") {
    container.classList.remove("in-set-view");
    ensureScryfallSetsMeta();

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

    const groupsMap = new Map();
    for (const sec of bySet.values()) {
      const root = resolveSetGroupRoot(sec.code, sec.name, bySet);
      if (!groupsMap.has(root.key)) {
        groupsMap.set(root.key, {
          key: root.key,
          code: root.code,
          name: root.name,
          copies: 0,
          value: 0,
          children: [],
        });
      }
      const grp = groupsMap.get(root.key);
      grp.copies += sec.copies;
      grp.value += sec.value;
      grp.children.push(sec);
    }

    const groupsList = Array.from(groupsMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name, "en")
    );

    if (!groupsList.length) {
      container.innerHTML = `<p class="muted">No sets match your search.</p>`;
      return;
    }

    const hasSearchQuery = Boolean(($("col-search-input")?.value || "").trim());

    container.innerHTML = groupsList
      .map((grp) => {
        if (grp.children.length === 1) {
          const sec = grp.children[0];
          return `
            <div class="col-set-card" onclick="openCollectionSet('${escapeHtml(sec.code)}')">
              <div class="col-set-card-left">
                <span class="col-set-code">${escapeHtml(sec.code)}</span>
                <span class="col-set-card-name">${escapeHtml(sec.name)}</span>
              </div>
              <span class="col-set-card-meta">${sec.copies} · € ${sec.value.toFixed(2)}</span>
            </div>
          `;
        }

        grp.children.sort((a, b) => {
          if (a.code === grp.code) return -1;
          if (b.code === grp.code) return 1;
          return a.name.localeCompare(b.name, "en");
        });

        const isOpen = hasSearchQuery || colExpandedSetGroups.has(grp.key);
        const mainCode = grp.children.some((c) => c.code === grp.code)
          ? grp.code
          : grp.children[0].code;

        const childrenHtml = isOpen
          ? `<div class="col-set-children">
              ${grp.children
                .map(
                  (sec) => `
                    <div class="col-set-card is-child" onclick="openCollectionSet('${escapeHtml(sec.code)}')">
                      <div class="col-set-card-left">
                        <span class="col-set-code">${escapeHtml(sec.code)}</span>
                        <span class="col-set-card-name">${escapeHtml(sec.name)}</span>
                      </div>
                      <span class="col-set-card-meta">${sec.copies} · € ${sec.value.toFixed(2)}</span>
                    </div>
                  `
                )
                .join("")}
            </div>`
          : "";

        return `
          <div class="col-set-group ${isOpen ? "is-open" : ""}">
            <div class="col-set-card is-group-parent" onclick="toggleCollectionSetGroup('${escapeHtml(grp.key)}')">
              <div class="col-set-card-left">
                <span class="col-set-code">${escapeHtml(mainCode)}</span>
                <div class="col-set-group-title-wrap">
                  <span class="col-set-card-name">${escapeHtml(grp.name)}</span>
                  <span class="col-set-subcount">${grp.children.length} sets</span>
                </div>
              </div>
              <div class="col-set-group-right">
                <span class="col-set-card-meta">${grp.copies} · € ${grp.value.toFixed(2)}</span>
                <span class="col-set-caret">${isOpen ? "▴" : "▾"}</span>
              </div>
            </div>
            ${childrenHtml}
          </div>
        `;
      })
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
function colNormalizeCardName(name) {
  return String(name || "")
    .replace(/\s*\/+\s*/g, " // ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function colIsFoilCsvValue(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (!v || /^(non[- ]?foil|normal|regular|false|0|no)$/.test(v)) return false;
  return (
    ["foil", "etched", "true", "1", "yes", "si", "sì", "f", "e", "ef", "fe"].includes(v) ||
    v.includes("foil") ||
    v.includes("etched")
  );
}

function parseCsvLine(line, delim = ",") {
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
    } else if (ch === delim && !inQuotes) {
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
  const text = String(rawText || "").replace(/^\uFEFF/, "").trim();
  if (!text) return [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];

  const headerLine = lines[0];
  const delim =
    headerLine.split(";").length > headerLine.split(",").length
      ? ";"
      : headerLine.split("\t").length > headerLine.split(",").length
      ? "\t"
      : ",";

  const firstCols = parseCsvLine(headerLine, delim).map((h) =>
    h.toLowerCase().replace(/^"|"$/g, "").trim()
  );
  const hasNameCol =
    firstCols.includes("name") || firstCols.includes("card name") || firstCols.includes("card");

  if (firstCols.length >= 2 && hasNameCol) {
    const idxOf = (...cands) => firstCols.findIndex((h) => cands.includes(h));
    const idxName = idxOf("name", "card name", "card");
    const idxQty = idxOf("quantity", "count", "qty", "tradelist count");
    const idxSet = idxOf("set code", "edition code", "set", "edition");
    const idxNum = idxOf("collector number", "card number", "number");
    const idxFoil = idxOf("foil", "finish", "printing");
    const idxScryfall = idxOf("scryfall id");

    const parsed = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i], delim);
      const name = colNormalizeCardName(cols[idxName] || "");
      if (!name) continue;
      const qty = Math.max(1, parseInt(cols[idxQty] || "1", 10) || 1);
      let setCode = idxSet >= 0 ? String(cols[idxSet] || "").trim().toLowerCase() : "";
      if (setCode.length > 6) setCode = "";
      const collectorNumber = idxNum >= 0 ? String(cols[idxNum] || "").trim() : "";
      const foilRaw = idxFoil >= 0 ? String(cols[idxFoil] || "") : "";
      const isFoil = colIsFoilCsvValue(foilRaw);
      const scryfallId = idxScryfall >= 0 ? String(cols[idxScryfall] || "").trim() : "";
      parsed.push({ qty, name, setCode, collectorNumber, isFoil, scryfallId });
    }
    return parsed;
  }

  return parseDecklistText(text).map((it) => ({
    qty: it.qty,
    name: colNormalizeCardName(it.name),
    setCode: it.setCode,
    collectorNumber: it.collectorNumber,
    isFoil: Boolean(it.isFoil),
    scryfallId: "",
  }));
}

function colGetScryfallVariants(sc) {
  const variants = new Set();
  const add = (raw) => {
    const s = String(raw || "").trim().toLowerCase();
    if (!s) return;
    variants.add(s);
    if (s.includes(" // ")) {
      variants.add(s.replace(/\s*\/\/\s*/g, " / "));
      variants.add(s.replace(/\s*\/\/\s*/g, "/"));
      variants.add(s.split(" // ")[0].trim());
    }
  };
  add(sc?.name);
  add(sc?.flavor_name);
  if (Array.isArray(sc?.card_faces)) {
    for (const face of sc.card_faces) {
      add(face?.name);
      add(face?.flavor_name);
    }
  }
  return Array.from(variants);
}

function colRegisterScryfallCard(sc, maps) {
  if (!sc) return;
  if (sc.id) maps.byId.set(String(sc.id), sc);
  const scSet = String(sc.set || "").toLowerCase();
  const scNum = String(sc.collector_number || "").toLowerCase();
  if (scSet && scNum) maps.bySetNum.set(`${scSet}|${scNum}`, sc);

  for (const v of colGetScryfallVariants(sc)) {
    if (scSet) maps.bySetName.set(`${scSet}|${v}`, sc);
    maps.byName.set(v, sc);
  }
}

async function colFetchScryfallBatch(items, mode) {
  const maps = {
    byId: new Map(),
    bySetNum: new Map(),
    bySetName: new Map(),
    byName: new Map(),
  };

  for (let i = 0; i < items.length; i += 70) {
    const chunk = items.slice(i, i + 70);
    const seen = new Set();
    const identifiers = [];

    for (const it of chunk) {
      let ident = null;
      let dedupKey = "";
      if (mode === "exact") {
        if (it.scryfallId && /^[0-9a-f-]{36}$/i.test(it.scryfallId)) {
          ident = { id: it.scryfallId };
          dedupKey = `id:${it.scryfallId}`;
        } else if (it.setCode && it.collectorNumber) {
          ident = { set: it.setCode, collector_number: it.collectorNumber };
          dedupKey = `sn:${it.setCode}|${it.collectorNumber.toLowerCase()}`;
        } else if (it.setCode) {
          ident = { name: it.name, set: it.setCode };
          dedupKey = `sm:${it.setCode}|${it.name.toLowerCase()}`;
        } else if (it.name) {
          ident = { name: it.name };
          dedupKey = `n:${it.name.toLowerCase()}`;
        }
      } else if (it.name) {
        ident = { name: it.name };
        dedupKey = `n:${it.name.toLowerCase()}`;
      }

      if (ident && !seen.has(dedupKey)) {
        seen.add(dedupKey);
        identifiers.push(ident);
      }
    }

    if (!identifiers.length) continue;
    const resp = await fetch("https://api.scryfall.com/cards/collection", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifiers }),
    });
    if (!resp.ok) continue;
    const json = await resp.json();
    for (const sc of json.data || []) {
      colRegisterScryfallCard(sc, maps);
    }
    await new Promise((r) => setTimeout(r, 80));
  }

  return maps;
}

async function colResolveSingleFallback(it) {
  const queries = [];
  if (it.setCode) {
    queries.push(
      `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(it.name)}&set=${encodeURIComponent(it.setCode)}`
    );
  }
  queries.push(
    `https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(it.name)}`
  );

  for (const url of queries) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch {
      // passa al tentativo successivo
    }
  }

  try {
    const flavorQ = it.setCode
      ? `flavor:"${it.name}" set:${it.setCode}`
      : `flavor:"${it.name}"`;
    const r = await fetch(
      `https://api.scryfall.com/cards/search?q=${encodeURIComponent(flavorQ)}&unique=prints`
    );
    if (r.ok) {
      const j = await r.json();
      if (Array.isArray(j.data) && j.data.length > 0) return j.data[0];
    }
  } catch {
    // ignora
  }

  return null;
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

    const pass1 = await colFetchScryfallBatch(items, "exact");
    const resolved = [];
    const retryByName = [];
    const pendingSingle = [];

    for (const it of items) {
      const lower = it.name.toLowerCase();
      const frontLower = it.name.split(" // ")[0].trim().toLowerCase();
      const sc =
        (it.scryfallId && pass1.byId.get(it.scryfallId)) ||
        (it.setCode && it.collectorNumber && pass1.bySetNum.get(`${it.setCode}|${it.collectorNumber.toLowerCase()}`)) ||
        (it.setCode && (pass1.bySetName.get(`${it.setCode}|${lower}`) || pass1.bySetName.get(`${it.setCode}|${frontLower}`))) ||
        pass1.byName.get(lower) ||
        pass1.byName.get(frontLower);

      if (sc) {
        resolved.push({ it, sc });
      } else if (it.scryfallId || it.setCode) {
        retryByName.push(it);
      } else {
        pendingSingle.push(it);
      }
    }

    if (retryByName.length > 0) {
      const pass2 = await colFetchScryfallBatch(retryByName, "name");
      for (const it of retryByName) {
        const lower = it.name.toLowerCase();
        const frontLower = it.name.split(" // ")[0].trim().toLowerCase();
        const sc = pass2.byName.get(lower) || pass2.byName.get(frontLower);
        if (sc) resolved.push({ it, sc });
        else pendingSingle.push(it);
      }
    }

    const notFound = [];
    if (pendingSingle.length > 0) {
      setStatus(
        $("col-import-status"),
        `Checking ${pendingSingle.length} special / reskin cards on Scryfall...`
      );
      const fbCache = new Map();
      for (const it of pendingSingle) {
        const cacheKey = `${it.name.toLowerCase()}|${it.setCode}`;
        let sc = fbCache.has(cacheKey) ? fbCache.get(cacheKey) : undefined;
        if (sc === undefined) {
          sc = await colResolveSingleFallback(it);
          fbCache.set(cacheKey, sc);
          await new Promise((r) => setTimeout(r, 75));
        }
        if (sc) resolved.push({ it, sc });
        else notFound.push(it.name);
      }
    }

    const merged = new Map();
    for (const { it, sc } of resolved) {
      if (!sc?.id) continue;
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

    const { data: existingRows, error: exErr } = await sb
      .from("user_collection")
      .select("scryfall_id, foil, quantity")
      .eq("user_id", currentUser.id);
    if (exErr) throw exErr;

    const existingMap = new Map(
      (existingRows || []).map((r) => [
        `${r.scryfall_id}|${r.foil ? 1 : 0}`,
        Number(r.quantity || 0),
      ])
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
