import {
  MODE_SCHEDULE,
  MODE_SOFT,
  MODE_STRICT,
  isLocked,
  isScheduleActive,
  nextScheduleChange,
  normalizeHost,
  validMinute,
} from "./shared.js";

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const STATE_KEY = "lockdown_state";
const VAULT_SYNC_KEY = "lockdown_vault";
const REDIRECT_MODE_KEY = "lockdown_redirect_mode";
const ALARM_NAME = "lockdown-heartbeat";
const SCHEDULE_ALARM = "lockdown-schedule";
const TAB_INFO_PREFIX = "lockdown_tab_";
const RULE_ID_BASE = 1000;
const REDIRECT_PRIORITY = 10;
const BLOCK_PRIORITY = 5;

const IDB_NAME = "lockdown-vault";
const IDB_STORE = "vault";
const IDB_KEY = "hosts";

/* ------------------------------------------------------------------ */
/* Tiny state machine helpers                                          */
/* ------------------------------------------------------------------ */

let redirectMode = "url";
let queue = Promise.resolve();
let entriesCache = null;
/** Schedule entries whose open tabs were already kicked in this window. */
const kickedSchedules = new Set();

/** Serialise every mutation so two panels can never race each other. */
function enqueue(task) {
  const run = queue.then(task);
  queue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function uid() {
  return `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/* ------------------------------------------------------------------ */
/* Durable strict vault (three independent copies)                     */
/* ------------------------------------------------------------------ */

async function readSyncVault() {
  try {
    const data = await chrome.storage.sync.get(VAULT_SYNC_KEY);
    const vault = data[VAULT_SYNC_KEY];
    return Array.isArray(vault)
      ? vault.filter((host) => typeof host === "string" && host)
      : [];
  } catch {
    return [];
  }
}

async function writeSyncVault(vault) {
  try {
    await chrome.storage.sync.set({ [VAULT_SYNC_KEY]: vault });
  } catch (err) {
    console.warn("[Lockdown] sync backup unavailable", err);
  }
}

function openVaultDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readIdbVault() {
  try {
    const db = await openVaultDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const request = tx.objectStore(IDB_STORE).get(IDB_KEY);
      request.onsuccess = () =>
        resolve(Array.isArray(request.result) ? request.result : []);
      request.onerror = () => reject(request.error);
    });
  } catch {
    return [];
  }
}

async function writeIdbVault(vault) {
  try {
    const db = await openVaultDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(vault, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("[Lockdown] offline backup unavailable", err);
  }
}

/* ------------------------------------------------------------------ */
/* State load / heal / save                                            */
/* ------------------------------------------------------------------ */

function sanitizeEntry(raw) {
  if (!raw || typeof raw !== "object") return null;

  const host = typeof raw.host === "string" ? raw.host.trim().toLowerCase() : "";
  if (!host) return null;

  // Unknown modes default to strict — fail closed.
  const mode =
    raw.mode === MODE_SOFT
      ? MODE_SOFT
      : raw.mode === MODE_SCHEDULE
        ? MODE_SCHEDULE
        : MODE_STRICT;

  const entry = {
    id: typeof raw.id === "string" && raw.id ? raw.id : uid(),
    host,
    mode,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    expiresAt:
      mode === MODE_SOFT && Number.isFinite(raw.expiresAt)
        ? raw.expiresAt
        : null,
  };

  if (mode === MODE_SCHEDULE) {
    const start = Number(raw.startMinutes);
    const end = Number(raw.endMinutes);
    // A schedule without a usable window would silently never block.
    if (!validMinute(start) || !validMinute(end) || start === end) return null;
    entry.startMinutes = start;
    entry.endMinutes = end;
  }

  return entry;
}

/**
 * Every strict host from every vault is forced back into the entry list.
 * Deleting a strict entry by hand therefore does not work: it heals.
 */
function healStrict(state, vaults) {
  let changed = false;
  const vault = new Set(state.vault);
  const now = Date.now();

  for (const list of vaults) {
    for (const host of list) {
      if (typeof host === "string" && host && !vault.has(host)) {
        vault.add(host);
        changed = true;
      }
    }
  }

  for (const host of vault) {
    const existing = state.entries.find((entry) => entry.host === host);
    if (!existing) {
      state.entries.push({
        id: uid(),
        host,
        mode: MODE_STRICT,
        createdAt: now,
        expiresAt: null,
      });
      changed = true;
    } else if (existing.mode !== MODE_STRICT || existing.expiresAt !== null) {
      existing.mode = MODE_STRICT;
      existing.expiresAt = null;
      changed = true;
    }
  }

  for (const entry of state.entries) {
    if (entry.mode === MODE_STRICT && !vault.has(entry.host)) {
      vault.add(entry.host);
      changed = true;
    }
  }

  state.vault = [...vault].sort();
  return changed;
}

async function loadState() {
  const [localData, syncVault, idbVault] = await Promise.all([
    chrome.storage.local.get([STATE_KEY, REDIRECT_MODE_KEY]),
    readSyncVault(),
    readIdbVault(),
  ]);

  if (localData[REDIRECT_MODE_KEY] === "path") redirectMode = "path";

  const raw = localData[STATE_KEY];
  const rawJson = raw === undefined ? "null" : JSON.stringify(raw);

  let entries = [];
  let vault = [];

  if (raw && typeof raw === "object") {
    if (Array.isArray(raw.entries)) {
      entries = raw.entries.map(sanitizeEntry).filter(Boolean);
    }
    if (Array.isArray(raw.vault)) {
      vault = raw.vault.filter(
        (host) => typeof host === "string" && host
      );
    }
  }

  // De-duplicate hosts, always keeping the strict record.
  const byHost = new Map();
  for (const entry of entries) {
    const previous = byHost.get(entry.host);
    if (!previous || (previous.mode !== MODE_STRICT && entry.mode === MODE_STRICT)) {
      byHost.set(entry.host, entry);
    }
  }

  const state = {
    version: 1,
    entries: [...byHost.values()],
    vault: [...new Set(vault)],
  };

  healStrict(state, [syncVault, idbVault]);

  return {
    state,
    rawJson,
    syncVaultJson: JSON.stringify(syncVault),
    idbVaultJson: JSON.stringify(idbVault),
  };
}

async function commit(loaded) {
  const { state } = loaded;

  const stateJson = JSON.stringify(state);
  if (stateJson !== loaded.rawJson) {
    await chrome.storage.local.set({ [STATE_KEY]: state });
  }

  const vaultJson = JSON.stringify(state.vault);
  if (vaultJson !== loaded.syncVaultJson) {
    await writeSyncVault(state.vault);
  }
  if (vaultJson !== loaded.idbVaultJson) {
    await writeIdbVault(state.vault);
  }

  await applyRules(state.entries);
}

/* ------------------------------------------------------------------ */
/* Declarative Net Request rules                                       */
/* ------------------------------------------------------------------ */

function blockedPageUrl(entry) {
  const params = new URLSearchParams({ host: entry.host, mode: entry.mode });
  if (entry.mode === MODE_SOFT && entry.expiresAt) {
    params.set("until", String(entry.expiresAt));
  }
  if (entry.mode === MODE_SCHEDULE) {
    params.set("start", String(entry.startMinutes));
    params.set("end", String(entry.endMinutes));
  }
  return `${chrome.runtime.getURL("blocked.html")}?${params.toString()}`;
}

function buildRules(entries) {
  const now = Date.now();
  const active = entries
    .filter((entry) => isLocked(entry, now))
    .sort((a, b) => a.host.localeCompare(b.host));

  const rules = [];

  active.forEach((entry, index) => {
    const id = RULE_ID_BASE + index * 2;

    // Top-level navigation -> friendly block page.
    rules.push({
      id,
      priority: REDIRECT_PRIORITY,
      action: {
        type: "redirect",
        redirect:
          redirectMode === "path"
            ? { extensionPath: "/blocked.html" }
            : { url: blockedPageUrl(entry) },
      },
      condition: {
        requestDomains: [entry.host],
        resourceTypes: ["main_frame"],
      },
    });

    // Everything else (iframes, scripts, images, XHR, websockets...) -> hard block.
    rules.push({
      id: id + 1,
      priority: BLOCK_PRIORITY,
      action: { type: "block" },
      condition: {
        requestDomains: [entry.host],
        excludedResourceTypes: ["main_frame"],
      },
    });
  });

  return rules;
}

function ruleKey(rule) {
  return JSON.stringify([
    rule.id,
    rule.priority ?? 1,
    rule.action?.type ?? null,
    rule.action?.redirect?.url ?? null,
    rule.action?.redirect?.extensionPath ?? null,
    rule.condition?.requestDomains ?? null,
    rule.condition?.resourceTypes ?? null,
    rule.condition?.excludedResourceTypes ?? null,
  ]);
}

function sameRules(existing, desired) {
  if (existing.length !== desired.length) return false;
  const left = existing.map(ruleKey).sort();
  const right = desired.map(ruleKey).sort();
  return left.every((key, index) => key === right[index]);
}

async function applyRulesInner(entries) {
  const desired = buildRules(entries);

  const [dynamic, session] = await Promise.all([
    chrome.declarativeNetRequest.getDynamicRules(),
    chrome.declarativeNetRequest.getSessionRules(),
  ]);

  // Dynamic rules survive restarts; session rules are a second, in-memory
  // copy that heals on every service-worker wake-up.
  if (!sameRules(dynamic, desired)) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: dynamic.map((rule) => rule.id),
      addRules: desired,
    });
  }

  if (!sameRules(session, desired)) {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: session.map((rule) => rule.id),
      addRules: desired,
    });
  }
}

async function applyRules(entries) {
  try {
    await applyRulesInner(entries);
  } catch (err) {
    // Some Chrome builds refuse redirect.url targets. Fall back to a plain
    // extensionPath redirect; the block page still works, just less specific.
    if (redirectMode !== "url") throw err;

    console.warn("[Lockdown] redirect.url unsupported, using extensionPath", err);
    redirectMode = "path";
    try {
      await chrome.storage.local.set({ [REDIRECT_MODE_KEY]: "path" });
    } catch {
      /* ignore */
    }
    await applyRulesInner(entries);
  }
}

/* ------------------------------------------------------------------ */
/* Sync = load + heal + persist + apply                                */
/* ------------------------------------------------------------------ */

/**
 * Wake up exactly when the next scheduled window opens or closes so the
 * block appears/disappears on the minute instead of the next heartbeat.
 */
async function scheduleNextChange(entries) {
  try {
    const next = entries
      .filter((entry) => entry.mode === MODE_SCHEDULE)
      .map((entry) => nextScheduleChange(entry))
      .filter((time) => Number.isFinite(time))
      .sort((a, b) => a - b)[0];

    if (!next) {
      await chrome.alarms.clear(SCHEDULE_ALARM);
      return;
    }

    // Chrome clamps very short alarms, so never ask for "right now".
    const when = Math.max(next, Date.now() + 30 * 1000);
    await chrome.alarms.create(SCHEDULE_ALARM, { when });
  } catch {
    /* alarms unavailable — the one-minute heartbeat still catches up */
  }
}

function sync() {
  return enqueue(async () => {
    entriesCache = null;
    const loaded = await loadState();
    await commit(loaded);
    entriesCache = loaded.state.entries;
    await scheduleNextChange(loaded.state.entries);
    kickActiveSchedules(loaded.state.entries);
  });
}

/**
 * When a daily window starts, open tabs of that site are reloaded so the
 * block actually takes effect instead of waiting for the next navigation.
 * Each entry is kicked once per active window (per worker lifetime).
 */
function kickActiveSchedules(entries) {
  const active = entries.filter(
    (entry) => entry.mode === MODE_SCHEDULE && isScheduleActive(entry)
  );
  const activeIds = new Set(active.map((entry) => entry.id));

  for (const id of [...kickedSchedules]) {
    if (!activeIds.has(id)) kickedSchedules.delete(id);
  }

  for (const entry of active) {
    if (kickedSchedules.has(entry.id)) continue;
    kickedSchedules.add(entry.id);
    void reloadTabsForHost(entry.host);
  }
}

/* ------------------------------------------------------------------ */
/* State payload / mutations                                           */
/* ------------------------------------------------------------------ */

function payload(state) {
  return {
    ok: true,
    now: Date.now(),
    entries: state.entries
      .map((entry) => ({ ...entry }))
      .sort((a, b) => a.host.localeCompare(b.host)),
  };
}

async function addEntry({ host, mode, hours, startMinutes, endMinutes }) {
  const normalized = normalizeHost(host);
  if (!normalized) {
    return {
      ok: false,
      error: "That doesn't look like a website. Try youtube.com",
    };
  }

  const loaded = await loadState();
  const already =
    loaded.state.entries.some((entry) => entry.host === normalized) ||
    loaded.state.vault.includes(normalized);

  if (already) {
    return { ok: false, error: `${normalized} is already locked.` };
  }

  const targetMode =
    mode === MODE_SOFT
      ? MODE_SOFT
      : mode === MODE_SCHEDULE
        ? MODE_SCHEDULE
        : MODE_STRICT;
  const now = Date.now();

  if (targetMode === MODE_STRICT) {
    loaded.state.entries.push({
      id: uid(),
      host: normalized,
      mode: MODE_STRICT,
      createdAt: now,
      expiresAt: null,
    });
    loaded.state.vault = [...new Set([...loaded.state.vault, normalized])].sort();
  } else if (targetMode === MODE_SCHEDULE) {
    const start = Number(startMinutes);
    const end = Number(endMinutes);
    if (!validMinute(start) || !validMinute(end)) {
      return { ok: false, error: "Pick a start and an end time." };
    }
    if (start === end) {
      return { ok: false, error: "Start and end must be different times." };
    }

    loaded.state.entries.push({
      id: uid(),
      host: normalized,
      mode: MODE_SCHEDULE,
      createdAt: now,
      expiresAt: null,
      startMinutes: start,
      endMinutes: end,
    });
  } else {
    const value = Number(hours);
    if (!Number.isFinite(value) || value <= 0) {
      return { ok: false, error: "Choose a length between 15 minutes and 1 year." };
    }
    if (value < 0.25) {
      return { ok: false, error: "The shortest soft lock is 15 minutes." };
    }
    if (value > 24 * 365) {
      return { ok: false, error: "The longest soft lock is 1 year." };
    }

    loaded.state.entries.push({
      id: uid(),
      host: normalized,
      mode: MODE_SOFT,
      createdAt: now,
      expiresAt: now + Math.round(value * 3600 * 1000),
    });
  }

  await commit(loaded);
  entriesCache = loaded.state.entries;

  // Kick any already-open tab over to the block page.
  void reloadTabsForHost(normalized);

  return payload(loaded.state);
}

async function removeEntry({ id }) {
  const loaded = await loadState();
  const entry = loaded.state.entries.find((item) => item.id === id);

  if (!entry) return { ok: false, error: "That lock no longer exists." };

  if (entry.mode === MODE_STRICT) {
    return {
      ok: false,
      error: "Strict locks are permanent. There is no per-site way to remove them.",
    };
  }

  if (isLocked(entry)) {
    return {
      ok: false,
      error:
        entry.mode === MODE_SCHEDULE
          ? "This site is inside its blocked hours. Remove it once the window ends."
          : "This site is still locked. Wait for the timer to finish.",
    };
  }

  loaded.state.entries = loaded.state.entries.filter((item) => item.id !== id);
  await commit(loaded);
  entriesCache = loaded.state.entries;

  return payload(loaded.state);
}

/**
 * Deliberate factory reset: wipes the entry list and every strict vault copy
 * (local state, sync vault, IndexedDB vault) so nothing heals back.
 */
async function resetAll() {
  const loaded = await loadState();

  loaded.state = { version: 1, entries: [], vault: [] };
  // Force all three copies to be rewritten, even if one already looks empty.
  loaded.rawJson = "null";
  loaded.syncVaultJson = "null";
  loaded.idbVaultJson = "null";

  await commit(loaded);
  entriesCache = [];

  try {
    const all = await chrome.storage.session.get(null);
    const keys = Object.keys(all).filter((key) => key.startsWith(TAB_INFO_PREFIX));
    if (keys.length) await chrome.storage.session.remove(keys);
  } catch {
    /* session storage unavailable */
  }

  await scheduleNextChange([]);
  kickedSchedules.clear();

  return payload(loaded.state);
}

async function reloadTabsForHost(host) {
  try {
    const tabs = await chrome.tabs.query({
      url: [`*://${host}/*`, `*://*.${host}/*`],
    });
    for (const tab of tabs) {
      if (typeof tab.id === "number") {
        // Ignoring errors: a tab may be gone or restricted.
        chrome.tabs.reload(tab.id).catch(() => {});
      }
    }
  } catch {
    /* pattern rejected (e.g. localhost) — nothing to reload */
  }
}

