// ---- PROFILE PAGE (ENGLISH + SHOWCASE / WISHLIST + EDIT PROFILE) ----
let myProfileData = null;
let myProfileShowcase = [];
let myProfileWishlist = [];
let myProfileCardsTab = "showcase";

function getShowcaseCardImg(card) {
  if (!card) return "";
  if (card.image_url) return card.image_url;
  if (card.card_image_url) return card.card_image_url;
  if (card.image_uris?.normal) return card.image_uris.normal;
  if (card.image_uris?.large) return card.image_uris.large;
  if (Array.isArray(card.card_faces) && card.card_faces[0]?.image_uris?.normal) {
    return card.card_faces[0].image_uris.normal;
  }
  return "";
}

function renderMyProfileCardsGrid() {
  const flexGrid = $("profile-flex-grid");
  if (!flexGrid) return;

  if (myProfileCardsTab === "wishlist") {
    renderCardGridInto(flexGrid, myProfileWishlist, "No cards in your wishlist yet.");
    return;
  }

  // Interactive 4-slot Showcase on own profile
  const slots = [];
  for (let i = 0; i < 4; i++) {
    const c = myProfileShowcase[i] || null;
    if (!c) {
      slots.push(`
        <div class="flex-card-slot is-empty" onclick="openShowcasePicker(${i})">
          <span class="flex-empty-plus">+</span>
          <span class="flex-empty-label">Add Card</span>
        </div>
      `);
    } else {
      const img = getShowcaseCardImg(c);
      const isFoil = Boolean(c.foil);
      const setInfo = [
        (c.set_code || c.set || "").toUpperCase(),
        c.collector_number ? `#${c.collector_number}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      slots.push(`
        <div class="flex-card-slot ${isFoil ? "is-foil" : ""}" onclick="openShowcasePicker(${i})">
          <div class="flex-card-img-wrap">
            <span class="flex-edit-badge">✎</span>
            ${isFoil ? `<span class="flex-foil-badge">✨ Foil</span>` : ""}
            ${img ? `<img src="${escapeHtml(img)}" alt="${escapeHtml(c.name || "Card")}" loading="lazy" />` : ""}
          </div>
          <div class="flex-card-name">${escapeHtml(c.name || "Card")}</div>
          ${setInfo ? `<div class="flex-card-set">${escapeHtml(setInfo)}</div>` : ""}
        </div>
      `);
    }
  }
  flexGrid.innerHTML = slots.join("");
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
  if (typeof refreshNotifications === "function") await refreshNotifications();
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
  myProfileData = profile;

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
  window._myAcceptedFriendIds = friendRows
    .filter((f) => f.status === "accepted")
    .map((f) => (String(f.requester_id) === String(uid) ? f.addressee_id : f.requester_id))
    .filter(Boolean);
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
    ? profile.favorite_cards.filter((c) => c && (c.name || c.image_url || c.card_image_url)).slice(0, 4)
    : [];
  myProfileWishlist = wishlistCards;
  renderMyProfileCardsGrid();
}

// ---- SETTINGS MODAL ----
$("btn-open-settings")?.addEventListener("click", () => {
  $("settings-modal")?.classList.remove("hidden");
});

$("btn-close-settings")?.addEventListener("click", () => {
  $("settings-modal")?.classList.add("hidden");
});

$("settings-modal")?.addEventListener("click", (e) => {
  if (e.target === $("settings-modal")) {
    $("settings-modal")?.classList.add("hidden");
  }
});

$("btn-logout")?.addEventListener("click", () => {
  $("settings-modal")?.classList.add("hidden");
});

// ---- EDIT PROFILE MODAL ----
let editProfilePendingFile = null;
let editProfileRemoveAvatar = false;

function renderEditProfileAvatarPreview(url, nickname) {
  const box = $("edit-prof-avatar-preview");
  const removeBtn = $("btn-edit-prof-remove-avatar");
  if (!box) return;
  if (url) {
    box.innerHTML = `<img src="${escapeHtml(url)}" alt="Avatar preview" />`;
    removeBtn?.classList.remove("hidden");
  } else {
    const initial = ((nickname || "P").trim().slice(0, 1) || "P").toUpperCase();
    box.textContent = initial;
    removeBtn?.classList.add("hidden");
  }
}

function openEditProfileModal() {
  if (!currentUser) return;
  $("settings-modal")?.classList.add("hidden");
  editProfilePendingFile = null;
  editProfileRemoveAvatar = false;

  const nick =
    (myProfileData?.nickname || "").trim() ||
    (currentUser.email || "Player").split("@")[0];
  const bio = (myProfileData?.bio || "").trim();
  const avatarUrl = (myProfileData?.avatar_url || "").trim();

  if ($("edit-prof-nickname")) $("edit-prof-nickname").value = nick;
  if ($("edit-prof-bio")) $("edit-prof-bio").value = bio;
  if ($("edit-prof-avatar-file")) $("edit-prof-avatar-file").value = "";
  setStatus($("edit-prof-status"), "");
  renderEditProfileAvatarPreview(avatarUrl, nick);

  $("edit-profile-modal")?.classList.remove("hidden");
}

function closeEditProfileModal() {
  $("edit-profile-modal")?.classList.add("hidden");
  editProfilePendingFile = null;
  editProfileRemoveAvatar = false;
}

$("btn-open-edit-profile")?.addEventListener("click", openEditProfileModal);
$("btn-close-edit-profile")?.addEventListener("click", closeEditProfileModal);
$("btn-cancel-edit-profile")?.addEventListener("click", closeEditProfileModal);

$("edit-profile-modal")?.addEventListener("click", (e) => {
  if (e.target === $("edit-profile-modal")) closeEditProfileModal();
});

$("btn-edit-prof-upload")?.addEventListener("click", () => {
  $("edit-prof-avatar-file")?.click();
});

$("edit-prof-avatar-file")?.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    setStatus($("edit-prof-status"), "Image must be smaller than 5 MB.", "err");
    e.target.value = "";
    return;
  }
  setStatus($("edit-prof-status"), "");
  editProfilePendingFile = file;
  editProfileRemoveAvatar = false;
  const localUrl = URL.createObjectURL(file);
  renderEditProfileAvatarPreview(localUrl, $("edit-prof-nickname")?.value || "P");
});

$("btn-edit-prof-remove-avatar")?.addEventListener("click", () => {
  editProfilePendingFile = null;
  editProfileRemoveAvatar = true;
  if ($("edit-prof-avatar-file")) $("edit-prof-avatar-file").value = "";
  renderEditProfileAvatarPreview("", $("edit-prof-nickname")?.value || "P");
});

$("btn-save-edit-profile")?.addEventListener("click", async () => {
  if (!currentUser) return;
  const nick = ($("edit-prof-nickname")?.value || "").trim();
  const bio = ($("edit-prof-bio")?.value || "").trim();
  const statusEl = $("edit-prof-status");
  const saveBtn = $("btn-save-edit-profile");

  if (!nick) {
    setStatus(statusEl, "Nickname cannot be empty.", "err");
    return;
  }

  if (saveBtn) saveBtn.disabled = true;
  setStatus(statusEl, "Saving profile...");

  try {
    let avatarUrl = (myProfileData?.avatar_url || "").trim() || null;

    if (editProfileRemoveAvatar) {
      avatarUrl = null;
    } else if (editProfilePendingFile) {
      const ext = (editProfilePendingFile.name.split(".").pop() || "jpg")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "") || "jpg";
      const filePath = `${currentUser.id}/avatar_${Date.now()}.${ext}`;

      const { error: upErr } = await sb.storage
        .from("avatars")
        .upload(filePath, editProfilePendingFile, {
          upsert: true,
          contentType: editProfilePendingFile.type || "image/jpeg",
        });

      if (upErr) throw new Error(upErr.message || "Avatar upload failed.");

      const { data: pubData } = sb.storage.from("avatars").getPublicUrl(filePath);
      avatarUrl = pubData?.publicUrl || avatarUrl;
    }

    const { error } = await sb
      .from("profiles")
      .update({
        nickname: nick,
        bio: bio,
        avatar_url: avatarUrl,
      })
      .eq("id", currentUser.id);

    if (error) throw new Error(error.message || "Failed to update profile.");

    closeEditProfileModal();
    await loadProfile();
  } catch (err) {
    setStatus(statusEl, err.message || "Error saving profile.", "err");
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
});

// ---- SHOWCASE CARD PICKER MODAL ----
let showcaseEditSlotIndex = 0;
let showcaseSearchCards = [];
let showcasePrintings = [];
let showcaseSelectedCard = null;

function syncShowcasePickerPreview() {
  const imgUrl = getShowcaseCardImg(showcaseSelectedCard);
  const isFoil = $("showcase-finish-select")?.value === "foil";

  if ($("showcase-preview-img")) $("showcase-preview-img").src = imgUrl;
  if ($("showcase-card-name")) {
    $("showcase-card-name").textContent = showcaseSelectedCard?.name || "Card";
  }
  $("showcase-preview-wrap")?.classList.toggle("is-foil", isFoil);
  $("showcase-preview-foil-badge")?.classList.toggle("hidden", !isFoil);
}

async function loadShowcasePrintings(cardObj, preferredScryfallId = "") {
  const sel = $("showcase-edition-select");
  if (!sel || !cardObj?.name) return;

  sel.innerHTML = `<option value="">Loading printings...</option>`;
  showcasePrintings = [];

  try {
    const uri =
      cardObj.prints_search_uri ||
      `https://api.scryfall.com/cards/search?order=released&q=${encodeURIComponent(
        `!"${cardObj.name}"`
      )}&unique=prints`;
    const res = await fetch(uri);
    const json = await res.json();
    const list = (json.data || []).filter((p) => Boolean(getShowcaseCardImg(p)));

    if (!list.length) {
      sel.innerHTML = `<option value="">Default printing</option>`;
      return;
    }

    showcasePrintings = list;
    let selectedIdx = 0;
    if (preferredScryfallId) {
      const found = list.findIndex((p) => p.id === preferredScryfallId);
      if (found >= 0) selectedIdx = found;
    }

    sel.innerHTML = list
      .map((p, idx) => {
        const label = `${(p.set || "").toUpperCase()} #${p.collector_number || ""} — ${p.set_name || ""}`;
        return `<option value="${idx}" ${idx === selectedIdx ? "selected" : ""}>${escapeHtml(label)}</option>`;
      })
      .join("");

    showcaseSelectedCard = list[selectedIdx];
    syncShowcasePickerPreview();
  } catch (_err) {
    sel.innerHTML = `<option value="">Current printing</option>`;
  }
}

