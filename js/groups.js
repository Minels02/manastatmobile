// ---- GROUPS PAGE (CLEAN BANNERS + CALENDAR + LOG MATCH & ADD DECK MODALS) ----
let groupInvitations = [];
let groupMatchesData = { matches: [], players: [] };
let groupProfilesMap = {};
let groupFormatFilter = "ALL";
let groupPodsFilter = "ALL";
let groupCalYear = new Date().getFullYear();
let groupCalMonth = new Date().getMonth();
let groupCalSelectedDay = new Date().toISOString().slice(0, 10);
let groupCalInitializedFor = null;

// Group settings modal state
let grpSetBannerUrl = "";
let grpSetPendingBlob = null;
let grpSetOffsetY = 0.5;
let grpSetDragging = false;
let grpSetDragStartY = 0;
let grpSetDragStartOffset = 0.5;

function getGroupWinrateColor(wr) {
  if (wr >= 55) return "#4ade80";
  if (wr >= 40) return "#60a5fa";
  return "#f59e0b";
}

function getTodayIsoLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

let groupToastTimer = null;
function showGroupToast(msg) {
  let el = document.getElementById("group-bottom-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "group-bottom-toast";
    el.className = "bottom-toast hidden";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(groupToastTimer);
  groupToastTimer = setTimeout(() => el.classList.add("hidden"), 3500);
}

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

// Open player's profile from Player Leaderboard or Members list
window.openGroupPlayerProfile = function (targetUid) {
  if (!targetUid) return;
  if (String(targetUid) === String(currentUser?.id || "")) {
    const profBtn = document.querySelector('.nav-btn[data-tab="tab-profile"]');
    if (profBtn) profBtn.click();
    return;
  }
  const searchBtn = document.querySelector('.nav-btn[data-tab="tab-search"]');
  if (searchBtn) searchBtn.click();
  if (typeof openPublicProfile === "function") {
    openPublicProfile(targetUid);
  }
};

async function compressGroupBannerFile(file, maxWidth = 1400, quality = 0.86) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read file"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file"));
      img.onload = () => {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob(
          (blob) => {
            const dataUrl = canvas.toDataURL("image/jpeg", quality);
            resolve({ blob, dataUrl });
          },
          "image/jpeg",
          quality
        );
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// ---- INVITATIONS ----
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
  const grpName = inv?.group_name || "group";

  setStatus($("group-list-status"), accept ? "Joining group..." : "Declining invitation...");

  if (accept) {
    const { error } = await sb.rpc("accept_group_invitation", {
      p_invitation_id: inviteId,
    });
    if (error) {
      setStatus($("group-list-status"), error.message, "err");
      alert(`Error joining group: ${error.message}`);
      return;
    }
  } else {
    const { error } = await sb
      .from("group_invitations")
      .update({ status: "declined" })
      .eq("id", inviteId);
    if (error) {
      setStatus($("group-list-status"), error.message, "err");
      return;
    }
  }

  setStatus(
    $("group-list-status"),
    accept ? `Joined ${grpName}!` : "Invitation declined.",
    "ok"
  );
  await loadGroups();
  if (typeof refreshNotifications === "function") await refreshNotifications();
};

// ---- GROUPS LIST ----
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
    sb.from("groups").select("*").in("id", groupIds).order("name", { ascending: true }),
    sb.from("group_members").select("group_id, user_id").in("group_id", groupIds),
    sb.from("matches").select("group_id, played_on, created_at").in("group_id", groupIds),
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
    const dt = String(mt.played_on || mt.created_at || "").slice(0, 10);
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

// ---- GROUP HERO BANNER RENDER ----
function applyGroupHeroAppearance(grp) {
  if (!grp) return;
  if ($("group-detail-title")) $("group-detail-title").textContent = grp.name || "Group";
  const imgEl = $("group-hero-bg-img");
  const ovEl = $("group-hero-overlay");
  const url = String(grp.banner_url || "").trim();
  const offsetY =
    grp.banner_offset_y !== null && grp.banner_offset_y !== undefined && !Number.isNaN(Number(grp.banner_offset_y))
      ? Number(grp.banner_offset_y)
      : 0.5;
  const posPct = Math.round(offsetY * 100);

  if (imgEl) {
    if (url) {
      imgEl.src = url;
      imgEl.style.objectPosition = `center ${posPct}%`;
      imgEl.classList.remove("hidden");
    } else {
      imgEl.src = "";
      imgEl.classList.add("hidden");
    }
  }
  if (ovEl) ovEl.classList.toggle("has-img", Boolean(url));
}

