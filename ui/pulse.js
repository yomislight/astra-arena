// Live dashboard: six moving panels, all read from /api/state (the race records).
// No record -> 待命. Animation only shows what the records say; it never makes numbers up.
"use strict";
const {esc, fmt, money} = Arena;
const $ = s => document.querySelector(s);
const C = {acc: "#ffa95c", cream: "#ffecd2", dim: "#8a7c6f", faint: "#4a3f36", line: "#2e2520", g: "#8fe3b4", r: "#ff5f6d", y: "#ffc47a"};
const COINS = ["BTC", "ETH", "SOL", "BNB", "XRP"];
let S, M, live = false, shown = null, target = null;

const outcome = m => m.e.type === "missed" ? "miss" : m.fill?.action === "open_long" ? "buy" : (m.fill?.action === "close" || m.e.action === "close") ? "sell"
  : m.plain?.k === "block" ? "block" : (m.e.action === "hold" || m.plain?.k === "hold") ? "hold" : "none";
const OCOL = {buy: C.g, sell: C.y, block: C.r, hold: "#bfe9d1", none: "#6a5a4c", miss: "#3a302a"};
const OTXT = {buy: "買", sell: "賣", block: "擋", hold: "拿著", none: "不買"};
const hm = ts => fmt(ts, RaceModel.TZ.live, false);

function render() {
  M = RaceModel.build(S, "live");
  const r = M.race; live = r?.status === "running";
  const st = $("#st"); st.className = `st mode ${live ? "live" : "idle"}`; st.textContent = live ? "直播中" : r?.status === "finished" ? "已結束" : "待命";

  // A: total equity, ticking toward the real number
  const withL = M.bots.filter(RaceModel.hasLedger);
  const sum = withL.reduce((a, b) => a + RaceModel.equity(b), 0), start = withL.reduce((a, b) => a + RaceModel.startOf(b), 0);
  target = withL.length ? sum : null;
  if (shown == null && target != null) shown = start;
  const d = sum - start;
  $("#dl").innerHTML = withL.length ? `<span class="${d > 0 ? "g" : d < 0 ? "r" : "d"}">${d > 0 ? "+" : d < 0 ? "−" : "±"}${money(Math.abs(d))} U</span>` : "";
  $("#tot-k").textContent = withL.length ? `開賽時 ${money(start, 0)} U Demo 資金（${withL.length} 人）` : "比賽還沒開跑，沒有紀錄就不放數字";
  $("#bots").innerHTML = M.bots.map(b => {
    const eq = RaceModel.equity(b), dd = eq == null ? null : eq - RaceModel.startOf(b);
    return `<div class="bt"><span style="color:${b.color}">${esc(RaceModel.nameOf(b))}</span><canvas data-b="${esc(b.id)}" width="560" height="72"></canvas><em class="${dd > 0 ? "g" : dd < 0 ? "r" : "d"}">${eq == null ? "待命" : (dd > 0 ? "+" : dd < 0 ? "−" : "±") + money(Math.abs(dd))}</em></div>`;
  }).join("");
  M.bots.forEach(b => spark($(`#bots canvas[data-b="${b.id}"]`), b));

  // B: heatmap, bot × coin, the latest thing each one did with each coin
  const fresh = Date.now() - 15 * 60e3;
  $("#hm").innerHTML = `<tr><th></th>${COINS.map(c => `<th>${c}</th>`).join("")}</tr>` + M.bots.map(b => `<tr><th class="w" style="color:${b.color}">${esc(RaceModel.nameOf(b))}</th>${COINS.map(c => {
    const m = [...M.moments].reverse().find(x => x.e.bot === b.id && x.e.symbol === c && x.e.type !== "missed");
    if (!m) return `<td class="none">—<small>沒碰過</small></td>`;
    const o = outcome(m);
    return `<td class="${o}${new Date(m.e.ts) > fresh ? " fresh" : ""}" title="${esc(fmt(m.e.ts, RaceModel.TZ.live) + " " + m.verdict)}">${OTXT[o] || "—"}<small>${hm(m.e.ts)}</small></td>`;
  }).join("")}</tr>`).join("");

  // C: AI usage, per trader, from the heartbeat
  const ai = S.heartbeat?.ai || {}, rows = M.bots.map(b => ({b, a: ai[b.id]})), mx = Math.max(1, ...rows.map(x => (x.a?.input_tokens || 0) + (x.a?.output_tokens || 0)));
  $("#ai-rows").innerHTML = rows.map(({b, a}) => {
    const tk = (a?.input_tokens || 0) + (a?.output_tokens || 0);
    return `<div class="r"><span style="color:${b.color}">${esc(RaceModel.nameOf(b))}</span><div class="bar"><i style="width:${a ? Math.max(2, tk / mx * 100) : 0}%"></i></div><em>${a ? `${a.calls} 次` : "不問"}</em></div>`;
  }).join("") + `<div class="k" style="margin-top:12px;line-height:1.6">條長 = 用掉的字數（token）<br>${rows.filter(x => x.a).map(x => `${esc(RaceModel.nameOf(x.b))} 平均想 ${(x.a.seconds / Math.max(1, x.a.calls)).toFixed(1)} 秒`).join("　") || "還沒問過 AI"}</div>`;

  // E: latest readings per coin, and who acted on them
  const ev = M.moments.filter(m => m.e.readings && m.e.symbol);
  $("#rows").innerHTML = `<div class="row2 hd2"><span>幣</span><span>價格</span><span>5 分鐘漲跌</span><span>15 分鐘漲跌</span><span>離 1 小時高點</span><span></span><span>誰動了</span></div>` + COINS.slice(0, 4).map(c => {
    const m = [...ev].reverse().find(x => x.e.symbol === c);
    if (!m) return `<div class="row2 fx"><span class="sym">${c}</span><span class="px d">待命</span><span class="d">沒有讀數</span><span></span><span></span><span></span><span></span></div>`;
    const R = m.e.readings, col = m.bot?.color || C.acc;
    return `<div class="row2 fx"><span class="sym">${c}</span><span class="px">${R.price != null ? Arena.px(R.price) : "—"}</span>${[R.ret_5m, R.ret_15m, R.px_vs_high_1h].map(bar).join("")}
      <svg viewBox="0 0 150 20"><path d="M0 10 H140" stroke="${col}" stroke-width="2" fill="none"/><path d="M134 4 L146 10 L134 16" stroke="${col}" stroke-width="2" fill="none" style="animation:none;stroke-dasharray:none"/></svg>
      <span class="who" style="color:${col}" title="${esc(fmt(m.e.ts, RaceModel.TZ.live))}">${esc(RaceModel.nameOf(m.bot))} · ${esc(OTXT[outcome(m)] || "")}<small class="d" style="font:500 12px var(--mono);margin-left:6px">${hm(m.e.ts)}</small></span></div>`;
  }).join("");

  // F: histogram of every 5-minute reading on record
  H.vals = ev.map(m => m.e.readings.ret_5m).filter(v => typeof v === "number");
  $("#hist-n").textContent = `RET 5M · ${H.vals.length} 筆讀數`;
  H.t0 = performance.now();

  // D: vortex, one dot per round on record
  VX.set(M);
  $("#src-note").textContent = `日本時間 · 最後更新 ${hm(new Date().toISOString())} · 每 10 秒讀一次比賽紀錄`;
}

