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
