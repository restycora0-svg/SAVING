const DB_NAME = "groupsave-local";
const DB_VERSION = 1;

let db;
let currentGroupId = null;
let selectedDate = today();
let editingGroupId = null;
let paymentMemberId = null;

const $ = id => document.getElementById(id);

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const uid = () => crypto.randomUUID
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

const money = (n, c = "UGX") =>
  `${c} ${Number(n || 0).toLocaleString("en-US")}`;

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const d = req.result;

      if (!d.objectStoreNames.contains("groups"))
        d.createObjectStore("groups", { keyPath: "id" });

      if (!d.objectStoreNames.contains("members"))
        d.createObjectStore("members", { keyPath: "id" });

      if (!d.objectStoreNames.contains("payments"))
        d.createObjectStore("payments", { keyPath: "id" });
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function store(name, mode = "readonly") {
  return db.transaction(name, mode).objectStore(name);
}

function all(name) {
  return new Promise((resolve, reject) => {
    const r = store(name).getAll();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function put(name, obj) {
  return new Promise((resolve, reject) => {
    const r = store(name, "readwrite").put(obj);
    r.onsuccess = () => resolve(obj);
    r.onerror = () => reject(r.error);
  });
}

function del(name, id) {
  return new Promise((resolve, reject) => {
    const r = store(name, "readwrite").delete(id);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
}

/* ---------------------------
   DATE HELPERS
---------------------------- */

function dateFromISO(value) {
  return new Date(value + "T12:00:00");
}

function addDays(dateString, days) {
  const d = dateFromISO(dateString);
  d.setDate(d.getDate() + days);

  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) {
    return false;
  }

  const d = dateFromISO(value);

  return !Number.isNaN(d.getTime()) &&
    d.toISOString().slice(0, 10) === value;
}

function formatShortDate(dateString) {
  if (!dateString) return "Unknown date";

  return dateFromISO(dateString).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric"
  });
}

function dateLabel(date) {
  return dateFromISO(date).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });
}

/* ---------------------------
   CYCLE MANAGEMENT
---------------------------- */

function ensureActiveCycle(g) {
  if (!g.activeCycleId) {
    g.activeCycleId = uid();
  }

  if (!g.cycleStartedAt) {
    g.cycleStartedAt = today();
  }

  // Preserve compatibility with older groups.
  // Older groups receive an end date based on their previous settings.
  if (!g.cycleEndsAt) {
    let days = 7;

    if (g.cyclePeriod === "monthly") {
      days = 30;
    } else if (g.cyclePeriod === "custom") {
      days = Math.max(1, Number(g.customCycleDays) || 7);
    }

    g.cycleEndsAt = addDays(g.cycleStartedAt, days);
  }

  if (!Array.isArray(g.cycleHistory)) {
    g.cycleHistory = [];
  }

  return g;
}

function getCycleEndDate(g) {
  return g.cycleEndsAt || addDays(g.cycleStartedAt, 7);
}

function getCycleRemainingDays(g) {
  const end = dateFromISO(getCycleEndDate(g));
  const now = dateFromISO(today());

  return Math.ceil((end - now) / 86400000);
}

async function initialiseGroupCycle(id) {
  const groups = await all("groups");
  const g = groups.find(x => x.id === id);

  if (!g) return null;

  const needsSave =
    !g.activeCycleId ||
    !g.cycleStartedAt ||
    !g.cycleEndsAt ||
    !Array.isArray(g.cycleHistory);

  ensureActiveCycle(g);

  if (needsSave) {
    await put("groups", g);
  }

  // Assign older payments to the first active cycle.
  // Existing payment records are preserved.
  const payments = (await all("payments"))
    .filter(p => p.groupId === id && !p.cycleId);

  for (const p of payments) {
    p.cycleId = g.activeCycleId;
    await put("payments", p);
  }

  return g;
}

