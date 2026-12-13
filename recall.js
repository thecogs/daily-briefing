// Saved prompts and missed questions use the French deck's calendar and boxes.
// The word deck and Casebook keep their own runners, limits and habit semantics.
(function (root) {
  "use strict";
  const {Vault,Learn,Deck,AppState}=root;
  const dayNumber=d=>Deck.dayFromKey(d);
  const date=n=>new Date(n*86400000).toISOString().slice(0,10);
  const pretty=d=>new Date(d+"T12:00:00Z").toLocaleDateString("en-US",{month:"short",day:"numeric",timeZone:"UTC"});
  const gradeNames=["Again","Hard","Good","Easy"];
  function collection(data,info) {
    const all=info.questions.slice();
    for (const [key,n] of Object.entries(data.notes)) {
      if (n.removed || !n.prompt) continue;
      all.push({key,subject:n.subject,source:n.source,href:n.href,day:n.day,prompt:n.prompt,text:n.text,
        basis:Math.max(n.at.text,n.at.prompt),review:data.reviews[key]});
    }
    for (const card of all) {
      const r=card.review;
      card.current=r && r.basis===card.basis ? r : null;
      card.due=card.current?.due || card.day;
    }
    return all.sort((a,b)=>a.due.localeCompare(b.due) || (b.current?.lapses||0)-(a.current?.lapses||0) || a.key.localeCompare(b.key));
  }
  function next(card,grade,today,now=Date.now()) {
    const r=card.current, old=card.review;
    const [due,box,lapses=0]=Deck.schedule(r ? [dayNumber(r.due),r.box,r.lapses] : null,grade,dayNumber(today));
    const t=Math.max(now,(old?.t || 0)+1);
    const log={...old?.log};
    if (!log[today]) log[today]=[t,grade];
    return {t,basis:card.basis,box,due:date(due),lapses,passed:grade!==1,log};
  }
  const read=()=>{
    const data=Vault.read(), info=Learn.knowledge(data);
    return {data,info,cards:collection(data,info)};
  };
  function grade(item,value,drill=false) {
    const {data,info,cards}=read();
    const card=cards.find(x=>x.key===item.key);
    if (!card || card.basis!==item.basis || card.review?.t!==item.review?.t ||
        card.prompt!==item.prompt || card.text!==item.text)
      return "This card changed on another device. Reopen Recall for the current queue.";
    const row=next(card,value,info.today);
    // The original missed-only drill permits another go immediately. Clearing
    // that miss must not move it up two boxes or rewrite the first attempt.
    if (drill && card.current && card.due>info.today) {
      row.due=card.due; row.box=card.current.box; row.lapses=card.current.lapses;
    }
    if (row.t>2**51) return "Couldn’t update this card. Check the device clock.";
    data.reviews[card.key]=row;
    data.activity.push(info.today);
    const error=Vault.save(AppState.vault.merge(data));
    if (!error) Vault.changed();
    return error;
  }
  const counts=()=>({right:0,total:0});
  function record(s,g) { s.total++; if (g>1) s.right++; }
  const ratio=s=>s.total ? s.right/s.total : null;
  const rate=s=>s.total ? Math.round(ratio(s)*100)+"%" : "—";
  function report(cards,info) {
    const subjects=new Map(), recent=counts(), previous=counts(), weak=[];
    function subject(name) {
      if (!subjects.has(name)) subjects.set(name,{name,due:0,...counts()});
      return subjects.get(name);
    }
    for (const s of info.subjects) Object.assign(subject(s.name),s);
    for (const card of cards) {
      const s=subject(card.subject), perf=counts(), due=card.due<=info.today;
      if (due) s.due++;
      for (const [d,[,g]] of Object.entries(card.review?.log || {})) {
        const age=dayNumber(info.today)-dayNumber(d);
        if (age<0 || age>=28) continue;
        record(s,g); record(perf,g);
        if (age<7) record(recent,g);
        else if (age<14) record(previous,g);
      }
      if (perf.total>perf.right || (card.q && !card.current)) weak.push({card,due,score:ratio(perf) || 0});
    }
    weak.sort((a,b)=>Number(b.due)-Number(a.due) || a.score-b.score);
    return {subjects:[...subjects.values()],recent,previous,weak};
  }

  const node=(tag,cls,text="")=>{
    const el=document.createElement(tag);
    el.className=cls; el.textContent=text; return el;
  };
  function link(text,href,cls="ln-link") {
    const a=node("a",cls,text);
    a.href=href;
    if (!href.startsWith("#")) { a.rel="noopener noreferrer"; a.target="_blank"; }
    return a;
  }
  function button(text,fn,cls="ln-btn") {
    const b=node("button",cls,text); b.type="button"; b.onclick=fn; return b;
  }
  let firstKey;
  function dashboard(host,data,info,cards,due) {
    const expanded=host.querySelector("details")?.open;
    const {subjects,recent,previous,weak}=report(cards,info);
    function reviewLink(card,label,cls) {
      const target=link(label,"#learn/recall",cls);
      target.onclick=event=>{
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey) firstKey=card.key;
      };
      return target;
    }
    const firstDue=new Map();
    // Start with the weakest due card of the requested subject, then keep
    // going in the same daily queue. A subject may only have new cards.
    for (const card of [...weak.filter(w=>w.due).map(w=>w.card),...cards]) {
      if (card.due<=info.today && !firstDue.has(card.subject)) firstDue.set(card.subject,card);
    }
    const notes=Vault.active(data);
    const day=dayNumber(info.today), monday=day-(day+3)%7;
    const weekly=notes.filter(([,n])=>n.day<=info.today && dayNumber(n.day)>=monday).length;
    const top=node("div","kv-bar"), tools=node("nav","kv-queue");
    tools.setAttribute("aria-label","Due today");
    tools.append(node("span","kv-muted","Due"));
    const label=node("h3","","Locked in");
    const recall=link("Recall","#learn/recall","kv-count");
    recall.prepend(node("strong","",String(due)));
    const words=link("Words","#deck","kv-count"), cases=link("Cases",info.caseHref,"kv-count");
    words.prepend(node("strong","",Deck.dueCount()));
    cases.prepend(node("strong","",info.cases));
    tools.append(recall,words,cases);
    const add=button("New note",()=>Vault.capture(),"ln-btn primary");
    add.insertAdjacentHTML("afterbegin",'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"><path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4M2 6h4M2 10h4M2 14h4M2 18h4M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/></svg>');
    top.append(label,tools,link("Notes","#learn/notes"),add);
    const details=node("details","kv-breakdown"), summary=node("summary","kv-label");
    summary.append(node("strong","","By subject"),node("span","",weekly+(weekly===1 ? " note" : " notes")+" this week · "+(recent.total ? rate(recent)+" recall" : "No reviews in 7 days")));
    details.open=!!expanded;
    const table=node("table","kv-table"), header=table.createTHead().insertRow(), body=table.createTBody();
    for (const key of ["Subject","Progress","Recall","Due"]) header.append(node("th","",key));
    for (const s of subjects) {
      const row=body.insertRow(), title=node("th","");
      if (s.color) row.dataset.subj=s.color;
      title.scope="row";
      title.append(s.href ? link(s.name,s.href) : s.name);
      const progress=row.insertCell();
      if (s.href) {
        const meter=node("progress","");meter.max=s.length; meter.value=s.done;
        meter.setAttribute("aria-label",s.name+" progress");
        progress.append(meter,s.done+" / "+s.length);
      } else progress.textContent="—";
      row.insertCell().textContent=rate(s);
      const pending=row.insertCell();
      if (s.due) {
        const start=reviewLink(firstDue.get(s.name),s.due);
        start.setAttribute("aria-label",s.name+" · "+s.due+" due. Start here");
        pending.append(start);
      } else pending.textContent="0";
      row.prepend(title);
    }
    const trend=node("p","kv-muted","Recall over 7 days · "+rate(recent)+" ("+recent.right+"/"+recent.total+"). Previous 7 days · "+rate(previous)+" ("+previous.right+"/"+previous.total+").");
    details.append(summary,trend,table,node("p","kv-muted","Recall counts the first grade per card each day over 28 days. Again is a miss. The other grades count as remembered."));
    if (notes.length) {
      const list=node("div","kv-recent");
      list.append(node("h4","","Recent notes"));
      for (const [id,n] of notes.slice(0,3)) list.append(link(n.prompt || n.text.slice(0,90),"#learn/notes/"+id));
      details.append(list);
    }
    host.replaceChildren(top);
    const pick=weak[0];
    if (pick) {
      const c=pick.card, path=c.q ? c.href : "#learn/notes/"+c.key;
      const label=c.subject+" · "+(c.prompt || c.source);
      const target=pick.due ? reviewLink(c,"Review · "+label,"kv-weak") : link("Revisit · "+label,path,"kv-weak");
      host.append(target);
    }
    host.append(details);
  }
  function refresh() {
    const host=document.querySelector(".kv-dashboard"), tile=document.querySelector(".kv-today");
    const queue=document.querySelector(".kv-recall");
    if (!host && !tile && !queue) return;
    const {data,info,cards}=read();
    const due=cards.filter(c=>c.due<=info.today).length;
    const badge=document.getElementById("sideRecall");
    if (badge) badge.textContent=due ? due+" due" : "";
    if (tile) tile.replaceChildren(link("Recall · "+due+" due","#learn/recall"),link("Notes","#learn/notes"),
      button("+ New note",()=>Vault.capture(),"ln-link"));
    if (host) dashboard(host,data,info,cards,due);
    // A story file, an edited note or another device's grades can arrive
    // after a cold start. Never replace a card the reader is answering.
    if (queue?.refreshEmpty) queue.refreshEmpty();
  }
  function show(host) {
    const page=node("div","ln-page narrow kv-recall");
    const head=node("header","kv-bar"), title=node("h2","page-title","Recall"), tally=node("span","kv-muted");
    title.tabIndex=-1; title.dataset.focus="";
    head.append(title,tally,link("Notes","#learn/notes"));
    const stage=node("div","kv-stage"), status=node("p","kv-error");
    status.setAttribute("role","status");
    const more=node("div","kv-tools");
    page.append(head,stage,status,more); host.append(page);
    let finished=0;
    function paint() {
      page.refreshEmpty=null;
      const {cards,info}=read(), due=cards.filter(x=>x.due<=info.today);
      const card=due.find(c=>c.key===firstKey) || due[0]; firstKey=null;
      tally.textContent=due.length+" due · "+finished+" reviewed";
      stage.replaceChildren(); status.textContent="";
      more.replaceChildren(link("French words · "+Deck.dueCount(),"#deck"),link("Casebook · "+info.cases,info.caseHref));
      if (!card) {
        page.refreshEmpty=paint;
        const end=node("section","kv-entry glass-thick");
        end.append(node("h3","",finished ? "Session complete" : "Nothing due today"),
          node("p","kv-copy",cards.length ? "Next review on "+pretty(cards[0].due)+"." :
            "Missed quiz questions and notes with a question come here. Make a card from a lesson term or write your own."),
          link("Back to Learn","#learn","ln-btn primary"));
        stage.append(end);return;
      }
      const meta=node("div","kv-tools");
      meta.append(node("strong","",card.subject),node("span","kv-muted",card.current ? "Box "+card.current.box+" of 7" : "First review"));
      if (card.href) meta.append(link(card.source || "Source",card.href));
      if (!card.q) meta.append(link("Open note","#learn/notes/"+card.key));
      stage.append(meta);
      function finish(value) {
        const error=grade(card,value);
        if (error) {
          status.textContent=error;
          if (error.startsWith("This card")) status.append(button("Refresh queue",paint,"ln-link"));
          return false;
        }
        finished++;
        Learn.refresh();
        paint(); title.focus({preventScroll:true}); root.scrollTo(0,0);return true;
      }
      if (card.q) {
        const quiz=node("div","ln-quiz-host");
        stage.append(quiz);
        Learn.quiz(quiz,[card.q],{handlesError:true,onDone:score=>finish(score ? 3 : 1)});
        const advance=quiz.querySelector("[data-next]");
        advance.textContent="Save & continue"; advance.dataset.vaultWrite="";
      } else {
        const article=node("article","kv-entry glass-thick"), answer=node("p","kv-copy",card.text);
        const grades=node("div","kv-grades");
        answer.hidden=grades.hidden=true;
        const reveal=button("Show answer",()=>{
          reveal.hidden=true; answer.hidden=grades.hidden=false; grades.firstChild.focus();
        },"ln-btn primary");
        gradeNames.forEach((name,i)=>{
          const b=button(name,()=>finish(i+1));
          const interval=dayNumber(next(card,i+1,info.today).due)-dayNumber(info.today);
          b.append(node("small","",interval===1 ? "Tomorrow" : interval+" days"));
          b.dataset.vaultWrite=""; grades.append(b);
        });
        article.append(node("h3","",card.prompt),reveal,answer,grades);stage.append(article);
      }
    }
    paint();
  }
  // A network-first load can briefly pair a new shell with an older module.
  if (Vault && Learn?.knowledge && Deck?.schedule && Deck.dayFromKey) root.Recall={show,refresh,grade};
  if (typeof module!=="undefined") module.exports={collection,next,report};
})(typeof window==="undefined" ? globalThis : window);
