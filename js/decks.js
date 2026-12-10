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

let deckToastTimer = null;
function showDeckToast(msg) {
  let el = document.getElementById("deck-bottom-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "deck-bottom-toast";
    el.className = "bottom-toast hidden";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(deckToastTimer);
  deckToastTimer = setTimeout(() => el.classList.add("hidden"), 5000);
}

$("btn-share-deck")?.addEventListener("click", async () => {
  if (!selectedDeckId) return;
  const deck = myDecks.find((d) => String(d.id) === String(selectedDeckId));
  if (!deck) return;

  const { error } = await sb
    .from("decks")
    .update({ share_enabled: true })
    .eq("id", deck.id)
    .eq("owner_id", currentUser.id);

  if (error) {
    alert(`Unable to enable share link: ${error.message}`);
    return;
  }
  deck.share_enabled = true;
  const shareUrl = `https://www.lotusstat.com/deck/${deck.id}`;

  if (navigator.share) {
    try {
      await navigator.share({ title: deck.name || "LotusStat Deck", url: shareUrl });
      return;
    } catch {
      // user cancelled or share unavailable -> fallback to clipboard
    }
  }

  try {
    await navigator.clipboard.writeText(shareUrl);
    showDeckToast("Share link copied!");
  } catch {
    prompt("Copy share link:", shareUrl);
  }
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
    .select("id, played_on, match, win, notes, created_at")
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

window.goToTodayDeckCal = function () {
  const now = new Date();
  deckCalYear = now.getFullYear();
  deckCalMonth = now.getMonth();
  deckCalSelectedDay = now.toISOString().slice(0, 10);
  if ($("deck-date")) $("deck-date").value = deckCalSelectedDay;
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
        const noteHtml = r.notes ? `<div class="history-notes">${escapeHtml(r.notes)}</div>` : "";
        return `
          <div class="history-row">
            <div style="min-width:0;flex:1;">
              <div class="history-score">${w}W / ${m}M (${wr}%)</div>
              ${noteHtml}
            </div>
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
      <div class="ms-cal-right-btns">
        <button type="button" class="ms-cal-today-btn" onclick="goToTodayDeckCal()">Today</button>
        <button type="button" class="ms-cal-nav-btn" onclick="shiftDeckCalMonth(1)">›</button>
      </div>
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

function openLogSessionModal() {
  if (!selectedDeckId) return;
  if ($("deck-matches")) $("deck-matches").value = "1";
  if ($("deck-wins")) {
    $("deck-wins").value = "0";
    $("deck-wins").max = "1";
  }
  if ($("deck-date")) $("deck-date").value = new Date().toISOString().slice(0, 10);
  if ($("deck-session-notes")) $("deck-session-notes").value = "";
  setStatus($("log-session-status"), "");
  $("log-session-modal")?.classList.remove("hidden");
}

$("btn-open-log-session")?.addEventListener("click", openLogSessionModal);
$("btn-open-log-session-tab")?.addEventListener("click", openLogSessionModal);
$("btn-cancel-log-session")?.addEventListener("click", () => {
  $("log-session-modal")?.classList.add("hidden");
});

$("deck-matches")?.addEventListener("input", () => {
  const m = Math.max(1, parseInt($("deck-matches").value || "1", 10));
  if ($("deck-wins")) {
    $("deck-wins").max = String(m);
    if (parseInt($("deck-wins").value || "0", 10) > m) {
      $("deck-wins").value = String(m);
    }
  }
});

$("btn-save-deck-match")?.addEventListener("click", async () => {
  const matches = Math.max(1, parseInt($("deck-matches")?.value || "1", 10));
  const wins = Math.max(0, Math.min(parseInt($("deck-wins")?.value || "0", 10), matches));
  const playedOn = $("deck-date")?.value || new Date().toISOString().slice(0, 10);
  const notes = ($("deck-session-notes")?.value || "").trim() || null;

  if (!selectedDeckId) {
    setStatus($("log-session-status"), "Select a deck first.", "err");
    return;
  }

  setStatus($("log-session-status"), "Saving...");

  const { error: saveError } = await sb.from("deck_history").insert({
    deck_id: selectedDeckId,
    user_id: currentUser.id,
    played_on: playedOn,
    match: matches,
    win: wins,
    notes,
  });

  if (saveError) {
    setStatus($("log-session-status"), saveError.message, "err");
    return;
  }

  if (currentDeckChangelog.length > 0 && !currentDeckChangelog[0].locked_by_match) {
    currentDeckChangelog[0] = { ...currentDeckChangelog[0], locked_by_match: true };
    const deck = myDecks.find((d) => String(d.id) === String(selectedDeckId));
    if (deck) deck.changelog_json = currentDeckChangelog;
    await sb.from("decks").update({ changelog_json: currentDeckChangelog }).eq("id", selectedDeckId);
  }

  $("log-session-modal")?.classList.add("hidden");
  showDeckToast("Session added!");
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
      (c) =>
        (sc.id && c.scryfall_id === sc.id) ||
        String(c.name || "").toLowerCase() === String(sc.name || "").toLowerCase()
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
      const { data: inserted, error: cmdErr } = await sb
        .from("deck_cards")
        .upsert(newRow, { onConflict: "deck_id,scryfall_id" })
        .select("id, name, type_line, oracle_text, mana_cost, image_url, quantity, is_commander, scryfall_id")
        .single();
      if (cmdErr) {
        setStatus($("change-cmd-status"), cmdErr.message, "err");
        continue;
      }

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
    /^(commander|comandante|deck|mainboard|main|sideboard|maybeboard|considering|companion|creatures?|planeswalkers?|instants?|sorceries|sorcery|artifacts?|enchantments?|battles?|lands?|other|about)s?(?:\s*\(\d+\))?:?$/i;

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) {
      if (inCommander && parsed.some((p) => p.isCommander)) inCommander = false;
      continue;
    }
    if (line.startsWith("//") || line.startsWith("#")) continue;

    if (!/^\d/.test(line) && sectionRx.test(line)) {
      const lower = line.toLowerCase();
      inCommander = lower.startsWith("commander") || lower.startsWith("comandante");
      skipSection =
        lower.startsWith("sideboard") ||
        lower.startsWith("maybeboard") ||
        lower.startsWith("considering");
      continue;
    }
    if (skipSection) continue;

    let isFoil = false;
    let finish = "nonfoil"; // nonfoil | foil | etched
    let isProxy = false;
    let isCommander = inCommander;

    line = line.replace(/\^[^^]+\^/g, " ").trim();

    if (
      /\*(?:cmdr|commander)\*|\((?:cmdr|commander)\)|\[(?:cmdr|commander)(?:\{[^}]*\})?\]|#commander\b/i.test(
        line
      )
    ) {
      isCommander = true;
      line = line
        .replace(
          /\*(?:cmdr|commander)\*|\((?:cmdr|commander)\)|\[(?:cmdr|commander)(?:\{[^}]*\})?\]|#commander\b/gi,
          " "
        )
        .trim();
    }

    if (/\*(?:p|proxy)\*|\((?:p|proxy)\)|\[(?:p|proxy)\]|#proxy\b/i.test(line)) {
      isProxy = true;
      line = line
        .replace(/\*(?:p|proxy)\*|\((?:p|proxy)\)|\[(?:p|proxy)\]|#proxy\b/gi, " ")
        .trim();
    }

    if (
      /\*(?:e|ef|fe|etched)\*|\((?:e|ef|fe|etched)\)|\[(?:e|ef|fe|etched)\]|<(?:e|ef|fe|etched)>/i.test(
        line
      )
    ) {
      isFoil = true;
      finish = "etched";
      line = line
        .replace(
          /\*(?:e|ef|fe|etched)\*|\((?:e|ef|fe|etched)\)|\[(?:e|ef|fe|etched)\]|<(?:e|ef|fe|etched)>/gi,
          " "
        )
        .trim();
    }

    if (
      /\*(?:f|foil|sf|hf|cf|gf|rf|tf)\*|\((?:f|foil)\)|\[(?:f|foil)\]|<(?:f|foil)>/i.test(line)
    ) {
      isFoil = true;
      if (finish === "nonfoil") finish = "foil";
      line = line
        .replace(
          /\*(?:f|foil|sf|hf|cf|gf|rf|tf)\*|\((?:f|foil)\)|\[(?:f|foil)\]|<(?:f|foil)>/gi,
          " "
        )
        .trim();
    }

    line = line.replace(/\s*\*[A-Z0-9]{1,8}\*\s*/gi, " ").trim();
    line = line.replace(/\s+#!?[^\s]+/g, "").trim();

    if (/\([A-Za-z0-9]{3,6}\)/.test(line)) {
      line = line.replace(/\s*\[[^\]]+\]/g, "").trim();
    } else {
      line = line.replace(/\s*\[(?:[^\]]*[,{}\s][^\]]*|[^\]]{7,})\]/g, "").trim();
    }

    let qty = 1;
    const qtyMatch = line.match(/^(\d+)\s*x?\s+(.+)$/i);
    if (qtyMatch) {
      qty = Math.max(1, parseInt(qtyMatch[1], 10));
      line = qtyMatch[2].trim();
    }

    let setCode = "";
    let collectorNumber = "";
    const setNumMatch = line.match(
      /^(.+?)\s*(?:\(([A-Za-z0-9]{3,6})\)|\[([A-Za-z0-9]{3,6})\])(?:\s+#?([A-Za-z0-9\-★†]+))?(?:\s+(f|foil|e|ef|fe|etched))?\s*$/i
    );
    if (setNumMatch) {
      line = setNumMatch[1].trim();
      setCode = (setNumMatch[2] || setNumMatch[3] || "").toLowerCase();
      const rawNum = (setNumMatch[4] || "").trim();
      const trailingFinish = (setNumMatch[5] || "").toLowerCase();

      if (rawNum && !trailingFinish && /^(f|foil|e|ef|fe|etched)$/i.test(rawNum)) {
        const tf = rawNum.toLowerCase();
        isFoil = true;
        finish = tf === "e" || tf === "ef" || tf === "fe" || tf === "etched" ? "etched" : "foil";
      } else {
        collectorNumber = rawNum;
        if (trailingFinish) {
          isFoil = true;
          finish =
            trailingFinish === "e" ||
            trailingFinish === "ef" ||
            trailingFinish === "fe" ||
            trailingFinish === "etched"
              ? "etched"
              : "foil";
        }
      }
    }

    const name = line.replace(/\s*\/+\s*/g, " // ").replace(/\s{2,}/g, " ").trim();
    if (!name) continue;

    parsed.push({
      qty,
      name,
      setCode,
      collectorNumber,
      isFoil,
      finish,
      isProxy,
      isCommander,
    });
  }

  const merged = new Map();
  for (const item of parsed) {
    const key = `${item.name.toLowerCase()}|${item.setCode}|${item.collectorNumber}|${item.finish}|${item.isProxy ? 1 : 0}|${item.isCommander ? 1 : 0}`;
    if (merged.has(key)) {
      merged.get(key).qty += item.qty;
    } else {
      merged.set(key, { ...item });
    }
  }
  return Array.from(merged.values());
}
function registerScryfallCardInImportMaps(sc, bySetNum, byName, extraAlias = "") {
  if (!sc) return;
  const scSet = String(sc.set || "").toLowerCase();
  const scNum = String(sc.collector_number || "").toLowerCase();
  if (scSet && scNum) bySetNum.set(`${scSet}|${scNum}`, sc);

  const keys = new Set();
  const addNameVariants = (raw) => {
    const s = String(raw || "").trim();
    if (!s) return;
    keys.add(s.toLowerCase());
    if (s.includes(" // ")) {
      keys.add(s.replace(/\s*\/\/\s*/g, " / ").toLowerCase());
      keys.add(s.replace(/\s*\/\/\s*/g, "/").toLowerCase());
      keys.add(s.split(" // ")[0].trim().toLowerCase());
    }
  };

  addNameVariants(sc.name);
  addNameVariants(sc.flavor_name);
  if (Array.isArray(sc.card_faces)) {
    for (const face of sc.card_faces) {
      addNameVariants(face?.name);
      addNameVariants(face?.flavor_name);
    }
  }
  if (extraAlias) addNameVariants(extraAlias);

  for (const k of keys) {
    if (k) byName.set(k, sc);
  }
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
        return it.name ? { name: it.name } : null;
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
      registerScryfallCardInImportMaps(sc, bySetNum, byName);
    }
  }

  return { bySetNum, byName };
}

async function resolveMissingCardFallback(it) {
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
      const frontLower = it.name.split(" // ")[0].trim().toLowerCase();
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

    const stillMissing = [];
    if (retryByName.length > 0) {
      const pass2 = await fetchScryfallBatchForImport(retryByName, false);
      for (const it of retryByName) {
        const frontLower = it.name.split(" // ")[0].trim().toLowerCase();
        const sc = pass2.byName.get(it.name.toLowerCase()) || pass2.byName.get(frontLower);
        if (sc) resolved.push({ it, sc });
        else stillMissing.push(it);
      }
    }

    // Fallback singolo per reskin / Universes Beyond (es. Princess Sarah (FCA)) e nomi fuzzy
    const notFound = [];
    if (stillMissing.length > 0) {
      const fbCache = new Map();
      for (const it of stillMissing) {
        const cacheKey = `${it.name.toLowerCase()}|${it.setCode}`;
        let sc = fbCache.get(cacheKey) || null;
        if (!sc) {
          sc = await resolveMissingCardFallback(it);
          if (sc) fbCache.set(cacheKey, sc);
        }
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
        finish: it.finish || (it.isFoil ? "foil" : "nonfoil"),
        price_eur: extractScryfallEurPrice(sc, Boolean(it.isFoil)),
        quantity: it.isCommander ? 1 : it.qty,
        is_commander: Boolean(isCmdFmt && it.isCommander),
        is_proxy: Boolean(it.isProxy),
        tags: [],
      };
    };

    let cmdArtUrl = "";
    const dedupedMap = new Map();
    for (const { it, sc } of resolved) {
      const obj = buildCardObj(it, sc);
      if (obj.is_commander && !cmdArtUrl) {
        cmdArtUrl = sc.image_uris?.art_crop || sc.card_faces?.[0]?.image_uris?.art_crop || obj.image_url;
      }
      const key = obj.scryfall_id || `name:${String(obj.name || "").toLowerCase()}`;
      if (dedupedMap.has(key)) {
        const prev = dedupedMap.get(key);
        if (obj.is_commander) {
          prev.is_commander = true;
          prev.quantity = 1;
        } else if (!prev.is_commander) {
          prev.quantity += obj.quantity;
        }
      } else {
        dedupedMap.set(key, obj);
      }
    }
    const importedObjs = Array.from(dedupedMap.values());

    if (mode === "replace") {
      const { error: delErr } = await sb.from("deck_cards").delete().eq("deck_id", selectedDeckId);
      if (delErr) throw delErr;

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
          .upsert(dbRows, { onConflict: "deck_id,scryfall_id" })
          .select("id, name, scryfall_id");
        if (insErr) throw insErr;

        const idByScryfall = new Map((ins || []).map((r) => [r.scryfall_id, r.id]));
        chunk.forEach((c, idx) => {
          insertedAll.push({ ...c, id: idByScryfall.get(c.scryfall_id) || ins?.[idx]?.id || undefined });
        });
      }
      currentDeckCards = insertedAll;
    } else {
      const toUpsert = [];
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
              const { error: upErr } = await sb
                .from("deck_cards")
                .update({ quantity: existing.quantity })
                .eq("id", existing.id);
              if (upErr) throw upErr;
            }
          }
        } else {
          toUpsert.push(imp);
        }
      }

      if (toUpsert.length > 0) {
        for (let i = 0; i < toUpsert.length; i += 100) {
          const chunk = toUpsert.slice(i, i + 100);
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
            .upsert(dbRows, { onConflict: "deck_id,scryfall_id" })
            .select("id, scryfall_id");
          if (insErr) throw insErr;

          const idByScryfall = new Map((ins || []).map((r) => [r.scryfall_id, r.id]));
          chunk.forEach((c, idx) => {
            const newId = idByScryfall.get(c.scryfall_id) || ins?.[idx]?.id || undefined;
            const existingIdx = currentDeckCards.findIndex(
              (x) => c.scryfall_id && x.scryfall_id === c.scryfall_id
            );
            if (existingIdx >= 0) {
              currentDeckCards[existingIdx] = { ...currentDeckCards[existingIdx], ...c, id: newId };
            } else {
              currentDeckCards.push({ ...c, id: newId });
            }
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
        `Imported ${importedObjs.length} cards. Not found (${notFound.length}): ${notFound.slice(0, 5).join(", ")}${notFound.length > 5 ? "…" : ""}`,
        "err"
      );
    } else {
      $("import-deck-modal")?.classList.add("hidden");
      setStatus($("deck-cards-status"), `Imported ${importedObjs.length} cards!`, "ok");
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
