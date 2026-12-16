// Global search runs on the device. Neither the query nor the results go into a URL or storage.
(function () {
  "use strict";
  const clean = v => String(v).normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[’‘]/g,"'").toLowerCase().trim();
  const matcher = query => {
    const tokens=clean(query).split(/\s+/).filter(Boolean);
    return value=>{const text=clean(value);return tokens.every(w=>text.includes(w));};
  };
  const byId = id => document.getElementById(id);
  const node = (tag,text,cls) => {
    const el=document.createElement(tag);
    if (text) el.textContent=text;
    if (cls) el.className=cls;
    return el;
  };
  function init(opts) {
    const open=byId("finderOpen"), dialog=byId("finder"), field=byId("finderField");
    const list=byId("findResults"), status=byId("findStatus");
    if (!open || !dialog || !dialog.showModal || !field || !list) return;
    // The inline crossword uses an open, non-modal dialog even while it is idle.
    const blocked=()=>!byId("pageRoot").getClientRects().length ||
      !!document.querySelector("dialog[open]:not(.xw-frame):not(#finder),.xw-frame.is-expanded");
    let pageSize=10;
    const destinations=[
      ["Checklist","Today","tile-checklist","habits routine"],
      ["The Dispatch","#dispatch","","news morning weather forecast"],
      ["Focus","#focus","","planner events tasks due overdue weather"],
      ["Month","#month","","calendar schedule planner agenda"],
      ["Weekly review","#review","","planner last week ahead open loops habits"],
      ["My day","Today","dayDesk","tasks schedule to do"],
      ["French conversation","Today","tile-french","français play words language"],
      ["Crossword","Today","tile-crossword","puzzle games"],
      ["Learn","#learn","","library lessons courses"],
      ...(window.Vault ? [["Notes","#learn/notes","","vault knowledge tags tutors takeaways"]] : []),
      ...(window.Recall ? [["Recall","#learn/recall","","review due cards questions"]] : []),
      ...(window.MarketStudy ? [["Markets","#learn/markets","","finance investing index funds bonds inflation"]] : []),
      ["Study session","#learn/study","","5 10 15 30 minutes study plan course"],
      ["Casebook","#learn/cases","","systems field notes"],
      ["Bible","#bible","","scripture reading"],
      ["Dispatch archive","#dispatch/archive","","back issues"],
      ["History","#history","","progress week"],
      ["French word deck","#deck","","cards vocabulary"],
      ["French story","#story","","français reading"],
      ["Today","#","","home"]
    ];
    function show(entry) {
      dialog.close();
      if (entry.action) { entry.action(); return; }
      if (entry.href) {
        if (entry.href==="#") {opts.today(); window.scrollTo(0,0);}
        else if (location.hash!==entry.href) location.hash=entry.href;
        else window.scrollTo(0,0);
        return;
      }
      opts.today();
      const target=entry.jump();
      if (!target || !target.isConnected) return;
      // A habit can be in a folded period or outside the Now filter.
      // visitActivity reveals either before moving focus.
      if (!target.getClientRects().length && !target.closest(".routine-part")) return;
      opts.visit(target);
      target.classList.add("found-target");
      clearTimeout(target._findTimer);
      target._findTimer=setTimeout(()=>target.classList.remove("found-target"),1700);
    }
    function available(el) {
      return el && !el.hidden && el.style.display!=="none";
    }
    function paint(expandFrom=0) {
      const actionsOnly=field.value.trimStart().startsWith(">");
      const words=clean(field.value.trimStart().replace(/^>/,"")).split(/\s+/).filter(Boolean);
      const match=matcher(words.join(" "));
      list.replaceChildren();
      let total=0, firstNew;
      function group(heading,items) {
        if (!items.length) return;
        const section=node("section"), title=node("h3",heading);
        section.append(title);
        total+=items.length;
        items.slice(0,pageSize).forEach((entry,i)=>{
          const b=node("button",null,"find-row");
          b.type="button";
          b.append(node("span",entry.label),node("small",entry.detail));
          b.onclick=()=>show(entry);
          if (expandFrom && !firstNew && i===expandFrom) firstNew=b;
          section.append(b);
        });
        list.append(section);
      }
      const links=actionsOnly ? [] : destinations.filter(([name,,id,other])=>
        (!id || available(byId(id))) && match(name+" "+other)
      ).map(([label,route,id])=>({label,detail:id?"Today":"Open",href:id?null:route,
        jump() {
          if (id==="dayDesk") return document.querySelector(".dp-board");
          const shortcut=id==="tile-crossword" ? byId("jumpPuzzle") : id==="tile-french" ? byId("jumpFrench") : null;
          if (shortcut && !shortcut.hidden) { shortcut.click(); return null; }
          return byId(id);
        }}));
      if (!words.length && !actionsOnly) {
        group("In focus", (window.DispatchDesk?.findTasks?.(()=>true)||[]).filter(t=>t.priority));
      }
      if (words.length && !actionsOnly) {
        const pending=()=>Array.from(document.querySelectorAll("#checklist-rows .routine-row:not([hidden])"));
        const habits=pending().map(row=>{
          const id=row.dataset.id;
          return {
            label:row.querySelector(".chk-text").textContent,detail:"Checklist",
            jump:()=>pending().find(el=>el.dataset.id===id) || byId("tile-checklist")
          };
        }).filter(item=>match(item.label));
        group("My day",(window.DispatchDesk?.findTasks?.(match)||[]).concat(habits));
      }
      // Hand off to the existing controls. The palette never writes, submits a draft
      // or starts a timed session on its own.
      const commands = [
        ["Focus timer","timer minutes concentrate","#openFocus"],
        ["Add a task","new plan schedule reminder",".dp-capture input"],
        ["Week overview","tasks agenda seven days","[data-overview]"],
        ["Log or edit today’s run","running distance cardio 5k pace","[data-open-run]"],
        ["Edit checklist","habit routine list","#tile-checklist .hb-open"],
        ["Stretch guide","baduanjin moves","#tile-stretch .practice-start"],
        ["Today’s 15 minutes","french lesson psalm guided study","#fifteen .fifteen-btn"],
        ["Light appearance","theme day",'#appearanceMenu [data-theme-choice="light"]'],
        ["Dark appearance","theme night",'#appearanceMenu [data-theme-choice="dark"]'],
        ["Follow device appearance","theme auto system",'#appearanceMenu [data-theme-choice="auto"]']
      ];
      const actions = commands.filter(([label,terms,selector])=>{
        const control=document.querySelector(selector);
        const resumingRun=selector==="[data-open-run]" && control?.getAttribute("aria-expanded")==="true";
        return control && (resumingRun || !control.closest("[hidden]")) &&
          (selector!=="#tile-stretch .practice-start" || available(byId("tile-stretch"))) &&
          match(label+" "+terms);
      }).map(([label,,selector])=>({label,detail:"Action",action() {
        if (selector!=="#openFocus" && !selector.startsWith("#appearanceMenu")) opts.today();
        const control=document.querySelector(selector);
        if (!control) return;
        if (control.matches("[data-open-run]") && control.getAttribute("aria-expanded")==="true") {
          document.querySelector("#runForm input")?.focus();
        } else if (control.matches("input")) {
          const target=document.querySelector(".dp-editor input") || control;
          if (target.closest(".dp-capture") && !target.getClientRects().length) {
            document.querySelector('.dp-plan[aria-expanded="false"]')?.click();
          }
          target.focus({preventScroll:true});
          target.scrollIntoView({block:"center"});
        } else control.click();
      }}));
      if (window.Vault && match("new note capture save takeaway")) {
        actions.unshift({label:"New note",detail:"Action",action:()=>window.Vault.quick()});
      }
      if (!words.length || !links.length) group("Actions",actions);
      if (!actionsOnly) group("Today’s reading",(opts.readings?.()||[]).filter(item=>match(item.label+" "+item.detail)));
      group(words.length?"Sections":"Quick access",links);
      if (words.length && links.length) group("Actions",actions);
      if (words.length && !actionsOnly) {
        group("Notes",window.Vault?.find(match)||[]);
        group("Bible",window.Bible?.findRefs?.(field.value)||[]);
        group("Dispatch",window.DispatchDesk?.findEditions?.(match)||[]);
        group("Study",window.Learn?.findStudy?.(field.value)||[]);
      }
      const count=list.querySelectorAll(".find-row").length;
      if (!count) {
        list.append(node("p","No matches. Try a task name, a subject or a section.","find-empty"));
      } else if (count<total) {
        const more=node("button","Show more","find-more"); more.type="button";
        more.onclick=()=>{
          const previous=pageSize;
          pageSize+=20;
          paint(previous);
        };
        list.append(more);
      }
      firstNew?.focus();
      status.textContent=total+" result"+(total===1?"":"s");
    }
    // Safari can keep the layout viewport tall while the on-screen keyboard is up.
    const viewport=window.visualViewport;
    function fitKeyboard() {
      if (dialog.open && viewport) dialog.style.setProperty("--search-height",viewport.height+"px");
    }
    let openedHash;
    function launch() {
      if (dialog.open || blocked()) return;
      byId("accountMenu").open=byId("appearanceMenu").open=false;
      pageSize=15;
      field.value="";
      paint();
      openedHash=location.hash;
      dialog.showModal();
      fitKeyboard();
      viewport?.addEventListener("resize",fitKeyboard);
      list.scrollTop=0;
      field.focus({preventScroll:true});
    }
    window.BriefFinder.refreshStudy=()=>{
      if(dialog.open && document.activeElement===field && field.value.trim())paint();
    };
    const apple=/Mac|iPhone|iPad/.test(navigator.platform);
    const shortcut=apple ? "⌘ K" : "Ctrl K";
    open.querySelector("kbd").textContent=shortcut;
    open.title="Search Daily Briefing ("+shortcut+" or /)";
    const openKey=byId("openKey");
    if (openKey) openKey.textContent=apple ? "Return" : "Enter";
    open.hidden=false;
    open.onclick=launch;
    let composing=false;
    field.addEventListener("compositionstart",()=>{composing=true;});
    field.addEventListener("compositionend",()=>{composing=false;});
    field.oninput=()=>{ pageSize=10; paint(); list.scrollTop=0; };
    dialog.querySelector("form").onsubmit=e=>{
      e.preventDefault();
      if (composing) return;
      list.querySelector(".find-row")?.click();
    };
    dialog.querySelector("button").onclick=()=>dialog.close();
    dialog.addEventListener("click",e=>{
      if (e.target!==dialog) return;
      const r=dialog.getBoundingClientRect();
      if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) dialog.close();
    });
    dialog.onclose=()=>{
      if (dialog.open) return;
      composing=false;
      viewport?.removeEventListener("resize",fitKeyboard);
      field.value="";list.replaceChildren();status.textContent="";
    };
    document.addEventListener("keydown",e=>{
      if (e.isComposing || e.defaultPrevented) return;
      if (e.key==="/" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.repeat && !dialog.open &&
          !e.target.closest?.("input,textarea,select,[contenteditable],[role=textbox]") && !blocked()) {
        e.preventDefault(); launch(); return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==="k" && !e.altKey && !e.shiftKey && !e.repeat) {
        if (blocked()) return;
        e.preventDefault();
        if (dialog.open) dialog.close(); else launch();
      }
      // A native search field can swallow Escape to clear itself. The palette
      // promises Escape closes it, including when the query has a value.
      if (dialog.open && e.key==="Escape" && !composing) { e.preventDefault(); dialog.close(); return; }
      if (!dialog.open || !["ArrowDown","ArrowUp"].includes(e.key)) return;
      const choices=[field,...list.querySelectorAll("button")];
      const i=Math.max(0,choices.indexOf(document.activeElement));
      e.preventDefault();
      choices[Math.max(0,Math.min(choices.length-1,i+(e.key==="ArrowUp"?-1:1)))].focus();
    });
    // Tabs render synchronously. Their queued hashchange can arrive after ⌘K.
    window.addEventListener("hashchange",()=>{
      if (dialog.open && location.hash!==openedHash) dialog.close();
    });
  }
  window.BriefFinder={init,matcher};
})();