// a centred bar: right = up (green), left = down (red); ±1% fills the half
function bar(v) {
  if (typeof v !== "number") return `<span class="m d">—</span>`;
  const w = Math.min(50, Math.abs(v) * 50), up = v >= 0;
  return `<span class="m"><span class="tr"><i style="left:${up ? 50 : 50 - w}%;width:${w}%;background:${up ? C.g : C.r}"></i></span><span class="${up ? "g" : "r"}" style="width:64px;text-align:right">${up ? "+" : "−"}${Math.abs(v).toFixed(2)}%</span></span>`;
}

function spark(c, b) {
  if (!c) return;
  const x = c.getContext("2d"), W = c.width, H2 = c.height, pts = RaceModel.curve(b).map(p => p.equity - RaceModel.startOf(b));
  x.clearRect(0, 0, W, H2);
  x.strokeStyle = C.line; x.setLineDash([4, 6]); x.beginPath(); x.moveTo(0, H2 / 2); x.lineTo(W, H2 / 2); x.stroke(); x.setLineDash([]);
  if (pts.length < 2) return;
  const lo = Math.min(0, ...pts), hi = Math.max(0, ...pts), sp = (hi - lo) || 1, Y = v => H2 - 6 - (v - lo) / sp * (H2 - 12);
  x.strokeStyle = C.line; x.beginPath(); x.moveTo(0, Y(0)); x.lineTo(W, Y(0)); x.stroke();
  x.strokeStyle = b.color; x.lineWidth = 3; x.beginPath();
  pts.forEach((v, i) => { const px = i / (pts.length - 1) * (W - 8); i ? x.lineTo(px, Y(v)) : x.moveTo(px, Y(v)); });
  x.stroke(); x.fillStyle = b.color; x.beginPath(); x.arc(W - 8, Y(pts.at(-1)), 5, 0, 7); x.fill();
}

