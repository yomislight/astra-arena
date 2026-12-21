// Home · factor network, two markets (美股 / 加密貨幣).
// Every decision plays in four steps: ① 看資料 → ② 查禁止條件 → ③ 做決定 → ④ 記帳.
// Nodes, edges and numbers come from /api/state (bots/*/bot.json, config/factors.json,
// replay + live events). Bots without a ledger show 待命; pending strategies show 待上線.
"use strict";
const {esc, fmt, money, signed, equityAt, recognize, refAttrs} = Arena;
const $ = s => document.querySelector(s);
const W = 1620, H = 1004;
const GREEN = "#3ddc97", RED = "#ff6b78", AMBER = "#f5c26b", LEGACY_INK = "#a79cff";
const params = new URLSearchParams(location.search);
const BEAT_MS = Number(params.get("ms")) || 1800;
const MARKET = params.get("m") === "crypto" ? "crypto" : "us";

let S, M, F = [], FBY = {}, SRC = [], BOTS = [], PEND = [], PLAIN = {}, N = {}, E = [], dust = [];
let stories = [], si = 0, beat = 0, playing = params.get("pause") !== "1", live = false;
let selected = null, rects = [], timer = null;
const modal = Arena.installSourceModal();

// ---------- data helpers ----------
const botName = b => b.name_hant || b.name;
const hasLedger = b => !!(b.ledger && (b.ledger.fills || b.ledger.curve));
const botOf = id => BOTS.find(b => b.id === id);
// Legacy replay: Chicago (its own records). Crypto race: Japan time, like the other main screens. US race: New York.
const tz = e => botOf(e?.bot)?.replay_only ? "America/Chicago" : (botOf(e?.bot)?.market || MARKET) === "crypto" ? "Asia/Tokyo" : "America/New_York";
const tzName = e => ({"America/Chicago": "CT", "Asia/Tokyo": "日本"})[tz(e)] || "ET";
const srcOf = f => typeof f.source === "object" ? f.source[MARKET] : f.source;
const Y = y => 200 + (y - 200) * 0.8;          // squeeze the graph to free room for the narration
const story = () => stories[si];
const plainOf = st => st && (st.main.plain ? {...st.main.plain, d: st.main.plain.d || st.main.plain.g} : PLAIN[st.main.ref?.file]);
const litOf = st => {
  const e = st?.main;
  if (!e || e.type === "missed") return [];
  if (Array.isArray(e.factors_used)) return e.factors_used.filter(id => FBY[id]);
  if (Array.isArray(e.factors)) return e.factors.filter(id => FBY[id]);
  return recognize(e.text, F);
};
const fromText = st => !(st && (Array.isArray(st.main.factors) || Array.isArray(st.main.factors_used)));

function verdict(st) {
  const e = st.main, p = plainOf(st);
  if (e.type === "missed") return {t: "漏跑", c: RED};
  if (e.action === "open_long") return {t: `買入 ${e.symbol || ""}`.trim(), c: GREEN};
  if (e.action === "close") return {t: `賣出 ${e.symbol || ""}`.trim(), c: RED};
  if (p?.k === "hold") return {t: `繼續拿著 ${e.symbol || ""}`.trim(), c: GREEN};
  if (p?.k === "closed") return {t: "休市", c: "#c2c8d0"};
  if (p?.k === "block" && Array.isArray(e.vetoes_hit)) return {t: e.vetoes_hit.length ? "禁止條件擋下 · 不交易" : "風控攔截 · 不交易", c: RED};
  return {t: p?.k === "block" && /點差|拒絕成交/.test(p.g) ? "風控攔截 · 不交易" : "不交易", c: "#c2c8d0"};
}
function gateKind(st) {
  const p = plainOf(st), e = st.main;
  if (e.type === "missed") return "missed";
  if (p?.k) return p.k;
  return e.action === "no_trade" ? "block" : "pass";
}

// Decisions become stories; a fill joins the decision that caused it.
function buildStories(evs) {
  const out = [];
  for (const e of evs) {
    if (e.type === "fill") {
      const host = [...out].reverse().find(s => s.main.bot === e.bot && s.main.symbol === e.symbol && s.main.action === e.action && !s.fill);
      if (host) { host.fill = e; continue; }
    }
    out.push({main: e, fill: null});
  }
  return out;
}

