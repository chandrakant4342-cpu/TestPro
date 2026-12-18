/**
 * TestPro Online-Only Enforcement Guard (js/online-only.js)
 * ---------------------------------------------------------------------------
 * Monitors navigator.onLine and online/offline events, verifies live server
 * connectivity with a no-store fetch to ./data/tests.json before starting or
 * submitting any test, displays #offlineBlockBanner, and disables test
 * start/submit actions while offline.
 */

const CONNECTIVITY_URL = "./data/tests.json";
const FALLBACK_CONNECTIVITY_URL = "./manifest.json";
const PROBE_TIMEOUT_MS = 10000;

let isCurrentlyOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
const statusListeners = new Set();

function syncOfflineUI(online) {
  isCurrentlyOnline = Boolean(online);
  const banner = document.getElementById("offlineBlockBanner");
  if (banner) {
    banner.hidden = isCurrentlyOnline;
  }

  document.body?.classList.toggle("is-offline", !isCurrentlyOnline);

  document.querySelectorAll("[data-requires-online='true']").forEach((btn) => {
    if (btn.id === "startExamBtn") {
      const consent = document.getElementById("instrReadyCheck");
      btn.disabled = !isCurrentlyOnline || (consent ? !consent.checked : false);
    } else {
      btn.disabled = !isCurrentlyOnline;
    }
  });
}

function notifyListeners(online) {
  statusListeners.forEach((cb) => {
    try {
      cb(online);
    } catch (err) {
      console.error("[TestPro OnlineOnly] Status listener error:", err);
    }
  });
}

export async function checkLiveConnectivity() {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    syncOfflineUI(false);
    return false;
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  try {
    const res = await fetch(`${CONNECTIVITY_URL}?_ping=${Date.now()}`, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal
    });
    if (res && res.ok) {
      syncOfflineUI(true);
      return true;
    }
    // Fallback probe so a transient CDN/manifest glitch doesn't falsely show "No Internet"
    if (typeof navigator === "undefined" || navigator.onLine !== false) {
      const fb = await fetch(`${FALLBACK_CONNECTIVITY_URL}?_ping=${Date.now()}`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal
      }).catch(() => null);
      if (fb && fb.ok) {
        syncOfflineUI(true);
        return true;
      }
    }
    const stillOnline = typeof navigator !== "undefined" && navigator.onLine !== false && res?.status !== 503;
    syncOfflineUI(stillOnline);
    return stillOnline;
  } catch {
    const hasNavOnline = typeof navigator !== "undefined" && navigator.onLine === true;
    syncOfflineUI(false);
    return hasNavOnline ? false : false;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export function reportOffline() {
  syncOfflineUI(false);
  notifyListeners(false);
}

export async function requireOnlineForTest(actionLabel = "continue", { onNotify } = {}) {
  const online = await checkLiveConnectivity();
  notifyListeners(online);

  if (!online && onNotify) {
    onNotify(`You are offline. Reconnect to ${actionLabel}.`);
  }
  return online;
}

export function isAppOnline() {
  return isCurrentlyOnline;
}

export function refreshOnlineButtons() {
  syncOfflineUI(isCurrentlyOnline);
}

export function initOnlineOnlyEnforcement({ onStatusChange, onNotify } = {}) {
  if (typeof onStatusChange === "function") {
    statusListeners.add(onStatusChange);
  }

  const handleOffline = () => {
    syncOfflineUI(false);
    notifyListeners(false);
    if (onNotify) onNotify("Connection lost. Tests are disabled while offline.");
  };

  const handleOnline = async () => {
    const verified = await checkLiveConnectivity();
    notifyListeners(verified);
    if (verified && onNotify) {
      onNotify("Back online! You can start and submit tests.");
    }
  };

  window.addEventListener("offline", handleOffline);
  window.addEventListener("online", handleOnline);

  const retryBtn = document.getElementById("retryOnlineBtn");
  if (retryBtn) {
    retryBtn.addEventListener("click", async () => {
      retryBtn.disabled = true;
      retryBtn.textContent = "Checking...";
      const ok = await checkLiveConnectivity();
      notifyListeners(ok);
      retryBtn.disabled = false;
      retryBtn.textContent = "Retry";
      if (onNotify) {
        onNotify(ok ? "Connection restored!" : "Still offline. Please check your internet.");
      }
    });
  }

  // Initial sync + live verification
  syncOfflineUI(typeof navigator !== "undefined" ? navigator.onLine !== false : true);
  checkLiveConnectivity().then((ok) => notifyListeners(ok));

  return {
    checkLiveConnectivity,
    requireOnlineForTest: (label) => requireOnlineForTest(label, { onNotify }),
    refreshOnlineButtons,
    isOnline: isAppOnline
  };
}