// D: the vortex. Each dot is one round on record (a decision or a missed run), on its trader's orbit,
// placed by when it happened; colour = what came of it. It turns slowly; the newest dots glow.
const VX = (() => {
  const c = $("#vxc"), x = c.getContext("2d"), W = c.width, H2 = c.height, cx = W / 2, cy = H2 / 2 - 20;
  let dots = [], n = 0, bots = [];
  function set(M) {
    bots = M.bots;
    const ms = M.moments, t0 = M.race ? +new Date(M.race.started_at) : ms.length ? +new Date(ms[0].e.ts) : 0, t1 = M.race ? +new Date(M.race.ends_at) : Date.now();
    const lastT = ms.length ? +new Date(ms.at(-1).e.ts) : 0;
    dots = ms.map((m, i) => {
      const bi = Math.max(0, bots.findIndex(b => b.id === m.e.bot)), t = +new Date(m.e.ts);
      return {a: (t - t0) / ((t1 - t0) || 1) * Math.PI * 2, r: 170 + bi * 70 + ((i * 37) % 21) - 10, o: outcome(m), new: lastT - t < 20 * 60e3, bi};
    });
    n = ms.filter(m => m.e.type === "decision" || m.e.type === "missed").length;
  }
  function draw(t) {
    x.clearRect(0, 0, W, H2);
    // orbits
    bots.forEach((b, i) => { x.strokeStyle = b.color + "33"; x.lineWidth = 1.5; x.beginPath(); x.arc(cx, cy, 170 + i * 70, 0, 7); x.stroke(); });
    // core
    const g = x.createRadialGradient(cx, cy, 20, cx, cy, 130); g.addColorStop(0, "#000"); g.addColorStop(.55, "#0a0605"); g.addColorStop(.8, "rgba(255,150,64,.18)"); g.addColorStop(1, "transparent");
    x.fillStyle = g; x.beginPath(); x.arc(cx, cy, 130, 0, 7); x.fill();
    x.strokeStyle = `rgba(255,169,92,${.35 + .15 * Math.sin(t / 600)})`; x.lineWidth = 2; x.beginPath(); x.arc(cx, cy, 96, 0, 7); x.stroke();
    const rot = t / 24000;
    x.globalCompositeOperation = "lighter";
    for (const d of dots) {
      const a = d.a - Math.PI / 2 + rot * (1 + d.bi * .25), px = cx + Math.cos(a) * d.r, py = cy + Math.sin(a) * d.r * .82;
      const s = d.new ? 7 + 2 * Math.sin(t / 250 + d.a * 9) : d.o === "buy" || d.o === "sell" || d.o === "block" ? 6 : 3.4;
      x.fillStyle = OCOL[d.o]; x.globalAlpha = d.o === "miss" ? .5 : .9;
      x.beginPath(); x.arc(px, py, s, 0, 7); x.fill();
      if (d.new || d.o === "buy" || d.o === "sell") { x.globalAlpha = .25; x.beginPath(); x.arc(px, py, s * 2.6, 0, 7); x.fill(); }
    }
    x.globalAlpha = 1; x.globalCompositeOperation = "source-over";
    x.textAlign = "center"; x.fillStyle = C.cream; x.font = `700 56px ${getComputedStyle(document.body).getPropertyValue("--num") || "monospace"}`;
    x.fillText(n ? String(n) : "—", cx, cy + 14); x.font = "500 26px PingFang TC,sans-serif"; x.fillStyle = C.dim; x.fillText(n ? "輪（三人合計）" : "待命", cx, cy + 54);
    // legend
    const L = [["buy", "買"], ["sell", "賣"], ["block", "被擋下"], ["hold", "拿著"], ["none", "不買"], ["miss", "漏跑"]];
    x.font = "500 28px PingFang TC,sans-serif"; x.textAlign = "left";
    L.forEach(([k, s], i) => { const lx = 30 + i * 166; x.fillStyle = OCOL[k]; x.beginPath(); x.arc(lx, H2 - 22, 10, 0, 7); x.fill(); x.fillStyle = C.dim; x.fillText(s, lx + 18, H2 - 12); });
  }
  return {set, draw};
})();

