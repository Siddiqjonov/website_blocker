import {
  MODE_SOFT,
  MODE_STRICT,
  formatCountdown,
  formatHours,
  isExpired,
  normalizeHost,
} from "./shared.js";

/* ------------------------------------------------------------------ */
/* Elements                                                            */
/* ------------------------------------------------------------------ */

const $ = (selector) => document.querySelector(selector);

const els = {
  form: $("#form"),
  site: $("#site"),
  hours: $("#hours"),
  duration: $("#duration"),
  presets: $("#presets"),
  hint: $("#hint"),
  submit: $("#submit"),
  list: $("#list"),
  listSub: $("#listSub"),
  count: $("#count"),
  toast: $("#toast"),
  modal: $("#modal"),
  modalHost: $("#modalHost"),
  modalCancel: $("#modalCancel"),
  modalConfirm: $("#modalConfirm"),
  modeSwitch: $("#modeSwitch"),
};

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

let entries = [];
let mode = MODE_STRICT;
let pendingStrictHost = null;
let busy = false;
let toastTimer = null;
let expiredSeen = new Set();

const ICONS = {
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10.5" width="16" height="10.5" rx="2.6"/><path d="M8 10.5V7.6a4 4 0 0 1 8 0v2.9"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.4"/><path d="M12 7.6V12l3 1.9"/></svg>`,
  unlock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10.5" width="16" height="10.5" rx="2.6"/><path d="M8 10.5V7.6a4 4 0 0 1 7.7-1.5"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.6 5.8v5.4c0 4.7 3.1 8.7 7.4 10.3 4.3-1.6 7.4-5.6 7.4-10.3V5.8L12 3Z"/><path d="M9.4 11.8h5.2v3.6H9.4z"/><path d="M10.6 11.8v-1.1a1.4 1.4 0 0 1 2.8 0v1.1"/></svg>`,
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function send(message) {
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (!response) {
      return { ok: false, error: "No response from the background worker." };
    }
    return response;
  } catch {
    return {
      ok: false,
      error: "Lockdown was updated. Close and reopen this popup.",
    };
  }
}

function currentHint() {
  return mode === MODE_STRICT
    ? "Strict sites can never be removed from Lockdown."
    : "The site unlocks on its own when the timer ends.";
}

function setHint(text, isError = false) {
  els.hint.textContent = text;
  els.hint.classList.toggle("is-error", isError);
}

