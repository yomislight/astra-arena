// Home: the factor network as one zoomable HUD map.
// Look: the v1 "god view" strategy map the user liked (boxes with corner brackets, Chinese name +
// English mono tag, elbow lines), coloured and animated like the Kerr black hole (see drawing). Behaviour: Kerr Black Hole from the Explore gallery
// (one picture, a mono readout top left, a short caption, a tour that hands over when you touch it).
// Click a column to fly in, click a box to read its real figures. Nothing here is made up:
// a trader with no record says 待命, a source that is not connected says 未接.
"use strict";
{
const {esc, money} = Arena;
const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
let MK = params.get("m") === "us" ? "us" : "crypto";

const C = {bg: "#030203", box: "rgba(14,10,9,.84)", line: "#2e2520", corner: "#7a6150", ink: "#f1e6d6", dim: "#8a7c6f",
  cream: "#ffecd2", amber: "#ffa95c", red: "#ff5f6d", up: "#8fe3b4"};
const SANS = '"PingFang TC",sans-serif', MONO = '"SF Mono",Menlo,"PingFang TC",monospace';
const SRC = {
  c1: ["幣安現貨報價", "BINANCE SPOT"], c2: ["5 分鐘 K 線", "5M CANDLES"], c3: ["合約數據", "DERIVATIVES"], c4: ["鏈上 · 情緒", "ON-CHAIN · MOOD"],
  s1: ["即時報價", "QUOTES"], s2: ["5 分鐘 K 線", "5M CANDLES"], s3: ["經濟日曆", "CALENDAR"], s4: ["新聞", "NEWS"],
  s5: ["利率 · 美元 · 原油", "RATES · USD · OIL"], s6: ["持倉申報", "FILINGS"],
  c5: ["期權市場", "OPTIONS"], c6: ["社群聲量", "SOCIAL"], c7: ["穩定幣 · 巨鯨", "STABLECOIN · WHALES"],
  s7: ["選擇權市場", "OPTIONS"], s8: ["內部人 · 分析師", "INSIDERS · ANALYSTS"], s9: ["放空數據", "SHORT INTEREST"],
};
const SRC_ORDER = ["c1", "s1", "c2", "s2", "c3", "c4", "s3", "s5", "s4", "s6", "c5", "s7", "c6", "s8", "c7", "s9"];
const FEN = {f_mom: "MOMENTUM", f_vwap: "VWAP DEV", f_vol: "VOLUME", f_orb: "OPEN RANGE", f_rsi: "RSI", f_mr: "MEAN DEV", f_spr: "SPREAD",
  f_mkt: "MARKET", f_sec: "SECTOR", f_cal: "CALENDAR", f_ern: "EARNINGS", f_news: "NEWS", f_rate: "10Y RATE", f_oil: "OIL", f_dxy: "DXY",
  f_13f: "13F", f_cong: "CONGRESS", f_vix: "VIX", f_btc: "BTC TREND", f_dom: "BTC DOM", f_fund: "FUNDING", f_oi: "OPEN INT",
  f_flow: "EXCH FLOW", f_fng: "FEAR / GREED", f_liq: "LIQUIDATIONS", f_ls: "LONG / SHORT", f_basis: "BASIS", f_ethbtc: "ETH / BTC",
  f_ivc: "IMPLIED VOL", f_social: "SOCIAL BUZZ", f_stable: "STABLECOIN MINT", f_whale: "WHALE MOVES", f_gap: "GAP", f_breadth: "BREADTH",
  f_pcr: "PUT / CALL", f_ivu: "IMPLIED VOL", f_insider: "INSIDERS", f_rating: "ANALYSTS", f_si: "SHORT INTEREST"};
const botEn = b => b.replay_only ? "LEGACY" : /conservative/.test(b.id) ? "GUARDIAN" : /baseline/.test(b.id) ? "BASELINE" : /momentum/.test(b.id) ? "MOMENTUM" : b.id.toUpperCase();
const nameOf = b => RaceModel.nameOf(b);
// asks GPT-6.3 before a trade (not when the demo setting trades straight on the signal)
const asksAI = b => (b.brain === "hybrid" || !!b.astra_rules) && !b.astra_rules?.ai?.direct_on_signal;
const isBench = b => !!b.rules?.benchmark || (!Object.keys(b.factors || {}).length && !b.replay_only);
// a trader in plain words: its style, then its recipe (how many factors / "don't buy" rules, whether it asks the AI).
// The benchmark is not a trader: it is the yardstick the two traders have to beat.
// in the bots folder but not in the running race's list → it starts with the next race
const nextRace = b => b.market === "crypto" && S?.race?.status === "running" && Array.isArray(S.race.bots) && !S.race.bots.includes(b.id);
const benchSym = b => (b.market === "us" ? "SPY" : "BTC");
const bot2 = b => isBench(b) ? `開賽買 ${benchSym(b)} 就放著，什麼都不做` : (b.card?.tagline || "");
const bot3 = b => isBench(b) ? "AI 要贏過它，才算判斷有用"
  : `看 ${Object.keys(b.factors || {}).length} 個指標 · ${(b.vetoes || []).length} 個不買條件 · ${asksAI(b) ? "最後問 AI" : "不問 AI"}`;
const srcOf = f => typeof f.source === "object" ? f.source[MK] : f.source;

const modelName = m => !m ? "GPT-6.3" : m.replace(/-astra$/i, "").replace(/^gpt-/i, "GPT-");
let MODELS = {}, typed = "";
let S, N = [], NB = {}, E = [], COLS = [], focus = {t: "all"}, rd = {}, OUT = {};
const cam = {x: 0, y: 0, k: 1}, tgt = {x: 0, y: 0, k: 1};
const HOME = {x: 120, y: 20, k: 0.85};

// ---------- layout (world units; text scales with the zoom, so clicking in really enlarges it) ----------
function build() {
  const F = (S.factors?.factors || []).filter(f => (f.markets || []).includes(MK));
  const bots = (S.bots || []).filter(b => b.market === MK);
  const used = new Set(bots.flatMap(b => [...Object.keys(b.factors || {}), ...(b.vetoes || [])]));
  const veto = new Set(bots.flatMap(b => b.vetoes || []));
  const mine = new Set(bots.map(b => b.id));
  rd = {};
  for (const e of [...(S.events || [])].reverse()) if (mine.has(e.bot)) for (const [k, v] of Object.entries(e.readings || {})) if (!(k in rd)) rd[k] = v;
  N = []; E = [];
  const add = n => (N.push(n), n);
  const col = (ys, h, gap) => ys.map((_, i) => (i - (ys.length - 1) / 2) * (h + gap));

  // ① sources
  const srcIds = SRC_ORDER.filter(id => F.some(f => srcOf(f) === id));
  col(srcIds, 52, 22).forEach((y, i) => {
    const id = srcIds[i], off = !F.some(f => srcOf(f) === id && f.data !== false);
    add({id: "s:" + id, kind: "src", c: "S", x: -790, y, w: 190, h: 52, zh: SRC[id]?.[0] || id, en: SRC[id]?.[1] || "", st: off ? "未接" : "只讀", off, src: id});
  });
  // ② factors in one column (lines never cross a box): the ones a trader uses first, the ones with no data last
  const fs = [...F].sort((a, z) => (z.data !== false) - (a.data !== false) || used.has(z.id) - used.has(a.id));
  const two = fs.length > 18, half = Math.ceil(fs.length / 2);
  fs.forEach((f, i) => {
    const k = two ? i % half : i, rows = two ? half : fs.length;
    const y = (k - (rows - 1) / 2) * 35, fx = two ? (i < half ? -545 : -335) : -440;
    const st = f.data === false ? "未接" : veto.has(f.id) ? "禁止" : "";
    add({id: "f:" + f.id, kind: "fac", c: "F", x: fx, y, w: 200, h: 30, zh: f.name, en: FEN[f.id] || "", st, off: f.data === false, f, veto: veto.has(f.id)});
  });
  // ③ traders, and the strategies still to come
  // more than 6 traders → two columns, so the column still fits on one screen
  const two2 = bots.length > 6, rowsT = two2 ? Math.ceil(bots.length / 2) : bots.length;
  const ysT = col(Array(rowsT).fill(0), 100, two2 ? 14 : 18);
  bots.forEach((b, i) => {
    const eq = RaceModel.equity(b), k = i % rowsT, right = two2 && i >= rowsT;
    add({id: "b:" + b.id, kind: "bot", c: "T", x: two2 ? (right ? 150 : -100) : 40, y: ysT[k], w: 240, h: 100, zh: nameOf(b), en: botEn(b), b, eq,
      st: eq == null ? RaceModel.stateOf(S, b).label : money(eq) + " U", sub: b.card?.tagline || ""});
  });
  const pend = (S.factors?.pending || []).filter(p => p.market === MK);
  // still-to-come strategies: beside the traders, or under the second column when there are two
  const yP = two2 ? ysT[rowsT - 1] + 50 + 16 + 16 : 0;
  (two2 ? pend.map((_, i) => yP + i * 40) : col(pend, 32, 12)).forEach((y, i) => add({id: "p:" + pend[i].id, kind: "pend", c: "T", x: two2 ? 150 : 260, y, w: 150, h: 32, zh: pend[i].name, en: pend[i].name_en || "", st: "待上線", off: true, p: pend[i]}));
  // ④ the AI   ⑤ risk, paper engine, ledger
  const aiOn = bots.some(asksAI);
  // which model each AI-using trader asks (bot.json "model"); switching models later only changes this field
  const usesAI = b => !isBench(b) && asksAI(b);
  MODELS = {};
  bots.filter(usesAI).forEach(b => { const m = modelName(b.model); (MODELS[m] = MODELS[m] || []).push(b); });
  const mNames = Object.keys(MODELS);
  add({id: "gpt", kind: "gpt", c: "G", x: 500, y: 0, w: 300, h: 270, zh: mNames.length > 1 ? `${mNames.length} 個 AI 模型` : `${mNames[0] || "GPT-6.3"} · ASTRA`, en: "REASONING", st: aiOn ? "已接上" : "示範中：不問 AI", aiOn});
  add({id: "r:gate", kind: "risk", c: "R", x: 780, y: -150, w: 180, h: 52, zh: "風控閘門", en: "RISK GATE", st: "寫死"});
  add({id: "r:eng", kind: "risk", c: "R", x: 780, y: -20, w: 180, h: 52, zh: "Demo 成交", en: "照市價算，不接真錢", st: "DEMO"});
  add({id: "r:led", kind: "risk", c: "R", x: 780, y: 110, w: 180, h: 52, zh: "帳本", en: "LEDGER", st: "只追加"});
  // ⑥ what came out of the round, counted from the real records (nothing made up; 0 is 0)
  // outcome per round (engine field; older events without it are read from action / plain.k, as the engine notes say)
  const evs = [...(S.events || []), ...(S.replay_events || [])].filter(e => mine.has(e.bot) && e.type !== "fill");
  const oc = (e => e.outcome || ((e.plain?.k) === "block" ? "blocked" : {open_long: "long", open_short: "short", close: "close", close_short: "close", hold: "hold", ask_ai: "pending"}[e.action] || "none")), skip = e => e.action === "missed" || e.action === "no_decision";
  const cnt = fn => evs.filter(fn).length;
  const sh = S.risk?.short || {}, shortOn = !!sh.allowed && (sh.markets || []).includes(MK);
  const shorters = bots.filter(b => b.astra_rules?.short || b.rules?.short);
  const nShort = cnt(e => oc(e) === "short");
  OUT = {evs, oc, shortOn, shorters, missed: cnt(skip)};
  const out = (id, y, zh, en, n, col, st, off) => add({id: "o:" + id, kind: "out", c: "O", x: 1040, y, w: 180, h: 52, zh, en, st: st ?? `${n} 筆`, n, col, off});
  // the result of a round, in the trader's terms: did it trade, and which way (blocked counts as no trade; its number is in the readout)
  OUT.blocked = cnt(e => oc(e) === "blocked");
  out("long", -150, "做多", "交易 · 先買，漲了賣", cnt(e => oc(e) === "long"), C.up);
  out("short", -40, "做空", "交易 · 先賣，跌了買回", nShort, "#7fd6e8", !shortOn ? (MK === "us" ? "美股不做空" : "不開放") : nShort || shorters.length ? null : "待上線", !shortOn || (!nShort && !shorters.length));
  const nClose = bots.reduce((n, b) => n + (b.ledger?.fills || []).filter(f => f.action === "close" || f.action === "close_short").length, 0);
  out("close", 70, "賣出平倉", "交易 · 把手上的賣掉（含收盤結算）", nClose, "#ffc47a");
  const nNone = cnt(e => ["none", "hold", "blocked"].includes(oc(e)) && !skip(e));
  out("none", 180, "不交易", "沒信號 · 拿著 · 被擋下", nNone, C.dim, `${nNone} 輪`);
  NB = Object.fromEntries(N.map(n => [n.id, n]));

  // edges
  for (const n of N.filter(n => n.kind === "fac")) {
    const s = NB["s:" + srcOf(n.f)]; if (s) E.push({a: s, b: n, k: "data"});
  }
  for (const n of N.filter(n => n.kind === "bot")) {
    for (const [fid, w] of Object.entries(n.b.factors || {})) if (NB["f:" + fid]) E.push({a: NB["f:" + fid], b: n, k: "use", w, col: n.b.color});
    for (const fid of n.b.vetoes || []) if (NB["f:" + fid]) E.push({a: NB["f:" + fid], b: n, k: "veto"});
    E.push(isBench(n.b) ? {a: n, b: NB["r:gate"], k: "flow", col: n.b.color} : {a: n, b: NB.gpt, k: "flow", col: n.b.color});
  }
  E.push({a: NB.gpt, b: NB["r:gate"], k: "flow"}, {a: NB["r:gate"], b: NB["r:eng"], k: "chain"}, {a: NB["r:eng"], b: NB["r:led"], k: "chain"},
    {a: NB["r:gate"], b: NB["o:none"], k: "flow", col: C.red}, ...["long", "short", "close", "none"].map(id => ({a: NB["r:led"], b: NB["o:" + id], k: "flow", col: NB["o:" + id].col})));
  for (const e of E) e.ph = Math.random();

  // Two layouts. Near (gx, gy): the card grid above. Far (fx, fy): loose glowing clusters, still left to
  // right, so the overview reads as a network and not as a table. Zooming in morphs one into the other.
  for (const n of N) { n.gx = n.x; n.gy = n.y; }
  const share = id => bots.reduce((s, b) => s + (b.factors?.[id] ?? (id in (b.factors || {}) ? .2 : 0)), 0);
  for (const n of N) {
    n.imp = n.kind === "fac" ? Math.min(1, share(n.f.id) + (n.veto ? .2 : 0)) : n.kind === "src" ? N.filter(z => z.kind === "fac" && srcOf(z.f) === n.src).length / 6 : 1;
    n.dr = {src: 8, fac: 4 + 9 * n.imp, bot: 14, pend: 4.5, risk: 8, gpt: 60, out: 9}[n.kind];
  }
  let sd = 11; const jr = () => (sd = (sd * 16807) % 2147483647) / 2147483647 - .5;
  for (const [c, f] of Object.entries(FAR)) {
    const ns = N.filter(n => n.c === c).sort((a, z) => (z.kind === "bot") - (a.kind === "bot") || (a.kind === "bot" && isBench(a.b)) - (z.kind === "bot" && isBench(z.b)) || z.imp - a.imp);
    ns.forEach((n, i) => {
      if (c === "R" || c === "O") { n.fx = f.x + jr() * 50 + (i % 2 ? 26 : -26); n.fy = f.y + (i - (ns.length - 1) / 2) * 110 + jr() * 30; return; }
      if (n.kind === "bot") {   // one column up to 4 traders; more → two columns, rows packed to fit the screen
        const nb = ns.filter(z => z.kind === "bot").length, two = nb > 4, rows = two ? Math.ceil(nb / 2) : nb, k = two ? i % rows : i;
        const gap = Math.min(150, 860 / Math.max(1, rows - 1 || 1));
        n.fx = f.x - 60 + (two ? (i >= rows ? 150 : -150) : 0) + jr() * (two ? 16 : 40);
        n.fy = f.y + (k - (rows - 1) / 2) * gap + (two ? 0 : isBench(n.b) ? 50 : -15); return;
      }
      const r = Math.sqrt((i + .6) / ns.length), th = i * 2.39996 + f.rot;   // sunflower spread, biggest in the middle
      n.fx = f.x + f.rx * r * Math.cos(th) + jr() * 26; n.fy = f.y + f.ry * r * Math.sin(th) + jr() * 26;
    });
  }
  NB.gpt.fx = NB.gpt.gx; NB.gpt.fy = NB.gpt.gy;
  // push apart dots whose name labels would overlap (same cluster only), mostly up and down
  const lab = n => [n.fx - n.dr - 4, n.fx + n.dr + 10 + (n.kind === "bot" ? 250 : n.zh.length * (n.kind === "fac" ? 12 : 15)), n.fy - Math.max(n.dr, 9) - 4, n.fy + Math.max(n.dr, 9) + (n.kind === "bot" ? 66 : 4)];
  for (let it = 0; it < 80; it++) for (const c of ["S", "F", "T"]) {
    const ns = N.filter(n => n.c === c);
    for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
      const A = lab(ns[i]), B = lab(ns[j]);
      const ox = Math.min(A[1], B[1]) - Math.max(A[0], B[0]), oy = Math.min(A[3], B[3]) - Math.max(A[2], B[2]);
      if (ox <= 0 || oy <= 0) continue;
      const d = ns[i].fy <= ns[j].fy ? -1 : 1, push = Math.min(oy, 30) / 2 + .5;
      ns[i].fy += d * push; ns[j].fy -= d * push;
      if (ox < oy) { const e = ns[i].fx <= ns[j].fx ? -1 : 1; ns[i].fx += e * 2; ns[j].fx -= e * 2; }
    }
  }
  place();

  const box = c => { const ns = N.filter(n => n.c === c); const l = Math.min(...ns.map(n => n.x - n.w / 2)), r = Math.max(...ns.map(n => n.x + n.w / 2)), t = Math.min(...ns.map(n => n.y - n.h / 2)), b = Math.max(...ns.map(n => n.y + n.h / 2)); return {l, r, t, b, x: (l + r) / 2, y: (t + b) / 2}; };
  COLS = [["S", "①", "數據源", "DATA"], ["F", "②", "因子", "FACTORS"], ["T", "③", "交易員", "TRADERS"], ["G", "④", "AI 判斷", "GPT-6.3"], ["R", "⑤", "風控 · 帳本", "RISK · LEDGER"], ["O", "⑥", "結果", "RESULT"]]
    .map(([c, n, zh, en]) => ({c, n, zh, en, ...box(c)}));
}

