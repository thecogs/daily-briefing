// Carnet de voyage. Self-contained practice, independent of the daily French habit.
(function () {
  "use strict";
  // Each exchange has a prompt, its meaning, a small goal, the reply, two alternatives with English glosses and a usage note.
  const places = [
    ["Nice", "Une table au soleil", "Your table is waiting on the terrace.", [
      ["Bonjour, vous êtes combien ?", "Hello, how many of you are there?", "Ask for a table for two outside.",
       "Deux, en terrasse si possible.", ["Deux, à l’intérieur de préférence.", "Two, preferably indoors."], ["On attend encore deux amis.", "We’re still waiting for two friends."], "En terrasse means outside, at the café’s outdoor tables. À l’intérieur means inside."],
      ["Vous voulez boire quelque chose ?", "Would you like something to drink?", "Ask for a jug of tap water.",
       "Une carafe d’eau, s’il vous plaît.", ["Une bouteille d’eau gazeuse, merci.", "A bottle of sparkling water, thanks."], ["On va attendre un peu.", "We’ll wait a bit."], "Une carafe d’eau is the usual way to order tap water. Gazeuse means sparkling."],
      ["Vous avez choisi ?", "Have you decided?", "Say you need another minute.",
       "Pas encore, vous pouvez nous laisser une minute ?", ["Oui, on va prendre le plat du jour.", "Yes, we’ll have the daily special."], ["On voudrait l’addition, s’il vous plaît.", "We’d like the bill, please."], "Pas encore means “not yet.” L’addition is the bill, and le plat du jour is the daily special."]
    ]],
    ["Lyon", "Le dernier train", "You’re on the last train home.", [
      ["Vous allez où ?", "Where are you going?", "Book a one-way ticket to Paris.",
       "Un aller simple pour Paris, s’il vous plaît.", ["Un aller-retour pour Paris, merci.", "A round trip to Paris, please."], ["Je viens de Paris.", "I’m coming from Paris."], "Un aller simple gets you there. Un aller-retour brings you back too."],
      ["Ça vous va, avec un changement ?", "Is one transfer OK?", "Ask whether there’s a direct train.",
       "Il y a un train direct ?", ["J’ai combien de temps pour changer ?", "How long do I have to change trains?"], ["Je peux changer mon billet ?", "Can I change my ticket?"], "Un changement is a transfer. Changer de train and changer son billet are different requests."],
      ["Il part dans cinq minutes !", "It leaves in five minutes!", "Find out which track.",
       "Il part de quelle voie ?", ["Il arrive à quelle heure ?", "What time does it arrive?"], ["C’est quel numéro de voiture ?", "What’s the carriage number?"], "Look for voie on the departure board. Voiture is the carriage number printed on your ticket."]
    ]],
    ["Bordeaux", "Au marché", "Your picnic is packed.", [
      ["Elles sont pour quand, les pêches ?", "When are the peaches for?", "You want to eat them today.",
       "Pour aujourd’hui, bien mûres.", ["Pour la fin de la semaine.", "For the end of the week."], ["Plutôt fermes, pour dans trois jours.", "Fairly firm, for three days from now."], "Bien mûres means nice and ripe. Mûres agrees with the feminine plural pêches."],
      ["Je vous en mets combien ?", "How many shall I give you?", "Ask for four.",
       "J’en voudrais quatre, merci.", ["Un quart de kilo, merci.", "A quarter of a kilo, please."], ["J’en ai déjà quatre, merci.", "I already have four, thanks."], "En stands in for the peaches. J’en voudrais quatre means “I’d like four of them.”"],
      ["Il vous faut un sac ?", "Do you need a bag?", "You brought your own.",
       "Non merci, j’ai le mien.", ["Oui, un grand si possible.", "Yes, a large one if possible."], ["Je n’en ai pas, justement.", "As it happens, I don’t have one."], "Le mien means “mine.” The article matches the thing you own, here un sac."]
    ]],
    ["Paris", "Chez le bouquiniste", "You’ve found a novel for the journey.", [
      ["Vous cherchez un titre en particulier ?", "Are you looking for a particular title?", "Say you’re just browsing.",
       "Non, je regarde juste, merci.", ["Oui, le dernier roman de cet auteur.", "Yes, the latest novel by this author."], ["Je l’ai réservé hier.", "I reserved it yesterday."], "Je regarde juste is a friendly way to browse without asking for help."],
      ["Celui-ci vient de sortir.", "This one just came out.", "Ask whether it’s available in paperback.",
       "Il existe en poche ?", ["Vous l’avez en anglais ?", "Do you have it in English?"], ["Il est déjà épuisé ?", "Is it already sold out?"], "En poche means in the small paperback format. Épuisé means sold out or out of print."],
      ["Je vous le mets de côté ?", "Shall I put it aside for you?", "You’ll take it now.",
       "Non merci, je le prends tout de suite.", ["Oui, je repasse demain.", "Yes, I’ll come back tomorrow."], ["Je vais y réfléchir.", "I’ll think about it."], "Tout de suite means right away. Je vais y réfléchir buys you time to think."]
    ]],
    ["Marseille", "Rendez-vous au port", "Your friend knows exactly where to find you.", [
      ["T’es où ? Je te vois pas.", "Where are you? I can’t see you.", "You’re opposite the bakery.",
       "Je suis en face de la boulangerie.", ["Je suis derrière la boulangerie.", "I’m behind the bakery."], ["Je viens de quitter la boulangerie.", "I just left the bakery."], "En face de means across from. In casual speech, tu es often sounds like t’es."],
      ["Je suis à la mairie. Je vais par où ?", "I’m at city hall. Which way do I go?", "Have your friend take the first left.",
       "Prends la première à gauche.", ["Continue tout droit.", "Keep going straight."], ["Prends la deuxième à droite.", "Take the second right."], "La première is short for la première rue. À gauche is left, à droite is right."],
      ["Ah, je te vois ! On bouge ?", "Ah, I see you! Shall we get going?", "Suggest a walk along the water.",
       "Ça te dit de longer le port ?", ["On rentre directement ?", "Shall we head straight home?"], ["On reste ici un peu ?", "Shall we stay here a bit?"], "Ça te dit de… is a casual invitation. Longer means to walk or travel alongside something."]
    ]],
    ["Annecy", "À vélo", "You’re off around the lake.", [
      ["Vous le louez pour combien de temps ?", "How long are you renting it for?", "Rent the bike for half a day.",
       "Pour une demi-journée.", ["Jusqu’à demain soir.", "Until tomorrow evening."], ["Pour une demi-heure.", "For half an hour."], "Une demi-journée is half a day. Une demi-heure would only give you thirty minutes."],
      ["La selle est à la bonne hauteur ?", "Is the saddle at the right height?", "Ask to have it lowered.",
       "Vous pourriez la baisser un peu ?", ["Vous pourriez la remonter un peu ?", "Could you raise it a little?"], ["Oui, c’est parfait comme ça.", "Yes, it’s perfect like that."], "La refers to la selle. Pourriez makes the request more polite, and baisser means to lower."],
      ["Vous connaissez le coin ?", "Do you know the area?", "Ask where the bike path starts.",
       "Non, elle commence où, la piste cyclable ?", ["Oui, je viens souvent ici.", "Yes, I come here often."], ["Non, vous fermez à quelle heure ?", "No, what time do you close?"], "Le coin can mean the local area. In conversation, you’ll often hear the noun repeated after a pronoun."]
    ]],
    ["Strasbourg", "La boulangerie", "Breakfast is wrapped and ready.", [
      ["Une tradition, comme d’habitude ?", "A traditional baguette, as usual?", "Ask for one that’s lightly baked.",
       "Oui, pas trop cuite, s’il vous plaît.", ["Oui, bien cuite, merci.", "Yes, well baked, thanks."], ["Non, un pain de campagne.", "No, a country loaf."], "Pas trop cuite asks for a paler crust. Bien cuite gets you a darker, crustier loaf."],
      ["Et avec ça ?", "Anything else?", "Add two croissants.",
       "Je vais prendre deux croissants aussi.", ["Ce sera tout, merci.", "That’ll be all, thanks."], ["Il vous reste du pain aux noix ?", "Do you have any walnut bread left?"], "Je vais prendre… is a natural way to order. Ce sera tout closes the order."],
      ["Vous avez la monnaie ?", "Do you have the change?", "Ask if you can pay by card.",
       "Je peux régler par carte ?", ["Je n’ai qu’un billet de vingt.", "I only have a twenty."], ["Je vais payer en espèces.", "I’ll pay in cash."], "Régler means to settle the bill. Par carte means by card, en espèces means in cash."]
    ]]
  ];
  function mount(slot) {
    const now = new Date();
    const first = (Date.UTC(now.getFullYear(),now.getMonth(),now.getDate()) / 86400000) % places.length;
    let city = first, step = 0, score = 0, missed = false, utterance;
    function make(tag, cls, text, fr) {
      const n = document.createElement(tag);
      n.className = "voy-" + cls;
      if (fr) n.lang = "fr";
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
          line.lang = "fr-FR"; line.rate = .88;
          const voice = synth.getVoices().find(v=>v.localService && /^fr[-_]FR$/i.test(v.lang));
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
        stamp.append(make("span","country","✦ France ✦"),make("strong","place",name,true),make("span","date",date));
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
