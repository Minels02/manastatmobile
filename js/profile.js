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