const FAR = {S: {x: -780, y: 40, rx: 95, ry: 230, rot: .4}, F: {x: -410, y: 25, rx: 200, ry: 285, rot: 1.3},
  T: {x: 30, y: -15, rx: 150, ry: 215, rot: 2.2}, R: {x: 795, y: 35}, O: {x: 1040, y: 35}};
let M = 0;   // 0 = far (dots), 1 = near (cards)
const ease = u => u * u * (3 - 2 * u);
function place() {
  const m = ease(M);
  for (const n of N) { n.x = n.fx + (n.gx - n.fx) * m; n.y = n.fy + (n.gy - n.fy) * m; }
  for (const e of E) e.p = route(e, m);
}
// soft curves between the current positions (sampled, so comets can ride them)
function bez(p0, p1, p2, p3) {
  const out = [];
  for (let i = 0; i <= 18; i++) {
    const u = i / 18, v = 1 - u;
    out.push([v*v*v*p0[0] + 3*v*v*u*p1[0] + 3*v*u*u*p2[0] + u*u*u*p3[0], v*v*v*p0[1] + 3*v*v*u*p1[1] + 3*v*u*u*p2[1] + u*u*u*p3[1]]);
  }
  return out;
}
function route({a, b, k}, m) {
  const hw = n => n.kind === "gpt" ? 128 : n.w / 2 * m, hh = n => n.h / 2 * m;
  if (k === "chain") { const y1 = a.y + hh(a), y2 = b.y - hh(b), d = (y2 - y1) * .5; return bez([a.x, y1], [a.x, y1 + d], [b.x, y2 - d], [b.x, y2]); }
  if (k === "side") { const x1 = a.x + hw(a), x2 = b.x + hw(b), o = Math.max(x1, x2) + 70; return bez([x1, a.y], [o, a.y], [o, b.y], [x2, b.y]); }
  const x1 = a.x + hw(a), x2 = b.x - hw(b), d = Math.max(40, (x2 - x1) * .5);
  return bez([x1, a.y], [x1 + d, a.y], [x2 - d, b.y], [x2, b.y]);
}
const plen = p => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
function along(p, t) {
  let d = t * plen(p);
  for (let i = 1; i < p.length; i++) {
    const l = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    if (d <= l) { const u = l ? d / l : 0; return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * u, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * u]; }
    d -= l;
  }
  return p[p.length - 1];
}