window.openShowcasePicker = async function (slotIdx) {
  showcaseEditSlotIndex = slotIdx;
  showcaseSearchCards = [];
  showcasePrintings = [];
  showcaseSelectedCard = null;

  const existing = myProfileShowcase[slotIdx] || null;
  if ($("showcase-picker-title")) {
    $("showcase-picker-title").textContent = `Showcase Slot #${slotIdx + 1}`;
  }
  setStatus($("showcase-picker-status"), "");
  if ($("showcase-search-results")) $("showcase-search-results").innerHTML = "";
  if ($("showcase-search-input")) $("showcase-search-input").value = "";
  $("btn-showcase-remove-slot")?.classList.toggle("hidden", !existing);

  if (existing) {
    showcaseSelectedCard = { ...existing };
    if ($("showcase-finish-select")) {
      $("showcase-finish-select").value = existing.foil ? "foil" : "nonfoil";
    }
    $("showcase-search-step")?.classList.add("hidden");
    $("showcase-card-picker")?.classList.remove("hidden");
    syncShowcasePickerPreview();
    $("showcase-picker-modal")?.classList.remove("hidden");
    await loadShowcasePrintings(existing, existing.scryfall_id || "");
  } else {
    $("showcase-card-picker")?.classList.add("hidden");
    $("showcase-search-step")?.classList.remove("hidden");
    $("showcase-picker-modal")?.classList.remove("hidden");
    setTimeout(() => $("showcase-search-input")?.focus(), 80);
  }
};