// ---------- graph ----------
function build() {
  N = {}; E = [];
  const n = (id, o) => (N[id] = {id, ...o, y: Y(o.y)});
  const e = (a, b, o = {}) => E.push({a, b, ...o});
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const step = Math.min(125, 625 / Math.max(1, SRC.length - 1));
  SRC.forEach((s, k) => n(s.id, {l: s.name, s: s.sub, x: 95, y: 250 + k * step, kind: "src"}));
  F.forEach((f, k) => {
    const col = k % 3, row = Math.floor(k / 3);
    n(f.id, {l: f.name, f, x: 330 + col * 92 + (row % 2) * 38 + rnd() * 14, y: 245 + row * 128 + col * 24 + rnd() * 20, kind: "fac"});
    if (N[srcOf(f)]) e(srcOf(f), f.id, {faint: 1, src: 1});
  });
  n("core", {l: "GPT-6.3 ASTRA", s: "推理 · 讀因子寫理由", x: 860, y: 560, kind: "core"});
  const slots = {momentum: [1150, 300], conservative: [1235, 430], baseline: [1110, 560], legacy_astra: [1250, 700]};
  const free = [[1180, 960], [1000, 700], [1400, 960]];
  const pendPos = [[1040, 215], [1300, 215], [1330, 330], [1080, 430], [1340, 560], [1075, 830], [1205, 880], [1340, 810]];
  BOTS.forEach(b => {
    const [x, y] = slots[b.id.replace(/^crypto_/, "")] || free.shift() || [1000, 960];
    const st = b.replay_only ? 2 : 1, id = "bot:" + b.id;
    n(id, {kind: "bot", bot: b, l: botName(b), s: st === 2 ? "回放 9–10 月" : b.name_en, col: b.color, st, x, y});
    if (st === 1 && /6\.3/.test(b.model || "")) e("core", id, {col: b.color, dash: 1});
    Object.keys(b.factors || {}).forEach(f => N[f] && e(f, id, {col: b.color, ghost: st === 2}));
    (b.vetoes || []).forEach(f => N[f] && e(f, id, {col: RED, veto: 1}));
  });
  PEND.forEach((p, k) => {
    const [x, y] = pendPos[k] || [1000 + k * 30, 960];
    n("pend:" + p.id, {kind: "bot", pend: p, l: p.name, s: p.name_en, col: "#666", st: 0, x, y});
    (p.factors || []).forEach(f => N[f] && e(f, "pend:" + p.id, {off: 1}));
  });
  const coreIn = new Set();
  BOTS.filter(b => /6\.3/.test(b.model || "")).forEach(b => [...Object.keys(b.factors || {}), ...(b.vetoes || [])].forEach(f => coreIn.add(f)));
  coreIn.forEach(f => N[f] && e(f, "core", {faint: 1}));
  n("gate", {l: "RISK GATE", s: `${riskRuleCount()} 條規則 · 寫死`, x: 1500, y: 400, kind: "sh"});
  n("eng", {l: "PAPER ENGINE", s: "模擬撮合", x: 1500, y: 560, kind: "sh"});
  n("led", {l: "LEDGER", s: "只追加 · ✓出處", x: 1500, y: 720, kind: "sh"});
  BOTS.forEach(b => e("bot:" + b.id, "gate", {col: b.color, pipe: 1}));
  e("gate", "eng", {pipe: 1}); e("eng", "led", {pipe: 1});
  dust = Array.from({length: 420}, () => [rnd() * W, rnd() * H, rnd() * .13]);
}
function riskRuleCount() {
  const r = S.risk || {};
  return ["max_position_pct", "max_loss_per_trade_usdt", "max_daily_loss_usdt", "no_entry_when_market_closed"].filter(k => r[k] != null).length;
}

// What the current step lights up.
function scene() {
  const st = story();
  if (!st) return {st: null, focus: null, lit: new Set(), vetoes: new Set(), block: new Set(), pass: new Set()};
  const hot = "bot:" + st.main.bot, bot = botOf(st.main.bot);
  const lit = new Set(litOf(st)), vetoes = new Set(bot?.vetoes || []);
  const kind = gateKind(st);
  const hit = Array.isArray(st.main.vetoes_hit) ? st.main.vetoes_hit : null;
  const block = new Set(beat < 1 ? [] : hit ? hit.filter(f => FBY[f]) : kind === "block" ? [...lit].filter(f => vetoes.has(f)) : []);
  const pass = new Set(beat < 1 ? [] : hit ? (kind === "pass" ? [...vetoes].filter(f => !hit.includes(f)) : []) : kind === "pass" ? [...lit].filter(f => vetoes.has(f)) : []);
  const focus = new Set([hot, ...lit]);
  lit.forEach(f => focus.add(srcOf(FBY[f])));
  if (beat >= 1) vetoes.forEach(f => focus.add(f));
  if (beat >= 3) { focus.add("led"); if (st.fill) { focus.add("gate"); focus.add("eng"); } }
  return {st, hot, bot, lit, vetoes, block, pass, kind, focus};
}