// ---------- what is lit for the current focus ----------
function related() {
  if (focus.t !== "node") return null;
  const f = NB[focus.id], set = new Set([f.id]);
  for (const e of E) if (e.a === f || e.b === f) { set.add(e.a.id); set.add(e.b.id); }
  if (f.kind === "bot") for (const e of E) if (e.b === f && e.k === "use") { const s = E.find(z => z.b === e.a && z.k === "data"); if (s) set.add(s.a.id); }
  if (f.kind === "pend") for (const id of f.p.factors || []) set.add("f:" + id);
  if (f.kind === "gpt" || f.kind === "risk" || f.kind === "out") ["gpt", "r:gate", "r:eng", "r:led", "o:long", "o:short", "o:close", "o:none"].forEach(id => set.add(id));
  return set;
}
const edgeLit = (e, rel) => !rel ? null : focus.id && (e.a.id === focus.id || e.b.id === focus.id || (rel.has(e.a.id) && rel.has(e.b.id) && ["chain", "flow"].includes(e.k)));

// ---------- drawing ----------
// Palette and motion taken from the Kerr Black Hole piece the user pointed at: near-black space,
// blue-white and amber stars, a disk of streaks running from deep orange to cream, brightest on the
// approaching (left) side. The AI core is drawn as that disk; data reaches it as comets with tails.
const cv = $("#sky"), x = cv.getContext("2d");
let DPR = 1;
// Phone (html.m, below 820px): the view is 1080 stage px tall and as wide as the window's shape (about 540),
// scaled to the window's height; the camera, the drawing and the overlays use VW instead of 1920.
const isM = () => document.documentElement.classList.contains("m");
let VW = 1920, SX = 960, SY = 560;
function setView() {
  const st = document.getElementById("stage");
  if (isM()) {
    const k = innerHeight / 1080;
    VW = Math.max(360, Math.round(innerWidth / k));
    st.style.setProperty("--vw", VW + "px"); st.style.setProperty("--k", k);
    SX = VW / 2; SY = 1080 * .5;
  } else { VW = 1920; SX = 960; SY = 560; }
}
function fit() {
  setView();
  const k = document.getElementById("stage").getBoundingClientRect().width / VW;
  DPR = Math.min(2, Math.max(1, devicePixelRatio * k));
  cv.width = VW * DPR; cv.height = 1080 * DPR;
}
const world = () => x.setTransform(DPR * cam.k, 0, 0, DPR * cam.k, DPR * (SX - cam.x * cam.k), DPR * (SY - cam.y * cam.k));
const screen = () => x.setTransform(DPR, 0, 0, DPR, 0, 0);
const toWorld = (px, py) => ({x: (px - SX) / cam.k + cam.x, y: (py - SY) / cam.k + cam.y});
const toScreen = (wx, wy) => ({x: SX + (wx - cam.x) * cam.k, y: SY + (wy - cam.y) * cam.k});
const lw = (v = 1) => v / Math.max(.8, cam.k * .7);
const clamp = v => Math.max(0, Math.min(1, v));

// stars: three depths, each drifts less than the map when you pan (parallax), and twinkles
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const STARS = Array.from({length: 760}, () => {
  const z = .04 + rnd() * .3, warm = rnd() < .28;
  return {x: rnd() * 2600, y: rnd() * 1700, z, r: .5 + rnd() * rnd() * 2.1, a: .25 + rnd() * .75, f: .4 + rnd() * 1.6, p: rnd() * 7,
    c: warm ? (rnd() < .5 ? "255,186,112" : "255,214,160") : (rnd() < .5 ? "196,214,255" : "232,238,255")};
});
// disk streaks around the AI core: radius, start angle, arc length, thickness
const DISK = Array.from({length: 300}, () => {
  const r = 54 + Math.pow(rnd(), 1.5) * 120;
  return {r, a: rnd() * 6.283, len: .4 + rnd() * 1.4, w: .5 + rnd() * 1.9, b: .5 + rnd() * .5};
});
const mix = (c1, c2, u) => c1.map((v, i) => Math.round(v + (c2[i] - v) * u));
const EMBER = [122, 38, 10], AMBER = [255, 150, 64], CREAM = [255, 240, 214];
const heat = u => u < .5 ? mix(EMBER, AMBER, u * 2) : mix(AMBER, CREAM, (u - .5) * 2);

function corners(n, col, L = 8) {
  const l = n.x - n.w / 2, r = n.x + n.w / 2, t = n.y - n.h / 2, b = n.y + n.h / 2;
  x.strokeStyle = col; x.lineWidth = lw(1.6);
  x.beginPath();
  x.moveTo(l, t + L); x.lineTo(l, t); x.lineTo(l + L, t);
  x.moveTo(r - L, t); x.lineTo(r, t); x.lineTo(r, t + L);
  x.moveTo(r, b - L); x.lineTo(r, b); x.lineTo(r - L, b);
  x.moveTo(l + L, b); x.lineTo(l, b); x.lineTo(l, b - L);
  x.stroke();
}
function txt(s, px, py, font, col, align = "left") { x.font = font; x.fillStyle = col; x.textAlign = align; x.textBaseline = "middle"; x.fillText(s, px, py); }
// a small outlined tag after a name, e.g. 對照組
function tagBox(s, px, py) { x.font = `500 11px ${SANS}`; const w = x.measureText(s).width + 12; x.strokeStyle = "#7a6150"; x.lineWidth = lw(1); x.strokeRect(px, py - 8, w, 16); txt(s, px + 6, py, `500 11px ${SANS}`, "#d9b48a"); }