function closeShowcasePicker() {
  $("showcase-picker-modal")?.classList.add("hidden");
}

$("btn-close-showcase-picker")?.addEventListener("click", closeShowcasePicker);
$("showcase-picker-modal")?.addEventListener("click", (e) => {
  if (e.target === $("showcase-picker-modal")) closeShowcasePicker();
});

async function runShowcaseCardSearch() {
  const q = ($("showcase-search-input")?.value || "").trim();
  const statusEl = $("showcase-picker-status");
  const gridEl = $("showcase-search-results");
  if (!q || !gridEl) return;

  setStatus(statusEl, "Searching Scryfall...");
  gridEl.innerHTML = "";

  try {
    const res = await fetch(
      `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=cards`
    );
    const json = await res.json();
    const cards = (json.data || []).filter((c) => Boolean(getShowcaseCardImg(c))).slice(0, 24);
    showcaseSearchCards = cards;

    if (!cards.length) {
      setStatus(statusEl, "No cards found.", "err");
      return;
    }

    setStatus(statusEl, "");
    gridEl.innerHTML = cards
      .map((c, idx) => {
        const img = getShowcaseCardImg(c);
        return `
          <div class="deck-search-tile">
            <img src="${escapeHtml(img)}" alt="${escapeHtml(c.name || "Card")}" class="deck-search-tile-img" loading="lazy" />
            <div class="deck-search-tile-name">${escapeHtml(c.name || "")}</div>
            <button type="button" class="deck-add-btn" onclick="selectShowcaseSearchCard(${idx})">Select</button>
          </div>
        `;
      })
      .join("");
  } catch (_err) {
    setStatus(statusEl, "Error searching Scryfall.", "err");
  }
}

