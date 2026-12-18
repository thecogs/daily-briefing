// A moving window of Monday-first months. Only the shared Focus sheet writes the agenda.
// Deadlines show as a flag with a count on their day and in their own section of the day dialog.
(function () {
  "use strict";
  const WEEK_START = 1, FIRST = "1900-01", LAST = "2200-12", FIRST_DAY = FIRST+"-01", LAST_DAY = LAST+"-31";
  const days = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
  const ym = date=>date.slice(0,7);
  const valid = m=>/^\d{4}-(0[1-9]|1[012])$/.test(m) && m>=FIRST && m<=LAST;
  const monthName = new Intl.DateTimeFormat("en-US",{month:"long",year:"numeric",timeZone:"UTC"});
  const dayName = new Intl.DateTimeFormat("en-US",{weekday:"long",day:"numeric",month:"long",year:"numeric",timeZone:"UTC"});
  const label = (format,date)=>format.format(Date.parse(date+"T12:00:00Z"));
  const shortDate = new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
  function offset(m,n) {
    return new Date(Date.UTC(+m.slice(0,4),+m.slice(5)-1+n,1)).toISOString().slice(0,7);
  }
  function clock(time) {
    if (!time) return "";
    const hour = +time.slice(0,2);
    return (hour%12 || 12)+time.slice(2)+(hour<12 ? "a" : "p");
  }
  function el(tag,cls,text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text!==undefined) node.textContent = text;
    return node;
  }
  const plural = (n,word)=>n+" "+word+(n===1 ? "" : "s");
  // PlannerUI is optional: a missing or failing module leaves the row without badges.
  function badges(parent,row,today) {
    try { window.PlannerUI?.badges?.(parent,row,today); } catch (e) { /* no badges */ }
  }
  function button(cls,text,action,name) {
    const b = el("button",cls,text);
    b.type = "button";
    b.onclick = action;
    if (name) b.setAttribute("aria-label",name);
    return b;
  }

  function mount({view,state,setMonth}) {
    const model = state.agenda, account = state.account();
    const active = ()=>visible && state.account()===account;
    const header = el("div","mo-head"), title = el("h1","mo-title");
    title.setAttribute("aria-live","polite");
    const prev = button("mo-step","‹",()=>jump(offset(current,-1)),"Previous month");
    const next = button("mo-step","›",()=>jump(offset(current,1)),"Next month");
    const controls = el("div","mo-controls");
    controls.append(prev,button("mo-today","Today",()=>jump(ym(today),today)),next);
    const weekdays = el("div","mo-weekdays");
    for (const name of days) weekdays.append(el("span","",name));
    const range = el("div","gc-range");
    header.append(title,controls,el("div","gc-month"),range,weekdays);
    // Google Calendar is fetched for a fixed Eastern window. Say so on a month that reaches outside it.
    function coverage() {
      const w = window.GCal?.window?.();
      const first = current+"-01", last = model.shift(offset(current,1)+"-01",-1);
      range.textContent = w && (first<w.from || last>w.to) ?
        "Google Calendar events are shown only from "+label(shortDate,w.from)+" to "+label(shortDate,w.to)+"." : "";
    }
    const snapshot = ()=>({agenda:state.get("agenda"),overlay:window.GCal?.rows()});
    const between = (src,from,to)=>model.between(src.agenda,from,to,src.overlay);
    const stack = el("div","mo-stack"), dialog = el("dialog","mo-dialog");
    dialog.setAttribute("aria-labelledby","mo-day-title");
    view.replaceChildren(header,stack,dialog);
    let visible = false, current, today, selected, source, phone, limit, timer, openDate, dayRows, handoff = false;
    let scrollFrame = 0, sizeFrame = 0, listening = false;
    const nodes = new Map();
    const cell = date=>stack.querySelector('[data-date="'+date+'"]');
    function select(date) {
      const old = cell(selected);
      if (old) old.tabIndex = -1;
      selected = date;
      cell(date).tabIndex = 0;
    }
    // The cell is the roving tab stop and outlives any redraw of its items.
    function home(date) {
      const target = date && cell(date);
      if (!target) return;
      select(date);
      target.focus({preventScroll:true});
    }
    // The shared editor's sheet returns focus to its invoker on Cancel, so hand it
    // a live cell. A save redraws the month first; put focus back on that cell.
    function open(date,start) {
      if (dialog.open) {
        handoff = true;
        dialog.close();
      }
      home(date);
      if (active()) start(()=>{
        refresh();
        if (active()) home(selected);
      });
    }

    function planned(row) {
      if (row.day===model.SOMEDAY) return "Someday";
      try {
        const text = window.PlannerUI?.dayLabel?.(row,today);
        if (typeof text==="string" && text) return text;
      } catch (e) { /* fall back to the date */ }
      return label(dayName,row.day);
    }
    // A deadline entry (deadline=true) is the task due that day, wherever it is planned.
    function item(row,cls,continuation=false,date=row.day,deadline=false) {
      const event = row.kind==="event", done = !event && !!row.done;
      const skipped = !event && !!(model.skipped && model.skipped(row));
      const type = row.readonly ? "Google Calendar" : event ? (row.time ? "Event" : "All-day event") : skipped ? "Skipped task" : done ? "Completed task" : "Task";
      const span = row.day!==row.last;
      const range = deadline ? "Planned "+planned(row) : span ? label(dayName,row.day)+" – "+label(dayName,row.last) : "";
      const timing = deadline ? "" : clock(row.time)+(row.endTime ? " – "+clock(row.endTime) : "");
      const kind = deadline ? "Deadline" : type;
      const description = [kind,timing,row.title,range].filter(Boolean).join(" · ");
      const detail = cls==="mo-detail";
      // A detail row is named by its own text, so the badge words are read with it.
      const b = button("mo-item "+cls+(event ? " mo-event" : " mo-task")+(done ? " mo-done" : "")+(deadline ? " mo-due" : ""),"",()=>{
        if (row.readonly) window.GCal?.detail(row);
        else open(date,after=>window.Focus.edit(row,false,after));
      },detail ? undefined : description);
      b.dataset.id = row.id;
      if (deadline) b.dataset.list = "deadline";
      b.title = description;
      if (!detail) b.tabIndex = -1;
      if (detail) {
        b.append(el("strong","",row.title),el("small","",[kind,timing,range].filter(Boolean).join(" · ")));
        badges(b,row,today);
      } else {
        if (row.time && !continuation) b.append(el("span","mo-time",clock(row.time)));
        const name = el("span","mo-name",row.title);
        if (row.readonly) name.prepend(el("span","gc-mark","Google "));
        b.append(name);
      }
      return b;
    }
    function dayContent(date) {
      return [between(source,date,date),model.deadlinesBetween?.(source.agenda,date,date) || []];
    }
    function fillDay(date) {
      const heading = el("h2","",label(dayName,date));
      heading.id = "mo-day-title";
      const bar = el("div","mo-dialog-head");
      bar.append(heading,button("mo-close","Done",()=>dialog.close()));
      const [rows,due] = dayContent(date);
      dayRows = JSON.stringify([today,rows,due]);
      const list = el("div","mo-list");
      for (const row of rows) list.append(item(row,"mo-detail",false,date));
      if (!rows.length) list.append(el("p","","Nothing scheduled."));
      const parts = [bar,list];
      if (due.length) {
        const head = el("h3","mo-section","Deadlines");
        head.id = "mo-day-deadlines";
        const flags = el("div","mo-list mo-deadlines");
        flags.setAttribute("aria-labelledby","mo-day-deadlines");
        for (const row of due) flags.append(item(row,"mo-detail",false,date,true));
        parts.push(head,flags);
      }
      dialog.replaceChildren(...parts,button("mo-add","Add item",()=>{
        open(date,after=>window.Focus.prefill({day:date,period:"",tags:[]},after));
      }));
    }
    function showDay(date) {
      if (!active()) return;
      select(date);
      openDate = date;
      fillDay(date);
      if (!dialog.open) dialog.showModal();
    }
    // Redraw an open day only when its own rows changed, keeping focus on the
    // same item, else on Close if it was there, else on Add item.
    // Its deadlines and the Eastern day (badges) count as its rows.
    function redrawDay() {
      if (JSON.stringify([today,...dayContent(openDate)])===dayRows) return;
      const was = document.activeElement, inside = dialog.contains(was);
      const id = inside && was.dataset.id, list = inside && was.dataset.list;
      const close = inside && was.classList?.contains?.("mo-close");
      fillDay(openDate);
      if (!inside) return;
      const target = (id && [...dialog.querySelectorAll(".mo-detail")].find(b=>b.dataset.id===id && b.dataset.list===list)) ||
        dialog.querySelector(close ? ".mo-close" : ".mo-add");
      target.focus();
    }
    dialog.addEventListener("close",()=>{
      const date = openDate, editing = handoff;
      openDate = null;
      handoff = false;
      // A redraw may have replaced the button that opened the day.
      if (!editing && active()) home(date);
    });

    function week(w) {
      const block = el("div","mo-week");
      // The shared band sizes each visible lane to its tallest label.
      const band = el("div","mo-band");
      if (w.visibleLanes) band.style.gridTemplateRows = "repeat("+w.visibleLanes+",minmax(var(--lane),auto))";
      const legend = el("div","mo-legend");
      let number = 0;
      for (const s of w.segments) {
        if (s.hidden) continue;
        const first = w.days[s.startCol].date;
        const bar = item(s.row,"mo-bar",s.startsBefore,first);
        bar.style.gridColumn = (s.startCol+1)+" / span "+s.span;
        bar.style.gridRow = String(s.lane+1);
        if (s.startsBefore) bar.className += " mo-before";
        if (s.continuesAfter) bar.className += " mo-after";
        if (phone) {
          // Even a one-column continuation has a legible key and a full-width title.
          const key = String(++number);
          bar.replaceChildren(el("span","mo-key",key));
          const line = item(s.row,"mo-span",s.startsBefore,first);
          line.prepend(el("span","mo-key",key));
          legend.append(line);
        }
        band.append(bar);
      }
      block.append(band,legend);
      w.days.forEach((d,i)=>{
        if (!d.inMonth) return;
        const date = d.date, count = d.items.length+d.bars, due = d.deadlines.length;
        const name = label(dayName,date)+", "+plural(count,"item")+(due ? ", "+plural(due,"deadline") : "");
        const b = button("mo-day","",()=>showDay(date),name);
        b.append(el("span","",String(+date.slice(-2))));
        if (due) {
          // The day's label carries the words; the flag shape and count are the visible cue.
          const flag = el("span","mo-flag","⚑ "+due);
          flag.setAttribute("aria-hidden","true");
          flag.title = plural(due,"deadline");
          b.append(flag);
        }
        b.dataset.date = date;
        b.style.gridColumn = String(i+1);
        b.tabIndex = selected===date ? 0 : -1;
        if (d.today) b.setAttribute("aria-current","date");
        b.onkeydown = e=>navigate(e,date,i);
        block.append(b);
        if (!d.shown && !d.more) return;
        const lines = el("div","mo-lines");
        if (phone) {
          const day = button("mo-stamp",days[i]+" "+Number(date.slice(-2)),()=>showDay(date),name);
          day.tabIndex = -1;
          lines.append(day);
        } else lines.style.gridColumn = String(i+1);
        for (const row of d.items.slice(0,d.shown)) lines.append(item(row,"mo-single",false,date));
        if (d.more) {
          const more = button("mo-more","+"+d.more+" more",()=>showDay(date),"Show all "+name);
          more.tabIndex = -1;
          lines.append(more);
        }
        block.append(lines);
      });
      return block;
    }
    function render(m) {
      const layout = window.MonthGrid.build(source.agenda,+m.slice(0,4),+m.slice(5),{weekStart:WEEK_START,today,maxPerDay:limit,overlay:source.overlay});
      const section = el("section",m===LAST ? "mo-month mo-last" : "mo-month");
      section.append(el("h2","",label(monthName,m+"-01")));
      for (const w of layout.weeks) section.append(week(w));
      return section;
    }

    // Read bounds together once per frame. On a month crossing, retain the
    // overlapping sections and compensate for the exact height added/removed.
    function position(node) { return node.getBoundingClientRect().top; }
    function restore(top,node) {
      const delta = position(node)-top;
      if (Math.abs(delta)>.5) window.scrollBy(0,delta);
    }
    function center(m) {
      setMonth(m);
      if (m===current) return coverage();
      current = m;
      coverage();
      title.textContent = label(monthName,m+"-01");
      prev.disabled = m===FIRST;
      next.disabled = m===LAST;
      // Four months ahead fill a tall phone even with no items or bars.
      const keep = [];
      for (let i=-2;i<=4;i++) {
        const key = offset(m,i);
        if (valid(key)) keep.push(key);
      }
      for (const [key,node] of nodes) {
        if (!keep.includes(key)) {
          node.remove();
          nodes.delete(key);
        }
      }
      let before = null;
      for (const key of keep.reverse()) {
        if (!nodes.has(key)) {
          const node = render(key);
          stack.insertBefore(node,before);
          nodes.set(key,node);
        }
        before = nodes.get(key);
      }
      if (!cell(selected) || (!stack.contains(document.activeElement) && ym(selected)!==m)) select(m+"-01");
    }
    function scroll() {
      scrollFrame = 0;
      if (!active() || !current || dialog.open) return;
      const edge = header.getBoundingClientRect().bottom+2;
      const bounds = [...nodes.keys()].sort().map(m=>[m,position(nodes.get(m))]);
      const [m,top] = bounds.filter(([,y])=>y<=edge).pop() || bounds[0];
      if (m===current) return;
      center(m);
      restore(top,nodes.get(m));
    }
    function onScroll() {
      if (!active() || scrollFrame) return;
      scrollFrame = window.requestAnimationFrame(scroll);
    }
    function jump(m,date,focus=false) {
      if (!valid(m)) return;
      center(m);
      select(date || m+"-01");
      const target = cell(selected);
      const top = parseFloat(getComputedStyle(header).top)+header.offsetHeight;
      const row = target.closest(".mo-week");
      const first = nodes.get(m).children[1];
      const room = window.innerHeight-top-(phone ? 100 : 0);
      const fits = nodes.get(m).getBoundingClientRect().bottom-position(first)<=room;
      // Keep the start of the month above the fold when the whole month fits.
      const y = date && !fits ? position(row) : position(first);
      window.scrollBy(0,y-top);
      if (focus) target.focus({preventScroll:true});
    }
    function navigate(e,date,col) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const shifts = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:-col,End:6-col};
      let dest;
      if (e.key==="PageUp" || e.key==="PageDown") {
        const m = offset(ym(date),e.key==="PageUp" ? -1 : 1);
        const last = model.shift(offset(m,1)+"-01",-1);
        dest = m+date.slice(7);
        if (dest>last) dest = last;
      } else if (Object.hasOwn(shifts,e.key)) dest = model.shift(date,shifts[e.key]);
      else return; // Enter and Space activate the native day button.
      e.preventDefault();
      dest = dest<FIRST_DAY ? FIRST_DAY : dest>LAST_DAY ? LAST_DAY : dest;
      if (ym(dest)!==current) return jump(ym(dest),dest,true);
      select(dest);
      const target = cell(dest);
      target.focus({preventScroll:true});
      const rect = target.getBoundingClientRect(), edge = header.getBoundingClientRect().bottom;
      const bottom = window.innerHeight-(phone ? 100 : 0);
      if (rect.top<edge) window.scrollBy(0,rect.top-edge);
      else if (rect.bottom>bottom) window.scrollBy(0,rect.bottom-bottom);
    }

    const lease = document.getElementById("readOnlyBar");
    function fitLease() {
      // On phones, the writer notice sticks above the calendar.
      const height = lease && getComputedStyle(lease).position==="sticky" ? lease.offsetHeight : 0;
      view.style.setProperty("--mo-lease",height+"px");
    }
    function density() {
      fitLease();
      const width = view.clientWidth;
      phone = width<700;
      limit = phone ? 4 : width<1100 ? 3 : 5;
      view.classList.toggle("mo-phone",phone);
    }
    function refresh() {
      if (!active()) return;
      const prior = source, oldDay = today, oldLimit = limit;
      const edge = header.getBoundingClientRect().bottom;
      const anchor = [...nodes.get(current).querySelectorAll(".mo-week")].find(w=>w.getBoundingClientRect().bottom>edge);
      const date = anchor?.querySelector(".mo-day").dataset.date;
      const top = anchor && position(anchor);
      const active_ = document.activeElement;
      const focused = active_ && stack.contains(active_) ? active_.dataset.date : null;
      source = snapshot();
      today = model.eastern();
      density();
      // Validate the seven-month window once per copy, including the full
      // field clocks. A changed clock must refresh the editor's expected row.
      const months = [...nodes.keys()].sort();
      const from = months[0]+"-01", to = model.shift(offset(months.at(-1),1)+"-01",-1);
      const rows = src=>between(src,from,to), flags = src=>model.deadlinesBetween?.(src.agenda,from,to) || [];
      const before = rows(prior), after = rows(source), flagsBefore = flags(prior), flagsAfter = flags(source);
      for (const [m,node] of nodes) {
        const overlaps = row=>ym(row.day)<=m && ym(row.last)>=m, due = row=>ym(row.deadline)===m;
        if (oldLimit===limit && (today===oldDay || (ym(today)!==m && ym(oldDay)!==m)) &&
            JSON.stringify(before.filter(overlaps))===JSON.stringify(after.filter(overlaps)) &&
            JSON.stringify(flagsBefore.filter(due))===JSON.stringify(flagsAfter.filter(due))) continue;
        const updated = render(m);
        node.replaceWith(updated);
        nodes.set(m,updated);
      }
      coverage();
      if (anchor) restore(top,cell(date).closest(".mo-week"));
      if (focused) cell(focused)?.focus({preventScroll:true});
      if (dialog.open && openDate) redrawDay();
    }
    function tick() {
      clearTimeout(timer);
      if (!active() || document.hidden) return;
      if (today!==model.eastern()) refresh();
      timer = setTimeout(tick,60000-Date.now()%60000);
    }
    state.subscribe(key=>{ if (key==="agenda") refresh(); });
    // Delay layout writes until after the browser finishes the resize batch.
    const size = window.ResizeObserver && new window.ResizeObserver(()=>{
      if (sizeFrame) return;
      sizeFrame = window.requestAnimationFrame(()=>{
        sizeFrame = 0;
        if (!active()) return;
        if (phone!==(view.clientWidth<700) || (limit===5)!==(view.clientWidth>=1100)) refresh();
        else fitLease();
      });
    });
    // Window, document and resize listeners live only while Month is shown.
    function listen(on) {
      if (on===listening) return;
      listening = on;
      if (on) {
        window.addEventListener("scroll",onScroll,{passive:true});
        document.addEventListener("visibilitychange",tick);
        if (size) {
          size.observe(weekdays);
          if (lease) size.observe(lease);
        }
        return;
      }
      window.removeEventListener("scroll",onScroll,{passive:true});
      document.removeEventListener("visibilitychange",tick);
      size?.disconnect();
      for (const frame of [scrollFrame,sizeFrame]) if (frame) window.cancelAnimationFrame(frame);
      scrollFrame = sizeFrame = 0;
    }
    function show(on,anchor) {
      visible = on;
      clearTimeout(timer);
      openDate = null;
      if (dialog.open) dialog.close();
      listen(active());
      if (!active()) {
        stack.replaceChildren();
        nodes.clear();
        current = source = null;
        return;
      }
      today = model.eastern();
      source = snapshot();
      density();
      jump(anchor || ym(today),anchor ? null : today);
      tick();
    }
    return {show,refresh};
  }
  let display;
  window.Month = {
    init(options) { display = mount(options); },
    refresh() { display?.refresh(); },
    route(parts) { return parts.length===2 && valid(parts[1]) ? parts[1] : ""; },
    show(on,anchor) { display?.show(on,anchor); }
  };
})();