function sky(t) {
  x.fillStyle = C.bg; x.fillRect(0, 0, VW, 1080);
  // warm haze around the AI core, and a cold one far left, both tied to the map
  const h = toScreen(NB.gpt?.x ?? 500, NB.gpt?.y ?? 0), R = 900 * Math.min(2.2, cam.k);
  let g = x.createRadialGradient(h.x, h.y, 0, h.x, h.y, R);
  g.addColorStop(0, "rgba(190,96,36,.16)"); g.addColorStop(.35, "rgba(120,54,22,.07)"); g.addColorStop(1, "rgba(0,0,0,0)");
  x.fillStyle = g; x.fillRect(0, 0, VW, 1080);
  const c = toScreen(-900, -200);
  g = x.createRadialGradient(c.x, c.y, 0, c.x, c.y, 800); g.addColorStop(0, "rgba(120,60,30,.07)"); g.addColorStop(1, "rgba(0,0,0,0)");
  x.fillStyle = g; x.fillRect(0, 0, VW, 1080);
  x.globalCompositeOperation = "lighter";
  for (const s of STARS) {
    const sc = 1 + (cam.k - 1) * s.z;
    let px = (s.x - cam.x * s.z * 1.4) * sc, py = (s.y - cam.y * s.z * 1.4) * sc;
    px = ((px % 2600) + 2600) % 2600 - 340; py = ((py % 1700) + 1700) % 1700 - 310;
    if (px < -4 || px > VW + 4 || py < -4 || py > 1084) continue;
    const a = s.a * (.55 + .45 * Math.sin(t / 1000 * s.f + s.p));
    x.fillStyle = `rgba(${s.c},${a})`;
    const r = s.r * (.8 + s.z * 1.4);
    if (r > 1.6) { x.globalAlpha = .25; x.beginPath(); x.arc(px, py, r * 3, 0, 7); x.fill(); x.globalAlpha = 1; }
    x.beginPath(); x.arc(px, py, r, 0, 7); x.fill();
  }
  x.globalCompositeOperation = "source-over";
  const v = x.createRadialGradient(VW / 2, 540, 380 * VW / 1920, VW / 2, 540, 1200); v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,0,.6)");
  x.fillStyle = v; x.fillRect(0, 0, VW, 1080);
}

// a comet: a bright head with a fading tail along the line
function comet(p, u, col, size, tail = .07, alpha = 1) {
  x.globalCompositeOperation = "lighter";
  for (let i = 9; i >= 0; i--) {
    const q = u - tail * i / 9; if (q < 0) continue;
    const [px, py] = along(p, q), f = 1 - i / 10;
    x.fillStyle = `rgba(${col},${alpha * f * f})`;
    x.beginPath(); x.arc(px, py, lw(size * (.35 + .65 * f)), 0, 7); x.fill();
  }
  const [hx, hy] = along(p, u);
  const g = x.createRadialGradient(hx, hy, 0, hx, hy, lw(size * 4));
  g.addColorStop(0, `rgba(${col},${.5 * alpha})`); g.addColorStop(1, `rgba(${col},0)`);
  x.fillStyle = g; x.beginPath(); x.arc(hx, hy, lw(size * 4), 0, 7); x.fill();
  x.globalCompositeOperation = "source-over";
}

const COLI = {S: 0, F: 1, T: 2, G: 3, R: 4, O: 5};
let born = 0, HOV = null;   // HOV: the box (or "col:X" column) under the pointer, lit so it reads as clickable
function draw(t) {
  screen(); sky(t);
  world();
  const rel = related(), dimOf = n => rel && !rel.has(n.id);
  const colFocus = focus.t === "col" ? focus.c : null;
  const show = c => clamp((t - born - COLI[c] * 220) / 700);   // columns appear left to right on load
  // column headers
  const m = ease(M);
  for (const c of COLS) {
    const on = !rel && (!colFocus || colFocus === c.c), f = FAR[c.c], cnt = N.filter(n => n.c === c.c && n.kind !== "pend").length;
    let fy = f ? (f.ry ? f.y - f.ry - 60 : f.y - 230) : c.t - 86;
    if (c.c === "T") { const top = Math.min(...N.filter(n => n.kind === "bot").map(n => n.fy)); if (isFinite(top)) fy = Math.min(fy, top - 56); }   // above the top trader
    const hx = f ? f.x + (c.x - f.x) * m : c.x, hy = fy + (c.t - 46 - fy) * m;
    x.globalAlpha = show(c.c);
    txt(`${c.n} ${c.zh}`, hx, hy, `600 17px ${SANS}`, on ? C.ink : "#4a3f36", "center");
    const tb = N.filter(n => n.kind === "bot"), nBench = tb.filter(n => isBench(n.b)).length;
    txt(c.c === "G" ? c.en : c.c === "O" ? (lastRace() ? lastRace().replace("（日本時間）", "") : "交不交易 · 做多還是做空") : c.c === "T" ? `${tb.length - nBench} 個交易員${nBench ? ` · ${nBench} 個對照組` : ""}` : `${c.en} · ${cnt}`, hx, hy + 20, `500 10px ${c.c === "T" || c.c === "O" ? SANS : MONO}`, on ? C.amber : "#3a302a", "center");
  }
  x.globalAlpha = 1;
  // lines
  const wave = ((t - born) % 6500) / 1000;   // a decision sweeps left to right every 6.5 s
  for (const e of E) {
    const lit = edgeLit(e, rel), dim = rel ? !lit : colFocus ? !(e.a.c === colFocus || e.b.c === colFocus) : false;
    const grow = clamp((t - born - COLI[e.a.c] * 220 - 300) / 900);
    if (!grow) continue;
    x.globalAlpha = (dim ? .1 : lit ? 1 : e.k === "use" ? .26 + (e.w || .2) * 1.2 : .45) * grow;
    x.strokeStyle = e.k === "veto" ? C.red : lit ? C.amber : e.k === "use" ? "#c0783e" : "#6a5444";
    x.lineWidth = lw(lit ? 1.6 : 1);
    if (e.k === "veto") x.setLineDash([4, 5]);
    if (lit) { x.shadowColor = C.amber; x.shadowBlur = 10; }
    x.beginPath(); e.p.forEach(([px, py], i) => i ? x.lineTo(px, py) : x.moveTo(px, py)); x.stroke();
    x.setLineDash([]); x.shadowBlur = 0; x.globalAlpha = 1;
    if (dim || e.k === "veto" || grow < 1) continue;
    // slow ambient comets on every line, brighter on the lit path
    const u = ((t / (lit ? 1500 : 4200)) + e.ph) % 1;
    comet(e.p, u, lit ? "255,214,160" : "220,140,80", lit ? 2.6 : 1.5, lit ? .12 : .08, lit ? 1 : .5);
    // the sweep: each column's lines fire after the one before
    if (!rel) {
      const w = (wave - COLI[e.a.c] * .85) / .9;
      if (w > 0 && w < 1) comet(e.p, w, "255,236,205", 2.8, .16, Math.sin(w * Math.PI));
    }
  }
  // boxes
  for (const n of N) {
    const a = show(n.c); if (!a) continue;
    const dim = dimOf(n) || (colFocus && n.c !== colFocus && !rel), sel = focus.t === "node" && focus.id === n.id, lit = rel?.has(n.id);
    if (n.kind === "gpt") { drawCore(n, t, sel || lit || focus.t === "all" || colFocus === "G", dim ? .35 : 1); continue; }
    const hov = HOV === n.id || HOV === "col:" + n.c;
    const base = a * (HOV === n.id ? 1 : dim ? (hov ? .6 : .34) : n.off && !sel ? .58 : 1);
    if (m < .98) dot(n, t, base * (1 - m), sel, lit, HOV === n.id);
    if (m < .02) continue;
    x.globalAlpha = base * m;
    const l = n.x - n.w / 2, tp = n.y - n.h / 2;
    x.fillStyle = sel ? "rgba(40,22,10,.92)" : C.box; x.fillRect(l, tp, n.w, n.h);
    x.strokeStyle = sel ? C.amber : lit ? "#6e5442" : C.line; x.lineWidth = lw(1);
    if (n.kind === "pend") x.setLineDash([3, 3]);
    x.strokeRect(l, tp, n.w, n.h); x.setLineDash([]);
    corners(n, sel || HOV === n.id ? C.cream : lit || hov ? C.amber : C.corner);
    if (sel) {
      x.shadowColor = C.amber; x.shadowBlur = 24 + 8 * Math.sin(t / 300);
      x.strokeStyle = "rgba(255,170,90,.55)"; x.strokeRect(l - 3, tp - 3, n.w + 6, n.h + 6); x.shadowBlur = 0;
    }
    const pad = 12;
    if (n.kind === "bot") {
      x.fillStyle = n.b.color; x.fillRect(l + pad, tp + 15, 8, 8);
      txt(n.en, l + pad + 14, tp + 19, `700 12px ${MONO}`, C.cream);
      txt(n.st, l + n.w - pad, tp + 19, `500 11px ${MONO}`, n.eq == null ? C.dim : n.eq >= RaceModel.startOf(n.b) ? C.up : C.red, "right");
      txt(n.zh, l + pad + 14, tp + 40, `600 14px ${SANS}`, C.ink);
      if (isBench(n.b)) tagBox("對照組", l + pad + 14 + (x.font = `600 14px ${SANS}`, x.measureText(n.zh).width) + 8, tp + 40);
      const s2 = bot2(n.b); txt(s2.length > 18 ? s2.slice(0, 18) + "…" : s2, l + pad + 14, tp + 62, `400 12px ${SANS}`, "#b8a898");
      txt(bot3(n.b), l + pad + 14, tp + 80, `400 11px ${SANS}`, C.dim);
    } else {
      const big = n.kind === "src" || n.kind === "risk" || n.kind === "out", small = n.kind === "fac";
      txt(n.zh, l + pad, tp + (big ? 19 : small ? 11 : 14), `600 ${big ? 14 : 13}px ${SANS}`, n.veto ? C.red : C.ink);
      txt(n.en, l + pad, tp + (big ? 37 : small ? 23 : 28), `500 8.5px ${MONO}`, C.dim);
      if (n.st) txt(n.st, l + n.w - pad, tp + (big ? 19 : small ? 15 : 14), `500 10px ${MONO}`, n.st === "禁止" ? C.red : n.st === "未接" || n.off ? "#5a4e45" : n.kind === "out" ? n.col : C.amber, "right");
    }
    x.globalAlpha = 1;
  }
}