// ---- GROUP SETTINGS MODAL (NAME + CUSTOM BANNER & BAND CROP) ----
function renderGroupSettingsPreview() {
  const hasImg = Boolean(grpSetBannerUrl);
  $("grp-set-empty-drop")?.classList.toggle("hidden", hasImg);
  $("grp-set-crop-section")?.classList.toggle("hidden", !hasImg);
  $("btn-grp-set-remove")?.classList.toggle("hidden", !hasImg);
  if ($("btn-grp-set-upload")) {
    $("btn-grp-set-upload").textContent = hasImg ? "Change Image" : "Upload Image";
  }

  const posPct = Math.round(grpSetOffsetY * 100);
  if ($("grp-set-crop-img")) {
    $("grp-set-crop-img").src = grpSetBannerUrl || "";
    $("grp-set-crop-img").style.objectPosition = `center ${posPct}%`;
  }
  if ($("grp-set-offset-range")) $("grp-set-offset-range").value = String(posPct);
  if ($("grp-set-offset-val")) $("grp-set-offset-val").textContent = `${posPct}%`;
  if ($("grp-set-crop-sample-name")) {
    $("grp-set-crop-sample-name").textContent = ($("grp-set-name")?.value || "").trim() || "Group";
  }
}

$("btn-edit-group-title")?.addEventListener("click", () => {
  const grp = myGroups.find((g) => String(g.id) === String(selectedGroupId));
  if (!grp) return;
  const isOwner = String(grp.owner_id || "") === String(currentUser?.id || "");

  if ($("grp-set-name")) {
    $("grp-set-name").value = grp.name || "";
    $("grp-set-name").disabled = !isOwner;
  }
  $("grp-set-name-hint")?.classList.toggle("hidden", isOwner);

  grpSetBannerUrl = String(grp.banner_url || "").trim();
  grpSetPendingBlob = null;
  grpSetOffsetY =
    grp.banner_offset_y !== null && grp.banner_offset_y !== undefined && !Number.isNaN(Number(grp.banner_offset_y))
      ? Number(grp.banner_offset_y)
      : 0.5;
  setStatus($("grp-set-status"), "");
  renderGroupSettingsPreview();
  $("group-settings-modal")?.classList.remove("hidden");
});

$("grp-set-name")?.addEventListener("input", () => {
  if ($("grp-set-crop-sample-name")) {
    $("grp-set-crop-sample-name").textContent = ($("grp-set-name")?.value || "").trim() || "Group";
  }
});

$("btn-grp-set-upload")?.addEventListener("click", () => $("grp-set-banner-file")?.click());
$("grp-set-empty-drop")?.addEventListener("click", () => $("grp-set-banner-file")?.click());

$("grp-set-banner-file")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    setStatus($("grp-set-status"), "Processing image...");
    const { blob, dataUrl } = await compressGroupBannerFile(file);
    grpSetPendingBlob = blob;
    grpSetBannerUrl = dataUrl;
    grpSetOffsetY = 0.5;
    setStatus($("grp-set-status"), "");
    renderGroupSettingsPreview();
  } catch (err) {
    setStatus($("grp-set-status"), `Image error: ${err.message}`, "err");
  }
});

$("btn-grp-set-remove")?.addEventListener("click", () => {
  grpSetBannerUrl = "";
  grpSetPendingBlob = null;
  renderGroupSettingsPreview();
});

$("grp-set-offset-range")?.addEventListener("input", (e) => {
  grpSetOffsetY = Math.max(0, Math.min(1, Number(e.target.value) / 100));
  renderGroupSettingsPreview();
});

const cropWrapEl = $("grp-set-crop-wrap");
if (cropWrapEl) {
  cropWrapEl.addEventListener("pointerdown", (e) => {
    if (!grpSetBannerUrl) return;
    cropWrapEl.setPointerCapture(e.pointerId);
    grpSetDragging = true;
    grpSetDragStartY = e.clientY;
    grpSetDragStartOffset = grpSetOffsetY;
  });
  cropWrapEl.addEventListener("pointermove", (e) => {
    if (!grpSetDragging) return;
    const deltaY = e.clientY - grpSetDragStartY;
    grpSetOffsetY = Math.max(0, Math.min(1, grpSetDragStartOffset - deltaY / 140));
    renderGroupSettingsPreview();
  });
  const endDrag = () => { grpSetDragging = false; };
  cropWrapEl.addEventListener("pointerup", endDrag);
  cropWrapEl.addEventListener("pointercancel", endDrag);
}

function closeGroupSettingsModal() {
  $("group-settings-modal")?.classList.add("hidden");
}
$("btn-grp-set-close")?.addEventListener("click", closeGroupSettingsModal);
$("btn-grp-set-cancel")?.addEventListener("click", closeGroupSettingsModal);