/* ------------------------------------------------------------------ */
/* Block-page fallback info                                            */
/* ------------------------------------------------------------------ */

async function getEntries() {
  if (entriesCache) return entriesCache;
  const loaded = await loadState();
  entriesCache = loaded.state.entries;
  return entriesCache;
}

async function recordBlockedNavigation(tabId, host, url) {
  try {
    const entries = await getEntries();
    const entry = entries.find(
      (item) => host === item.host || host.endsWith(`.${item.host}`)
    );
    if (!entry) return;
    if (!isLocked(entry)) return;

    await chrome.storage.session.set({
      [`${TAB_INFO_PREFIX}${tabId}`]: {
        host: entry.host,
        mode: entry.mode,
        until: entry.expiresAt,
        start: entry.startMinutes ?? null,
        end: entry.endMinutes ?? null,
        url,
        at: Date.now(),
      },
    });
  } catch {
    /* session storage unavailable — the query string still carries the info */
  }
}

async function getBlockInfo(sender) {
  const tabId = sender?.tab?.id;
  if (typeof tabId !== "number") return { ok: true, found: false };

  try {
    const key = `${TAB_INFO_PREFIX}${tabId}`;
    const data = await chrome.storage.session.get(key);
    const info = data?.[key];
    if (!info?.host) return { ok: true, found: false };

    const loaded = await loadState();
    const entry = loaded.state.entries.find(
      (item) => item.host === info.host
    );
    if (!entry) return { ok: true, found: false };

    return {
      ok: true,
      found: true,
      host: entry.host,
      mode: entry.mode,
      expiresAt: entry.expiresAt,
      startMinutes: entry.startMinutes ?? null,
      endMinutes: entry.endMinutes ?? null,
      now: Date.now(),
    };
  } catch {
    return { ok: true, found: false };
  }
}

