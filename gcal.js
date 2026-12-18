/*
 * Google Calendar is a read-only layer for Focus and Month. Load after state.js.
 * GCal.clean(payload), .rowsOf(payload), .range(now) are pure. Invalid input gives null or [].
 * GCal.create({account,writer,storage,fetch,url,now,online,signedIn,local}) uses a session-bound
 * fetch supplied by the shell. No Google credentials or AppState writes. snapshot() is synchronous.
 * refresh(force), select(ids), disconnect(), connect() resolve {status, ...}, never reject.
 * init(options) mounts settings and the Focus prompt. rows() returns validated display rows.
 * detail(row) opens a separate dialog. callback(parts) consumes the calendar return route.
 */
(function () {
  "use strict";
  const TTL = 15*60000, LIMIT = 10000, CALENDARS = 1000;
  const errors = {
    unauthenticated:"Sign in to Daily Briefing to refresh your calendar.",
    forbidden:"This account can’t access Google Calendar.",
    not_connected:"Connect Google Calendar to see new events.",
    scope_missing:"Connect again and allow read-only calendar access.",
    reconnect_required:"Connect Google Calendar again to resume updates.",
    rate_limited:"Google Calendar is busy. Try again later.",
    selection:"Choose between 1 and 20 calendars.",
    bad_request:"Google Calendar couldn’t apply that change.",
    upstream:"Couldn’t reach Google Calendar. Try again.",
    offline:"Offline. Your calendar will refresh when you’re back online.",
    readonly:"Choose Use here to update Google Calendar.",
    storage:"Couldn’t save the calendar on this device. Free some space and retry.",
    partial:"Some calendars couldn’t refresh.",
    draft:"Finish your draft or activity before connecting. It’s still here."
  };
  const reconnect = code=>["not_connected","scope_missing","reconnect_required"].includes(code);
  const text = (s,n)=>typeof s==="string" ? s.slice(0,n).replace(/[\x00-\x1f\x7f]/g," ").trim() : "";
  const id = s=>typeof s==="string" && s.length>0 && s.length<=1024 && text(s,1024)===s &&
    !["__proto__","constructor","prototype"].includes(s);
  const time = s=>typeof s==="string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
  const date = s=>window.AppState.agenda.dateOK(s);
  const stamp = s=>typeof s==="string" && s.length<=48 && date(s.slice(0,10)) &&
    /^\d{4}-\d\d-\d\dT/.test(s) && Number.isFinite(Date.parse(s));
  function range(now) {
    try {
      const model = window.AppState.agenda, today = model.eastern(now);
      return {from:model.shift(today,-60),to:model.shift(today,400)};
    } catch { return null; }
  }
  function https(value,auth=false) {
    try {
      if (typeof value!=="string" || value.length>4096 || !/^https:\/\//i.test(value)) return "";
      const url = new URL(value);
      if (url.protocol!=="https:" || url.username || url.password ||
          (auth && url.origin!=="https://accounts.google.com")) return "";
      return url.href;
    } catch { return ""; }
  }
  function cleanEvent(e,from,to) {
    if (!e || !id(e.calendar) || typeof e.id!=="string" || !e.id.startsWith(e.calendar+"/") ||
        !id(e.id.slice(e.calendar.length+1)) || !date(e.day) || e.day>to ||
        (e.end!=="" && (!date(e.end) || e.end<e.day)) || (e.end || e.day)<from ||
        typeof e.all_day!=="boolean" || typeof e.declined!=="boolean" ||
        (e.all_day ? e.time!=="" || e.endTime!=="" : !time(e.time) || (e.endTime!=="" && !time(e.endTime))) ||
        !["confirmed","tentative"].includes(e.status) || !text(e.title,300)) return null;
    return {id:e.id,calendar:e.calendar,title:text(e.title,300),day:e.day,end:e.end,time:e.time,endTime:e.endTime,
      all_day:e.all_day,status:e.status,declined:e.declined,type:text(e.type,48),location:text(e.location,500),
      link:https(e.link),recurring:e.recurring===true,updated:stamp(e.updated) ? e.updated : ""};
  }
  function clean(data) {
    try {
      if (!data || !stamp(data.fetched_at) || !date(data.from) || !date(data.to) || data.to<data.from ||
          Date.parse(data.to)-Date.parse(data.from)>460*86400000 || !Array.isArray(data.events) ||
          data.events.length>LIMIT || !Array.isArray(data.partial) || data.partial.length>CALENDARS) return null;
      const seen = Object.create(null), events = [];
      for (const raw of data.events) {
        const e = cleanEvent(raw,data.from,data.to);
        if (!e || seen[e.id]) continue;
        seen[e.id] = true;
        events.push(e);
      }
      if (data.events.length && !events.length) return null;
      return {fetched_at:data.fetched_at,from:data.from,to:data.to,events,partial:data.partial.filter(id)};
    } catch { return null; }
  }
  function connection(data) {
    if (data?.connected===false) return {connected:false};
    if (data?.connected!==true || typeof data.scope_ok!=="boolean" ||
        !Array.isArray(data.calendars) || data.calendars.length>CALENDARS) return null;
    const seen = Object.create(null), calendars = [];
    for (const c of data.calendars) {
      if (!id(c?.id) || seen[c.id] || typeof c.selected!=="boolean") continue;
      seen[c.id] = true;
      calendars.push({id:c.id,summary:text(c.summary,180) || c.id,primary:c.primary===true,selected:c.selected});
    }
    if (data.calendars.length && !calendars.length) return null;
    return {connected:true,scope_ok:data.scope_ok,account:text(data.account,320),
      connected_at:text(data.connected_at,48),calendars};
  }
  function mapRows(data) {
    return data.events.filter(e=>!e.declined).map(e=>({
      id:"gcal:"+e.id,kind:"event",readonly:true,source:"gcal",title:e.title,day:e.day,end:e.end,
      time:e.time,endTime:e.endTime,link:e.link,location:e.location,calendar:e.calendar
    }));
  }
  const rowsOf = raw=>{ const data=clean(raw); return data ? mapRows(data) : []; };

  function create(options={}) {
    const {writer,account,now=Date.now,online=()=>true,signedIn=()=>true,local=false} = options;
    const key = "daily-briefing:gcal:v1:"+account;
    let info=null, data=null, rows=[], failure="", checked=0, retryAt=0, pending=false, generation=0;
    function install(next) {
      data=next;
      if (data) {
        const selected=new Set(info.calendars.filter(c=>c.selected).map(c=>c.id));
        data.events=data.events.filter(e=>selected.has(e.calendar));
      }
      rows=data ? mapRows(data) : [];
    }
    function load() {
      try {
        const raw=JSON.parse((options.storage || window.localStorage).getItem(key));
        const saved=connection(raw?.info), events=clean(raw?.data);
        info=saved;
        install(saved?.connected ? events : null);
        failure=data?.partial.length ? "partial" : "";
        checked=data ? Date.parse(data.fetched_at) : 0;
        generation++;
      } catch { /* Blocked storage must not prevent an online refresh. */ }
    }
    load();
    function snapshot() {
      try {
        const at=now(), age=at-checked;
        const stale=!!failure || !online() || age<0 || age>=TTL || !checked || (!!data && data.from!==range(at)?.from);
        return {info,rows,stale,updated:data?.fetched_at || "",status:failure || "ok",retryAt};
      } catch { return {info:null,rows:[],stale:true,updated:"",status:"upstream"}; }
    }
    const allowed=()=>writer.account()===account && writer.isWriter() && (!writer.canWrite || writer.canWrite(account));
    function store() {
      if (!allowed()) return "readonly";
      try {
        if (writer.setItem(key,JSON.stringify({info,data}))) return data?.partial.length ? "partial" : "ok";
      } catch {}
      return allowed() ? "storage" : "readonly";
    }
    async function request(action,fields,version) {
      if (!allowed() || version!==generation) throw "readonly";
      const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),30000);
      try {
        const response=await options.fetch(options.url,{
          method:"POST",headers:{"Content-Type":"application/json"},redirect:"error",cache:"no-store",
          body:JSON.stringify({action,...fields}),signal:controller.signal
        });
        const result=await response.json();
        if (!allowed() || version!==generation || !signedIn()) throw "readonly";
        if (!response.ok || result?.error) {
          if (result?.error==="rate_limited") retryAt=now()+1000*Math.min(86400,Math.max(1,Number(result.retry_after)||60));
          throw Object.hasOwn(errors,result?.error) ? result.error : "upstream";
        }
        return result;
      } finally { clearTimeout(timer); }
    }
    async function run(action,force,ids) {
      if (pending) return {status:"busy"};
      pending=true;
      try {
        if (local) return {status:"local"};
        if (!online() || !signedIn()) throw "offline";
        if (!allowed()) return {status:"readonly"};
        if (action==="status" && !force && checked && !failure && now()>=checked && now()-checked<TTL &&
            (!data || data.from===range(now()).from)) return {status:"cached"};
        if (now()<retryAt) throw "rate_limited";
        if (action==="select" && Array.isArray(ids) && (!ids.length || ids.length>20)) return {status:"selection"};
        if (action==="select" && (!Array.isArray(ids) ||
            !ids.every(x=>id(x) && info?.calendars?.some(c=>c.id===x)))) throw "bad_request";
        const version=generation;
        const reply=await request(action,ids ? {calendars:ids} : {},version);
        if (action==="connect") {
          const url=https(reply?.url,true);
          if (!url) throw "upstream";
          return {status:"ok",url};
        }
        const next=connection(reply);
        if (!next || (action==="disconnect" && next.connected)) throw "upstream";
        if (!next.connected) {
          const save=info?.connected!==false || action==="disconnect";
          info=next;
          checked=now();
          install(null);
          failure="";
          if (save) {
            const status=store();
            if (status!=="ok") throw status;
          }
          return {status:"disconnected"};
        }
        const changed=info?.connected && (next.account!==info.account || next.connected_at!==info.connected_at);
        info=next;
        if (changed) {
          install(null);
          const status=store();
          if (status!=="ok") throw status;
        }
        if (!next.scope_ok) throw "scope_missing";
        const selected=new Set(info.calendars.filter(c=>c.selected).map(c=>c.id));
        if (data && data.events.some(e=>!selected.has(e.calendar))) {
          install({...data});
          const status=store();
          if (status!=="ok" && status!=="partial") throw status;
        }
        const span=range(now());
        const incoming=clean(await request("events",span,version));
        if (!incoming || incoming.from!==span.from || incoming.to!==span.to) throw "upstream";
        // The server may fall back to Google's "primary" alias when its calendar lookup failed.
        const primary=info.calendars.find(c=>c.primary && c.selected);
        if (primary && primary.id!=="primary") {
          for (const e of incoming.events) {
            if (e.calendar!=="primary") continue;
            e.id=primary.id+e.id.slice(e.calendar.length);
            e.calendar=primary.id;
          }
          incoming.partial=incoming.partial.map(id=>id==="primary" ? primary.id : id);
        }
        // Keep the last known rows for a calendar that failed within an otherwise good response.
        if (incoming.partial.length && data) {
          const missing=new Set(incoming.partial), seen=new Set(incoming.events.map(e=>e.id));
          for (const e of data.events) {
            if (missing.has(e.calendar) && !seen.has(e.id) && e.day<=span.to && (e.end || e.day)>=span.from &&
                incoming.events.length<LIMIT) incoming.events.push(e);
          }
        }
        install(incoming);
        checked=Date.parse(data.fetched_at);
        const status=store();
        if (status!=="ok") throw status;
        failure="";
        return {status:"ok"};
      } catch (e) {
        const status=typeof e==="string" && Object.hasOwn(errors,e) ? e : "upstream";
        if (status!=="readonly") failure=status;
        return {status,retryAt};
      } finally { pending=false; }
    }
    return {key,load,snapshot,refresh:force=>run("status",force),connect:()=>run("connect"),
      select:ids=>run("select",true,ids),disconnect:()=>run("disconnect")};
  }

  function el(tag,label) {
    const n=document.createElement(tag);
    if (label!==undefined) n.textContent=label;
    return n;
  }
  function button(label,fn,write=true) {
    const b=el("button",label);
    b.type="button";
    b.onclick=fn;
    if (write) b.dataset.gcalWrite="";
    return b;
  }
  function detail(row) {
    const item=display?.rows().find(r=>r.id===row?.id);
    if (!item) return;
    const dialog=el("dialog"), heading=el("h2",item.title);
    dialog.className="gc-detail";
    heading.id="gc-title";
    dialog.setAttribute("aria-labelledby",heading.id);
    const day=d=>new Date(d+"T12:00:00Z").toLocaleDateString("en-US",{
      month:"short",day:"numeric",year:"numeric",timeZone:"UTC"
    });
    const time=t=>t ? (+t.slice(0,2)%12 || 12)+t.slice(2)+(+t.slice(0,2)<12 ? " AM" : " PM") : "";
    const end=item.end>item.day ? [day(item.end),time(item.endTime)].filter(Boolean).join(" at ") : time(item.endTime);
    const when=day(item.day)+(item.time ? " at "+time(item.time) : "")+(end ? " – "+end : "")+(item.time ? " ET" : " · All day");
    dialog.append(el("small","Google Calendar · Read only"),heading,el("p",when));
    if (item.location) dialog.append(el("p",item.location));
    dialog.append(el("p",display.calendar(item.calendar)));
    if (item.link) {
      const link=el("a","Open in Google Calendar");
      link.href=item.link;
      link.target="_blank";
      link.rel="noopener noreferrer";
      dialog.append(link);
    }
    dialog.append(button("Done",()=>dialog.close(),false));
    dialog.addEventListener("close",()=>dialog.remove(),{once:true});
    document.body.append(dialog);
    dialog.showModal();
  }

  function mount(options) {
    const {writer,account,signedIn,local,update,busy}=options;
    const api=create({...options,online:()=>window.navigator?.onLine!==false});
    const settings=document.getElementById("gc-settings"), controls=document.getElementById("gc-controls");
    const status=document.getElementById("gc-status"), result=document.getElementById("gc-result");
    const prompt=document.querySelector(".gc-prompt"), month=document.querySelector(".gc-month");
    let dismissed=false, working=false, timer, lastRows, forceNext=false, callbackPending=false;
    const active=()=>writer.account()===account;
    const rows=()=>active() ? api.snapshot().rows : [];
    const calendar=id=>api.snapshot().info?.calendars?.find(c=>c.id===id)?.summary || id;
    function announce(message) {
      clearTimeout(timer);
      result.textContent=message;
      timer=setTimeout(()=>result.textContent="",9000);
    }
    function paint(message="") {
      if (!active()) return;
      const s=api.snapshot(), info=s.info;
      const stale=s.updated && s.stale ? "Google Calendar is out of date." : "";
      if (month) month.textContent=stale;
      if (s.rows!==lastRows) {
        lastRows=s.rows;
        update();
      }
      settings.hidden=local;
      if (local) return;
      const connect=reconnect(s.status) || info?.connected===false;
      const start=()=>act("connect");
      const previous=document.activeElement, focusId=previous?.dataset?.gcControl;
      const inside=controls.contains(previous);
      controls.replaceChildren();
      if (prompt) {
        prompt.replaceChildren();
        if (stale) prompt.append(el("span",stale));
        if (connect && !dismissed && signedIn()) {
          prompt.append(button("Connect Google Calendar",start),el("span","Read only"),
            button("Dismiss",()=>{ dismissed=true; paint(); },false));
        }
      }
      if (info?.account) controls.append(el("p",info.account));
      if (s.updated) {
        const when=new Date(s.updated).toLocaleString("en-US",{
          month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZone:"America/New_York"
        });
        controls.append(el("small","Updated "+when+" ET"));
      }
      if (stale) controls.append(el("p",stale));
      if (connect) {
        controls.append(el("p","Show events in Focus and Month with read-only access."),
          button("Connect Google Calendar",start));
      } else if (info?.connected) {
        for (const c of info.calendars) {
          const label=el("label"), box=el("input");
          box.type="checkbox";
          box.checked=c.selected;
          label.dataset.gcalWrite=box.dataset.gcalWrite="";
          box.dataset.gcControl=c.id;
          box.onchange=()=>{
            const ids=info.calendars.filter(item=>item===c ? box.checked : item.selected).map(item=>item.id);
            return act("select",ids);
          };
          label.append(box,el("span",c.summary));
          controls.append(label);
        }
      }
      if (!connect || s.updated) controls.append(button("Refresh",()=>act("refresh")));
      if (info?.connected) controls.append(button("Disconnect",()=>{
        if (window.confirm("Disconnect Google Calendar and remove its events from this device?")) return act("disconnect");
      }));
      for (const b of controls.querySelectorAll("button")) b.dataset.gcControl="action:"+b.textContent;
      if (inside && focusId) {
        const items=[...controls.querySelectorAll("[data-gc-control]")];
        (items.find(n=>n.dataset.gcControl===focusId) || items[0])?.focus({preventScroll:true});
      }
      status.textContent=message || errors[s.status] || "";
    }
    // Count from the server's fetch time, not page load or the start of the request.
    let refreshTimer;
    function schedule() {
      clearTimeout(refreshTimer);
      if (local || !active() || document.hidden) return;
      const s=api.snapshot(), age=Date.now()-Date.parse(s.updated);
      const delay=!s.stale && age>=0 && age<TTL ? TTL-age : TTL;
      refreshTimer=setTimeout(()=>resume(),delay);
    }
    async function act(action,ids,automatic=false) {
      if (!active() || local) return;
      if (working) {
        if (!automatic) paint("An update is in progress. Try again in a moment.");
        return;
      }
      if (action==="connect" && busy()) { announce(errors.draft); paint(errors.draft); return; }
      working=true;
      try {
        if (!automatic) status.textContent=action==="refresh" ? "Refreshing…" : "Working…";
        const reply=action==="refresh" ? await api.refresh(!automatic || forceNext) : await api[action](ids);
        if (reply.status!=="readonly" && reply.status!=="offline") forceNext=false;
        if (!active()) return;
        if (reply.url) {
          // A draft or a lease change during the round trip must also stop navigation.
          if (busy()) { announce(errors.draft); paint(errors.draft); return; }
          if (writer.canWrite(account)) { window.location.assign(reply.url); return; }
          reply.status="readonly";
        }
        const message=errors[reply.status] || (reply.status==="disconnected" ? "Google Calendar disconnected." :
          reply.status==="ok" ? "Google Calendar updated." : "");
        if (automatic && reply.status==="cached") return;
        if (automatic && reply.status==="readonly") {
          if (api.snapshot().stale) paint();
          return;
        }
        paint(automatic ? "" : message);
        if (!automatic && message && !document.getElementById("accountMenu")?.open) announce(message);
      } finally { working=false; schedule(); }
    }
    function resume(force=false) {
      if (force) forceNext=true;
      if (document.hidden || !active() || local) return;
      return act("refresh",null,true);
    }
    function callback(parts) {
      const codes={denied:"Access was declined.",state:"The connection expired.",scope:"Read-only access is required.",
        exchange:"Google couldn’t finish connecting.",server:"The calendar service is unavailable."};
      const ok=parts.length===2 && parts[1]==="connected";
      const why=parts.length===3 && parts[1]==="failed" && Object.hasOwn(codes,parts[2]) ? codes[parts[2]] : "Try again in Account.";
      announce(ok ? "Checking your Google Calendar connection…" : "Google Calendar didn’t connect. "+why);
      callbackPending=true;
      return writer.settled().then(()=>{
        callbackPending=false;
        return resume(true);
      }).then(()=>{
        if (!ok || !active()) return;
        const s=api.snapshot();
        announce(s.info?.connected && !reconnect(s.status) && !s.stale ? "Google Calendar connected." :
          errors[s.status] || "Check your Google Calendar connection in Account.");
      });
    }
    paint();
    if (!local) {
      window.addEventListener("storage",event=>{
        if (active() && (event.key===api.key || event.key===null)) { api.load(); paint(); schedule(); }
      });
      window.addEventListener("online",()=>resume(true));
      window.addEventListener("offline",()=>paint());
      document.addEventListener("visibilitychange",()=>{ if (!document.hidden) resume(true); });
      writer.onChange(on=>{ if (on && !callbackPending) resume(); });
      writer.settled().then(()=>{ if (!callbackPending) resume(); });
    }
    return {rows,calendar,resume,callback};
  }
  let display;
  window.GCal={create,clean,rowsOf,range,detail,
    init(options) { display=mount(options); },
    rows:()=>display?.rows() || [],
    resume:()=>display?.resume(true),
    callback:parts=>display?.callback(parts)
  };
})();
