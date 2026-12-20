/* Lockdown block page — plain script, no imports needed. */

(function () {
  "use strict";

  var params = new URLSearchParams(window.location.search);
  var rawMode = params.get("mode");
  var startParam = params.get("start");
  var endParam = params.get("end");
  var state = {
    host: (params.get("host") || "").toLowerCase(),
    mode:
      rawMode === "soft"
        ? "soft"
        : rawMode === "strict"
          ? "strict"
          : rawMode === "schedule"
            ? "schedule"
            : null,
    until: Number(params.get("until")) || null,
    start: startParam === null ? null : Number(startParam),
    end: endParam === null ? null : Number(endParam),
  };

  var els = {
    title: document.getElementById("title"),
    site: document.getElementById("site"),
    desc: document.getElementById("desc"),
    timer: document.getElementById("timer"),
    timerLabel: document.getElementById("timerLabel"),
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

  function minutesOfDay(date) {
    return date.getHours() * 60 + date.getMinutes();
  }

  function validMinute(value) {
    return (
      typeof value === "number" &&
      isFinite(value) &&
      Math.floor(value) === value &&
      value >= 0 &&
      value < 1440
    );
  }

  function scheduleActive(start, end, now) {
    var minute = minutesOfDay(new Date(now));
    return start < end
      ? minute >= start && minute < end
      : minute >= start || minute < end;
  }

  function atMinute(target, now) {
    var date = new Date(now);
    date.setHours(Math.floor(target / 60), target % 60, 0, 0);
    if (date.getTime() <= now) date.setDate(date.getDate() + 1);
    return date.getTime();
  }

  function label(minutes) {
    var pad = function (n) {
      return String(n).padStart(2, "0");
    };
    return pad(Math.floor(minutes / 60)) + ":" + pad(minutes % 60);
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

  function paintSchedule() {
    if (
      !validMinute(state.start) ||
      !validMinute(state.end) ||
      state.start === state.end
    ) {
      document.body.classList.remove("is-strict", "is-open");
      document.body.classList.add("is-soft");
      els.title.textContent = "Scheduled lockdown";
      els.desc.textContent =
        "This site is blocked on a daily schedule. Open the Lockdown popup to see the details.";
      els.timer.hidden = true;
      return;
    }

    if (ticker) {
      window.clearInterval(ticker);
      ticker = null;
    }

    var update = function () {
      var now = Date.now();

      if (scheduleActive(state.start, state.end, now)) {
        document.body.classList.remove("is-open", "is-strict");
        document.body.classList.add("is-soft");
        els.title.textContent = "Scheduled lockdown";
        els.desc.textContent =
          "Blocked every day from " +
          label(state.start) +
          " to " +
          label(state.end) +
          ".";
        els.timer.hidden = false;
        els.timerLabel.textContent = "Unlocks in";
        els.timerValue.textContent = clock(atMinute(state.end, now) - now);
        els.cont.hidden = true;
        return;
      }

      document.body.classList.remove("is-soft", "is-strict");
      document.body.classList.add("is-open");
      els.title.textContent = "Lock lifted";
      els.desc.textContent =
        "You're outside the blocked window (" +
        label(state.start) +
        " → " +
        label(state.end) +
        ").";
      els.timer.hidden = false;
      els.timerLabel.textContent = "Locks again in";
      els.timerValue.textContent = clock(atMinute(state.start, now) - now);
      els.cont.hidden = false;

      if (!reconciled) {
        reconciled = true;
        try {
          chrome.runtime.sendMessage({ type: "reconcile" }).catch(function () {});
        } catch (err) {
          /* extension context gone */
        }
      }
    };

    update();
    ticker = window.setInterval(update, 500);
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

    if (state.mode === "schedule") {
      paintSchedule();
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
        state.start =
          typeof info.startMinutes === "number" ? info.startMinutes : null;
        state.end = typeof info.endMinutes === "number" ? info.endMinutes : null;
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