// far view: a glowing point sized by how much the traders rely on it, with its name beside it
function dot(n, t, a, sel, lit, hov) {
  if (a < .01) return;
  const r = n.dr, col = n.kind === "bot" ? n.b.color : n.kind === "out" ? n.col : n.veto ? C.red : n.off ? "#6a5a4c" : n.kind === "fac" && !n.imp ? "#c9b49a" : n.kind === "src" ? "#ffe3bf" : C.amber;
  x.globalAlpha = a;
  if (!n.off) {
    x.globalCompositeOperation = "lighter";
    const R = r * (3.2 + .4 * Math.sin(t / 700 + n.gy)), g = x.createRadialGradient(n.x, n.y, 0, n.x, n.y, R);
    const rgb = n.veto ? "255,95,109" : n.kind === "bot" ? "255,190,120" : "255,169,92";
    g.addColorStop(0, `rgba(${rgb},${sel || hov ? .55 : .3})`); g.addColorStop(1, `rgba(${rgb},0)`);
    x.fillStyle = g; x.beginPath(); x.arc(n.x, n.y, R, 0, 7); x.fill();
    x.globalCompositeOperation = "source-over";
  }
  x.beginPath(); x.arc(n.x, n.y, r, 0, 7);
  if (n.off || n.kind === "pend") { x.strokeStyle = col; x.lineWidth = lw(1.2); if (n.kind === "pend") x.setLineDash([2, 3]); x.stroke(); x.setLineDash([]); }
  else { x.fillStyle = col; x.fill(); }
  if (n.kind === "bot") { x.fillStyle = "#fff5e6"; x.beginPath(); x.arc(n.x, n.y, r * .38, 0, 7); x.fill(); }
  if (sel || hov || lit) { x.strokeStyle = sel || hov ? C.cream : C.amber; x.lineWidth = lw(1.2); x.beginPath(); x.arc(n.x, n.y, r + 5, 0, 7); x.stroke(); }
  const big = n.kind === "bot" || n.kind === "src" || n.kind === "risk" || n.kind === "out";
  if (n.kind !== "pend" || hov) txt(n.zh, n.x + r + 7, n.y, `${big ? 600 : 500} ${n.kind === "bot" ? 17 : big ? 14 : 11.5}px ${SANS}`, hov || sel ? C.cream : n.veto ? C.red : big || n.imp ? C.ink : C.dim);
  if (n.kind === "out") txt(n.st, n.x + r + 7, n.y + 17, `500 10px ${MONO}`, n.off ? C.dim : n.col);
  if (n.kind === "bot") {
    const b = n.b, bx = n.x + r + 7, d = n.eq == null ? null : n.eq - RaceModel.startOf(b), bench = isBench(b);
    if (bench) { x.font = `600 17px ${SANS}`; const w = x.measureText(n.zh).width; tagBox("對照組", bx + w + 8, n.y); }
    txt(bot2(b), bx, n.y + 21, `400 13px ${SANS}`, hov || sel ? C.ink : "#c8b8a6");
    txt(bot3(b), bx, n.y + 39, `400 12px ${SANS}`, C.dim);
    txt(n.eq == null ? `${RaceModel.stateOf(S, n.b).label} · 還沒有紀錄` : `${money(n.eq)} U　${d >= 0 ? "+" : "−"}${money(Math.abs(d))}`, bx, n.y + 57, `500 12px ${MONO}`, n.eq == null ? C.dim : d >= 0 ? C.up : C.red);
  }
  x.globalAlpha = 1;
}

// the AI core as a spinning accretion disk: back half, bent light over the top, shadow, front half
function drawCore(n, t, on, a) {
  const cx = n.x, cy = n.y, tilt = .3, s = t / 1000, glow = on ? 1 : .7;
  x.save(); x.globalAlpha = a;
  const g = x.createRadialGradient(cx, cy, 20, cx, cy, 230);
  g.addColorStop(0, `rgba(255,170,90,${.22 * glow})`); g.addColorStop(.5, `rgba(160,70,24,${.08 * glow})`); g.addColorStop(1, "rgba(0,0,0,0)");
  x.fillStyle = g; x.beginPath(); x.arc(cx, cy, 230, 0, 7); x.fill();
  const streaks = (front) => {
    x.save(); x.beginPath(); front ? x.rect(cx - 300, cy, 600, 300) : x.rect(cx - 300, cy - 300, 600, 300); x.clip();
    x.globalCompositeOperation = "lighter";
    for (const d of DISK) {
      const th = d.a + s * 3.2 * Math.pow(60 / d.r, 1.5);   // inner streaks orbit faster
      const mid = th - d.len / 2, beam = .5 + .5 * Math.cos(mid - Math.PI);   // left side comes toward us: brighter
      const u = Math.min(1, (.25 + .75 * beam) * d.b * (1.25 - (d.r - 54) / 220) * glow);
      const [r, gg, b] = heat(u);
      x.strokeStyle = `rgba(${r},${gg},${b},${.18 + .6 * u})`; x.lineWidth = lw(d.w);
      const rx = 50 + (d.r - 54) * .85;   // keeps the disk inside the gap between the traders and risk
      x.beginPath(); x.ellipse(cx, cy, rx, rx * tilt, 0, th - d.len, th); x.stroke();
    }
    x.restore();
  };
  streaks(false);
  // light from the far side of the disk, bent up and over the shadow
  x.save(); x.globalCompositeOperation = "lighter";
  for (let i = 0; i < 14; i++) {
    const r = 47 + i * 2.6, sp = s * (1.4 - i * .05) + i;
    x.strokeStyle = `rgba(255,${190 - i * 6},${120 - i * 6},${(.34 - i * .02) * glow})`; x.lineWidth = lw(.9);
    x.beginPath(); x.arc(cx, cy - 4, r, Math.PI + .12 + (Math.sin(sp) * .06), Math.PI * 2 - .12); x.stroke();
  }
  x.restore();
  // shadow and photon ring
  const sh = x.createRadialGradient(cx, cy, 30, cx, cy, 50); sh.addColorStop(0, "#000"); sh.addColorStop(.8, "#000"); sh.addColorStop(1, "rgba(0,0,0,0)");
  x.fillStyle = sh; x.beginPath(); x.arc(cx, cy, 50, 0, 7); x.fill();
  x.strokeStyle = `rgba(255,236,206,${.75 * glow})`; x.lineWidth = lw(1.2); x.shadowColor = C.amber; x.shadowBlur = 14;
  x.beginPath(); x.arc(cx, cy, 44, 0, 7); x.stroke(); x.shadowBlur = 0;
  streaks(true);
  // faint lensing ring, the grey halo around the whole thing
  x.strokeStyle = "rgba(170,180,200,.12)"; x.lineWidth = lw(6);
  x.beginPath(); x.arc(cx, cy, 128, 0, 7); x.stroke();
  x.restore();
  x.globalAlpha = a;
  txt("GPT-6.3 · ASTRA", cx, cy + 92, `600 13px ${MONO}`, C.cream, "center");
  txt(n.st, cx, cy + 112, `500 11px ${MONO}`, n.aiOn ? C.up : C.amber, "center");
  x.globalAlpha = 1;
}

