/*
 * Service worker for Daily Briefing: makes the app installable and lets it open offline.
 * Registered by index.html as "./sw.js", so its scope is wherever the site lives (/daily-briefing/ on
 * GitHub Pages, / locally). Every URL below is relative to that scope.
 *
 * - App shell, code, styles and small JSON (courses, stories, facts, verses, Mass readings): network
 *   first, so a deploy shows up on the next load; the cached copy is used offline or when the network
 *   takes more than a few seconds.
 * - data/bible/*.json: cache first in its own cache (large and never changing), prepared for a few
 *   initial readings and filled as books are opened or downloaded for offline.
 * - Never touched: other origins (Supabase, PoetryDB, the crossword player), anything but GET, and
 *   sign-in callbacks (?code=, error=, access_token=), which go straight to the network.
 *
 * Bump VERSION when the CORE or OPTIONAL lists change or to clear old shell caches. Bump BIBLE_VERSION only if
 * the Bible files themselves change.
 */
"use strict";

var VERSION = "2026-12-18.planner-1";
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
  "./", "index.html", "state.js", "motion.js", "folio.css", "history.css", "history.js", "practice.js", "run.js", "markets.js", "alpine.svg", "fuji.svg", "finder.js", "vault.js", "recall.js", "dispatch.js", "quickentry.js", "quickadd.js", "weather.js", "gcal.js", "gcal.css", "filters.js", "planner-ui.js", "planner.css", "shutdown.js", "shutdown.css", "focus.js", "focus.css", "streak.js", "weekreview.js", "review.js", "review.css", "monthgrid.js", "month.js", "month.css", "french-play.js", "learn.js", "learn.css", "today-extras.css", "shell.css",
  "riviera.js", "vendor/dm-sans.woff2", "vendor/instrument-serif.woff2", "vendor/instrument-serif-italic.woff2",
  "vendor/supabase-js-2.117.2.js", "manifest.webmanifest",
  "bible.js", "bible.css", "mass.js", "mass.css", "deck.js", "deck.css"
];
// Content worth having offline from the first visit, best effort: anything missed is cached the first
// time the app fetches it.
var OPTIONAL = [
  ...Array.from({length:24}, (_,i) => "riviera/" + i + ".webp"),
  "study-lamp.jpg", "harbor-day.jpg", "harbor-night.jpg", "walnut.jpg",
  "icons/almanac.svg", "icons/almanac-192.png", "icons/almanac-512.png", "icons/almanac-touch.png",
  "data/verses.json", "data/french-stories.json", "data/poems.json", "data/facts.json", "data/lesson-sources.json"
];

function scoped(path) { return new URL(path, self.registration.scope).href; }
function fresh(path) { return new Request(scoped(path), { cache: "reload" }); }

// Download the index, the first book and Psalms once. Warm the Mass calendar
// and only the books referenced by today's mapped readings, best effort.
// The keys here are local content files. No profile or reading history enters a URL.
async function prepareReadings(shell, optionalRequest) {
  const date=new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"})
    .formatToParts(new Date()).reduce((p,x)=>{p[x.type]=x.value;return p;},{});
  const key=date.year+"-"+date.month+"-"+date.day;
  const books=new Set(["index","genesis","psalms"]);
  const calendar="data/mass/"+date.year+".json";
  try {
    const response=await fetch(optionalRequest(calendar));
    if (cacheable(response)) {
      await shell.put(scoped(calendar),response.clone());
      const item=(await response.json())[key];
      const collect=group=>{
        for (const reading of group?.readings||[]) {
          for (const range of reading.dr||[]) {
            if (typeof range?.book==="string" && /^[a-z0-9-]+$/.test(range.book)) books.add(range.book);
          }
        }
      };
      collect(item);
      for(const group of item?.masses||[]) collect(group);
    }
  } catch (_) { /* The reader can fetch the calendar again online. */ }
  const cache=await caches.open(BIBLE_CACHE);
  await Promise.all([...books].map(async id=>{
    const url="data/bible/"+id+".json";
    if (!(await cache.match(scoped(url)))) await cache.add(optionalRequest(url)).catch(()=>{});
  }));
}

self.addEventListener("install", function (event) {
  event.waitUntil(caches.open(SHELL_CACHE).then(function (cache) {
    // addAll is all or nothing: one missing core file rejects the install.
    return cache.addAll(CORE.map(fresh)).then(function () {
      // Optional files share a deadline. A slow book must not hold up a
      // complete replacement shell. Missed files can still load on demand.
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),12000);
      const optionalRequest=path=>new Request(scoped(path),{cache:"reload",signal:controller.signal});
      var optional = OPTIONAL.map(function (p) { return cache.add(optionalRequest(p)).catch(function () {}); });
      // Courses listed in courses/index.json, so Learn works offline from the first visit.
      var courses = fetch(optionalRequest("courses/index.json"))
        .then(async function (r) {
          if (!cacheable(r)) return { courses: [] };
          await cache.put(scoped("courses/index.json"),r.clone()).catch(function () {});
          return r.json();
        })
        .then(function (idx) {
          var ids = idx && Array.isArray(idx.courses) ? idx.courses : [];
          return Promise.all(ids.filter(function (id) { return typeof id==="string" && /^[a-z0-9-]+$/.test(id); }).map(function (id) {
            return cache.add(optionalRequest("courses/" + id + ".json")).catch(function () {});
          }));
        }).catch(function () {});
      return Promise.all(optional.concat([courses,prepareReadings(cache,optionalRequest).catch(function () {})])).finally(()=>clearTimeout(timer));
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
  return caches.open(SHELL_CACHE).catch(function () { return null; }).then(function (cache) {
    if (!cache) return fetch(request);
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
      }).catch(function () { return undefined; });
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
  return caches.open(BIBLE_CACHE).catch(function () { return null; }).then(function (cache) {
    if (!cache) return fetch(request);
    return cache.match(request, { ignoreSearch: true }).catch(function () { return null; }).then(function (hit) {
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

// Count the current release's public content only. An interrupted course
// download should never make the account menu promise a full library.
async function inventory(name,path,field,folder) {
  const cache=await caches.open(name);
  const index=await cache.match(scoped(path));
  if (!index) return null;
  const entries=(await index.json())[field];
  if (!Array.isArray(entries)) return null;
  const ids=entries.map(e=>field==="books" ? e?.id : e).filter(id=>typeof id==="string" && /^[a-z0-9-]+$/.test(id));
  if (!ids.length) return null;
  const saved=new Set((await cache.keys()).map(r=>r.url));
  return [ids.filter(id=>saved.has(scoped(folder+id+".json"))).length,ids.length];
}
self.addEventListener("message", function (event) {
  if (event.data!=="offline-library" || !event.ports[0]) return;
  event.waitUntil(Promise.all([
    inventory(SHELL_CACHE,"courses/index.json","courses","courses/").catch(()=>null),
    inventory(BIBLE_CACHE,"data/bible/index.json","books","data/bible/").catch(()=>null)
  ]).then(counts=>event.ports[0].postMessage(counts)).catch(()=>event.ports[0].postMessage(null)));
});