/* ------------------------------------------------------------------ */
/* Message router                                                      */
/* ------------------------------------------------------------------ */

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "getState":
    case "reconcile":
      return enqueue(async () => {
        const loaded = await loadState();
        await commit(loaded);
        entriesCache = loaded.state.entries;
        await scheduleNextChange(loaded.state.entries);
        return payload(loaded.state);
      });

    case "addEntry":
      return enqueue(() => addEntry(message));

    case "removeEntry":
      return enqueue(() => removeEntry(message));

    case "resetAll":
      return enqueue(() => resetAll());

    case "getBlockInfo":
      return getBlockInfo(sender);

    default:
      return { ok: false, error: "Unknown request." };
  }
}

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

async function bootstrap() {
  try {
    const existing = await chrome.alarms.get(ALARM_NAME);
    if (!existing) {
      await chrome.alarms.create(ALARM_NAME, {
        delayInMinutes: 1,
        periodInMinutes: 1,
      });
    }
    await sync();
  } catch (err) {
    console.warn("[Lockdown] bootstrap failed", err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void bootstrap();
});

chrome.runtime.onStartup.addListener(() => {
  void bootstrap();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME || alarm.name === SCHEDULE_ALARM) void sync();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STATE_KEY]) void sync();
  if (areaName === "sync" && changes[VAULT_SYNC_KEY]) void sync();
});

chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0) return;
  if (!/^https?:/i.test(details.url)) return;

  let host;
  try {
    host = new URL(details.url).hostname.toLowerCase();
  } catch {
    return;
  }
  if (host.startsWith("www.")) host = host.slice(4);

  void recordBlockedNavigation(details.tabId, host, details.url);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((response) => sendResponse(response))
    .catch((err) =>
      sendResponse({ ok: false, error: err?.message || String(err) })
    );
  return true;
});

void bootstrap();