async function completeCycle() {
  if (!currentGroupId) return;

  const { g, payments } = await groupData();

  if (!g) return;

  const activePayments = payments.filter(
    p => p.cycleId === g.activeCycleId
  );

  const total = activePayments.reduce(
    (sum, p) => sum + Number(p.amount || 0), 0
  );

  if (!activePayments.length || total <= 0) {
    alert("There are no contributions in this cycle to complete.");
    return;
  }

  const recipient = prompt(
    "Enter the name of the person receiving this cycle's savings:"
  );

  if (recipient === null) return;

  if (!recipient.trim()) {
    alert("Please enter the recipient's name.");
    return;
  }

  const nextStart = prompt(
    "Enter the next cycle start date (YYYY-MM-DD):",
    today()
  );

  if (nextStart === null) return;

  if (!validDate(nextStart)) {
    alert("Enter a valid start date in YYYY-MM-DD format.");
    return;
  }

  const nextEnd = prompt(
    "Enter the next cycle end date (YYYY-MM-DD):",
    addDays(nextStart, 7)
  );

  if (nextEnd === null) return;

  if (!validDate(nextEnd) || nextEnd <= nextStart) {
    alert("Enter a valid end date after the start date.");
    return;
  }

  const confirmed = confirm(
    `Complete this savings cycle?\n\n` +
    `Group: ${g.name}\n` +
    `Current cycle: ${formatShortDate(g.cycleStartedAt)} - ${formatShortDate(getCycleEndDate(g))}\n` +
    `Total collected: ${money(total, g.currency)}\n` +
    `Recipient: ${recipient.trim()}\n\n` +
    `Next cycle: ${formatShortDate(nextStart)} - ${formatShortDate(nextEnd)}\n\n` +
    `Old payment records will remain in history.`
  );

  if (!confirmed) return;

  const members = (await all("members"))
    .filter(m => m.groupId === g.id && !m.archived);

  const completedAt = new Date().toISOString();

  const cycleRecord = {
    id: g.activeCycleId,
    startedAt: g.cycleStartedAt,
    endedAt: getCycleEndDate(g),
    completedAt,
    completedDate: today(),
    total,
    currency: g.currency,
    recipient: recipient.trim(),
    paymentCount: activePayments.length,
    memberCount: members.length
  };

  g.cycleHistory = Array.isArray(g.cycleHistory)
    ? g.cycleHistory
    : [];

  g.cycleHistory.unshift(cycleRecord);

  // Start a fresh cycle without deleting old payments.
  g.activeCycleId = uid();
  g.cycleStartedAt = nextStart;
  g.cycleEndsAt = nextEnd;

  await put("groups", g);

  selectedDate = nextStart;

  await renderGroup();
  await renderHome();

  alert(
    `Cycle completed successfully.\n\n` +
    `Recipient: ${recipient.trim()}\n` +
    `Amount: ${money(total, g.currency)}\n\n` +
    `The next cycle has been created.`
  );
}

async function showCycleHistory() {
  const { g } = await groupData();

  if (!g) return;

  const history = Array.isArray(g.cycleHistory)
    ? g.cycleHistory
    : [];

  $("cycleHistoryContent").innerHTML = history.length
    ? history.map((c, index) => `
        <div class="cycle-history-item">
          <strong>Completed cycle ${history.length - index}</strong>
          <p>Started: ${esc(formatShortDate(c.startedAt))}</p>
          <p>Ended: ${esc(formatShortDate(c.endedAt || c.completedDate))}</p>
          <p>Completed: ${esc(formatShortDate(c.completedDate))}</p>
          <p>Amount collected: <strong>${esc(money(c.total, c.currency || g.currency))}</strong></p>
          <p>Recipient: ${esc(c.recipient || "Not recorded")}</p>
          <p>Payments recorded: ${Number(c.paymentCount || 0)}</p>
          <p>Members: ${Number(c.memberCount || 0)}</p>
        </div>
      `).join("")
    : '<div class="empty">No completed cycles yet.</div>';

  $("cycleHistoryDialog").showModal();
}

/* ---------------------------
   GROUP DATA
---------------------------- */

async function groupData(id = currentGroupId) {
  const [groups, members, payments] = await Promise.all([
    all("groups"),
    all("members"),
    all("payments")
  ]);

  return {
    g: groups.find(x => x.id === id),
    members: members.filter(x => x.groupId === id && !x.archived),
    payments: payments.filter(x => x.groupId === id)
  };
}

