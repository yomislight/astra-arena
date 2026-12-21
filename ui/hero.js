// Home showcase: the factor network drawn as a constellation, one market at a time.
//   outer arcs  = data sources          ring of stars = factors (what the AI looks at)
//   inner nodes = traders (bots)        core          = GPT-6.3 Astra
// Particles carry data inward: source -> factor -> the trader that reads it -> the AI.
// Every number on the page comes from /api/state; a trader with no record says 待命.
"use strict";
const {esc, money} = Arena;
const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
let MK = params.get("m") === "us" ? "us" : "crypto";
let S, L = null, spot = null, spotAuto = 0, hoverF = null, hoverBot = null, parts = [], corePulse = 0;

const CX = 1265, CY = 566, R = {core: 66, bot: 160, pend: 228, fac: 288, src: 428};
const SRC_TXT = {
  c1: "幣安現貨報價", c2: "5 分鐘 K 線", c3: "合約數據", c4: "鏈上 · 情緒",
  s1: "即時報價", s2: "5 分鐘 K 線", s3: "經濟日曆", s4: "新聞", s5: "利率 · 美元 · 原油", s6: "持倉申報",
};
const SRC_COL = {c1: "#3fd6c6", s1: "#3fd6c6", c2: "#5ab8ff", s2: "#5ab8ff", c3: "#ff9f5a", c4: "#ff7ac6", s6: "#ff7ac6", s3: "#f5c26b", s5: "#9d8bff", s4: "#8a91a0"};
const SRC_ORDER = ["c1", "s1", "c2", "s2", "c3", "c4", "s6", "s3", "s5", "s4"];
const VIOLET = "#8b7bff";

const pol = (r, a) => ({x: CX + r * Math.cos(a), y: CY + r * Math.sin(a)});
const srcOf = f => typeof f.source === "object" ? f.source[MK] : f.source;
const nameOf = b => RaceModel.nameOf(b);
const isBench = b => !!b.rules?.benchmark || (!Object.keys(b.factors || {}).length && !b.replay_only);

// ---------- layout for the current market ----------
function layout() {
  const F = (S.factors?.factors || []).filter(f => (f.markets || []).includes(MK));
  const groups = SRC_ORDER.map(id => ({id, fs: F.filter(f => srcOf(f) === id)})).filter(g => g.fs.length);
  const n = F.length, gap = 0.17, step = (Math.PI * 2 - groups.length * gap) / n;
  let a = -Math.PI / 2 + gap / 2;
  const facs = [], srcs = [];
  for (const g of groups) {
    const a0 = a;
    for (const f of g.fs) { facs.push({f, a: a + step / 2, col: SRC_COL[g.id] || "#8a91a0", src: g.id, off: f.data === false}); a += step; }
    srcs.push({id: g.id, a0: a0 + step * .08, a1: a - step * .08, col: SRC_COL[g.id] || "#8a91a0", off: g.fs.every(f => f.data === false)});
    a += gap;
  }
  const FA = Object.fromEntries(facs.map(o => [o.f.id, o]));
  const bots = (S.bots || []).filter(b => b.market === MK);
  // Traders sit inside the ring, spread evenly; the first one starts upper right.
  const bn = bots.map((b, i) => ({b, a: -Math.PI / 2 + Math.PI / bots.length + i * Math.PI * 2 / bots.length, bench: isBench(b)}));
  bn.forEach(o => Object.assign(o, pol(R.bot, o.a)));
  // Strategies still to come: small hollow nodes near the factors they would use.
  const pend = (S.factors?.pending || []).filter(p => p.market === MK).map(p => {
    const as = (p.factors || []).map(id => FA[id]?.a).filter(v => v != null);
    const a = as.length ? Math.atan2(as.reduce((s, v) => s + Math.sin(v), 0), as.reduce((s, v) => s + Math.cos(v), 0)) : 0;
    return {p, a};
  }).sort((x, z) => x.a - z.a);
  for (let k = 0; k < 40; k++) for (let i = 0; i < pend.length; i++) {           // push apart
    const j = (i + 1) % pend.length; if (i === j) break;
    let d = pend[j].a - pend[i].a; if (j === 0) d += Math.PI * 2;
    if (d < 0.3) { pend[i].a -= (0.3 - d) / 2; pend[j].a += (0.3 - d) / 2; }
  }
  pend.forEach(o => Object.assign(o, pol(R.pend, o.a)));
  facs.forEach(o => Object.assign(o, pol(R.fac, o.a)));
  const vetoBy = {};
  for (const b of bots) for (const v of b.vetoes || []) (vetoBy[v] ||= []).push(b);
  L = {F, facs, FA, srcs, bn, pend, vetoBy, bots};
  parts = [];
  spot = null; spotAuto = 0;
}

