// The editor writes on Save only. Source links come from the content that
// opened it. Drafts, filters, selection and Finder results stay in this tab.
(function (root) {
  "use strict";
  const state = root.AppState, model = state?.vault;
  const tutors = new Map([["Medical Education","Medicine"],["Jean-Guy","French"],["Barnaby","Markets"]]);
  const read = () => model.merge(state.get("vault"));
  const active = data => Object.entries(data.notes).filter(([,n])=>!n.removed)
    .sort(([i,a],[j,b])=>b.t-a.t || i.localeCompare(j));
  const title = n => n.prompt || n.text.split("\n")[0].slice(0,100);
  function matches(n,match) {
    // Find older takeaways under the new tutor name without rewriting saved notes.
    const labels=[n.source,...n.tags];
    if (labels.includes("Finance Bot")) labels.push("Barnaby");
    return match([n.text,n.prompt,n.subject,...labels].join(" "));
  }
  // Cache text rows only, never queries or results. AppState.get also copies
  // the schedules, which would be expensive on every keypress.
  let rows, owner;
  function searchable() {
    const account=state.account();
    if (!rows || owner!==account) { rows=active(read()); owner=account; }
    return rows;
  }
  function find(match) {
    return searchable().filter(([,n])=>matches(n,match)).map(([id,n])=>({
      label:title(n),detail:n.subject+(n.source ? " · "+n.source : ""),href:"#learn/notes/"+id
    }));
  }
  const markdown = s => s.replace(/[\\`*_{}[\]()<>#+!|~-]/g,"\\$&");
  function exportNotes(data,format,base) {
    const rows=active(data).map(([id,{at,t,...n}])=>({
      id,...n,href:n.href.startsWith("#") ? new URL(n.href,base).href : n.href,updated:new Date(t).toISOString()
    }));
    if (format==="json") return JSON.stringify(rows,null,2);
    return "# Notes\n\n"+rows.map(n=>{
      const label=markdown(n.source || "Source");
      const source=n.href ? "["+label+"](<"+n.href+">)" : markdown(n.source);
      return ["## "+markdown(n.subject)+" · "+n.day,source,
        n.tags.map(t=>"#"+markdown(t)).join("  "),n.prompt && "**"+markdown(n.prompt)+"**",
        n.text.split("\n").map(s=>"> "+markdown(s)).join("\n")].filter(Boolean).join("\n\n");
    }).join("\n\n---\n\n")+"\n";
  }
  function download(format) {
    const body=exportNotes(read(),format,location.href.split(/[?#]/)[0]);
    const url=URL.createObjectURL(new Blob([body],{type:format==="json"?"application/json":"text/markdown;charset=utf-8"}));
    const a=document.createElement("a");
    a.href=url; a.download="notes-"+today()+"."+format; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  function save(data) {
    if (!data) return "This note has changed. Check the latest copy or save your draft as a new note.";
    if (!state.canWrite() || state.set("vault",data)===undefined)
      return "Not saved. Choose Use here or check device storage, then try again.";
    if (!state.isSaved()) {
      state.revert("vault");
      return "Not saved. Free some space on this device and retry.";
    }
    return "";
  }
  const node = (tag,cls="",text="") => {
    const el=document.createElement(tag);
    el.className=cls; el.textContent=text;
    return el;
  };
  function button(label,action,cls="ln-btn") {
    const b=node("button",cls,label);
    b.type="button"; b.onclick=action;
    return b;
  }
  function link(label,href,cls="ln-link") {
    const a=node("a",cls,label); a.href=href;
    if (!href.startsWith("#")) { a.target="_blank"; a.rel="noopener noreferrer"; }
    return a;
  }
  const newId = () => "n-"+Array.from(crypto.getRandomValues(new Uint8Array(12)),b=>b.toString(16).padStart(2,"0")).join("");
  let today, editor, redraw, timer;
  function changed() {
    rows=null;
    redraw?.();
    root.Recall?.refresh();
    root.BriefFinder?.refreshStudy?.();
  }
  function feedback(message) {
    const status=document.getElementById("noteStatus");
    status.replaceChildren(node("span","",message),link("Open notes","#learn/notes"));
    status.hidden=false;
    clearTimeout(timer);
    timer=setTimeout(()=>status.hidden=true,4000);
  }
  // Pasting a row from a table can leave tabs in single-line inputs.
  // Preserve the note's formatting and let validLink check the URL as entered.
  function noteFields(f) {
    const line=s=>s.replace(/[\x00-\x1f]+/g," ").trim();
    const tags=f.tags.value.split(",").map(s=>line(s).replace(/^#\s*/,"")).filter(Boolean);
    return {text:f.body.value.trim(),subject:line(f.subject.value) || "General",tags:[...new Set(tags)],
      source:line(f.source.value),href:f.href.value.trim(),prompt:f.card.checked ? line(f.prompt.value) : ""};
  }
  function capture(initial={},id) {
    if (editor?.open || !today) return;
    const original=id ? read().notes[id] : undefined;
    if (id && (!original || original.removed)) { changed(); return; }
    const n=original || initial;
    const account=state.account();
    const dlg=editor=node("dialog","kv-editor");
    dlg.setAttribute("aria-labelledby","noteTitle");
    dlg.innerHTML=`
      <form autocomplete="off" id="noteForm" method="dialog">
        <header class="kv-bar"><h2 id="noteTitle"></h2><button type="button" class="ln-link" data-close>Cancel</button></header>
        <div class="kv-fields">
          <label>Note<textarea name="body" required maxlength="4000" rows="5" placeholder="What do you want to remember?"></textarea></label>
          <div class="kv-pair">
            <label>Subject<input name="subject" list="noteSubjects" maxlength="80" placeholder="General"></label>
            <label>Tags, separated by commas<input name="tags" maxlength="598" placeholder="Books, work, ideas"></label>
          </div>
          <datalist id="noteSubjects"></datalist>
          <div class="kv-tutors"><span>From a tutor</span></div>
          <label>Source<input name="source" maxlength="240" placeholder="Book, podcast or conversation"></label>
          <label>Source link<input name="href" maxlength="1024" inputmode="url" placeholder="Optional https://…" autocapitalize="off" spellcheck="false"></label>
          <label class="kv-check"><input name="card" type="checkbox"> Add to Recall</label>
          <label data-front>Question on the front<input name="prompt" maxlength="300" placeholder="The note is the answer"></label>
        </div>
        <div class="kv-readonly" role="status">Read-only in this tab. <button type="button" class="ln-link" data-use>Use here</button></div>
        <p class="kv-error" role="status"></p>
        <footer class="kv-bar"><button type="button" class="ln-link" data-remove data-vault-write hidden>Delete</button>
          <button type="submit" class="ln-btn primary" data-vault-write>Save note</button>
        </footer>
      </form>`;
    const get=s=>dlg.querySelector(s), form=get("form"), f=form.elements;
    const close=()=>dlg.close();
    let dirty=false, discard=false, deleting=false;
    get("h2").textContent=id ? "Edit note" : "New note";
    const fields={body:n.text,subject:n.subject,tags:n.tags?.join(", "),source:n.source,href:n.href,prompt:n.prompt};
    for (const [key,value] of Object.entries(fields)) f[key].value=value || "";
    const choices=new Set(["General",...(root.Learn?.subjects?.() || []),"Markets","Dispatch",
      ...active(read()).map(([,item])=>item.subject)]);
    for (const name of choices) get("datalist").append(new Option(name,name));
    const status=get(".kv-error"), submit=get("[type=submit]"), remove=get("[data-remove]");
    function reset() {
      dirty=true; discard=deleting=false;
      remove.textContent="Delete"; get("[data-close]").textContent="Cancel";
      status.textContent="";
    }
    for (const [name,subject] of tutors) {
      get(".kv-tutors").append(button(name,()=>{
        reset();
        const tags=f.tags.value.split(",").map(t=>t.trim()).filter(t=>t && !tutors.has(t) && t!=="Finance Bot");
        f.tags.value=[name,...tags].join(", ");
        f.source.value=name; f.subject.value=subject; f.href.value="";
        f.body.focus();
      },"kv-tutor"));
    }
    f.card.checked=!!(n.prompt || n.card);
    function toggle() {
      f.prompt.required=f.card.checked;
      get("[data-front]").hidden=!f.card.checked;
    }
    toggle();
    f.card.onchange=()=>{toggle(); if (f.card.checked) f.prompt.focus();};
    form.oninput=reset;
    function cancel() {
      if (dirty && !discard) {
        discard=true;
        get("[data-close]").textContent="Discard";
        status.textContent="Discard this draft? Choose Discard or keep editing.";
      } else close();
    }
    dlg.oncancel=e=>{ e.preventDefault(); cancel(); };
    get("[data-close]").onclick=cancel;
    get("[data-use]").onclick=()=>document.getElementById("useHereBtn").click();
    remove.hidden=!id;
    if (!id && n.href && n.source) {
      const bookmark=button("Bookmark",()=>{
        if (!f.body.value.trim()) f.body.value=f.source.value || n.source;
        if (!f.tags.value.split(",").some(t=>t.trim()==="Bookmark"))
          f.tags.value=[f.tags.value,"Bookmark"].filter(Boolean).join(", ");
        form.requestSubmit(submit);
      },"ln-link");
      bookmark.dataset.vaultWrite="";
      submit.before(bookmark);
    }
    remove.onclick=()=>{
      if (deleting) commit(null);
      else {
        deleting=true; remove.textContent="Confirm delete";
        status.textContent="This deletes the note and its Recall card on every device.";
      }
    };
    function commit(values,copy=false) {
      if (state.account()!==account) { close(); return; }
      const key=copy || !id ? newId() : id;
      const next=model.edit(read(),key,copy ? undefined : original,values,today());
      const error=save(next);
      if (error) {
        status.textContent=error;
        if (!next && values && id) {
          const duplicate=button("Save as new note",()=>submitNote(true),"ln-link");
          duplicate.dataset.vaultWrite="";
          status.append(" ",duplicate);
        }
        return;
      }
      close(); changed();
      feedback(!values ? "Note deleted" : values.prompt ? "Saved to Notes and Recall" : "Note saved");
    }
    function submitNote(copy) {
      const values=noteFields(f);
      if (!values.text || f.card.checked && !values.prompt) {
        status.textContent="Enter a note and, for a card, a question."; return;
      }
      if (f.body.value.length>f.body.maxLength || f.card.checked && f.prompt.value.length>f.prompt.maxLength) {
        status.textContent="Keep the note to 4,000 characters and the question to 300."; return;
      }
      if (values.tags.length>12 || values.tags.some(t=>t.length>48)) {
        status.textContent="Use up to 12 tags of 48 characters each."; return;
      }
      if (!model.validLink(values.href)) { status.textContent="Use an app link or a full https:// address."; return; }
      commit(values,copy);
    }
    form.onsubmit=e=>{e.preventDefault();submitNote(false);};
    form.onkeydown=e=>{
      if (!e.isComposing && (e.metaKey || e.ctrlKey) && e.key==="Enter") { e.preventDefault(); form.requestSubmit(submit); }
    };
    const viewport=root.visualViewport;
    const fit=()=>{if(viewport) dlg.style.maxHeight=Math.max(180,viewport.height-20)+"px";};
    dlg.onclose=()=>{ viewport?.removeEventListener("resize",fit); dlg.remove(); if (editor===dlg) editor=null; };
    document.body.append(dlg); dlg.showModal(); fit();
    viewport?.addEventListener("resize",fit);
    (f.card.checked && f.body.value ? f.prompt : f.body).focus();
  }
  function captureButton(context,scope,label="Add note") {
    const el=button(label,()=>{
      const sel=root.getSelection();
      const selected=sel && !sel.isCollapsed && scope?.contains(sel.anchorNode) && scope.contains(sel.focusNode);
      capture({...context,text:selected ? sel.toString().trim() : context.text});
    },"ln-link kv-capture");
    el.onmousedown=e=>{if (root.getSelection()?.toString()) e.preventDefault();};
    el.setAttribute("aria-haspopup","dialog");
    el.sourceContext=context;
    el.dataset.capture="";
    return el;
  }
  function lesson(rootEl,ctx) {
    const article=rootEl.querySelector(".ln-reader");
    article.querySelector(".ln-chips").append(captureButton(ctx,article));
    article.querySelectorAll(".ln-term,.ln-takeaways li").forEach((row,i)=>{
      const term=row.querySelector("dt")?.textContent;
      const text=row.querySelector("dd,span").textContent;
      const b=button("+ Card",()=>capture({...ctx,text,prompt:term || "",card:true}),"ln-link kv-card");
      b.setAttribute("aria-label",term ? "Make a card for "+term : "Make a card for takeaway "+(i+1));
      (row.querySelector("dd") || row).append(b);
    });
  }
  function notes(host,id) {
    const page=node("div","ln-page narrow kv-page");
    const head=node("header","kv-bar"), h=node("h2","page-title","Notes");
    h.tabIndex=-1; h.dataset.focus="";
    head.append(h,link("Recall","#learn/recall"),button("+ New note",()=>capture(),"ln-btn primary"));
    const filters=node("div","kv-filters");
    const field=node("input"), select=node("select"), list=node("div","kv-list"), count=node("p","kv-muted");
    field.type="search"; field.placeholder="Search notes, tags or sources"; field.maxLength=100;
    field.autocomplete="off"; field.spellcheck=false; field.setAttribute("aria-label",field.placeholder);
    select.setAttribute("aria-label","Filter by subject");
    count.setAttribute("role","status");
    filters.append(field,select);
    const tools=node("div","kv-tools");
    tools.append(count,button("Export JSON",()=>download("json"),"ln-link"),button("Markdown",()=>download("md"),"ln-link"));
    page.append(head,filters,tools,list); host.append(page);
    function paint() {
      if (!page.isConnected) { redraw=null; return; }
      const rows=searchable(), subject=select.value;
      const names=[...new Set(rows.map(([,n])=>n.subject))].sort();
      if (select.options.length!==names.length+1 || names.some((s,i)=>select.options[i+1].value!==s)) {
        select.replaceChildren(new Option("All subjects",""),...names.map(s=>new Option(s,s)));
        if (names.includes(subject)) select.value=subject;
      }
      const match=root.BriefFinder?.matcher?.(field.value) || (s=>s.toLowerCase().includes(field.value.toLowerCase()));
      const filtered=rows.filter(([,n])=>(!select.value || n.subject===select.value) && matches(n,match));
      if (id) filtered.sort(([a],[b])=>Number(b===id)-Number(a===id));
      count.textContent=filtered.length+" of "+rows.length+" notes";
      list.replaceChildren();
      if (!filtered.length) list.append(node("p","kv-empty",rows.length ?
        "No matching notes. Try another subject or tag." : "Keep a takeaway from a lesson, a book or a tutor. Add a question to practise it in Recall."));
      for (const [key,n] of filtered) {
        const article=node("article","kv-entry glass-thick"), top=node("div","kv-bar");
        if (id===key) article.classList.add("kv-selected");
        top.append(node("strong","",n.subject),node("time","kv-muted",n.day),button("Edit",()=>capture({},key),"ln-link"));
        article.append(top);
        if (n.prompt) article.append(node("h3","",n.prompt));
        article.append(node("p","kv-copy",n.text));
        const foot=node("footer","kv-tools");
        if (n.href) foot.append(link(n.source || "Open source",n.href));
        else if (n.source) foot.append(node("span","kv-muted",n.source));
        for (const tag of n.tags) foot.append(button("#"+tag,()=>{field.value=tag;paint();field.focus();},"ln-link"));
        if (n.prompt) foot.append(link("In Recall","#learn/recall"));
        else foot.append(button("+ Recall card",()=>{capture({},key);editor.querySelector("[name=card]").click();},"ln-link"));
        article.append(foot); list.append(article);
      }
    }
    field.oninput=select.onchange=redraw=paint;
    paint();
  }
  function quick() {
    const source=[...document.querySelectorAll(".ln-reader [data-capture],.mk-article [data-capture],.bb-vbar [data-capture],#view-story [data-capture]")].find(el=>el.getClientRects().length);
    capture(source?.sourceContext);
  }
  function init(opts) {
    today=opts.today;
    state.subscribe(k=>{if(k==="vault") changed();});
    root.addEventListener("hashchange",()=>{document.getElementById("noteStatus").hidden=true;});
  }
  if (model) root.Vault={init,quick,read,save,active,find,notes,capture,captureButton,lesson,changed,
    busy:()=>!!editor?.open,clear(){editor?.close(); redraw=rows=owner=null; clearTimeout(timer);}};
  if (typeof module!=="undefined") module.exports={exportNotes,find,matches,noteFields};
})(typeof window==="undefined" ? globalThis : window);