function shiftDate(days) {
  const d = dateFromISO(selectedDate);
  d.setDate(d.getDate() + days);

  selectedDate =
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  renderGroup();
}

function addDatePicker() {
  let picker = $("selectedContributionDate");

  if (!picker) {
    picker = document.createElement("input");
    picker.type = "date";
    picker.id = "selectedContributionDate";

    picker.style.cssText =
      "width:100%;margin:0 0 12px;padding:13px;border:1px solid #dbe4dd;border-radius:12px;background:white;font:inherit;";

    $("periodLabel").parentElement.insertAdjacentElement("afterend", picker);

    picker.onchange = () => {
      if (picker.value) {
        selectedDate = picker.value;
        renderGroup();
      }
    };
  }

  picker.value = selectedDate;
}

/* ---------------------------
   HOME SCREEN
---------------------------- */

async function renderHome() {
  const [groups, payments] = await Promise.all([
    all("groups"),
    all("payments")
  ]);

  let grandTotal = 0;

  $("groupCount").textContent =
    `${groups.length} savings group${groups.length === 1 ? "" : "s"}`;

  $("groupsList").innerHTML = "";

  if (!groups.length) {
    $("grandTotal").textContent = money(0);

    $("groupsList").innerHTML =
      '<div class="empty">No groups yet. Create your first savings group.</div>';

    return;
  }

  for (const g of groups) {
    const activePayments = payments.filter(
      p => p.groupId === g.id &&
        (!g.activeCycleId || p.cycleId === g.activeCycleId)
    );

    const total = activePayments.reduce(
      (sum, p) => sum + Number(p.amount || 0), 0
    );

    grandTotal += total;

    const el = document.createElement("div");
    el.className = "group-card";

    el.innerHTML = `
      <div>
        <h3>${esc(g.name)}</h3>
        <p>${esc(g.frequency)} contributions</p>
        <p>${activePayments.length} payments in current cycle</p>
      </div>
      <div class="group-money">${esc(money(total, g.currency))} →</div>
    `;

    el.onclick = () => openGroup(g.id);

    $("groupsList").append(el);
  }

  $("grandTotal").textContent = money(grandTotal);
}

/* ---------------------------
   OPEN AND DISPLAY GROUP
---------------------------- */

async function openGroup(id) {
  currentGroupId = id;
  selectedDate = today();

  await initialiseGroupCycle(id);

  $("homeView").hidden = true;
  $("groupView").hidden = false;

  await renderGroup();
}

