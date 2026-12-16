// One Monday–Sunday review. The hash shifts the report, never the clock used for edits.
(function () {
  "use strict";
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text, cls, action, label, write = false) {
    const b = el("button",cls,text);
    b.type = "button";
    b.onclick = action;
    if (label) b.setAttribute("aria-label",label);
    if (write) b.dataset.reviewWrite = "";
    return b;
  }
  const date = day => new Date(day+"T12:00:00Z");
  const format = (day,opts) => date(day).toLocaleDateString("en-US",{timeZone:"UTC",...opts});
  const label = (day,year=false) => format(day,{month:"short",day:"numeric",year:year ? "numeric" : undefined});
  function range({from,to},year=false) {
    const cross = from.slice(0,4)!==to.slice(0,4);
    return label(from,cross)+" – "+(from.slice(0,7)===to.slice(0,7)
      ? String(+to.slice(-2))+(year ? ", "+to.slice(0,4) : "") : label(to,cross || year));
  }
  const count = (n,word) => n+" "+word+(n===1 ? "" : "s");
  const names = {overdue:"Overdue",missed:"Missed last week",starred:"Starred",untagged:"Untagged"};
  const dismissed = new Set();
  function entry(host,day) {
    const link = el("a","","Weekly review");
    link.href = "#review";
    host.replaceChildren(link);
    const dow = date(day).getUTCDay();
    const sunday = dow===0 ? day : window.AppState.agenda.shift(day,-1);
    if (dow>1 || dismissed.has(sunday)) return;
    const prompt = el("div","rv-prompt");
    const open = el("a","","Review your week");
    open.href = link.href;
    open.setAttribute("aria-label","Review your week · Weekly review");
    open.onclick = ()=>dismissed.add(sunday);
    prompt.append(open,button("Dismiss","",()=>{
      dismissed.add(sunday);
      host.replaceChildren(link);
      link.focus();
    },"Dismiss this week’s reminder"));
    host.replaceChildren(prompt);
  }
  function summary({stats:s,habits}) {
    const box = el("div","rv-summary"), totals = el("div","rv-totals");
    const rate = el("strong","rv-rate",s.due ? Math.round(s.rate*100)+"%" : "—");
    rate.style.setProperty("--rate",(s.rate || 0)*100+"%");
    const copy = el("div");
    copy.append(el("b","",count(s.completed,"task")+" completed · "+count(s.events,"event")),
      el("p","",s.due ? s.doneOfDue+" of "+s.due+" tasks due that week were done by Sunday." : "No tasks due during the week."));
    totals.append(rate,copy);
    box.append(totals);
    if (habits?.total.days) {
      const week = el("div","rv-habits"), strip = el("div","rv-strip");
      const {done,planned,days} = habits.total;
      week.append(el("b","","Habits · "+done+" of "+planned+" across "+count(days,"logged day")),strip);
      for (const d of habits.days) {
        const col = el("div","",format(d.date,{weekday:"short"}));
        const bar = el("i");
        bar.style.setProperty("--rate",(d.planned ? d.done/d.planned*100 : 0)+"%");
        col.append(bar,el("span","",d.planned===null ? "—" : d.done+"/"+d.planned));
        strip.append(col);
      }
      box.append(week);
    }
    const tags = Object.entries(s.byTag);
    if (tags.length) {
      const list = el("div","rv-contexts");
      list.append(el("b","","Completed by context"));
      for (const [tag,values] of tags) list.append(el("span","","#"+tag+" · "+values.completed));
      box.append(list);
    }
    return box;
  }
  function timeline(section,finished,today,heading) {
    const card = el("section","rv-card "+(finished ? "rv-past" : "rv-ahead"));
    card.append(el("h2","",heading),
      el("p","rv-caption",range(section)+" · "+count(section.tasks,"task")+" · "+count(section.events,"event")));
    if (finished && !section.tasks) card.append(el("p","rv-empty","No tasks completed during these dates."));
    if (!finished && !section.tasks && !section.events) card.append(el("p","rv-empty","Nothing scheduled for these dates."));
    for (const day of section.days) {
      if (!day.count && (day.date!==today || finished || (!section.tasks && !section.events))) continue;
      const group = el("div","rv-day");
      const title = el("h3","",format(day.date,{weekday:"long",month:"short",day:"numeric"}));
      if (day.date===today) title.append(el("span","rv-today","Today"));
      group.append(title);
      if (!day.count) group.append(el("p","rv-empty","Nothing scheduled today."));
      for (const row of day.events.concat(day.tasks)) {
        const event = row.kind==="event";
        const item = el("div",event ? "rv-item rv-event" : "rv-item rv-task");
        const mark = el("span","rv-mark",event ? "" : finished ? "✓" : row.star ? "★" : "");
        mark.setAttribute("aria-hidden","true");
        const body = el("div");
        body.append(el("span","rv-sr",event ? "Event " : finished ? "Completed " : row.star ? "Starred task " : "Task "),el("span","",row.title));
        if (event || !finished && (row.time || row.last>row.day)) {
          body.append(el("small","",window.Focus?.timing(row,day.date) || row.time || "All day"));
        } else if (!finished && row.period) body.append(el("small","",row.period[0].toUpperCase()+row.period.slice(1)));
        item.append(mark,body);
        group.append(item);
      }
      card.append(group);
    }
    return card;
  }

  function mount({view,state,countHabits,onEdit}) {
    const model = state.agenda, account = state.account();
    const active = ()=>state.account()===account;
    const content = el("div","rv-content"), status = el("div","rv-status");
    status.setAttribute("role","status");
    view.replaceChildren(content,status);
    let visible = false, anchor, today, timer, clearNotice, moving, picked;
    function notice(message,undo) {
      clearTimeout(clearNotice);
      status.replaceChildren(el("span","",message));
      if (undo) {
        const b = button("Undo","rv-undo",undo,null,true);
        status.append(b);
        b.focus({preventScroll:true});
      }
      status.append(button("×","",()=>status.replaceChildren(),"Dismiss message"));
      if (!undo) clearNotice = setTimeout(()=>status.replaceChildren(),6000);
    }
    function focusRow(id) {
      const target = document.getElementById("rv-edit-"+id) || document.getElementById("rv-loops");
      target?.focus({preventScroll:true});
    }
    function save(row,patch,message,undo) {
      // A completion is the only edit here that can be undone. Keep a refused Undo retryable.
      function warn(text) {
        if (row.done && status.querySelector(".rv-undo")) status.querySelector("span").textContent = text;
        else notice(text);
      }
      if (!active()) return warn("Reopen the app to continue.");
      const src = state.get("agenda");
      const now = model.eastern();
      // Undo should still reopen the task if other devices filled all three places.
      if (patch.star && !row.star && model.groups(src,row.day>now ? row.day : now).today.filter(r=>r.star).length>=3) {
        if (!row.done) return warn("Three tasks are starred. Unstar one to make room.");
        patch = {...patch,star:false};
        message = "Task reopened without a star. Three tasks are already starred.";
      }
      const next = model.edit(src,row.id,patch,row,Date.now());
      if (!next) return warn("This item changed or the date is invalid. Check it and try again.");
      if (state.set("agenda",next)===undefined) return warn("Choose Use here to save in this tab.");
      if (!state.isSaved()) {
        state.revert("agenda");
        return warn("Couldn’t save on this device. Free some space and try again.");
      }
      moving = null;
      onEdit();
      paint();
      if (!undo) focusRow(row.id);
      const saved = {...next[row.id],id:row.id};
      notice(message,undo && (()=>save(saved,undo,"Task reopened.")));
    }
    function reschedule(row) {
      const pane = el("div","rv-move");
      const move = day=>{
        if (!model.dateOK(day)) return notice("Choose a valid date.");
        const patch = {day};
        if (day>model.eastern()) patch.star = false;
        save(row,patch,"Scheduled for "+label(day,true)+".");
      };
      const monday = day=>model.shift(day,8-(date(day).getUTCDay()||7));
      for (const [name,resolve] of [["Today",d=>d],["Tomorrow",d=>model.shift(d,1)],["Next week",monday]]) {
        const b = button(name,"",()=>move(resolve(model.eastern())),null,true);
        b.title = label(resolve(today),true);
        pane.append(b);
      }
      const input = el("input");
      input.id = "rv-picked";
      input.type = "date";
      input.min = "1900-01-01";
      input.max = "9999-12-31";
      input.value = picked;
      input.setAttribute("aria-label","New date for "+row.title);
      input.oninput = ()=>{ picked = input.value; };
      pane.append(input,button("Move","",()=>move(input.value),null,true));
      return pane;
    }
    function loop(row,group) {
      const item = el("div","rv-loop"), body = el("div","rv-body");
      item.id = "rv-"+row.id;
      const finish = button("","rv-finish",()=>{
        save(row,{done:model.eastern(),star:false},"Task completed.",{done:"",star:row.star});
      },"Finish "+row.title,true);
      const edit = contexts=>{
        if (!window.Focus?.edit) return notice("Reload to open the item editor.");
        window.Focus.edit(row,contexts,()=>{
          if (!visible || !active()) return;
          moving = null;
          paint();
          focusRow(row.id);
          notice("Item saved.");
        });
      };
      const title = button(row.title,"rv-edit",()=>edit(false),"Edit "+row.title);
      title.id = "rv-edit-"+row.id;
      const details = [row.day===row.last ? label(row.day,row.day.slice(0,4)!==today.slice(0,4)) : range({from:row.day,to:row.last})];
      if (row.daysOverdue) details.push(count(row.daysOverdue,"day")+" overdue");
      title.append(el("small","",details.join(" · ")));
      body.append(title);
      window.Filters?.chips(body,row.tags);
      const actions = el("div","rv-actions");
      const context = button("Add context","",()=>edit(true),"Add context to "+row.title);
      const move = button("Reschedule","",()=>{
        moving = moving?.id===row.id ? null : row;
        picked = row.day;
        paint();
        document.getElementById(move.id)?.focus({preventScroll:true});
      },"Reschedule "+row.title);
      move.id = "rv-move-"+row.id;
      move.setAttribute("aria-expanded",String(moving?.id===row.id));
      actions.append(context,move);
      item.append(finish,body,actions);
      const star = button(row.star ? "★" : "☆","rv-star",()=>{
        save(row,{star:!row.star},row.star ? "Star removed." : "Task starred.");
      },(row.star ? "Unstar " : "Star ")+row.title,true);
      star.setAttribute("aria-pressed",String(row.star));
      star.id = "rv-star-"+row.id;
      item.append(star);
      if (moving?.id===row.id) item.append(reschedule(moving));
      group.append(item);
    }
    function loops(report) {
      const box = el("section","rv-card rv-loops"), title = el("h2","","Open loops");
      title.tabIndex = -1;
      title.id = "rv-loops";
      title.append(el("span","fc-count",report.openLoops.length));
      box.append(title);
      if (report.today!==today) box.append(el("p","rv-caption","Dates relative to "+label(report.today,true)+". Changes apply to your current agenda."));
      if (!report.openLoops.length) box.append(el("p","rv-empty","No open loops. You’re all caught up."));
      let reason, group;
      for (const row of report.openLoops) {
        if (row.reason!==reason) {
          reason = row.reason;
          group = el("div","rv-group");
          group.append(el("h3","",names[reason]+" · "+report.loopCounts[reason]));
          box.append(group);
        }
        loop(row,group);
      }
      return box;
    }
    function header(report) {
      const head = el("header","rv-head"), intro = el("div");
      const dates = el("p","rv-range",range(report.last,true));
      dates.setAttribute("aria-live","polite");
      intro.append(dates,el("h1","","Weekly review"));
      const nav = el("nav","rv-week");
      nav.setAttribute("aria-label","Review weeks");
      for (const [text,amount,name] of [["‹",-7,"Previous week"],["This week",0,"This week"],["›",7,"Next week"]]) {
        const link = el("a","",text);
        link.setAttribute("aria-label",name);
        link.href = amount ? "#review/"+model.shift(report.today,amount) : "#review";
        link.id = "rv-page-"+amount;
        nav.append(link);
      }
      const jump = button(count(report.openLoops.length,"open loop")+" ↓","rv-jump",()=>{
        const target = document.getElementById("rv-loops");
        target.focus({preventScroll:true});
        target.scrollIntoView({block:"start"});
      });
      head.append(intro,nav,jump);
      return head;
    }
    function paint() {
      if (!visible || !active()) return;
      today = model.eastern();
      const days = {};
      const at = anchor || today;
      // The reviewed Sunday is at most six days behind the anchor.
      if (countHabits) for (let i=0;i<13;i++) {
        const stamp = model.shift(at,-i), counts = countHabits(stamp);
        if (counts) days[stamp] = counts;
      }
      const report = window.WeekReview.build(state.get("agenda"),at,{days});
      if (!report && anchor) { anchor = ""; return paint(); }
      if (!report) return content.replaceChildren(el("p","","Weekly review is unavailable."));
      const pair = el("div","rv-pair");
      const past = anchor && anchor!==today ? "Week in review" : report.wrapUp ? "This week" : "Last week";
      pair.append(timeline(report.completed,true,today,past),timeline(report.ahead,false,today,"The week ahead"));
      const focused = document.activeElement?.id;
      const y = window.scrollY;
      content.replaceChildren(header(report),summary(report),pair,loops(report));
      if (focused?.startsWith("rv-")) document.getElementById(focused)?.focus({preventScroll:true});
      if (y && window.scrollY!==y) window.scrollTo(0,y);
    }
    function tick() {
      clearTimeout(timer);
      if (!visible || document.hidden || !active()) return;
      if (today!==model.eastern()) paint();
      timer = setTimeout(tick,60000-Date.now()%60000);
    }
    document.addEventListener("visibilitychange",tick);
    state.subscribe(key=>{ if (key==="agenda" || key==="habits") paint(); });
    return {refresh:paint, show(show,day) {
      visible = show;
      anchor = day;
      moving = null;
      status.replaceChildren();
      paint();
      tick();
    }};
  }
  let display;
  window.Review = {
    init(options) { display = mount(options); },
    route(parts) { return parts.length===2 && window.AppState?.agenda.dateOK(parts[1]) ? parts[1] : ""; },
    show(visible,anchor) { display?.show(visible,anchor); },
    refresh() { display?.refresh(); },
    entry
  };
})();
