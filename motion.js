// Motion is progressive enhancement. Each action commits before its visual feedback starts.
(function () {
  "use strict";
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const easing = "cubic-bezier(.22,.8,.26,1)";
  const active = new Map();
  const enabled = () => !reduce.matches && !document.hidden && typeof Element.prototype.animate === "function";
  const visible = r => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
  const move = (x,y) => "translate3d("+x+"px,"+y+"px,0)";

  function stop(node) {
    const old = active.get(node);
    if (old) old.cancel();
  }
  function stopAll() { active.forEach(a => a.cancel()); }
  if (reduce.addEventListener) reduce.addEventListener("change",stopAll);
  else if (reduce.addListener) reduce.addListener(stopAll);
  document.addEventListener("visibilitychange", () => { if (document.hidden) stopAll(); });

  function play(node, frames, duration, delay = 0, remove = false) {
    stop(node);
    if (!enabled() || !node.isConnected) { if (remove) node.remove(); return; }
    let animation;
    try {
      animation=node.animate(frames,{duration,delay,easing,fill:"backwards"});
    } catch (_) { if (remove) node.remove(); return; }
    active.set(node,animation);
    function end() {
      if (active.get(node)!==animation) return;
      active.delete(node);
      if (remove) node.remove();
    }
    animation.onfinish=animation.oncancel=end;
  }

  // Paint the first screen in one beat. Leave sticky toolbars, long readers and offscreen
  // content alone. Batched reads avoid making the browser lay out the page once per card.
  function enter(root, selector) {
    if (!enabled() || !root) return;
    const nodes = Array.from(root.querySelectorAll(selector)).slice(0,7);
    const visibleNodes = nodes.filter(node => {
      const r=node.getBoundingClientRect();
      return visible(r) && r.height < innerHeight*1.55;
    });
    visibleNodes.forEach(node=>play(node,[
      {opacity:.64,transform:move(0,5)}, {opacity:1,transform:"none"}
    ],175));
  }
  function mark() {
    if (!enabled()) return null;
    const line=document.querySelector(".tab-btn.active .nav-line");
    return line ? line.getBoundingClientRect() : null;
  }
  function navigate(from) {
    if (!enabled() || !from || !from.width) return;
    const line=document.querySelector(".tab-btn.active .nav-line");
    if (!line) return;
    const to=line.getBoundingClientRect();
    const dx=from.left-to.left, dy=from.top-to.top;
    if (!to.width || (Math.abs(dx)<1 && Math.abs(dy)<1) || (Math.abs(dx)>5 && Math.abs(dy)>5)) return;
    play(line,[{transform:move(dx,dy)+" scaleX("+from.width/to.width+")"},{transform:"none"}],190);
  }

  // Keys survive replacement of the My day rows. Checklist rows and dashboard tiles
  // keep their DOM identity. Sample an interrupted animation at its current position.
  function measure(root,selector) {
    if (!enabled() || !root || !root.getClientRects().length) return null;
    const items = new Map();
    root.querySelectorAll(selector).forEach(node=>{
      const rect=node.getBoundingClientRect();
      if (visible(rect)) items.set(node.dataset.motionKey || node,{node,rect});
    });
    items.forEach(({node})=>stop(node));
    return {root,selector,items};
  }
  function settle(before, checked) {
    if (!before || !enabled()) return;
    const {root,selector,items}=before;
    const rows=[];
    root.querySelectorAll(selector).forEach(node=>{
      const rect=node.getBoundingClientRect();
      const key=node.dataset.motionKey || node;
      const old=items.get(key);
      items.delete(key);
      if (visible(rect)) rows.push({node,rect,was:old && old.rect});
    });
    const gone=items.get(checked);
    const delay=gone ? 66 : 0;
    if (gone) tick(gone);
    for (const {node,rect,was} of rows) {
      if (rect.height>innerHeight*1.5) continue;
      const x=was ? was.left-rect.left : 0, y=was ? was.top-rect.top : 0;
      if (was && Math.abs(x)<.5 && Math.abs(y)<.5) continue;
      // Avoid flying across columns when a section empties or a long activity closes.
      if (!was || Math.abs(x)>90 || Math.abs(y)>180) {
        if (!node.matches(".dp-row,.routine-row,.routine-empty,.voy-choice")) continue;
        play(node,[{opacity:.35,transform:move(0,5)},{opacity:1,transform:"none"}],158,delay);
      } else {
        play(node,[{transform:move(x,y)},{transform:"none"}],196,delay);
      }
    }
  }

  // A short-lived, inert visual receipt. No duplicate identifiers, focus targets,
  // listeners or pending writes. It scrolls with the document and cannot intercept taps.
  function tick({node,rect}) {
    const ghost=document.createElement("div");
    ghost.className="motion-tick";
    ghost.setAttribute("aria-hidden","true");
    ghost.inert=true;
    Object.assign(ghost.style,{
      left:(rect.left+scrollX)+"px",top:(rect.top+scrollY)+"px",
      width:rect.width+"px",height:rect.height+"px"
    });
    const label=node.querySelector(".chk-text, .dp-title");
    if (!label) return;
    const check=document.createElement("b"), text=document.createElement("span");
    check.textContent="✓"; text.textContent=label.textContent;
    ghost.append(check,text); document.body.appendChild(ghost);
    play(ghost,[
      {opacity:1,transform:"none"}, {opacity:1,transform:"none",offset:.44},
      {opacity:0,transform:move(4,-3)}
    ],152,0,true);
  }

  // A tap needs only a short handoff. A genuine drag continues in the flick direction.
  function leaveCard(el, x, dir, velocity) {
    if (!enabled()) { el.remove(); return; }
    const distance=Math.min(110,Math.abs(velocity || 0)*.025+Math.abs(x)*.35+16);
    play(el,[{transform:el.style.transform || "none",opacity:Number(el.style.opacity || 1)},
      {transform:move(x+dir*distance,0),opacity:0}],Math.abs(x)>3 ? 142 : 102,0,true);
  }

  window.BriefMotion={enter,mark,navigate,measure,settle,leaveCard,clear:stopAll};
})();