// ---------- readout (top left) and caption (bottom), Kerr style ----------
// the old Astra has no weights (its rules were written in words), so it shows none
const wt = w => w == null ? "（沒有權重）" : w.toFixed(2);
const kv = rows => `<div class="kv">${rows.map(([k, v, c]) => `<span>${esc(k)}</span><em class="${c || ""}">${v}</em>`).join("")}</div>`;
// type the strip out like code: every text node is emptied, then refilled one character at a time behind a caret
let typing = 0;
function typeOut(root) {
  const id = ++typing, nodes = [], w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) if (w.currentNode.textContent.trim()) nodes.push([w.currentNode, window.I18N ? I18N.tr(w.currentNode.textContent) : w.currentNode.textContent]);
  nodes.forEach(([n]) => n.textContent = "");
  const car = document.createElement("span"); car.className = "tcar";
  let i = 0, k = 0;
  (function step() {
    if (id !== typing) { car.remove(); return; }
    if (i >= nodes.length) { setTimeout(() => car.remove(), 900); return; }
    const [n, full] = nodes[i];
    n.after(car);
    k += full.length > 12 ? 2 : 1; n.textContent = full.slice(0, k);
    if (k >= full.length) { i++; k = 0; setTimeout(step, 70); } else setTimeout(step, 26);
  })();
}
function modelPop() {
  const pop = $("#mpop"), ms = Object.entries(MODELS);
  if (!pop.hidden) { pop.hidden = true; return; }
  pop.innerHTML = `<h4>交易員問的是哪個 AI 模型</h4>` + (ms.length ? ms.map(([m, bs]) => `<div class="r"><span>${bs.map(b => esc(nameOf(b))).join("、")}</span><em>${esc(m)}</em></div>`).join("") : "這一場沒有交易員問 AI")
    + `<p>每個交易員的設定裡寫著它問哪個模型。換模型就是改這一格，下一場開跑時生效；對照組不問 AI。</p>`;
  pop.hidden = false;
}
document.addEventListener("click", ev => { if (ev.target.closest("#mdl")) { ev.stopPropagation(); modelPop(); } else if (!ev.target.closest("#mpop")) $("#mpop").hidden = true; }, true);
const jt = ts => ts ? new Date(ts).toLocaleString("zh-TW", {timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false}).replace(/\s+/g, " ") : "";
function lastRace() {   // "" while a race runs; otherwise which race the numbers come from
  if (MK !== "crypto" || S.race?.status === "running") return "";
  const r = S.race || {};
  if (!r.started_at) return "目前沒有比賽在跑";
  const a = jt(r.started_at), b = jt(r.finished_at || r.ends_at), same = a.split(" ")[0] === b.split(" ")[0];
  return `上一場 · 已結束 · ${a}–${same ? b.split(" ").pop() : b}（日本時間）`;
}
function readout() {
  const mk = MK === "us" ? "美股場" : "加密貨幣場";
  let rows = [], title = `ASTRA ARENA <b>${mk}</b>`, cap = ["", "", ""], extra = "", wide = "";
  const bots = N.filter(n => n.kind === "bot"), facs = N.filter(n => n.kind === "fac");
  const race = MK === "us" ? ["待命 · 美股場還沒開跑", "d"] : S.race?.status === "running" ? ["比賽中", "g"] : S.race?.status === "finished" && MK === "crypto" ? [lastRace().replace("上一場 · 已結束 · ", "上一場已結束 · "), "y"] : ["待命", "d"];
  if (focus.t === "all") {
    rows = [["因子", `${facs.length}（${facs.filter(n => n.off).length} 個未接）`], ["交易員", `${bots.filter(n => !isBench(n.b)).length}${bots.some(n => isBench(n.b)) ? "（另有 1 個對照組）" : ""}`], ["待上線策略", `${N.filter(n => n.kind === "pend").length}`],
      ["比賽", race[0], race[1]], ["AI", NB.gpt.aiOn ? "GPT-6.3 已接上" : "GPT-6.3 · 示範中不問 AI", NB.gpt.aiOn ? "g" : "y"]];
    cap = ["全景 · OVERVIEW", "一個策略 = 一組因子 = 一個 bot。每 5 分鐘，數據從左到右走一輪。", "點任何一欄或一格放大 · 拖曳移動 · Esc 退回"];
    const nT = bots.filter(n => !isBench(n.b)).length, nB = bots.filter(n => isBench(n.b)).length, nP = N.filter(n => n.kind === "pend").length;
    const cell = (v, l, c = "") => `<div class="cell"><b class="${c}">${v}</b><span>${l}</span></div>`;
    wide = `<div class="cells">`   // the site's name is already the sidebar logo; the market is the switch on the right
      + cell(nT, `交易員${nB ? ` · 另有 ${nB} 個對照組` : ""}`)
      + cell(facs.length, `因子 · ${facs.filter(n => n.off).length} 個未接`)
      + (nP ? cell(nP, "待上線策略", "d") : "")
      + cell(race[0], "比賽", "t " + race[1])
      + (() => { const ms = Object.keys(MODELS), one = ms.length === 1;
          return `<div class="cell mdl" id="mdl"><b class="t ${NB.gpt.aiOn ? "g" : "y"}">${ms.length ? (one ? esc(ms[0]) : `${ms.length} 個模型`) : "示範中不問 AI"}<i>▾</i></b><span>AI 模型 · ${NB.gpt.aiOn ? "已接上" : "還沒接上"}</span></div>`; })() + "</div>";
  } else if (focus.t === "col") {
    const c = COLS.find(z => z.c === focus.c);
    title = `${c.n} ${c.zh} <b>${c.en}</b>`;
    const T = {
      S: [["數據源", `${N.filter(n => n.kind === "src").length} 個`], ["權限", "只讀，不能下單", "g"], ["未接", N.filter(n => n.kind === "src" && n.off).map(n => n.zh).join("、") || "—", "d"]],
      F: [["因子", `${facs.length} 個`], ["有交易員在用", `${facs.filter(n => E.some(e => e.a === n && e.k === "use")).length} 個`], ["禁止條件", `${facs.filter(n => n.veto).length} 個`, "r"], ["未接", `${facs.filter(n => n.off).length} 個`, "d"]],
      T: [["交易員", bots.filter(n => !isBench(n.b)).map(n => esc(n.zh)).join("、")], ["對照組", bots.filter(n => isBench(n.b)).map(n => `${esc(n.zh)}（開賽買了就放著）`).join("、") || "—", "d"], ["待上線", `${N.filter(n => n.kind === "pend").length} 個，沒有成績`, "d"], ["本金", "每人 10,000 U Demo 資金"]],
      G: [], R: riskRows(), O: N.filter(n => n.kind === "out").map(n => [n.zh, n.st, n.off ? "d" : ""]).concat([["漏跑", `${OUT.missed} 輪（照實記，不補）`, "d"]]),
    }[c.c];
    rows = T;
    cap = [`${c.n} ${c.zh}`, {S: "AI 只讀這些地方的數字，不能下單。", F: "因子 = AI 看的每一種數字。一格一種。", T: "同一批因子，配上不同的規則，就是不同性格的交易員。", G: "", R: "最後一關是寫死的規則，AI 改不了。每一筆都記帳。", O: "每一輪最後只會是這 4 種之一。數字是從真實紀錄數出來的。"}[c.c], "點一格看真實數字 · Esc 退回全景"];
  } else {
    const n = NB[focus.id];
    title = `${esc(n.zh)} <b>${esc(n.en)}</b>`;
    if (n.kind === "fac") {
      const f = n.f, who = bots.filter(b => f.id in (b.b.factors || {})), no = bots.filter(b => (b.b.vetoes || []).includes(f.id));
      rows = [["數據來源", esc(NB["s:" + srcOf(f)]?.zh || "—")], ["現在讀數", rd[f.id] ? esc(rd[f.id]) : n.off ? "數據還沒接上" : "—（還沒有紀錄）", rd[f.id] ? "g" : "d"],
        ["誰在看", who.length ? who.map(b => `${esc(b.zh)} ${wt(b.b.factors[f.id])}`).join("、") : "沒有", who.length ? "" : "d"],
        ["禁止條件", no.length ? `${esc(f.veto_label || "碰到就不買")} → ${no.map(b => esc(b.zh)).join("、")} 不買` : "不是，只拿來加分", no.length ? "r" : "d"]];
      cap = ["因子 · FACTOR", esc(f.plain), "點旁邊的格子繼續看 · Esc 退回"];
    } else if (n.kind === "bot") {
      const b = n.b, fsn = Object.entries(b.factors || {}).map(([id, w]) => `${esc(NB["f:" + id]?.zh || id)}${w == null ? "" : " " + wt(w)}`);
      rows = [["個性", esc(b.card?.tagline || "—")], ["看的因子", fsn.join("、") || "不看任何因子"], ["禁止條件", (b.vetoes || []).map(id => esc(NB["f:" + id]?.f.veto_label || NB["f:" + id]?.zh || id)).join("、") || "—", b.vetoes?.length ? "r" : "d"],
        ["問 AI", isBench(b) ? "不問，開賽買了就不動" : asksAI(b) ? "會" : "不會（示範設定：訊號亮就照規則成交）"], ["帳本", n.eq == null ? "待命 · 還沒跑就沒成績" : `${money(n.eq)} U${b.replay_only ? "（9–10 月真實紀錄）" : ""}`, n.eq == null ? "d" : n.eq >= RaceModel.startOf(b) ? "g" : "r"]];
      extra = `<a class="back" data-go="/card.html?bot=${encodeURIComponent(b.id)}">看策略卡 →</a> `;
      cap = ["交易員 · TRADER", esc(b.card?.summary || b.card?.tagline || ""), "Esc 退回"];
    } else if (n.kind === "src") {
      const fsn = facs.filter(z => srcOf(z.f) === n.src).map(z => esc(z.zh));
      rows = [["提供因子", fsn.join("、")], ["權限", "只讀，不能下單", "g"], ["狀態", n.off ? "還沒接上" : "已接上", n.off ? "d" : "g"]];
      cap = ["數據源 · DATA", "AI 只讀這裡的數字，不能下單。", "Esc 退回"];
    } else if (n.kind === "pend") {
      rows = [["會用到", (n.p.factors || []).map(id => esc(NB["f:" + id]?.zh || id)).join("、")], ["狀態", "待上線 · 沒有成績", "d"]];
      cap = ["待上線策略", "還沒寫成交易員，所以沒有成績，也不放數字。", "Esc 退回"];
    } else if (n.kind === "gpt") {
      rows = [["決定", "買不買、買多少"], ["改不了", "停損和風控（程式寫死）", "r"], ["狀態", n.aiOn ? "已接上" : "示範設定：訊號亮就照規則成交，這幾場不問 AI", n.aiOn ? "g" : "y"], ["不問 AI", "BTC / SPY 基準"]];
      cap = ["AI 判斷 · GPT-6.3", "交易員的分數過了門檻，才把數字交給 GPT-6.3。", "Esc 退回"];
    } else if (n.kind === "out") {
      const who = id => [...new Set(OUT.evs.filter(e => OUT.oc(e) === id).map(e => NB["b:" + e.bot]?.zh || e.bot))].map(esc).join("、") || "還沒有";
      rows = {
        "o:long": [["次數", n.st, n.n ? "g" : "d"], ["怎麼賺", "先買進，漲了再賣掉"], ["誰做過", who("long")]],
        "o:short": [["狀態", !OUT.shortOn ? (MK === "us" ? "美股場不做空" : "風控沒開放") : OUT.shorters.length ? `${n.n} 筆` : "已開放 · 還沒有交易員設定做空", n.off ? "d" : ""],
          ["怎麼賺", "先賣出（模擬借來賣），跌了再買回來"], ["怎麼模擬", "永續合約 1 倍，不加槓桿；資金費照實算"], ["風控", "一筆最多虧、一天最多虧，跟做多一樣", "r"],
          ["誰會做空", OUT.shorters.map(b => esc(b.name_hant || b.name)).join("、") || "還沒有", OUT.shorters.length ? "" : "d"]],
        "o:close": [["次數", n.st, n.n ? "y" : "d"], ["什麼時候", "停損、停利、抱太久，或出場條件成立"], ["誰做過", who("close")]],
        "o:none": [["次數", n.st], ["沒信號 / 拿著", "分數沒過門檻，或手上拿著不動"], ["被擋下", `${OUT.blocked} 輪：想做，但碰到風控或禁止條件（AI 改不了）`, OUT.blocked ? "r" : "d"], ["漏跑", `${OUT.missed} 輪（不補）`, "d"]],
      }[n.id];
      cap = ["結果 · RESULT", {"o:long": "做多：先買，漲了賣掉就賺，跌了就虧。", "o:short": "做空：先賣，跌了買回來就賺，漲了就虧。只在模擬帳上做。", "o:close": "把手上的賣掉，這一筆的賺賠就定了。", "o:none": "大部分時間的結果是不交易。被擋下的也算在這裡，照實記。"}[n.id], "Esc 退回"];
    } else {
      rows = riskRows(n.id);
      cap = ["風控 · 帳本", {"r:gate": "不管 AI 怎麼說，碰到這些規則就攔下。", "r:eng": "只在模擬帳上成交，不接真錢。", "r:led": "每一筆都記下來，只能加，不能改。"}[n.id], "Esc 退回"];
    }
    if (focus.t === "node") extra += `<a class="back" data-back>← 退回</a>`;
  }
  if (focus.t === "col") extra = `<a class="back" data-back>← 全景</a>`;
  $("#ro").classList.toggle("wide", !!wide); if (typeof alignTop === "function") alignTop();
  if (!wide) $("#mpop").hidden = true;
  $("#ro").innerHTML = wide || `<h1>${title}</h1>${kv(rows)}${extra}`;
  if (wide && wide !== typed) { typed = wide; typeOut($("#ro")); }
  $("#ro").querySelectorAll("[data-back]").forEach(a => a.onclick = () => { stopTour(); back(); });
  $("#ro").querySelectorAll("[data-go]").forEach(a => a.onclick = () => go(a.dataset.go));
  if (tour.on) cap[0] = `導覽 ${tour.i + 1}/${TOUR.length} · ${cap[0]}`;
  // the box only teaches how to use the page; what things mean is in the readout at the top left
  // a phone has no Esc key and pans with a finger: say it that way there
  const ph = isM();
  cap[1] = tour.on ? "正在自動帶你走一遍。<b>碰任何地方</b>就停下來，換你自己點。"
    : focus.t === "all" ? (ph ? "<b>點任何一欄</b>放大看 · <b>左右滑</b>移動 · <b>兩指</b>縮放" : "<b>點任何一欄</b>放大看 · <b>拖曳</b>移動 · <b>＋ －</b>縮放<br>不知道從哪開始？按下面的 <b>▶ 導覽</b>")
    : focus.t === "col" ? (ph ? "<b>點裡面任何一格</b>看它的細節 · 點空白處回到全景" : "<b>點裡面任何一格</b>看它的細節 · <b>Esc</b> 回到全景")
    : ph ? "上面是這一格的說明 · 按 <b>← 退回</b> 回上一層" : "左上角是這一格的說明 · <b>Esc</b> 或 <b>← 退回</b> 回上一層";
  cap[2] = "";
  if ($("#cap-s").innerHTML !== cap[1]) { const c = $("#cap"); c.classList.remove("pop"); void c.offsetWidth; c.classList.add("pop"); }   // new text slides in
  $("#cap-k").textContent = cap[0]; $("#cap-s").innerHTML = cap[1]; $("#cap-s").style.display = cap[1] ? "" : "none"; $("#cap-h").textContent = cap[2]; $("#cap-h").hidden = !cap[2];
}
function riskRows(id) {
  const r = S.risk || {}, eqs = N.filter(n => n.kind === "bot").map(n => `${esc(n.zh)} ${n.eq == null ? "待命" : money(n.eq)}`).join("、");
  if (id === "r:eng") return [["手續費", `${((r.paper?.fee_bps ?? 10) / 100).toFixed(2)}%`], ["滑價", `${((r.paper?.slippage_bps ?? 2) / 100).toFixed(2)}%`], ["真錢", "不接", "g"]];
  if (id === "r:led") return [["帳上", eqs], ["規則", "只追加 · 每筆有 ✓出處"]];
  return [["一筆最多虧", `${r.max_loss_per_trade_usdt} U`, "r"], ["一天最多虧", `${r.max_daily_loss_usdt} U`, "r"], ["一筆最多用本金", `${r.max_position_pct}%`], ["價差超過", `${((r.paper?.max_spread_bps ?? 15) / 100).toFixed(2)}% 不買`]];
}