$("btn-grp-set-save")?.addEventListener("click", async () => {
  const grp = myGroups.find((g) => String(g.id) === String(selectedGroupId));
  if (!grp) return;

  const isOwner = String(grp.owner_id || "") === String(currentUser?.id || "");
  const cleanName = ($("grp-set-name")?.value || "").trim() || grp.name;
  const saveBtn = $("btn-grp-set-save");
  if (saveBtn) saveBtn.disabled = true;
  setStatus($("grp-set-status"), "Saving changes...");

  try {
    let finalUrl = grpSetBannerUrl || null;
    if (grpSetPendingBlob && finalUrl) {
      const path = `${grp.id}/banner_${Date.now()}.jpg`;
      const { error: upErr } = await sb.storage
        .from("group-banners")
        .upload(path, grpSetPendingBlob, { contentType: "image/jpeg", upsert: true });
      if (!upErr) {
        const { data: pubData } = sb.storage.from("group-banners").getPublicUrl(path);
        if (pubData?.publicUrl) finalUrl = pubData.publicUrl;
      }
    }

    const offsetRounded = Number(grpSetOffsetY.toFixed(3));
    const { error: rpcErr } = await sb.rpc("update_group_appearance", {
      p_group_id: grp.id,
      p_name: isOwner ? cleanName : null,
      p_banner_url: finalUrl,
      p_banner_offset_y: offsetRounded,
    });

    if (rpcErr) {
      const payload = { banner_url: finalUrl, banner_offset_y: offsetRounded };
      if (isOwner) payload.name = cleanName;
      const { error: updErr } = await sb.from("groups").update(payload).eq("id", grp.id);
      if (updErr) {
        setStatus($("grp-set-status"), updErr.message, "err");
        return;
      }
    }

    if (isOwner) grp.name = cleanName;
    grp.banner_url = finalUrl;
    grp.banner_offset_y = offsetRounded;
    applyGroupHeroAppearance(grp);
    renderGroupsList();
    closeGroupSettingsModal();
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
});

// ---- GROUP DETAIL ----
window.openGroupDetail = async function (groupId) {
  const grp = myGroups.find((g) => String(g.id) === String(groupId));
  if (!grp) return;

  selectedGroupId = grp.id;
  groupFormatFilter = "ALL";
  groupPodsFilter = "ALL";
  groupCalInitializedFor = null;
  if ($("group-format-filter")) $("group-format-filter").value = "ALL";
  if ($("group-pods-filter")) $("group-pods-filter").value = "ALL";

  const isOwner = String(grp.owner_id || "") === String(currentUser?.id || "");
  $("group-detail-role").textContent = isOwner ? "Owner" : "Member";
  applyGroupHeroAppearance(grp);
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

// Filters listeners
$("group-format-filter")?.addEventListener("change", (e) => {
  groupFormatFilter = e.target.value || "ALL";
  recomputeAndRenderGroupViews();
});

$("group-pods-filter")?.addEventListener("change", (e) => {
  groupPodsFilter = e.target.value || "ALL";
  renderGroupMatchesCalendar();
});

async function loadGroupDetails(groupId) {
  if (!groupId) return;

  const [
    { data: gRow },
    { data: members },
    { data: decks },
    { data: matches },
    rpcMetaRes,
  ] = await Promise.all([
    sb.from("groups").select("*").eq("id", groupId).single(),
    sb.from("group_members").select("user_id, role").eq("group_id", groupId),
    sb.from("group_decks").select("*").eq("group_id", groupId).order("name", { ascending: true }),
    sb.from("matches").select("*").eq("group_id", groupId).order("created_at", { ascending: false }).limit(300),
    sb.rpc("get_group_linked_decks_meta", { p_group_id: groupId }),
  ]);

  const grp = myGroups.find((g) => String(g.id) === String(groupId));
  if (grp && gRow) {
    Object.assign(grp, gRow);
    applyGroupHeroAppearance(grp);
  }

  const metaByGroupDeckId = new Map();
  if (!rpcMetaRes.error && Array.isArray(rpcMetaRes.data)) {
    for (const row of rpcMetaRes.data) {
      metaByGroupDeckId.set(row.group_deck_id, row);
    }
  }

  groupDecks = (decks || []).map((d) => {
    const meta = metaByGroupDeckId.get(d.id);
    const rawFmt = String(d.format || meta?.format || "").trim();
    const rawOff = d.bg_offset_y ?? meta?.bg_offset_y;
    return {
      ...d,
      resolvedFormat: rawFmt || "Unspecified",
      bg_image_url: d.bg_image_url || meta?.bg_image_url || "",
      bg_offset_y:
        rawOff !== null && rawOff !== undefined && !Number.isNaN(Number(rawOff))
          ? Number(rawOff)
          : 0.5,
    };
  });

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

  const allUserIds = Array.from(
    new Set(
      [
        ...(members || []).map((m) => m.user_id),
        ...matchPlayers.map((p) => p.user_id),
        ...groupDecks.map((d) => d.owner_id || d.user_id),
      ].filter(Boolean)
    )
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
  const ownerId = String(gRow?.owner_id || grp?.owner_id || "");
  groupMembers = memberIds
    .map((uid) => ({
      user_id: uid,
      name: groupProfilesMap[uid]?.name || uid.slice(0, 6),
      avatar_url: groupProfilesMap[uid]?.avatar_url || "",
      isOwner: String(uid) === ownerId,
    }))
    .sort((a, b) => (a.isOwner !== b.isOwner ? (a.isOwner ? -1 : 1) : a.name.localeCompare(b.name)));

  const decksMap = new Map(groupDecks.map((d) => [d.id, d]));
  const playersByMatch = new Map();
  for (const mp of matchPlayers) {
    if (!playersByMatch.has(mp.match_id)) playersByMatch.set(mp.match_id, []);
    const dk = decksMap.get(mp.group_deck_id);
    playersByMatch.get(mp.match_id).push({
      ...mp,
      deckName: dk?.name || "Deck",
      deckFormat: dk?.resolvedFormat || "Unspecified",
    });
  }

  const enrichedMatches = matchRows
    .map((m) => {
      const pls = (playersByMatch.get(m.id) || []).sort((a, b) => (a.seat || 99) - (b.seat || 99));
      let resolvedFormat = String(m.format || "").trim();
      if (!resolvedFormat) {
        const counts = new Map();
        for (const pl of pls) {
          if (pl.deckFormat && pl.deckFormat !== "Unspecified") {
            counts.set(pl.deckFormat, (counts.get(pl.deckFormat) || 0) + 1);
          }
        }
        resolvedFormat =
          counts.size > 0
            ? Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0][0]
            : "Unspecified";
      }
      return {
        ...m,
        dateIso: m.played_on || m.created_at || "",
        resolvedFormat,
        players: pls,
      };
    })
    .sort((a, b) => new Date(b.dateIso || 0) - new Date(a.dateIso || 0));

  groupMatchesData = { matches: enrichedMatches, players: matchPlayers };

  // Populate format dropdown in topbar
  const fmtSet = new Set();
  for (const m of enrichedMatches) {
    if (m.resolvedFormat) fmtSet.add(m.resolvedFormat);
  }
  const formats = Array.from(fmtSet).sort((a, b) => {
    if (a === "Unspecified") return 1;
    if (b === "Unspecified") return -1;
    return a.localeCompare(b);
  });
  const fmtSel = $("group-format-filter");
  if (fmtSel) {
    if (groupFormatFilter !== "ALL" && !fmtSet.has(groupFormatFilter)) {
      groupFormatFilter = "ALL";
    }
    fmtSel.innerHTML =
      `<option value="ALL">All Formats</option>` +
      formats.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join("");
    fmtSel.value = groupFormatFilter;
  }

  // Initialize calendar to latest match day ONLY when opening a group for the first time
  if (groupCalInitializedFor !== groupId) {
    groupCalInitializedFor = groupId;
    const latestDay =
      enrichedMatches.length > 0 && enrichedMatches[0].dateIso
        ? String(enrichedMatches[0].dateIso).slice(0, 10)
        : getTodayIsoLocal();
    const dt = new Date(`${latestDay}T12:00:00`);
    if (!Number.isNaN(dt.getTime())) {
      groupCalSelectedDay = latestDay;
      groupCalYear = dt.getFullYear();
      groupCalMonth = dt.getMonth();
    }
  }

  // Hero avatar stack & members subtitle
  if ($("group-avatar-stack")) {
    $("group-avatar-stack").innerHTML = groupMembers
      .slice(0, 5)
      .map((m) => renderMiniAvatarHtml(m.name, m.avatar_url))
      .join("");
  }
  if ($("group-detail-meta")) {
    $("group-detail-meta").textContent = groupMembers.map((m) => m.name).join(" • ");
  }

  if (grp) {
    grp.members_count = groupMembers.length;
    grp.matches_count = enrichedMatches.length;
  }
  if ($("btn-leave-group")) {
    $("btn-leave-group").textContent = groupMembers.length <= 1 ? "Delete" : "Leave";
  }

  recomputeAndRenderGroupViews();
  renderGroupDecksSection();
  renderGroupMembersSection();
}

function getFilteredGroupMatches() {
  const all = groupMatchesData.matches || [];
  if (groupFormatFilter === "ALL") return all;
  return all.filter((m) => m.resolvedFormat === groupFormatFilter);
}

function recomputeAndRenderGroupViews() {
  const filteredMatches = getFilteredGroupMatches();
  const decksMap = new Map(groupDecks.map((d) => [d.id, d]));

  const pMap = new Map();
  for (const m of groupMembers) {
    pMap.set(m.user_id, {
      user_id: m.user_id,
      matches: 0,
      wins: 0,
      streak: 0,
      streakLocked: false,
    });
  }

  const dMap = new Map();

  for (const match of filteredMatches) {
    for (const pl of match.players) {
      if (!pMap.has(pl.user_id)) {
        pMap.set(pl.user_id, {
          user_id: pl.user_id,
          matches: 0,
          wins: 0,
          streak: 0,
          streakLocked: false,
        });
      }
      const ps = pMap.get(pl.user_id);
      ps.matches += 1;
      if (pl.is_winner) {
        ps.wins += 1;
        if (!ps.streakLocked) ps.streak += 1;
      } else {
        ps.streakLocked = true;
      }

      if (pl.group_deck_id) {
        if (!dMap.has(pl.group_deck_id)) {
          const dk = decksMap.get(pl.group_deck_id);
          dMap.set(pl.group_deck_id, {
            deck_id: pl.group_deck_id,
            name: dk?.name || pl.deckName || "Deck",
            format: dk?.resolvedFormat || "Unspecified",
            bg_image_url: dk?.bg_image_url || "",
            bg_offset_y: dk?.bg_offset_y ?? 0.5,
            owner_id: dk?.owner_id || dk?.user_id || pl.user_id,
            matches: 0,
            wins: 0,
            streak: 0,
            streakLocked: false,
          });
        }
        const ds = dMap.get(pl.group_deck_id);
        ds.matches += 1;
        if (pl.is_winner) {
          ds.wins += 1;
          if (!ds.streakLocked) ds.streak += 1;
        } else {
          ds.streakLocked = true;
        }
      }
    }
  }

  const playerLb = Array.from(pMap.values())
    .filter((p) => groupFormatFilter === "ALL" || p.matches > 0)
    .map((p) => ({ ...p, winrate: p.matches > 0 ? (p.wins / p.matches) * 100 : 0 }))
    .sort((a, b) => (b.wins !== a.wins ? b.wins - a.wins : b.winrate - a.winrate));

  const deckLb = Array.from(dMap.values())
    .map((d) => ({ ...d, winrate: d.matches > 0 ? (d.wins / d.matches) * 100 : 0 }))
    .sort((a, b) => (b.wins !== a.wins ? b.wins - a.wins : b.winrate - a.winrate));

  // Update 4 Neutral KPIs
  const topPlayer = playerLb.find((p) => p.matches > 0);
  const topDeck = deckLb.find((d) => d.matches > 0);
  if ($("grp-kpi-matches")) $("grp-kpi-matches").textContent = String(filteredMatches.length);
  if ($("grp-kpi-members")) $("grp-kpi-members").textContent = String(groupMembers.length);
  if ($("grp-kpi-top-player")) {
    const tpName = topPlayer ? (groupProfilesMap[topPlayer.user_id]?.name || "Player") : "";
    $("grp-kpi-top-player").textContent = topPlayer ? `${tpName} (${topPlayer.winrate.toFixed(0)}%)` : "—";
  }
  if ($("grp-kpi-top-deck")) {
    $("grp-kpi-top-deck").textContent = topDeck ? `${topDeck.name} (${topDeck.wins}W)` : "—";
  }

  // Format pills on panels
  const showFmtPill = groupFormatFilter !== "ALL";
  ["grp-lb-player-fmt", "grp-lb-deck-fmt"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.textContent = groupFormatFilter;
    el.classList.toggle("hidden", !showFmtPill);
  });

  renderGroupLeaderboards(playerLb, deckLb);
  renderGroupMatchesCalendar();
}

function renderGroupLeaderboards(playerLb, deckLb) {
  const pBox = $("group-player-lb");
  if (!playerLb.length) {
    pBox.innerHTML = `<p class="muted">No matches logged for this format.</p>`;
  } else {
    pBox.innerHTML = playerLb
      .map((r, i) => {
        const prof = groupProfilesMap[r.user_id] || { name: r.user_id?.slice(0, 6) || "Player", avatar_url: "" };
        const rankCls = i === 0 ? "top1" : i === 1 ? "top2" : i === 2 ? "top3" : "";
        const tierCls = i < 3 ? `tier-${i + 1}` : "";
        const wrColor = getGroupWinrateColor(r.winrate);
        const streakHtml = r.streak >= 2 ? `<span class="grp-m-streak">🔥 ${r.streak}W</span>` : "";
        return `
          <div class="lb-row grp-m-lb-card ${tierCls}">
            <span class="lb-rank ${rankCls}">#${i + 1}</span>
            <span class="grp-m-player-tap" onclick="openGroupPlayerProfile('${escapeHtml(r.user_id)}')">
              ${renderMiniAvatarHtml(prof.name, prof.avatar_url)}
            </span>
            <div class="lb-main">
              <div class="lb-name grp-m-player-tap" onclick="openGroupPlayerProfile('${escapeHtml(r.user_id)}')">
                ${escapeHtml(prof.name)}${streakHtml}
              </div>
              <div class="lb-sub">${r.wins}W / ${r.matches}M</div>
              <div class="lb-bar-wrap"><div class="lb-bar-fill" style="width:${Math.min(100, Math.round(r.winrate))}%;background:${wrColor};"></div></div>
            </div>
            <span class="lb-wr" style="color:${wrColor};">${r.winrate.toFixed(1)}%</span>
          </div>
        `;
      })
      .join("");
  }

  const dBox = $("group-deck-lb");
  if (!deckLb.length) {
    dBox.innerHTML = `<p class="muted">No deck stats for this format.</p>`;
  } else {
    dBox.innerHTML = deckLb
      .map((r, i) => {
        const ownerName = r.owner_id ? (groupProfilesMap[r.owner_id]?.name || "") : "";
        const rankCls = i === 0 ? "top1" : i === 1 ? "top2" : i === 2 ? "top3" : "";
        const tierCls = i < 3 ? `tier-${i + 1}` : "";
        const wrColor = getGroupWinrateColor(r.winrate);
        const posY = Math.round((r.bg_offset_y ?? 0.5) * 100);
        const bgHtml = r.bg_image_url
          ? `<img src="${escapeHtml(r.bg_image_url)}" alt="" class="grp-m-deck-bg" style="object-position:center ${posY}%;" loading="lazy" /><div class="grp-m-deck-fade"></div>`
          : "";
        const fmtHtml =
          r.format && r.format !== "Unspecified"
            ? `<span class="grp-m-fmt-pill subtle">${escapeHtml(r.format)}</span>`
            : "";
        const streakHtml = r.streak >= 2 ? `<span class="grp-m-streak">🔥 ${r.streak}W</span>` : "";

        return `
          <div class="lb-row grp-m-lb-card grp-deck-lb-row ${tierCls}">
            ${bgHtml}
            <span class="lb-rank ${rankCls}" style="position:relative;z-index:1;">#${i + 1}</span>
            <div class="lb-main" style="position:relative;z-index:1;">
              <div class="grp-deck-lb-name">${escapeHtml(r.name)} ${streakHtml}</div>
              <div class="grp-deck-lb-meta">
                <span>${ownerName ? `${escapeHtml(ownerName)} · ` : ""}${r.wins}W / ${r.matches}M</span>
                ${fmtHtml}
              </div>
              <div class="lb-bar-wrap"><div class="lb-bar-fill" style="width:${Math.min(100, Math.round(r.winrate))}%;background:${wrColor};"></div></div>
            </div>
            <span class="grp-deck-lb-wr" style="color:${wrColor};">${r.winrate.toFixed(1)}%</span>
          </div>
        `;
      })
      .join("");
  }
}

// ---- MATCH HISTORY CALENDAR (SAME STYLE AS SINGLE DECK CALENDAR) ----
window.groupCalPrevMonth = function () {
  if (groupCalMonth === 0) {
    groupCalMonth = 11;
    groupCalYear -= 1;
  } else {
    groupCalMonth -= 1;
  }
  renderGroupMatchesCalendar();
};

window.groupCalNextMonth = function () {
  if (groupCalMonth === 11) {
    groupCalMonth = 0;
    groupCalYear += 1;
  } else {
    groupCalMonth += 1;
  }
  renderGroupMatchesCalendar();
};

window.groupCalGoToday = function () {
  const now = new Date();
  groupCalYear = now.getFullYear();
  groupCalMonth = now.getMonth();
  groupCalSelectedDay = getTodayIsoLocal();
  renderGroupMatchesCalendar();
};

window.groupCalSelectDay = function (isoDay) {
  groupCalSelectedDay = isoDay;
  renderGroupMatchesCalendar();
};

function renderGroupMatchesCalendar() {
  const box = $("group-matches-list");
  if (!box) return;
  box.classList.add("is-calendar");

  let matches = getFilteredGroupMatches();
  if (groupPodsFilter !== "ALL") {
    matches = matches.filter((m) => m.players.length === Number(groupPodsFilter));
  }

  const byDay = new Map();
  for (const m of matches) {
    const day = String(m.dateIso || "").slice(0, 10);
    if (!day) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(m);
  }

  const monthLabel = new Date(groupCalYear, groupCalMonth, 1).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });

  const first = new Date(groupCalYear, groupCalMonth, 1);
  const startOffset = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(groupCalYear, groupCalMonth + 1, 0).getDate();

  let cellsHtml = "";
  for (let i = 0; i < startOffset; i++) {
    cellsHtml += `<div class="ms-cal-cell empty"></div>`;
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${groupCalYear}-${String(groupCalMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const list = byDay.get(iso) || [];
    const isSel = iso === groupCalSelectedDay;
    const badgeHtml = list.length > 0 ? `<span class="ms-cal-day-badge win">${list.length}M</span>` : "";
    cellsHtml += `
      <button type="button" class="ms-cal-cell ${list.length > 0 ? "has-games" : ""} ${isSel ? "selected" : ""}" onclick="groupCalSelectDay('${iso}')">
        <span class="ms-cal-day-num">${d}</span>
        ${badgeHtml}
      </button>
    `;
  }

  const selectedList = byDay.get(groupCalSelectedDay) || [];
  const selectedLabel = formatFullDate(groupCalSelectedDay);

  let dayDetailHtml = "";
  if (!selectedList.length) {
    dayDetailHtml = `<p class="muted" style="margin:0;font-size:12px;">No matches recorded on this day.</p>`;
  } else {
    dayDetailHtml = selectedList
      .map((m) => {
        const winner = m.players.find((p) => p.is_winner);
        const winnerName = winner ? (groupProfilesMap[winner.user_id]?.name || "Player") : "—";
        const winnerDeck = winner?.deckName || "";
        const fmtBadge =
          m.resolvedFormat && m.resolvedFormat !== "Unspecified"
            ? `<span class="grp-m-fmt-pill subtle">${escapeHtml(m.resolvedFormat)}</span>`
            : "";
        const playersLines = m.players
          .map((p) => {
            const pName = groupProfilesMap[p.user_id]?.name || "Player";
            const crown = p.is_winner ? "🏆 " : "• ";
            return `<div>${crown}<strong>${escapeHtml(pName)}</strong> — ${escapeHtml(p.deckName || "Deck")}</div>`;
          })
          .join("");

        return `
          <div class="group-match-card">
            <div class="group-match-top">
              <span class="group-match-winner">🏆 ${escapeHtml(winnerName)}${winnerDeck ? ` (${escapeHtml(winnerDeck)})` : ""}</span>
              <div style="display:flex;align-items:center;gap:6px;">
                ${fmtBadge}
                <button type="button" class="history-del-btn" onclick="deleteGroupMatch('${escapeHtml(m.id)}')">Delete</button>
              </div>
            </div>
            <div class="group-match-players">${playersLines}</div>
            ${m.notes ? `<div class="group-match-notes">"${escapeHtml(m.notes)}"</div>` : ""}
          </div>
        `;
      })
      .join("");
  }

  const summaryHtml = selectedList.length
    ? `<strong style="color:#38bdf8;">${selectedList.length} ${selectedList.length === 1 ? "match" : "matches"}</strong>`
    : `<span class="muted">0 matches</span>`;

  box.innerHTML = `
    <div class="ms-cal-header">
      <button type="button" class="ms-cal-nav-btn" onclick="groupCalPrevMonth()">‹</button>
      <span class="ms-cal-month-label">${escapeHtml(monthLabel)}</span>
      <div class="ms-cal-right-btns">
        <button type="button" class="ms-cal-today-btn" onclick="groupCalGoToday()">Today</button>
        <button type="button" class="ms-cal-nav-btn" onclick="groupCalNextMonth()">›</button>
      </div>
    </div>
    <div class="ms-cal-weekdays">
      <span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span>
    </div>
    <div class="ms-cal-grid">${cellsHtml}</div>
    <div class="ms-cal-day-detail">
      <div class="ms-cal-detail-head">
        <strong>${escapeHtml(selectedLabel)}</strong>
        <span>${summaryHtml}</span>
      </div>
      ${dayDetailHtml}
    </div>
  `;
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

// ---- LOG NEW MATCH MODAL ----
function populateLogMatchFormats() {
  const sel = $("log-match-format");
  if (!sel) return;

  const active = groupDecks.filter((d) => !d.archived_at);
  const formats = Array.from(
    new Set(active.map((d) => d.resolvedFormat || "Unspecified").filter(Boolean))
  ).sort((a, b) => {
    if (a === "Unspecified") return 1;
    if (b === "Unspecified") return -1;
    return a.localeCompare(b);
  });

  sel.innerHTML =
    `<option value="ALL">All Formats</option>` +
    formats.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join("");

  if (groupFormatFilter !== "ALL" && formats.includes(groupFormatFilter)) {
    sel.value = groupFormatFilter;
  } else if (formats.length === 1) {
    sel.value = formats[0];
  } else {
    sel.value = "ALL";
  }
}

$("log-match-format")?.addEventListener("change", () => {
  renderGroupPlayers();
});

function getActiveDecksForMember(userId, chosenFormat = "ALL") {
  let active = groupDecks.filter((d) => !d.archived_at);
  if (chosenFormat && chosenFormat !== "ALL") {
    active = active.filter((d) => (d.resolvedFormat || "Unspecified") === chosenFormat);
  }
  const owned = active.filter((d) => {
    const owner = d.owner_id ?? d.user_id ?? null;
    return owner && String(owner) === String(userId);
  });
  if (owned.length) return owned;
  return active.filter((d) => !(d.owner_id ?? d.user_id));
}

function renderGroupPlayers() {
  const box = $("group-players-container");
  if (!box) return;
  if (!groupMembers.length) {
    box.innerHTML = `<p class="muted">No members found.</p>`;
    return;
  }

  const chosenFormat = $("log-match-format")?.value || "ALL";
  const fmtHint = chosenFormat !== "ALL" ? `${chosenFormat} ` : "";

  box.innerHTML = groupMembers
    .map((m, idx) => {
      const memberDecks = getActiveDecksForMember(m.user_id, chosenFormat);
      const deckOpts = memberDecks.length
        ? memberDecks.map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name)}</option>`).join("")
        : `<option value="" disabled>No ${escapeHtml(fmtHint)}decks for ${escapeHtml(m.name)}</option>`;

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

function openLogGroupMatchModal() {
  if (!selectedGroupId) return;
  if ($("group-match-date")) {
    $("group-match-date").value = groupCalSelectedDay || getTodayIsoLocal();
  }
  if ($("group-notes")) $("group-notes").value = "";
  setStatus($("group-status"), "");
  populateLogMatchFormats();
  renderGroupPlayers();
  $("log-group-match-modal")?.classList.remove("hidden");
}

$("btn-open-log-group-match")?.addEventListener("click", openLogGroupMatchModal);
$("btn-cancel-log-group-match")?.addEventListener("click", () => {
  $("log-group-match-modal")?.classList.add("hidden");
});

$("btn-save-group-match")?.addEventListener("click", async () => {
  const notes = ($("group-notes")?.value || "").trim() || null;
  const pickedDate = ($("group-match-date")?.value || "").trim() || getTodayIsoLocal();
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

  const playedOnIso =
    pickedDate === getTodayIsoLocal()
      ? new Date().toISOString()
      : `${pickedDate}T12:00:00.000Z`;

  setStatus($("group-status"), "Saving match...");
  const { data: matchRow, error: matchErr } = await sb
    .from("matches")
    .insert({
      group_id: selectedGroupId,
      played_on: playedOnIso,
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

  const dt = new Date(`${pickedDate}T12:00:00`);
  if (!Number.isNaN(dt.getTime())) {
    groupCalSelectedDay = pickedDate;
    groupCalYear = dt.getFullYear();
    groupCalMonth = dt.getMonth();
  }

  $("log-group-match-modal")?.classList.add("hidden");
  showGroupToast("Match logged!");
  await loadGroupDetails(selectedGroupId);
});

// ---- GROUP DECKS & ADD DECK MODAL ----
function renderGroupDecksSection() {
  const sel = $("group-import-personal-deck");
  if (sel) {
    const myActiveGroupDecks = groupDecks.filter(
      (d) =>
        !d.archived_at &&
        String(d.owner_id ?? d.user_id ?? "") === String(currentUser?.id || "")
    );
    const existingIds = new Set(
      myActiveGroupDecks.map((d) => String(d.deck_id || "")).filter(Boolean)
    );
    const existingNames = new Set(
      myActiveGroupDecks.map((d) => String(d.name || "").trim().toLowerCase()).filter(Boolean)
    );

    const availableDecks = myDecks.filter((d) => {
      const idMatch = existingIds.has(String(d.id));
      const nameMatch = existingNames.has(String(d.name || "").trim().toLowerCase());
      return !idMatch && !nameMatch;
    });

    if (!availableDecks.length) {
      sel.innerHTML = `<option value="" disabled selected>All your decks are already in this group</option>`;
    } else {
      sel.innerHTML =
        `<option value="">— Select personal deck —</option>` +
        availableDecks
          .map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name || "Untitled")} (${escapeHtml(getDeckFormatLabel(d))})</option>`)
          .join("");
    }
  }
  const listEl = $("group-decks-list");
  if (!listEl) return;
  const activeDecks = groupDecks.filter((d) => !d.archived_at);
  if (!activeDecks.length) {
    listEl.innerHTML = `<p class="muted">No active decks in this group yet. Tap "+ Add Deck" to link one.</p>`;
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
      const ownerName =
        oid === String(currentUser.id)
          ? `${groupProfilesMap[oid]?.name || "You"} (You)`
          : groupProfilesMap[oid]?.name || "Shared";
      const decks = byOwner.get(oid);
      const isMine = oid === String(currentUser.id);
      const rows = decks
        .map((d) => {
          const fmtPill =
            d.resolvedFormat && d.resolvedFormat !== "Unspecified"
              ? `<span class="grp-m-fmt-pill subtle">${escapeHtml(d.resolvedFormat)}</span>`
              : "";
          return `
            <div class="group-deck-row">
              <div class="lb-main">
                <div class="lb-name">${escapeHtml(d.name || "Deck")}</div>
                <div class="grp-deck-lb-meta" style="margin-top:2px;">
                  ${d.deck_id ? `<span>Linked to personal deck</span>` : `<span>Custom deck</span>`}
                  ${fmtPill}
                </div>
              </div>
              ${isMine ? `<button type="button" class="history-del-btn" onclick="removeGroupDeck('${escapeHtml(d.id)}')">Remove</button>` : ""}
            </div>
          `;
        })
        .join("");
      return `
        <div class="match-day-header"><span>${escapeHtml(ownerName)}</span><span>${decks.length}</span></div>
        ${rows}
      `;
    })
    .join("");
}

