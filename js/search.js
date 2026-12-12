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
let cardFiltersOpen = true;
let activeSearchCard = null;
let activeSearchCardPrints = [];
let activeSearchCardFace = 0;

function hasActiveCardFilters() {
  const hasColors = document.querySelectorAll("#scf-colors .scf-color-btn.active").length > 0;
  return Boolean(
    hasColors ||
    $("scf-type")?.value ||
    $("scf-rarity")?.value ||
    ($("scf-keywords")?.value || "").trim() ||
    ($("scf-cmc")?.value || "").trim() ||
    ($("scf-set")?.value || "").trim()
  );
}

function syncCardFiltersVisibility() {
  const isCards = searchMode === "cards";
  $("btn-toggle-card-filters")?.classList.toggle("hidden", !isCards);
  $("btn-toggle-card-filters")?.classList.toggle("active", isCards && cardFiltersOpen);
  $("scf-active-dot")?.classList.toggle("hidden", !hasActiveCardFilters());
  $("search-card-filters")?.classList.toggle("hidden", !isCards || !cardFiltersOpen);
}

$("btn-toggle-card-filters")?.addEventListener("click", () => {
  cardFiltersOpen = !cardFiltersOpen;
  syncCardFiltersVisibility();
});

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
  syncCardFiltersVisibility();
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
  $("search-card-detail-view")?.classList.add("hidden");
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
    cardFiltersOpen = false;
    syncCardFiltersVisibility();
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

