// Daily Briefing • one-off tasks and a read-only Dispatch reader.
// The public shell contains no editions, links, owner IDs or ingestion secrets.
(function (root) {
  "use strict";
  const $ = (name, cls, text) => {
    const el = document.createElement(name);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  function button(label, cls, act, writes = false) {
    const b = $("button", cls, label);
    b.type = "button";
    if (writes) b.dataset.dpWrite = "";
    b.addEventListener("click", act);
    return b;
  }
  function link(label, href, cls = "dp-link") {
    const a = $("a", cls, label);
    a.href = href;
    if (/^https:\/\//i.test(href)) {
      a.target = "_blank"; a.rel = "noopener noreferrer"; a.referrerPolicy = "no-referrer";
    }
    return a;
  }
  const format = (day, long = false) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US",
    {timeZone:"UTC", month:long ? "long" : "short", day:"numeric", ...(long ? {weekday:"long",year:"numeric"} : {})});
  const plain = (v, n, empty = false) => typeof v === "string" && [...v].length <= n && (empty || !!v.trim()) &&
    !/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(v) &&
    !/<\/?[a-z!][^>]*>/i.test(v);
  const driveID = id => typeof id === "string" && /^[A-Za-z0-9_-]{10,128}$/.test(id);
  // Route an original to the Google account signed in to this app, even if another
  // account is the browser default. An edition cannot supply an account hint.
  function driveURL(id, email) {
    if (!driveID(id)) return "";
    const hint = typeof email === "string" && /^[^\s@]+@[^\s@]+$/.test(email) && email.length <= 254
      ? "&authuser=" + encodeURIComponent(email) : "";
    return "https://drive.google.com/open?id=" + id + hint;
  }
  function validFiles(v) {
    const ids = new Set();
    function accept(id) {
      if (!driveID(id) || ids.has(id)) return false;
      ids.add(id);
      return true;
    }
    if ("drive_file_id" in v && !accept(v.drive_file_id)) return false;
    if (!("attachments" in v)) return true;
    return Array.isArray(v.attachments) && v.attachments.length <= 8 && v.attachments.every(a =>
      a && typeof a === "object" && Object.keys(a).length === 2 &&
      plain(a.label,80) && accept(a.drive_file_id));
  }
  function https(s, page = false) {
    if (!plain(s,2048) || !/^https:\/\//.test(s) || /[\s\\<>"\x60]|^https:\/\/[^/]*@|^https:\/\/\//.test(s)) return false;
    if (page) return /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.pages\.grok\.bot\/$/.test(s);
    try {
      const url = new URL(s);
      if (url.port || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(url.hostname) ||
          /\.(?:localhost|local|internal|lan|home|test|invalid)$/.test(url.hostname)) return false;
      return !url.username && !url.password;
    } catch { return false; }
  }
  function validIssue(v, model) {
    const array = (a,n) => Array.isArray(a) && a.length <= n;
    return !!(v && typeof v === "object" && validFiles(v) && model.dateOK(v.issue_date) &&
      Number.isSafeInteger(v.edition) && v.edition > 0 &&
      plain(v.published_at,32) && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/.test(v.published_at) &&
      model.dateOK(v.published_at.slice(0,10)) && Number.isFinite(Date.parse(v.published_at)) &&
      model.eastern(v.published_at) === v.issue_date && (v.page_url === "" || https(v.page_url,true)) &&
      plain(v.headline,180) && plain(v.summary,600) && plain(v.weather,180,true) && plain(v.run,120,true) &&
      array(v.sections,20) && v.sections.length && v.sections.every(s => s && plain(s.id,40) &&
        /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.id) && plain(s.title,80) && array(s.items,12) && s.items.length &&
        s.items.every(i => i && plain(i.id,40) && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(i.id) && plain(i.title,180) && plain(i.body,6000) && array(i.sources,8) &&
          i.sources.every(x => x && plain(x.label,80) && https(x.url)))) &&
      new Set(v.sections.map(s=>s.id)).size === v.sections.length &&
      new Set(v.sections.flatMap(s=>s.items.map(i=>i.id))).size === v.sections.reduce((sum,s)=>sum+s.items.length,0) &&
      array(v.quiz,12) && v.quiz.every(q => q && plain(q.question,300) && plain(q.answer,800)));
  }
  function actionID(date, kind) {
    return "d-" + date.replace(/-/g,"") + "-" + kind;
  }
  function randomID() {
    return "p-" + Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2,"0")).join("");
  }
  async function requestEdition(db, account, date, exact, signal, model) {
    let q = db.from("dispatch_editions").select("user_id,issue_date,payload").eq("user_id",account);
    q = exact ? q.eq("issue_date",date) : q.lte("issue_date",date);
    const res = await q.order("issue_date",{ascending:false}).limit(1).abortSignal(signal);
    if (res.error || !Array.isArray(res.data)) throw Error("Dispatch unavailable");
    const row = res.data[0];
    if (!row) return null;
    if (row.user_id !== account || !validIssue(row.payload,model) || row.issue_date !== row.payload.issue_date ||
        row.issue_date > date || (exact && row.issue_date !== date)) throw Error("Invalid edition");
    return row.payload;
  }
  const PAGE = 10, MAX_LOADED = 60;
  async function archivePage(db,account,day,before,signal,model) {
    if (!db || !account || !model.dateOK(day) || (before && !model.dateOK(before))) throw Error("No archive");
    let q = db.from("dispatch_editions").select("user_id,issue_date,payload").eq("user_id",account).lte("issue_date",day);
    if (before) q = q.lt("issue_date",before);
    const res = await q.order("issue_date",{ascending:false}).limit(PAGE+1).abortSignal(signal);
    if (res.error || !Array.isArray(res.data) || res.data.length > PAGE+1) throw Error("Archive unavailable");
    const issues = res.data.slice(0,PAGE).map(row=>{
      if (row.user_id !== account || !validIssue(row.payload,model) || row.issue_date !== row.payload.issue_date ||
          row.issue_date > day || (before && row.issue_date >= before)) throw Error("Invalid archive row");
      before = row.issue_date;
      return row.payload;
    });
    return {issues, more:res.data.length > PAGE};
  }
  const fold = s=>s.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"");
  function searchText(e) {
    return fold([e.headline,e.summary,...e.sections.flatMap(s=>[s.title,...s.items.flatMap(i=>[i.title,i.body])])].join("\n"));
  }
  // Archived bodies are plain text. Consume only complete patterns, keeping unmatched lines
  // intact. Body text cannot become markup, a link target, a style value or a network request.
  const keyText = s => s.trim().replace(/\s+/g," ").replace(/[‘’]/g,"'").replace(/[“”]/g,'"').toLowerCase();
  const dayLabel = /^(?:today|tomorrow|sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?)\.?$/i;
  function degrees(s) {
    if (!s || !/^[-−+]?\d{1,3}(?:\.\d+)?\s*°(?:\s*[FC])?$/i.test(s)) return null;
    const n=parseFloat(s.replace("−","-"));
    return Number.isFinite(n) && n>=-150 && n<=160 ? n : null;
  }
  const pop=/^(?:(?:chance of )?(?:rain|precip(?:itation)?|showers|snow|ice|storms?|wintry mix|sleet|t[- ]?storms?)[: ]+\d{1,3}\s*%|\d{1,3}\s*%(?:\s+(?:rain|snow|showers|chance|storms?))?)$/i;
  const cells = line=>line.replace(/^\||\|$/g,"").split("|").map(s=>s.trim());
  const ruleRow = a=>a.every(t=>/^:?-{2,}:?$/.test(t));
  function readWeek(lines) {
    let i=0, normal=null, table=false;
    const note=lines[0]?.match(/^(?:dashed(?: line)?\s*[:·=–—-]?\s*)?normal high\s*[:·=]?\s*([−+-]?\d{1,3}(?:\.\d+)?\s*°(?:\s*[FC])?)$/i);
    if (note) { normal=degrees(note[1]); if (normal===null) return null; i++; }
    const header=cells(lines[i] || "");
    if (/^day$/i.test(header[0]) && /^high\b/i.test(header[1]) && /^(?:overnight )?low\b/i.test(header[2]) &&
        /^(?:sky|weather|conditions?|forecast)$/i.test(header[3]) && (header.length===4 ||
          (header.length===5 && /^(?:pop|rain|precipitation|chance)$/i.test(header[4])))) {
      table=true;i++;
      if (lines[i] && ruleRow(cells(lines[i]))) i++;
    }
    const days=[];
    while (i<lines.length) {
      const row=lines[i].includes("|") ? cells(lines[i]) : null;
      if (!dayLabel.test(row ? row[0] : lines[i])) break;
      if (days.length===8 || (table && !row) || (row && (row.length<4 || row.length>5))) return null;
      const [day,hi,lo,sky,wet]=row || lines.slice(i,i+5);
      if (!day || !hi || !lo || !sky || dayLabel.test(sky) || sky.includes("|") ||
          sky.length>55 || days.some(d=>keyText(d.day)===keyText(day))) return null;
      const high=degrees(hi), low=degrees(lo);
      if (high===null || (low===null && !/^(?:[—–-]|n\/a)$/i.test(lo)) || (low!==null && low>high)) return null;
      let chance=wet && (row || pop.test(wet)) ? wet : "";
      if (chance && table && /^rain$/i.test(header[4]) && /^\d+%$/.test(chance)) chance="Rain "+chance;
      if (chance.length>36) return null;
      days.push({day,high,low,hi,lo,sky,chance});
      i+=row ? 1 : chance ? 5 : 4;
    }
    return days.length>=2 ? {days,normal,count:i} : null;
  }
  function weatherIcon(sky) {
    const holder=$("span","wx-icon");
    holder.setAttribute("aria-hidden","true");
    if (!document.createElementNS) return holder;
    const svgTag=name=>document.createElementNS("http://www.w3.org/2000/svg",name);
    const icon=svgTag("svg");
    icon.setAttribute("viewBox","0 0 40 36");icon.setAttribute("focusable","false");
    function path(d,cls) {
      const shape=svgTag("path");
      shape.setAttribute("d",d);shape.setAttribute("class",cls);icon.append(shape);
    }
    const wet=/rain|drizzle|shower|storm/i.test(sky), snow=/flurr|snow|sleet|ice|wintry/i.test(sky);
    const sun=/sun|fair|clear|bright/i.test(sky) && !wet && !snow;
    if (sun && !/part|mostly|cloud|haze/i.test(sky)) {
      path("M28 18a8 8 0 1 1-16 0 8 8 0 1 1 16 0M20 2v4m0 24v4M4 18h4m24 0h4M8.7 6.7l2.8 2.8m17 17 2.8 2.8M8.7 29.3l2.8-2.8m17-17 2.8-2.8","wx-sun");
    } else if (/fog|mist|haze/i.test(sky)) {
      path("M7 12h16m4 0h7M3 18h8m4 0h22M7 24h15m4 0h7","wx-cloud");
    } else if (wet || snow || sun || /cloud|overcast|grey|gray/i.test(sky)) {
      if (sun) path("M8.5 20a7.5 7.5 0 1 1 12-8M13 2v3M1 14h3m.5-8.5L7 8m12-1 2.5-2.5","wx-sun");
      path(sun?"M13 28a5.6 5.6 0 0 1 .6-11.2 9 9 0 0 1 17.1 1A5.2 5.2 0 0 1 31 28Z":"M10 22a6 6 0 0 1 .5-12 9.1 9.1 0 0 1 17.6 1A5.5 5.5 0 1 1 30 22Z","wx-cloud");
      if (/storm/i.test(sky)) path("M21 20l-5 7h6l-4 7","wx-sun");
      else if (snow) path("M12 27v1m8 2v1m8-4v1","wx-wet");
      else if (wet) path("M14 26l-2 4m9-4-3 7m10-7-2 4","wx-wet");
    } else if (/wind|breez|gust/i.test(sky)) {
      path("M3 13h15a4 4 0 1 0-4-4M6 18h24a4 4 0 1 0-4-4M3 23h18a4 4 0 1 1-4 4","wx-cloud");
    }
    holder.append(icon); return holder;
  }
  function weekFigure({days,normal}) {
    const figure=$("figure","dp-week"), legend=$("figcaption","wx-legend");
    legend.append($("span","wx-key-high","High"),$("span","wx-key-low","Overnight low"));
    if (normal!==null) legend.append($("span","wx-key-normal","Normal high "+normal+"°"));
    const values=days.flatMap(d=>[d.high,d.low]).concat(normal).filter(Number.isFinite);
    const min=Math.min(...values), span=Math.max(...values)-min;
    const pct=v=>(span===0 ? 50 : 6+88*(v-min)/span).toFixed(3)+"%";
    const plot=$("ul","wx-chart"+(normal===null?"":" wx-reference"));
    plot.setAttribute("role","list");
    plot.setAttribute("style","--days:"+days.length+(normal===null?"":";--normal:"+pct(normal)));
    for (const d of days) {
      const li=$("li","wx-day"+(/^today$/i.test(d.day)?" wx-today":""));
      const lo=d.low===null?"—":d.lo;
      const track=$("span","wx-track"+(d.low===null?" wx-point":""));
      track.setAttribute("aria-hidden","true");
      track.setAttribute("style","--hi:"+pct(d.high)+";--lo:"+pct(d.low ?? d.high));
      track.append($("span","wx-range"));
      const high=$("span","wx-high",d.hi),low=$("span","wx-low",lo);
      high.setAttribute("aria-label","High "+d.hi);
      low.setAttribute("aria-label",d.low===null?"Overnight low unavailable":"Overnight low "+d.lo);
      li.append($("span","wx-name",d.day),weatherIcon(d.sky),high,track,low,$("span","wx-sky",d.sky));
      if (d.chance) li.append($("span","wx-rain",d.chance));
      plot.append(li);
    }
    figure.append(legend,plot);return figure;
  }
  function compareTable(rows,label) {
    const frame=$("div","dp-table-frame"),table=$("table","dp-table");
    table.setAttribute("aria-label",label);
    const head=$("thead"), body=$("tbody");
    rows.forEach((r,i)=>{
      if (i===1 && ruleRow(r)) return;
      const tr=$("tr");
      r.forEach((t,j)=>{
        const td=$(!i || !j ? "th":"td","",t);
        if (!i || !j) td.setAttribute("scope",i?"row":"col");
        tr.append(td);
      });
      (i?body:head).append(tr);
    });
    if (rows[0].length>3) {
      frame.className+=" dp-wide";frame.tabIndex=0;frame.setAttribute("role","region");frame.setAttribute("aria-label",label);
    }
    table.append(head,body);frame.append(table);return frame;
  }
  function tableAt(lines,i) {
    if (!lines[i]?.includes("|")) return null;
    const rows=[], size=cells(lines[i]).length;
    if (size<2 || size>12) return null;
    for (let n=i;n<lines.length && lines[n].includes("|");n++) {
      const next=cells(lines[n]);
      if (next.length!==size) break;
      rows.push(next);
    }
    return rows.length>(rows[1] && ruleRow(rows[1])?2:1) ? rows : null;
  }
  function numericStrip(entries) {
    const strip=$("dl","dp-stats");
    for(const [,value,detail] of entries){
      const entry=$("div","");
      entry.append($("dt","",detail), $("dd","",value));
      strip.append(entry);
    }
    return strip;
  }
  function splitBar(label,segments) {
    const parts=$("div","dp-series"), track=$("div","dp-scale");
    track.setAttribute("aria-hidden","true");
    for (const amount of segments) {
      const span=$("span");
      span.setAttribute("style","flex:"+amount);
      track.append(span);
    }
    parts.append($("p","",label),track);
    return parts;
  }
  const schedule=/^(?:before \d|after \d|\d{1,2}(?::\d{2})?\s*(?:am|pm)\s+(?:[–—-]|onward|to )|(?:best|alternative|tomorrow|backup|also good|first choice|second choice)\s*[·:])/i;
  const shortTitle=/^(?:sources?|what it is and how it works|reference doses|when it earns its keep|what to watch for|key points|further reading|the evidence|quick check|takeaway|how it works)$/i;
  const figureLabel=/^(Fig(?:ure)?\.?\s*\d+)\s*[:·–—-]\s*(.+)$/i;
  const numStat=/^([−+-]?\d+(?:\.\d+)?(?:\s*h\s*\d+\s*m|\s*mph|°(?:F|C)?|%))\s+(.+)$/i;
  function appendText(host,lines,title) {
    for (let i=0;i<lines.length;) {
      const t=lines[i], next=lines[i+1], rows=tableAt(lines,i);
      if (rows) {host.append(compareTable(rows,title)); i+=rows.length; continue;}
      if (t.length<95 && !t.includes("|") && next?.includes("|") && tableAt(lines,i+1)) {
        host.append($("h4","dp-label",t)); i++;continue;
      }
      if (schedule.test(t) && t.length<75 && next && !schedule.test(next) && !next.includes("|")) {
        const timeline=$("dl","dp-timeline");
        while (schedule.test(lines[i]) && lines[i].length<75 && lines[i+1] && !schedule.test(lines[i+1]) && !lines[i+1].includes("|")) {
          const entry=$("div");
          entry.append($("dt","",lines[i]),$("dd","",lines[i+1]));timeline.append(entry);i+=2;
        }
        host.append(timeline);continue;
      }
      const mix=t.match(/^L\s*(\d{1,3})%\s+C\s*(\d{1,3})%\s+R\s*(\d{1,3})%\s*(.*)$/i);
      const zone=t.match(/^(\d{2,3})\s+(\d{2,3})[–—-](\d{2,3})\s+·[^0-9]+(\d{2,3})\s+max$/i);
      const numbered=t.match(/^(?:1[.)]\s+|[-•]\s+)(.+)$/);
      if (mix && +mix[1]+ +mix[2]+ +mix[3]===100) {
        host.append(splitBar(t,mix.slice(1,4).map(Number)));
      } else if (zone && +zone[1]<+zone[2] && +zone[2]<+zone[3] && +zone[3]<+zone[4]) {
        const bar=splitBar(t,[zone[2]-zone[1],zone[3]-zone[2],zone[4]-zone[3]]);
        const labels=bar.querySelector("p");
        const mid=t.slice(zone[1].length,t.lastIndexOf(zone[4])).trim();
        labels.className="dp-scale-labels";
        labels.replaceChildren($("span","",zone[1]),$("span","",mid),$("span","",t.slice(t.lastIndexOf(zone[4]))));
        bar.className+=" dp-zone"; host.append(bar);
      } else if (numbered && next && (/^1/.test(t)?/^2[.)]\s+/:/^[-•]\s+/).test(next)) {
        const ordered=t.startsWith("1"), list=$(ordered?"ol":"ul","dp-list");
        let n=1;
        while (i<lines.length) {
          const m=lines[i].match(ordered?/^(\d+)[.)]\s+(.+)$/:/^([-•])\s+(.+)$/);
          if (!m || (ordered && +m[1]!==n)) break;
          list.append($("li","",m[2]));n++;i++;
        }
        host.append(list);continue;
      } else if (/^(?:uvx|npm|npx|pip|git|python3?)\s+[-\w]/.test(t)) {
        const block=$("pre","dp-code");block.append($("code","",t));host.append(block);
      } else if (shortTitle.test(t) && next) {
        host.append($("h4","dp-label",t));
      } else if (/^(?:\*[^*]|(?:fig(?:ure)?\.?\s*\d+|plate)\s*[·:–—-])/i.test(t)) {
        host.append($("p","dp-caption",t));
      } else {
        const lead=t.match(/^((?:answer|pearl|at work|absolute effect|relative effect|why it matters|takeaway|the catch|bottom line|dashed|line):?\s+)(.+)$/i);
        const p=$("p","dp-body");
        if (lead) p.append($("strong","",lead[1]),document.createTextNode(lead[2]));
        else p.textContent=t;
        host.append(p);
      }
      i++;
    }
  }
  function articleBody(story,item,section,issue,originalURL) {
    const plainTitle = item.title.replace(/\s*\(chart in (?:the )?(?:pdf|original)\)\s*$/i,"").trim();
    const fig=plainTitle.match(figureLabel);
    const titleKey=keyText(plainTitle), sectionKey=keyText(section.title);
    const isLead=titleKey===keyText(issue.headline);
    const lines=item.body.split(/\r\n?|\n/).map(t=>t.trim()).filter(Boolean);
    const matchAt=lines.slice(0,6).findIndex(t=>keyText(t)===titleKey);
    const tags=matchAt>0 && lines.slice(0,matchAt).every(t=>t.length<92 && !t.includes("|")) ?
      lines.splice(0,matchAt) : [];
    const discard=new Set([titleKey,sectionKey,keyText(item.title)]);
    if(isLead) discard.add(keyText(issue.summary));
    for(let i=Math.min(9,lines.length-1);i>=0;i--) if (discard.has(keyText(lines[i]))) lines.splice(i,1);
    if (lines[0] && (fig || titleKey===sectionKey)) {
      const prefix=lines[0].slice(0,plainTitle.length);
      if (keyText(prefix)===titleKey && /^\s/.test(lines[0].slice(prefix.length))) lines[0]=lines[0].slice(prefix.length).trim();
    }
    if (tags.length) story.append($("p","dp-kicker",tags.join(" · ")));
    const week=readWeek(lines);
    const sourceChart=fig && !week && (/chart in (?:the )?(?:pdf|original)/i.test(item.title) || lines.some(t=>/^swipe the chart/i.test(t)));
    if (fig) story.append($("div","dp-fig-no",fig[1]));
    if (/^Remark \d+$/i.test(item.title)) {
      story.className+=" dp-remark";
      const n=$("h3","",item.title.split(" ")[1].padStart(2,"0"));
      n.setAttribute("aria-label",item.title);story.append(n);
    } else if (!isLead && titleKey!==sectionKey) {
      const title=fig ? fig[2] : item.title;
      story.append($("h3","",week ? title.replace(/,\s*highs and overnight lows$/i,"") : title));
    }
    if (week) {
      story.append(weekFigure(week));
      lines.splice(0,week.count);
      const rows=tableAt(lines,1);
      if (rows && !lines[0].includes("|") && /^sources?$/i.test(lines[rows.length+1]) && lines[rows.length+2]) {
        const comparison=$("div","dp-compare"), side=$("div"), note=$("div");
        side.append($("h4","dp-label",lines[0]),compareTable(rows,lines[0]));
        note.append($("h4","dp-label",lines[rows.length+1]),$("p","dp-body",lines[rows.length+2]));
        comparison.append(side,note);story.append(comparison);lines.splice(0,rows.length+3);
      }
    } else if (sourceChart) {
      const original=issue.page_url || originalURL;
      if (original) story.append(link("View chart in original ↗",original,"dp-chart-link dp-link"));
      for (let i=lines.length-1;i>=0;i--) if (/^swipe the chart (sideways|horizontally).{0,5}$/i.test(lines[i])) lines.splice(i,1);
      if (lines[0] && /^observed\b/i.test(lines[0])) story.append($("p","dp-caption",lines.shift()));
    }
    if (isLead && degrees(lines[0])!==null && lines[1] && /(?:high|low|observed)/i.test(lines[1])) {
      const spotlight=$("div","dp-current");
      spotlight.append($("strong","",lines.shift()),$("span","",lines.shift()));
      const stats=[];
      while (lines[0] && stats.length<6) {
        const m=lines[0].match(/^((?:normal (?:hi(?:gh)?\s*\/\s*lo(?:w)?|high|low)|vs\.? normal|record(?:, [a-z]+ \d+)?|today['’]s rank))\s+(.+)$/i);
        if (!m) break;
        stats.push([null,m[2],m[1]]);lines.shift();
      }
      const overview=$("div","dp-observation");overview.append(spotlight);
      if (stats.length) overview.append(numericStrip(stats));
      story.append(overview);
    }
    if (lines.length>=3 && lines.length<=9 && lines.every(t=>numStat.test(t) && !t.includes("|") && t.length<=110)) {
      story.append(numericStrip(lines.map(t=>t.match(numStat))));return;
    }
    if (item.title.startsWith("Drug card: ") && lines[0]?.startsWith(item.title.replace(":","")+" ")) {
      lines[0]=lines[0].slice(item.title.length).trim();
    }
    if (/^Remark \d+$/i.test(item.title) && lines.length===1 && item.sources.length) {
      const suffix=" "+item.sources.map(s=>s.label).join(" · ");
      if (lines[0].endsWith(suffix)) lines[0]=lines[0].slice(0,-suffix.length);
    }
    if (lines.some(t=>/^plate\s*·|^fig(?:ure)?\.?\s*\d+\s*·/i.test(t)) && (issue.page_url || originalURL))
      story.append(link("View illustration in original ↗",issue.page_url || originalURL,"dp-chart-link dp-link"));
    appendText(story,lines,item.title);
  }

  async function readPreview(file,model) {
    if (!file || !/\.json$/i.test(file.name) || file.size > 256*1024) throw Error("Choose a JSON file up to 256 KB.");
    let value;
    try { value=JSON.parse(await file.text()); }
    catch { throw Error("Couldn’t read this file. Choose a valid JSON edition."); }
    if (!validIssue(value,model)) throw Error("This file doesn’t match the Dispatch format. Check its date, stories and links.");
    return value;
  }
  function mount(opts) {
    const {home, reader, state, account} = opts;
    const original = id => driveURL(id, opts.driveAccount?.());
    const model = state.agenda;
    const today = () => opts.sampleDate || model.eastern();
    const active = () => !destroyed && state.account() === account;
    let destroyed = false, day = today(), tab = "today", expanded = 5;
    let latest = null, viewing = null, selection = null, issueError = false, loading = false;
    let editionSeq = 0, archiveSeq = 0, lastSync = 0, toastTimer, editing = null;
    let mainController, archiveController;
    // Session memory only. The URL carries a date or the word "archive"/"preview", never a search or file.
    let preview = null, fileSeq = 0, query = "", returnDate = "", archive = [], more = true;
    const agenda = () => model.merge(state.get("agenda"));
    const board = $("div","dp-board");
    const cover = $("article","dp-cover");
    const feedback = $("div","dp-feedback"); feedback.setAttribute("role","status"); feedback.hidden = true;
    const notify = (message,undo) => {
      clearTimeout(toastTimer); feedback.replaceChildren(document.createTextNode(message)); feedback.hidden = false;
      if (undo) feedback.append(button("Undo","dp-link",undo,true));
      toastTimer = setTimeout(()=>{feedback.hidden=true;},6500);
    };
    const saved = (next) => {
      if (!next) { notify("This task changed. Check the latest version and try again."); return false; }
      if (!active() || state.set("agenda",next) === undefined) { notify("Choose Use here to edit this list."); return false; }
      if (!state.isSaved()) {
        if (state.revert) state.revert("agenda");
        notify("Couldn’t save on this device. Free some space and try again."); return false;
      }
      return true;
    };
    function change(r,patch) {
      if (editing && editing!==r.id) { notify("Save or cancel your edit first."); return false; }
      const ok = saved(model.edit(agenda(),r.id,patch,r,Date.now()));
      if (ok) { editing = null; paintTasks(patch.done ? r.id : null); updateActions(); }
      return ok;
    }
    function remove(r) {
      if (!change(r,{removed:true})) return;
      const stamp = agenda()[r.id].t;
      notify("Task removed.",()=>{
        if (saved(model.edit(agenda(),r.id,{...r,removed:false,restore:true},stamp,Date.now()))) {
          notify("Task restored."); paintTasks(); updateActions();
        }
      });
    }
    function updateDay() {
      const now = today();
      if (now !== day) refresh();
    }
    const heading = $("div","dp-between");
    const count = $("span","dp-counter");
    heading.append($("h2","dp-h","My day"),count);
    const periods={"":"Anytime",morning:"Morning",daytime:"Daytime",evening:"Evening"};
    function timePicker(value,label) {
      const select=$("select","dp-period");
      select.setAttribute("aria-label",label);
      select.title=label;
      for (const [key,name] of Object.entries(periods)) {
        const option=$("option","",name);
        option.value=key;select.append(option);
      }
      select.value=value || "";
      return select;
    }
    function revealTask(id) {
      // A move into a later period may put this row below the first five.
      expanded=Math.max(expanded,model.groups(agenda(),day)[tab].findIndex(r=>r.id===id)+1);
      paintTasks();
    }
    const form = $("form","dp-form dp-capture");
    const input = $("input"); input.type = "text"; input.maxLength = 180; input.autocomplete = "off";
    input.setAttribute("aria-label","New task"); input.placeholder = "Add a task…";
    const add = $("button","dp-add","+ Add task"); add.type = "submit"; add.dataset.dpWrite = ""; add.setAttribute("aria-label","Add task"); add.title="Add task";
    const when=timePicker("","Time of day for new task");
    const captureActions=$("div","dp-capture-actions");
    captureActions.append(when,add);
    form.append(input,captureActions);
    form.onsubmit = e=>{
      e.preventDefault(); updateDay();
      if (editing) { notify("Save or cancel your edit first."); return; }
      const title = input.value.trim();
      if (!title) { input.focus(); return; }
      const id=randomID();
      if (!saved(model.edit(agenda(),id,{title,day,period:when.value},0,Date.now()))) return;
      tab = "today"; editing = null; input.value = ""; when.value=""; revealTask(id); input.focus();
    };
    const filters = $("div","dp-tabs"); filters.setAttribute("aria-label","Task list");
    const list = $("div","dp-list"), footer = $("div","dp-foot");
    const filterButtons = {};
    for (const [key,label] of [["today","Today"],["later","Later"],["done","Done"]]) {
      const b = button(label,"dp-filter",()=>{ if (editing) {notify("Save or cancel your edit first.");return;} tab=key; expanded=5; paintTasks(); });
      filterButtons[key] = b; filters.append(b);
    }
    board.append(heading,form,filters,list,footer);
    home.replaceChildren(board,cover); home.hidden = false;
    document.body.append(feedback);
    function editor(r) {
      const f = $("form","dp-form dp-editor");
      const field = $("input"); field.value = r.title; field.maxLength = 180; field.required = true;
      field.setAttribute("aria-label","Edit task");
      const date = $("input"); date.type = "date"; date.required = true; date.value = r.day;
      date.min = "1900-01-01"; date.max = "9999-12-31"; date.setAttribute("aria-label","Planned date, Eastern time");
      const save = $("button","dp-add","Save"); save.type = "submit"; save.dataset.dpWrite = "";
      const period=timePicker(r.period,"Time of day");
      const schedule=$("div","dp-schedule");
      schedule.append(date,period);
      f.append(field,schedule,save,button("Cancel","dp-link",()=>{ editing=null; paintTasks(); }),
        button("Remove","dp-link dp-remove",()=>remove(r),true));
      f.onsubmit = e=>{
        e.preventDefault();
        if (!field.value.trim() || !model.dateOK(date.value)) return;
        if (change(r,{title:field.value.trim(),day:date.value,period:period.value})) {
          tab = r.done ? "done" : date.value > today() ? "later" : "today"; revealTask(r.id);
        }
      };
      return f;
    }
    function taskRow(r) {
      const row = $("div","dp-row" + (r.done ? " dp-finished" : ""));
      row.dataset.motionKey=r.id;
      const complete = button(r.done ? "✓" : "","dp-check",()=>{
        if (change(r,{done:r.done ? "" : today(),star:false})) {
          const updated = {...agenda()[r.id],id:r.id};
          notify(r.done ? "Task reopened." : "Task completed.",()=>{if(change(updated,{done:r.done,star:r.star})) notify("Change undone.");});
        }
      },true);
      complete.setAttribute("aria-label",(r.done ? "Reopen " : "Finish ")+r.title);
      const content = $("div","dp-task");
      const edit = button(r.title,"dp-title",()=>{
        if (editing) {notify("Save or cancel your edit first.");return;}
        editing = r.id; paintTasks(); list.querySelector("input")?.focus();
      });
      edit.title = "Edit task, date or time of day"; content.append(edit);
      const meta = $("div","dp-meta");
      if (r.period) meta.append($("span","dp-period-name",periods[r.period]));
      if (r.done) meta.append($("span","",format(r.done)));
      else if (r.day < day) meta.append($("span","dp-carry","From "+format(r.day)));
      else if (r.day > day) meta.append($("span","",r.day === model.shift(day,1) ? "Tomorrow" : format(r.day)));
      if (r.issue) meta.append(link("Dispatch · "+format(r.issue),"#dispatch/"+r.issue));
      if (meta.childNodes.length) content.append(meta);
      row.append(complete,content);
      if (!r.done) {
        const star = button(r.star?"★":"☆","dp-ico" + (r.star ? " dp-star":""),()=>{
          const g = model.groups(agenda(),today());
          if (!r.star && g.today.filter(x=>x.star).length >= 3) {notify("Three tasks are in focus. Unstar one to make room.");return;}
          change(r,{star:!r.star});
        },true);
        star.title = r.star ? "Remove from focus" : "Focus on this task"; star.setAttribute("aria-label",star.title);
        star.setAttribute("aria-pressed",String(r.star));
        if (tab === "today") row.append(star);
        const move = button(tab === "later" ? "Today" : "→","dp-ico dp-move",()=>{
          const later = r.day > today();
          if (change(r,{day:later ? today() : model.shift(today(),1),star:false})) {
            const updated = {...agenda()[r.id],id:r.id};
            notify(later ? "Moved to today." : "Moved to tomorrow.",()=>{if(change(updated,{day:r.day,star:r.star})) notify("Move undone.");});
          }
        },true);
        move.title = tab === "later" ? "Move to today" : "Move to tomorrow"; move.setAttribute("aria-label",move.title); row.append(move);
      }
      return row;
    }
    let paintedTab=null;
    function paintTasks(completed) {
      if (!active()) return;
      const all = model.groups(agenda(),day);
      const focused = all.today.filter(r=>r.star).length;
      count.textContent = focused ? focused + " in focus" : all.today.length + " open";
      for (const k of Object.keys(filterButtons)) {
        const item = filterButtons[k]; item.setAttribute("aria-pressed", String(tab===k));
        item.textContent = ({today:"Today",later:"Later",done:"Done"})[k] + "  " + all[k].length;
      }
      const rows = all[tab], visible = rows.slice(0,expanded);
      const motion=window.BriefMotion;
      const previous=paintedTab;
      const before=motion && previous===tab && motion.measure(list,".dp-row");
      paintedTab=tab;
      list.replaceChildren(); footer.replaceChildren();
      if (!rows.length) list.append($("p","dp-empty",({today:"The day is clear. Add a task or pick something from the Dispatch.",later:"Nothing scheduled ahead.",done:"Completed tasks will appear here."})[tab]));
      for (const r of visible) list.append(r.id === editing ? editor(r) : taskRow(r));
      if (rows.length > expanded) footer.append(button("Show "+(rows.length-expanded)+" more","dp-link",()=>{if(editing){notify("Save or cancel your edit first.");return;}expanded=rows.length;paintTasks();}));
      if (rows.length && !editing) {
        const tips=$("details","task-tips");
        tips.append($("summary","","Task controls"),$("p","dp-note",tab==="today"
          ? "Tap a task to edit it. Star up to three priorities. The arrow moves a task to tomorrow."
          : "Tap a task to change its name, date or time of day. Dates follow Eastern time."));
        footer.append(tips);
      }
      if (before) motion.settle(before,completed);
      else if (motion && previous && previous!==tab) motion.enter(board,".dp-list");
    }
    function action(issue, key, label, task, cls = "dp-link") {
      const id = actionID(issue.issue_date,key);
      const addTask = button(label,cls,()=>{
        updateDay();
        if (editing) {notify("Save or cancel your task edit in My day first.");return;}
        if (key === "run" && issue.issue_date !== day) { notify("That run window belongs to an earlier edition."); return; }
        const old = agenda()[id];
        if (old && !old.removed) {notify(old.done ? "Already completed." : "Already on your list.");return;}
        const next = model.edit(agenda(),id,{title:task.slice(0,180).replace(/[\uD800-\uDBFF]$/,""),day,
          issue:issue.issue_date,restore:true,removed:false},old ? old.t : 0,Date.now());
        if (saved(next)) { tab="today"; expanded = Math.max(5,model.groups(next,day).today.length);
          paintTasks(); updateActions(); notify("Added to today."); }
      },true);
      addTask.dataset.dpTask = id; addTask.dataset.dpLabel = label;
      return addTask;
    }
    function updateActions() {
      const rows = agenda();
      [home,reader].forEach(container=>container.querySelectorAll("[data-dp-task]").forEach(b=>{
        const r = rows[b.dataset.dpTask];
        b.disabled = !!r && !r.removed;
        b.textContent = b.disabled ? (r.done ? "✓ Completed" : "✓ On your list") : b.dataset.dpLabel;
      }));
    }
    function mast(issue) {
      const top = $("div","dp-overline dp-between");
      top.append($("span","",issue ? "No. "+String(issue.edition).padStart(2,"0") : "Morning edition"),
                 $("span","",issue ? format(issue.issue_date) + " · " + (opts.sampleDate ? "Highlights" :
                   new Date(issue.published_at).toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit",timeZone:"America/New_York"})+" ET") : format(day)));
      const title = $("h2","dp-logo","The "); title.append($("span","","Dispatch"));
      const print = $("div","dp-print"); print.setAttribute("aria-hidden","true");
      return [top,title,print];
    }
    // A person opening the app before delivery can still read the last issue.
    // "Today" and "Tomorrow" in an older chart belong to its publication date.
    function dateForecast(sheet, issue) {
      if (issue.issue_date === day) return;
      for (const cell of sheet.querySelectorAll(".wx-day")) {
        const label=cell.querySelector(".wx-name");
        if (!label || !/^(today|tomorrow)\.?$/i.test(label.textContent)) continue;
        const date=model.shift(issue.issue_date,/^tomorrow/i.test(label.textContent) ? 1 : 0);
        label.textContent=new Date(date+"T12:00:00Z").toLocaleDateString("en-US",{weekday:"short",timeZone:"UTC"});
        cell.classList.remove("wx-today");
      }
    }
    let readerStatus=null;
    function editionStatus(strip,issue) {
      const inReader=strip===readerStatus;
      const newer=inReader && latest && latest.published_at!==issue.published_at;
      strip.hidden=!newer && !issueError && issue.issue_date===day;
      strip.replaceChildren();
      if (strip.hidden) return;
      if (newer) {
        strip.append(button("A newer edition is ready. Read now →","dp-link dp-new",()=>show("")));
        return;
      }
      const status=issueError ? "Couldn’t check for updates." : "Waiting for today’s edition.";
      const message=$("span","","Showing "+format(issue.issue_date)+". "+status);
      const check=button("Check now","dp-link",async()=>{
        const route=archiveSeq;
        check.disabled=true; check.textContent="Checking…";
        await refresh();
        if (!active() || route!==archiveSeq || loading) return;
        // Follow an explicit request, but never replace the story during an automatic check.
        if (inReader && latest && latest.published_at!==issue.published_at) show("");
        else if (latest && !issueError && latest.issue_date!==day) notify("No new edition yet. We’ll keep checking.");
      });
      strip.append(message,check);
    }
    function statusStrip() {
      const strip=$("div","dp-delivery dp-warning");
      strip.setAttribute("role","status");
      return strip;
    }
    function paintCover() {
      const e = latest;
      cover.className = "dp-cover" + (e ? "" : " dp-compact");
      const [stamp, title, engraving] = mast(e);
      const plate = e ? link("", "#dispatch", "dp-press") : $("div","dp-press");
      plate.append(title, engraving);
      cover.replaceChildren(stamp, plate);
      if (e) {
        if (e.issue_date!==day || issueError) {
          const strip=statusStrip(); editionStatus(strip,e); cover.append(strip);
        }
        const headline = link(e.headline,"#dispatch","dp-headline");
        cover.append(headline);
        if (e.weather && e.issue_date === day) cover.append($("p","dp-conditions",e.weather));
        if (e.run && e.issue_date === day) {
          const run = $("div","dp-window");
          run.append($("span","","Run · "+e.run),action(e,"run","+ Plan run","Run · "+e.run));
          cover.append(run);
        }
        const row = $("div","dp-between dp-cta");
        row.append(link(e.issue_date===day ? "Read the edition  →" : "Read "+format(e.issue_date)+"  →","#dispatch","dp-primary"));
        if (!opts.sampleDate) row.append(link("Archive","#dispatch/archive"));
        if (e.drive_file_id || e.page_url) row.append(link("Original ↗",original(e.drive_file_id) || e.page_url));
        cover.append(row); updateActions();
      } else {
        cover.append($("p","dp-summary",loading ? "Checking for your edition…" : issueError ?
          "Couldn’t check for an edition. Your plan is still available." : "Waiting for the morning edition."));
        if (!loading) {
          const row = $("div","dp-sources");
          row.append(button("Check again","dp-link",refresh),link("Archive","#dispatch/archive"));
          if (!opts.sampleDate) row.append(previewControl());
          cover.append(row);
        }
      }
    }
    function previewControl() {
      const group=$("span","dp-sources");
      const picker=$("input"); picker.type="file"; picker.accept=".json,application/json"; picker.hidden=true;
      picker.onchange=async()=>{
        const file=picker.files?.[0];
        if (!active() || !file) return;
        picker.value="";
        const seq=++fileSeq;
        try {
          const next=await readPreview(file,model);
          if (!active() || seq!==fileSeq) return;
          preview=next;
          if (selection==="preview") show("preview");
          else location.hash="#dispatch/preview";
        } catch (err) { if (active() && seq===fileSeq) notify(err.message); }
      };
      group.append(picker,button("Preview JSON","dp-link",()=>picker.click()));
      if (preview && selection!=="preview") group.append(link("Resume preview","#dispatch/preview"));
      return group;
    }
    function focusHeading(node) {
      node.tabIndex=-1;
      node.focus({preventScroll:true});
    }
    function readerNav(date) {
      const nav = $("nav","dp-between dp-reader-nav"); nav.setAttribute("aria-label","Dispatch archive");
      const prev = button("← My day","dp-link",opts.today);
      nav.append(prev);
      if (!opts.sampleDate) {
        const dateLabel = $("label","dp-date","Edition date ");
        const pick = $("input"); pick.type="date"; pick.value=date || day; pick.max=day;
        pick.onchange=()=>{if (model.dateOK(pick.value) && pick.value<=day) location.hash="#dispatch/"+pick.value;};
        dateLabel.append(pick); nav.append(dateLabel);
        if (selection!=="archive") nav.append(link("Archive","#dispatch/archive"));
        if (selection) nav.append(link("Latest","#dispatch"));
      } else nav.append($("span","dp-note","Selected stories · Preview"));
      reader.replaceChildren(nav);
    }
    async function browse(seq) {
      readerNav("");
      const panel=$("section","dp-paper dp-archive");
      const title=$("h1","dp-h","Dispatch archive");
      const finder=$("input","dp-search");
      finder.type="search"; finder.autocomplete="off"; finder.spellcheck=false; finder.maxLength=120; finder.value=query;
      finder.placeholder="Search headlines, summaries and stories";
      finder.setAttribute("aria-label","Search loaded editions");
      const status=$("p","dp-summary"); status.setAttribute("role","status");
      const matches=$("div","dp-results"), actions=$("div","dp-sources");
      const tools=$("div","dp-between");
      tools.append(title,previewControl());
      panel.append(tools,finder,status,matches,actions);
      reader.append(panel);
      let busy=false, failed=false;
      const current=()=>active() && seq===archiveSeq && selection==="archive";
      function paint() {
        if (!current()) return;
        const needle=fold(query.trim());
        const found=archive.filter(entry=>entry.index.includes(needle));
        matches.replaceChildren(); actions.replaceChildren();
        let label=archive.length ? (needle ? (found.length===1 ? "1 match in " : found.length+" matches in ") : "") +
          archive.length + (archive.length===1 ? " loaded edition" : " loaded editions") +
          " · "+(archive.length>1 ? format(archive[archive.length-1].e.issue_date)+" – " : "")+format(archive[0].e.issue_date) : "";
        if (busy) label+=(label ? ". " : "")+"Loading editions…";
        else if (failed) label+=(label ? ". " : "")+(account==="local" ? "The private archive needs a signed-in account. You can preview a JSON file here." : "Couldn’t load editions. Check your connection and retry.");
        else if (!archive.length) label="No editions saved yet. Preview a local Dispatch JSON file while you wait.";
        else if (more && archive.length>=MAX_LOADED) label+=". For earlier editions, choose a date.";
        status.textContent=label;
        for (const {e} of found) {
          const hit=link("","#dispatch/"+e.issue_date,"dp-result");
          hit.append($("span","dp-result-date",format(e.issue_date,true)),
            $("strong","",e.headline),$("span","dp-result-copy",e.summary));
          hit.addEventListener("click",()=>{returnDate=e.issue_date;});
          matches.append(hit);
          if (returnDate===e.issue_date) {hit.focus(); returnDate="";}
        }
        if (busy) return;
        if (failed && account!=="local") actions.append(button("Retry","dp-link",()=>load(failed==="reset")));
        else if (more && archive.length<MAX_LOADED) actions.append(button("Load older editions","dp-link",()=>load(false)));
        if (!failed || archive.length) actions.append(button("Refresh archive","dp-link",()=>load(true)));
      }
      async function load(reset) {
        if (!current() || busy) return;
        busy=true; failed=false; paint();
        const controller=archiveController=new AbortController();
        const timeout=setTimeout(()=>controller.abort(),12000);
        try {
          const before=reset ? "" : archive.at(-1)?.e.issue_date;
          const page=await archivePage(opts.client(),account,day,before,controller.signal,model);
          if (!current()) return;
          archive=(reset ? [] : archive).concat(page.issues.map(e=>({e,index:searchText(e)})));
          more=page.more;
        } catch { failed=reset ? "reset" : "page"; }
        finally { clearTimeout(timeout); }
        if (current()) {busy=false; paint();}
      }
      finder.oninput=()=>{query=finder.value;returnDate="";paint();};
      if (!returnDate) focusHeading(title);
      if (archive.length && (returnDate || !latest || archive[0].e.published_at===latest.published_at)) paint();
      else await load(true);
    }
    function renderIssue(e,local=false,cached=false) {
      readerNav(local ? "" : e.issue_date);
      const sheet = $("article","dp-paper");
      if (local) {
        const strip=$("div","dp-between dp-warning");
        strip.append($("span","","Private preview · Only in this tab until reload. No upload or sync."),
          button("Close preview","dp-link",()=>{preview=null;paintCover();location.hash="#dispatch";}));
        sheet.append(strip);
      }
      sheet.append(...mast(e));
      if (cached) sheet.append($("p","dp-warning","Showing the copy loaded earlier in this tab. Couldn’t check for updates."));
      if (selection==="" && !opts.sampleDate) {
        readerStatus=statusStrip(); editionStatus(readerStatus,e); sheet.append(readerStatus);
      } else if (!local && e.issue_date !== day) sheet.append($("p","dp-warning","Archive · "+format(e.issue_date,true)));
      const heading=$("h1","dp-lead",e.headline);
      sheet.append(heading,$("p","dp-intro",e.summary));
      const windowRow = $("div","dp-window");
      if (e.weather) windowRow.append($("span","",e.weather));
      if (e.run) windowRow.append($("span","","Run · "+e.run));
      if (!local && e.run && e.issue_date === day) windowRow.append(action(e,"run","+ Plan run","Run · "+e.run));
      if (windowRow.childNodes.length) sheet.append(windowRow);
      const tools=$("div","dp-tools"), menu=$("details","dp-menu"), jumps=$("nav","dp-jumps");
      jumps.setAttribute("aria-label","In this issue");
      menu.append($("summary","","In this issue"),jumps);tools.append(menu);
      function goTo(target) {
        menu.open=false;
        target.focus({preventScroll:true});
        target.scrollIntoView({block:"start"});
      }
      function section(label) {
        const sec = $("section","dp-section"); sec.tabIndex=-1;
        const bar=$("div","dp-section-bar");
        const up=button("Contents ↑","dp-link",()=>{
          menu.open=true;
          menu.querySelector("summary").focus({preventScroll:true});
          tools.scrollIntoView({block:"start"});
        });
        bar.append($("h2","dp-sub",label),up);sec.append(bar);
        jumps.append(button(label,"dp-jump",()=>goTo(sec)));sheet.append(sec);return sec;
      }
      let forecast=null;
      if (e.drive_file_id || e.attachments?.length || e.page_url) {
        const files=$("details","dp-menu dp-files"),links=$("div","dp-sources");
        files.append($("summary","","Originals and attachments"));
        if (e.drive_file_id) links.append(link("Original in Drive ↗",original(e.drive_file_id)));
        if (e.page_url) links.append(link("Grok Page ↗",e.page_url));
        for (const file of e.attachments || []) links.append(link(file.label+" ↗",original(file.drive_file_id)));
        files.append(links);tools.append(files);
        menu.addEventListener("toggle",()=>{if(menu.open) files.open=false;});
        files.addEventListener("toggle",()=>{if(files.open) menu.open=false;});
      }
      sheet.append(tools);
      e.sections.forEach(s=>{
        const sec = section(s.title);
        for (const item of s.items) {
          const story = $("article","dp-story");
          articleBody(story,item,s,e,original(e.drive_file_id));
          if (!forecast && story.querySelector(".dp-week")) {
            forecast=story;story.tabIndex=-1;
            tools.append(button("Week ahead ↓","dp-link dp-week-jump",()=>goTo(forecast)));
          }
          const foot = $("div","dp-sources");
          for (const source of item.sources) foot.append(link(source.label+" ↗",source.url));
          if (s.id==="french") foot.append(link("Open French deck →","#deck"));
          if (!local) foot.append(action(e,"s-"+item.id,"+ Add to today",item.title));
          story.append(foot); sec.append(story);
        }
      });
      if (e.quiz.length) {
        const quiz = section("Pop quiz");
        for (const qa of e.quiz) {
          const q = $("details","dp-question");
          q.append($("summary","",qa.question),$("p","dp-body",qa.answer)); quiz.append(q);
        }
      }
      const end = $("div","dp-between dp-end");
      end.append(button("← My day","dp-link",opts.today));
      if (!opts.sampleDate) end.append(local ? previewControl() : link("Browse archive","#dispatch/archive"));
      dateForecast(sheet,e);
      sheet.append(end); reader.append(sheet); updateActions(); focusHeading(heading);
      if (window.BriefMotion) window.BriefMotion.enter(sheet,".dp-lead,.dp-intro,.dp-window");
    }
    function missing(message,retry=true) {
      readerNav(model.dateOK(selection) ? selection : day);
      const panel=$("div","dp-paper dp-archive"), notice=$("p","dp-summary",message);
      panel.append(notice); reader.append(panel); focusHeading(notice);
      if (!opts.sampleDate) {
        const row=$("div","dp-sources");
        if (retry) row.append(button("Retry","dp-link",()=>selection ? show(selection) : refresh()));
        row.append(previewControl());panel.append(row);
      }
    }
    async function fetchDate(date,exact,controller) {
      if (opts.sample && opts.sampleDate) {
        if (!validIssue(opts.sample,model)) throw Error("Invalid sample");
        return !exact || date === opts.sampleDate ? opts.sample : null;
      }
      const db = opts.client();
      if (!db) throw Error("No connection");
      const timer = setTimeout(()=>controller.abort(),12000);
      try { return await requestEdition(db,account,date,exact,controller.signal,model); }
      finally { clearTimeout(timer); }
    }
    async function refresh() {
      if (!active()) return;
      const seq = ++editionSeq;
      mainController?.abort(); mainController = new AbortController();
      if (day !== today()) {
        day = today();
        if (viewing) {
          dateForecast(reader,viewing);
          if (readerStatus) editionStatus(readerStatus,viewing);
        }
        if (!editing) paintTasks();
        paintCover();
      }
      lastSync = Date.now(); loading = true;
      if (!latest) paintCover();
      try {
        const edition = await fetchDate(day,false,mainController);
        if (!active() || seq!==editionSeq) return;
        latest=edition; issueError=false;
      } catch {
        if (!active() || seq!==editionSeq) return;
        issueError=true;
      }
      loading=false; paintCover();
      if (selection === "") {
        if (!latest) {
          viewing=readerStatus=null;
          missing(issueError ? "Couldn’t reach the archive." : "The morning edition hasn’t arrived yet.");
        }
        else if (!viewing) { viewing=latest; renderIssue(latest); }
        else if (readerStatus) editionStatus(readerStatus,viewing);
      }
    }
    async function show(date) {
      if (!active()) return;
      const seq=++archiveSeq;
      ++fileSeq;
      archiveController?.abort(); selection=date; viewing=null; readerStatus=null;
      if (date === null) {
        reader.replaceChildren();
        if (document.body.dataset.tab==="today") focusHeading(heading);
        return;
      }
      window.scrollTo(0,0);
      if (date==="archive" && !opts.sampleDate) return browse(seq);
      if (date==="preview" && !opts.sampleDate) {
        if (preview) renderIssue(preview,true);
        else missing("No preview in this tab. Choose a Dispatch JSON file. It stays here until you reload.",false);
        return;
      }
      if (date && (!model.dateOK(date) || date > day)) {selection=day;missing("Choose an edition dated today or earlier.");return;}
      if (!date || latest?.issue_date===date) {
        if (latest) {viewing=latest;renderIssue(latest);}
        else missing(loading ? "Checking for an edition…" : issueError ? "Couldn’t reach the archive." : "Waiting for the latest edition.",!loading);
        return;
      }
      archiveController = new AbortController();
      readerNav(date); reader.append($("p","dp-empty","Opening the archive…"));
      const cached=archive.find(entry=>entry.e.issue_date===date);
      try {
        const e=await fetchDate(date,true,archiveController);
        if (!active() || seq!==archiveSeq) return;
        if (!e) {missing("No edition was saved for "+format(date,true)+".");return;}
        viewing=e; renderIssue(e);
      } catch {
        if (!active() || seq!==archiveSeq) return;
        if (cached) {viewing=cached.e;renderIssue(viewing,false,true);}
        else missing("Couldn’t retrieve this edition.");
      }
    }
    const unsubscribe = state.subscribe(k=>{
      if (k!=="agenda" || !active()) return;
      if (!editing) paintTasks(); updateActions();
    });
    function onFocus() {
      if (!active() || document.hidden) return;
      updateDay();
      if (!opts.sample && Date.now()-lastSync>30000) refresh();
    }
    const pulse = setInterval(()=>{
      if (!active() || document.hidden) return;
      updateDay();
      if (!opts.sample && Date.now()-lastSync >= (latest?.issue_date===day ? 1800000 : 300000)) refresh();
    },60000);
    window.addEventListener("online",refresh); window.addEventListener("focus",onFocus);
    document.addEventListener("visibilitychange",onFocus);
    paintTasks(); refresh();
    function findTasks(match) {
      if (!active()) return [];
      const groups=model.groups(agenda(),day);
      return ["today","later","done"].flatMap(k=>groups[k].filter(r=>match(r.title)).map(r=>({
        label:r.title, detail:({today:"Today",later:"Later",done:"Done"})[k],
        jump() {
          if (!active()) return null;
          if (editing) { notify("Save or cancel your edit first."); return list.querySelector(".dp-editor"); }
          const now=model.groups(agenda(),day);
          const group=["today","later","done"].find(t=>now[t].some(item=>item.id===r.id));
          if (!group) { notify("This task is no longer available.");return board; }
          tab=group;revealTask(r.id);
          return Array.from(list.children).find(item=>item.dataset.motionKey===r.id) || board;
        }
      })));
    }
    return {show,refresh,findTasks,clear() {
      destroyed=true; mainController?.abort(); archiveController?.abort(); clearInterval(pulse);
      archive=[]; preview=null; query=returnDate="";
      clearTimeout(toastTimer);unsubscribe(); window.removeEventListener("online",refresh);
      window.removeEventListener("focus",onFocus);document.removeEventListener("visibilitychange",onFocus);
      feedback.remove(); home.replaceChildren(); home.hidden=true; reader.replaceChildren(); latest=viewing=readerStatus=null;
    }};
  }
  let view;
  root.DispatchDesk = {
    init(opts) { view?.clear(); view = mount(opts); },
    findTasks(match) { return view?.findTasks(match) || []; },
    show(date) { return view?.show(date); }, refresh() { return view?.refresh(); },
    clear() { view?.clear(); view=undefined; }
  };
  if (typeof module !== "undefined" && module.exports) module.exports = { validIssue, actionID, requestEdition, archivePage, driveURL, readPreview, searchText };
})(typeof window === "undefined" ? globalThis : window);
