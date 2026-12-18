// Focus routes and drafts are tab-local. Only explicit edits write AppState.filters.
(function () {
  "use strict";
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone:"America/New_York", hourCycle:"h23", hour:"2-digit", minute:"2-digit"
  });
  const tagPattern = /^[a-z0-9][a-z0-9-]{0,23}$/;
  const buckets = {event:"Events today",due:"Due today",overdue:"Overdue",later:"Later",someday:"Someday",past:"Past events",done:"Completed"};
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text, cls, action, write=false) {
    const b = el("button",cls,text);
    b.type = "button";
    b.onclick = action;
    if (write) b.dataset.filterWrite = "";
    return b;
  }
  function route(parts) {
    const id = parts[1];
    return parts.length===2 && (window.AppState?.filters?.isId(id) ||
      (id?.startsWith("tag-") && tagPattern.test(id.slice(4)))) ? id : "";
  }
  function go(id) { location.hash = id ? "#focus/"+id : "#focus"; }
  // The filter the current Focus route selects ("" anywhere else).
  function selected() {
    const parts = String(location.hash||"").replace(/^#/,"").split("/");
    return parts[0]==="focus" ? route(parts) : "";
  }
  // Pressing the active filter clears it (back to the whole Focus day).
  function toggle(id) { go(selected()===id ? "" : id); }
  function chips(parent,tags) {
    if (!tags?.length) return;
    const group = el("div","ft-chips"), active = selected();
    for (const tag of tags) {
      if (!tagPattern.test(tag)) continue;
      const builtin = window.AppState.filters.BUILTINS.find(f=>f.spec.any?.[0]===tag);
      const id = builtin?.id || "tag-"+tag;
      const b = button("","ft-tag",()=>toggle(id));
      b.append(el("span","","#"+tag));
      b.setAttribute("aria-label","Filter by #"+tag);
      b.setAttribute("aria-pressed",String(active===id));
      group.append(b);
    }
    parent.append(group);
  }
  function parse(input,existing=[]) {
    const words = input.value.trim().split(/[\s,]+/).filter(Boolean).map(s=>s.replace(/^[#@]/,"").toLowerCase());
    const tags = [...new Set([...existing,...words])];
    const error = words.some(s=>!tagPattern.test(s)) || (input.value.trim() && !words.length)
      ? "Use 1–24 letters (a–z), numbers or hyphens per tag. Start with a letter or number."
      : tags.length>8 ? "Use up to eight tags in each group." : "";
    input.setAttribute("aria-invalid",String(!!error));
    return {tags,error};
  }

  function mount({state,active,openSheet,sheet,warn,stored,refresh,render}) {
    const model = state.filters, agenda = state.agenda;
    const items = ()=>model.clean(state.get("filters")).items;
    // One reading of the clock gives both the Eastern day and time, so they agree across midnight.
    const current = (at=Date.now())=>({today:agenda.eastern(at),time:clock.format(at)});
    const host = el("div","ft-host"), bar = el("div","ft-bar"), results = el("div","ft-results");
    const tools = el("div","ft-tools");
    bar.setAttribute("role","group");
    bar.setAttribute("aria-label","Focus filters");
    tools.append(button("New filter","fc-link",()=>editor()),button("Edit filters","fc-link",()=>manage()));
    host.append(bar,tools);
    let preview, lastId, keys, controls;
    sheet.addEventListener("close",()=>{ preview = null; });

    // at: the instant today was read from (Focus passes it), so the time matches the day.
    function paint(src,today,id,minuteOnly=false,at=Date.now()) {
      const list = model.list(items()), visible = list.filter(f=>!f.hidden);
      const now = {today,time:clock.format(at)};
      const selected = list.find(f=>f.id===id) || (id?.startsWith("tag-") && tagPattern.test(id.slice(4))
        ? {id,name:"#"+id.slice(4),spec:{any:[id.slice(4)]}} : null);
      const signature = JSON.stringify(visible.map(f=>[f.id,f.name]));
      if (signature!==keys) {
        keys = signature;
        controls = visible.map(f=>{
          const b = button("","ft-option",()=>toggle(f.id));
          b.append(el("span","ft-label",f.name));
          b.title = f.name;
          b.dataset.filterId = f.id;
          const count = el("span","ft-count");
          b.append(count);
          return {b,count};
        });
        bar.replaceChildren(...controls.map(c=>c.b));
      }
      let rows;
      visible.forEach((f,i)=>{
        const {b,count} = controls[i];
        b.setAttribute("aria-pressed",String(id===f.id));
        if (!minuteOnly || f.spec.now) {
          const matches = agenda.filter(src,f.spec,now);
          if (id===f.id) rows = matches;
          count.textContent = String(matches.length);
        }
        if (id===f.id && lastId!==id) {
          // Scroll only the rail. A deep link should not jump down the page.
          if (b.offsetLeft<bar.scrollLeft) bar.scrollLeft = b.offsetLeft;
          else if (b.offsetLeft+b.offsetWidth>bar.scrollLeft+bar.clientWidth)
            bar.scrollLeft = b.offsetLeft+b.offsetWidth-bar.clientWidth;
        }
      });
      lastId = id;
      if (sheet.open) preview?.();
      if (!selected) return false;
      if (minuteOnly && !selected.spec.now) return true;
      rows ||= agenda.filter(src,selected.spec,now);
      // Within a day, time alone can only admit new rows. Keep keyboard focus on unchanged lists.
      if (minuteOnly && results.dataset.total===String(rows.length)) return true;
      results.dataset.total = String(rows.length);
      const head = el("div","fc-head"), label = el("h2","","Showing: "+selected.name);
      label.setAttribute("role","status");
      head.append(label,button("Clear filter","fc-link",()=>go("")));
      results.replaceChildren(head);
      if (!rows.length) {
        const empty = el("div","fc-card ft-empty");
        empty.append(el("strong","",selected.spec.now ? "Nothing you can do right now" : "No matching items"),
          el("p","fc-empty",selected.spec.now ? "Tasks appear here when their time comes." : "Try another filter or clear this one to see your day."));
        results.append(empty);
      }
      let section, group;
      for (const row of rows) {
        if (group!==row.bucket) {
          group = row.bucket;
          section = el("section","fc-card"+(group==="overdue" ? " fc-late" : ""));
          section.append(el("h2","",buckets[group]));
          results.append(section);
        }
        section.append(render(row));
      }
      return true;
    }

    function tagEditor(form,initial=[]) {
      let tags = [...initial];
      const wrap = el("div","fc-wide"), label = el("label","","Contexts");
      const picked = el("div","ft-chips"), options = el("div","ft-chips");
      const input = el("input"), line = el("div","ft-line"), error = el("small","fc-error");
      input.placeholder = "Add tags, separated by spaces";
      input.autocapitalize = "none";
      input.spellcheck = false;
      const suggestions = [...new Set([...model.BUILTINS.flatMap(f=>f.spec.any||[]),
        ...agenda.tagCounts(state.get("agenda"),agenda.eastern()).map(x=>x.tag)])];
      function draw() {
        picked.replaceChildren(...tags.map(tag=>{
          const b = button("","ft-tag",()=>{ tags = tags.filter(t=>t!==tag); draw(); input.focus(); });
          b.setAttribute("aria-label","Remove #"+tag);
          b.append(el("span","","#"+tag+" ×"));
          return b;
        }));
        options.replaceChildren(...suggestions.filter(t=>!tags.includes(t)).slice(0,10).map(tag=>{
          const b = button("#"+tag,"fc-link",()=>{
            if (tags.length>=8) { error.textContent = "Remove a tag before adding another."; return; }
            tags.push(tag);
            draw();
            input.focus();
          });
          b.setAttribute("aria-label","Add #"+tag);
          return b;
        }));
        error.textContent = parse(input,tags).error;
      }
      function read() {
        const value = parse(input,tags);
        error.textContent = value.error;
        if (value.error) { input.focus(); return null; }
        return value.tags;
      }
      function add() {
        const value = read();
        if (!value) return;
        tags = value;
        input.value = "";
        draw();
        input.focus();
      }
      input.onkeydown = e=>{
        if (e.key==="Enter" && !e.isComposing) { e.preventDefault(); add(); }
      };
      input.oninput = ()=>{ error.textContent = parse(input,tags).error; };
      error.setAttribute("role","alert");
      label.append(input);
      line.append(label,button("Add","fc-link",add));
      wrap.append(picked,line,error,options);
      form.append(wrap);
      draw();
      return read;
    }

    function save(patches) {
      if (!active()) return warn("Reopen the app to continue.");
      const next = patches && model.edit(items(),patches,Date.now());
      if (!next) return warn("Check the filter and try again.");
      if (!stored("filters",state.set("filters",{items:next})!==undefined)) return false;
      refresh();
      return true;
    }
    function manage(focusId,deleted,direction) {
      const snapshot = items(), list = model.list(snapshot), body = el("div","ft-list");
      let target;
      if (deleted) {
        const undo = button("Undo","fc-link",()=>{
          const prev = items()[deleted.id];
          if (!prev?.del || prev.t!==deleted.t) return warn("This filter has changed on another device.");
          if (save({[deleted.id]:{del:false}})) manage(deleted.id);
        },true);
        const message = el("div","fc-head");
        message.append(el("span","","Filter deleted."),undo);
        body.append(message);
        target = undo;
      }
      list.forEach((f,i)=>{
        const row = el("div","ft-row");
        const name = f.builtin ? el("span","",f.name) : button(f.name,"fc-link",()=>editor(f,snapshot[f.id]));
        if (!f.builtin) name.setAttribute("aria-label","Edit "+f.name);
        row.append(name);
        for (const dir of [-1,1]) {
          const b = button(dir<0 ? "↑" : "↓","ft-move",()=>{
            const latest = model.list(items());
            if (latest[i]?.id!==f.id || latest[i+dir]?.id!==list[i+dir]?.id) return manage(f.id);
            if (save(model.move(latest,i,dir))) manage(f.id,null,dir);
          },true);
          b.disabled = !list[i+dir];
          b.setAttribute("aria-label","Move "+f.name+(dir<0 ? " up" : " down"));
          if (focusId===f.id && direction && !b.disabled && (!target || direction===dir)) target = b;
          row.append(b);
        }
        const action = f.builtin ? (f.hidden ? "Show" : "Hide") : "Delete";
        const change = button(action,"fc-link",()=>{
          if (!f.builtin && !unchanged(snapshot[f.id],items()[f.id]))
            return warn("This filter has changed. Reopen Edit filters.");
          if (!save({[f.id]:f.builtin ? {hidden:!f.hidden} : {del:true}})) return;
          manage(f.id,f.builtin ? null : {id:f.id,t:items()[f.id].t});
        },true);
        change.setAttribute("aria-label",action+" "+f.name);
        row.append(change);
        if (focusId===f.id && !target) target = f.builtin ? change : name;
        body.append(row);
      });
      body.append(button("New filter","fc-link",()=>editor()));
      openSheet("Edit filters",body,"Done");
      target?.focus();
    }

    // Equal clocks can represent different edits from two devices.
    function unchanged(original,current) {
      return original && !original.del && JSON.stringify(current)===JSON.stringify(original);
    }
    function editor(filter,original) {
      const spec = filter?.spec || {};
      const form = el("form","fc-editor ft-editor"), fields = {};
      function field(key,label,options,wide=false) {
        const wrap = el("label",wide ? "fc-wide" : "",label);
        const control = el(options ? "select" : "input");
        control.name = key;
        if (options) {
          for (const [value,text] of Object.entries(options)) {
            const option = el("option","",text);
            option.value = value;
            control.append(option);
          }
          control.value = spec[key] || Object.keys(options)[0];
        } else {
          control.value = key==="name" ? filter?.name || "" : (spec[key]||[]).map(t=>"#"+t).join(" ");
          if (key!=="name") control.placeholder = "Tags";
        }
        wrap.append(control);
        form.append(wrap);
        fields[key] = control;
        return control;
      }
      function check(group,key,text,on) {
        const b = button(text,"ft-choice",()=>{
          b.setAttribute("aria-pressed",String(!checked(key)));
          update();
        });
        b.setAttribute("aria-pressed",String(!!on));
        group.append(b);
        fields[key] = b;
      }
      const checked = key=>fields[key].getAttribute("aria-pressed")==="true";
      const name = field("name","Name",null,true);
      name.maxLength = 40;
      name.required = true;
      field("kind","Type",{all:"All items",task:"Tasks",event:"Events"});
      field("status","Status",{open:"Open",done:"Completed",all:"All"});
      field("when","When",{any:"Any date",today:"Today",due:"Today or overdue",overdue:"Overdue",week:"Next 7 days"},true);
      field("deadline","Deadline",{any:"Any",set:"Has a deadline",none:"No deadline",late:"Past deadline",
        today:"Deadline today",week:"Deadline within 7 days"});
      field("steps","Checklist",{any:"Any",has:"Has a checklist",open:"Steps left",none:"No checklist"});
      const tags = ["any","all","none"];
      field("any","Any of these contexts",null,true);
      field("all","All of these");
      field("none","None of these");
      const periods = el("div","fc-wide ft-choices"), flags = el("div","fc-wide ft-choices");
      const parts = ["morning","daytime","evening","anytime"];
      form.append(el("small","fc-wide","Separate tags with spaces."),
        el("strong","fc-wide ft-caption","Time of day"),periods,flags);
      for (const key of parts) check(periods,key,key==="anytime" ? "No period" : key[0].toUpperCase()+key.slice(1),spec.periods?.includes(key));
      check(flags,"star","Starred",spec.star);
      check(flags,"now","Can do now",spec.now);
      check(flags,"untagged","Untagged",spec.untagged);
      check(flags,"someday","Someday",spec.someday);
      check(flags,"repeat","Repeating",spec.repeat);
      const footer = el("div","fc-wide fc-head ft-footer"), count = el("span","");
      count.setAttribute("role","status");
      const submit = button("Save filter","fc-primary",null,true);
      submit.type = "submit";
      footer.append(count,submit);
      form.append(footer);
      function update() {
        const value = {kind:fields.kind.value,status:fields.status.value,when:fields.when.value,
          deadline:fields.deadline.value,steps:fields.steps.value,periods:parts.filter(checked),
          star:checked("star"),now:checked("now"),untagged:checked("untagged"),
          someday:checked("someday"),repeat:checked("repeat")};
        // Check every tag field, so none keeps a stale aria-invalid; show the first error.
        let problem = "";
        for (const key of tags) {
          const parsed = parse(fields[key]);
          problem ||= parsed.error;
          value[key] = parsed.tags;
        }
        if (problem) { count.textContent = problem; return null; }
        const cleaned = agenda.validSpec(value);
        if (!cleaned) { count.textContent = "Check your filter."; return null; }
        const size = agenda.filter(state.get("agenda"),cleaned,current()).length;
        count.textContent = size+(size===1 ? " match" : " matches");
        return cleaned;
      }
      form.oninput = update;
      form.onsubmit = e=>{
        e.preventDefault();
        if (!model.cleanName(name.value)) return warn("Give the filter a name of 1 to 40 characters.");
        const next = update();
        if (!next) {
          tags.map(k=>fields[k]).find(field=>field.getAttribute("aria-invalid")==="true")?.focus();
          return;
        }
        const data = items();
        if (filter) {
          if (!unchanged(original,data[filter.id]))
            return warn("This filter changed. Reopen it to edit the latest version.");
          // Preserve rules from newer versions that this editor doesn't understand.
          for (const key of Object.keys(original.spec)) if (!Object.hasOwn(spec,key)) next[key] = original.spec[key];
        } else if (!model.canAdd(data)) return warn("This device has reached the saved filter limit.");
        const id = filter?.id || model.newId();
        if (!save({[id]:{name:name.value,spec:next}})) return;
        sheet.close();
        go(id);
      };
      openSheet(filter ? "Edit filter" : "New filter",form);
      preview = update;
      update();
      name.focus();
    }
    return {host,results,paint,tagEditor};
  }
  window.Filters = {mount,route,chips};
})();
