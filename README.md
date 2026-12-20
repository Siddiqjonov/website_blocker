# Lockdown — Strict Website Blocker

A Chrome extension (Manifest V3) that locks websites so you **cannot** open them.

Three modes:

- **Strict** — permanent. Once added, the site can never be opened or removed again.
  Strict hosts are kept in three independent copies and self-heal if storage is tampered with.
- **Soft** — temporary. The site is blocked for a chosen number of hours
  (15 minutes to 1 year), then unlocks automatically.
- **Schedule** — daily. The site is blocked during a repeating time window
  (for example every day from 21:00 to 08:00). No day picker: the window is the
  same every day, and a start later than the end simply crosses midnight. You
  enter the blocked window; the open time is whatever is outside it.

## Load it locally

1. Open `chrome://extensions`
2. Turn on **Developer mode**
3. Click **Load unpacked** and select this folder

## Notes

- **Reset all locks** in the popup wipes every lock (strict included) and all of
  its backup copies. It is the only way to undo a strict lock, and it cannot be
  undone.
- Unpacked extensions do **not** sync between devices. To use it on another
  computer you must copy the folder and load it there, or publish it to the
  Chrome Web Store.
- A user can still bypass any extension by disabling it in `chrome://extensions`,
  using Incognito, or using a fresh browser profile. True enforcement that
  survives those requires Chrome enterprise policy (`BlockedURLs`).

## Files

| File | Purpose |
| --- | --- |
| `manifest.json` | MV3 manifest, permissions, icons |
| `background.js` | Service worker: state, strict lock healing, DNR rules |
| `shared.js` | Host normalization, mode and time helpers |
| `popup.html`, `popup.css`, `popup.js` | Extension popup UI |
| `blocked.html`, `blocked.css`, `blocked.js` | Friendly block page with countdown |
| `icons/` | Extension icons (regenerate with `make-icons.ps1`) |