// ---------- canvas ----------
const c = $("#g"), x = c.getContext("2d");
x.scale(2, 2);
const css = getComputedStyle(document.documentElement);
const INK = css.getPropertyValue("--label-ink").trim();
const types = new Map();
function setType(role) {
  if (!types.has(role)) {
    const style = document.createElement("span").style;
    style.font = css.getPropertyValue("--" + role).trim();
    types.set(role, {font: style.fontWeight + " " + style.fontSize + " " + style.fontFamily, height: parseFloat(style.lineHeight), spacing: css.getPropertyValue("--" + role + "-space").trim()});
  }
  const t = types.get(role);
  x.font = t.font; x.letterSpacing = t.spacing;
  return t.height;
}
x.textBaseline = "alphabetic";
function text(t, cx, cy, ink, outline = false) {
  const m = x.measureText(t);
  const base = cy + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
  if (outline) { x.save(); x.lineWidth = 3; x.lineJoin = "round"; x.strokeStyle = "rgba(0,0,0,.9)"; x.strokeText(t, cx, base); x.restore(); }
  x.fillStyle = ink; x.fillText(t, cx, base);
}
const ctrl = (p, q) => ({x: (p.x + q.x) / 2 - (q.y - p.y) * .15, y: (p.y + q.y) / 2 + (q.x - p.x) * .15});

function draw(now) {
  x.clearRect(0, 0, W, H);
  for (const [px, py, a] of dust) { x.fillStyle = `rgba(255,255,255,${a})`; x.fillRect(px, py, 1, 1); }
  const sc = scene(), dim = !!sc.st;
  const hotEdges = [];
  for (const ed of E) {
    let hot = null;
    if (sc.st) {
      if (ed.b === sc.hot && sc.lit.has(ed.a)) hot = {col: sc.block.has(ed.a) ? RED : GREEN, flow: beat === 0};
      else if (ed.b === sc.hot && ed.veto && beat >= 1) hot = {col: RED, faintHot: !sc.block.has(ed.a), flow: false};
      else if (ed.src && sc.lit.has(ed.b) && beat === 0) hot = {col: "#ffffff", flow: true, thin: 1};
      else if (beat >= 3 && sc.st.fill && ed.pipe && (ed.a === sc.hot || ed.a === "gate" || ed.a === "eng")) hot = {col: ed.col || "#ffffff", flow: true};
    }
    if (hot) hotEdges.push({...ed, ...hot}); else edge(ed, false, now, dim);
  }
  if (sc.st && N[sc.hot]) for (const f of sc.lit) if (!E.some(ed => ed.a === f && ed.b === sc.hot)) hotEdges.push({a: f, b: sc.hot, col: GREEN, extra: 1, flow: beat === 0});
  hotEdges.forEach(ed => edge(ed, true, now, false));
  rects = [];
  for (const o of Object.values(N)) {
    x.globalAlpha = dim && !sc.focus.has(o.id) ? .22 : 1;
    if (o.kind === "fac") drawFactor(o, sc); else drawBox(o, sc);
  }
  x.globalAlpha = 1;
  if (sc.st && beat >= 2) tag(sc);
  requestAnimationFrame(draw);
}

function drawFactor(o, sc) {
  const on = sc.lit.has(o.id), blk = sc.block.has(o.id), pas = sc.pass.has(o.id), vt = beat >= 1 && sc.vetoes?.has(o.id);
  x.beginPath(); x.arc(o.x, o.y, on || vt ? 5 : 3.5, 0, 7);
  x.fillStyle = blk ? RED : on ? GREEN : vt ? "#a8505a" : "#cfd3d8";
  if (on || blk) { x.shadowColor = x.fillStyle; x.shadowBlur = 12; }
  x.fill(); x.shadowBlur = 0;
  setType(on || vt ? "active" : "factor"); x.textAlign = "left";
  const name = o.l + (blk ? "  ✕" : pas ? "  ✓" : "");
  text(name, o.x + 9, o.y, blk ? "#ff9aa3" : on ? "#fff" : vt ? "#c98d94" : "#b2bac4", true);
}