async function renderGroup() {
  const { g, members, payments } = await groupData();

  if (!g) return;

  const activeCycle = g.activeCycleId;

  const activePayments = payments.filter(
    p => p.cycleId === activeCycle
  );

  const dayPayments = activePayments.filter(
    p => p.date === selectedDate
  );

  const paidIds = new Set(dayPayments.map(p => p.memberId));

  const total = activePayments.reduce(
    (sum, p) => sum + Number(p.amount || 0), 0
  );

  const paidCount = members.filter(
    m => paidIds.has(m.id)
  ).length;

  $("groupTitle").textContent = g.name;

  $("groupFrequency").textContent =
    `${g.frequency.toUpperCase()} CONTRIBUTIONS`;

  $("groupMeta").textContent =
    `${members.length} active members · ${money(g.defaultAmount, g.currency)} expected per member`;

  $("groupTotal").textContent = money(total, g.currency);
  $("memberCount").textContent = members.length;
  $("paidCount").textContent = `${paidCount} / ${members.length}`;

  $("expectedTotal").textContent =
    money(members.length * Number(g.defaultAmount || 0), g.currency);

  // Cycle information
  const endDate = getCycleEndDate(g);
  const remaining = getCycleRemainingDays(g);

  $("cycleLabel").textContent =
    `${formatShortDate(g.cycleStartedAt)} – ${formatShortDate(endDate)}`;

  if (remaining > 0) {
    $("cycleStatus").textContent =
      `${remaining} day${remaining === 1 ? "" : "s"} remaining`;
  } else if (remaining === 0) {
    $("cycleStatus").textContent =
      "Cycle ends today · Ready to complete";
  } else {
    $("cycleStatus").textContent =
      `Cycle period has ended · ${Math.abs(remaining)} day(s) overdue`;
  }

  const historyCount = Array.isArray(g.cycleHistory)
    ? g.cycleHistory.length
    : 0;

  $("cycleHistoryCount").textContent =
    `${historyCount} completed cycle${historyCount === 1 ? "" : "s"}`;

  $("periodLabel").textContent = dateLabel(selectedDate);

  addDatePicker();

  const picker = $("selectedContributionDate");
  if (picker) picker.value = selectedDate;

  $("contributionList").innerHTML = "";

  if (!members.length) {
    $("contributionList").innerHTML =
      '<div class="empty">No active members. Add a member to begin.</div>';
  }

  for (const m of members) {
    const memberPayments = dayPayments.filter(
      p => p.memberId === m.id
    );

    const sum = memberPayments.reduce(
      (a, p) => a + Number(p.amount || 0), 0
    );

    const paid = memberPayments.length > 0;

    const el = document.createElement("div");
    el.className = "member-card";
    el.style.flexWrap = "wrap";

    el.innerHTML = `
      <div class="member-info" style="flex:1;min-width:120px">
        <strong>${esc(m.name)}</strong>
        <span>${paid ? money(sum, g.currency) + " paid" : "Not yet paid"}</span>
      </div>

      <label style="display:flex;align-items:center;gap:7px;margin:0;font-size:12px">
        <input type="checkbox" class="paid-check" style="width:22px;height:22px;margin:0" ${paid ? "checked" : ""}>
        Paid
      </label>

      <button class="secondary small edit-member">Edit</button>
      <button class="secondary small member-history">History</button>
      <button class="danger-outline small remove-member">Remove</button>
    `;

    el.querySelector(".paid-check").onchange = async e => {
      if (e.target.checked) {
        const amount = Number(g.defaultAmount || 0);

        if (amount <= 0) {
          alert("Set the expected contribution amount in Edit group first.");
          e.target.checked = false;
          return;
        }

        await put("payments", {
          id: uid(),
          groupId: g.id,
          memberId: m.id,
          amount,
          date: selectedDate,
          periodKey: selectedDate,
          cycleId: g.activeCycleId,
          note: "",
          createdAt: new Date().toISOString()
        });

      } else {
        if (!confirm(
          `Remove ${m.name}'s payment record for ${dateLabel(selectedDate)}?`
        )) {
          e.target.checked = true;
          return;
        }

        // Only delete payments from the selected day in the active cycle.
        for (const p of memberPayments) {
          await del("payments", p.id);
        }
      }

      await renderGroup();
      await renderHome();
    };

    el.querySelector(".edit-member").onclick = async () => {
      const name = prompt("Edit member name:", m.name);

      if (name === null) return;

      if (!name.trim()) {
        alert("Member name cannot be empty.");
        return;
      }

      await put("members", {
        ...m,
        name: name.trim()
      });

      await renderGroup();
    };

    el.querySelector(".member-history").onclick = () => {
      showHistory(m);
    };

    el.querySelector(".remove-member").onclick = async () => {
      if (!confirm(
        `Remove ${m.name} from the active member list? Their payment history will be preserved.`
      )) return;

      await put("members", {
        ...m,
        archived: true
      });

      await renderGroup();
      await renderHome();
    };

    $("contributionList").append(el);
  }

  $("memberTotals").innerHTML = "";
  $("memberTotals").hidden = true;
  $("memberTotals").previousElementSibling.hidden = true;
}

/* ---------------------------
   GROUP CREATION AND EDITING
---------------------------- */

function showGroupDialog(g = null) {
  editingGroupId = g?.id || null;

  $("groupDialogTitle").textContent =
    g ? "Edit group" : "Create a group";

  $("groupName").value = g?.name || "";
  $("frequency").value = g?.frequency || "daily";
  $("defaultAmount").value = g?.defaultAmount ?? "";
  $("currency").value = g?.currency || "UGX";

  const start = g?.cycleStartedAt || today();

  $("cycleStartDate").value = start;
  $("cycleEndDate").value =
    g?.cycleEndsAt || addDays(start, 7);

  $("groupDialog").showModal();
}