// ---------- left panel ----------
function side() {
  $("#mk").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.m === MK));
  $("#lead").textContent = "外圈是數據來源，星點是因子：AI 看的每一種數字。中間是交易員和 GPT-6.3。同一批因子，配上不同的規則，就是性格不同的交易員。";
  const off = L.F.filter(f => f.data === false).length;
  $("#kpi").innerHTML = `<div><b>${L.F.length}</b>個因子${off ? `（${off} 個待接）` : ""}</div><div><b>${L.bots.length}</b>個交易員</div><div><b>${L.pend.length}</b>個策略待上線</div>`;
  const vetoTxt = b => (b.vetoes || []).map(id => L.FA[id]?.f.veto_label || L.FA[id]?.f.name).filter(Boolean).join("、");
  $("#bots").innerHTML = L.bots.map(b => {
    const eq = RaceModel.equity(b), start = RaceModel.startOf(b);
    const st = eq == null ? "待命" : `<span class="${eq > start ? "g" : eq < start ? "r" : ""}">${money(eq)} U</span>`;
    const fs = Object.keys(b.factors || {}).map(id => L.FA[id]?.f.name).filter(Boolean);
    const more = isBench(b) ? "不看任何因子：開賽買了就不動，用來對照" : `看：${fs.join("、")}${vetoTxt(b) ? `　不買：${vetoTxt(b)}` : ""}`;
    return `<div class="bot" data-b="${b.id}" style="--c:${b.color}"><span class="dot" style="background:${b.color};width:14px;height:14px;box-shadow:0 0 12px ${b.color}"></span>
      <div><b>${esc(nameOf(b))}</b> <small class="tg">${esc(b.card?.tagline || "")}</small><small class="more" hidden style="color:#d5d8e2;margin-top:4px">${esc(more)}</small></div><span class="st">${st}</span></div>`;
  }).join("");
  $("#bots").querySelectorAll(".bot").forEach(el => {
    el.onmouseenter = () => { hoverBot = el.dataset.b; };
    el.onmouseleave = () => { hoverBot = null; };
    el.onclick = () => go(`/card.html?bot=${encodeURIComponent(el.dataset.b)}`);
  });
  const race = S.race;
  $("#foot-l").textContent = MK === "us" ? "美股場還沒開跑 · 舊版 Astra 是 9–10 月真實跑過的紀錄"
    : race?.status === "running" ? "加密貨幣場比賽進行中" : race?.status === "finished" ? "加密貨幣場上一場已結束" : "加密貨幣場待命 · 還沒開跑就不顯示成績";
}
function markRow(id) {
  document.querySelectorAll("#bots .bot").forEach(el => {
    const on = el.dataset.b === id; el.classList.toggle("on", on); el.querySelector(".more").hidden = !on;
  });
}

// ---------- canvas ----------
const cv = $("#sky"), x = cv.getContext("2d");
const stars = Array.from({length: 260}, () => ({x: Math.random() * 1920, y: Math.random() * 1080, r: Math.random() * 1.3 + .2, p: Math.random() * 6.28}));
function fit() {
  const k = document.getElementById("stage").getBoundingClientRect().width / 1920;
  const d = Math.min(2, Math.max(1, devicePixelRatio * k));
  cv.width = 1920 * d; cv.height = 1080 * d; x.setTransform(d, 0, 0, d, 0, 0);
}
const FONT = '"Helvetica Neue","PingFang TC",sans-serif';
const qc = (p, q, pull = .38) => ({x: p.x + (CX - p.x) * pull, y: p.y + (CY - p.y) * pull});
const bez = (p, c, q, t) => ({x: (1 - t) ** 2 * p.x + 2 * (1 - t) * t * c.x + t * t * q.x, y: (1 - t) ** 2 * p.y + 2 * (1 - t) * t * c.y + t * t * q.y});
const alpha = (hex, a) => hex + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, "0");

function focus() {            // which trader is in the spotlight (hover wins over the auto tour)
  return hoverBot || spot;
}
function edgeAlpha(bId, fId) {
  const f = focus();
  if (hoverF) return hoverF === fId ? 1 : .06;
  if (!f) return .4;
  return f === bId ? .95 : .05;
}

