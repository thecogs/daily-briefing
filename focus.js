// One Eastern day or a filtered view of the shared agenda.
(function () {
  "use strict";
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text, cls, action, write = false) {
    const b = el("button", cls, text);
    b.type = "button";
    b.onclick = action;
    if (write) b.dataset.focusWrite = "";
    return b;
  }
  function dateLabel(day, long = false, year = false) {
    return new Date(day + "T12:00:00Z").toLocaleDateString("en-US", {
      timeZone:"UTC", day:"numeric", month:long ? "long" : "short",
      weekday:long ? "long" : undefined, year:year ? "numeric" : undefined
    });
  }
  function clock(time) {
    const h = Number(time.slice(0,2));
    return (h % 12 || 12) + time.slice(2) + (h < 12 ? " AM" : " PM");
  }
  function timing(row, day) {
    const last = row.end > row.day ? row.end : row.day;
    if (last !== row.day) {
      const start = day > row.day ? "Continuing" : (row.time ? clock(row.time) : "All day");
      return start + " · Through " + dateLabel(last) + (row.endTime ? " at " + clock(row.endTime) : "");
    }
    if (!row.time) return "All day";
    const a = clock(row.time);
    if (!row.endTime || row.endTime <= row.time) return a;
    const b = clock(row.endTime);
    return (a.endsWith(b.slice(-2)) ? a.slice(0,-3) : a) + " – " + b;
  }
  // The schedule's time column: "9 AM", "2:30 PM", "All day" or "Ongoing" (started before today).
  function startLabel(row, day) {
    if (row.day < day) return "Ongoing";
    if (!row.time) return "All day";
    return clock(row.time).replace(":00 "," ");
  }
  // Agenda stores Eastern wall times without offsets. Check both possible
  // instants against New York's clock. A skipped or repeated hour has no
  // unique answer, so show just the range in that case.
  const easternClock = new Intl.DateTimeFormat("en-GB", {
    timeZone:"America/New_York", hourCycle:"h23", hour:"2-digit", minute:"2-digit"
  });
  function easternInstant(day, time) {
    const local = day + "T" + time;
    const matches = ["-04:00","-05:00"].map(offset => Date.parse(local + offset))
      .filter(at => easternClock.format(at) === time);
    return matches.length === 1 ? matches[0] : NaN;
  }
  // How long a one-day timed event runs: "45 min", "1 hour", "1 hr 30 min". Empty when unknown.
  function duration(row) {
    if (!row.time || !row.endTime || row.endTime <= row.time || row.end > row.day) return "";
    const n = (easternInstant(row.day,row.endTime) - easternInstant(row.day,row.time)) / 60000;
    if (!(n > 0)) return "";
    const h = Math.floor(n/60), m = n%60;
    if (!m) return h + (h===1 ? " hour" : " hours");
    return (h ? h + " hr " : "") + m + " min";
  }
  // "Day 2 of 4" for an event spanning several days; empty for a one-day event.
  function spanDay(row, day) {
    if (!(row.end > row.day)) return "";
    const days = (a,b) => Math.round((Date.parse(b)-Date.parse(a))/86400000);
    return "Day " + (days(row.day,day)+1) + " of " + (days(row.day,row.end)+1);
  }
  // A stable colour per event, from the subject palette, so a block keeps its tone across repaints.
  const TONES = ["navy","teal","plum","forest","gold","brick"];
  function tone(id) {
    let h = 0;
    for (const c of String(id)) h = (h*31 + c.charCodeAt(0)) >>> 0;
    return TONES[h % TONES.length];
  }

  // All geometry is fixed here. Never interpret a forecast or a task as markup.
  const cloud = "M6 15a4 4 0 0 1 0-8 6 6 0 0 1 11.5 1.5A3.3 3.3 0 1 1 18 15Z";
  const paths = {
    clear:"M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
    partly:"M4 11a4 4 0 1 1 7-4M7 1v1M2 3l1 1m10-1-1 1M1 8h1M7 20a4 4 0 0 1 0-8 6 6 0 0 1 11.5 1.5A3.3 3.3 0 1 1 19 20Z",
    cloud, fog:cloud+"M3 18h14m-10 3h14",
    drizzle:cloud+"M8 18v.5M16 18v.5M12 21v.5",
    rain:cloud+"M8 18l-2 4m7-4-2 4m7-4-2 4",
    freezing:cloud+"M7 18l-1 2m10-3v6m-3-3h6",
    snow:cloud+"M6 19h.1m5.9-2v6m-2.6-1.5 5.2-3m-5.2 0 5.2 3M18 19h.1",
    showers:cloud+"M8 18l-1 2m5-1-1 3m6-4-1 2",
    storm:cloud+"M13 15l-4 4h5l-3 4",
    unknown:"M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0M9 9a3 3 0 1 1 4 3q-1 .5-1 2m0 3v.1",
    star:"M12 2.5l3 6.2 6.8 1-4.9 4.8 1.2 6.8-6.1-3.2-6.1 3.2 1.2-6.8-4.9-4.8 6.8-1Z",
    check:"M2 12a10 10 0 1 1 20 0 10 10 0 1 1-20 0",
    done:"M2 12a10 10 0 1 1 20 0 10 10 0 1 1-20 0M7 12l3 3 7-7",
    plus:"M5 12h14M12 5v14", arrow:"M9 6l6 6-6 6",
    pin:"M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13ZM15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0"
  };
  function icon(name) {
    const make = tag => document.createElementNS("http://www.w3.org/2000/svg",tag);
    const svg = make("svg"), path = make("path");
    svg.setAttribute("viewBox","0 0 24 24");
    svg.setAttribute("aria-hidden","true");
    path.setAttribute("d",Object.hasOwn(paths,name) ? paths[name] : paths.unknown);
    svg.append(path);
    return svg;
  }

  // PlannerUI (planner-ui.js) is optional: a missing or failing builder leaves the row or form without it.
  function ui(name, ...args) {
    try { return window.PlannerUI?.[name]?.(...args); } catch (e) { return undefined; }
  }
  function newId() {
    return "p-" + Array.from(crypto.getRandomValues(new Uint8Array(12)), n=>n.toString(16).padStart(2,"0")).join("");
  }

  function mount({view,state,weather,useHere,onEdit,journal}) {
    const model = state.agenda, account = state.account();
    const SOMEDAY = model.SOMEDAY || "9999-12-31";
    const realDay = d => typeof d==="string" && d!==SOMEDAY ? d : "";
    const planned = (d, year=false) => d===SOMEDAY ? "Someday" : dateLabel(d,false,year);
    // Rows whose "More" tray is open. Tab-local, so a repaint after a save keeps it open.
    const openTrays = new Set();
    const active = () => state.account() === account;
    const agenda = () => state.get("agenda");
    let visible = false, day, timer, sequence = 0, lastFetch = 0;
    const date = el("p","fc-date"), heading = el("div");
    const titleLine = el("div","fc-title-line");
    const jump = button("","fc-jump",()=>{
      const late = document.getElementById("fc-overdue");
      late.focus({preventScroll:true});
      late.scrollIntoView({block:"center"});
    });
    titleLine.append(el("h1","","Focus"),jump);
    heading.append(date,titleLine);
    const add = button("","fc-primary",()=>editor());
    add.append(icon("plus"),el("span","","Add item"));
    const head = el("header","fc-head");
    head.append(heading,add);
    const sky = el("section","fc-sky");
    sky.setAttribute("aria-label","Weather");
    const events = el("section","fc-card fc-events");
    const tasks = el("div","fc-tasks");
    const grid = el("div","fc-grid");
    const status = el("div","fc-status");
    status.setAttribute("role","status");
    const home = button("Open Focus at launch","fc-home",()=>{
      const next = state.get("home")==="focus" ? "today" : "focus";
      if (!active() || !stored("home",state.set("home",next)!==undefined)) return;
      reflectHome();
      notify(next==="focus" ? "Focus will open first." : "Today will open first.");
    },true);
    home.setAttribute("role","switch");
    function reflectHome() { home.setAttribute("aria-checked",String(state.get("home")==="focus")); }
    let filterId = "", minuteTimer;
    const sheet = el("dialog","fc-sheet");
    sheet.setAttribute("aria-labelledby","fc-sheet-title");
    const error = el("p","fc-error");
    error.setAttribute("role","alert");
    const filters = state.filters && window.Filters?.mount({
      state,active,openSheet,sheet,warn,stored,refresh:paint,
      render:row=>row.kind==="event" ? eventRow(row) : task(row,row.bucket==="overdue")
    });
    const review = el("div","fc-review");
    const links = el("div","fc-planner"), month = el("a","","Month");
    month.href = "#month";
    links.append(review,month);
    view.replaceChildren(head,links,el("div","fc-quick"),sky,status);
    if (filters) view.append(filters.host);
    view.append(el("div","gc-prompt"));
    // The evening shutdown (shutdown.js): a quiet button, and from the evening a card. Optional module.
    const shutdownHost = el("div","fc-shutdown");
    let shutdown = null;
    try {
      shutdown = window.Shutdown?.mount({host:shutdownHost,state,journal,active,openSheet,sheet,warn,stored,notify,
        refresh:paint,onEdit}) || null;
    } catch (e) { shutdown = null; }
    if (shutdown) view.append(shutdownHost);
    view.append(grid,sheet);

    function notify(message, undo) {
      clearTimeout(timer);
      status.replaceChildren(el("span","",message));
      if (undo) status.append(button("Undo","fc-link",undo,true));
      timer = setTimeout(()=>status.replaceChildren(),8000);
    }
    function warn(message) {
      if (sheet.open) error.textContent = message;
      else notify(message);
      return false;
    }
    function stored(key, ok) {
      if (!ok) return warn("Choose Use here to save in this tab.");
      if (state.isSaved()) return true;
      state.revert(key);
      return warn("Couldn’t save on this device. Free some space and try again.");
    }
    // id: the id a new row gets (an editor makes it first when the repeat rule needs it).
    function save(row, patch, id = row?.id || newId()) {
      if (!active()) return warn("Reopen the app to continue.");
      const next = model.edit(agenda(),id,patch,row || 0,Date.now());
      if (!next) return warn("This item changed. Check the latest version and try again.");
      if (!stored("agenda",state.set("agenda",next)!==undefined)) return false;
      onEdit();
      paint();
      return {...next[id],id};
    }
    function openSheet(title, content, closeLabel="Cancel") {
      const bar = el("div","fc-head"), label = el("h2","",title);
      label.id = "fc-sheet-title";
      bar.append(label,button(closeLabel,"fc-link",()=>sheet.close()));
      const lease = el("div","fc-lease","This tab is read-only. ");
      lease.append(button("Use here","fc-link",e=>useHere(e.currentTarget)));
      error.textContent = "";
      sheet.replaceChildren(bar,lease,content,error);
      if (!sheet.open) sheet.showModal();
      sheet.scrollTop = 0;
    }
    function editor(row, draft = row, afterSave) {
      const form = el("form","fc-editor");
      form.noValidate = true;
      function field(name,type,value,wide=false) {
        const label = el("label",wide ? "fc-wide" : "",name);
        const input = el(type==="select" ? "select" : "input");
        if (type==="select") {
          for (const [v,text] of [["","Task"],["event","Event"]]) {
            const opt = el("option","",text);
            opt.value = v;
            input.append(opt);
          }
        } else input.type = type;
        if (type==="date") { input.min="1900-01-01"; input.max="9999-12-30"; }
        input.value = value || "";
        label.append(input);
        form.append(label);
        return input;
      }
      const title = field("Title","text",draft?.title,true);
      title.maxLength = 180;
      title.required = true;
      const kind = field("Type","select",draft?.kind,true);
      // A Someday task has no date: the date input keeps a real day for when the toggle is turned off.
      const wasSomeday = draft?.kind!=="event" && (draft?.someday===true || draft?.day===SOMEDAY);
      const start = field("Date","date",realDay(draft?.day) || model.eastern());
      start.required = true;
      const end = field("End date","date",wasSomeday ? "" : draft?.end);
      const time = field("Start time","time",wasSomeday ? "" : draft?.time);
      const until = field("End time","time",wasSomeday ? "" : draft?.endTime);
      form.append(el("small","fc-wide","Eastern time · Leave times blank for all day."));
      // Task-only fields (hidden for events), all through PlannerUI's readers.
      const readSomeday = ui("somedayField",form,wasSomeday,[start,end,time,until]);
      const readDeadline = ui("deadlineField",form,draft?.deadline || "",{day:()=>start.value});
      const repeatOf = draft?.rec || draft?.repeat || null;
      const readRepeat = ui("repeatField",form,repeatOf,{day:()=>readSomeday?.() ? SOMEDAY : start.value});
      const readScope = row?.rec && !row.done ? ui("scopeField",form) : undefined;
      let previous = start.value;
      start.onchange = ()=>{
        if (previous && start.value && end.value >= previous) {
          end.value = model.shift(end.value,(Date.parse(start.value)-Date.parse(previous))/86400000);
        }
        previous = start.value;
        readDeadline?.update?.();
        readRepeat?.update?.();
      };
      const submit = button(row ? "Save" : "Add item","fc-wide fc-primary",null,true);
      submit.type = "submit";
      const readTags = filters?.tagEditor(form,draft?.tags);
      const readNote = ui("noteField",form,draft?.note || "");
      const readSteps = ui("stepsField",form,row || null);
      const taskOnly = [readSomeday,readDeadline,readRepeat,readScope,readSteps].map(r=>r?.wrap).filter(Boolean);
      function reflectKind() {
        const ev = kind.value==="event";
        for (const wrap of taskOnly) wrap.hidden = ev;
        // An event always has a date: turning Someday off gives the date and time inputs back.
        if (ev && readSomeday?.()) readSomeday.set(false);
      }
      kind.onchange = reflectKind;
      reflectKind();
      form.append(submit);
      form.onsubmit = e=>{
        e.preventDefault();
        if (!title.value.trim()) return warn("Enter a title.");
        if (title.value.trim().length>180) return warn("Shorten the title to 180 characters.");
        // Without PlannerUI the draft's Someday state stands, so an edit never moves a Someday task to a real day.
        const event = kind.value==="event", someday = !event && (readSomeday ? !!readSomeday() : wasSomeday);
        if (!someday) {
          if (!start.value) return warn("Choose a date.");
          if (end.value && end.value < start.value) return warn("Choose an end date on or after the start date.");
          if (until.value && !time.value) return warn("Choose a start time first.");
          if (until.value && end.value <= start.value && until.value <= time.value) return warn("Choose a later end time or a later end date.");
        }
        const patch = someday
          ? {title:title.value.trim(),kind:"",day:SOMEDAY,end:"",time:"",endTime:"",star:false}
          : {title:title.value.trim(),kind:kind.value,day:start.value,end:end.value,time:time.value,endTime:until.value};
        if (patch.kind==="event" || patch.day>model.eastern()) patch.star=false;
        const id = row?.id || newId();
        let stopped = false;
        if (event) {
          // An event holds no deadline or repeat: converting a task clears them (the model refuses otherwise).
          if (row?.deadline) patch.deadline = "";
          if (row?.rec) patch.rec = null;
        } else {
          if (readDeadline) {
            const deadline = readDeadline();
            if (deadline===null) return;
            if (deadline || row?.deadline) patch.deadline = deadline;
          } else if (draft?.deadline && !row) patch.deadline = draft.deadline;
          // With "This one only", detach so the series carries on (even with Someday or "Doesn't repeat").
          // If PlannerUI isn't loaded (no readRepeat), leave an existing row's repeat rule untouched unless Someday.
          const scope = readScope ? readScope() : "all";
          const detachOne = !!row?.rec && scope === "one";
          const spec = (someday || detachOne) ? null : readRepeat ? readRepeat() : (!row && (draft?.repeat || (draft?.rec && model.repeatSpec?.(draft.rec)))) || null;
          if (spec===undefined) return;
          stopped = !detachOne && !!row?.rec && (someday || (!!readRepeat && !spec));
          if (detachOne) patch.only = true;
          else if (!spec) {
            if (row?.rec && (someday || readRepeat)) patch.rec = null;
          } else {
            // Re-anchor the series only when its rule or this occurrence's date changes: a plain edit keeps rec.at.
            const same = row?.rec && JSON.stringify(model.repeatSpec(row.rec))===JSON.stringify(spec) && patch.day===row.day;
            if (!same) {
              const rec = model.rule(spec,patch.day,id,row?.rec);
              if (!rec) return warn("Check the repeat settings.");
              patch.rec = rec;
            }
          }
          if (readSteps) {
            const steps = readSteps();
            if (steps===null) return;
            if (Object.keys(steps).length) patch.steps = steps;
          }
        }
        if (readNote) {
          const note = readNote();
          if (note===null) return;
          if (note || row?.note) patch.note = note;
        } else if (draft?.note && !row) patch.note = draft.note;
        if (readTags) {
          patch.tags = readTags();
          if (!patch.tags) return;
        } else if (afterSave && !row) patch.tags = Array.isArray(draft.tags) ? draft.tags : [];
        if (afterSave && !row) {
          // A period only means something on an untimed task.
          // A draft without a period gives "": the model refuses undefined.
          if (!patch.time && patch.kind!=="event") patch.period = typeof draft.period==="string" ? draft.period : "";
        }
        const saved = save(row,patch,id);
        if (!saved) return;
        sheet.close();
        if (afterSave) return afterSave(saved);
        notify((row ? "Saved" : "Added") + (someday ? " under Someday." : " for " + dateLabel(patch.day) + ".") +
          (stopped ? " It no longer repeats." : ""));
      };
      openSheet(row ? "Edit item" : "New item",form);
      title.focus();
    }

    // The tray's save: edit with the shown row as expected, offer Undo, and keep keyboard focus nearby.
    function traySave(r, patch, label, undoPatch) {
      const saved = save(r,patch);
      if (!saved) return saved;
      notify(label,()=>{ if (save(saved,undoPatch)) notify("Change undone."); });
      const sid = patch.steps && Object.keys(patch.steps)[0];
      const box = sid && document.getElementById("fc-step-"+r.id+"-"+sid);
      if (box) box.focus({preventScroll:true});
      else status.querySelector("button")?.focus({preventScroll:true});
      return saved;
    }
    // A "More" disclosure under an open task: steps to tick and quick moves. Opening it is allowed read-only;
    // only the tray's saving controls carry data-focus-write.
    function more(body, row) {
      const id = "fc-tray-"+row.id, open = openTrays.has(row.id);
      const toggle = button(open ? "Less" : "More","fc-link fc-more",()=>{
        if (openTrays.has(row.id)) openTrays.delete(row.id); else openTrays.add(row.id);
        paint();
        document.getElementById("fc-more-"+row.id)?.focus({preventScroll:true});
      });
      toggle.id = "fc-more-"+row.id;
      toggle.setAttribute("aria-expanded",String(open));
      toggle.setAttribute("aria-controls",id);
      toggle.setAttribute("aria-label",(open ? "Hide options for " : "More options for ")+row.title);
      body.append(toggle);
      if (!open) return;
      const tray = ui("tray",row,day,{save:traySave,write:"focusWrite",actions:["today","tomorrow","nextWeek","someday","skip"]});
      if (!tray) return;
      tray.id = id;
      const boxes = typeof tray.querySelectorAll==="function" ? Array.from(tray.querySelectorAll(".pl-step input")) : [];
      model.steps?.list(row).forEach((step,i)=>{ if (boxes[i]) boxes[i].id = "fc-step-"+row.id+"-"+step.id; });
      body.append(tray);
    }
    // where: show the planned day (the Deadlines card lists tasks planned later or under Someday).
    function task(row,late,where=false) {
      const item = el("div","fc-task");
      const skipped = !!model.skipped?.(row);
      const complete = button("","fc-icon",()=>{
        const updated = save(row,{done:row.done ? "" : model.eastern(),star:false});
        if (updated) {
          notify(row.done ? "Task reopened." : "Task completed.",()=>{
            if (save(updated,skipped ? {done:row.done,skip:true,star:row.star} : {done:row.done,star:row.star}))
              notify("Change undone.");
          });
          status.querySelector("button").focus({preventScroll:true});
        }
      },true);
      complete.setAttribute("aria-label",(row.done ? "Reopen " : "Finish ")+row.title);
      complete.append(icon(row.done ? "done" : "check"));
      item.append(complete);
      const body = el("div","fc-body");
      item.append(body);
      if (row.done) {
        body.append(el("s","fc-name",row.title));
        if (skipped) body.append(el("small","fc-skipped","Skipped"+(row.bucket==="done" ? " "+dateLabel(row.done) : "")));
        else if (row.bucket==="done") body.append(el("small","","Completed "+dateLabel(row.done)));
        window.Filters?.chips(body,row.tags);
        return item;
      }
      const title = button("","fc-name",()=>editor(row));
      title.append(el("span","",row.title));
      title.setAttribute("aria-label","Edit "+row.title);
      const year = row.day.slice(0,4)!==day.slice(0,4);
      if (late) {
        const n = (Date.parse(day)-Date.parse(row.last))/86400000;
        const original = dateLabel(row.day,false,year);
        title.append(el("small","",n+(n===1 ? " day" : " days")+" overdue · "+original+
          (row.day!==row.last ? " – "+dateLabel(row.last) : "")));
      } else if (model.isSomeday?.(row)) {
        if (where) title.append(el("small","","Someday"));
      } else if (row.time || row.end>row.day) title.append(el("small","",timing(row,day)));
      else if (row.period) title.append(el("small","",row.period[0].toUpperCase()+row.period.slice(1)));
      if (row.bucket==="later" || (where && row.day>day && row.day!==SOMEDAY)) title.append(el("small","",planned(row.day,year)));
      body.append(title);
      ui("badges",body,row,day);
      if (row.note) ui("note",body,row.note);
      window.Filters?.chips(body,row.tags);
      more(body,row);
      if (row.day>day) return item;
      const star = button("","fc-icon",()=>{
        if (!row.star && model.groups(agenda(),model.eastern()).today.filter(r=>r.star).length>=3)
          return warn("Three tasks are starred. Unstar one to make room.");
        if (save(row,{star:!row.star})) document.getElementById(star.id)?.focus({preventScroll:true});
      },true);
      star.id = "fc-star-"+row.id;
      star.setAttribute("aria-pressed",String(row.star));
      star.setAttribute("aria-label",(row.star ? "Unstar " : "Star ")+row.title);
      star.append(icon("star"));
      item.append(star);
      return item;
    }
    function eventRow(row) {
      const b = button("","fc-event",()=>row.readonly ? window.GCal?.detail(row) : editor(row));
      if (row.readonly) b.className+=" gc-event";
      const outside = row.bucket==="later" || row.bucket==="past";
      const on = outside ? row.day : day;
      const when = (outside ? dateLabel(row.day,false,row.day.slice(0,4)!==day.slice(0,4))+" · " : "")+
        timing(row,on);
      const extra = [duration(row),spanDay(row,on),row.readonly && "Google Calendar"].filter(Boolean).join(" · ");
      const hasRange = row.time && row.endTime > row.time;
      const range = el("small",extra || hasRange ? "" : "fc-start-only",when);
      if (extra) range.append(el("span","fc-length"," · "+extra));
      b.append(range,el("span","fc-what",row.title),icon("arrow"));
      b.setAttribute("aria-label",(row.readonly ? "View " : "Edit ")+row.title+", "+when+(extra ? ", "+extra : ""));
      const block = el("div","fc-block"+(row.tags?.length ? " fc-event-wrap" : ""));
      block.dataset.tone = tone(row.id);
      block.append(b);
      if (row.tags?.length) window.Filters?.chips(block,row.tags);
      return block;
    }
    // One line of the day's schedule: the start in its own column, then the tinted block.
    function slot(row) {
      const item = el("li","fc-slot"+(row.continues ? " fc-continues" : row.allDay ? " fc-all-day" : ""));
      const at = el("time","fc-at",startLabel(row,day));
      at.setAttribute("datetime",row.time && row.day===day ? day+"T"+row.time : day);
      at.setAttribute("aria-hidden","true");          // the block's label already says when
      item.append(at,eventRow(row));
      return item;
    }
    function paint() {
      const at = Date.now();
      day = model.eastern(at);
      window.Review?.entry(review,day);
      date.textContent = dateLabel(day,true) + " · ET";
      const src = agenda();
      try { shutdown?.paint(src,day,at); } catch (e) { /* the shutdown card is optional */ }
      if (filters?.paint(src,day,filterId,false,at)) {
        jump.hidden = true;
        grid.className = "fc-grid ft-filtered";
        grid.replaceChildren(filters.results,home);
        return;
      }
      grid.className = "fc-grid";
      grid.replaceChildren(events,tasks,home);
      const list = model.focus(src,day,window.GCal?.rows());
      function section(card,name,rows,empty,render,into=card) {
        const h = el("h2","",name);
        h.append(el("span","fc-count",String(rows.length)));
        card.replaceChildren(h);
        if (!rows.length) card.append(el("p","fc-empty",empty));
        else if (into!==card) card.append(into);
        for (const row of rows) into.append(render(row));
      }
      const timeline = el("ol","fc-timeline");
      timeline.setAttribute("aria-label","Today’s events");
      section(events,"Schedule",list.events,"No events scheduled today.",slot,timeline);
      const due = el("section","fc-card"), late = el("section","fc-card fc-late");
      late.id = "fc-overdue";
      late.tabIndex = -1;
      jump.hidden = !list.overdue.length;
      jump.textContent = list.overdue.length+" overdue";
      section(due,"Due today",list.due,"You’re clear for today.",row=>task(row,false));
      section(late,"Overdue",list.overdue,"Nothing overdue.",row=>task(row,true));
      const done = el("details","fc-card fc-done");
      done.open = !!tasks.querySelector("details")?.open;
      done.append(el("summary","",list.done.length+" done today"));
      if (!list.done.length) done.append(el("p","fc-empty","Finished tasks appear here."));
      for (const row of list.done) done.append(task(row,false));
      // Upcoming deadlines on tasks planned later or under Someday. Only when there is one: no empty card.
      const deadlines = list.deadlines || [];
      if (deadlines.length) {
        const card = el("section","fc-card fc-deadlines");
        section(card,"Deadlines",deadlines,"",row=>task(row,false,true));
        tasks.replaceChildren(due,late,card,done);
      } else tasks.replaceChildren(due,late,done);
    }

    function failure(reason) {
      if (reason==="offline") return "You’re offline. Reconnect and try again.";
      if (reason==="timeout") return "Weather request timed out.";
      if (reason==="empty") return "Enter at least two letters.";
      return "Weather is unavailable right now.";
    }
    function choosePlace() {
      const form = el("form","fc-search"), field = el("input");
      field.type = "search";
      field.placeholder = "City or town";
      field.setAttribute("aria-label","City or town");
      field.maxLength = 80;
      field.required = true;
      const submit = button("Search","fc-primary");
      submit.type = "submit";
      form.append(field,submit);
      const results = el("div","fc-results");
      results.setAttribute("aria-live","polite");
      function select(place) {
        if (!active()) return;
        const result = place ? weather.setLocation(place) : weather.clearLocation();
        if (!result.ok && result.reason==="invalid") return warn("That place can’t be saved. Choose another result.");
        if (!stored("weather",result.ok)) return;
        sheet.close();
        forecast();
      }
      let request;
      field.oninput = ()=>{
        request?.abort();
        results.replaceChildren();
        error.textContent = "";
      };
      form.onsubmit = async e=>{
        e.preventDefault();
        request?.abort();
        request = new AbortController();
        const signal = request.signal;
        error.textContent = "";
        results.replaceChildren(el("p","","Searching…"));
        const response = await weather.search(field.value,{signal});
        if (signal.aborted || !sheet.open) return;
        results.replaceChildren();
        if (!response.ok) return warn(failure(response.reason));
        if (!response.results.length) return warn("No places found. Try a nearby town.");
        for (const place of response.results) results.append(button(place.label,"fc-link",()=>select(place),true));
      };
      const search = el("div");
      search.append(form,results);
      openSheet("Weather location",search);
      sheet.addEventListener("close",()=>request?.abort(),{once:true});
      if (weather.location()) sheet.append(button("Clear location","fc-link",()=>select(null),true));
      field.focus();
    }
    async function forecast(force=false) {
      const seq = ++sequence;
      lastFetch = Date.now();
      if (!weather) {
        sky.replaceChildren(el("p","",failure()),button("Reload","fc-link",()=>location.reload()));
        return;
      }
      const place = weather.location();
      const name = button("","fc-place",choosePlace);
      name.setAttribute("aria-label",place ? "Change weather location, "+place.name : "Set weather location");
      name.append(icon("pin"),el("span","",place?.name || "Set weather location"),icon("arrow"));
      const source = el("a","","Open-Meteo");
      source.href = "https://open-meteo.com/";
      source.target = "_blank";
      source.rel = "noopener noreferrer";
      const content = el("div","fc-forecast");
      content.setAttribute("role","status");
      sky.replaceChildren(name,content,source);
      if (place) content.append(el("p","","Updating weather…"));
      const data = await weather.today({today:day,force});
      if (seq!==sequence || !visible || !active()) return;
      content.replaceChildren();
      if (data.status==="unset") {
        content.append(el("p","","Choose a city for today’s forecast."));
        return;
      }
      if (data.status==="ok") {
        const conditions = el("div"), range = el("p","","High "+data.high+"° · Low "+data.low+"°");
        if (data.precip!=null) range.append(el("span","fc-precip",data.precip+"% precipitation"));
        conditions.append(el("strong","",data.current.label),range);
        content.append(icon(data.current.icon),el("b","",data.current.temp+"°F"),conditions);
        if (data.stale) conditions.append(el("small","","Saved forecast · Out of date"));
      } else content.append(el("p","",failure(data.reason || data.status)));
      if (data.stale || data.status!=="ok") content.append(button("Retry","fc-link",()=>forecast(true)));
    }
    function scheduleMinute() {
      clearTimeout(minuteTimer);
      if (filters && visible && !document.hidden && active())
        minuteTimer = setTimeout(tick,60000 - Date.now()%60000);
    }
    function tick() {
      scheduleMinute();
      if (!visible || document.hidden || !active()) return;
      const at = Date.now(), changed = model.eastern(at)!==day;
      if (changed) paint();
      else {
        const src = agenda();
        try { shutdown?.paint(src,day,at); } catch (e) { /* optional */ }
        filters?.paint(src,day,filterId,true,at);
      }
      if (changed || at-lastFetch>=1800000) forecast();
    }
    state.subscribe(key=>{
      if (!visible || !active()) return;
      if (key==="agenda" || key==="filters") paint();
      if (key==="weather") forecast();
      if (key==="home") reflectHome();
    });
    window.addEventListener("online",()=>{ if (visible && active()) forecast(true); });
    document.addEventListener("visibilitychange",tick);
    if (!filters) setInterval(tick,15000);
    function prefill(draft, afterSave, {existing=false,contexts=false}={}) {
      if (!active()) return;
      // The Focus view is hidden on My day and Weekly review. Give its modal a visible parent.
      if (!visible) {
        document.body.append(sheet);
        sheet.addEventListener("close",()=>view.append(sheet),{once:true});
      }
      editor(existing ? draft : null,draft,afterSave);
      if (contexts) sheet.querySelector(".ft-line input")?.focus();
    }
    function showView(show,id="") {
      const entering = !visible;
      filterId = id;
      visible = show;
      scheduleMinute();
      if (!visible) {
        if (sheet.open) sheet.close();
        return;
      }
      reflectHome();
      paint();
      if (entering) forecast();
    }
    return {show:showView,prefill,refresh() { if (visible && active()) paint(); }};
  }
  let display;
  window.Focus = {
    init(options) { display = mount(options); },
    show(visible,id) { display?.show(visible,id); },
    refresh() { display?.refresh(); },
    prefill(draft,added) { display?.prefill(draft,added); },
    edit(row,contexts,afterSave) { if (row?.readonly) return; display?.prefill(row,afterSave,{existing:true,contexts}); },
    timing
  };
})();
