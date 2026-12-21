// Opening: the score right now, from /api/state only. No race → 待命, no numbers.
"use strict";
const {esc, money} = Arena;
const $ = s => document.querySelector(s);
let S;
const hm = s => `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, "0")}`;

function render() {
  const r = S?.race && (S.race.markets || []).includes("crypto") ? S.race : null;
  const bots = (S?.bots || []).filter(b => b.market === "crypto");
  const all = bots.map(b => ({b, eq: RaceModel.equity(b), start: RaceModel.startOf(b)}))
    .sort((x, y) => (y.eq ?? -Infinity) - (x.eq ?? -Infinity));
  // how many traders are on the field (the baseline is the yardstick, not a trader)
  const src = (r || S?.race)?.sources, act = S?.lineup?.crypto?.active;   // only those on the field this race, not every trader ever made
  const nT = bots.filter(b => !/baseline/.test(b.id) && (act ? act.includes(b.id) : !src || b.id in src)).length;
  // how often each trader looks at the market, from the race itself
  { const iv = Math.max(1, Math.round(((r || S?.race)?.interval_s || 60) / 60)); const e = $("#iv"); if (e) e.textContent = iv; }
  { const e = $("#eq"); if (e) e.textContent = (+((r || S?.race)?.start_equity || 10000)).toLocaleString("en-US"); }
  $("#nt").textContent = nT ? `${nT} 個 AI 交易員` : "還沒有交易員";
  // every trader is on the board, by rank; the list rolls when there are more than nine
  const rows = all.map((x, i) => ({...x, rank: i}));
  const mineId = localStorage.getItem("arena.mine");
  const html = (rows.length ? rows.map(({b, eq, start, rank: i}) => {
    const d = eq == null ? null : eq - start, base = /baseline/.test(b.id), mine = b.source === "web";
    const v = eq == null ? `<span class="wait">${RaceModel.stateOf(S, b).label}</span>`
      : `${money(eq)}<small class="${d > 0 ? "g" : d < 0 ? "r" : "d"}">${d > 0 ? "+" : d < 0 ? "−" : "±"}${money(Math.abs(d))} U</small>`;
    return `<div class="row${b.id === mineId ? " me" : ""}" style="--i:${i}"><span class="rk c" style="--c:${b.color || "var(--dim)"}">${eq == null ? "–" : i + 1}</span>
      <div class="nm">${esc(RaceModel.nameOf(b))}${base ? `<span class="tag">對照組</span>` : mine ? `<span class="tag">網頁配的</span>` : ""}${eq != null && RaceModel.stateOf(S, b).k === "rest" ? `<span class="tag">休息中</span>` : ""}<small>${esc(base ? "開賽買 BTC 就放著，什麼都不做" : b.card?.tagline || "")}</small></div><div class="v">${v}</div></div>`;
  }).join("") : `<div class="row"><span class="rk">–</span><div class="nm">待命<small>還沒有交易員上場</small></div><div class="v"></div></div>`);
  if (html !== shown) {                       // rebuild only when something changed, so the roll does not jump every 10 s
    const first = shown === "";
    shown = html;
    roll.n = rows.length;
    // phone (html.m): the board is shorter, so it rolls as soon as the rows do not fit, not only past nine
    let many = rows.length > 9;
    if (!many && rows.length && document.documentElement.classList.contains("m")) { $("#rows").innerHTML = html; many = $("#rows").scrollHeight > $("#vp").clientHeight; }
    $("#rows").innerHTML = html + (many ? html : "");      // the second copy makes the loop seamless
    if (first) $("#rows").querySelectorAll(".row").forEach((r, k) => k < 10 && r.classList.add("in"));
    roll.h = many ? $("#rows").scrollHeight / 2 : 0;
    roll.y %= roll.h || 1;
  }
  $("#more").innerHTML = all.length ? `<a class="more" href="/live.html">共 ${all.length} 位，看比分走勢 →</a>` : "";
  const ml = S?.risk?.max_loss_per_trade_usdt; if (ml != null && $("#ml")) $("#ml").textContent = ml;
  tick();
}
// the roll: about one row every 2.5 s, paused while the pointer is on it or the screen is hidden; the wheel moves it by hand
let shown = "";
const roll = {y: 0, h: 0, n: 0, hold: false, wait: 2600, last: 0};
function step(t) {
  const dt = Math.min(64, t - (roll.last || t)); roll.last = t;
  if (roll.h && !roll.hold && !document.hidden) {
    if (roll.wait > 0) roll.wait -= dt; else roll.y = (roll.y + dt * 0.028) % roll.h;
    $("#rows").style.transform = `translateY(${-roll.y}px)`;
  }
  requestAnimationFrame(step);
}
requestAnimationFrame(step);
$("#vp").addEventListener("mouseenter", () => roll.hold = true);
$("#vp").addEventListener("mouseleave", () => roll.hold = false);
$("#vp").addEventListener("wheel", ev => {
  if (!roll.h) return;
  ev.preventDefault();
  roll.y = ((roll.y + ev.deltaY * 0.6) % roll.h + roll.h) % roll.h;
  $("#rows").style.transform = `translateY(${-roll.y}px)`;
}, {passive: false});
function tick() {
  const r = S?.race && (S.race.markets || []).includes("crypto") ? S.race : null, st = $("#st");
  if (r?.status === "running") { st.textContent = `● 比賽中 · 還剩 ${hm(Math.max(0, (new Date(r.ends_at) - Date.now()) / 1000))}`; st.style.color = "var(--g)"; }
  else { st.textContent = r?.status === "finished" ? "上一場已結束" : "待命"; st.style.color = "var(--dim)"; }
  $("#bt").textContent = r?.status === "finished" ? "上一場的最後比分" : "現在的比分";
}
async function load() {
  try { S = await Arena.readState(); render(); }
  catch (e) { $("#rows").textContent = "讀不到比賽資料：" + e.message; }
}
Arena.fitStage();
// phone (html.m): the board's rows reflow with the window width, so after a resize the board is built and measured again
roll.m = document.documentElement.classList.contains("m"); roll.w = innerWidth;
addEventListener("resize", () => {
  const m = document.documentElement.classList.contains("m");
  if (!S || (!m && !roll.m) || innerWidth === roll.w) return;      // (inside the site the frame's height changes too: not a reason)
  roll.m = m; roll.w = innerWidth; shown = "\0"; render();
});
load();
setInterval(() => S && tick(), 15000);
setInterval(load, 10000);
