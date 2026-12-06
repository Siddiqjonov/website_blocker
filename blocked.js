/* Lockdown block page — plain script, no imports needed. */

(function () {
  "use strict";

  var params = new URLSearchParams(window.location.search);
  var rawMode = params.get("mode");
  var state = {
    host: (params.get("host") || "").toLowerCase(),
    mode: rawMode === "soft" ? "soft" : rawMode === "strict" ? "strict" : null,
    until: Number(params.get("until")) || null,
  };

  var els = {
    title: document.getElementById("title"),
    site: document.getElementById("site"),
    desc: document.getElementById("desc"),
    timer: document.getElementById("timer"),
    timerValue: document.getElementById("timerValue"),
    back: document.getElementById("back"),
    cont: document.getElementById("continue"),
  };

  var ticker = null;
  var reconciled = false;

  function clock(ms) {
    var total = Math.max(0, Math.ceil(ms / 1000));
    var days = Math.floor(total / 86400);
    var hours = Math.floor((total % 86400) / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    var pad = function (n) {
      return String(n).padStart(2, "0");
    };

    if (days > 0) return days + "d " + pad(hours) + "h " + pad(minutes) + "m";
    return pad(hours) + ":" + pad(minutes) + ":" + pad(seconds);
  }

  function asOpen() {
    document.body.classList.remove("is-strict", "is-soft");
    document.body.classList.add("is-open");

    els.title.textContent = "Lock lifted";
    els.desc.textContent =
      "The timer is over. This site is unlocked again — head back whenever you're ready.";
    els.timer.hidden = true;
    els.cont.hidden = false;

    if (ticker) {
      window.clearInterval(ticker);
      ticker = null;
    }

    // Make the background drop the network rule right now.
    if (!reconciled) {
      reconciled = true;
      try {
        chrome.runtime.sendMessage({ type: "reconcile" }).catch(function () {});
      } catch (err) {
        /* extension context gone */
      }
    }
  }

  function paint() {
    if (!state.host) {
      // Should not happen, but stay useful.
      els.title.textContent = "Site locked";
      els.desc.textContent =
        "This site is on your Lockdown list. Open the Lockdown popup to see the details.";
      els.site.textContent = "";
      els.timer.hidden = true;
      return;
    }

    els.site.textContent = state.host;

    if (state.mode === "strict") {
      document.body.classList.remove("is-soft", "is-open");
      document.body.classList.add("is-strict");
      els.title.textContent = "Permanently locked";
      els.desc.textContent =
        "This site is on your strict list. It will not open again while Lockdown is installed — there is no override.";
      els.timer.hidden = true;
      return;
    }

    document.body.classList.remove("is-strict", "is-open");
    document.body.classList.add("is-soft");
    els.title.textContent = "Taking a break";

    if (!state.until) {
      els.desc.textContent =
        "This site is temporarily locked. Open the Lockdown popup to see how long is left.";
      els.timer.hidden = true;
      return;
    }

    els.desc.textContent =
      "This site is locked for a while. It will open automatically when the timer ends.";
    els.timer.hidden = false;

    var update = function () {
      var remaining = state.until - Date.now();
      if (remaining <= 0) {
        asOpen();
        return;
      }
      els.timerValue.textContent = clock(remaining);
    };

    update();
    if (ticker) window.clearInterval(ticker);
    if (state.until > Date.now()) {
      ticker = window.setInterval(update, 500);
    }
  }

  async function fallbackInfo() {
    try {
      var info = await chrome.runtime.sendMessage({ type: "getBlockInfo" });
      if (info && info.ok && info.found) {
        state.host = info.host;
        state.mode = info.mode;
        state.until = info.expiresAt || null;
      }
    } catch (err) {
      /* nothing else we can do */
    }
  }

  els.back.addEventListener("click", function () {
    if (window.history.length > 1) {
      window.history.back();
    } else {
      window.close();
    }
  });

  els.cont.addEventListener("click", async function () {
    try {
      await chrome.runtime.sendMessage({ type: "reconcile" });
    } catch (err) {
      /* fine — the heartbeat will catch up */
    }
    window.location.replace("https://" + state.host + "/");
  });

  (async function init() {
    if (!state.host || state.mode === null) {
      await fallbackInfo();
    }
    paint();
  })();
})();