$("btn-scd-open-col-modal")?.addEventListener("click", async () => {
  if (!activeSearchCard) return;
  if ($("scd-col-modal-sub")) {
    $("scd-col-modal-sub").textContent = `${activeSearchCard.name} (${(activeSearchCard.set || "").toUpperCase()} #${activeSearchCard.collector_number || ""})`;
  }
  if ($("scd-col-qty")) $("scd-col-qty").value = "1";
  if ($("scd-col-finish")) $("scd-col-finish").value = "nonfoil";
  setStatus($("scd-col-status"), "");

  if (typeof myBinders !== "undefined" && !myBinders.length && currentUser && typeof loadUserBinders === "function") {
    await loadUserBinders();
  }
  const bSel = $("scd-col-binder");
  if (bSel && typeof myBinders !== "undefined" && Array.isArray(myBinders)) {
    bSel.innerHTML =
      `<option value="">No Binder</option>` +
      myBinders.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name || "Binder")}</option>`).join("");
  }
  $("scd-add-col-modal")?.classList.remove("hidden");
});

$("btn-close-scd-col-modal")?.addEventListener("click", () => {
  $("scd-add-col-modal")?.classList.add("hidden");
});

$("scd-add-col-modal")?.addEventListener("click", (e) => {
  if (e.target === $("scd-add-col-modal")) {
    $("scd-add-col-modal")?.classList.add("hidden");
  }
});

$("btn-scd-open-deck-modal")?.addEventListener("click", async () => {
  if (!activeSearchCard) return;
  if ($("scd-deck-modal-sub")) {
    $("scd-deck-modal-sub").textContent = `${activeSearchCard.name} (${(activeSearchCard.set || "").toUpperCase()} #${activeSearchCard.collector_number || ""})`;
  }
  if ($("scd-deck-qty")) $("scd-deck-qty").value = "1";
  setStatus($("scd-deck-status"), "");

  if (!myDecks.length && currentUser && typeof loadDecks === "function") {
    await loadDecks();
  }
  const dSel = $("scd-deck-select");
  if (dSel) {
    if (Array.isArray(myDecks) && myDecks.length) {
      dSel.innerHTML =
        `<option value="">— Select deck —</option>` +
        myDecks
          .map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name || "Untitled")} (${escapeHtml(getDeckFormatLabel(d))})</option>`)
          .join("");
    } else {
      dSel.innerHTML = `<option value="">No decks found</option>`;
    }
  }
  $("scd-add-deck-modal")?.classList.remove("hidden");
});

$("btn-close-scd-deck-modal")?.addEventListener("click", () => {
  $("scd-add-deck-modal")?.classList.add("hidden");
});

$("scd-add-deck-modal")?.addEventListener("click", (e) => {
  if (e.target === $("scd-add-deck-modal")) {
    $("scd-add-deck-modal")?.classList.add("hidden");
  }
});

$("btn-scd-add-col")?.addEventListener("click", async () => {
  const sc = activeSearchCard;
  if (!sc || !currentUser) return;

  const isFoil = $("scd-col-finish")?.value === "foil";
  const qty = Math.max(1, parseInt($("scd-col-qty")?.value || "1", 10));
  const binderId = ($("scd-col-binder")?.value || "").trim();
  const row = buildCollectionRowFromScryfall(sc, isFoil, qty);

  const btn = $("btn-scd-add-col");
  if (btn) btn.disabled = true;
  setStatus($("scd-col-status"), `Adding ${qty}x ${row.name} to Collection...`);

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
    setStatus($("scd-col-status"), `Added ${qty}x ${row.name}${isFoil ? " (Foil)" : ""} to Collection${extraTxt}!`, "ok");
    if (typeof loadUserCollection === "function") loadUserCollection();
    setTimeout(() => $("scd-add-col-modal")?.classList.add("hidden"), 700);
  } catch (err) {
    setStatus($("scd-col-status"), `Error: ${err.message || err}`, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
});

$("btn-scd-add-deck")?.addEventListener("click", async () => {
  const sc = activeSearchCard;
  const targetDeckId = $("scd-deck-select")?.value || "";
  if (!sc || !currentUser) return;
  if (!targetDeckId) {
    setStatus($("scd-deck-status"), "Create or select a deck first.", "err");
    return;
  }

  const qty = Math.max(1, parseInt($("scd-deck-qty")?.value || "1", 10));
  const payload = {
    ...buildCollectionRowFromScryfall(sc, false, qty),
    oracle_text: extractOracleTextFromScryfall(sc),
  };

  const btn = $("btn-scd-add-deck");
  if (btn) btn.disabled = true;
  setStatus($("scd-deck-status"), `Adding ${qty}x ${sc.name} to deck...`);

  try {
    const deckName = await saveScanQueueToDeck(targetDeckId, [payload]);
    setStatus($("scd-deck-status"), `Added ${qty}x ${sc.name} to "${deckName}"!`, "ok");
    setTimeout(() => $("scd-add-deck-modal")?.classList.add("hidden"), 700);
  } catch (err) {
    setStatus($("scd-deck-status"), `Error: ${err.message || err}`, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
});
function renderActiveSearchCardView(card) {
  if (!card) return;
  activeSearchCard = card;
  activeSearchCardFace = 0;

  const isDfc = Array.isArray(card.card_faces) && card.card_faces.length >= 2 && card.card_faces[0].image_uris;
  const imgUrl = isDfc
    ? card.card_faces[0].image_uris?.normal || ""
    : card.image_uris?.normal || card.card_faces?.[0]?.image_uris?.normal || "";

  if ($("scd-img")) $("scd-img").src = imgUrl;
  $("btn-scd-flip")?.classList.toggle("hidden", !isDfc);

  const setCode = (card.set || "").toUpperCase();
  if ($("scd-top-set-badge")) $("scd-top-set-badge").textContent = `${setCode} #${card.collector_number || ""}`;
  if ($("scd-name")) $("scd-name").textContent = card.name || "Card";
  if ($("scd-mana")) {
    const manaStr = card.mana_cost || (card.card_faces || []).map((f) => f.mana_cost).filter(Boolean).join(" // ");
    $("scd-mana").innerHTML = typeof renderManaPipsHtml === "function" ? renderManaPipsHtml(manaStr) : escapeHtml(manaStr);
  }
  if ($("scd-type")) $("scd-type").textContent = card.type_line || "";
  if ($("scd-meta")) $("scd-meta").textContent = `${card.set_name || setCode} · #${card.collector_number || "—"}`;

  // Prezzi
  const p = card.prices || {};
  if ($("scd-prices")) {
    const pEur = p.eur ? `€ ${Number(p.eur).toFixed(2)}` : "—";
    const pFoil = p.eur_foil ? `€ ${Number(p.eur_foil).toFixed(2)}` : "—";
    const pUsd = p.usd ? `$ ${Number(p.usd).toFixed(2)}` : "—";
    $("scd-prices").innerHTML = `
      <div class="wl-price-box"><div class="wl-price-lbl">EUR</div><div class="wl-price-val">${pEur}</div></div>
      <div class="wl-price-box"><div class="wl-price-lbl">EUR Foil</div><div class="wl-price-val">${pFoil}</div></div>
      <div class="wl-price-box"><div class="wl-price-lbl">USD</div><div class="wl-price-val">${pUsd}</div></div>
    `;
  }

  // Link Cardmarket
  const cmBtn = $("btn-scd-cardmarket");
  if (cmBtn) {
    cmBtn.href =
      card.purchase_uris?.cardmarket ||
      `https://www.cardmarket.com/en/Magic/Products/Search?searchString=${encodeURIComponent(card.name || "")}`;
  }

  // Testo Oracle & Flavor
  const oracle =
    card.oracle_text ||
    (card.card_faces || []).map((f) => `${f.name}:\n${f.oracle_text || ""}`).join("\n---\n");
  if ($("scd-oracle")) $("scd-oracle").textContent = oracle || "No oracle text.";

  const flavor = card.flavor_text || (card.card_faces || []).map((f) => f.flavor_text).filter(Boolean).join("\n");
  if ($("scd-flavor")) {
    $("scd-flavor").textContent = flavor || "";
    $("scd-flavor").classList.toggle("hidden", !flavor);
  }

  // Info extra
  if ($("scd-extra-info")) {
    const rarityLabel = card.rarity ? card.rarity.charAt(0).toUpperCase() + card.rarity.slice(1) : "—";
    $("scd-extra-info").innerHTML = `
      <div class="scd-extra-item"><span class="scd-extra-label">Artist</span>${escapeHtml(card.artist || "—")}</div>
      <div class="scd-extra-item"><span class="scd-extra-label">Rarity</span>${escapeHtml(rarityLabel)}</div>
      <div class="scd-extra-item"><span class="scd-extra-label">Released</span>${escapeHtml(card.released_at || "—")}</div>
      <div class="scd-extra-item"><span class="scd-extra-label">Collector #</span>${escapeHtml(card.collector_number || "—")}</div>
    `;
  }

  // Legalità
  if ($("scd-legalities")) {
    const fmts = ["standard", "pioneer", "modern", "legacy", "vintage", "commander", "pauper", "brawl"];
    const legs = card.legalities || {};
    $("scd-legalities").innerHTML = fmts
      .map((f) => {
        const st = legs[f] || "not_legal";
        const label = st.replace("_", " ");
        return `<div class="scd-leg-pill"><span>${f.charAt(0).toUpperCase() + f.slice(1)}</span><span class="scd-leg-badge ${escapeHtml(st)}">${escapeHtml(label)}</span></div>`;
      })
      .join("");
  }
}

