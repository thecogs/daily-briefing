// One tab-local draft. The same form moves between Focus and the desk.
(function () {
  "use strict";
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(cls, text, action) {
    const b = el("button",cls,text);
    b.type = "button";
    b.onclick = action;
    return b;
  }
  function date(day,today) {
    return new Date(day+"T12:00:00Z").toLocaleDateString("en-US",{
      timeZone:"UTC",weekday:"short",month:"short",day:"numeric",
      year:day.slice(0,4)===today.slice(0,4) ? undefined : "numeric"
    });
  }
  function time(value) {
    const hour = Number(value.slice(0,2));
    return (hour%12 || 12)+value.slice(2)+(hour<12 ? " AM" : " PM");
  }
  function schedule(row,today) {
    const start = date(row.day,today)+(row.time ? " · "+time(row.time) : "");
    const end = [row.end && date(row.end,today),row.endTime && time(row.endTime)].filter(Boolean).join(" · ");
    return [row.kind==="event" ? "Event" : "Task",start+(end ? " – "+end : ""),
      row.period && row.period[0].toUpperCase()+row.period.slice(1),
      row.tags?.map(tag=>"#"+tag).join(" ")].filter(Boolean).join(" · ");
  }
  const notes = {
    "next-week":"Using Monday of next week.",
    "next-year":"Using the next year with this date.",
    "next-month":"Using the next month with this date.",
    past:"This date has passed.", started:"This date range has already started.",
    overnight:"The end time falls on a later day.",
    "zero-length":"The times match, so only the start time counts.",
    "day-month":"Reading the day before the month.",
    "month-word":"Reading this as a date.",
    "extra-date":"Keeping the second date in the title.",
    "extra-time":"Keeping the second time in the title.",
    "invalid-date":"This date looks wrong. It stays in the title.",
    "invalid-time":"This time looks wrong. It stays in the title.",
    "end-before-start":"The end comes first. Using only the start date.",
    "too-many-tags":"Only eight tags fit. The rest stay in the title.",
    "bad-tag":"This tag stays in the title. Use up to 24 letters, numbers or hyphens.",
    truncated:"Only the beginning was checked for dates and times.",
    "bad-today":"Today’s date is unavailable.",
    error:"Couldn’t read the schedule. Check the details before saving."
  };

  const span = note=>({start:note.start,end:note.end,text:note.text});
  const same = (a,b)=>a.start===b.start && a.end===b.end;

  function mount({state,onEdit,details}) {
    const model = state.agenda, account = state.account();
    const focus = document.querySelector(".fc-quick"), desk = document.querySelector(".dp-quick");
    const form = el("form","qa-form"), line = el("div","qa-line");
    const label = el("label","qa-label","Quick entry");
    const key = el("kbd","","Q");
    key.setAttribute("aria-hidden","true");
    label.append(key);
    const input = el("input","qa-input");
    input.type = "text";
    input.autocomplete = "off";
    input.id = label.htmlFor = "quickLine";
    input.placeholder = "Run Thursday noon";
    input.setAttribute("aria-keyshortcuts","q");
    input.setAttribute("aria-describedby","quickHint");
    const add = button("qa-add","Add");
    add.type = "submit";
    add.dataset.quickWrite = "";
    const hint = el("span","qa-hint","Try “French lesson tomorrow 7pm” or “Calls Friday #work”. Times are Eastern.");
    hint.id = "quickHint";
    const preview = el("div","qa-preview");
    const summary = el("div","qa-summary");
    summary.setAttribute("aria-live","polite");
    const phrases = el("div","qa-phrases"), choices = el("div","qa-choices");
    const status = el("div","qa-status"), error = el("div","qa-error");
    status.setAttribute("aria-live","polite");
    error.setAttribute("role","alert");
    line.append(label,input,add);
    const top = el("div","qa-top");
    top.append(summary);
    if (details) top.append(button("qa-edit","Edit details",()=>details(read(),added)));
    preview.append(top,choices,phrases);
    form.append(line,hint,preview,error,status);
    if (desk) desk.hidden = false;
    // literals: phrases kept as title words (the parser's ignore spans).
    // dates: at most one uncued slash pair chosen as the date (its dates span).
    let host, previewDay, previous = "", literals = [], dates = [], switched = {}, composing = false;
    function show(view) {
      host = view==="focus" ? focus : view==="today" ? desk : null;
      if (!host || state.account()!==account) return;
      if (form.parentNode!==host) host.append(form);
      if (host===desk && (input.value || document.documentElement?.hasAttribute?.("data-workspace"))) desk.open = true;
      input.placeholder = host===desk ? "Add a task or event…" : "Run Thursday noon";
      render();
    }
    function shortcut(e) {
      if (!host || e.defaultPrevented || e.isComposing || e.repeat || e.altKey || e.metaKey || e.ctrlKey ||
          e.key!=="q" || e.target.closest("input,textarea,select,[contenteditable],[role=textbox]") ||
          !host.getClientRects().length || document.querySelector("dialog[open]:not(.xw-frame),.xw-frame.is-expanded")) return;
      e.preventDefault();
      if (host===desk) desk.open = true;
      input.focus();
    }
    document.addEventListener("keydown",shortcut);

    function read(today = model.eastern()) {
      const row = window.QuickEntry.parse(input.value,{today,ignore:literals,dates});
      // Drop a chosen date the parser no longer finds (its text was edited away).
      dates = dates.filter(d=>row.ambiguous.some(n=>n.kind==="chosen-date" && same(n,d)));
      const current = {};
      for (const note of row.ambiguous) {
        // A single bare hour has exactly one other AM/PM reading.
        if (note.kind==="bare-hour" && !note.alternative && !row.endTime) {
          note.alternative = String((Number(note.assumed.slice(0,2))+12)%24).padStart(2,"0")+note.assumed.slice(2);
        }
        // A fraction becomes a date through the parser's dates option instead.
        if (!note.alternative || note.kind==="fraction") continue;
        const field = note.alternative.includes(":") ? "time" : "day";
        if (switched[field]!==JSON.stringify(note) || current[field]) continue;
        current[field] = switched[field];
        if (field==="day" && row.end) {
          row.end = model.shift(row.end,(Date.parse(note.alternative)-Date.parse(row.day))/86400000);
        }
        row[field] = note.alternative;
      }
      switched = current;
      return row;
    }
    function render() {
      const empty = !input.value.trim();
      hint.hidden = !empty;
      preview.hidden = empty;
      error.textContent = "";
      if (empty) { switched = {}; return; }
      previewDay = model.eastern();
      const row = read(previewDay), today = previewDay;
      summary.replaceChildren(el("strong","",row.title || "Add a title"),el("span","",schedule(row,today)));
      choices.replaceChildren();
      for (const note of row.ambiguous) {
        const line = el("div","qa-note");
        const phrase = note.text ? "“"+note.text+"” " : "";
        if (note.kind==="fraction" || note.kind==="chosen-date") {
          const chosen = note.kind==="chosen-date";
          line.append(el("span","",phrase+(chosen ? "means "+date(note.assumed,today) : "stays in the title")+"."),
            button("qa-switch",chosen ? "Keep in title" : "Use "+date(note.alternative,today),()=>{
              dates = chosen ? [] : [span(note)];
              render();
              input.focus();
            }));
        } else if (note.alternative) {
          const field = note.alternative.includes(":") ? "time" : "day";
          const key = JSON.stringify(note), changed = switched[field]===key;
          const format = value=>field==="time" ? time(value) : date(value,today);
          const assumption = note.assumed ? "means "+format(note.assumed) : "stays in the title";
          const reset = note.assumed ? "Use "+format(note.assumed) : "Keep in title";
          line.append(el("span","",phrase+(changed ? "means "+format(note.alternative) : assumption)+"."),
            button("qa-switch",changed ? reset : "Use "+format(note.alternative),()=>{
              switched[field] = changed ? null : key;
              render();
              input.focus();
            }));
        } else {
          const message = note.kind==="bare-hour" ? "Starting at "+time(note.assumed)+". Add AM or PM to change it." : notes[note.kind];
          line.append(el("span","",phrase+(message || "Check the schedule shown.")));
        }
        choices.append(line);
      }
      phrases.replaceChildren();
      if (row.matches.length) phrases.append(el("span","","Keep in title"));
      for (const match of row.matches) {
        const b = button("qa-match",match.text,()=>{
          literals.push(span(match));
          render();
          input.focus();
        });
        b.setAttribute("aria-label","Keep “"+match.text+"” in the title");
        phrases.append(b);
      }
      for (const literal of literals) phrases.append(button("qa-reset","Recognise “"+literal.text+"”",()=>{
        literals = literals.filter(m=>m!==literal);
        render();
        input.focus();
      }));
    }

    input.onfocus = ()=>{
      if (input.value && previewDay!==model.eastern()) render();
    };
    input.oninput = ()=>{
      if (!status.querySelector("button")) status.replaceChildren();
      // Keep choices across edits outside the selected phrase.
      const text = input.value;
      let left = 0, right = 0;
      while (left<previous.length && previous[left]===text[left]) left++;
      while (right<Math.min(previous.length,text.length)-left &&
             previous[previous.length-right-1]===text[text.length-right-1]) right++;
      const moved = list=>list.filter(m=>{
        if (m.end<=left) return true;
        if (m.start<previous.length-right) return false;
        m.start += text.length-previous.length;
        m.end += text.length-previous.length;
        return true;
      });
      literals = moved(literals);
      dates = moved(dates);
      previous = text;
      render();
    };
    function save(id,patch,expected) {
      const next = model.edit(state.get("agenda"),id,patch,expected,Date.now());
      if (!next) { error.textContent = expected ? "This item changed. Undo is no longer available." : "Check the title, dates and times."; return; }
      if (state.account()!==account || state.set("agenda",next)===undefined) {
        error.textContent = "Choose Use here to save in this tab.";
        return;
      }
      if (!state.isSaved()) {
        state.revert("agenda");
        error.textContent = "Couldn’t save. Free space on this device or choose Use here in a read-only tab.";
        return;
      }
      onEdit();
      return {...next[id],id};
    }
    function added(row) {
      input.value = previous = "";
      literals = [];
      dates = [];
      render();
      const undo = button("qa-undo","Undo",()=>{
        if (!save(row.id,{removed:true},row)) return;
        error.textContent = "";
        status.replaceChildren(el("span","","Addition undone."));
        input.focus();
      });
      undo.dataset.quickWrite = "";
      status.replaceChildren(el("span","","Added “"+row.title+"” · "+schedule(row,model.eastern())),undo);
      input.focus();
    }
    // An IME composition or a held Enter never submits (as in finder.js).
    input.addEventListener("compositionstart",()=>{ composing = true; });
    input.addEventListener("compositionend",()=>{ composing = false; });
    input.onkeydown = e=>{
      if (e.key==="Enter" && (e.isComposing || e.repeat || composing)) e.preventDefault();
    };
    form.onsubmit = e=>{
      e.preventDefault();
      if (composing) return;
      const row = read();
      if (!row.title || row.title.length>180) {
        error.textContent = row.title ? "Shorten the title to 180 characters." : "Enter a title or keep a highlighted phrase in the title.";
        input.focus();
        return;
      }
      const id = "p-"+Array.from(crypto.getRandomValues(new Uint8Array(12)),n=>n.toString(16).padStart(2,"0")).join("");
      const saved = save(id,row,0);
      if (saved) added(saved);
    };
    return {show,busy:()=>!!input.value.trim(),clear:()=>document.removeEventListener("keydown",shortcut)};
  }
  let view;
  window.QuickAdd = {
    init(options) { view?.clear(); view = window.QuickEntry?.parse && mount(options); },
    show(name) { view?.show(name); },
    busy() { return !!view?.busy(); }
  };
})();