function drawBox(o, sc) {
  const core = o.kind === "core", bot = o.kind === "bot", off = bot && !o.st, inv = core || o.id === sc.hot;
  const third = bot && !off ? botLine(o) : null;
  const lines = [
    [core ? "core" : bot && !off ? "bot" : "node", o.l, inv ? "#000" : off ? "#8b939d" : o.st === 2 ? LEGACY_INK : "#eef1f5"],
    [bot ? "caption" : "detail", off ? "待上線" : o.s, inv ? "#383d43" : off ? "#787f89" : "#a3abb5"],
  ];
  if (third) lines.push(["pnl", third.t, inv ? third.inv : third.ink]);
  let tw = 0, th = 0;
  for (const [role, t] of lines) { th += setType(role); tw = Math.max(tw, x.measureText(t).width); }
  const w = Math.ceil(tw) + (core || bot ? 30 : 18), h = th + (core ? 16 : bot && !off ? 4 : 10), L = o.x - w / 2, T = o.y - h / 2;
  if (core && !sc.st) { x.shadowColor = "#fff"; x.shadowBlur = 34; }
  x.fillStyle = inv ? "#fff" : "#030303"; x.fillRect(L, T, w, h); x.shadowBlur = 0;
  x.strokeStyle = off ? "rgba(255,255,255,.18)" : bot ? o.col : "rgba(255,255,255,.4)";
  x.lineWidth = bot && !off ? 1.4 : 1; x.setLineDash(off ? [3, 3] : []); x.strokeRect(L + .5, T + .5, w - 1, h - 1); x.setLineDash([]);
  if (bot && !off) { x.fillStyle = o.col; x.fillRect(L, T, 3, h); }
  if (bot && selected === o.id && o.id !== sc.hot) { x.strokeStyle = "rgba(255,255,255,.75)"; x.lineWidth = 1; x.strokeRect(L - 4.5, T - 4.5, w + 9, h + 9); }
  x.textAlign = "center";
  let y = o.y - th / 2;
  for (const [role, t, ink] of lines) { const lh = setType(role); text(t, o.x, y + lh / 2, ink); y += lh; }
  if (bot) rects.push({id: o.id, L, T, w, h});
  o.rect = {L, T, w, h};
}

function botLine(o) {
  const b = o.bot;
  if (!hasLedger(b)) return {t: "待命", ink: "#a3abb5", inv: "#383d43"};
  const eq = equityAt(b.ledger, b.replay_only && !live ? nowTs() : null);
  const d = eq - (b.ledger.start_equity ?? b.start_equity ?? 10000);
  return {t: signed(d) + " U", ink: d > 0 ? GREEN : d < 0 ? RED : "#a3abb5", inv: d > 0 ? "#0a7a4b" : d < 0 ? "#b3141f" : "#383d43"};
}
// Replay clock: the fill only counts once step ④ is reached.
function nowTs() { const st = story(); if (!st) return null; return beat >= 3 && st.fill ? st.fill.ts : st.main.ts; }

function edge(ed, hot, now, dim) {
  const p = N[ed.a], q = N[ed.b]; if (!p || !q) return;
  const m = ctrl(p, q);
  x.globalAlpha = dim ? .35 : 1;
  x.beginPath(); x.moveTo(p.x, p.y); x.quadraticCurveTo(m.x, m.y, q.x, q.y);
  x.setLineDash(ed.dash || ed.off || ed.veto || ed.extra ? [3, 4] : []);
  const col = ed.col || "#fff";
  x.strokeStyle = hot ? (ed.faintHot ? col + "99" : col) : ed.off ? "rgba(255,255,255,.07)" : ed.faint && !ed.col ? "rgba(255,255,255,.06)" : ed.col ? ed.col + (ed.ghost ? "40" : "55") : "rgba(255,255,255,.16)";
  x.lineWidth = hot ? (ed.thin ? 1 : 1.6) : .8;
  if (hot && !ed.faintHot) { x.shadowColor = col; x.shadowBlur = 12; }
  x.stroke(); x.shadowBlur = 0; x.setLineDash([]);
  if (hot && ed.flow) {
    const shift = (now / 2200) % 1;
    for (let k = 0; k < 8; k++) {
      const t = ((k + .5) / 8 + shift) % 1, u = 1 - t;
      const bx = u * u * p.x + 2 * u * t * m.x + t * t * q.x, by = u * u * p.y + 2 * u * t * m.y + t * t * q.y;
      x.fillStyle = col; x.shadowColor = col; x.shadowBlur = 8; x.fillRect(bx - 1.3, by - 1.3, 2.6, 2.6); x.shadowBlur = 0;
    }
  }
  x.globalAlpha = 1;
}

// ③ the decision, written above the bot.
function tag(sc) {
  const o = N[sc.hot]; if (!o?.rect) return;
  const v = verdict(sc.st), {T} = o.rect;
  setType("active");
  x.font = `700 20px ${css.getPropertyValue("--display")}`;
  const w = x.measureText(v.t).width + 28, h = 32, L = o.x - w / 2, top = T - h - 12;
  x.fillStyle = "#000"; x.fillRect(L, top, w, h);
  x.strokeStyle = v.c; x.lineWidth = 1.5; x.strokeRect(L + .5, top + .5, w - 1, h - 1);
  x.textAlign = "center"; text(v.t, o.x, top + h / 2, v.c);
}

