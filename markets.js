// Readings stay on their publishers' sites. Questions, explanations and the
// interactive bond and withdrawal examples work offline without a price feed.
(function (root) {
  "use strict";
  const readings=[
    {
      id:"statements", lesson:"u1-l1", title:"A profit without the cash", publisher:"SEC",
      source:"Beginners’ Guide to Financial Statements", url:"https://www.sec.gov/about/reports-publications/beginners-guide-financial-statements",
      question:"A company reports a profit in December but many of its sales are on credit. Which statement tracks the cash its operations actually generated that month?",
      options:["Balance sheet","Statement of cash flows","Income statement"], answer:1,
      why:"The income statement can include revenue before payment. The cash flow statement tracks cash during the period. A balance sheet shows the position on one date."
    },
    {
      id:"inflation", lesson:"u4-l1", title:"What can the money buy?", publisher:"St. Louis Fed",
      source:"Adjusting for Inflation",url:"https://www.stlouisfed.org/publications/page-one-economics/2023/01/03/adjusting-for-inflation",
      question:"Your income rises by the same percentage as the price of your basket of goods. What happens to the number of baskets you can buy?",
      options:["It stays the same","It rises","It falls"], answer:0,
      why:"The dollars and the cost of a basket grow by the same factor. Dividing one by the other cancels it. A price index lets you make this comparison over time."
    },
    {
      id:"index", lesson:"u2-l3", title:"When a fund trails its index", publisher:"SEC",
      source:"Investor Bulletin: Index Funds",url:"https://www.investor.gov/introduction-investing/general-resources/news-alerts/alerts-bulletins/investor-bulletins-26",
      question:"A fund holds every security in its benchmark in the correct proportions. What could still leave it a little behind the published return?",
      options:["A change in the index that the fund matches exactly","The number of investors alone","Fees and trading costs"], answer:2,
      why:"A benchmark is a calculation. A fund pays expenses to hold and trade its investments. Sampling just part of an index can introduce a separate difference."
    },
    {
      id:"bonds", lesson:"u4-l2", title:"The price of a fixed promise", publisher:"SEC",
      source:"Investor Bulletin: Fixed Income Investments — When Interest Rates Go Up, Prices of Fixed-Rate Bonds Fall",url:"https://www.investor.gov/introduction-investing/general-resources/news-alerts/alerts-bulletins/investor-bulletins-86",
      question:"An existing bond promises fixed payments. New bonds of comparable risk and maturity now pay more. Which adjustment makes the existing bond competitive?",
      options:["Its coupon automatically increases","Its market price falls","Its maturity changes"], answer:1,
      why:"Paying less today for the same future dollars raises the buyer’s yield. The issuer still owes the original payments."
    },
    {
      id:"curve", lesson:"u4-l3", title:"The shape of the yield curve", publisher:"St. Louis Fed",
      source:"Should We Fear the Inverted Yield Curve?",url:"https://www.stlouisfed.org/publications/page-one-economics/2019/11/29/should-we-fear-the-inverted-yield-curve",
      question:"The two-year Treasury yield exceeds the ten-year yield. What does this observation establish?",
      options:["The ten-year minus two-year spread is negative","Every maturity has a lower yield than the one before it","A recession has already started"], answer:0,
      why:"Subtracting the larger two-year yield gives a negative spread. Those two points tell you little about the rest of the curve. A historical correlation cannot establish cause or date a recession."
    }
  ];
  // One year left. The only remaining cash flow is principal plus one coupon.
  const price = rate => 103/(1+rate/100);
  // Two hypothetical years. Withdraw the same amount after each return.
  const balances = draw=>[
    Math.round((800-draw)*1.25-draw),
    Math.round((1250-draw)*.8-draw)
  ];
  if (typeof module!=="undefined") module.exports={readings,price,balances};
  if (!root) return;
  function add(parent,tag,text,cls) {
    const el=document.createElement(tag);
    if (cls) el.className=cls;
    if (text) el.textContent=text;
    parent.append(el);return el;
  }
  function sequence(host) {
    const figure=add(host,"figure","","mk-demo mk-sequence");
    add(figure,"figcaption","What changes when the loss comes first?");
    add(figure,"p","Start with $1,000. One year gains 25% and one loses 20%. Take the same amount out at each year’s end. Try setting it to zero.");
    const label=add(figure,"label","Yearly withdrawal");
    const slider=add(label,"input");
    slider.type="range"; slider.min=0; slider.max=300; slider.step=20; slider.value=100;
    const value=add(label,"strong");
    const rows=["Loss first","Gain first"].map(order=>{
      const row=add(figure,"div","","mk-balance");
      add(row,"span",order);
      const bar=add(row,"span");
      bar.setAttribute("aria-hidden","true");
      return {bar,amount:add(row,"strong")};
    });
    const result=add(figure,"output");
    function update() {
      const draw=Number(slider.value), amounts=balances(draw);
      value.textContent="$"+draw;
      slider.setAttribute("aria-valuetext",value.textContent);
      rows.forEach(({bar,amount},i)=>{
        bar.style.width=amounts[i]/10+"%";
        amount.textContent="$"+amounts[i];
      });
      result.textContent=draw ? "$"+(amounts[1]-amounts[0])+" less after an early loss" : "Both finish at $1,000";
    }
    slider.oninput=update;
    update();
  }
  function experiment(el) {
    const figure=add(el,"figure","","mk-demo");
    add(figure,"figcaption","One year left on a $100 bond");
    add(figure,"p","Assume one payment of $103 in a year, including the last $3 coupon. Ignore default, taxes and fees.");
    const label=add(figure,"label","Market yield");
    const rate=add(label,"input");
    rate.type="range";rate.min=0;rate.max=8;rate.step=.25;rate.value=3;
    const value=add(label,"strong");
    // Plot the same equation as the readout. The slider is the accessible control.
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 320 78");
    svg.setAttribute("aria-hidden","true");
    const point=rate=>[8+rate*38,7+(103-price(rate))*8.2];
    const line=Array.from({length:33},(_,i)=>point(i/4).join(",")).join(" ");
    svg.innerHTML='<path d="M8 32H312" stroke="currentColor" opacity=".4" stroke-dasharray="4 4"/>'+
      '<polyline fill="none" stroke="currentColor" stroke-width="2.5" points="'+line+'"/><circle r="5.5" fill="currentColor"/>';
    const dot=svg.lastElementChild;
    figure.append(svg);
    const result=add(figure,"output");
    function update() {
      value.textContent=Number(rate.value).toFixed(2)+"%";
      rate.setAttribute("aria-valuetext",value.textContent);
      const y=Number(rate.value), [xPos,yPos]=point(y);
      dot.setAttribute("cx",xPos);dot.setAttribute("cy",yPos);
      result.textContent="Today’s price  $"+price(y).toFixed(2);
      figure.querySelector(".mk-difference").textContent=y===3 ? "At face value" :
        "$"+Math.abs(price(y)-100).toFixed(2)+(y>3 ? " below" : " above")+" face value";
    }
    add(figure,"span","","mk-difference");
    rate.oninput=update;update();
    const more=add(figure,"details");
    add(more,"summary","How the price works");
    add(more,"small","The line shows price as the yield rises from 0% to 8%. The dashed line marks $100. Divide $103 by one plus the yield expressed as a decimal. The payment stays fixed. Other things equal, a longer maturity generally makes the price more sensitive to a change in yield.");
  }
  function done(store) {
    const result=new Set();
    for (const key of Object.keys(store)) {
      if (!root.DaySync?.isDayKey(key)) continue;
      const marks=store[key]?._markets;
      if (marks && typeof marks==="object" && !Array.isArray(marks)) {
        for (const r of readings) if (Object.hasOwn(marks,r.id) && marks[r.id]===true) result.add(r.id);
      }
    }
    return result;
  }
  function show(host,part,opts) {
    host.replaceChildren();
    const page=add(host,"div","","ln-page narrow mk-page");
    add(page,"a","‹  Learn","ln-back glass-chip").href="#learn";
    const title=add(page,"h2","Markets","page-title");
    title.tabIndex=-1;title.dataset.focus="";
    const progress=add(page,"p","","mk-progress");
    const completed=done(opts.getStore());
    const selected=readings.find(r=>r.id===part)||readings.find(r=>!completed.has(r.id))||readings[0];
    const nav=add(page,"nav","","mk-steps");nav.setAttribute("aria-label","Market readings");
    const links=new Map();
    readings.forEach((r,i)=>{
      const a=add(nav,"a",String(i+1));a.href="#learn/markets/"+r.id;
      if (r===selected) a.setAttribute("aria-current","step");
      links.set(r,a);
    });
    function paint() {
      progress.textContent=completed.size+" of "+readings.length+" questions solved";
      readings.forEach((r,i)=>{
        const a=links.get(r),ok=completed.has(r.id);
        a.replaceChildren();
        add(a,"span",ok?"✓":String(i+1));
        add(a,"span",r.title,"mk-topic");
        a.title=r.title;
        a.setAttribute("aria-label",(i+1)+". "+r.title+(ok?", solved":""));
      });
    }
    paint();
    const article=add(page,"article","","mk-article");
    add(article,"h3",selected.title);
    if (root.Vault) article.append(root.Vault.captureButton({subject:"Markets",source:selected.title,href:"#learn/markets/"+selected.id},article));
    add(article,"p","Read the source online or try the question here.","mk-intro");
    const source=add(article,"a",selected.publisher+"  ·  "+selected.source+" ↗","mk-source");
    source.href=selected.url;source.target="_blank";source.rel="noopener noreferrer";
    if (selected.id==="bonds") experiment(article);
    add(article,"p",selected.question);
    const choices=add(article,"div","","mk-options");
    choices.setAttribute("role","group");
    choices.setAttribute("aria-label","Choose an answer");
    const note=add(article,"p","","mk-note");note.setAttribute("role","status");
    const save=add(article,"button","Save progress","ln-btn primary");
    save.type="button";save.hidden=true;save.dataset.marketSave="";
    const next=add(article,"a","","ln-btn");next.hidden=true;
    article.dataset.lesson=selected.lesson;
    function advance() {
      const remaining=readings.find(r=>!completed.has(r.id));
      next.href=remaining ? "#learn/markets/"+remaining.id : "#learn";
      next.textContent=remaining ? "Next · "+remaining.title : "Back to Learn";
      next.hidden=false;
    }
    selected.options.forEach((s,i)=>{
      const btn=add(choices,"button",s);btn.type="button";
      btn.onclick=()=>{
        for(const b of choices.children)b.removeAttribute("aria-pressed");
        btn.setAttribute("aria-pressed","true");
        const ok=i===selected.answer;
        note.textContent=ok ? "Correct. "+selected.why : "Try again. The source above may help.";
        next.hidden=true;
        save.hidden=!ok||completed.has(selected.id);
        if (ok&&save.hidden) advance();
      };
    });
    save.onclick=()=>{
      if (!root.Writer?.isWriter()) {
        note.textContent=root.Writer?.blocked?.() || !root.Writer
          ? "Progress not saved. Allow device storage and try again."
          : "Choose Use here, then save again.";
        return;
      }
      const k=opts.today(),store=opts.getStore(),day=store[k] || (store[k]={});
      const saved=day._markets;
      if (!saved || typeof saved!=="object" || Array.isArray(saved)) day._markets={};
      day._markets[selected.id]=true;
      if (!opts.persist(k)||opts.unsaved()) {
        note.textContent="Progress not saved. Check device storage or choose Use here, then retry.";return;
      }
      completed.add(selected.id);paint();save.hidden=true;advance();
      note.textContent="Saved. "+selected.why;
      next.focus({preventScroll:true});
    };
  }
  root.MarketStudy={readings,done,show,sequence};
})(typeof window!=="undefined"?window:null);
