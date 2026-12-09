// ---- PROFILE PAGE (ENGLISH + SHOWCASE / WISHLIST TABS) ----
let myProfileShowcase = [];
let myProfileWishlist = [];
let myProfileCardsTab = "showcase";

function renderMyProfileCardsGrid() {
  const flexGrid = $("profile-flex-grid");
  if (myProfileCardsTab === "wishlist") {
    renderCardGridInto(flexGrid, myProfileWishlist, "No cards in your wishlist yet.");
  } else {
    renderCardGridInto(
      flexGrid,
      myProfileShowcase.slice(0, 4),
      "No showcase cards yet (you can add them from the desktop app)."
    );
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
    ? profile.favorite_cards.filter((c) => c && (c.name || c.image_url || c.card_image_url))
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
