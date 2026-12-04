/*
 * mass.js: the day's Mass readings, in the Douay-Rheims.
 *
 *   window.Mass.mount(el, "YYYY-MM-DD")   render that day's readings into el
 *
 * The references (which passages are read on which day, for the dioceses of the United States)
 * come from data/mass/<year>.json, built by tools/build-mass.mjs from USCCB sources. The text
 * comes only from data/bible/<book>.json (the Douay-Rheims, Challoner revision): this file holds
 * no Scripture. A reading whose reference could not be mapped to the Douay-Rheims with certainty
 * shows the lectionary reference and a link to the USCCB page for the day instead of any text.
 */
(function () {
  "use strict";

  var years = {};   // year -> promise of the year file (or null)
  var books = {};   // book id -> promise of the book

  var KIND = { first: "First reading", psalm: "Responsorial psalm", second: "Second reading", gospel: "Gospel" };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function getJSON(url) {
    return fetch(url).then(function (r) { if (!r.ok) throw new Error(url + " " + r.status); return r.json(); });
  }

  function loadYear(y) {
    if (!years[y]) years[y] = getJSON("data/mass/" + y + ".json").catch(function () { delete years[y]; return null; });
    return years[y];
  }

  function loadBook(id) {
    if (window.Bible && typeof window.Bible.loadBook === "function") return Promise.resolve(window.Bible.loadBook(id));
    if (!books[id]) books[id] = getJSON("data/bible/" + encodeURIComponent(id) + ".json").catch(function (e) { delete books[id]; throw e; });
    return books[id];
  }

  function usccbUrl(key) {
    var p = key.split("-");
    return "https://bible.usccb.org/bible/readings/" + p[1] + p[2] + p[0].slice(2) + ".cfm";
  }

  function usccbLink(key, text) {
    return '<a class="mass-usccb" href="' + esc(usccbUrl(key)) + '" target="_blank" rel="noopener">' + esc(text || "Read at USCCB") + ' ↗</a>';
  }

  // "Reading 1", "Reading I" -> "First reading"; other page labels ("Reading 3", "Epistle") as printed.
  function kindLabel(r, many) {
    var l = (r.label || "").replace(/\s+/g, " ").trim();
    if (r.alt) return (l.replace(/:\s*$/, "") || "or").replace(/^or\b/i, "Or");
    if (many && /^reading\s+(\d+|[ivx]+)$/i.test(l)) return l.replace(/^reading/i, "Reading");
    if (/^epistle$/i.test(l)) return "Epistle";
    return KIND[r.kind] || l || "Reading";
  }

  function readingHead(r, many) {
    var kind = '<span class="mass-kind">' + esc(kindLabel(r, many)) + "</span>";
    if (!r.dr) {
      return kind + '<span class="mass-ref">' + esc(r.ref || "Reference not available") + "</span>";
    }
    var lect = r.differs ? '<span class="mass-lref">' + esc(r.ref) + " in the lectionary</span>" : "";
    return kind + '<span class="mass-ref">' + esc(r.drLabel) + "</span>" + lect;
  }

  function partialNote(r) {
    if (!r.partial || !r.partial.length) return "";
    var cross = multiChapter(r);
    var list = r.partial.map(function (cv) { return cross ? cv : cv.split(":")[1]; });
    var many = list.length > 1;
    return '<p class="mass-note">The lectionary reads only part of verse' + (many ? "s " : " ") +
      esc(many ? list.slice(0, -1).join(", ") + " and " + list[list.length - 1] : list[0]) +
      "; the whole verse is shown.</p>";
  }

  // Verse text for the mapped ranges, one verse per line, with a gap marker between ranges.
  function renderText(r) {
    var ids = [];
    r.dr.forEach(function (d) { if (ids.indexOf(d.book) < 0) ids.push(d.book); });
    return Promise.all(ids.map(loadBook)).then(function (loaded) {
      var byId = {};
      ids.forEach(function (id, i) { byId[id] = loaded[i]; });
      var html = "", prev = null;
      r.dr.forEach(function (d, i) {
        var book = byId[d.book];
        var ch = book && (book.chapters || []).filter(function (c) { return c.n === d.chapter; })[0];
        if (!ch) throw new Error("missing " + d.book + " " + d.chapter);
        if (i > 0) {
          var joined = prev.book === d.book && prev.chapter === d.chapter && d.from === prev.to + 1;
          if (!joined) html += '<p class="mass-gap" aria-hidden="true">…</p>';
        }
        var newChapter = !prev || prev.book !== d.book || prev.chapter !== d.chapter;
        for (var v = d.from; v <= d.to; v++) {
          var t = ch.verses[v - 1];
          if (typeof t !== "string" || !t.trim()) continue; // the data marks unused verse numbers with ""
          var num = (newChapter && v === d.from && r.dr.length > 1 && multiChapter(r)) ? d.chapter + ":" + v : String(v);
          html += '<p class="mass-v"><span class="mass-n">' + esc(num) + "</span>" + esc(t) + "</p>";
        }
        prev = d;
      });
      return html;
    });
  }

  function multiChapter(r) {
    for (var i = 1; i < r.dr.length; i++) if (r.dr[i].chapter !== r.dr[0].chapter || r.dr[i].book !== r.dr[0].book) return true;
    return false;
  }

  function renderReading(r, key, many, flat) {
    var head = readingHead(r, many);
    var or = r.or ? '<p class="mass-or">or ' + esc(r.or) + "</p>" : "";
    if (!r.dr) {
      return '<div class="mass-r is-unmapped"><div class="mass-sum">' + head + "</div>" + or +
        (r.note ? '<p class="mass-note">' + esc(r.note) + "</p>" : "") +
        '<p class="mass-link">' + usccbLink(key) + "</p></div>";
    }
    var psalm = r.kind === "psalm" ? '<p class="mass-note">The lectionary sings these verses with a refrain; only the verses are shown here.</p>' : "";
    flat.push(r);
    return '<details class="mass-r" data-i="' + (flat.length - 1) + '"><summary class="mass-sum">' + head + "</summary>" +
      '<div class="mass-body">' + or + psalm + partialNote(r) +
      '<div class="mass-text" data-text aria-live="polite"></div></div></details>';
  }

  function renderMass(m, key, flat, showRegion) {
    var rs = m.readings || [];
    var firsts = rs.filter(function (r) { return r.kind === "first" && !r.alt; }).length;
    var html = "";
    if (m.region && showRegion) html += '<p class="mass-region">' + esc(m.region) + "</p>";
    if (m.choice) html += '<p class="mass-note">' + esc(m.choice) + ".</p>" + '<p class="mass-link">' + usccbLink(key) + "</p>";
    if (rs.length) html += '<div class="mass-list">' + rs.map(function (r) { return renderReading(r, key, firsts > 1, flat); }).join("") + "</div>";
    if (m.psalmsMissing) html += '<p class="mass-note">The responsorial psalms for this Mass are at ' + usccbLink(key, "USCCB") + "</p>";
    return html;
  }

  function wire(root, list) {
    var details = root.querySelectorAll("details[data-i]");
    Array.prototype.forEach.call(details, function (el) {
      var r = list[+el.getAttribute("data-i")];
      var done = false;
      el.addEventListener("toggle", function () {
        if (!el.open || done) return;
        done = true;
        var slot = el.querySelector("[data-text]");
        slot.innerHTML = '<p class="mass-loading">Loading…</p>';
        renderText(r).then(function (html) { slot.innerHTML = html; }).catch(function () {
          done = false;
          slot.innerHTML = '<p class="mass-note">The text could not be loaded. ' + usccbLink(root.getAttribute("data-key")) + "</p>";
        });
      });
    });
  }

  function quiet(el, key) {
    el.innerHTML = '<div class="mass" data-subj="gold"><p class="mass-link">' + usccbLink(key, "Mass readings at USCCB") + "</p></div>";
  }

  function mount(el, key) {
    if (!el) return;
    if (!/^\d{4}-\d\d-\d\d$/.test(String(key || ""))) {
      var d = new Date();
      key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    }
    el.setAttribute("data-mass-key", key);
    loadYear(key.slice(0, 4)).then(function (year) {
      if (el.getAttribute("data-mass-key") !== key) return; // a newer mount replaced this one
      var day = year && year[key];
      if (!day || !Array.isArray(day.readings)) { quiet(el, key); return; }
      var groups = [{ name: day.mass, region: day.region, choice: day.choice, psalmsMissing: day.psalmsMissing, readings: day.readings }].concat(day.masses || []);
      var flat = [];
      var html = '<div class="mass" data-subj="gold" data-key="' + esc(key) + '">';
      // The rank only when the title doesn't already say it ("Memorial of Saint ...").
      var rank = day.rank && day.title.toLowerCase().indexOf(day.rank.toLowerCase()) < 0 ? day.rank : null;
      var sub = [rank, day.mass].filter(Boolean).join(" · ");
      var opt = (day.optional || []).map(function (o) { return o === "BVM" ? "the Blessed Virgin Mary on Saturday" : o; });
      html += '<header class="mass-head"><p class="mass-kicker">Mass readings' + (day.season ? " · " + esc(day.season) : "") + "</p>" +
        '<h3 class="mass-title">' + esc(day.title) + "</h3>" +
        (sub ? '<p class="mass-sub">' + esc(sub) + "</p>" : "") +
        (opt.length ? '<p class="mass-sub">Optional memorial' + (opt.length > 1 ? "s" : "") + ": " + esc(opt.join("; ")) + "</p>" : "") + "</header>";
      groups.forEach(function (g, gi) {
        var part = renderMass(g, key, flat, gi === 0);
        var label = (g.name || "Other Mass") + (g.region ? " · " + g.region : "");
        html += gi === 0 ? part : '<details class="mass-other"><summary>' + esc(label) + "</summary>" + part + "</details>";
      });
      html += '<p class="mass-foot">Readings: lectionary references for the dioceses of the United States; text: Douay-Rheims (Challoner). ' + usccbLink(key, "USCCB") + "</p></div>";
      el.innerHTML = html;
      wire(el.firstChild, flat);
      // Fetch the books in the background so the readings open instantly and work offline later.
      var ids = {};
      flat.forEach(function (r) { r.dr.forEach(function (d) { ids[d.book] = 1; }); });
      var idle = window.requestIdleCallback || function (f) { return setTimeout(f, 300); };
      idle(function () { Object.keys(ids).forEach(function (id) { loadBook(id).catch(function () {}); }); });
    }, function () { quiet(el, key); });
  }

  window.Mass = { mount: mount, usccbUrl: usccbUrl };
})();
