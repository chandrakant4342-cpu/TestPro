const CACHE_NAME = "testpro-pwa-v75";
const APP_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/styles.css",
  "./js/config.js",
  "./js/auth.js",
  "./js/profile-auth.js",
  "./js/landing-gate.js",
  "./js/online-only.js",
  "./js/translator.js",
  "./js/pdf-report.js",
  "./js/scorecard.js",
  "./js/exam.js",
  "./js/app.js",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/ssc-exam.png",
  "./icons/railway-exam.png",
  "./icons/state-exams-emblem.png",
  "./icons/up-police.png"
];

function isTestsRequest(url) {
  return url.origin === self.location.origin && /\/data\/.+\.json$/i.test(url.pathname);
}

function isFirebaseSdkCdnRequest(url) {
  return url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/");
}

function isAuthOrFirebaseRequest(url) {
  if (
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com" ||
    url.hostname === "translate.googleapis.com"
  ) {
    return false;
  }
  if (isFirebaseSdkCdnRequest(url)) {
    return false;
  }
  return (
    url.hostname.includes("firebase") ||
    url.hostname.includes("googleapis.com") ||
    url.hostname.includes("gstatic.com") ||
    url.hostname.includes("accounts.google.com") ||
    url.hostname.includes("googleusercontent.com")
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Versioned Firebase SDK modules: allow fast browser HTTP cache when online, 503 if offline
  if (isFirebaseSdkCdnRequest(url)) {
    event.respondWith(
      fetch(request).catch(() =>
        new Response(
          JSON.stringify({
            error: "Service Unavailable: Internet connection required."
          }),
          {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "application/json" }
          }
        )
      )
    );
    return;
  }

  // Never serve data/tests.json or Firebase/Google Auth from offline cache
  if (isTestsRequest(url) || isAuthOrFirebaseRequest(url)) {
    event.respondWith(
      fetch(request, { cache: "no-store" }).catch(() =>
        new Response(
          JSON.stringify({
            error: "Service Unavailable: Internet connection required."
          }),
          {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "application/json" }
          }
        )
      )
    );
    return;
  }

  if (
    url.origin !== self.location.origin &&
    url.hostname !== "fonts.googleapis.com" &&
    url.hostname !== "fonts.gstatic.com"
  ) {
    return;
  }

  // Network-first (no-store) for app shell HTML/CSS/JS so stale cache never triggers false "No Internet"
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(request, { cache: "no-store" })
        .then((response) => {
          if (request.mode === "navigate" && response && response.status === 404) {
            return caches.match("./index.html", { ignoreSearch: true }).then((cachedShell) =>
              cachedShell || fetch("./index.html", { cache: "no-store" }).catch(() => response)
            );
          }
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then((cached) => {
            if (cached) return cached;
            if (request.mode === "navigate") {
              return caches.match("./index.html", { ignoreSearch: true });
            }
            return new Response("", { status: 503, statusText: "Offline" });
          })
        )
    );
    return;
  }

  // Stale-while-revalidate for Google Fonts
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => {
          if (cached) return cached;
          if (request.mode === "navigate") {
            return caches.match("./index.html");
          }
          return new Response("", { status: 503, statusText: "Offline" });
        });

      return cached || networkFetch;
    })
  );
});