c.addEventListener("click", ev => {
  const r = c.getBoundingClientRect(), k = r.width / W;
  const px = (ev.clientX - r.left) / k, py = (ev.clientY - r.top) / k;
  const hit = rects.find(o => px >= o.L && px <= o.L + o.w && py >= o.T && py <= o.T + o.h);
  if (hit) { selected = hit.id; renderSide(); }
});
c.addEventListener("mousemove", ev => {
  const r = c.getBoundingClientRect(), k = r.width / W;
  const px = (ev.clientX - r.left) / k, py = (ev.clientY - r.top) / k;
  c.style.cursor = rects.some(o => px >= o.L && px <= o.L + o.w && py >= o.T && py <= o.T + o.h) ? "pointer" : "default";
});

// ---------- narration ----------
function renderStory() {
  document.querySelectorAll("#steps span").forEach(s => { const b = +s.dataset.b; s.className = !story() ? "" : b < beat ? "done" : b === beat ? "on" : ""; });
  const st = story();
  if (!st) {
    $("#story-meta").textContent = "";
    $("#cap").innerHTML = `${esc(M.name)}場還沒開跑：<span class="m">${BOTS.length} 個 bot 待命，${PEND.length} 個策略待上線</span>`;
    $("#capsub").textContent = "開跑後，每一筆決策都會在這裡分四步播放：看資料 → 查禁止條件 → 做決定 → 記帳。沒有紀錄就不放數字。";
    $("#capnote").textContent = "";
    return;
  }
  const sc = scene(), e = st.main, p = plainOf(st), b = sc.bot;
  $("#story-meta").textContent = `${botName(b)} · ${fmt(e.ts, tz(e))} ${tzName(e)} · 第 ${si + 1} / ${stories.length} 筆${playing ? "" : " · 暫停"}`;
  const names = ids => [...ids].map(f => FBY[f].name).join("、");
  let cap = "", sub = "", note = "";
  if (beat === 0) {
    if (e.type === "missed") cap = `<span class="r">這一輪程式沒跑起來</span>，沒有資料可看`;
    else if (sc.lit.size) {
      const rd = e.readings || {};
      cap = `${e.brain === "rules" ? botName(b) : "AI"} 看了 ${sc.lit.size} 項：<span class="g">${esc(names(sc.lit))}</span>`;
      sub = [...sc.lit].map(f => `${FBY[f].name}＝${rd[f] || FBY[f].short}`).join("　·　");
      note = fromText(st) ? "亮起的因子是從決策文字用關鍵字辨識的，不是原系統的權重"
        : e.brain === "rules" ? `分數由程式照權重計算，不經 AI${e.score != null ? `：這次 ${e.score >= 0 ? "+" : ""}${e.score.toFixed(2)}` : ""}` : `${botName(b)} 自己回報的因子`;
    }
    else if (plainOf(st)?.k === "closed") cap = `<span class="m">${esc(plainOf(st).g)}</span>`;
    else cap = `<span class="m">這次的決策文字沒提到圖上的因子</span>`;
  } else if (beat === 1) {
    const k = sc.kind;
    const rd = e.readings || {};
    let g = p?.g || (sc.block.size ? `禁止條件亮了：${names(sc.block)}` : "沒有被禁止條件擋下");
    if (Array.isArray(e.vetoes_hit) && p?.k !== "closed") g = e.vetoes_hit.length
      ? `禁止條件亮了：${e.vetoes_hit.map(f => `${FBY[f]?.name || f}（${rd[f] || ""}）`).join("、")}`
      : p?.k === "block" ? p.g : "禁止條件都沒亮";
    const ok = Array.isArray(e.vetoes_hit) ? !e.vetoes_hit.length && k !== "block" : k === "pass";
    cap = k === "closed" ? `<span class="m">${esc(g)}</span>` : ok ? `<span class="g">✓ ${esc(g)}</span>` : k === "exit" ? `<span class="y">! ${esc(g)}</span>` : k === "missed" ? `<span class="r">✕ ${esc(g)}</span>` : `<span class="r">✕ ${esc(g)}</span>`;
    sub = (b?.vetoes || []).length ? `${botName(b)} 的禁止條件：${(b.vetoes || []).map(f => FBY[f]?.name || f).join("、")}，加上時段和風控規則` : "";
  } else if (beat === 2) {
    const v = verdict(st);
    cap = `<span style="color:${v.c}">${esc(v.t)}</span>　<span class="m">${esc(p?.d || (e.text || "").slice(0, 48))}</span>`;
    sub = e.plain ? (e.score != null ? `分數 ${e.score >= 0 ? "+" : ""}${e.score.toFixed(2)}，每一個數字都在右邊 ✓出處` : "每一個數字都在右邊 ✓出處") : p ? "白話摘要整理自原文，原文和 ✓出處在右邊" : "";
  } else {
    if (st.fill) {
      const f = st.fill;
      cap = f.action === "open_long"
        ? `記帳：<span class="g">買入 ${esc(f.symbol)}</span> · 模擬成交${f.price != null ? ` ${(+f.quantity).toPrecision(4)} ${M.id === "crypto" ? esc(f.symbol) : "股"} @ ${Arena.px(f.price)}` : f.text?.match(/[\d.]+ 股 @ [\d.]+/)?.[0] ? " " + esc(f.text.match(/[\d.]+ 股 @ [\d.]+/)[0]) : ""}`
        : `記帳：<span class="r">賣出 ${esc(f.symbol)}</span> · 這筆${f.pnl < 0 ? "虧" : "賺"} <span class="${f.pnl < 0 ? "r" : "g"}">${money(Math.abs(f.pnl))} U</span>`;
      sub = "模擬交易，不是真錢 · 帳本只追加不修改";
    } else if (e.type === "missed") { cap = `<span class="r">漏跑也照實記下來</span>，不事後補造`; }
    else {
      const eq = hasLedger(b) ? equityAt(b.ledger, e.ts) : null;
      cap = `沒有下單，帳本不變${eq != null ? ` <span class="m">· 資金 ${money(eq)} U</span>` : ""}`;
      sub = "「不交易」也算一次決策，一樣留下紀錄和出處";
    }
  }
  $("#cap").innerHTML = cap; $("#capsub").textContent = sub; $("#capnote").textContent = note;
}