// ---------- camera ----------
function setFocus(f) {
  focus = f;
  const m = isM();
  if (f.t === "all") Object.assign(tgt, m ? {x: HOME.x + 80, y: HOME.y, k: HOME.k * VW / 1920 * 1.15} : HOME);
  else if (f.t === "col") {
    const c = COLS.find(z => z.c === f.c), w = c.r - c.l + 60, h = c.b - c.t + 120;
    const k = m ? Math.min(3, (VW - 40) / w, 700 / h) : Math.min(3, 1000 / w, 760 / h);
    Object.assign(tgt, m ? {k, x: c.x, y: c.y + 30 / k} : {k, x: c.x - 120 / k, y: c.y - 20 / k});
  } else if (m) {
    const n = NB[f.id], k = n.kind === "gpt" ? 1.2 : Math.min(2, (VW - 60) / Math.max(n.w || 220, 220));
    Object.assign(tgt, {k, x: n.gx, y: n.gy + 60 / k});
  } else {
    // a source or a factor sits left of screen centre, so the traders it feeds stay in view
    const n = NB[f.id], k = n.kind === "gpt" ? 2.1 : n.kind === "bot" ? 1.7 : n.kind === "src" || n.kind === "fac" ? 1.45 : 2;
    Object.assign(tgt, {k, x: n.kind === "src" || n.kind === "fac" ? n.gx + 300 / k : n.gx - 280 / k, y: n.gy + 40 / k});
  }
  readout();
}
function back() {
  if (focus.t === "node") setFocus(NB[focus.id].kind === "gpt" ? {t: "all"} : {t: "col", c: NB[focus.id].c});
  else setFocus({t: "all"});
}
function hit(p) {
  const w = toWorld(p.x, p.y);
  const far = M < .5;
  // far: a dot or its name label; near: the card
  const inDot = n => w.x > n.x - n.dr - 10 && w.x < n.x + n.dr + (n.kind === "fac" ? 70 : 95) && Math.abs(w.y - n.y) < n.dr + 9;
  const n = N.find(n => n.kind === "gpt" ? Math.hypot((w.x - n.x) / 1.6, w.y - n.y) < 95 : far ? inDot(n) : Math.abs(w.x - n.x) <= n.w / 2 && Math.abs(w.y - n.y) <= n.h / 2);
  if (n) return {n};
  const c = far ? COLS.find(c => { const f = FAR[c.c]; return f && f.rx && ((w.x - f.x) / (f.rx + 50)) ** 2 + ((w.y - f.y) / (f.ry + 70)) ** 2 < 1; })
    : COLS.find(c => w.x > c.l - 30 && w.x < c.r + 30 && w.y > c.t - 70 && w.y < c.b + 30);
  return c ? {c} : {};
}

