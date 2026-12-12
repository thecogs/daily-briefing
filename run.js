// A measured run is one optional entry per day. Boolean cardio ticks never imply a distance.
(function (root) {
  "use strict";
  function read(entry) {
    if (!entry || Array.isArray(entry) || !Number.isInteger(entry.meters) ||
        entry.meters < 1 || entry.meters > 500000 ||
        !Number.isInteger(entry.seconds) || entry.seconds < 0 || entry.seconds > 86400) return null;
    return {meters:entry.meters, seconds:entry.seconds};
  }
  function parse(km,time) {
    if (!/^\d{1,3}([.,]\d{1,3})?$/.test(km.trim())) return null;
    const meters = Math.round(Number(km.trim().replace(",","."))*1000);
    const parts = time.trim();
    if (parts && !/^(?:\d{1,2}:[0-5]\d|\d{1,4}):[0-5]\d$/.test(parts)) return null;
    const seconds = parts ? parts.split(":").reduce((n,s)=>n*60 + Number(s),0) : 0;
    if (parts && !seconds) return null;
    return read({meters,seconds});
  }
  function clock(n) {
    const pad = num=>String(num).padStart(2,"0");
    return (n>=3600 ? Math.floor(n/3600)+":"+pad(Math.floor(n/60)%60) : Math.floor(n/60))+":"+pad(n%60);
  }
  const distance = m => (m/1000).toLocaleString(undefined,{maximumFractionDigits:3})+" km";
  const pace = run => run.seconds ? clock(Math.max(1,Math.round(run.seconds*1000/run.meters)))+" /km" : "";
  const summary = run => [distance(run.meters),run.seconds && clock(run.seconds),pace(run)].filter(Boolean).join("  ·  ");
  // Roll up only measured distances. An old Run check carries no timing or distance.
  function measure(days) {
    let runs=0, meters=0, timedMeters=0, seconds=0, goals=0, best=0;
    for (const day of days) {
      const entry=read(day?._run);
      if (!entry) continue;
      runs++;
      meters+=entry.meters;
      if (entry.meters>=5000) goals++;
      if (entry.seconds) {
        timedMeters+=entry.meters;
        seconds+=entry.seconds;
        if (entry.meters===5000 && (!best || best>entry.seconds)) best=entry.seconds;
      }
    }
    return {runs,meters,goals,best,pace:timedMeters ? pace({seconds,meters:timedMeters}) : ""};
  }
  function history(panel,store,today,shift) {
    const add=(parent,tag,cls,text)=>{
      const el=document.createElement(tag);
      el.className=cls;
      el.textContent=text;
      parent.append(el);
      return el;
    };
    const dates=Array.from({length:28},(_,i)=>shift(today,i-27));
    const range=keys=>measure(keys.map(k=>store[k]));
    const short=k=>new Date(k+"T12:00:00").toLocaleDateString(undefined,{month:"short",day:"numeric"});
    const all=range(dates);
    const head=add(panel,"div","week-title","");
    add(head,"strong","","Running");
    add(head,"span","",short(dates[0])+" – "+short(today));
    if (!all.runs) {
      add(panel,"p","bh-note","No distances logged in the last 28 days. Record a run on a Cardio day to see distance, pace and days at 5 km here.");
      const back=add(panel,"a","run-back","Open Today");
      back.href="#";
      return;
    }
    const stats=add(panel,"dl","run-stats","");
    for(const [term,value] of [["In 28 days",distance(all.meters)],["Days at 5 km or more",String(all.goals)],["Timed pace",all.pace||"—"],["Fastest exact 5K",all.best?clock(all.best):"—"]]){
      const block=add(stats,"div","","");
      add(block,"dt","",term);add(block,"dd","",value);
    }
    const weeks=Array.from({length:4},(_,i)=>dates.slice(i*7,i*7+7));
    const totals=weeks.map(week=>range(week).meters);
    const chart=add(panel,"div","run-chart","");
    weeks.forEach((week,i)=>{
      const row=add(chart,"div","run-week-row","");
      add(row,"span","",short(week[0])+" – "+short(week[6]));
      const track=add(row,"div","run-track","");
      track.setAttribute("aria-hidden","true");
      add(track,"div","","").style.width=(100*totals[i]/Math.max(...totals))+"%";
      add(row,"strong","",totals[i] ? distance(totals[i]) : "—");
    });
    add(panel,"p","bh-note","Pace uses total time divided by distance for timed runs only. A dash means there’s no measurement.");
    const table=add(panel,"table","run-table","");
    add(table,"caption","","Measured runs in the last 28 days");
    const headings=table.createTHead().insertRow();
    for(const title of ["Date","Distance","Time","Pace"]) add(headings,"th","",title).scope="col";
    const body=table.createTBody();
    for (const key of dates.reverse()) {
      const run=read(store[key]?._run);
      if (!run) continue;
      const row=body.insertRow();
      add(row,"th","",short(key)).scope="row";
      for(const value of [distance(run.meters),run.seconds ? clock(run.seconds) : "—",pace(run)||"—"]) add(row,"td","",value);
    }
  }
  if (typeof module !== "undefined") module.exports = {read,parse,clock,pace,summary,measure};
  if (!root) return;
  let host;
  function init(opts) {
    const strip=document.getElementById("runStrip");
    if (!strip) return;
    const open=strip.querySelector("[data-open-run]");
    const form=strip.querySelector("form");
    const {km,duration,cardio}=form.elements;
    const message=form.querySelector(".run-preview");
    const remove=form.querySelector("[data-run-remove]");
    const current=()=>read(opts.current()._run);
    let openedDay, original, confirming=false;
    const refresh=()=>{
      strip.hidden=!opts.enabled() && form.hidden;
      if(strip.hidden) return;
      const run=current(), days=strip.querySelector(".run-week");
      days.replaceChildren();
      let count=0;
      for(let i=6;i>=0;i--) {
        const day=new Date(opts.day()+"T12:00:00");
        day.setDate(day.getDate()-i);
        const value=read(opts.store[opts.key(day)]?._run);
        const item=document.createElement("span");
        item.className="run-day";
        item.textContent=day.toLocaleDateString(undefined,{weekday:"short"});
        const mark=document.createElement("span");
        mark.className="run-mark";
        if (value) {
          mark.style.setProperty("--run-fill",Math.min(100,value.meters/50)+"%");
          if (value.meters>=5000) { mark.textContent="✓"; count++; }
        }
        const description=day.toLocaleDateString(undefined,{month:"short",day:"numeric"})+", "+(value?summary(value):"no distance logged");
        item.title=description;
        item.setAttribute("role","img");
        item.setAttribute("aria-label",description);
        item.prepend(mark);days.append(item);
      }
      strip.querySelector("#runSummary").textContent=run ? summary(run) : count ? count+" of the last 7 days at 5 km or more" : "Log today’s distance, however far you went.";
      open.hidden=!form.hidden;
      open.textContent = run ? "Edit run" : "Log run";
      open.setAttribute("aria-expanded",String(!form.hidden));
    };
    function close() {
      form.hidden=true;
      form.reset();
      refresh();
      if (!strip.hidden) open.focus({preventScroll:true});
    }
    function preview() {
      confirming=false;
      remove.textContent="Remove entry";
      const value=parse(km.value,duration.value);
      message.textContent=value ? [(value.meters/1609.344).toLocaleString(undefined,{maximumFractionDigits:2})+" mi",pace(value)].filter(Boolean).join(" · ") : "Enter a distance in km and, if timed, minutes and seconds.";
    }
    open.onclick=()=>{
      if (!form.hidden) { close();return; }
      opts.roll();
      if (!opts.enabled()) return;
      original=current();openedDay=opts.day();
      form.hidden=false;
      km.value=original ? String(original.meters/1000) : "5";
      duration.value=original?.seconds ? clock(original.seconds) : "";
      cardio.checked=!original && !opts.current().cardio;
      cardio.parentElement.hidden=!!opts.current().cardio;
      remove.hidden=!original;
      preview();refresh();
      km.focus();km.select();
    };
    form.oninput=preview;
    form.querySelector(".run-check").addEventListener("click",()=>{ confirming=false; remove.textContent="Remove entry"; });
    form.querySelector("[data-run-cancel]").onclick=close;
    form.onkeydown=e=>{if(e.key==="Escape"){e.preventDefault();close();}};
    function commit(value) {
      opts.roll();
      if (openedDay!==opts.day() || !opts.enabled() || JSON.stringify(current())!==JSON.stringify(original)) {
        message.textContent="The day or entry changed. Cancel and reopen the log before editing.";
        return;
      }
      if (!opts.save(value, !!value && cardio.checked && !cardio.parentElement.hidden)) {
        // Storage pressure can leave an accepted edit in memory for the normal retry queue.
        // Only advance the baseline when that is the exact value this form just submitted.
        if (JSON.stringify(current())===JSON.stringify(value)) original=value;
        message.textContent="Run not saved. Choose Use here or check device storage, then retry.";
        return;
      }
      close();
    }
    form.onsubmit=e=>{
      e.preventDefault();
      const value=parse(km.value,duration.value);
      if (value) commit(value);
      else message.textContent="Use 0.001–500 km. Time can be blank or up to 24:00:00, with two digits for seconds.";
    };
    remove.onclick=()=>{
      if (confirming) { commit(null);return; }
      message.textContent="Remove today’s distance and time? Your Cardio check stays as it is.";
      confirming=true;remove.textContent="Confirm removal";
    };
    host={refresh,busy:()=>!form.hidden};
    refresh();
  }
  root.BriefRun={init,read,summary,history,refresh:()=>host?.refresh(),busy:()=>host?.busy()};
})(typeof window!=="undefined" ? window : null);