async function loadAllPrintingsForSearchCard(card) {
  const listEl = $("scd-prints-list");
  const countEl = $("scd-prints-count");
  if (!listEl) return;

  listEl.innerHTML = `<p class="muted" style="margin:0;font-size:12px;">Loading all printings...</p>`;
  if (countEl) countEl.textContent = "";

  try {
    const uri = card.prints_search_uri
      ? card.prints_search_uri
      : `https://api.scryfall.com/cards/search?q=${encodeURIComponent(`!"${card.name}"`)}&unique=prints&order=released&dir=desc`;
    const resp = await fetch(uri);
    if (!resp.ok) throw new Error("Failed");
    const json = await resp.json();
    activeSearchCardPrints = json.data || [];

    if (countEl) countEl.textContent = `(${activeSearchCardPrints.length})`;
    if (!activeSearchCardPrints.length) {
      listEl.innerHTML = `<p class="muted" style="margin:0;font-size:12px;">No other printings found.</p>`;
      return;
    }

    renderSearchCardPrintsList();
  } catch {
    listEl.innerHTML = `<p class="muted" style="margin:0;font-size:12px;">Could not load printings.</p>`;
  }
}

function renderSearchCardPrintsList() {
  const listEl = $("scd-prints-list");
  if (!listEl) return;
  const curId = activeSearchCard?.id || "";

  listEl.innerHTML = activeSearchCardPrints
    .map((p, idx) => {
      const code = (p.set || "").toLowerCase();
      const eur = p.prices?.eur ? `€${p.prices.eur}` : (p.prices?.eur_foil ? `✨€${p.prices.eur_foil}` : "—");
      const isActive = p.id === curId;
      return `
        <button type="button" class="scd-print-row ${isActive ? "active" : ""}" onclick="selectSearchCardPrinting(${idx})">
          <div class="scd-print-left">
            <img class="scd-print-set-icon" src="https://svgs.scryfall.io/sets/${encodeURIComponent(code)}.svg" alt="" onerror="this.style.display='none'" />
            <div style="min-width:0;">
              <div class="scd-print-name">${escapeHtml(p.set_name || code.toUpperCase())}</div>
              <div class="scd-print-sub">${escapeHtml(code.toUpperCase())} #${escapeHtml(p.collector_number || "")} · ${escapeHtml(p.released_at || "")}</div>
            </div>
          </div>
          <span class="scd-print-price">${escapeHtml(eur)}</span>
        </button>
      `;
    })
    .join("");
}

window.selectSearchCardPrinting = function (idx) {
  const picked = activeSearchCardPrints[idx];
  if (!picked) return;
  renderActiveSearchCardView(picked);
  renderSearchCardPrintsList();
  window.scrollTo({ top: 0, behavior: "smooth" });
};

window.openSearchedCardDetail = function (idx) {
  const card = searchCardResults[idx];
  if (!card) return;

  $("search-main-view")?.classList.add("hidden");
  $("public-profile-view")?.classList.add("hidden");
  $("public-deck-view")?.classList.add("hidden");
  $("search-card-detail-view")?.classList.remove("hidden");

  renderActiveSearchCardView(card);
  loadAllPrintingsForSearchCard(card);
  window.scrollTo({ top: 0, behavior: "instant" });
};

$("btn-back-from-card-detail")?.addEventListener("click", () => {
  $("search-card-detail-view")?.classList.add("hidden");
  $("search-main-view")?.classList.remove("hidden");
});

$("btn-scd-flip")?.addEventListener("click", () => {
  if (!activeSearchCard?.card_faces?.length) return;
  activeSearchCardFace = activeSearchCardFace === 0 ? 1 : 0;
  const url = activeSearchCard.card_faces[activeSearchCardFace]?.image_uris?.normal || "";
  if (url && $("scd-img")) $("scd-img").src = url;
});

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
  syncCardFiltersVisibility();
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