function draw(t) {
  x.clearRect(0, 0, 1920, 1080);
  // stars
  for (const s of stars) { x.fillStyle = `rgba(200,205,255,${.15 + .35 * (0.5 + 0.5 * Math.sin(t / 900 + s.p))})`; x.fillRect(s.x, s.y, s.r, s.r); }
  // glow behind the core
  const g = x.createRadialGradient(CX, CY, 0, CX, CY, 360);
  g.addColorStop(0, "rgba(139,123,255,.20)"); g.addColorStop(1, "rgba(139,123,255,0)");
  x.fillStyle = g; x.beginPath(); x.arc(CX, CY, 360, 0, 7); x.fill();
  // orbit rings
  x.save(); x.lineWidth = 1;
  for (const [r, d, sp] of [[R.bot, [2, 8], 1], [R.pend, [1, 10], -1], [R.fac, [3, 12], .6], [R.src - 18, [1, 6], -.4]]) {
    x.setLineDash(d); x.lineDashOffset = t / 60 * sp; x.strokeStyle = "rgba(139,123,255,.13)";
    x.beginPath(); x.arc(CX, CY, r, 0, 7); x.stroke();
  }
  x.restore();
  const f = focus(), fb = f && L.bots.find(b => b.id === f);

  // source arcs and labels
  for (const s of L.srcs) {
    x.save(); x.lineCap = "round";
    x.strokeStyle = alpha(s.col, s.off ? .25 : .85); x.lineWidth = 4; if (s.off) x.setLineDash([4, 7]);
    x.shadowColor = s.col; x.shadowBlur = s.off ? 0 : 14;
    x.beginPath(); x.arc(CX, CY, R.src, s.a0, s.a1); x.stroke(); x.restore();
    const am = (s.a0 + s.a1) / 2, p = pol(R.src + 22, am), c = Math.cos(am);
    x.font = `700 16px ${FONT}`; x.fillStyle = alpha(s.col, s.off ? .45 : 1);
    x.textAlign = c > .25 ? "left" : c < -.25 ? "right" : "center"; x.textBaseline = "middle";
    x.fillText(SRC_TXT[s.id] || s.id, p.x, p.y + (Math.abs(c) <= .25 ? (Math.sin(am) < 0 ? -6 : 8) : 0));
  }
  // source -> factor spokes
  for (const o of L.facs) {
    const p = pol(R.src - 6, o.a);
    x.strokeStyle = alpha(o.col, o.off ? .08 : .22); x.lineWidth = 1;
    x.beginPath(); x.moveTo(p.x, p.y); x.lineTo(o.x, o.y); x.stroke();
  }
  // pending strategies (faint)
  for (const o of L.pend) for (const id of o.p.factors || []) {
    const q = L.FA[id]; if (!q) continue;
    x.strokeStyle = `rgba(138,145,160,${hoverF || f ? .03 : .08})`; x.setLineDash([2, 5]); x.lineWidth = 1;
    x.beginPath(); x.moveTo(o.x, o.y); x.lineTo(q.x, q.y); x.stroke(); x.setLineDash([]);
  }
  // factor -> trader edges
  for (const o of L.bn) {
    for (const [id, w] of Object.entries(o.b.factors || {})) {
      const q = L.FA[id]; if (!q) continue;
      const a = edgeAlpha(o.b.id, id), c = qc(q, o);
      x.strokeStyle = alpha(o.b.color, a * .9); x.lineWidth = 1 + w * 9;
      if (a > .5) { x.shadowColor = o.b.color; x.shadowBlur = 12; }
      x.beginPath(); x.moveTo(q.x, q.y); x.quadraticCurveTo(c.x, c.y, o.x, o.y); x.stroke(); x.shadowBlur = 0;
    }
    for (const id of o.b.vetoes || []) {
      const q = L.FA[id]; if (!q) continue;
      const a = edgeAlpha(o.b.id, id), c = qc(q, o);
      x.strokeStyle = `rgba(255,95,109,${a * .7})`; x.lineWidth = 1.4; x.setLineDash([5, 6]);
      x.beginPath(); x.moveTo(q.x, q.y); x.quadraticCurveTo(c.x, c.y, o.x, o.y); x.stroke(); x.setLineDash([]);
    }
    // trader -> AI (the benchmark does not ask the AI)
    if (!o.bench) {
      const a = !f ? .5 : f === o.b.id ? 1 : .1;
      x.strokeStyle = alpha(o.b.color, a * .8); x.lineWidth = 3;
      x.beginPath(); x.moveTo(o.x, o.y); x.lineTo(CX + (o.x - CX) * .42, CY + (o.y - CY) * .42); x.stroke();
    }
  }
  // particles
  for (const p of parts) {
    const pos = p.at(p.t);
    x.fillStyle = alpha(p.col, p.a); x.shadowColor = p.col; x.shadowBlur = 10;
    x.beginPath(); x.arc(pos.x, pos.y, p.r, 0, 7); x.fill();
  }
  x.shadowBlur = 0;
  // pending nodes
  for (const o of L.pend) {
    x.strokeStyle = "rgba(160,166,184,.5)"; x.setLineDash([2, 3]); x.lineWidth = 1.2;
    x.beginPath(); x.arc(o.x, o.y, 7, 0, 7); x.stroke(); x.setLineDash([]);
  }
  // factor stars and labels
  const fUsedBy = id => L.bots.filter(b => (b.factors || {})[id] != null || (b.vetoes || []).includes(id));
  for (const o of L.facs) {
    const users = fUsedBy(o.f.id), lit = hoverF ? hoverF === o.f.id : fb ? users.includes(fb) : true;
    const dim = (hoverF || fb) && !lit;
    const r = o.off ? 5 : users.length ? 7 : 5;
    if (o.off) { x.strokeStyle = "rgba(138,145,160,.55)"; x.setLineDash([2, 3]); x.lineWidth = 1.3; x.beginPath(); x.arc(o.x, o.y, r, 0, 7); x.stroke(); x.setLineDash([]); }
    else {
      x.fillStyle = alpha(o.col, dim ? .25 : 1); x.shadowColor = o.col; x.shadowBlur = dim ? 0 : 16 + 6 * Math.sin(t / 500 + o.a * 3);
      x.beginPath(); x.arc(o.x, o.y, r, 0, 7); x.fill(); x.shadowBlur = 0;
    }
    if (L.vetoBy[o.f.id]) { x.strokeStyle = `rgba(255,95,109,${dim ? .2 : .8})`; x.lineWidth = 1.5; x.beginPath(); x.arc(o.x, o.y, r + 5, 0, 7); x.stroke(); }
    const c = Math.cos(o.a), s = Math.sin(o.a), p = pol(R.fac + 16, o.a);
    x.textAlign = c > .3 ? "left" : c < -.3 ? "right" : "center"; x.textBaseline = "middle";
    x.font = `${lit && (hoverF || fb) ? 800 : 600} ${lit && (hoverF || fb) ? 18 : 16}px ${FONT}`;
    x.fillStyle = o.off ? "rgba(138,145,160,.6)" : dim ? "rgba(200,205,220,.25)" : "#e9ebf3";
    const ty = p.y + (Math.abs(c) <= .3 ? (s < 0 ? -10 : 12) : 0);
    x.fillText(o.f.name, p.x, ty);          // hollow dashed star = no data yet (see the legend)
  }
  // traders
  for (const o of L.bn) {
    const on = !f || f === o.b.id, rr = 28;
    x.fillStyle = "#0b0c16"; x.beginPath(); x.arc(o.x, o.y, rr, 0, 7); x.fill();
    x.strokeStyle = alpha(o.b.color, on ? 1 : .3); x.lineWidth = 3; x.shadowColor = o.b.color; x.shadowBlur = on ? 22 : 0;
    x.beginPath(); x.arc(o.x, o.y, rr, 0, 7); x.stroke(); x.shadowBlur = 0;
    x.fillStyle = alpha(o.b.color, on ? 1 : .35); x.beginPath(); x.arc(o.x, o.y, 9, 0, 7); x.fill();
    x.font = `800 18px ${FONT}`; x.textAlign = "center"; x.textBaseline = "middle"; x.fillStyle = on ? "#fff" : "rgba(255,255,255,.35)";
    const below = o.y >= CY - 10;
    x.fillText(nameOf(o.b), o.x, o.y + (below ? 48 : -48));
  }
  // core
  const pr = R.core + 4 * Math.sin(t / 600) + corePulse * 10;
  const cg = x.createRadialGradient(CX, CY, 10, CX, CY, pr + 30);
  cg.addColorStop(0, "rgba(160,145,255,.55)"); cg.addColorStop(.6, "rgba(110,90,255,.18)"); cg.addColorStop(1, "rgba(110,90,255,0)");
  x.fillStyle = cg; x.beginPath(); x.arc(CX, CY, pr + 30, 0, 7); x.fill();
  x.fillStyle = "#0c0b1d"; x.strokeStyle = VIOLET; x.lineWidth = 2.5; x.shadowColor = VIOLET; x.shadowBlur = 30;
  x.beginPath(); x.arc(CX, CY, R.core, 0, 7); x.fill(); x.stroke(); x.shadowBlur = 0;
  x.save(); x.setLineDash([3, 9]); x.lineDashOffset = -t / 40; x.strokeStyle = "rgba(180,170,255,.5)"; x.lineWidth = 1.5;
  x.beginPath(); x.arc(CX, CY, R.core + 16, 0, 7); x.stroke(); x.restore();
  x.textAlign = "center"; x.textBaseline = "middle";
  x.font = `700 13px ${FONT}`; x.fillStyle = "#b9b0ff"; x.fillText("GPT-6.3", CX, CY - 22);
  x.font = `800 26px ${FONT}`; x.fillStyle = "#fff"; x.fillText("ASTRA", CX, CY + 4);
  const aiOn = L.bots.some(b => b.brain === "hybrid" || b.astra_rules);
  x.font = `700 12px ${FONT}`; x.fillStyle = aiOn ? "#33d69f" : "#f5c26b";
  x.fillText(aiOn ? "已接上" : "沒 token · 暫停", CX, CY + 30);
  corePulse *= .93;
}

