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
  const names = {overdue:"Overdue",deadline:"Past deadline",starred:"Starred",untagged:"Untagged"};
  const SOMEDAY = "9999-12-31", MAX_PICK = "9999-12-30";
  // Someday rows print "Someday", never the sentinel date. PlannerUI is optional: a missing module never breaks the page.
  const dayText = (day,today)=>day===SOMEDAY ? "Someday" : label(day,day.slice(0,4)!==today.slice(0,4));
  const badges = (parent,row,today)=>window.PlannerUI?.badges?.(parent,row,today) || null;
  // Anchors outside these dates are refused; paging stops at them.
  const FIRST = "1900-01-01", LAST = "2200-12-31";
  const inBounds = day=>day>=FIRST && day<=LAST;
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
    const tags = Object.entries(s.byTag).filter(([,values])=>values.completed>0);
    if (tags.length) {
      const list = el("div","rv-contexts");
      list.append(el("b","","Completed by context"));
      for (const [tag,values] of tags) list.append(el("span","","#"+tag+" · "+values.completed));
      box.append(list);
    }
    return box;
  }
  function rows() {
    const list = el("ul","rv-list");
    list.setAttribute("role","list");
    return list;
  }
  function timeline(section,finished,today,heading) {
    const card = el("section","rv-card "+(finished ? "rv-past" : "rv-ahead"));
    const caption = [range(section),count(section.tasks,"task"),count(section.events,"event")];
    if (finished && section.skipped) caption.push(section.skipped+" skipped");
    if (!finished && section.deadlines) caption.push(count(section.deadlines,"deadline"));
    card.append(el("h2","",heading),el("p","rv-caption",caption.join(" · ")));
    if (finished && !section.tasks) card.append(el("p","rv-empty","No tasks completed during these dates."));
    if (!finished && !section.tasks && !section.events) card.append(el("p","rv-empty","Nothing scheduled for these dates."));
    for (const day of section.days) {
      const skipped = day.skipped || [], deadlines = day.deadlines || [];
      const any = day.count || skipped.length || deadlines.length;
      if (!any && (day.date!==today || finished || (!section.tasks && !section.events))) continue;
      const group = el("div","rv-day");
      const title = el("h3","",format(day.date,{weekday:"long",month:"short",day:"numeric"}));
      if (day.date===today) title.append(el("span","rv-today","Today"));
      group.append(title);
      if (!day.count && !deadlines.length && !finished) group.append(el("p","rv-empty","Nothing scheduled today."));
      const list = rows();
      if (any) group.append(list);
      for (const row of day.events.concat(day.tasks)) {
        const event = row.kind==="event";
        const item = el("li",event ? "rv-item rv-event" : "rv-item rv-task");
        const mark = el("span","rv-mark",event ? "" : finished ? "✓" : row.star ? "★" : "");
        mark.setAttribute("aria-hidden","true");
        const body = el("div");
        body.append(el("span","rv-sr",event ? "Event " : finished ? "Completed " : row.star ? "Starred task " : "Task "),el("span","",row.title));
        if (event || !finished && (row.time || row.last>row.day)) {
          body.append(el("small","",window.Focus?.timing(row,day.date) || row.time || "All day"));
        } else if (!finished && row.period) body.append(el("small","",row.period[0].toUpperCase()+row.period.slice(1)));
        badges(body,row,today);
        item.append(mark,body);
        list.append(item);
      }
      // A skipped occurrence was closed, not completed: listed after the completions, labelled, never counted.
      for (const row of skipped) {
        const item = el("li","rv-item rv-task rv-skipped"), mark = el("span","rv-mark","–"), body = el("div");
        mark.setAttribute("aria-hidden","true");
        body.append(el("span","rv-sr","Skipped "),el("span","",row.title));
        if (!badges(body,row,today)) body.append(el("small","","Skipped"));
        item.append(mark,body);
        list.append(item);
      }
      // A deadline sits beside the plan: a marker on its day, with the day the task is planned for.
      for (const row of deadlines) {
        const item = el("li","rv-item rv-deadline"), mark = el("span","rv-mark","⚑"), body = el("div");
        mark.setAttribute("aria-hidden","true");
        const planned = window.PlannerUI?.dayLabel?.(row,today) || dayText(row.day,today);
        body.append(el("span","rv-sr","Deadline "),el("span","",row.title),el("small","","Deadline · planned "+planned));
        item.append(mark,body);
        list.append(item);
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
    // One live region that stays mounted, so paging to another week is announced.
    const announce = el("p","rv-sr rv-announce");
    announce.setAttribute("aria-live","polite");
    view.replaceChildren(content,status,announce);
    let visible = false, anchor, today, timer, clearNotice, moving, picked, refreshMove, shown = "";
    // A star belongs only to open tasks on or before the real Eastern today, after the shared three-star cap.
    const starred = (src,id)=>model.groups(src,model.eastern()).today.some(r=>r.id===id && r.star);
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
      // A completion is the only edit here that can be undone. Keep an Undo this tab couldn't save retryable.
      function warn(text) {
        if (row.done && status.querySelector(".rv-undo")) status.querySelector("span").textContent = text;
        else notice(text);
      }
      if (!active()) return warn("Reopen the app to continue.");
      const src = state.get("agenda");
      const now = model.eastern();
      // Undo should still reopen the task if other devices filled all three places.
      if (patch.star && !starred(src,row.id) && model.groups(src,now).today.filter(r=>r.star).length>=3) {
        if (!row.done) return warn("Three tasks are starred. Unstar one to make room.");
        patch = {...patch,star:false};
        message = "Task reopened without a star. Three tasks are already starred.";
      }
      const next = model.edit(src,row.id,patch,row,Date.now());
      if (!next) {
        // Changed elsewhere: retrying this snapshot can never succeed, so drop Undo and show the current row.
        notice("This item changed or the date is invalid. Check it and try again.");
        if (moving?.id===row.id) { refreshMove = row.id; paint(); }
        return;
      }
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
        if (!model.dateOK(day) || day>MAX_PICK) return notice("Choose a valid date.");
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
      input.max = MAX_PICK;
      input.value = picked;
      input.setAttribute("aria-label","New date for "+row.title);
      input.oninput = ()=>{ picked = input.value; };
      pane.append(input,button("Move","",()=>move(input.value),null,true));
      return pane;
    }
    function loop(row,group,on) {
      const item = el("li","rv-loop"), body = el("div","rv-body");
      item.id = "rv-"+row.id;
      if (refreshMove===row.id && moving?.id===row.id) moving = row;
      const finish = button("","rv-finish",()=>{
        save(row,{done:model.eastern(),star:false},"Task completed.",{done:"",star:on});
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
      const details = [row.day===row.last ? dayText(row.day,today) : range({from:row.day,to:row.last})];
      if (row.daysOverdue) details.push(count(row.daysOverdue,"day")+" overdue");
      title.append(el("small","",details.join(" · ")));
      body.append(title);
      badges(body,row,today);
      window.Filters?.chips(body,row.tags);
      const actions = el("div","rv-actions");
      const context = button("Add context","",()=>edit(true),"Add context to "+row.title);
      const move = button("Reschedule","",()=>{
        moving = moving?.id===row.id ? null : row;
        picked = row.day===SOMEDAY ? "" : row.day;
        paint();
        document.getElementById(move.id)?.focus({preventScroll:true});
      },"Reschedule "+row.title);
      move.id = "rv-move-"+row.id;
      move.setAttribute("aria-expanded",String(moving?.id===row.id));
      actions.append(context,move);
      item.append(finish,body,actions);
      // A task planned after today has no star to give: Focus would not show one.
      if (row.day<=today) {
        const star = button(on ? "★" : "☆","rv-star",()=>{
          save(row,{star:!on},on ? "Star removed." : "Task starred.");
        },(on ? "Unstar " : "Star ")+row.title,true);
        star.setAttribute("aria-pressed",String(on));
        star.id = "rv-star-"+row.id;
        item.append(star);
      }
      if (moving?.id===row.id) item.append(reschedule(moving));
      group.append(item);
    }
    function loops(report,pinned) {
      const box = el("section","rv-card rv-loops"), title = el("h2","","Open loops");
      title.tabIndex = -1;
      title.id = "rv-loops";
      title.append(el("span","fc-count",report.openLoops.length));
      box.append(title);
      if (report.today!==today) box.append(el("p","rv-caption","Dates relative to "+label(report.today,true)+". Changes apply to your current agenda."));
      if (!report.openLoops.length) box.append(el("p","rv-empty","No open loops. You’re all caught up."));
      const missed = pinned ? "Missed that week" : report.wrapUp ? "Unfinished this week" : "Missed last week";
      const src = state.get("agenda"), on = new Set(model.groups(src,today).today.filter(r=>r.star).map(r=>r.id));
      let reason, list;
      for (const row of report.openLoops) {
        if (row.reason!==reason) {
          reason = row.reason;
          const group = el("div","rv-group");
          group.append(el("h3","",(reason==="missed" ? missed : names[reason])+" · "+report.loopCounts[reason]));
          list = rows();
          group.append(list);
          box.append(group);
        }
        loop(row,list,on.has(row.id));
      }
      return box;
    }
    // Triage for open Someday tasks: the same row controls as open loops (finish, edit, contexts, Reschedule).
    function someday(report) {
      const {total,rows:list} = report.someday || {total:0,rows:[]};
      if (!total) return null;
      const box = el("section","rv-card rv-someday"), title = el("h2","","Someday");
      title.id = "rv-someday";
      title.tabIndex = -1;
      title.append(el("span","fc-count",total));
      box.append(title,el("p","rv-caption",total>list.length
        ? "Showing "+list.length+" of "+total+". Pick a day for anything that is ready."
        : "Pick a day for anything that is ready."));
      const group = rows();
      for (const row of list) loop(row,group,false);
      const all = el("a","rv-all","See all in Focus");
      all.href = "#focus/someday";
      box.append(group,all);
      return box;
    }
    function header(report) {
      const head = el("header","rv-head"), intro = el("div");
      intro.append(el("p","rv-range",range(report.last,true)),el("h1","","Weekly review"));
      const nav = el("nav","rv-week");
      nav.setAttribute("aria-label","Review weeks");
      for (const [text,amount,name] of [["‹",-7,"Previous week"],["This week",0,"This week"],["›",7,"Next week"]]) {
        const link = el("a","",text), day = model.shift(report.today,amount);
        link.setAttribute("aria-label",name);
        link.id = "rv-page-"+amount;
        if (!amount) link.href = "#review";
        else if (inBounds(day)) link.href = "#review/"+day;
        else link.setAttribute("aria-disabled","true");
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
      if (!report && anchor) { anchor = ""; home(); return paint(); }
      if (!report) return content.replaceChildren(el("p","","Weekly review is unavailable."));
      const pair = el("div","rv-pair"), pinned = !!anchor && anchor!==today;
      const past = pinned ? "Week in review" : report.wrapUp ? "This week" : "Last week";
      pair.append(timeline(report.completed,true,today,past),timeline(report.ahead,false,today,"The week ahead"));
      const focused = document.activeElement?.id;
      const y = window.scrollY;
      content.replaceChildren(header(report),summary(report),pair,loops(report,pinned));
      const triage = someday(report);
      if (triage) content.append(triage);
      refreshMove = null;
      const dates = range(report.last,true);
      if (shown && shown!==dates) announce.textContent = "Reviewing "+dates+".";
      shown = dates;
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
    // A refused anchor shows this week's review; make the address say so too.
    function home() {
      if (location.hash!=="#review" && location.hash.startsWith("#review")) location.replace("#review");
    }
    return {refresh:paint, show(show,day) {
      visible = show;
      anchor = day && inBounds(day) ? day : "";
      if (!show) shown = "";
      else if (!anchor) home();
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