// ---------- side panel, ticker, bar ----------
function renderSide() {
  const t = live ? null : nowTs();
  const withData = BOTS.filter(hasLedger).map(b => ({b, eq: equityAt(b.ledger, b.replay_only && !live ? t : null)})).sort((a, z) => z.eq - a.eq);
  const idle = BOTS.filter(b => !hasLedger(b));
  $("#lb").innerHTML = withData.map(({b, eq}, k) => {
    const d = eq - (b.ledger.start_equity ?? 10000);
    const cl = d > 0 ? GREEN : d < 0 ? RED : "#80858d";
    return `<div class="row${selected === "bot:" + b.id ? " sel" : ""}" data-sel="bot:${b.id}"><span><span class="sw" style="background:${b.color}"></span>#${k + 1} ${esc(botName(b))}</span><span>${money(eq)} <span style="color:${cl}">${signed(d)}</span></span></div>`;
  }).join("") + idle.map(b => `<div class="row idle${selected === "bot:" + b.id ? " sel" : ""}" data-sel="bot:${b.id}"><span><span class="sw" style="background:${b.color}"></span>${esc(botName(b))}</span><span>待命 · 未開跑</span></div>`).join("")
    + (PEND.length ? `<div class="row off"><span><span class="sw" style="background:#555"></span>${esc(PEND.slice(0, 2).map(p => p.name).join(" · "))} …</span><span>待上線 ×${PEND.length}</span></div>` : "");
  $("#lb").querySelectorAll("[data-sel]").forEach(el => el.onclick = () => { selected = el.dataset.sel; renderSide(); });

  const node = N[selected], sc = scene(), isHot = selected === sc.hot;
  if (node?.pend) {
    const p = node.pend;
    $("#sel-h").textContent = `SELECTED · ${p.name}（待上線）`;
    $("#fws").innerHTML = p.factors.map(f => `<div class="fw"><span>${esc(FBY[f]?.name || f)}</span><i style="width:24px;background:#555"></i><em>規劃中</em></div>`).join("");
    $("#why").innerHTML = `<div class="why" style="color:var(--muted)">待上線：只是占位，還沒有程式，也沒有成績。</div>`;
  } else if (node?.bot) {
    const b = node.bot;
    $("#sel-h").textContent = `SELECTED · ${botName(b)} 用了哪些因子`;
    let html = Object.entries(b.factors || {}).map(([f, w]) => {
      const on = isHot && sc.lit.has(f);
      return `<div class="fw${on ? " lit" : ""}"><span>${esc(FBY[f]?.name || f)}</span>${w != null ? `<i style="width:${Math.round(w * 400)}px"></i><em>${w.toFixed(2)}</em>` : `<i style="width:40px;background:#5f6670"></i><em>規則條件</em>`}</div>`;
    }).join("");
    html += (b.vetoes || []).map(f => {
      const on = isHot && sc.lit.has(f);
      return `<div class="fw${on ? " lit" : ""}${isHot && sc.block.has(f) ? " vt" : ""}"><span>${esc(FBY[f]?.name || f)}</span><i style="width:24px;background:${RED}"></i><em>禁止條件</em></div>`;
    }).join("");
    if (b.factors_note) html += `<div class="note">${esc(b.factors_note)}</div>`;
    html += `<div class="note"><a class="ref" href="/card.html?bot=${encodeURIComponent(b.id)}">看 ${esc(botName(b))} 的策略卡 →</a></div>`;
    $("#fws").innerHTML = html;
    if (isHot && sc.st) {
      const e = sc.st.main, p = plainOf(sc.st);
      $("#why").innerHTML = (p ? `<div class="plain">${esc(p.d)}</div>` : "")
        + `<div class="why clip" style="-webkit-line-clamp:5;color:#9aa1ab;font-size:13px;line-height:20px"><span class="t">${fmt(e.ts, tz(e))} ${tzName(e)}</span> 原文：${esc(e.text)}</div>`
        + `<div class="why" style="margin-top:2px"><a class="ref" href="#" ${refAttrs(e.ref)}>✓ 出處</a>${sc.st.fill ? `　<a class="ref" href="#" ${refAttrs(sc.st.fill.ref)}>✓ 成交紀錄</a>` : ""}</div>`;
    } else if (!hasLedger(b)) {
      $("#why").innerHTML = `<div class="why" style="color:var(--muted)">待命：${esc(M.name)}場還沒開跑，沒有任何決策或成交。開跑後這裡顯示每一筆理由和 ✓ 出處。</div>`;
    } else $("#why").innerHTML = "";
  } else { $("#sel-h").textContent = "SELECTED"; $("#fws").innerHTML = ""; $("#why").innerHTML = ""; }
  $("#pend").textContent = PEND.length ? `${PEND.map(p => p.name).join("、")}…… 每加一個策略，圖上就多一個節點。` : "";
}