$("newGroupBtn").onclick = () => showGroupDialog();

$("editGroupBtn").onclick = async () => {
  const { g } = await groupData();
  showGroupDialog(g);
};

$("groupForm").onsubmit = async e => {
  e.preventDefault();

  const name = $("groupName").value.trim();
  const amount = Number($("defaultAmount").value);

  if (!name || !Number.isFinite(amount) || amount < 0) return;

  const cycleStartedAt = $("cycleStartDate").value;
  const cycleEndsAt = $("cycleEndDate").value;

  if (
    !validDate(cycleStartedAt) ||
    !validDate(cycleEndsAt) ||
    cycleEndsAt <= cycleStartedAt
  ) {
    alert("Choose valid cycle dates. The end date must be after the start date.");
    return;
  }

  let old;

  if (editingGroupId) {
    old = (await all("groups")).find(
      g => g.id === editingGroupId
    );
  }

  const g = {
    ...(old || {}),
    id: editingGroupId || uid(),
    name,
    frequency: $("frequency").value,
    defaultAmount: amount,
    currency: $("currency").value,
    cycleStartedAt,
    cycleEndsAt,
    createdAt: old?.createdAt || new Date().toISOString()
  };

  ensureActiveCycle(g);

  await put("groups", g);

  $("groupDialog").close();

  if (currentGroupId) {
    await renderGroup();
  }

  await renderHome();
};

/* ---------------------------
   MEMBERS
---------------------------- */

$("addMemberBtn").onclick = () => {
  $("memberName").value = "";
  $("memberDialog").showModal();
};

$("memberForm").onsubmit = async e => {
  e.preventDefault();

  const name = $("memberName").value.trim();

  if (!name) return;

  await put("members", {
    id: uid(),
    groupId: currentGroupId,
    name,
    createdAt: new Date().toISOString()
  });

  $("memberName").value = "";
  $("memberDialog").close();

  await renderGroup();
  await renderHome();
};

/* ---------------------------
   PAYMENT RECORDING
---------------------------- */

async function showPayment(m) {
  const { g } = await groupData();

  paymentMemberId = m.id;

  $("paymentTitle").textContent =
    `Payment from ${m.name}`;

  $("paymentPeriod").textContent =
    dateLabel(selectedDate);

  $("paymentAmount").value = g.defaultAmount;
  $("paymentDate").value = selectedDate;
  $("paymentNote").value = "";

  $("paymentDialog").showModal();
}

$("paymentForm").onsubmit = async e => {
  e.preventDefault();

  const { g } = await groupData();

  const amount = Number($("paymentAmount").value);
  const date = $("paymentDate").value;

  if (!Number.isFinite(amount) || amount <= 0 || !date) return;

  await put("payments", {
    id: uid(),
    groupId: g.id,
    memberId: paymentMemberId,
    amount,
    date,
    periodKey: date,
    cycleId: g.activeCycleId,
    note: $("paymentNote").value.trim(),
    createdAt: new Date().toISOString()
  });

  $("paymentDialog").close();

  selectedDate = date;

  await renderGroup();
  await renderHome();
};

/* ---------------------------
   MEMBER PAYMENT HISTORY
---------------------------- */

async function showHistory(m) {
  const { g, payments } = await groupData();

  const list = payments
    .filter(p => p.memberId === m.id)
    .sort((a, b) => b.date.localeCompare(a.date));

  $("historyTitle").textContent =
    m.name + " – payment history";

  $("historyContent").innerHTML = list.length
    ? list.map(p => `
        <div class="cycle-history-item">
          <strong>${esc(formatShortDate(p.date))}</strong>
          <p>${esc(money(p.amount, g.currency))}</p>
          ${p.note
            ? `<p>${esc(p.note)}</p>`
            : ""}
          <p>${p.cycleId === g.activeCycleId
            ? "Current cycle"
            : "Previous cycle"}</p>
          <button data-del="${esc(p.id)}" class="danger-outline small">
            Delete payment
          </button>
        </div>
      `).join("")
    : "No payments recorded yet.";

  for (const b of $("historyContent").querySelectorAll("[data-del]")) {
    b.onclick = async () => {
      if (!confirm("Delete this payment record permanently?")) return;

      await del("payments", b.dataset.del);

      await showHistory(m);
      await renderGroup();
      await renderHome();
    };
  }

  $("historyDialog").showModal();
}

