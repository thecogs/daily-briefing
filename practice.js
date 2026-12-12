// Focus is a private, tab-local clock. A session never writes a habit, task or reading result.
(() => {
  "use strict";
  function clock() {
    let deadline = 0, remaining = 0, duration = 0;
    function read(now) {
      if (deadline) {
        remaining = Math.max(0, Math.min(duration, deadline - now));
        if (!remaining) deadline = 0;
      }
      return {duration, remaining, running:!!deadline};
    }
    return {
      read,
      start(ms, now) { duration = remaining = ms; deadline = now + ms; },
      pause(now) { read(now); deadline = 0; },
      resume(now) { if (!deadline && remaining) deadline = now + remaining; },
      extend(ms, now) {
        read(now);
        duration += ms;
        remaining += ms;
        if (deadline) deadline += ms;
      },
      clear() { duration = remaining = deadline = 0; }
    };
  }
  if (typeof module !== "undefined" && module.exports) { module.exports = {clock}; return; }

  // Synthesized locally. Stop on the audio clock as well as the UI clock, since a
  // background tab may not get a timeout until long after the countdown expires.
  function ambience(select, volume, message) {
    const Audio = window.AudioContext || window.webkitAudioContext;
    let playing;
    select.parentElement.hidden = !Audio;
    function stop() {
      const active = playing;
      if (!active) return;
      playing = null;
      active.context.close().catch(()=>{});
    }
    function level() {
      if (playing) playing.gain.gain.setTargetAtTime(+volume.value / 100,playing.context.currentTime,.04);
    }
    volume.oninput = level;
    return (state) => {
      const kind = select.value;
      volume.hidden = !kind;
      if (!kind || !state.running) {stop();return;}
      if (playing && playing.kind === kind && playing.duration === state.duration) return;
      stop();
      function unavailable() {
        stop();
        select.value = "";
        volume.hidden = true;
        message.textContent = "Sound unavailable. The timer is still running.";
      }
      try {
        const context = new Audio();
        const gain = context.createGain();
        const active = playing = {context, gain, kind, duration:state.duration};
        context.resume().catch(()=>{if (playing === active) unavailable();});
        const noise = context.createBuffer(2,context.sampleRate * 6,context.sampleRate);
        for (let channel = 0; channel < 2; channel++) {
          const samples = noise.getChannelData(channel);
          let low = 0;
          for (let i = 0; i < samples.length; i++) {
            const white = Math.random()*2-1;
            low = (low + white*.035) / 1.014;
            samples[i] = kind === "rain" ? white*.28 : kind === "surf" ? low + white*.06 : low;
          }
        }
        const source = context.createBufferSource(), filter = context.createBiquadFilter();
        source.buffer = noise;
        source.loop = true;
        filter.type = "lowpass";
        filter.frequency.value = kind === "rain" ? 4900 : kind === "surf" ? 1800 : 580;
        const swell = context.createGain();
        if (kind === "surf") {
          const wave = context.createOscillator(), depth = context.createGain();
          wave.frequency.value = .107;
          depth.gain.value = .39;
          swell.gain.value = .59;
          wave.connect(depth).connect(swell.gain);
          wave.start();
          wave.stop(context.currentTime + state.remaining/1000);
        }
        source.connect(filter).connect(swell).connect(gain).connect(context.destination);
        gain.gain.value = 0;
        level();
        source.onended = ()=>{ if (playing === active) stop(); };
        source.start();
        source.stop(context.currentTime + state.remaining/1000);
      } catch (_) {unavailable();}
    };
  }

  function init({moves}) {
    if (!window.HTMLDialogElement?.prototype.showModal) return;
    const launch = document.getElementById("openFocus");
    const bar = document.createElement("button");
    bar.type = "button";
    bar.className = "focus-bar";
    bar.setAttribute("aria-haspopup","dialog");
    bar.hidden = true;
    bar.innerHTML = '<span class="focus-dot"></span><span></span>';
    const announcement = document.createElement("span");
    announcement.setAttribute("role","status");
    announcement.className = "focus-announcement";
    document.querySelector(".folio-bar .account-row").prepend(bar);
    document.getElementById("pageRoot").append(announcement);
    const sheet = document.createElement("dialog");
    sheet.className = "practice-sheet";
    sheet.setAttribute("aria-labelledby","practiceTitle");
    sheet.innerHTML = `
      <div class="practice-top">
        <h2 id="practiceTitle">Focus</h2>
        <button type="button" class="focus-expand" aria-pressed="false" hidden>Immersive</button>
        <button type="button" class="practice-close" aria-label="Close">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </div>
      <div class="focus-face">
        <svg viewBox="0 0 200 200" aria-hidden="true">
          <circle cx="100" cy="100" r="94"/>
          <circle cx="100" cy="100" r="94" pathLength="100" stroke-dasharray="100"/>
        </svg>
        <span role="timer"></span><small role="status">Minutes</small>
      </div>
      <div class="focus-setup">
        <div class="practice-options" role="group" aria-label="Duration in minutes"></div>
        <label>Focus on<select aria-label="Focus on"></select></label>
      </div>
      <p class="focus-name" hidden></p>
      <div class="focus-sound">
        <label for="soundChoice">Sound</label>
        <select id="soundChoice">
          <option value="">Off</option><option value="surf">Surf</option>
          <option value="rain">Rain</option><option value="brown">Brown noise</option>
        </select>
        <input type="range" min="0" max="100" value="20" hidden aria-label="Sound volume">
      </div>
      <small class="sound-message" role="status"></small>
      <div class="practice-actions">
        <button type="button" class="focus-end" hidden>End</button>
        <button type="button" class="focus-go">Start</button>
        <button type="button" class="focus-add" hidden>+5 min</button>
      </div>
      <p class="practice-note">The timer runs in this tab while you use Daily Briefing. Closing or reloading the tab ends it.</p>`;
    document.body.append(sheet);
    const get = selector => sheet.querySelector(selector);
    const select = get("select"), go = get(".focus-go"), end = get(".focus-end"), add = get(".focus-add");
    const setup = get(".focus-setup"), name = get(".focus-name"), close = get(".practice-close");
    const ring = get("circle:last-child"), display = get('[role="timer"]'), status = get('[role="status"]');
    const expand = get(".focus-expand");
    const sound = get("#soundChoice"), message = get(".sound-message");
    const updateSound = ambience(sound,get(".focus-sound input"),message);
    const timer = clock();
    sound.onchange = () => {message.textContent = ""; updateSound(timer.read(Date.now()));};
    function immersive(enabled) {
      sheet.classList.toggle("is-immersive",enabled);
      expand.setAttribute("aria-pressed",String(enabled));
      expand.textContent = enabled ? "Compact" : "Immersive";
      sheet.scrollTop=0;
    }
    expand.onclick = () => immersive(!sheet.classList.contains("is-immersive"));
    let minutes = 25, pulse;
    const endTime = new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"});
    function choose(n) {
      minutes = n;
      for (const b of get(".practice-options").children) b.setAttribute("aria-pressed", String(+b.value === n));
      paint();
    }
    for (const n of [5,10,15,25,45]) {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = n; b.value = n;
      b.onclick = () => choose(n);
      get(".practice-options").append(b);
    }
    function populate() {
      select.replaceChildren(new Option("Open session",""));
      function group(label, names) {
        if (!names.length) return;
        const g = document.createElement("optgroup");
        g.label = label;
        names.forEach(title => g.append(new Option(title,title)));
        select.append(g);
      }
      const today = (window.DispatchDesk?.findTasks?.(()=>true) || []).filter(r=>r.detail==="Today");
      group("My day", today.map(r=>r.label));
      group("Checklist", [...document.querySelectorAll("#checklist-rows .routine-row:not([hidden]) .chk-text")].map(r=>r.textContent));
      const first = today.find(r=>r.priority);
      if (first) select.value = first.label;
    }
    function text(el, value) { if (el.textContent !== value) el.textContent = value; }
    function paint() {
      const {duration,remaining,running} = timer.read(Date.now());
      const active = duration > 0, done = active && !remaining;
      const seconds = active ? Math.ceil(remaining / 1000) : minutes * 60;
      const time = Math.floor(seconds/60) + ":" + String(seconds%60).padStart(2,"0");
      text(display,time);
      text(status,!active ? "Minutes" : done ? "Time’s up" : running ? "Ends " + endTime.format(Date.now()+remaining) : "Paused");
      text(go,!active ? "Start" : done ? "Done" : running ? "Pause" : "Resume");
      text(bar.lastChild,done ? "Focus finished" : (running ? "Focus · " : "Paused · ") + time);
      close.setAttribute("aria-label", active ? "Minimize timer" : "Close");
      ring.style.strokeDashoffset = active ? 100 * (1-remaining/duration) : 0;
      expand.hidden = !active;
      updateSound({duration,remaining,running});
      setup.hidden = active;
      text(announcement,done && !sheet.open ? "Focus finished" : "");
      bar.hidden = !active;
      bar.classList.toggle("paused",!running);
      end.hidden = !active || done;
      add.hidden = !active || duration >= 120*60000;
      name.hidden = !active;
      clearTimeout(pulse);
      if (running && !document.hidden) pulse = setTimeout(paint,remaining%1000+20);
    }
    function open() {
      if (sheet.open) return;
      if (!timer.read(Date.now()).duration) populate();
      paint();
      sheet.showModal();
      go.focus({preventScroll:true});
    }
    function finish() {
      timer.clear();
      sound.value = "";
      message.textContent = "";
      immersive(false);
      name.textContent = "";
      select.replaceChildren();
      sheet.close();
      paint();
      if (!document.activeElement || document.activeElement === document.body || document.activeElement === bar) {
        (launch.getClientRects().length ? launch : document.querySelector(".tab-btn.active")).focus({preventScroll:true});
      }
    }
    go.onclick = () => {
      const now = Date.now(), {duration,remaining,running} = timer.read(now);
      if (!duration) {
        name.textContent = select.value || "Open session";
        select.replaceChildren();
        timer.start(minutes * 60000,now);
      } else if (!remaining) { finish(); return; }
      else if (running) timer.pause(now);
      else timer.resume(now);
      paint();
    };
    end.onclick = finish;
    add.onclick = () => {
      const now = Date.now(), done = !timer.read(now).remaining;
      timer.extend(5*60000,now);
      if (done) timer.resume(now);
      paint();
      if (add.hidden) go.focus();
    };
    close.onclick = () => sheet.close();
    sheet.onclose = () => {
      if (sheet.open) return;
      immersive(false);
      if (!timer.read(Date.now()).duration) {
        select.replaceChildren();
        sound.value = "";
        updateSound(timer.read(Date.now()));
      }
    };
    document.addEventListener("visibilitychange",paint);
    window.addEventListener("pageshow",paint);
    window.addEventListener("pagehide",() => {
      sound.value = "";
      updateSound(timer.read(Date.now()));
    });
    launch.onclick = bar.onclick = open;
    launch.hidden = false;
    choose(minutes);

    // The source gives repetitions rather than seconds. Let the reader set the pace.
    const grid = document.querySelector("#tile-stretch .stretch-grid");
    const start = document.createElement("button");
    start.type = "button";
    start.className = "practice-start";
    start.setAttribute("aria-haspopup","dialog");
    start.textContent = "Guide me through the moves";
    (grid.closest("details") || grid).before(start);
    const guide = document.createElement("dialog");
    guide.className = "practice-sheet";
    guide.setAttribute("aria-label","Stretch guide");
    guide.innerHTML = `
      <div class="practice-top"><strong>Morning stretch</strong><button type="button" class="practice-close">Close</button></div>
      <div class="move-step" aria-live="polite" aria-atomic="true">
        <span></span><progress></progress><h2></h2><strong></strong><p></p>
      </div>
      <div class="practice-actions"><button type="button">Back</button><button type="button" class="focus-go">Next</button></div>`;
    document.body.append(guide);
    const [dismiss,back,next] = guide.querySelectorAll("button");
    const [position,progress,title,reps,cue] = guide.querySelector(".move-step").children;
    let index = 0;
    function step(i) {
      index = i;
      const move = moves[i];
      position.textContent = "Move " + (i+1) + " of " + moves.length;
      progress.max = moves.length;
      progress.value = i+1;
      [title.textContent,reps.textContent,cue.textContent] = move;
      back.disabled = !i;
      next.textContent = i === moves.length-1 ? "Finish guide" : "Next";
      guide.scrollTop=0;
    }
    start.onclick = () => { step(index); guide.showModal(); next.focus({preventScroll:true}); };
    dismiss.onclick = () => guide.close();
    back.onclick = () => {step(index-1); if (!index) next.focus();};
    next.onclick = () => {
      if (index < moves.length-1) {step(index+1); return;}
      index = 0;
      guide.close();
      const check = document.querySelector("#tile-stretch .content-head");
      if (check?.getClientRects().length) check.focus();
    };
    guide.onclose = () => { start.textContent = index ? "Resume at move " + (index+1) : "Guide me through the moves"; };
    window.BriefPractice.reset = () => { guide.close(); finish(); };
    window.BriefPractice.busy = () => !!timer.read(Date.now()).remaining || guide.open || sheet.open;
  }
  window.BriefPractice = {init};
})();