window.selectShowcaseSearchCard = async function (idx) {
  const card = showcaseSearchCards[idx];
  if (!card) return;

  showcaseSelectedCard = card;
  if ($("showcase-finish-select")) $("showcase-finish-select").value = "nonfoil";
  $("showcase-search-step")?.classList.add("hidden");
  $("showcase-card-picker")?.classList.remove("hidden");
  setStatus($("showcase-picker-status"), "");
  syncShowcasePickerPreview();
  await loadShowcasePrintings(card, card.id || "");
};

$("btn-showcase-search")?.addEventListener("click", runShowcaseCardSearch);
$("showcase-search-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    runShowcaseCardSearch();
  }
});

$("showcase-edition-select")?.addEventListener("change", (e) => {
  const idx = parseInt(e.target.value, 10);
  if (!Number.isNaN(idx) && showcasePrintings[idx]) {
    showcaseSelectedCard = showcasePrintings[idx];
    syncShowcasePickerPreview();
  }
});

$("showcase-finish-select")?.addEventListener("change", syncShowcasePickerPreview);

$("btn-showcase-picker-back")?.addEventListener("click", () => {
  $("showcase-card-picker")?.classList.add("hidden");
  $("showcase-search-step")?.classList.remove("hidden");
  setStatus($("showcase-picker-status"), "");
  setTimeout(() => $("showcase-search-input")?.focus(), 60);
});

async function persistShowcaseCards(nextCards) {
  const clean = (nextCards || []).filter(Boolean).slice(0, 4);
  const { error } = await sb
    .from("profiles")
    .update({ favorite_cards: clean })
    .eq("id", currentUser.id);
  if (error) throw new Error(error.message || "Failed to save showcase.");
  myProfileShowcase = clean;
  if (myProfileData) myProfileData.favorite_cards = clean;
  renderMyProfileCardsGrid();
}