// ---------- particles: data flowing inward ----------
function spawn() {
  const data = L.facs.filter(o => !o.off);
  if (!data.length) return;
  const f = focus();
  let o = data[Math.floor(Math.random() * data.length)];
  if (f && Math.random() < .75) {               // in the spotlight, most of the data goes to that trader
    const b = L.bots.find(z => z.id === f), mine = data.filter(q => (b.factors || {})[q.f.id] != null);
    if (mine.length) o = mine[Math.floor(Math.random() * mine.length)];
  }
  const p0 = pol(R.src - 6, o.a);
  parts.push({stage: 0, o, t: 0, v: .012 + Math.random() * .01, r: 2.2, col: o.col, a: .9, at: t => ({x: p0.x + (o.x - p0.x) * t, y: p0.y + (o.y - p0.y) * t})});
}
function step() {
  for (const p of parts) {
    p.t += p.v;
    if (p.t < 1) continue;
    if (p.stage === 0) {
      const f = focus();
      let users = L.bn.filter(n => (n.b.factors || {})[p.o.f.id] != null);
      if (f && users.some(n => n.b.id === f)) users = users.filter(n => n.b.id === f);
      if (!users.length) { p.dead = true; continue; }
      const n = users[Math.floor(Math.random() * users.length)], c = qc(p.o, n), q = {x: p.o.x, y: p.o.y};
      Object.assign(p, {stage: 1, t: 0, v: .014, col: n.b.color, r: 2.8, n, at: t => bez(q, c, n, t)});
    } else if (p.stage === 1) {
      const n = p.n, e = {x: CX + (n.x - CX) * .42, y: CY + (n.y - CY) * .42};
      Object.assign(p, {stage: 2, t: 0, v: .03, at: t => ({x: n.x + (e.x - n.x) * t, y: n.y + (e.y - n.y) * t})});
    } else { p.dead = true; corePulse = Math.min(1, corePulse + .25); }
  }
  parts = parts.filter(p => !p.dead);
  if (parts.length < 90 && Math.random() < .55) spawn();
}

