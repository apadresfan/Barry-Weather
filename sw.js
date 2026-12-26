/* Barry Weather service worker: caches the app shell so Barry opens
   instantly and works on a weak connection. Weather data itself is
   always fetched live (and cached by the page in localStorage). */
var CACHE = "barry-weather-v14";
var SHELL = [
  "./",
  "index.html",
  "styles.css",
  "app.js",
  "barry-assets-1.js",
  "barry-assets-2.js",
  "barry-assets-3.js",
  "barry-assets-4.js",
  "barry-assets-5.js",
  "barry-assets-6.js",
  "barry-assets-7.js",
  "barry-assets.js",
  "manifest.json"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) { return cache.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return key === CACHE ? null : caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (event) {
  var url = new URL(event.request.url);
  // Weather APIs: always live, never from cache.
  if (url.origin !== self.location.origin) return;
  if (event.request.method !== "GET") return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then(function (cached) {
      var network = fetch(event.request).then(function (res) {
        if (res && res.ok) {
          var copy = res.clone();
          caches.open(CACHE).then(function (cache) { cache.put(event.request, copy); });
        }
        return res;
      }).catch(function () { return cached; });
      // App shell (page/styles/scripts): network first so updates show
      // on reload, cache only as offline fallback. Big Barry asset
      // chunks never change: cache first for those.
      if (/barry-assets/.test(url.pathname)) return cached || network;
      return network.then(function (res) { return res || cached; });
    })
  );
});
