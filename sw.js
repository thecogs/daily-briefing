/*
 * Service worker for Daily Briefing: makes the app installable and lets it open offline.
 * Registered by index.html as "./sw.js", so its scope is wherever the site lives (/daily-briefing/ on
 * GitHub Pages, / locally). Every URL below is relative to that scope.
 *
 * - App shell, code, styles and small JSON (courses, stories, facts, verses, Mass readings): network
 *   first, so a deploy shows up on the next load; the cached copy is used offline or when the network
 *   takes more than a few seconds.
 * - data/bible/*.json: cache first in its own cache (large and never changing), filled as chapters are
 *   opened or downloaded for offline.
 * - Never touched: other origins (Supabase, PoetryDB, the crossword player), anything but GET, and
 *   sign-in callbacks (?code=, error=, access_token=), which go straight to the network.
 *
 * Bump VERSION when the CORE or OPTIONAL lists change or to clear old shell caches. Bump BIBLE_VERSION only if
 * the Bible files themselves change.
 */
"use strict";

var VERSION = "2026-12-12.edition-5";
var BIBLE_VERSION = "1";
// Cache names carry this app's scope, so clean-up can never touch another app's caches on the same origin
// (GitHub Pages serves several project sites from one origin).
var PREFIX = "daily-briefing:" + new URL(self.registration.scope).pathname + ":";
var SHELL_CACHE = PREFIX + "shell:" + VERSION;
var BIBLE_CACHE = PREFIX + "bible:" + BIBLE_VERSION;
var NETWORK_TIMEOUT = 4000;

// The app shell: every file the page needs to start. All of them must cache, or this version doesn't
// install at all and the previous one (with its complete cache) stays in charge.
var CORE = [
  "./", "index.html", "state.js", "motion.js", "folio.css", "history.css", "history.js", "practice.js", "run.js", "markets.js", "alpine.svg", "fuji.svg", "finder.js", "dispatch.js", "french-play.js", "learn.js", "learn.css", "today-extras.css", "shell.css",
  "vendor/supabase-js-2.117.2.js", "manifest.webmanifest",
  "bible.js", "bible.css", "mass.js", "mass.css", "deck.js", "deck.css"
];
// Content worth having offline from the first visit, best effort: anything missed is cached the first
// time the app fetches it.
var OPTIONAL = [
  "study-lamp.jpg", "harbor-day.jpg", "harbor-night.jpg", "walnut.jpg",
  "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png",
  "courses/index.json", "data/verses.json", "data/french-stories.json", "data/poems.json", "data/facts.json"
];

function scoped(path) { return new URL(path, self.registration.scope).href; }
function fresh(path) { return new Request(scoped(path), { cache: "reload" }); }

self.addEventListener("install", function (event) {
  event.waitUntil(caches.open(SHELL_CACHE).then(function (cache) {
    // addAll is all or nothing: one missing core file rejects the install.
    return cache.addAll(CORE.map(fresh)).then(function () {
      var optional = OPTIONAL.map(function (p) { return cache.add(fresh(p)).catch(function () {}); });
      // Courses listed in courses/index.json, so Learn works offline from the first visit.
      var courses = fetch(fresh("courses/index.json"))
        .then(function (r) { return r.ok ? r.json() : { courses: [] }; })
        .then(function (idx) {
          var ids = idx && Array.isArray(idx.courses) ? idx.courses : [];
          return Promise.all(ids.filter(function (id) { return /^[a-z0-9-]+$/.test(id); }).map(function (id) {
            return cache.add(fresh("courses/" + id + ".json")).catch(function () {});
          }));
        }).catch(function () {});
      return Promise.all(optional.concat([courses]));
    });
  }).then(function () {
    return self.skipWaiting();
  }));
  // No clean-up on failure: addAll changes nothing unless every core file arrived, and this cache can be the
  // one the active worker is using (if sw.js changed without a VERSION bump). The install just fails.
});

self.addEventListener("activate", function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    // Only this app's own older caches, in this scope.
    return Promise.all(keys.filter(function (k) {
      return (k.indexOf(PREFIX + "shell:") === 0 && k !== SHELL_CACHE) || (k.indexOf(PREFIX + "bible:") === 0 && k !== BIBLE_CACHE);
    }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function isAuthCallback(url) {
  return /[?&](code|error|error_description)=/.test(url.search) || url.href.indexOf("access_token=") !== -1;
}
// Keep the worker alive for a cache write. After the response has gone out the event may no longer
// accept waitUntil; the write still happens, just unguarded.
function keepAlive(event, promise) {
  try { event.waitUntil(promise); } catch (e) {}
  return promise;
}
function cacheable(response) { return response && response.ok && response.status === 200 && response.type === "basic"; }

// Network first: fresh when online, cached when not (or when the network stalls past NETWORK_TIMEOUT
// and a cached copy exists; the network answer still refreshes the cache when it lands).
function networkFirst(event, cacheKey) {
  var request = event.request;
  return caches.open(SHELL_CACHE).then(function (cache) {
    var network = fetch(request).then(function (response) {
      if (cacheable(response)) {
        var copy = response.clone();
        keepAlive(event, cache.put(cacheKey || request, copy).catch(function () {}));
      }
      return response;
    });
    var cached = function () {
      return cache.match(cacheKey || request, { ignoreSearch: !!cacheKey }).then(function (hit) {
        return hit || (request.mode === "navigate" ? cache.match(scoped("./")).then(function (h) { return h || cache.match(scoped("index.html")); }) : undefined);
      });
    };
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        cached().then(function (hit) { if (hit && !settled) { settled = true; resolve(hit); } });
      }, NETWORK_TIMEOUT);
      network.then(function (response) {
        clearTimeout(timer);
        if (settled) return;
        if (response.ok || response.type === "opaqueredirect") { settled = true; resolve(response); return; }
        // A server error with a good copy on hand: use the copy.
        cached().then(function (hit) { settled = true; resolve(hit || response); });
      }, function (err) {
        clearTimeout(timer);
        cached().then(function (hit) {
          if (settled) return;
          settled = true;
          if (hit) resolve(hit); else reject(err);
        });
      });
    });
  });
}

function cacheFirst(event) {
  var request = event.request;
  return caches.open(BIBLE_CACHE).then(function (cache) {
    return cache.match(request, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(request).then(function (response) {
        if (cacheable(response)) {
          var copy = response.clone();
          keepAlive(event, cache.put(request.url.split("?")[0], copy).catch(function () {}));
        }
        return response;
      });
    });
  });
}

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;              // Supabase, PoetryDB, crossword, anything else
  var scope = new URL(self.registration.scope);
  if (url.pathname.indexOf(scope.pathname) !== 0) return;       // outside this app
  if (isAuthCallback(url)) return;                               // OAuth callbacks go straight to the network
  if (request.headers.has("range")) return;
  var path = url.pathname.slice(scope.pathname.length);
  if (path === "sw.js") return;

  if (/^data\/bible\/.+\.json$/.test(path)) { event.respondWith(cacheFirst(event)); return; }
  // Pages are stored under the scope URL so any deep link (#learn/..., #bible/...) opens offline.
  if (request.mode === "navigate") { event.respondWith(networkFirst(event, scoped(path === "" || path === "index.html" ? "./" : path))); return; }
  event.respondWith(networkFirst(event));
});