// ---------- tour (stops as soon as you touch anything) ----------
const tour = {on: false, i: 0, timer: null};
let TOUR = [];
function tourSteps() {
  const firstFac = N.find(n => n.kind === "fac" && E.some(e => e.a === n && e.k === "use"));
  const firstBot = N.find(n => n.kind === "bot" && !isBench(n.b));
  return [{t: "all"}, {t: "col", c: "S"}, {t: "col", c: "F"}, firstFac && {t: "node", id: firstFac.id}, {t: "col", c: "T"}, firstBot && {t: "node", id: firstBot.id}, {t: "node", id: "gpt"}, {t: "col", c: "R"}, {t: "node", id: "r:gate"}, {t: "col", c: "O"}, {t: "node", id: "o:short"}].filter(Boolean);
}
function startTour() { TOUR = tourSteps(); tour.on = true; tour.i = 0; $("#b-tour").classList.add("on"); $("#b-tour").textContent = "⏸ 導覽"; stepTour(); }
function stepTour() { if (!tour.on) return; setFocus(TOUR[tour.i]); clearTimeout(tour.timer); tour.timer = setTimeout(() => { tour.i = (tour.i + 1) % TOUR.length; stepTour(); }, tour.i === 0 ? 4500 : 5200); }
function stopTour() { if (!tour.on) return; tour.on = false; clearTimeout(tour.timer); $("#b-tour").classList.remove("on"); $("#b-tour").textContent = "▶ 導覽"; readout(); }

// ---------- input ----------
const stage = document.getElementById("stage");
const P = ev => { const r = stage.getBoundingClientRect(), k = r.width / VW; return {x: (ev.clientX - r.left) / k, y: (ev.clientY - r.top) / k}; };
let drag = null;
// a click counts as a drag only after 6 real screen pixels: the map is shown at about 1/3 size in the
// one-page site, so a stage-pixel threshold turned every slightly shaky click into a tiny drag
cv.addEventListener("mousedown", ev => { drag = {p: P(ev), cx: ev.clientX, cy: ev.clientY, x: tgt.x, y: tgt.y, moved: false}; });
addEventListener("mousemove", ev => {
  if (!drag) { const h = ev.target === cv ? hit(P(ev)) : {}; HOV = h.n?.id || (h.c ? "col:" + h.c.c : null); cv.style.cursor = h.n || h.c ? "pointer" : "grab"; return; }
  const p = P(ev), dx = p.x - drag.p.x, dy = p.y - drag.p.y;
  if (drag.moved || Math.hypot(ev.clientX - drag.cx, ev.clientY - drag.cy) > 6) { drag.moved = true; stopTour(); cv.classList.add("drag"); tgt.x = drag.x - dx / cam.k; tgt.y = drag.y - dy / cam.k; cam.x = tgt.x; cam.y = tgt.y; }
});
addEventListener("mouseup", ev => {
  if (!drag) return;
  const moved = drag.moved; drag = null; cv.classList.remove("drag");
  if (moved || !ev.target.closest("#sky")) return;
  stopTour();
  const h = hit(P(ev));
  if (h.n) setFocus({t: "node", id: h.n.id});
  else if (h.c && !(focus.t === "col" && focus.c === h.c.c)) setFocus(h.c.c === "G" ? {t: "node", id: "gpt"} : {t: "col", c: h.c.c});
  else back();
});
// Pinch (ctrl + wheel) zooms around the pointer; a plain wheel still scrolls the one-page site.
cv.addEventListener("wheel", ev => {
  if (!ev.ctrlKey) return;
  ev.preventDefault(); stopTour();
  const p = P(ev), w = toWorld(p.x, p.y), k = Math.max(.6, Math.min(5, tgt.k * Math.exp(-ev.deltaY * .01)));
  tgt.k = k; tgt.x = w.x - (p.x - SX) / k; tgt.y = w.y - (p.y - SY) / k;
}, {passive: false});
let tp = null;
const tDist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
cv.addEventListener("touchstart", ev => {
  if (!isM()) return;
  const t = ev.touches, k = stage.getBoundingClientRect().width / VW;
  if (t.length === 1) tp = {x: t[0].clientX, y: t[0].clientY, tx: tgt.x, ty: tgt.y, k, moved: false};
  else if (t.length === 2) { stopTour(); tp = {pinch: tDist(t), k0: tgt.k}; }
}, {passive: true});
cv.addEventListener("touchmove", ev => {
  if (!tp || !isM()) return;
  const t = ev.touches;
  if (tp.pinch && t.length === 2) { tgt.k = Math.max(.15, Math.min(5, tp.k0 * tDist(t) / tp.pinch)); return; }
  if (tp.pinch || t.length !== 1) return;
  const dx = (t[0].clientX - tp.x) / tp.k, dy = (t[0].clientY - tp.y) / tp.k;
  if (!tp.moved && Math.hypot(dx, dy) * tp.k < 8) return;
  if (!tp.moved) stopTour();
  tp.moved = true; tgt.x = tp.tx - dx / cam.k; tgt.y = tp.ty - dy / cam.k; cam.x = tgt.x; cam.y = tgt.y;
}, {passive: true});
cv.addEventListener("touchend", ev => { if (!ev.touches.length) tp = null; });
addEventListener("keydown", ev => { if (ev.key === "Escape") { stopTour(); back(); } });
$("#b-tour").onclick = () => tour.on ? stopTour() : startTour();
$("#b-all").onclick = () => { stopTour(); setFocus({t: "all"}); };
$("#b-in").onclick = () => { stopTour(); tgt.k = Math.min(5, tgt.k * 1.4); };
$("#b-out").onclick = () => { stopTour(); tgt.k = Math.max(isM() ? .15 : .6, tgt.k / 1.4); };
$("#mk").querySelectorAll("button").forEach(b => b.onclick = () => {
  if (b.dataset.m === MK) return;
  MK = b.dataset.m; const u = new URL(location.href); u.searchParams.set("m", MK); history.replaceState(null, "", u);
  if (Arena.EMBED) parent.postMessage({arenaMarket: MK}, location.origin);
  stopTour(); build(); marks(); born = performance.now() - 400; setFocus({t: "all"});
});
const marks = () => $("#mk").querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.m === MK));
function go(href) { if (Arena.EMBED) parent.postMessage({arenaGo: href}, location.origin); else location.href = href; }

// ---------- run ----------
function frame(t) {
  const e = t - born < 2600 ? .035 : .1;   // the opening pull-back from the core is slow
  cam.x += (tgt.x - cam.x) * e; cam.y += (tgt.y - cam.y) * e; cam.k += (tgt.k - cam.k) * e;
  const mt = focus.t !== "all" || tgt.k > 1.45 ? 1 : 0;   // any click in, or a manual zoom, turns dots into cards
  M += (mt - M) * .07; if (Math.abs(mt - M) < .002) M = mt;
  if (N.length) place();
  if (N.length) draw(t);
  requestAnimationFrame(frame);
}
Arena.fitStage(); fit();
let wasM = isM();
addEventListener("resize", () => { fit(); if (isM() !== wasM) { wasM = isM(); if (N.length) setFocus(focus); } });
// In the one-page site the strip and the market switch line up with the sidebar logo (design note):
// the logo's top is 24px down the window, so put their tops there, whatever the stage scale is.
// The strip and the switch are one bar, centred on the logo's text line (measured in the parent page; 39px if it cannot be read).
const BAR = 60;   // bar height, stage px (zoom.html .ro.wide / .mk)
function alignTop() {
  if (!document.documentElement.classList.contains("embed") || isM()) {   // a phone: the strip and the switch sit by CSS (zoom.html html.m)
    if (isM()) ["#mk", "#ro", "#mpop"].forEach(s => $(s).style.top = "");
    return;
  }
  let mid = 39;
  try { const r = parent.document.querySelector("#top .logo").getClientRects()[0], t = parent.document.querySelector("#top .logo").firstChild;
    const rg = parent.document.createRange(); rg.selectNodeContents(parent.document.querySelector("#top .logo")); const q = rg.getBoundingClientRect(); if (q.height) mid = q.top + q.height / 2; } catch {}
  const m = new DOMMatrix(getComputedStyle($("#stage")).transform), k = m.a || 1, y = (mid - m.f) / k - BAR / 2;
  $("#stage").style.overflow = "visible";
  $("#mk").style.top = y + "px";
  $("#ro").style.top = ($("#ro").classList.contains("wide") ? y : (24 - m.f) / k) + "px";
  $("#mpop").style.top = y + BAR + 10 + "px";
}
alignTop(); addEventListener("resize", () => { requestAnimationFrame(alignTop); setTimeout(alignTop, 120); });
// open close up on the AI core, then pull back to the whole map
Object.assign(cam, {x: 500, y: 0, k: 3.2}); Object.assign(tgt, cam);
Arena.readState().then(s => {
  S = s; build(); marks(); born = performance.now(); setFocus({t: "all"});
  if (params.get("tour") !== "0") setTimeout(() => { if (focus.t === "all" && !drag) startTour(); }, 2500);
}).catch(err => { $("#ro").textContent = "讀不到資料：" + err.message; });
requestAnimationFrame(frame);
setInterval(async () => {
  try { const n = await Arena.readState(); if ((n.events || []).length !== (S.events || []).length || n.race?.status !== S.race?.status) { S = n; build(); readout(); } } catch {}
}, 15000);
}