/* ---------------------------
   NAVIGATION
---------------------------- */

$("backBtn").onclick = () => {
  $("groupView").hidden = true;
  $("homeView").hidden = false;
  currentGroupId = null;

  renderHome();
};

$("prevPeriod").onclick = () => shiftDate(-1);
$("nextPeriod").onclick = () => shiftDate(1);

$("completeCycleBtn").onclick = completeCycle;
$("cycleHistoryBtn").onclick = showCycleHistory;

/* ---------------------------
   DELETE GROUP
---------------------------- */

$("deleteGroupBtn").onclick = async () => {
  if (!confirm(
    "Delete this group and all its members and payments? Export a backup first if needed."
  )) return;

  const [members, payments] = await Promise.all([
    all("members"),
    all("payments")
  ]);

  for (const m of members.filter(
    x => x.groupId === currentGroupId
  )) {
    await del("members", m.id);
  }

  for (const p of payments.filter(
    x => x.groupId === currentGroupId
  )) {
    await del("payments", p.id);
  }

  await del("groups", currentGroupId);

  currentGroupId = null;

  $("groupView").hidden = true;
  $("homeView").hidden = false;

  await renderHome();
};

/* ---------------------------
   BACKUP AND RESTORE
---------------------------- */

async function exportData(groupOnly = false) {
  const [groups, members, payments] = await Promise.all([
    all("groups"),
    all("members"),
    all("payments")
  ]);

  const id = currentGroupId;

  const data = {
    app: "GroupSave",
    version: 2,
    exportedAt: new Date().toISOString(),
    groups: groupOnly
      ? groups.filter(g => g.id === id)
      : groups,
    members: groupOnly
      ? members.filter(m => m.groupId === id)
      : members,
    payments: groupOnly
      ? payments.filter(p => p.groupId === id)
      : payments
  };

  const blob = new Blob(
    [JSON.stringify(data, null, 2)],
    { type: "application/json" }
  );

  const a = document.createElement("a");

  a.href = URL.createObjectURL(blob);
  a.download = `groupsave-backup-${today()}.json`;

  a.click();

  URL.revokeObjectURL(a.href);
}

$("backupBtn").onclick = () => exportData(false);
$("groupExportBtn").onclick = () => exportData(true);

$("restoreBtn").onclick = () => $("restoreFile").click();

$("restoreFile").onchange = async e => {
  const f = e.target.files[0];

  if (!f) return;

  try {
    const d = JSON.parse(await f.text());

    if (
      d.app !== "GroupSave" ||
      !Array.isArray(d.groups) ||
      !Array.isArray(d.members) ||
      !Array.isArray(d.payments)
    ) {
      throw Error("Invalid backup");
    }

    if (!confirm(
      "Import backup? Existing records with matching IDs will be replaced."
    )) return;

    for (const x of d.groups) {
      ensureActiveCycle(x);
      await put("groups", x);
    }

    for (const x of d.members) {
      await put("members", x);
    }

    for (const x of d.payments) {
      await put("payments", x);
    }

    await renderHome();

    if (currentGroupId) {
      await initialiseGroupCycle(currentGroupId);
      await renderGroup();
    }

    alert("Backup restored successfully.");

  } catch (err) {
    alert("Could not restore: " + err.message);
  }

  e.target.value = "";
};

/* ---------------------------
   DIALOG BUTTONS
---------------------------- */

document.querySelectorAll("[data-close]").forEach(b => {
  b.onclick = () => {
    b.closest("dialog").close();
  };
});

/* ---------------------------
   START APPLICATION
---------------------------- */

(async () => {
  try {
    db = await openDB();

    await renderHome();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("./sw.js")
        .catch(() => {});
    }

  } catch (e) {
    alert(
      "Local storage could not be opened. Please use a recent browser."
    );
  }
