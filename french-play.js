// Carnet de voyage. Self-contained practice, independent of the daily French habit.
(function () {
  "use strict";
  // Each exchange has a prompt, its meaning, a small goal, the reply, two alternatives with English glosses and a usage note.
  const places = [
    ["Montréal", "Au dépanneur", "Milk in your bag, you’re back on the street.", [
      ["Allô ! Je peux t’aider ?", "Hi! Can I help you?", "Ask whether they have milk.",
       "Oui, vous avez du lait ?", ["Oui, vous avez des journaux ?", "Yes, do you have newspapers?"], ["Non, je regarde juste.", "No, I’m just looking."], "Allô is a familiar hello in person as well as on the phone. Un dépanneur is a corner shop. Vous here can refer to the shop as a whole."],
      ["Dans le frigo, au fond. Autre chose ?", "In the fridge at the back. Anything else?", "Say that’s all, thanks.",
       "Non, c’est correct, merci.", ["Oui, des chips aussi.", "Yes, some chips too."], ["C’est trop cher, merci.", "It’s too expensive, thanks."], "C’est correct means it’s fine, that’s all good. Usito records this familiar Québec use."],
      ["T’as-tu besoin d’un sac ?", "Do you need a bag?", "You brought your own.",
       "Non merci, j’ai le mien.", ["Oui, un grand si possible.", "Yes, a large one if possible."], ["Je n’en ai pas, justement.", "As it happens, I don’t have one."], "T’as-tu… ? combines t’as (tu as) with the Québec question marker -tu. The clerk says tu straight away, which is common in Québec."]
    ]],
    ["Trois-Rivières", "Au bord du fleuve", "Your friend knows exactly where to find you.", [
      ["T’es où ? Je te vois pas.", "Where are you? I can’t see you.", "You’re opposite the café.",
       "Je suis en face du café.", ["Je suis derrière le café.", "I’m behind the café."], ["Je viens de partir du café.", "I just left the café."], "En face de means across from. In fast Québec speech, je suis often shrinks to chus, as in Chus en face du café."],
      ["Je suis au parc. Je vais par où ?", "I’m at the park. Which way do I go?", "Have your friend take the first left.",
       "Prends la première à gauche.", ["Continue tout droit.", "Keep going straight."], ["Prends la deuxième à droite.", "Take the second right."], "La première is short for la première rue. À gauche is left, à droite is right."],
      ["Ah, je te vois ! On fait quoi ?", "Ah, I see you! What shall we do?", "Suggest a chat by the river.",
       "On va jaser au bord du fleuve ?", ["On va magasiner au centre-ville ?", "Shall we go shopping downtown?"], ["On rentre directement ?", "Shall we head straight home?"], "Jaser means to chat. Usito notes this sense is dated in France. Magasiner is the Québec verb for going shopping. Le fleuve here is the St. Lawrence."]
    ]],
    ["Ville de Québec", "Souper sur la terrasse", "Your table on the terrace is waiting.", [
      ["Bonsoir ! Vous êtes combien pour souper ?", "Good evening! How many for supper?", "Ask for a table for two outside.",
       "Deux, sur la terrasse si possible.", ["Deux, à l’intérieur de préférence.", "Two, preferably indoors."], ["On attend encore deux amis.", "We’re still waiting for two friends."], "Le souper is the evening meal in Québec. Le dîner is lunch and le déjeuner is breakfast."],
      ["Vous voulez boire quelque chose ?", "Would you like something to drink?", "Ask for plain tap water.",
       "Juste de l’eau du robinet, s’il vous plaît.", ["Une bouteille d’eau pétillante, merci.", "A bottle of sparkling water, thanks."], ["On va attendre un peu.", "We’ll wait a bit."], "L’eau du robinet is tap water wherever French is spoken. Pétillante means sparkling."],
      ["Avez-vous choisi ?", "Have you decided?", "Say you need another minute.",
       "Pas encore, vous pouvez nous laisser une minute ?", ["Oui, on va prendre le plat du jour.", "Yes, we’ll have the daily special."], ["On voudrait la facture, s’il vous plaît.", "We’d like the bill, please."], "Pas encore means not yet. Tu comes quickly in Québec, but vous is still the usual start with an adult stranger, and this server keeps it."]
    ]],
    ["Tadoussac", "Les baleines", "You’re aboard, with a seat on deck.", [
      ["Bonjour ! C’est pour la croisière de quelle heure ?", "Hello! Which sailing is it for?", "Book the one o’clock sailing.",
       "Celle de treize heures, s’il vous plaît.", ["Celle de dix heures, merci.", "The ten o’clock one, thanks."], ["Elle dure combien de temps ?", "How long does it last?"], "Celle stands in for la croisière. Treize heures is 1 p.m. Timetables in French use the 24-hour clock."],
      ["Habillez-vous chaudement, il vente sur le fleuve.", "Dress warmly, it’s windy on the river.", "Say you brought a toque and gloves.",
       "J’ai apporté ma tuque et mes gants.", ["J’ai oublié mon manteau.", "I forgot my coat."], ["Il fait beau aujourd’hui.", "It’s nice out today."], "Une tuque is a knitted winter hat. Usito notes that in Québec it traditionally means a wool hat with a pompom. Il vente means it’s windy."],
      ["Regardez à droite, une baleine !", "Look to the right, a whale!", "Ask whether it’s a beluga.",
       "C’est-tu un béluga ?", ["C’est-tu la première fois ?", "Is it the first time?"], ["Elle est où, la baleine ?", "Where’s the whale?"], "C’est-tu… ? asks a yes-or-no question with the Québec particle -tu. Listen for it in casual speech."]
    ]],
    ["Saguenay", "Au-dessus du fjord", "The view over the fjord was worth the climb.", [
      ["Tu montes au belvédère tantôt ?", "Are you going up to the lookout later?", "Say yes, after lunch.",
       "Oui, après le dîner.", ["Oui, après le souper.", "Yes, after supper."], ["Oui, après le déjeuner.", "Yes, after breakfast."], "Tantôt can mean later today or earlier today in Québec. Le dîner is the midday meal there, so après le dîner means after lunch."],
      ["Il fait froid en haut. T’as-tu une tuque ?", "It’s cold up top. Do you have a toque?", "Say yes, it’s in your bag.",
       "Oui, elle est dans mon sac.", ["Non, je vais en acheter une.", "No, I’ll buy one."], ["Oui, je la porte déjà.", "Yes, I’m already wearing it."], "Tuque is feminine, so elle and une. T’as-tu is tu as plus the question marker -tu."],
      ["Le sentier est pas mal long. Ça te dérange pas ?", "The trail’s pretty long. You don’t mind?", "Say not at all.",
       "Pas pantoute, j’adore marcher.", ["Un peu, je suis fatigué.", "A bit, I’m tired."], ["Pas encore, je viens d’arriver.", "Not yet, I just got here."], "Pantoute, from pas en tout, is familiar Québec for not at all. Pas mal long means pretty long."]
    ]],
    ["Gaspésie", "Sur la route 132", "The coast road is all yours.", [
      ["On prend-tu mon char ?", "Shall we take my car?", "Suggest taking theirs.",
       "On prend le tien, il est plus grand.", ["On prend le mien, j’ai fait le plein.", "Let’s take mine, I’ve filled up."], ["On y va à pied ?", "Shall we walk?"], "Char is everyday Québec speech for a car. Usito flags it as a criticized anglicism, so write voiture or auto. Le tien means yours."],
      ["On arrête-tu au dépanneur avant de partir ?", "Shall we stop at the corner shop before we go?", "Agree and say you need snacks.",
       "Oui, faut que j’achète quelque chose à grignoter.", ["Non, on a déjà tout ce qu’il faut.", "No, we already have everything we need."], ["Oui, mais juste pour mettre de l’essence.", "Yes, but just to get gas."], "On arrête-tu… ? uses -tu to ask a yes-or-no question. Faut que is il faut que with the il dropped, and it still takes the subjunctive in que j’achète."],
      ["Attache ta tuque, la route tourne pas mal !", "Brace yourself, the road’s pretty twisty!", "Say no problem, you’re in no hurry.",
       "C’est correct, on est pas pressés.", ["Tu peux ralentir un peu ?", "Can you slow down a bit?"], ["J’ai oublié ma tuque.", "I forgot my toque."], "Attache ta tuque literally means tie on your toque. Usito records it as a familiar way to say brace yourself. C’est correct means it’s fine."]
    ]],
    ["Cantons-de-l’Est", "Le tour du lac", "You’re off around the lake.", [
      ["Tu le loues pour combien de temps ?", "How long are you renting it for?", "Rent the bike for half a day.",
       "Pour une demi-journée.", ["Jusqu’à demain soir.", "Until tomorrow evening."], ["Pour une demi-heure.", "For half an hour."], "Une demi-journée is half a day. Une demi-heure would give you only thirty minutes. In a relaxed setting in Québec, staff often say tu."],
      ["La selle est-tu correcte ?", "Is the saddle OK?", "Ask to have it lowered.",
       "Tu pourrais la baisser un peu ?", ["Tu pourrais la remonter un peu ?", "Could you raise it a little?"], ["Oui, c’est parfait comme ça.", "Yes, it’s perfect like that."], "Correcte agrees with la selle, and la stands for it too. Pourrais keeps the request polite, even with tu."],
      ["T’es ici pour la fin de semaine ?", "Are you here for the weekend?", "Say until Sunday evening.",
       "Oui, jusqu’à dimanche soir.", ["Non, juste pour aujourd’hui.", "No, just for today."], ["Non, je suis ici pour le travail.", "No, I’m here for work."], "La fin de semaine is the usual Québec word for the weekend. The OQLF prefers it to week-end, which you’ll also hear."]
    ]]
  ];
  function mount(slot) {
    const now = new Date();
    const first = (Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()) / 86400000) % places.length;
    let city = first, step = 0, score = 0, missed = false, utterance;
    function make(tag, cls, text, fr) {
      const n = document.createElement(tag);
      n.className = "voy-" + cls;
      if (fr) n.lang = "fr-CA";
      if (text) n.textContent = text;
      return n;
    }
    function button(cls, text, fn, fr) {
      const b = make("button",cls,text,fr);
      b.type = "button";
      b.addEventListener("click",fn);
      return b;
    }
    function listen(parent, text, label) {
      if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
      const play = button("listen",label,()=>{
        try {
          const synth = window.speechSynthesis;
          const line = new SpeechSynthesisUtterance(text);
          const voice = window.Learn?.voiceFor?.("fr-CA",true);
          line.lang = voice?.lang || "fr-CA"; line.rate = .88;
          if (voice) line.voice = voice;
          line.onerror = e=>{
            if (utterance===line && !["interrupted","canceled"].includes(e.error)) play.textContent="Audio unavailable";
          };
          utterance=line; synth.cancel(); synth.speak(line);
        } catch { play.textContent="Audio unavailable"; }
      });
      parent.append(play);
    }
    function show(focus) {
      const [name,title,ending,rounds] = places[city];
      const panel = make("div","panel");
      const top = make("div","top");
      top.append(make("span","city",name,true),make("span","count",step===rounds.length ? "Complete" : "Reply "+(step+1)+" of "+rounds.length));
      const head = make("h3","title",title,true);
      panel.append(top,head);
      let destination=head;
      if (step===rounds.length) {
        const result = make("p","line",ending);
        const finale=make("div","finale"), review=make("div","review");
        const stamp=make("div","stamp",null,true);
        stamp.setAttribute("aria-hidden","true");
        const date=[now.getDate(),now.getMonth()+1,now.getFullYear()%100].map(n=>String(n).padStart(2,"0")).join(" · ");
        stamp.append(make("span","country","✦ Québec ✦"),make("strong","place",name,true),make("span","date",date));
        review.append(result,make("p","goal",score+" of "+rounds.length+" right on the first try."));
        finale.append(review,stamp);
        panel.append(finale);
        const replay=button("minor","Replay",()=>start(city));
        const next=(city+1)%places.length;
        const actions=make("div","row");
        actions.append(replay,button("primary","Next stop · "+places[next][0]+" →",()=>start(next)));
        panel.append(actions);
        destination=result;
      } else {
        const [line,meaning,goal,answer,a,b,note] = rounds[step];
        const prompt = make("p","line","« "+line+" »",true);
        const tools = make("div","row");
        const hint = make("p","gloss",meaning);
        hint.hidden=true;
        const translate=button("minor","Translate",()=>{
          hint.hidden=!hint.hidden;
          translate.textContent=hint.hidden?"Translate":"Hide English";
          translate.setAttribute("aria-expanded",String(!hint.hidden));
        });
        translate.setAttribute("aria-expanded","false");
        listen(tools,line,"▷ Listen");
        tools.append(translate);
        const choices = make("div","choices");
        const status = make("div","feedback");
        status.setAttribute("role","status");
        const actions = make("div","row");
        const options=[[answer],a,b];
        for(let i=2;i>0;i--){
          const j=Math.floor(Math.random()*(i+1));
          [options[i],options[j]]=[options[j],options[i]];
        }
        let solved=false;
        options.forEach(([reply,gloss],i)=>{
          const pick=button("choice",null,()=>{
            if (solved || pick.disabled) return;
            pick.disabled=true;
            if (reply!==answer) {
              missed=true;
              pick.classList.add("missed"); pick.firstElementChild.textContent="×";
              const english=make("span","meaning",gloss);
              english.lang="en";
              pick.children[1].append(english);
              status.replaceChildren(make("span","announce","You said “"+gloss+"” Try another reply."));
              return;
            }
            solved=true;
            const motion=window.BriefMotion;
            const before=motion && motion.measure(choices,".voy-choice:not([hidden])");
            if (!missed) score++;
            for(const other of [...choices.children]) if(other!==pick) other.hidden=true;
            pick.classList.add("right");
            pick.firstElementChild.textContent="✓";
            status.replaceChildren(make("strong","yes","Bien joué ! ",true),document.createTextNode(note));
            listen(actions,answer,"▷ Hear reply");
            const advance = button("primary",step===rounds.length-1?"See result →":"Continue →",()=>{
              step++; missed=false; show(true);
            });
            actions.append(advance);
            advance.focus({preventScroll:true});
            if (motion) {
              motion.settle(before);
              motion.enter(panel,".voy-feedback");
            }
          },true);
          pick.append(make("span","letter","ABC"[i]),make("span","reply",reply,true));
          choices.append(pick);
        });
        panel.append(prompt,tools,hint,make("p","goal",goal),choices,status,actions);
        destination=prompt;
      }
      slot.replaceChildren(panel);
      if(focus){
        destination.tabIndex=-1;
        destination.focus({preventScroll:true});
        if (panel.getBoundingClientRect().top<0) panel.scrollIntoView({block:"start"});
        if (window.BriefMotion) window.BriefMotion.enter(panel,".voy-line,.voy-choices,.voy-review");
      }
    }
    function start(index){city=index;step=score=0;missed=false;show(true);}
    show(false);
  }
  function init() {
    const slot=document.querySelector("#tile-french .fr-play");
    if (!slot) return false;
    if (!slot.hasChildNodes()) mount(slot);
    return true;
  }
  if (!init()) {
    const observer=new MutationObserver(()=>{ if(init())observer.disconnect(); });
    observer.observe(document.getElementById("tile-french") || document.documentElement,{childList:true,subtree:true});
  }
})();