function toast(message, kind = "ok") {
  els.toast.textContent = message;
  els.toast.className = `toast is-visible${kind === "error" ? " is-error" : ""}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    els.toast.classList.remove("is-visible");
  }, 2800);
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function rank(entry, now) {
  if (entry.mode === MODE_STRICT) return 0;
  return isExpired(entry, now) ? 2 : 1;
}

function entryHtml(entry, now) {
  const host = escapeHtml(entry.host);

  if (entry.mode === MODE_STRICT) {
    return `
      <article class="entry entry-strict">
        <span class="entry-icon">${ICONS.lock}</span>
        <div class="entry-main">
          <div class="entry-host">${host}</div>
          <div class="entry-meta">Permanent lock &middot; no override</div>
        </div>
        <span class="pill pill-strict">STRICT</span>
      </article>`;
  }

  if (isExpired(entry, now)) {
    return `
      <article class="entry entry-open">
        <span class="entry-icon">${ICONS.unlock}</span>
        <div class="entry-main">
          <div class="entry-host">${host}</div>
          <div class="entry-meta"><span class="ok">Unlocked</span> &middot; access allowed</div>
        </div>
        <button class="remove-btn" type="button" data-remove="${escapeHtml(entry.id)}">Remove</button>
      </article>`;
  }

  const total = entry.expiresAt - entry.createdAt;
  const percent =
    total > 0
      ? Math.min(100, Math.max(0, ((now - entry.createdAt) / total) * 100))
      : 0;

  return `
    <article class="entry entry-soft">
      <span class="entry-icon">${ICONS.clock}</span>
      <div class="entry-main">
        <div class="entry-host">${host}</div>
        <div class="entry-meta">Unlocks in <b>${formatCountdown(entry.expiresAt - now)}</b></div>
        <div class="bar"><span style="width:${percent.toFixed(1)}%"></span></div>
      </div>
      <span class="pill pill-soft">SOFT</span>
    </article>`;
}

function render() {
  const now = Date.now();
  const sorted = [...entries].sort(
    (a, b) => rank(a, now) - rank(b, now) || a.host.localeCompare(b.host)
  );

  const lockedNow = sorted.filter(
    (entry) => entry.mode === MODE_STRICT || !isExpired(entry, now)
  ).length;

  els.count.textContent =
    lockedNow === 1 ? "1 locked" : `${lockedNow} locked`;

  const strictCount = sorted.filter((e) => e.mode === MODE_STRICT).length;
  const softActive = sorted.filter(
    (e) => e.mode === MODE_SOFT && !isExpired(e, now)
  ).length;
  els.listSub.textContent =
    strictCount + softActive === 0
      ? ""
      : `${strictCount} strict · ${softActive} timed`;

  if (!sorted.length) {
    els.list.innerHTML = `
      <div class="empty">
        <div class="empty-mark">${ICONS.shield}</div>
        <p>Nothing locked yet</p>
        <p class="empty-sub">Add a site above. Strict sites stay locked forever.</p>
      </div>`;
    return;
  }

  els.list.innerHTML = sorted.map((entry) => entryHtml(entry, now)).join("");
}

/* ------------------------------------------------------------------ */
/* Data loading                                                        */
/* ------------------------------------------------------------------ */

function applyState(response) {
  entries = Array.isArray(response.entries) ? response.entries : [];
  render();
}

async function refresh() {
  const response = await send({ type: "getState" });
  if (!response.ok) return;
  applyState(response);
}

/* ------------------------------------------------------------------ */
/* Add a site                                                          */
/* ------------------------------------------------------------------ */

async function addSite(host, targetMode) {
  if (busy) return;
  busy = true;
  els.submit.disabled = true;

  const message = { type: "addEntry", host, mode: targetMode };
  if (targetMode === MODE_SOFT) {
    const hours = Number(els.hours.value);
    if (!Number.isFinite(hours) || hours <= 0) {
      busy = false;
      els.submit.disabled = false;
      setHint("Enter how many hours the site should stay locked.", true);
      return;
    }
    message.hours = hours;
  }

  const response = await send(message);

  busy = false;
  els.submit.disabled = false;

  if (!response.ok) {
    setHint(response.error || "Could not add that site.", true);
    toast(response.error || "Could not add that site.", "error");
    return;
  }

  applyState(response);
  els.site.value = "";
  els.site.focus();
  setHint(currentHint());

  toast(
    targetMode === MODE_STRICT
      ? `${host} is locked forever`
      : `${host} is locked for ${formatHours(message.hours)}`
  );
}

/* ------------------------------------------------------------------ */
/* Modal                                                               */
/* ------------------------------------------------------------------ */

function openStrictModal(host) {
  pendingStrictHost = host;
  els.modalHost.textContent = host;
  els.modal.hidden = false;
  els.modalConfirm.focus();
}

function closeStrictModal() {
  pendingStrictHost = null;
  els.modal.hidden = true;
}

/* ------------------------------------------------------------------ */
/* Mode switch                                                         */
/* ------------------------------------------------------------------ */

function setMode(next) {
  mode = next === MODE_SOFT ? MODE_SOFT : MODE_STRICT;

  document.body.classList.toggle("is-soft-mode", mode === MODE_SOFT);
  els.duration.hidden = mode !== MODE_SOFT;

  document.querySelectorAll(".mode-btn").forEach((button) => {
    const active = button.dataset.mode === mode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-checked", String(active));
  });

  setHint(currentHint());
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

els.modeSwitch.addEventListener("click", (event) => {
  const button = event.target.closest(".mode-btn");
  if (!button) return;
  setMode(button.dataset.mode);
});

els.presets.addEventListener("click", (event) => {
  const button = event.target.closest("[data-hours]");
  if (!button) return;

  els.hours.value = button.dataset.hours;
  els.presets
    .querySelectorAll("button")
    .forEach((item) => item.classList.toggle("is-active", item === button));
});

els.hours.addEventListener("input", () => {
  const value = Number(els.hours.value);
  els.presets.querySelectorAll("button").forEach((button) => {
    button.classList.toggle("is-active", Number(button.dataset.hours) === value);
  });
});

els.form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy) return;

  const host = normalizeHost(els.site.value);
  if (!host) {
    setHint("Enter a website like youtube.com or https://reddit.com", true);
    els.site.focus();
    return;
  }

  setHint(currentHint());

  if (mode === MODE_STRICT) {
    openStrictModal(host);
    return;
  }

  void addSite(host, MODE_SOFT);
});

els.modalCancel.addEventListener("click", closeStrictModal);

els.modal.addEventListener("click", (event) => {
  if (event.target === els.modal) closeStrictModal();
});

els.modalConfirm.addEventListener("click", () => {
  const host = pendingStrictHost;
  closeStrictModal();
  if (host) void addSite(host, MODE_STRICT);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !els.modal.hidden) closeStrictModal();
  if (event.key === "Enter" && !els.modal.hidden) {
    event.preventDefault();
    els.modalConfirm.click();
  }
});

els.list.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-remove]");
  if (!button) return;

  const id = button.getAttribute("data-remove");
  const response = await send({ type: "removeEntry", id });

  if (!response.ok) {
    toast(response.error || "Could not remove that lock.", "error");
    return;
  }

  applyState(response);
  toast("Lock removed");
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void refresh();
});

/* ------------------------------------------------------------------ */
/* Clock + periodic reconciliation                                     */
/* ------------------------------------------------------------------ */

window.setInterval(() => {
  const now = Date.now();
  const softEntries = entries.filter((entry) => entry.mode === MODE_SOFT);

  if (!softEntries.length) return;

  const justExpired = softEntries.find(
    (entry) => entry.expiresAt <= now && !expiredSeen.has(entry.id)
  );

  if (justExpired) {
    expiredSeen.add(justExpired.id);
    // Ask the worker to drop the network rule right away instead of
    // waiting for the next one-minute heartbeat.
    void refresh();
    return;
  }

  if (softEntries.some((entry) => entry.expiresAt > now)) render();
}, 1000);

window.setInterval(() => {
  void refresh();
}, 15000);

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

setMode(MODE_STRICT);
render();
void refresh();
els.site.focus();