function renderTicker() {
  const upto = stories.slice(0, si + 1).slice(-8).reverse();
  $("#tick").innerHTML = upto.length ? upto.map(st => {
    const e = st.main, b = botOf(e.bot), v = verdict(st), cl = v.c === GREEN ? "g" : v.c === RED ? "r" : "";
    return `<b>${fmt(e.ts, tz(e))}</b> ${esc(b ? botName(b) : e.bot)} <span class="${cl}">${esc(v.t)}</span>${e.symbol && !/ /.test(v.t) ? " " + esc(e.symbol) : ""}`;
  }).join("　·　") : `${esc(M.name)}場還沒有任何紀錄 · 開跑後即時顯示`;
}

function renderBar() {
  $("#mk").innerHTML = (S.factors.markets || []).map(m => `<a href="?m=${m.id}" class="${m.id === MARKET ? "on" : ""}">${esc(m.name)}</a>`).join("");
  const replayBots = BOTS.filter(b => b.replay_only).length, running = BOTS.filter(b => !b.replay_only && hasLedger(b)).length, idle = BOTS.filter(b => !b.replay_only && !hasLedger(b)).length;
  $("#nf").textContent = F.length;
  $("#nb").textContent = [running && `${running} 運行`, replayBots && `${replayBots} 回放`, idle && `${idle} 待命`].filter(Boolean).join(" · ") + ` · ${PEND.length} 待上線`;
  const st = story();
  if (live) {
    $("#mode").textContent = "LIVE 實時"; $("#dot").className = "live"; $("#foot-k").textContent = "LIVE";
    const t0 = stories[0]?.main.ts ? new Date(stories[0].main.ts) : null;
    const up = t0 ? Math.min(86400, Math.max(0, (Date.now() - t0) / 1000)) : 0;
    $("#clockwrap").innerHTML = `UPTIME <b>${[up / 3600, up % 3600 / 60, up % 60].map(v => String(Math.floor(v)).padStart(2, "0")).join(":")}</b> / 24:00:00`;
    $("#wm").textContent = "";
  } else if (st) {
    $("#mode").textContent = "回放 · 舊版 Astra 真實紀錄"; $("#dot").className = "live replay"; $("#foot-k").textContent = "REPLAY";
    $("#clockwrap").innerHTML = `回放 <b id="clock">${fmt(st.main.ts, tz(st.main))} ${tzName(st.main)}</b>`;
    const a = stories[0].main, z = stories.at(-1).main;
    $("#wm").textContent = `回放：舊版 Astra ${fmt(a.ts, tz(a)).slice(0, 5).replace("-", "/")}–${fmt(z.ts, tz(z)).slice(0, 5).replace("-", "/")} 真實決策 · 新 bot 尚未開跑，不顯示數字`;
  } else {
    $("#mode").textContent = "待命 · 未開跑"; $("#dot").className = "live replay"; $("#foot-k").textContent = "STANDBY";
    $("#clockwrap").innerHTML = `交易時間 <b>${esc(M.hours)}</b>`;
    $("#wm").textContent = `${M.name}場：還沒有紀錄，所有 bot 待命，不顯示數字`;
  }
}

