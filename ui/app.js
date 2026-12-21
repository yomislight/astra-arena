// Astra Bot Arena — God View UI.
// Every number shown comes from /api/state; ✓ links open the original record.

const $ = (s) => document.querySelector(s);
const ET = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "America/New_York", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false,
});
const fmtTime = (ts) => (ts ? ET.format(new Date(ts)).replace(/\//g, "-") + " ET" : "—");
const fmtU = (n) => (n == null ? "—" : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " U");
const fmtPnl = (n) => (n == null ? "—" : (n >= 0 ? "+" : "") + n.toFixed(2));
const ACT = { no_trade: "不交易", open_long: "买入", close: "卖出", hold: "持有", unknown: "—" };

let STATE = null;
let selected = "legacy_astra";
const sim = { i: 0, playing: true, speed: 4, timer: null, shown: [], bots: {} };

// ---------- graph model ----------
const canvas = $("#graph");
const ctx = canvas.getContext("2d");
let W = 0, H = 0, DPR = 1;
const nodes = {};
const edges = [];
const particles = [];
const floaters = [];

// A shared vector vocabulary for the panels and the topology.
const icons = {
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  network: "M3 3h6v6H3zM15 15h6v6h-6zM3 15h6v6H3zM15 3h6v6h-6zM9 6h6M6 9v6M18 9v6M9 18h6",
  focus: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0",
  bars: "M3 21V10h5v11m1.5 0V3h5v18m1.5 0v-7h5v7M2 21h20",
  cursor: "M4 3l16 9-7 1 4 7-3 1-4-7-5 5z",
  motion: "M2 7h10m-7 5h6M2 17h10m2-5a4 4 0 1 0 8 0 4 4 0 1 0-8 0",
  expand: "M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6",
  shrink: "M9 3v6H3M15 3v6h6M21 15h-6v6M9 21v-6H3",
  pause: "M8 5h2v14H8zM15 5h2v14h-2z", play: "M6 4l13 8-13 8z",
  shield: "M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8.5 12l2.5 2.5 5-5",
  src_quote: "M3 19V4m0 15h18M6 14l5-6 4 4 6-8m-5 0h5v5",
  src_kline: "M5 5v4m0 8v3M3 9h4v8H3zM12 2v3m0 8v4M10 5h4v8h-4zM19 7v4m0 8v3m-2-11h4v8h-4z",
  src_cal: "M3 5h18v16H3zM3 10h18M8 3v4m8-4v4M7 14h2m3 0h2m-7 3h2",
  src_news: "M3 5h15v14a2 2 0 0 0 4 0V9h-4m2 12H5a2 2 0 0 1-2-2zM7 9h7m-7 4h7m-7 4h4",
  snap: "M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5",
  chip: "M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3",
  engine: "M3 8h18l-5-5M21 16H3l5 5",
  ledger: "M6 3h14v18H6a2 2 0 0 1 0-4h14M4 19V5q0-2 2-2m3 5h7m-7 4h5",
  block: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M6 6l12 12"
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
document.querySelectorAll("[data-icon]").forEach(el => el.innerHTML = icon(el.dataset.icon));
const paths = Object.fromEntries(Object.entries(icons).map(([key,path]) => [key, new Path2D(path)]));
const lime = "#c4fa69", green = "#56e3ac", red = "#ff7885";
const palette = [lime, "#70caff", "#c4a2ff", "#ffca75"];
const mono = getComputedStyle(document.body).getPropertyValue("--mono").trim();
const sans = getComputedStyle(document.body).fontFamily;

// Each row is a 12-bit scanline. The same silhouettes appear in every panel.
const faces = [
  [0x060,0x060,0x3fc,0x7fe,0xe07,0xe97,0xe07,0x7fe,0x3fc,0x198],
  [0x204,0x30c,0x1f8,0x3fc,0x7fe,0xc03,0xddb,0x7fe,0x294,0x492],
  [0x000,0x198,0x3fc,0x7fe,0x999,0x999,0xfff,0x3fc,0x168,0x264],
  [0x000,0x3fc,0x204,0xfff,0xe07,0xf6f,0xe07,0x7fe,0x198,0x3dc]
];
const portraits = faces.map(rows => {
  let d = "";
  rows.forEach((bits,y) => {
    for (let x=0; x<12; x++) if (bits & (1 << (11-x))) d += `M${x} ${y}h1v1h-1z`;
  });
  return { d, path: new Path2D(d) };
});
function avatar(n) {
  return `<svg class="avatar" viewBox="0 0 12 10" shape-rendering="crispEdges" aria-hidden="true"><path fill="${n.color}" d="${portraits[n.face].d}"/></svg>`;
}
const motion = $("#motion");
let animated = !matchMedia("(prefers-reduced-motion: reduce)").matches;
motion.setAttribute("aria-pressed", animated);
let hovered = null;
const bots = () => Object.values(nodes).filter(n => n.kind === "bot");
function addNode(id, opt) { nodes[id] = { id, glow: 0, ...opt }; }
function link(a, b, opt = {}) { edges.push({ a, b, heat: 0, ...opt }); }

function buildGraph(bots) {
  const sources = [["src_quote", "BINANCE 报价", "只读"], ["src_kline", "公共 5m K 线", "VWAP"], ["src_cal", "经济日历", "事件风险"], ["src_news", "新闻", "宏观"]];
  sources.forEach(([id, label, sub], k) => addNode(id, { kind: "src", label, sub, fx: 0.09, fy: 0.2 + k * 0.2 }));
  addNode("snap", { kind: "hub", label: "行情快照", sub: "SNAPSHOT", fx: 0.27, fy: 0.5 });
  const syms = ["SPY", "QQQ", "DIA", "IWM", "AAPL", "NVDA", "XOM", "JPM"];
  syms.forEach((s, k) => {
    const a = (k / syms.length) * Math.PI * 2 - Math.PI / 2;
    addNode("sym_" + s, { kind: "sym", label: s, orbit: { cx: 0.27, cy: 0.5, a, r: 0.13 } });
    link("snap", "sym_" + s, { faint: true });
  });
  addNode("brain63", { kind: "brain", label: "GPT-6.3 ASTRA", sub: "推理强度 · 中", fx: 0.52, fy: 0.07 });
  addNode("brain6", { kind: "brain", label: "GPT-6 ASTRA", sub: "旧版 · 9–10 月", fx: 0.34, fy: 0.07, old: true });
  bots.forEach((b, k) => {
    addNode(b.id, { kind: "bot", label: b.name_en, sub: b.name, face: k % faces.length, color: palette[k % palette.length], fx: 0.52, fy: 0.24 + k * 0.19, bot: b });
    link("snap", b.id);
    if (b.model === "gpt-6.3-astra") link("brain63", b.id, { dashed: true });
    if (b.model === "gpt-6-astra") link("brain6", b.id, { dashed: true });
    link(b.id, "risk");
  });
  sources.forEach(([id]) => link(id, "snap"));
  addNode("risk", { kind: "gate", label: "风控闸门", sub: "RISK GATE", fx: 0.74, fy: 0.5 });
  addNode("engine", { kind: "gate", label: "模拟撮合", sub: "PAPER ENGINE", fx: 0.86, fy: 0.36 });
  addNode("ledger", { kind: "gate", label: "账本", sub: "LEDGER", fx: 0.86, fy: 0.64 });
  addNode("block", { kind: "sink", label: "拦下 / 不交易", sub: "NO TRADE", fx: 0.74, fy: 0.84 });
  link("risk", "engine");
  link("engine", "ledger");
  link("risk", "block", { faint: true });
}

// Coordinates and routes only change on resize. Arc lengths keep pulses
// travelling smoothly even where a path turns a corner.
let scale = 1, left = 0, topInset = 0, elapsed = 0, lastFrame = 0;
const pending = [];
const later = (fn, ms) => pending.push({fn, at:elapsed+ms});
function clearEffects() {
  pending.length = particles.length = floaters.length = 0;
  Object.values(nodes).forEach(n => n.glow = 0);
  edges.forEach(e => e.heat = 0);
}
function fire(a,b,color="#fff",count=5,delay=0) {
  const edge = edges.find(e => e.a === a && e.b === b);
  if (!edge) return;
  later(() => {
    edge.heat = 1;
    edge.color = color;
    for (let k=0; k<count; k++) particles.push({edge, color, at:elapsed+k*62});
  },delay);
}
function glow(id,color) {
  if (nodes[id]) { nodes[id].glow = 1; nodes[id].glowColor = color || nodes[id].color || lime; }
}
function floatText(id,text,color) {
  const previous = floaters.find(f => f.id === id);
  const item = {id, text, color, at:elapsed};
  if (previous) Object.assign(previous,item);
  else floaters.push(item);
}

function place(n,x,y,w,h) {
  Object.assign(n,{x:Math.round(x*W),y:Math.round(y*H),w:Math.round(w),h:Math.round(h)});
}
function layout() {
  const list = bots();
  const spacing = .81 / Math.max(list.length,1);
  const cardH = Math.min(124, spacing*H-24);
  list.forEach((n,k) => place(n,.539,.147 + (k+.5)*spacing,Math.min(258,W*.235),cardH));
  ["src_quote","src_kline","src_cal","src_news"].forEach((id,k) =>
    place(nodes[id],.084,.248+k*.201,Math.min(146,W*.137),60));
  place(nodes.snap,.28,.55,102,102);
  for (const n of Object.values(nodes)) {
    if (!n.orbit) continue;
    const angle = n.orbit.a + Math.PI/8;
    const dy = Math.sin(angle);
    place(n,.28+Math.cos(angle)*.074,.55+Math.sign(dy)*(Math.abs(dy) > .7 ? .212 : .119),46,25);
  }
  place(nodes.brain6,.445,.066,Math.min(W*.175,183),53);
  place(nodes.brain63,.636,.066,Math.min(W*.175,183),53);
  place(nodes.risk,.776,.55,Math.min(W*.119,138),88);
  place(nodes.engine,.911,.349,Math.min(W*.14,148),84);
  place(nodes.ledger,.911,.751,Math.min(W*.14,148),84);
  place(nodes.block,.776,.906,Math.min(W*.14,152),64);
  edges.forEach(route);
}
function route(e) {
  const p=nodes[e.a], q=nodes[e.b];
  const a=p.x+p.w/2, b=q.x-q.w/2, u=p.y+p.h/2, v=q.y-q.h/2;
  let pts;
  if (q.kind === "sym") {
    pts=[[p.x,p.y],[q.x,q.y]];
  } else if (p.kind === "brain") {
    const lane = (.397 - (p.old ? .01 : 0))*W;
    const bus=H*(p.old ? .115 : .13);
    pts=[[p.x,u],[p.x,bus],[lane,bus],[lane,q.y-23],[b,q.y-23]];
  } else if (e.b === "engine") {
    pts=[[p.x,p.y-p.h/2],[p.x,q.y],[b,q.y]];
  } else if (e.b === "ledger" || e.b === "block") {
    pts=[[p.x,u],[q.x,v]];
  } else {
    const lane = W*(p.kind==="src" ? .171 : p.kind==="hub" ? .378 : .688);
    const y = p.y, yy = q.y;
    pts=[[a,y],[lane,y],[lane,yy],[b,yy]];
  }
  const points=[pts[0]];
  for (let i=1;i<pts.length-1;i++) {
    const [x,y]=pts[i], [ax,ay]=pts[i-1], [bx,by]=pts[i+1];
    const d1=Math.hypot(x-ax,y-ay),d2=Math.hypot(bx-x,by-y);
    const r=Math.min(12,d1/2,d2/2);
    if (!r) { points.push([x,y]); continue; }
    for (let j=0;j<=8;j++) {
      const s=(1-j/8)**2*r/d1,t=(j/8)**2*r/d2;
      points.push([x+s*(ax-x)+t*(bx-x),y+s*(ay-y)+t*(by-y)]);
    }
  }
  points.push(pts.at(-1));
  let len=0;
  e.path=new Path2D();
  e.path.moveTo(...points[0]);
  e.points=points.map(([x,y],i)=>{
    if (i) {
      len+=Math.hypot(x-points[i-1][0],y-points[i-1][1]);
      e.path.lineTo(x,y);
    }
    return {x,y,len};
  });
  e.length=len;
}
function resize() {
  const w=canvas.clientWidth, h=canvas.clientHeight;
  if (!w || !h) return;
  DPR=window.devicePixelRatio || 1;
  canvas.width=Math.round(w*DPR); canvas.height=Math.round(h*DPR);
  const minHeight=Math.max(725,bots().length*182);
  scale=Math.min(w/1000,h/minHeight,1.24);
  W=Math.min(1320,w/scale); H=Math.min(Math.max(970,minHeight),h/scale);
  left=(w-W*scale)/2; topInset=(h-H*scale)/2;
  ctx.setTransform(DPR*scale,0,0,DPR*scale,left*DPR,topInset*DPR);
  layout();
  paint();
}
function label(text,x,y,size,color,align="left",weight=500,width=500,family=mono) {
  ctx.fillStyle=color; ctx.font=weight+" "+size+"px "+family;
  ctx.textAlign=align; ctx.textBaseline="middle";
  ctx.fillText(text,x,y,width);
}
function box(x,y,w,h,bg,stroke,r=5) {
  ctx.beginPath(); ctx.roundRect(x+.5,y+.5,w-1,h-1,r);
  ctx.fillStyle=bg; ctx.fill();
  if (stroke) {ctx.strokeStyle=stroke; ctx.stroke();}
}
function circle(x,y,r,color) {
  ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);
  ctx.fillStyle=color;ctx.fill();
}
function glyph(name,x,y,size,color) {
  ctx.save(); ctx.translate(x-size/2,y-size/2); ctx.scale(size/24,size/24);
  ctx.lineWidth=1.65; ctx.lineJoin=ctx.lineCap="round"; ctx.strokeStyle=color;
  ctx.stroke(paths[name]);ctx.restore();
}
function drawBot(n) {
  const s=sim.bots[n.id], active=s?.active, sel=n.id===selected;
  const {w,h,color}=n, x=-w/2,y=-h/2, l=x+16, r=-l;
  const pnl=active ? change(n.bot,s) : null;
  const text=sel ? "#f6fcf0" : "#e0e4eb", dim="#98a2ae";
  box(x,y,w,h,sel?"#12190f":"#0d1014",sel?lime:hovered===n.id?"#a8b1bc":"#424953",7);
  if (sel) {
    ctx.strokeStyle=lime; ctx.lineWidth=2;
    for(const i of [-1,1]) for(const j of [-1,1]) {
      const a=i*(w/2+3),b=j*(h/2+3);
      ctx.beginPath();ctx.moveTo(a-12*i,b);ctx.lineTo(a,b);ctx.lineTo(a,b-12*j);ctx.stroke();
    }
    ctx.lineWidth=1;
  }
  ctx.save();ctx.translate(l,y+14);ctx.scale(3,3);ctx.fillStyle=color;
  ctx.fill(portraits[n.face].path);ctx.restore();
  label(n.sub,l+47,y+20,16,text,"left",600,w-148,sans);
  label(n.label,l+47,y+38,11,color,"left",600,w-140);
  const missed=s?.status==="MISSED";
  const status=missed?red:active?lime:dim;
  circle(r-48,y+24,3,status);
  label(missed?"漏跑":active?"运行中":"待命",r,y+25,12,status,"right",500,42,sans);
  const row=h*.552+y;
  if (active) {
    label(fmtU(s.equity),l,row,18,text,"left",600,w*.54);
    label(fmtPnl(pnl),r,row,15,pnl>0?green:pnl<0?red:dim,"right",600,w*.31);
  } else {
    label(n.bot.style || "等待开跑",l,row,13,"#b1b9c4","left",400,w-32,sans);
  }
  ctx.fillStyle=sel?"#334129":"#282d34";ctx.fillRect(l,-y-36,w-32,1);
  label(active?`决策 ${s.decisions}  成交 ${s.trades}`:n.bot.model || "不用 AI",l,-y-17,12,dim,"left",500,w*.48);
  label(active?s.statusText:"STANDBY",r,-y-17,12,missed?red:active?text:dim,"right",500,w*.36);
}
function drawHub(n) {
  const tau=2*Math.PI;
  for (const [r,stroke] of [[83,"#262d26"],[65,"#435038"],[51,"#99c95a"]]) {
    ctx.beginPath();ctx.arc(0,0,r,0,tau);
    if(r===51){ctx.fillStyle="#10170d";ctx.fill();}
    ctx.strokeStyle=stroke;ctx.stroke();
  }
  for(let i=0;i<72;i++){
    ctx.rotate(tau/72);
    ctx.fillStyle=i%6===0?"#95bb63":"#525f46";ctx.fillRect(-.65,58,1.3,i%6===0?7:3);
  }
  glyph("snap",0,-14,28,lime);
  label(n.label,0,11,15,"#f0f6e9","center",600,88,sans);
  label(n.sub,0,29,10,"#9fae92","center");
}
function drawNode(n) {
  const {w,h}=n,x=-w/2,y=-h/2;
  ctx.save();ctx.translate(n.x,n.y);
  if(n.glow>.025) {
    ctx.shadowBlur=15*n.glow;ctx.shadowColor=n.glowColor;
  }
  if(n.kind==="bot") drawBot(n);
  else if(n.kind==="hub") drawHub(n);
  else if(n.kind==="sym") {
    box(x,y,w,h,"#0a0d10",n.glow>.25?lime:"#343b43",3);
    label(n.label,0,1,12,n.glow>.25?lime:"#bdc7d2","center",600);
  } else {
    const brain=n.kind==="brain", src=n.kind==="src", sink=n.kind==="sink";
    box(x,y,w,h,"#0b0e11",n.glow>.25?n.glowColor:"#434a53");
    if(brain||src) {
      glyph(brain?"chip":n.id,x+22,0,21,brain?"#c2b4ec":"#c1cbd6");
      label(n.label,x+40,-8,brain?14:13.5,"#e5e9ef","left",600,w-47,brain?mono:sans);
      label(n.sub,x+40,12,12,"#99a4b1","left",400,w-48,sans);
    } else if(sink) {
      glyph("block",x+21,0,20,"#99a4b1");
      label(n.label,x+38,-8,13,"#ccd2db","left",500,w-45,sans);
      label(n.sub,x+38,12,11,"#939eaa");
    } else {
      glyph(n.id==="risk"?"shield":n.id,0,-19,23,n.id==="risk"?"#ffce7b":"#c4ced9");
      label(n.label,0,6,15,"#ebeff4","center",600,w-10,sans);
      label(n.sub,0,25,11,"#99a4b1","center");
    }
  }
  ctx.restore();
}
function paint() {
  ctx.clearRect(-left/scale,-topInset/scale,canvas.width/(DPR*scale),canvas.height/(DPR*scale));
  for(const e of edges) {
    ctx.setLineDash(e.dashed?[4,5]:[]);
    ctx.lineWidth=1;
    ctx.strokeStyle=e.dashed?"#666178":e.faint?"#343c45":"#555e68";
    ctx.stroke(e.path);
  }
  ctx.setLineDash([]);
  for(const e of edges) {
    if(e.heat>.02){
      ctx.globalAlpha=e.heat*.85; ctx.strokeStyle=e.color;
      ctx.stroke(e.path);ctx.globalAlpha=1;
    }
    if (!e.faint || e.b==="block") {
      for(const p of [e.points[0],e.points.at(-1)]) circle(p.x,p.y,3.3,"#b1bdc6");
    }
  }
  for(const pt of particles) {
    const distance=(elapsed-pt.at)/610*pt.edge.length;
    if(distance<0 || distance>=pt.edge.length) continue;
    const ps=pt.edge.points;
    const i=ps.findIndex(p=>p.len>distance);
    const a=ps[i-1],b=ps[i],t=(distance-a.len)/(b.len-a.len);
    ctx.shadowColor=pt.color;ctx.shadowBlur=8;
    circle(a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,2.35,pt.color);
    ctx.shadowBlur=0;
  }
  Object.values(nodes).forEach(drawNode);
  for(const f of floaters) {
    const n=nodes[f.id],t=(elapsed-f.at)/1450;
    ctx.globalAlpha=Math.min(1,Math.max(0,2-2*t));
    label(f.text,n.x,n.y-n.h/2-12-9*t,14,f.color,"center",600);
    ctx.globalAlpha=1;
  }
}
function draw(now) {
  const dt=Math.min(64,now-lastFrame);
  lastFrame=now;
  if (animated && (sim.playing || sim.done) && (pending.length || particles.length || floaters.length || edges.some(e=>e.heat>.01) || Object.values(nodes).some(n=>n.glow>.01))) {
    elapsed+=dt;
    for(let i=0;i<pending.length;) {
      if (pending[i].at<=elapsed) pending.splice(i,1)[0].fn();
      else i++;
    }
    for (const arr of [particles,floaters]) {
      const life=arr===particles?610:1450;
      for(let i=arr.length-1;i>=0;i--) if(elapsed-arr[i].at>=life) arr.splice(i,1);
    }
    for (const n of Object.values(nodes)) n.glow*=Math.exp(-dt/450);
    for (const e of edges) e.heat*=Math.exp(-dt/460);
    paint();
  }
  requestAnimationFrame(draw);
}
function hitTest(ev) {
  const x=(ev.offsetX-left)/scale,y=(ev.offsetY-topInset)/scale;
  return bots().find(n=>Math.abs(n.x-x)<n.w/2 && Math.abs(n.y-y)<n.h/2)?.id;
}
canvas.onpointermove=ev=>{
  const id=hitTest(ev);
  if (hovered!==id) {hovered=id;canvas.style.cursor=id?"pointer":"default";paint();}
};
canvas.onpointerleave=()=>{hovered=null;paint();};
canvas.onclick=ev=>{const id=hitTest(ev);if(id) selectBot(id);};
motion.onclick=()=>{
  animated=!animated; motion.setAttribute("aria-pressed",animated);
  clearEffects();paint();
};
function expandStage(expand) {
  $("main").classList.toggle("expanded",expand);
  const button=$("#expand");
  button.setAttribute("aria-pressed",expand);
  button.title=expand?"收起策略网络":"展开策略网络";
  button.setAttribute("aria-label",button.title);
  button.innerHTML=icon(expand?"shrink":"expand");
}
$("#expand").onclick=()=>expandStage(!$("main").classList.contains("expanded"));

// ---------- simulation of events ----------
function botState(id) {
  if (!sim.bots[id]) {
    const b = STATE.bots.find((x) => x.id === id) || {};
    sim.bots[id] = { active: false, equity: b.start_equity ?? null, decisions: 0, noTrade: 0, trades: 0, missed: 0, status: "", statusText: "", history: [], curve: [] };
  }
  return sim.bots[id];
}

function apply(e, animate = true) {
  animate = animate && animated;
  const s = botState(e.bot), color = (nodes[e.bot] && nodes[e.bot].color) || "#fff";
  s.active = true;
  s.history.unshift(e);
  if (e.type === "decision") {
    s.decisions++; if (e.action === "no_trade") s.noTrade++;
    s.status = "DECISION"; s.statusText = (ACT[e.action] || e.action || "—").toUpperCase() + (e.symbol ? " " + e.symbol : "");
    if (animate) {
      ["src_quote", "src_kline", "src_cal", "src_news"].forEach((id, k) => fire(id, "snap", "#cfd6e0", 3, k * 60));
      if (e.symbol && nodes["sym_" + e.symbol]) glow("sym_" + e.symbol);
      fire("snap", e.bot, color, 6, 350);
      const brain = nodes[e.bot].bot.model === "gpt-6-astra" ? "brain6" : "brain63";
      if (nodes[e.bot].bot.model) { fire(brain, e.bot, "#ffffff", 4, 500); glow(brain, "#ffffff"); }
      later(() => { glow(e.bot); fire(e.bot, "risk", color, 5); }, 900);
      later(() => { if (e.action === "no_trade") { fire("risk", "block", "#6c737f", 4); glow("block", "#6c737f"); } }, 1500);
    }
  } else if (e.type === "fill") {
    s.trades++;
    if (e.pnl != null) { if (s.equity != null) s.equity += e.pnl; s.curve.push({ ts: e.ts, equity: s.equity }); }
    s.status = "FILL"; s.statusText = [ACT[e.action] || e.action,e.symbol].filter(Boolean).join(" ");
    if (animate) {
      fire(e.bot, "risk", color, 6); later(() => fire("risk", "engine", color, 6), 500);
      later(() => { fire("engine", "ledger", color, 6); glow("ledger", color); }, 1000);
      glow(e.bot);
      if (e.pnl != null) floatText(e.bot, fmtPnl(e.pnl) + " U", e.pnl >= 0 ? green : red);
      else floatText(e.bot, "开仓 " + e.symbol, color);
    }
  } else if (e.type === "missed") {
    s.missed++; s.status = "MISSED"; s.statusText = "MISSED 漏跑";
    if (animate) { glow(e.bot, red); floatText(e.bot, "漏跑 · 不补造", red); }
  }
  if (!rebuilding) pushLog(e);
}

// ---------- event stream and inspector ----------
let rebuilding=false, filter="all";
const kind = {decision:"决策",fill:"成交",missed:"漏跑"};
const logLimit=60;
const events = () => STATE.mode==="live" ? STATE.events : STATE.replay_events;
const change = (b,s) => s.active && s.equity!=null ? s.equity-b.start_equity : null;
const tone = value => value>0?"up":value<0?"down":"";
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
}
function refLink(ref) {
  if (!ref?.file) return "";
  return `<button class="ref" data-file="${encodeURIComponent(ref.file)}" data-key="${encodeURIComponent(ref.key ?? "")}">✓ 出处</button>`;
}
function action(e) {
  return escapeHtml(e.type==="missed" ? "漏跑 · 不补造" : [ACT[e.action] || e.action,e.symbol].filter(Boolean).join(" "));
}
function reason(e,cls) {
  if (!e.text) return "";
  const text=escapeHtml(e.text);
  return `<details class="${cls}"><summary title="展开或收起原文">${text}</summary></details>`;
}
function pushLog(e,bulk=false) {
  if (filter!=="all" && e.type!==filter) return;
  const n=nodes[e.bot];
  const li=document.createElement("li");
  li.className=e.type;
  li.innerHTML=`<div class="meta">
    <button class="who" data-id="${escapeHtml(e.bot)}">${avatar(n)}${escapeHtml(n.sub)}</button>
    <time>${fmtTime(e.ts)}</time></div>
    <div class="event-line"><span class="event-type">${kind[e.type] || "事件"}</span>${action(e)}${refLink(e.ref)}</div>
    ${reason(e,"txt")}`;
  const list=$("#events"),offset=bulk?0:list.scrollTop;
  list.prepend(li);
  if (list.childElementCount>logLimit) list.lastElementChild.remove();
  $("#event-empty").hidden=true;
  if(offset>1 && !rebuilding) list.scrollTop=offset+li.offsetHeight;
}
function refreshLog() {
  const list=$("#events");
  list.replaceChildren();
  $("#event-empty").hidden=false;
  $("#event-empty").textContent=filter==="all"?"等待下一条事件":"暂无"+kind[filter]+"记录";
  if (STATE) {
    const entries=events(), recent=[];
    for(let i=sim.i-1;i>=0 && recent.length<logLimit;i--) {
      if(filter==="all" || entries[i].type===filter) recent.push(entries[i]);
    }
    recent.reverse().forEach(e=>pushLog(e,true));
  }
  list.scrollTop=0;
}
$(".filters").onclick=ev=>{
  const btn=ev.target.closest("[data-filter]");
  if (!btn) return;
  filter=btn.dataset.filter;
  document.querySelectorAll("[data-filter]").forEach(b=>b.setAttribute("aria-pressed",b===btn));
  refreshLog();
};
function selectBot(id) {
  if (!STATE || !nodes[id]?.bot) return;
  selected=id;
  if ($("main").classList.contains("expanded")) expandStage(false);
  renderSide();paint();
}
for(const selector of ["#events","#board"]) $(selector).onclick=ev=>{
  const item=ev.target.closest("[data-id]");
  if(item) selectBot(item.dataset.id);
};

function renderSide() {
  const b=STATE.bots.find(x=>x.id===selected);
  if (!b) return;
  const s=botState(selected), start=b.start_equity, pnl=change(b,s);
  const ledgerRef=b.ledger?.ref;
  const el=$("#inspector");
  const same=el.dataset.id===selected;
  const historyTop=same ? $(".history")?.scrollTop || 0 : 0;
  const opened=same ? Array.from(el.querySelectorAll(".row:has(details[open])"),r=>r.dataset.event) : [];
  const pos=same?el.scrollTop:0;
  el.dataset.id=selected;
  el.innerHTML=`
    <div class="identity">${avatar(nodes[b.id])}<div>
      <div class="insp-name">${escapeHtml(b.name)}<small>${escapeHtml(b.name_en)}</small></div>
      <div class="insp-sub">${escapeHtml(b.style)}</div>
    </div></div>
    <div class="tags"><span class="tag">${escapeHtml(b.model || "不用 AI")}</span>
      ${b.effort?`<span class="tag">推理 ${escapeHtml(b.effort)}</span>`:""}</div>
    ${s.active ? `
      <div class="sub-title">当前权益 ${ledgerRef?.file ? '<span class="ledger-label">完整账本</span>'+refLink(ledgerRef) : ""}</div>
      <div class="amount"><b class="big">${fmtU(s.equity).replace(" U","<small>U</small>")}</b></div>
      <div class="change pnl ${tone(pnl)}">${fmtPnl(pnl)} U
        <span>${start ? fmtPnl(100*pnl/start)+"%" : "—"}</span></div>
      <canvas id="spark" aria-label="按已实现盈亏记录绘制的权益曲线"></canvas>
    `:""}
    <div class="baseline">起始权益 <b>${fmtU(start)}</b></div>
    ${s.active ? `
      <div class="recent">最近动作</div>
      <div class="history">${s.history.slice(0,6).map((e,i)=>`
        <div class="row ${e.type}" data-event="${s.history.length-i}">
          <div class="event-line"><span class="event-type">${kind[e.type] || "事件"}</span>${action(e)}
            <time>${fmtTime(e.ts).slice(0,11)}</time>${refLink(e.ref)}</div>
          ${reason(e,"r-txt")}
        </div>`).join("")}</div>
    `:`<div class="standby">STANDBY · 待命<br>当前时间点还没有该策略的事件记录。</div>`}`;
  if(s.active){
    el.querySelectorAll(".row").forEach(r=>{
      if(opened.includes(r.dataset.event) && r.querySelector("details")) r.querySelector("details").open=true;
    });
    $(".history").scrollTop=historyTop;
    drawSpark();
  }
  el.scrollTop=pos;
  renderBoard();
}
function drawSpark() {
  const c=$("#spark");
  if(!c || !c.clientWidth) return;
  const b=nodes[selected].bot, s=botState(selected);
  if(s.equity==null) return;
  const d=window.devicePixelRatio||1, w=c.clientWidth, h=c.clientHeight;
  c.width=w*d; c.height=h*d;
  const g=c.getContext("2d");
  g.scale(d,d);
  const values=[b.start_equity,...s.curve.map(p=>p.equity)];
  if(values.length===1) values.push(s.equity);
  const min=Math.min(...values),max=Math.max(...values);
  const color=s.equity>b.start_equity?green:s.equity<b.start_equity?red:"#a4aeb9";
  const y=v=>max===min?h/2:9+(h-18)*(max-v)/(max-min);
  const x=i=>3+i*(w-12)/(values.length-1);
  for(let i=1;i<6;i++) {
    g.fillStyle="#1d2227";g.fillRect(Math.round(i*w/6),0,1,h);
  }
  g.strokeStyle="#636c75"; g.setLineDash([4,4]);
  g.beginPath();g.moveTo(0,y(b.start_equity));g.lineTo(w,y(b.start_equity));g.stroke();
  g.setLineDash([]);g.beginPath();
  values.forEach((v,i)=>g.lineTo(x(i),y(v)));
  g.lineWidth=2;g.lineJoin="round";g.strokeStyle=color;g.stroke();
  const end=x(values.length-1);
  g.lineTo(end,h);g.lineTo(3,h);g.closePath();
  const grad=g.createLinearGradient(0,0,0,h);
  grad.addColorStop(0,color+"38");grad.addColorStop(1,color+"00");
  g.fillStyle=grad; g.fill();
  for(const r of [7,3.2]) {
    g.fillStyle=r===7?color+"33":color;
    g.beginPath();g.arc(end,y(s.equity),r,0,Math.PI*2);g.fill();
  }
}
function renderBoard() {
  const ranked=STATE.bots.map(b=>{
    const s=botState(b.id);
    return {b,s,pnl:change(b,s)};
  }).sort((a,b)=>Number(b.s.active)-Number(a.s.active)||b.pnl-a.pnl);
  $("#board tbody").innerHTML=ranked.map(({b,s,pnl})=>{
    const nt=s.decisions?Math.round(s.noTrade/s.decisions*100)+"%":"—";
    return `<tr data-id="${escapeHtml(b.id)}" class="${b.id===selected?"sel":""}">
      <td><button class="board-name" aria-pressed="${b.id===selected}">${avatar(nodes[b.id])}${escapeHtml(b.name)}</button></td>
      <td class="${s.active?"":"muted"}">${s.active?s.equity?.toFixed(2) ?? "—":"待命"}</td>
      <td class="pnl ${tone(pnl)}">${fmtPnl(pnl)}</td>
      <td>${s.active?s.trades:"—"}</td><td>${nt}</td></tr>`;
  }).join("");
}

function renderHeader() {
  const active = Object.values(sim.bots).filter((s) => s.active);
  const total = STATE.bots.reduce((sum, b) => sum + (botState(b.id).active ? botState(b.id).equity : 0), 0);
  $("#m-equity").textContent = active.length && active.every(s=>s.equity!=null) ? fmtU(total) : "—";
  $("#m-bots").textContent = `${active.length} / ${STATE.bots.length}`;
  $("#m-decisions").textContent = active.reduce((n, s) => n + s.decisions, 0);
  $("#m-trades").textContent = active.reduce((n, s) => n + s.trades, 0);
  $("#m-spend").textContent = STATE.spend?.usd == null ? "—" : "$" + STATE.spend.usd.toFixed(2);
  const total2 = events().length;
  $("#progress").textContent = `${sim.i} / ${total2}`;
  const range=$("#scrub");
  range.max=total2;
  range.value=sim.i;
  range.disabled=!total2;
  range.style.setProperty("--fill", (total2 ? sim.i/total2*100 : 0)+"%");
  const last = sim.lastTs;
  if (STATE.mode === "live" && STATE.heartbeat && STATE.heartbeat.started_at) {
    const sec = Math.max(0, (Date.now() - new Date(STATE.heartbeat.started_at)) / 1000);
    const hh = String(Math.floor(sec / 3600)).padStart(2, "0"), mm = String(Math.floor(sec / 60) % 60).padStart(2, "0"), ss = String(Math.floor(sec) % 60).padStart(2, "0");
    $("#clock-label").textContent = "UPTIME";
    $("#clock").textContent = `${hh}:${mm}:${ss} / 24:00:00`;
  } else {
    $("#clock").textContent = last ? fmtTime(last) : "—";
  }
}

// ---------- replay control ----------
function updatePlay() {
  const play=$("#play");
  play.disabled=!STATE || !events().length;
  play.innerHTML=icon(sim.playing?"pause":"play");
  play.title=sim.done?"重新回放":sim.playing?"暂停回放":"继续回放";
  play.setAttribute("aria-label",play.title);
}
function step() {
  const e=events()[sim.i++];
  sim.lastTs=e.ts;
  apply(e);
  if(sim.i===events().length) {
    sim.done=true;sim.playing=false;stopTimer();updatePlay();
  }
  if(e.bot===selected || sim.done) renderSide();
  else renderBoard();
  renderHeader();paint();
}
function stopTimer() { clearInterval(sim.timer); sim.timer=null; }
function startTimer() {
  stopTimer();
  if(sim.playing && !sim.done) sim.timer=setInterval(step,2400/sim.speed);
}
function seek(target) {
  stopTimer();clearEffects();
  sim.i=0;sim.bots={};sim.lastTs=null;
  const ev=events();
  rebuilding=true;
  while(sim.i<target && sim.i<ev.length){
    const e=ev[sim.i++];
    sim.lastTs=e.ts;
    apply(e,false);
  }
  rebuilding=false;
  sim.done=sim.i>=ev.length;
  if(sim.done) sim.playing=false;
  refreshLog();renderSide();renderHeader();paint();updatePlay();startTimer();
}
$("#play").onclick=()=>{
  sim.playing=!sim.playing;
  if(sim.done) seek(0);
  else {updatePlay();startTimer();}
};
document.querySelectorAll(".speed").forEach(b=>b.onclick=()=>{
  document.querySelectorAll(".speed").forEach(x=>x.setAttribute("aria-pressed",x===b));
  sim.speed=Number(b.dataset.speed);
  if(STATE && STATE.mode!=="live") startTimer();
});
$("#scrub").oninput=ev=>seek(Number(ev.target.value));

// ---------- source modal ----------
let sourceRequest, returnFocus;
document.addEventListener("click",async ev=>{
  const el=ev.target.closest(".ref");
  if(!el) return;
  const file=decodeURIComponent(el.dataset.file),key=decodeURIComponent(el.dataset.key);
  returnFocus=el;
  $("#modal-file").textContent=file+(key?"  →  "+key:"");
  $("#modal-body").textContent="读取中…";$("#modal").hidden=false;
  $("#modal-close").focus();
  sourceRequest?.abort();
  const request=sourceRequest=new AbortController();
  try {
    const r=await fetch(`/api/source?file=${encodeURIComponent(file)}&key=${encodeURIComponent(key)}`,{signal:request.signal});
    const j=await r.json();
    if(!request.signal.aborted) $("#modal-body").textContent=j.content ?? j.error ?? "记录为空";
  } catch {
    if(!request.signal.aborted) $("#modal-body").textContent="无法读取原始记录，请检查本地服务。";
  }
});
function closeModal() {
  sourceRequest?.abort();
  $("#modal").hidden=true;
  returnFocus?.focus({preventScroll:true});
}
$("#modal-close").onclick=closeModal;
$("#modal").onclick=ev=>{if(ev.target.id==="modal") closeModal();};
document.addEventListener("keydown",ev=>{
  if(!$("#modal").hidden){
    if(ev.key==="Escape") closeModal();
    if(ev.key==="Tab") {ev.preventDefault();$("#modal-close").focus();}
  } else if(ev.key==="Escape" && $("main").classList.contains("expanded")) expandStage(false);
});

// ---------- live mode ----------
async function readState() {
  if(location.protocol==="file:") throw new Error("本地服务未连接");
  const r=await fetch("/api/state",{cache:"no-store"});
  if(!r.ok) throw new Error("状态不可用");
  return r.json();
}
async function pollLive() {
  try {
    const data=await readState();
    const fresh=data.events.slice(sim.i);
    STATE=data;
    fresh.forEach(e=>{sim.i++;sim.lastTs=e.ts;apply(e);});
    if(fresh.length) {renderSide();paint();}
    renderHeader();
    $("#live-status").textContent="实时事件流";
  } catch {
    $("#live-status").textContent="连接中断 · 显示上次记录，正在重试";
  } finally {
    setTimeout(pollLive,5000);
  }
}
async function boot() {
  $("#retry").disabled=true;
  try {
    STATE=await readState();
  } catch {
    $("#mode").textContent="未连接";
    $("#event-empty").textContent="等待读取本地事件";
    $("#notice span").textContent="请通过本机服务打开页面，读取 /api/state";
    $("#notice").hidden=false;
    $("#retry").disabled=false;
    return;
  }
  $("#notice").hidden=true;
  if(!STATE.bots.some(b=>b.id===selected)) selected=STATE.bots[0]?.id;
  buildGraph(STATE.bots);
  resize();
  new ResizeObserver(()=>{resize();drawSpark();}).observe(canvas);
  window.addEventListener("resize",()=>{resize();drawSpark();});
  requestAnimationFrame(draw);
  if(STATE.mode==="live") {
    document.body.classList.add("live");
    $("#mode").textContent="LIVE 实时";
    $("#clock-label").textContent="美东时间 ET";
    rebuilding=true;
    STATE.events.forEach(e=>{sim.i++;sim.lastTs=e.ts;apply(e,false);});
    rebuilding=false;
    refreshLog();
    renderSide();renderHeader();paint();
    setTimeout(pollLive,5000);
    setInterval(renderHeader,1000);
  } else {
    $("#mode").textContent="REPLAY 回放";
    $("#clock-label").textContent="旧版回放 · 9–10 月";
    seek(0);
  }
}
$("#retry").onclick=boot;
boot();