$("btn-showcase-picker-save")?.addEventListener("click", async () => {
  if (!currentUser || !showcaseSelectedCard) return;
  const saveBtn = $("btn-showcase-picker-save");
  const statusEl = $("showcase-picker-status");
  if (saveBtn) saveBtn.disabled = true;
  setStatus(statusEl, "Saving...");

  try {
    const imgUrl = getShowcaseCardImg(showcaseSelectedCard);
    const isFoil = $("showcase-finish-select")?.value === "foil";
    const entry = {
      scryfall_id: showcaseSelectedCard.id || showcaseSelectedCard.scryfall_id || "",
      name: showcaseSelectedCard.name || "Card",
      set_code: (showcaseSelectedCard.set || showcaseSelectedCard.set_code || "").toUpperCase(),
      set_name: showcaseSelectedCard.set_name || "",
      collector_number: showcaseSelectedCard.collector_number || "",
      image_url: imgUrl,
      card_image_url: imgUrl,
      foil: isFoil,
    };

    const next = [...myProfileShowcase];
    if (showcaseEditSlotIndex < next.length) {
      next[showcaseEditSlotIndex] = entry;
    } else {
      next.push(entry);
    }

    await persistShowcaseCards(next);
    closeShowcasePicker();
  } catch (err) {
    setStatus(statusEl, err.message || "Error saving showcase.", "err");
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
});

$("btn-showcase-remove-slot")?.addEventListener("click", async () => {
  if (!currentUser) return;
  const btn = $("btn-showcase-remove-slot");
  const statusEl = $("showcase-picker-status");
  if (btn) btn.disabled = true;
  setStatus(statusEl, "Removing...");

  try {
    const next = [...myProfileShowcase];
    if (showcaseEditSlotIndex >= 0 && showcaseEditSlotIndex < next.length) {
      next.splice(showcaseEditSlotIndex, 1);
    }
    await persistShowcaseCards(next);
    closeShowcasePicker();
  } catch (err) {
    setStatus(statusEl, err.message || "Error removing card.", "err");
  } finally {
    if (btn) btn.disabled = false;
  }
});

// ---- DECKS KPI SHORTCUT (GO TO DECKS TAB) ----
$("kpi-decks-card")?.addEventListener("click", () => {
  const decksBtn = document.querySelector('.nav-btn[data-tab="tab-decks"]');
  if (decksBtn) decksBtn.click();
});

// ---- NOTIFICATIONS CENTER & PROFILE DOT ----
let cachedNotifFriends = [];
let cachedNotifGroups = [];

async function refreshNotifications() {
  if (!currentUser) return;
  const uid = currentUser.id;

  const [{ data: fRows }, { data: gRows }] = await Promise.all([
    sb
      .from("friendships")
      .select("id, requester_id, created_at")
      .eq("addressee_id", uid)
      .eq("status", "pending"),
    sb
      .from("group_invitations")
      .select("id, group_id, inviter_id, created_at")
      .eq("invitee_id", uid)
      .eq("status", "pending"),
  ]);

  const rawFriends = fRows || [];
  const rawGroups = gRows || [];

  const profileIds = new Set();
  rawFriends.forEach((r) => r.requester_id && profileIds.add(r.requester_id));
  rawGroups.forEach((r) => r.inviter_id && profileIds.add(r.inviter_id));
  const groupIds = Array.from(new Set(rawGroups.map((r) => r.group_id).filter(Boolean)));

  const [{ data: profs }, { data: grps }] = await Promise.all([
    profileIds.size
      ? sb.from("profiles").select("id, nickname").in("id", Array.from(profileIds))
      : Promise.resolve({ data: [] }),
    groupIds.length
      ? sb.from("groups").select("id, name").in("id", groupIds)
      : Promise.resolve({ data: [] }),
  ]);

  const pMap = Object.fromEntries(
    (profs || []).map((p) => [p.id, (p.nickname || "").trim() || String(p.id).slice(0, 6)])
  );
  const gMap = Object.fromEntries((grps || []).map((g) => [g.id, g.name || "Group"]));

  cachedNotifFriends = rawFriends.map((r) => ({
    ...r,
    requester_name: pMap[r.requester_id] || "Player",
  }));

  cachedNotifGroups = rawGroups.map((inv) => ({
    ...inv,
    group_name: gMap[inv.group_id] || "Group",
    inviter_name: pMap[inv.inviter_id] || "Player",
  }));

  const total = cachedNotifFriends.length + cachedNotifGroups.length;
  const badge = $("notif-bell-badge");
  if (badge) {
    badge.textContent = total > 9 ? "9+" : String(total);
    badge.classList.toggle("hidden", total === 0);
  }
  $("nav-profile-dot")?.classList.toggle("hidden", total === 0);

  if (!$("notifications-modal")?.classList.contains("hidden")) {
    renderNotificationsModal();
  }
}

function renderNotificationsModal() {
  const body = $("notifications-modal-body");
  if (!body) return;

  if (!cachedNotifFriends.length && !cachedNotifGroups.length) {
    body.innerHTML = `<p class="muted" style="margin:0;">No new notifications.</p>`;
    return;
  }

  let html = "";

  if (cachedNotifFriends.length) {
    html += `<div class="notif-section-title">Friend Requests (${cachedNotifFriends.length})</div>`;
    html += cachedNotifFriends
      .map(
        (req) => `
        <div class="group-invite-row">
          <div style="min-width:0;">
            <div class="lb-name">${escapeHtml(req.requester_name)}</div>
            <div class="lb-sub">Wants to be your friend</div>
          </div>
          <div class="group-invite-actions">
            <button type="button" class="group-invite-btn accept" onclick="handleNotifFriend('${escapeHtml(req.id)}', true)">Accept</button>
            <button type="button" class="group-invite-btn decline" onclick="handleNotifFriend('${escapeHtml(req.id)}', false)">Decline</button>
          </div>
        </div>`
      )
      .join("");
  }

  if (cachedNotifGroups.length) {
    html += `<div class="notif-section-title">Group Invitations (${cachedNotifGroups.length})</div>`;
    html += cachedNotifGroups
      .map(
        (inv) => `
        <div class="group-invite-row">
          <div style="min-width:0;">
            <div class="lb-name">${escapeHtml(inv.group_name)}</div>
            <div class="lb-sub">Invited by ${escapeHtml(inv.inviter_name)}</div>
          </div>
          <div class="group-invite-actions">
            <button type="button" class="group-invite-btn accept" onclick="handleNotifGroup('${escapeHtml(inv.id)}', true)">Accept</button>
            <button type="button" class="group-invite-btn decline" onclick="handleNotifGroup('${escapeHtml(inv.id)}', false)">Decline</button>
          </div>
        </div>`
      )
      .join("");
  }

  body.innerHTML = html;
}

window.handleNotifFriend = async function (friendshipId, accept) {
  await respondFriendRequest(friendshipId, accept);
  await refreshNotifications();
};

window.handleNotifGroup = async function (inviteId, accept) {
  await respondGroupInvite(inviteId, accept);
  await refreshNotifications();
};

$("btn-open-notifs")?.addEventListener("click", async () => {
  $("notifications-modal")?.classList.remove("hidden");
  $("notifications-modal-body").innerHTML = `<p class="muted" style="margin:0;">Loading notifications...</p>`;
  await refreshNotifications();
  renderNotificationsModal();
});

$("btn-close-notifs")?.addEventListener("click", () => {
  $("notifications-modal")?.classList.add("hidden");
});

$("notifications-modal")?.addEventListener("click", (e) => {
  if (e.target === $("notifications-modal")) {
    $("notifications-modal")?.classList.add("hidden");
  }
});

// ---- FRIENDS LIST MODAL (CLICK ON FRIENDS KPI) ----
async function openFriendsListModal() {
  const modal = $("friends-list-modal");
  const listEl = $("friends-modal-list");
  if (!modal || !listEl || !currentUser) return;

  modal.classList.remove("hidden");
  listEl.innerHTML = `<p class="muted" style="margin:0;">Loading friends...</p>`;

  const ids = Array.isArray(window._myAcceptedFriendIds) ? window._myAcceptedFriendIds : [];
  if ($("friends-modal-title")) {
    $("friends-modal-title").textContent = `My Friends (${ids.length})`;
  }

  if (!ids.length) {
    listEl.innerHTML = `<p class="muted" style="margin:0;">You don't have any connected friends yet.</p>`;
    return;
  }

  const { data: profs } = await sb
    .from("profiles")
    .select("id, nickname, avatar_url")
    .in("id", ids);

  const sorted = (profs || [])
    .map((p) => ({
      id: p.id,
      nickname: (p.nickname || "").trim() || String(p.id).slice(0, 6),
      avatar_url: (p.avatar_url || "").trim(),
    }))
    .sort((a, b) => a.nickname.localeCompare(b.nickname));

  listEl.innerHTML = sorted
    .map((fr) => {
      const avatarHtml = fr.avatar_url
        ? `<span class="mini-avatar"><img src="${escapeHtml(fr.avatar_url)}" alt="" /></span>`
        : `<span class="mini-avatar">${escapeHtml(fr.nickname.slice(0, 1).toUpperCase())}</span>`;
      return `
        <div class="friend-modal-row" style="cursor:pointer;" onclick="openFriendPublicProfile('${escapeHtml(fr.id)}')">
          <div class="friend-modal-left">
            ${avatarHtml}
            <div class="lb-name">${escapeHtml(fr.nickname)}</div>
          </div>
          <span class="deck-banner-arrow">›</span>
        </div>
      `;
    })
    .join("");
}

window.openFriendPublicProfile = function (friendId) {
  $("friends-list-modal")?.classList.add("hidden");
  const searchBtn = document.querySelector('.nav-btn[data-tab="tab-search"]');
  if (searchBtn) searchBtn.click();
  if (typeof openPublicProfile === "function") {
    openPublicProfile(friendId);
  }
};

$("kpi-friends-card")?.addEventListener("click", openFriendsListModal);

$("btn-close-friends-modal")?.addEventListener("click", () => {
  $("friends-list-modal")?.classList.add("hidden");
});

$("friends-list-modal")?.addEventListener("click", (e) => {
  if (e.target === $("friends-list-modal")) {
    $("friends-list-modal")?.classList.add("hidden");
  }
});