function etClock() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {timeZone: MARKET === "crypto" ? "Asia/Tokyo" : "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false}).formatToParts(new Date()).map(q => [q.type, q.value]));
  $("#et").textContent = `${p.hour === "24" ? "00" : p.hour}:${p.minute}:${p.second}`;
  $("#et-l").textContent = MARKET === "crypto" ? "日本" : "美東";
  if (live) renderBar();
}

function show() { renderStory(); renderSide(); renderTicker(); renderBar(); }
function go(nextSi, nextBeat = 0) {
  if (!stories.length) return;
  const prev = story();
  si = (nextSi + stories.length) % stories.length; beat = nextBeat;
  const st = story();
  if (st && (!selected || (prev && selected === "bot:" + prev.main.bot))) selected = "bot:" + st.main.bot;
  show();
}
function tick() {
  if (beat < 3) { beat++; show(); return; }
  if (live && si === stories.length - 1) return;      // hold on the newest decision
  go(si + 1, 0);
}
function schedule() { clearInterval(timer); if (playing && stories.length) timer = setInterval(tick, BEAT_MS); }

// ---------- factor explainer ----------
function showFactors() {
  const usedBy = f => [...BOTS.filter(b => f in (b.factors || {}) || (b.vetoes || []).includes(f)).map(b => botName(b) + ((b.vetoes || []).includes(f) ? "（禁止條件）" : "")), ...PEND.filter(p => p.factors.includes(f)).map(p => p.name + "（待上線）")].join("、") || "—";
  const src = Object.fromEntries(SRC.map(s => [s.id, s.name]));
  modal.open(`FACTORS · ${M.name}場的因子`, `<table class="ftab"><tr><th>因子</th><th>白話</th><th>數據源</th><th>用到的策略</th></tr>${F.map(f => `<tr><td>${esc(f.name)}</td><td>${esc(f.plain || "")}</td><td>${esc(src[srcOf(f)] || srcOf(f))}</td><td>${esc(usedBy(f.id))}</td></tr>`).join("")}</table>`);
}
$("#open-factors").onclick = ev => { ev.preventDefault(); showFactors(); };

document.addEventListener("keydown", ev => {
  if (modal.isOpen) return;
  if (ev.key === " ") { ev.preventDefault(); playing = !playing; schedule(); show(); }
  if (ev.key === "ArrowRight") { go(si + 1, 0); schedule(); }
  if (ev.key === "ArrowLeft") { go(si - 1, 0); schedule(); }
  if (ev.key === ".") { tick(); schedule(); }
});

// ---------- boot ----------
function load(state) {
  S = state; S.factors = S.factors || {};
  M = (S.factors.markets || []).find(m => m.id === MARKET) || {id: MARKET, name: MARKET, hours: ""};
  const order = M.sources || [];
  SRC = (S.factors.sources || []).filter(s => (s.markets || ["us"]).includes(MARKET)).sort((a, z) => order.indexOf(a.id) - order.indexOf(z.id));
  F = (S.factors.factors || []).filter(f => (f.markets || ["us"]).includes(MARKET));
  FBY = Object.fromEntries(F.map(f => [f.id, f]));
  BOTS = (S.bots || []).filter(b => (b.market || "us") === MARKET);
  PEND = (S.factors.pending || []).filter(p => (p.market || "us") === MARKET);
  PLAIN = S.replay_plain?.by_ref || {};
  const ids = new Set(BOTS.map(b => b.id));
  const liveEv = (S.events || []).filter(e => ids.has(e.bot));
  live = liveEv.length > 0;
  stories = buildStories(live ? liveEv : (S.replay_events || []).filter(e => ids.has(e.bot)));
  $("#title .k").textContent = `${M.name_en || ""} · ${M.name}場 · FACTOR → BOT → RISK → LEDGER`;
  build();
}
async function boot() {
  let state;
  try { state = await Arena.readState(); }
  catch (err) { $("#notice").hidden = false; $("#notice").textContent = "讀不到 /api/state：" + err.message; return; }
  load(state);
  const want = Number(params.get("i"));
  si = live ? Math.max(0, stories.length - 1) : (params.has("i") && Number.isFinite(want) ? Math.max(0, Math.min(stories.length - 1, want)) : 0);
  beat = Math.max(0, Math.min(3, Number(params.get("b")) || 0));
  selected = story() ? "bot:" + story().main.bot : (BOTS[0] ? "bot:" + BOTS[0].id : null);
  show(); etClock();
  setInterval(etClock, 1000);
  schedule();
  requestAnimationFrame(draw);
  if (location.hash === "#factors") showFactors();
  setInterval(async () => {
    try {
      const d = await Arena.readState();
      const n = (d.events || []).length;
      if (n !== (S.events || []).length) { const was = stories.length; load(d); if (live && stories.length !== was) go(stories.length - 1, 0); schedule(); }
    } catch { /* keep last state */ }
  }, 5000);
}
Arena.fitStage();
boot();