$("btn-open-add-group-deck")?.addEventListener("click", () => {
  if (!selectedGroupId) return;
  if ($("group-import-personal-deck")) $("group-import-personal-deck").value = "";
  if ($("group-custom-deck-name")) $("group-custom-deck-name").value = "";
  setStatus($("add-group-deck-status"), "");
  $("add-group-deck-modal")?.classList.remove("hidden");
});

$("btn-close-add-group-deck")?.addEventListener("click", () => {
  $("add-group-deck-modal")?.classList.add("hidden");
});

async function addDeckToGroup(deckName, personalDeckId = null) {
  const cleanName = String(deckName || "").trim();
  if (!selectedGroupId || !cleanName) return;

  setStatus($("add-group-deck-status"), "Adding deck...");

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
      setStatus($("add-group-deck-status"), error.message, "err");
      return;
    }
    $("add-group-deck-modal")?.classList.add("hidden");
    showGroupToast(`Restored "${cleanName}"!`);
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
    setStatus($("add-group-deck-status"), error.message, "err");
    return;
  }

  $("add-group-deck-modal")?.classList.add("hidden");
  showGroupToast(`"${cleanName}" added!`);
  await loadGroupDetails(selectedGroupId);
}

$("btn-add-personal-group-deck")?.addEventListener("click", async () => {
  const deckId = $("group-import-personal-deck")?.value || "";
  if (!deckId) {
    setStatus($("add-group-deck-status"), "Select a personal deck first.", "err");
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
    setStatus($("add-group-deck-status"), "Enter a deck name.", "err");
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

// ---- MEMBERS & INVITE ----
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
          <div class="group-member-left grp-m-player-tap" onclick="openGroupPlayerProfile('${escapeHtml(m.user_id)}')">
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
