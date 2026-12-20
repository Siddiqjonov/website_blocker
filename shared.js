/**
 * Shared helpers used by the background worker, popup and block page.
 */

export const MODE_STRICT = "strict";
export const MODE_SOFT = "soft";
export const MODE_SCHEDULE = "schedule";

/**
 * Turn whatever the user typed into a bare, blockable hostname.
 * Accepts "youtube.com", "https://www.youtube.com/watch?v=1", "m.youtube.com:443", etc.
 * Returns null when the input is not a usable domain.
 */
export function normalizeHost(input) {
  if (typeof input !== "string") return null;

  let value = input.trim().toLowerCase();
  if (!value) return null;

  // Drop the scheme ("https://", "chrome://", ...).
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");

  // Drop everything from the first path / query / hash character.
  value = value.split(/[/?#]/)[0];

  // Drop a leading "user:pass@".
  value = value.replace(/^[^@]*@/, "");

  // Drop a trailing port.
  value = value.replace(/:\d+$/, "");

  // Drop trailing dots (FQDN form).
  value = value.replace(/\.+$/, "");

  // "www." is always covered by the bare domain, because sub-domains match too.
  if (value.startsWith("www.")) value = value.slice(4);

  if (value === "localhost") return value;

  const domain =
    /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

  return domain.test(value) ? value : null;
}

/** True when a soft lock's timer has finished (strict and scheduled locks never expire). */
export function isExpired(entry, now = Date.now()) {
  return (
    entry?.mode === MODE_SOFT &&
    typeof entry.expiresAt === "number" &&
    entry.expiresAt <= now
  );
}

/** True while the entry is actively blocking. */
export function isLocked(entry, now = Date.now()) {
  if (!entry) return false;
  if (entry.mode === MODE_STRICT) return true;
  if (entry.mode === MODE_SCHEDULE) return isScheduleActive(entry, now);
  return !isExpired(entry, now);
}

/* ------------------------------------------------------------------ */
/* Daily schedules                                                     */
/* ------------------------------------------------------------------ */

/** Minutes since local midnight, e.g. 21:30 -> 1290. */
export function minutesOfDay(date = new Date()) {
  return date.getHours() * 60 + date.getMinutes();
}

/** True when `value` is a usable minute-of-day (0..1439). */
export function validMinute(value) {
  return Number.isInteger(value) && value >= 0 && value < 1440;
}

/**
 * True while a daily window covers `now`.
 * A start later than the end means the window crosses midnight
 * (21:00 -> 08:00 blocks overnight).
 */
export function isScheduleActive(entry, now = Date.now()) {
  if (entry?.mode !== MODE_SCHEDULE) return false;
  const start = entry.startMinutes;
  const end = entry.endMinutes;
  if (!validMinute(start) || !validMinute(end) || start === end) return false;

  const minute = minutesOfDay(new Date(now));
  return start < end
    ? minute >= start && minute < end
    : minute >= start || minute < end;
}

/** Timestamp of the next boundary (window opens or closes) for a schedule entry. */
export function nextScheduleChange(entry, now = Date.now()) {
  const target = isScheduleActive(entry, now)
    ? entry.endMinutes
    : entry.startMinutes;
  return nextOccurrence(target, now);
}

/** Next timestamp the local clock reads `minutes` past midnight. */
export function nextOccurrence(minutes, now = Date.now()) {
  const date = new Date(now);
  date.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  if (date.getTime() <= now) date.setDate(date.getDate() + 1);
  return date.getTime();
}

/** "21:05" from 1265. */
export function formatMinutes(minutes) {
  const value = ((Math.round(Number(minutes)) % 1440) + 1440) % 1440;
  const hours = Math.floor(value / 60);
  const mins = value % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

/** Length of a blocked window in minutes (handles windows past midnight). */
export function windowMinutes(start, end) {
  const diff = end - start;
  return diff > 0 ? diff : diff + 1440;
}

/** Human-friendly remaining time, e.g. "2h 14m", "3m 12s", "45s". */
export function formatCountdown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";

  const total = Math.ceil(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/** Human-friendly length, e.g. "8 hours", "30 minutes". */
export function formatHours(hours) {
  const value = Number(hours);
  if (!Number.isFinite(value) || value <= 0) return "0 minutes";
  if (value < 1) {
    const minutes = Math.round(value * 60);
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  const rounded = Math.round(value * 10) / 10;
  return `${rounded} hour${rounded === 1 ? "" : "s"}`;
}