// F: histogram, bars grow in when the data arrives
const H = {vals: [], t0: 0};
function drawHist(t) {
  const c = $("#hc"), x = c.getContext("2d"), W = c.width, Hh = c.height;
  x.clearRect(0, 0, W, Hh);
  const lo = -1, hi = 1, nb = 40, bw = W / nb, bins = new Array(nb).fill(0);
  H.vals.forEach(v => { bins[Math.max(0, Math.min(nb - 1, Math.floor((v - lo) / (hi - lo) * nb)))]++; });
  const mx = Math.max(1, ...bins), k = Math.min(1, (t - H.t0) / 900), ease = 1 - (1 - k) ** 3;
  x.strokeStyle = "#4a3a2e"; x.setLineDash([4, 6]); x.beginPath(); x.moveTo(W / 2, 0); x.lineTo(W / 2, Hh - 30); x.stroke(); x.setLineDash([]);
  bins.forEach((n, i) => {
    if (!n) return;
    const h = n / mx * (Hh - 40) * ease, mid = lo + (i + .5) * (hi - lo) / nb;
    x.fillStyle = mid >= 0 ? C.g : C.r; x.globalAlpha = .85;
    x.fillRect(i * bw + 3, Hh - 30 - h, bw - 6, h);
  });
  x.globalAlpha = 1; x.fillStyle = C.dim; x.font = "500 22px SF Mono,Menlo,monospace";
  [["−1%", 0, "left"], ["0", W / 2, "center"], ["+1%", W, "right"]].forEach(([s, px, al]) => { x.textAlign = al; x.fillText(s, px, Hh - 4); });
  if (!H.vals.length) { x.textAlign = "center"; x.font = "500 26px PingFang TC,sans-serif"; x.fillText("待命 · 還沒有讀數", W / 2, Hh / 2); }
}

// C: the ring counts down to the next round (heartbeat.next)
function drawRing(t) {
  const c = $("#ring"), x = c.getContext("2d"), W = c.width, cx = W / 2, cy = W / 2, R = 150;
  x.clearRect(0, 0, W, W);
  const nx = S?.heartbeat?.next ? +new Date(S.heartbeat.next) : null, iv = (M?.race?.interval_s || 300) * 1000;
  const left = nx ? Math.max(0, nx - Date.now()) : null, p = left == null ? 0 : 1 - Math.min(1, left / iv);
  x.lineWidth = 14; x.strokeStyle = "#1f1713"; x.beginPath(); x.arc(cx, cy, R, 0, 7); x.stroke();
  if (live && left != null) {
    x.strokeStyle = C.acc; x.shadowColor = C.acc; x.shadowBlur = 24; x.lineCap = "round";
    x.beginPath(); x.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2); x.stroke(); x.shadowBlur = 0;
    const a = -Math.PI / 2 + p * Math.PI * 2; x.fillStyle = C.cream; x.beginPath(); x.arc(cx + Math.cos(a) * R, cy + Math.sin(a) * R, 10 + 2 * Math.sin(t / 200), 0, 7); x.fill();
  }
  x.textAlign = "center"; x.fillStyle = C.cream; x.font = "700 64px SF Mono,Menlo,monospace";
  const s = left == null || !live ? "—" : `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, "0")}`;
  x.fillText(s, cx, cy + 18); x.font = "500 24px PingFang TC,sans-serif"; x.fillStyle = C.dim;
  x.fillText(!live ? "比賽沒在跑" : left === 0 ? "正在跑這一輪" : "後開始下一輪", cx, cy + 60);
}

function frame(t) {
  if (target != null) { shown += (target - shown) * .1; if (Math.abs(target - shown) < .005) shown = target; $("#big").textContent = money(shown); }
  else $("#big").textContent = "待命";
  VX.draw(t); drawRing(t); drawHist(t);
  requestAnimationFrame(frame);
}

async function load() {
  try { S = await Arena.readState(); render(); }
  catch (e) { $("#big").textContent = "讀不到"; $("#src-note").textContent = "讀不到比賽資料：" + e.message; }
}
Arena.fitStage();
load();
setInterval(load, 10000);
requestAnimationFrame(frame);