// ---------- hover / click ----------
const tip = $("#tip");
function stageXY(ev) {
  const r = document.getElementById("stage").getBoundingClientRect(), k = r.width / 1920;
  return {x: (ev.clientX - r.left) / k, y: (ev.clientY - r.top) / k};
}
function hit(p) {
  const d = (o, r) => Math.hypot(o.x - p.x, o.y - p.y) < r;
  const fac = L.facs.find(o => d(o, 16) || d(pol(R.fac + 50, o.a), 40));
  if (fac) return {fac};
  const bot = L.bn.find(o => d(o, 36));
  if (bot) return {bot};
  const pend = L.pend.find(o => d(o, 12));
  if (pend) return {pend};
  if (d({x: CX, y: CY}, R.core + 10)) return {core: true};
  return {};
}
function showTip(html, p) { tip.innerHTML = html; tip.hidden = false; tip.style.left = Math.min(1500, p.x + 18) + "px"; tip.style.top = Math.min(900, p.y + 18) + "px"; }
const stage = document.getElementById("stage");
stage.addEventListener("mousemove", ev => {
  if (ev.target.closest(".side")) { tip.hidden = true; hoverF = null; return; }
  const p = stageXY(ev), h = hit(p);
  hoverF = h.fac?.f.id || null;
  if (!ev.target.closest("#bots")) hoverBot = h.bot?.b.id || null;
  stage.style.cursor = h.bot || h.core ? "pointer" : "default";
  if (h.fac) {
    const f = h.fac.f, who = L.bots.filter(b => (b.factors || {})[f.id] != null).map(nameOf), no = (L.vetoBy[f.id] || []).map(nameOf);
    showTip(`<b>${esc(f.name)}</b>${esc(f.plain)}${h.fac.off ? `<div class="d" style="margin-top:6px">數據還沒接上：沒有數據就不算</div>` : ""}${who.length ? `<div style="margin-top:6px">誰在看：${esc(who.join("、"))}</div>` : ""}${no.length ? `<div class="r">當作禁止條件：${esc(no.join("、"))}（${esc(f.veto_label || "")}就不買）</div>` : ""}`, p);
  } else if (h.bot) {
    const b = h.bot.b;
    showTip(`<b style="color:${b.color}">${esc(nameOf(b))}</b>${esc(b.card?.summary || b.card?.tagline || "")}<div class="d" style="margin-top:6px">點一下看它的策略卡</div>`, p);
  } else if (h.pend) {
    const q = h.pend.p;
    showTip(`<b>待上線：${esc(q.name)}</b>會用到：${esc((q.factors || []).map(id => L.FA[id]?.f.name || id).join("、"))}<div class="d" style="margin-top:6px">還沒寫成交易員，所以沒有成績</div>`, p);
  } else if (h.core) {
    showTip(`<b>GPT-6.3 Astra</b>交易員的分數過了門檻，才把數字交給它，由它決定買不買、買多少。停損和風控是程式寫死的，它改不了。<div class="d" style="margin-top:6px">點一下看完整流程</div>`, p);
  } else tip.hidden = true;
});
stage.addEventListener("mouseleave", () => { tip.hidden = true; hoverF = null; hoverBot = null; });
stage.addEventListener("click", ev => {
  if (ev.target.closest(".side,nav")) return;
  const h = hit(stageXY(ev));
  if (h.bot) go(`/card.html?bot=${encodeURIComponent(h.bot.b.id)}`);
  else if (h.core) go(`/flow.html?m=${MK}`);
});
$("#cta").onclick = () => go(`/flow.html?m=${MK}`);
$("#mk").querySelectorAll("button").forEach(b => b.onclick = () => setMarket(b.dataset.m));
function go(href) { if (Arena.EMBED) parent.postMessage({arenaGo: href}, location.origin); else location.href = href; }
function setMarket(m) {
  if (m === MK) return;
  MK = m; const u = new URL(location.href); u.searchParams.set("m", m); history.replaceState(null, "", u);
  if (Arena.EMBED) parent.postMessage({arenaMarket: m}, location.origin);   // the page below follows the same market
  layout(); side();
}

// ---------- run ----------
let last = 0;
function frame(t) {
  if (L) {
    step();
    // auto tour: every 4 s the next trader takes the spotlight (skipped while the mouse is on one)
    if (!hoverBot && !hoverF && t - spotAuto > 4000) {
      const ids = L.bots.map(b => b.id), i = ids.indexOf(spot);
      spot = i < 0 ? ids[0] : i === ids.length - 1 ? null : ids[i + 1];
      spotAuto = t;
    }
    if (t - last > 120) { markRow(focus()); last = t; }
    draw(t);
  }
  requestAnimationFrame(frame);
}
async function load() {
  S = await Arena.readState();
  layout(); side();
}
Arena.fitStage(); fit();
addEventListener("resize", fit);
load().catch(err => { $("#lead").textContent = "讀不到資料：" + err.message; });
requestAnimationFrame(frame);
setInterval(async () => {
  try { const n = await Arena.readState(); if ((n.events || []).length !== (S.events || []).length || n.race?.status !== S.race?.status) { S = n; layout(); side(); } } catch {}
}, 15000);
