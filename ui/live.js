// Live race: ranking, one equity line per bot, and a timeline of the moments worth a look.
// ?src=legacy replays the old Astra's real US-stock records with the same screen.
"use strict";
const {esc, fmt, money} = Arena;
const $ = s => document.querySelector(s);
const SRC = new URLSearchParams(location.search).get("src") === "legacy" ? "legacy" : "live";
let S, M;

const hms = s => [s / 3600, s % 3600 / 60, s % 60].map(v => String(Math.floor(v)).padStart(2, "0")).join(":");
const sgn = v => (v > 0 ? "+" : v < 0 ? "−" : "±") + money(Math.abs(v));

function span() {
  if (SRC === "live" && M.race) {
    const end = M.race.status === "finished" ? new Date(M.race.finished_at || M.race.ends_at) : new Date(M.race.ends_at);
    return [new Date(M.race.started_at), end];
  }
  const ts = M.moments.map(m => new Date(m.e.ts));
  if (!ts.length) return null;
  return [new Date(Math.min(...ts)), new Date(Math.max(...ts))];
}

// resize the backing store only when the size changes; otherwise just clear, so a redraw never blanks the canvas
function hiDPI(c, w, h) {
  if (c.width !== w * 2 || c.height !== h * 2) { c.width = w * 2; c.height = h * 2; c.style.width = w + "px"; c.style.height = h + "px"; }
  const x = c.getContext("2d"); x.setTransform(2, 0, 0, 2, 0, 0); x.clearRect(0, 0, w, h); return x;
}

// Phone (html.m, see live.html): the chart is drawn at the panel's real width, 260px tall, with smaller type.
const phone = () => document.documentElement.classList.contains("m");
function chartSize() {
  if (!phone()) return [1254, 700];
  const pn = $("#chart").parentElement, cs = getComputedStyle(pn);
  return [Math.max(240, Math.floor(pn.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight))), 260];
}
function drawChart(t0, t1, upto = Infinity) {
  const [W, H] = chartSize(), P = phone(), c = $("#chart"), x = hiDPI(c, W, H);
  const lines = M.bots.filter(RaceModel.hasLedger).map(b => ({b, pts: RaceModel.curve(b).map(p => ({t: +new Date(p.ts), v: p.equity - RaceModel.startOf(b)}))})).filter(l => l.pts.length);
  // while new points slide in (see redraw), cut each line at `upto`, interpolating the last segment
  if (upto < Infinity) lines.forEach(l => { const k = l.pts.findIndex(p => p.t > upto); if (k > 0) { const a = l.pts[k - 1], b = l.pts[k], f = (upto - a.t) / (b.t - a.t); l.pts = [...l.pts.slice(0, k), {t: upto, v: a.v + (b.v - a.v) * f}]; } else if (k === 0) l.pts = l.pts.slice(0, 1); });
  $("#ch-empty").hidden = !!lines.length;
  if (!lines.length) { x.clearRect(0, 0, W, H); $("#ch-empty").innerHTML = SRC === "live" ? `待命 · 比賽還沒開跑<br><small>開跑後每 ${Math.max(1, Math.round((S.race?.interval_s || 60) / 60))} 分鐘畫一個點，沒有紀錄就不畫</small>` : "沒有紀錄"; return; }
  const now = Math.min(Date.now(), +t1, upto);
  lines.forEach(l => { const last = l.pts.at(-1); if (SRC === "live" && M.race?.status === "running" && last.t < now) l.pts.push({t: now, v: last.v}); });
  const vals = lines.flatMap(l => l.pts.map(p => p.v));
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals); const pad = Math.max(.3, (hi - lo) * .12); lo -= pad; hi += pad;   // scale to the data, so a few U up and down is visible
  const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), stepV = [1, 2, 5, 10].map(k => k * mag).find(v => v >= raw);
  lo = Math.floor(lo / stepV) * stepV; hi = Math.ceil(hi / stepV) * stepV;
  const F = P ? 12 : 15, FB = P ? 13 : 18, GAP = P ? 17 : 24;
  x.font = `bold ${FB}px -apple-system,PingFang TC`;
  const nameW = Math.max(...lines.map(l => x.measureText(RaceModel.nameOf(l.b)).width));
  const L = P ? 50 : 86, R = P ? 14 : window.I18N?.en ? 190 : 150, T = P ? 12 : 20, B = P ? 30 : 40;
  const X = t => L + (t - t0) / ((t1 - t0) || 1) * (W - L - R), Y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  x.font = `${F}px -apple-system,PingFang TC`; x.fillStyle = "#7d6f63"; x.strokeStyle = "#241c17"; x.lineWidth = 1;
  for (let v = lo; v <= hi + 1e-9; v += stepV) { x.beginPath(); x.moveTo(L, Y(v)); x.lineTo(W - R, Y(v)); x.stroke(); x.textAlign = "right"; x.fillText(`${v > 0 ? "+" : v < 0 ? "−" : ""}${+Math.abs(v).toFixed(2)} U`, L - (P ? 6 : 10), Y(v) + (P ? 4 : 5)); }
  x.strokeStyle = "#4a3a2e"; x.setLineDash([6, 6]); x.beginPath(); x.moveTo(L, Y(0)); x.lineTo(W - R, Y(0)); x.stroke(); x.setLineDash([]);
  x.textAlign = "left"; x.fillStyle = "#8a7c6f"; x.fillText(fmt(new Date(t0).toISOString(), M.tz), L, H - (P ? 8 : 12)); x.textAlign = "right"; x.fillText(fmt(new Date(t1).toISOString(), M.tz), W - R, H - (P ? 8 : 12));
  // Name at the end of each line, pushed apart and kept inside the chart. Traders whose lines end on exactly the
  // same value (same coin, same price: their books really are identical) are named two per line, each in its colour.
  const ends = lines.map(l => ({l, x: X(l.pts.at(-1).t), y: Y(l.pts.at(-1).v), v: l.pts.at(-1).v})).sort((a, z) => a.y - z.y);
  const tags = [];
  if (!P) for (const e of ends) { const g = tags.at(-1); if (g && g.v.toFixed(2) === e.v.toFixed(2) && Math.abs(g.y0 - e.y) < 3) g.ls.push(e); else tags.push({y0: e.y, y: e.y, x: e.x, v: e.v, ls: [e]}); }
  for (let k = tags.length - 1; k >= 0; k--) { const t = tags[k]; const per = P || window.I18N?.en ? 1 : 2; if (t.ls.length > per) tags.splice(k, 1, ...t.ls.filter((_, i) => i % per === 0).map((_, j) => ({...t, ls: t.ls.slice(j * per, j * per + per)}))); }   // phone: one name per line
  tags.forEach((t, k) => { if (k && t.y - tags[k - 1].y < GAP) t.y = tags[k - 1].y + GAP; });
  // keep the stack inside the chart: anything pushed below the bottom slides back up, anything above the top slides down
  const yTop = T + (P ? 8 : 10), yBot = H - B - (P ? 6 : 8);
  for (let k = tags.length - 1; k >= 0; k--) tags[k].y = Math.min(tags[k].y, yBot - (tags.length - 1 - k) * GAP);
  tags.forEach((t, k) => { t.y = Math.max(t.y, k ? tags[k - 1].y + GAP : yTop); });
  x.font = `bold ${FB}px -apple-system,PingFang TC`; x.textAlign = "left";
  for (const t of tags) {
    const tx = P ? Math.min(t.x + 10, W - R + 10) : Math.min(t.x + 16, W - R + 18), ty = t.y + (P ? 4 : 6);
    const tw = t.ls.reduce((w, e, k) => w + x.measureText((k ? " · " : "") + RaceModel.nameOf(e.l.b)).width, 0);
    let cx = Math.max(L, Math.min(tx, W - tw - 4));
    t.ls.forEach((e, k) => { const nm = (k ? " · " : "") + RaceModel.nameOf(e.l.b); x.fillStyle = e.l.b.color; x.fillText(nm, cx, ty); cx += x.measureText(nm).width; });
  }
  // Lines: where several traders' lines run over exactly the same segments, each draws only every n-th dash of
  // that stretch (dash D, gap D·(n−1), shifted by its place), so the stretch shows all their colours in turn.
  const D = P ? 5 : 7, segKey = (a, z) => `${a.t}|${a.v.toFixed(3)}|${z.t}|${z.v.toFixed(3)}`, segs = new Map();
  lines.forEach((l, i) => l.pts.forEach((p, k) => { if (k) { const key = segKey(l.pts[k - 1], p); if (!segs.has(key)) segs.set(key, []); segs.get(key).push(i); } }));
  lines.forEach((l, i) => {
    x.strokeStyle = l.b.color; x.lineWidth = P ? 2.4 : 3.6; x.lineJoin = "round"; x.lineCap = "butt";
    let run = null;
    const flush = () => {
      if (!run) return;
      const n = run.grp.length, at = run.grp.indexOf(i);
      x.setLineDash(n > 1 ? [D, D * (n - 1)] : []); x.lineDashOffset = -D * at; x.beginPath();
      run.pts.forEach((p, k) => { if (!k) x.moveTo(X(p.t), Y(p.v)); else { if (SRC === "legacy") x.lineTo(X(p.t), Y(run.pts[k - 1].v)); x.lineTo(X(p.t), Y(p.v)); } });
      x.stroke(); run = null;
    };
    for (let k = 1; k < l.pts.length; k++) {
      const grp = segs.get(segKey(l.pts[k - 1], l.pts[k])), gk = grp.join();
      if (!run || run.gk !== gk) { flush(); run = {gk, grp, pts: [l.pts[k - 1]]}; }
      run.pts.push(l.pts[k]);
    }
    flush();
  });
  x.setLineDash([]); x.lineDashOffset = 0;
  // the dot at each line's end: traders ending on the same spot share it as a pie, one slice each
  const dots = new Map();
  lines.forEach(l => { const e = l.pts.at(-1), dx = X(e.t), dy = Y(e.v), k = `${dx.toFixed(1)}|${dy.toFixed(1)}`; if (!dots.has(k)) dots.set(k, {x: dx, y: dy, cs: []}); dots.get(k).cs.push(l.b.color); });
  for (const d of dots.values()) {
    const r = P ? 4.5 : 8, n = d.cs.length;
    d.cs.forEach((c, i) => { x.fillStyle = c; x.beginPath(); x.moveTo(d.x, d.y); x.arc(d.x, d.y, r, -Math.PI / 2 + i * 2 * Math.PI / n, -Math.PI / 2 + (i + 1) * 2 * Math.PI / n); x.closePath(); x.fill(); });
  }
}

// Lineup, start and end — all in the ranking column (2026-12-17, the user's marked-up screenshot):
//   top right   ▶ 開始比賽 / ■ 結束比賽 (admin)
//   調整陣容    every row gets − (take it off) or ＋ (put it on); web traders sit in their own block below
//   bottom bar  how long + starting capital → 重新開始: the race restarts and everyone runs from zero
//               ("改完就重啟從零跑"). At most 10 at once; the BTC baseline always runs and is not counted.
// Server: POST /api/race/reset {hours, equity, bots} and /api/race/stop (admins only; the server checks).
const isBench = b => /baseline/.test(b.id) || b.rules?.benchmark;
const HOURS = [[1 / 6, "10 分鐘"], [1, "1 小時"], [6, "6 小時"], [24, "24 小時"], [72, "3 天"]];
const EQUITY = [1000, 5000, 10000, 50000, 100000];
const LU = {on: false, sel: new Set(), hours: 1, equity: 10000, busy: false};
function lineupNow() {
  const saved = S?.lineup?.crypto?.active;
  const ids = M.bots.filter(b => !isBench(b)).map(b => b.id);
  return new Set(saved ? saved.filter(i => ids.includes(i)) : ids.slice(0, S?.lineup?.max || 10));
}
const running = () => S?.race?.status === "running" && !S?.archived;
const waiting = () => (S?.submissions || []).filter(x => x.market !== "us");   // every file still in data/submissions/ is waiting (handled ones move out)
function luMsg(html, cls = "") { const m = $("#lu-msg"); m.className = "lu-msg " + cls; m.innerHTML = html; }
function luCount() {
  const LMAX = S?.lineup?.max || 10, q = waiting().length;
  luMsg(`上場 <b>${LU.sel.size}${q ? ` + 排隊 ${q}` : ""}/${LMAX}</b> 個 · BTC 基準一定在。點「−」拿下場、「＋」放上場，選好按「${running() ? "重新開始" : "開始比賽"}」，大家從 ${LU.equity.toLocaleString("en-US")} U 重新跑。`);
  $("#lu-save").disabled = LU.busy || !LU.sel.size;
  $("#lu-save").textContent = LU.busy ? "開跑中…" : running() ? "重新開始（從零跑）" : "▶ 開始比賽";
}
function luOpts() {
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  $("#lu-opt").innerHTML = `<div class="lo"><span>跑多久</span>${HOURS.map(([h, l]) => `<button data-luh="${h}" class="${near(h, LU.hours) ? "on" : ""}">${l}</button>`).join("")}</div>
    <div class="lo"><span>本金</span>${EQUITY.map(v => `<button data-lue="${v}" class="${v === LU.equity ? "on" : ""}">${v.toLocaleString("en-US")} U</button>`).join("")}
      <input id="lu-eqn" type="number" min="1000" max="1000000" step="1000" placeholder="自訂" value="${EQUITY.includes(LU.equity) ? "" : LU.equity}"></div>`;
}
function luOpen() {
  if (SRC !== "live" || !ME?.admin) return;
  const r = S?.race || {}, ms = Date.parse(r.planned_ends_at || r.ends_at) - Date.parse(r.started_at), h = ms / 3600e3;
  LU.on = true; LU.busy = false;
  LU.sel = running() ? new Set(lineupNow()) : new Set((S?.lineup?.crypto?.active || S?.standard || []).filter(id => M.bots.some(b => b.id === id && !isBench(b))));
  LU.hours = (HOURS.find(([x]) => h > 0 && Math.abs(x - h) / x < 0.2) || [1])[0];
  LU.equity = +(S?.race?.start_equity || 10000);
  $("#lu-bar").hidden = false; luOpts(); render(); luCount();
}
function luClose() { LU.on = false; $("#lu-bar").hidden = true; render(); }
$("#lu-btn").addEventListener("click", () => LU.on ? luClose() : luOpen());
$("#lu-cancel").addEventListener("click", luClose);
$("#lu-clear").addEventListener("click", () => { if (!LU.on) return; LU.sel.clear(); render(); luCount(); });
$("#lu-opt").addEventListener("click", ev => {
  const t = ev.target.closest("button"); if (!t) return;
  if (t.dataset.luh) LU.hours = +t.dataset.luh;
  if (t.dataset.lue) LU.equity = +t.dataset.lue;
  luOpts(); luCount();
});
$("#lu-opt").addEventListener("change", ev => {
  if (ev.target.id !== "lu-eqn") return;
  const v = Math.round(+ev.target.value);
  if (v >= 1000 && v <= 1000000) { LU.equity = v; luOpts(); luCount(); } else luMsg("本金要在 1,000 到 1,000,000 U 之間", "err");
});
$("#lb").addEventListener("click", ev => {
  if (!LU.on) return;
  const row = ev.target.closest(".row"); if (!row) return;
  ev.preventDefault(); ev.stopPropagation();
  const id = row.dataset.id, b = M.bots.find(x => x.id === id), LMAX = S?.lineup?.max || 10;
  if (!b || isBench(b)) return;
  if (LU.sel.has(id)) LU.sel.delete(id);
  else if (LU.sel.size + waiting().length >= LMAX) { row.classList.remove("shake"); void row.offsetWidth; row.classList.add("shake"); return luMsg(`最多 ${LMAX} 個同時跑，先「−」一個再加它。`, "err"); }
  else LU.sel.add(id);
  render(); luCount();
}, true);
$("#lu-save").addEventListener("click", async () => {
  const label = HOURS.find(([h]) => Math.abs(h - LU.hours) < 1e-6)?.[1], n = LU.sel.size;
  if (!confirm(`${running() ? "重新開始" : "開始比賽"}：${label} · 本金 ${LU.equity.toLocaleString("en-US")} U · ${n} 個交易員（加 BTC 基準）\n${running() ? "現在這場會馬上結束、照市價結算，" : ""}所有人從 ${LU.equity.toLocaleString("en-US")} U 重新開始。`)) return;
  LU.busy = true; luCount(); luMsg("送出中…");
  const r = await fetch("/api/race/reset", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({hours: LU.hours, equity: LU.equity, bots: [...LU.sel]})}).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r?.ok || !j.ok) { LU.busy = false; luCount(); return luMsg("沒開成：" + esc(j.error || "連不上伺服器"), "err"); }
  for (let i = 0; i < 160; i++) {   // the server stops, settles and starts in the background; follow its steps
    await new Promise(res => setTimeout(res, 1500));
    const s = await fetch("/api/state", {cache: "no-store"}).then(x => x.json()).catch(() => null);
    if (s?.reset?.error) { LU.busy = false; luCount(); return luMsg("沒開成：" + esc(s.reset.error), "err"); }
    if (s && !s.reset?.busy && s.race?.id === j.race_id) {
      try { sessionStorage.removeItem("arenaRace"); } catch (e) {}
      LU.on = false; LU.busy = false; await load();
      $("#lu-bar").hidden = false; $("#lu-opt").innerHTML = "";
      luMsg(`開始了：大家從 ${(+(s.race.start_equity || LU.equity)).toLocaleString("en-US")} U 起跑，第一輪約 1 分鐘後出成績。`, "ok");
      setTimeout(() => { if (!LU.on) $("#lu-bar").hidden = true; }, 8000);
      return;
    }
    luMsg((s?.reset?.step || "準備中") + "…");
  }
  LU.busy = false; luCount(); luMsg("等太久了，重新整理看看", "err");
});

// Who is looking: an admin gets start / end and 調整陣容; anyone signed in can 卸下來 their OWN traders (no restart).
// The server checks both again.
let ME = null;
const loadMe = () => fetch("/api/me", {cache: "no-store"}).then(r => r.json()).then(j => { ME = j?.signed_in ? j : null; }).catch(() => {});
const mine = id => !!ME?.traders?.some(t => t.id === id);
function adminBar() {
  const box = $("#adm"); if (!box) return;
  const adm = SRC === "live" && !!ME?.admin, busy = !!S?.reset?.busy || LU.busy;
  $("#lu-btn").hidden = !adm || !running() || LU.on && !running();
  if (!adm) { box.innerHTML = SRC === "live" && !running() && !S?.reset?.busy ? `<button class="ab who" id="ab-who">▶ 開跑</button>` : ""; return; }
  box.innerHTML = LU.on ? "" : running()
    ? `<button class="ab stop" id="ab-stop"${busy ? " disabled" : ""}>■ 結束比賽</button>`
    : `<button class="ab" id="ab-start"${busy ? " disabled" : ""}>▶ 開始比賽</button>`;
}
function rowMsg(html, cls) { $("#lu-bar").hidden = false; $("#lu-opt").innerHTML = ""; luMsg(html, cls); clearTimeout(rowMsg.t); rowMsg.t = setTimeout(() => { if (!LU.on) $("#lu-bar").hidden = true; }, 6000); }
document.addEventListener("click", async ev => {
  const t = ev.target.closest("#ab-start, #ab-stop, #ab-who, .pm"); if (!t) return;
  ev.preventDefault(); ev.stopPropagation();
  if (t.id === "ab-start") return luOpen();
  if (t.id === "ab-who") {   // not the site owner's account: say how to start a race
    const pm = (() => { try { return window.parent !== window && parent.Me; } catch { return null; } })();
    const msg = ME ? `開跑只有站長帳號能做。你現在登入的是 ${ME.email}：右上「我的交易員」→ 登出，再用站長的 Email 登入。` : "開跑要先用站長的 Email 登入（右上「我的交易員」）。";
    rowMsg(esc(msg), "err");
    if (pm) ME ? pm.mine() : pm.login("用站長的 Email 登入，就能在比分走勢開跑、結束比賽、調整陣容。", () => location.reload());
    return;
  }
  if (t.id === "ab-stop") {
    if (!confirm("結束比賽？\n所有交易員手上的單照現在的市價結算，排名定下來。之後要再跑，按「開始比賽」。")) return;
    t.disabled = true;
    const r = await fetch("/api/race/stop", {method: "POST", headers: {"Content-Type": "application/json"}, body: "{}"}).catch(() => null), j = r ? await r.json().catch(() => ({})) : {};
    if (!r?.ok) { t.disabled = false; return alert("沒結束：" + (j.error || "連不上伺服器")); }
    for (let i = 0; i < 160; i++) {   // stops between rounds (up to 1 minute), then settles
      await new Promise(res => setTimeout(res, 1500));
      const s = await fetch("/api/state", {cache: "no-store"}).then(x => x.json()).catch(() => null);
      t.textContent = (s?.reset?.step || "停掉比賽") + "…";
      if (s && !s.reset?.busy) { if (s.reset?.error) alert("沒結束：" + s.reset.error); break; }
    }
    return load();
  }
  // + / − on a row: no restart. During a race the engine reads the lineup every round, so the trader joins (with this
  // race's capital, earlier rounds not back-filled) or sits out (positions closed at market) from the next round.
  const id = t.dataset.id, rest = t.dataset.v === "1", b = M.bots.find(x => x.id === id), nm = esc(RaceModel.nameOf(b)), run = running();
  const LMAX = S?.lineup?.max || 10, eq = (+(S?.race?.start_equity || 10000)).toLocaleString("en-US");
  if (!rest && t.classList.contains("full")) return rowMsg(`場上已滿 ${LMAX} 個（排隊中的也算），先「−」一個再加「${nm}」。`, "err");
  if (rest && run && !confirm(`讓「${RaceModel.nameOf(b)}」下場休息？\n手上的單照市價平掉，成績留著；之後可以再按「+」放回場上。`)) return;
  t.classList.add("busy");
  try {
    let r;
    if (ME?.admin) {
      const act = [...lineupNow()].filter(x => x !== id); if (!rest) act.push(id);
      r = await fetch("/api/lineup", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({market: "crypto", active: act})});
    } else r = await fetch("/api/me/rest", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({id, rest})});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.status);
    await load();
    rowMsg(!run ? (rest ? `「${nm}」不排進下一場。` : `「${nm}」排進下一場。按右上角「▶ 開始比賽」選時長、本金就開跑。`)
      : rest ? `「${nm}」下一輪（約 1 分鐘）下場，手上的單照市價平掉。` : `「${nm}」下一輪（約 1 分鐘）上場，從 ${eq} U 開始；之前的輪次不補。`, "ok");
  } catch (e) { t.classList.remove("busy"); rowMsg("沒改成：" + esc(e.message), "err"); }
}, true);

function render() {
  M = RaceModel.build(S, SRC);
  adminBar();
  const live = SRC === "live";
  $("#nav-live").classList.toggle("on", live); $("#nav-legacy").classList.toggle("on", !live);
  // the race's real length, from its own start and end (24 h, 12 h, a 5-minute trial…)
  const rc = S?.race || {}, ms = Date.parse(rc.planned_ends_at || rc.ends_at) - Date.parse(rc.started_at);
  const len = !(ms > 0) ? "" : ms >= 3600e3 ? ` · ${+(ms / 3600e3).toFixed(1)} 小時` : ` · ${Math.round(ms / 60e3)} 分鐘`;
  $("#h1").innerHTML = live ? `比分走勢 <small>加密貨幣${len}${/^T-/.test(rc.id || "") ? " · 試跑" : ""}</small>` : `舊版回放 <small>美股 9–10 月 · 真實紀錄</small>`;
  $("#lede").textContent = live ? "線往上是賺，往下是虧。點排名看它的策略卡；每一筆怎麼決定的，到「一筆交易」選它來看。" : "舊版 Astra 真的在美股跑過 22 天，每一筆都能查原文。";
  const r = M.race, mode = $("#mode");
  if (!live) { mode.className = "mode replay"; mode.textContent = "回放"; }
  else if (r?.status === "running") { mode.className = "mode live"; mode.textContent = "直播中"; }
  else if (r?.status === "finished") { mode.className = "mode replay"; mode.textContent = "已結束"; }
  else { mode.className = "mode idle"; mode.textContent = "待命"; }

  // ranking (more than 4 traders → compact rows that scroll; see .many in live.html)
  $("#stage").classList.toggle("many", M.bots.length > 4);
  const rows = M.bots.map(b => ({b, eq: RaceModel.equity(b)})).sort((a, z) => (z.eq ?? -1e9) - (a.eq ?? -1e9));
  const act = lineupNow(), LMAX = S?.lineup?.max || 10, sel = LU.on ? LU.sel : act;
  $("#stage").classList.toggle("editing", LU.on);
  $("#lu-btn").innerHTML = LU.on ? `正在調整<b>${sel.size}/${LMAX}</b>` : `調整陣容<b>${act.size}/${LMAX}</b>`;
  $("#lb-sub").textContent = LU.on ? `「−」拿下場、「＋」放上場，最多 ${LMAX} 個；按重新開始從零跑` : "點一行看它的策略卡";
  // admin: any trader, during a race (joins next round) or between races (goes into the next race's lineup);
  // anyone else: only their own trader, during a race. The server checks again.
  const canPM = b => live && !LU.on && !S?.archived && !isBench(b) && (!!ME?.admin || mine(b.id) && running());
  const full = act.size + waiting().length >= LMAX;
  const pm = (b, on) => !canPM(b) ? "" : on
    ? `<button class="pm on" data-id="${esc(b.id)}" data-v="1" title="${running() ? "拿下場休息" : "不排進下一場"}" aria-label="拿下場"></button>`
    : `<button class="pm off${full ? " full" : ""}" data-id="${esc(b.id)}" data-v="0" title="${full ? `場上已滿 ${LMAX} 個，先「−」一個` : running() ? "下一輪直接上場" : "排進下一場"}" aria-label="上場"></button>`;
  // official traders (and web ones on the field) on top; web traders not on the field in their own block below
  const onF = b => isBench(b) || sel.has(b.id), webOff = rows.filter(({b}) => b.source === "web" && !onF(b)), top = rows.filter(x => !webOff.includes(x));
  const q = live && !S?.archived ? waiting() : [];
  const tail = (webOff.length || q.length) ? `<div class="lbsep">網友配的（取好名字的）<small>${LU.on ? "點「＋」放上場" : ME?.admin ? "點右邊「+」直接上場" : "由站長按「+」排上場"}</small></div>`
    + webOff.map(x => rowHtml(x, -1)).join("") + q.map(w => `<div class="row q"><span class="rk">·</span><span class="nm"><span class="dot" style="background:${esc(w.color || "#c9b49a")};width:12px;height:12px"></span><span>${esc(w.name_hant || w.id)}<span class="tagw">排隊中</span></span></span><span class="v">${running() ? "下一輪檢查" : "開跑後加入"}</span></div>`).join("") : "";
  $("#lb").innerHTML = top.map((x, i) => rowHtml(x, i)).join("") + tail;
  function rowHtml({b, eq}, i) {
    const d = eq == null ? null : eq - RaceModel.startOf(b), bench = isBench(b), on = bench || sel.has(b.id);
    const sw = `<span class="sw${bench ? " fix" : on ? " on" : " off"}" title="${bench ? "" : on ? "拿下場" : "放上場"}">${bench ? "基準 · 一直在" : on ? "−" : "+"}</span>`;
    return `<a class="row${on ? "" : " rest"}${canPM(b) ? " hp" : ""}" data-id="${esc(b.id)}" href="/card.html?bot=${encodeURIComponent(b.id)}" style="border-color:${b.color}33">
      <span class="rk">${eq == null || i < 0 ? "—" : i + 1}</span>
      <span class="nm"><span class="dot" style="background:${b.color};width:16px;height:16px"></span><span>${esc(RaceModel.nameOf(b))}${b.source === "web" ? `<span class="tagw">${mine(b.id) ? "我的" : "網頁配的"}</span>` : ""}${!LU.on && eq != null && ["rest", "torest"].includes(RaceModel.stateOf(S, b).k) ? `<span class="tagr">${RaceModel.stateOf(S, b).label}</span>` : ""}<small>${esc(b.card?.tagline || "")}</small></span></span>${sw}
      <span class="v">${eq == null ? `<span class="wait">${RaceModel.stateOf(S, b).label}</span>` : `${money(eq)}<small class="${d > 0 ? "g" : d < 0 ? "r" : "d"}">${sgn(d)} U</small>`}</span>${pm(b, on)}</a>`;
  }

  const cnt = f => M.moments.filter(f).length, ks = M.moments.filter(RaceModel.isKey);
  $("#sofar").innerHTML = `<h4>${live ? (S.race?.status === "finished" ? "這場總計" : "這場到現在") : "22 天加起來"}</h4><div class="sf">
    <span><b>${live && S?.rounds ? Math.max(0, ...M.bots.map(b => S.rounds[b.id]?.n || 0)) : Math.round(cnt(m => m.e.type === "decision" || m.e.type === "missed") / Math.max(1, M.bots.length))}</b>每人幾輪</span>
    <span class="g"><b>${cnt(m => m.fill?.action === "open_long")}</b>買入</span>
    <span class="s"><b>${cnt(m => m.fill?.action === "open_short")}</b>做空</span>
    <span class="y"><b>${M.bots.reduce((n, b) => n + (b.ledger?.fills || []).filter(f => f.action === "close" || f.action === "close_short").length, 0)}</b>賣出 / 回補</span>
    <span class="r"><b>${ks.filter(m => !m.fill && m.plain?.k === "block").length}</b>被擋下</span>
    <span class="d"><b>${cnt(m => m.e.type === "missed")}</b>漏跑</span></div>
    <p>${live ? `每個交易員每 ${Math.max(1, Math.round((S.race?.interval_s || 300) / 60))} 分鐘算一輪。漏跑就是那一輪程式沒跑起來，事後不補。` : "舊版 Astra 22 天只出手 2 次，大部分時間被風控擋下。"}</p>`;
  redraw();
  const sp = span();

  // timeline
  const keys = M.moments.filter(RaceModel.isKey);
  const pos = t => sp ? Math.max(0, Math.min(100, (new Date(t) - sp[0]) / ((sp[1] - sp[0]) || 1) * 100)) : 0;
  const kind = m => m.e.type === "missed" ? ["miss", "?"] : m.e.action === "no_decision" ? ["nod", "?"] : !m.fill && m.e.ai?.decision && m.plain?.k !== "block" ? ["ai", "AI"] : m.fill?.action === "open_long" ? ["buy", "買"] : m.fill?.action === "open_short" ? ["short", "空"] : m.fill?.action === "close_short" ? ["sell", "補"] : m.fill?.action === "close" || m.e.action === "close" ? ["sell", "賣"] : ["block", "✕"];
  // Buys and sells never sit on top of each other (on the 22-day replay a buy and its sell 2 h later
  // would share a pixel): each one is nudged right to keep a 2.4% gap. The tooltip keeps the real time.
  const lane = ms => {
    let last = -9;
    const trades = ms.filter(m => m.fill).sort((a, z) => pos(a.e.ts) - pos(z.e.ts)).map(m => { const x = Math.max(pos(m.e.ts), last + 2.4); last = x; return [m, Math.min(100, x)]; });
    const rest = [];
    ms.filter(m => !m.fill).map(m => [m, pos(m.e.ts)]).sort((a, z) => a[1] - z[1]).forEach(([m, x]) => {
      const g = rest.at(-1);
      if (g && kind(g[0])[0] === kind(m)[0] && x - g[1] < 1.8) g[2].push(m); else rest.push([m, x, [m]]);
    });
    return [...rest, ...trades.map(([m, x]) => [m, x, [m]])];
  };
  $("#lanes").innerHTML = M.bots.map(b => `<div class="lane"><div class="who" style="color:${b.color}">${esc(RaceModel.nameOf(b))}</div><div class="track">${
    lane(keys.filter(m => m.e.bot === b.id)).map(([m, x, g]) => { const [c, t] = kind(m), n = g.length;
      const tip = n > 1 ? `${fmt(m.e.ts, M.tz)} – ${fmt(g.at(-1).e.ts, M.tz)} ${m.verdict} × ${n}` : `${fmt(m.e.ts, M.tz)} ${m.verdict}`;
      return `<a class="mk ${c}" style="left:${x}%" href="/trade.html?src=${SRC}&n=${m.i + 1}" title="${esc(tip)}">${t}${n > 1 ? `<i>${n}</i>` : ""}</a>`; }).join("")
  }${live && r?.status === "running" ? `<div class="now" style="left:${pos(new Date())}%"></div>` : ""}</div></div>`).join("");
  $("#axis").innerHTML = sp ? [0, 25, 50, 75, 100].map(p => `<span style="left:${p}%">${fmt(new Date(+sp[0] + (sp[1] - sp[0]) * p / 100).toISOString(), M.tz)}</span>`).join("") : "";
  const last = [...M.moments].reverse().find(m => m.e.type !== "decision" || m.plain?.k !== "wait") || M.moments.at(-1);
  $("#latest").innerHTML = last ? `<span class="d">最新 · ${fmt(last.e.ts, M.tz)} ·</span> <b style="color:${last.bot?.color}">${esc(RaceModel.nameOf(last.bot))}</b> <span class="${last.vc}">${esc(last.verdict)}</span> — ${esc(last.saw)}` : `<span class="d">還沒有任何紀錄</span>`;
  $("#src-note").textContent = live ? `${M.tzName} · 每 ${Math.round((r?.interval_s || 300) / 60)} 分鐘看一次盤` : `${M.tzName} · 只出手 ${M.moments.filter(m => m.fill?.action === "open_long").length} 次，${M.moments.length} 筆紀錄都能查原文`;
  tick();
}

// New marked points (every ~15 s) slide in from the right end of the line over 0.8 s instead of appearing at once.
let shownTo = 0, anim = 0;
function lastT() { return Math.max(0, ...(M?.bots || []).filter(RaceModel.hasLedger).map(b => +new Date(RaceModel.curve(b).at(-1)?.ts || 0))); }
function redraw() {
  const sp = span();
  if (!sp) return drawChart(Date.now(), Date.now() + 1);
  const end = lastT(), from = shownTo;
  cancelAnimationFrame(anim);
  if (SRC !== "live" || !from || end <= from || end - from > 120000 || document.hidden) { shownTo = end; return drawChart(+sp[0], +sp[1]); }
  const st = performance.now();
  const step = () => { const f = Math.min(1, (performance.now() - st) / 800), e = 1 - (1 - f) ** 3; const u = from + (end - from) * e; drawChart(+sp[0], +sp[1], f < 1 ? u : Infinity); if (f < 1) anim = requestAnimationFrame(step); };
  shownTo = end; step();
}
// phone: the panel's width follows the window, so draw the chart again (desktop keeps its fixed size)
let rzT = 0, wasPhone = phone();
addEventListener("resize", () => { clearTimeout(rzT); rzT = setTimeout(() => { if (M && (phone() || wasPhone)) redraw(); wasPhone = phone(); }, 120); });

function tick() {
  const r = M?.race;
  if (SRC === "legacy") { $("#clock").innerHTML = `22 天<small>9/15 – 10/23</small>`; return; }
  if (r?.status === "running") $("#clock").innerHTML = `${hms(Math.max(0, (Date.now() - new Date(r.started_at)) / 1000))}<small>已進行 · 還剩 ${hms(Math.max(0, (new Date(r.ends_at) - Date.now()) / 1000))}</small>`;
  else if (r?.status === "finished") $("#clock").innerHTML = `結束<small>${fmt(r.finished_at || r.ends_at, RaceModel.TZ.live)} ${RaceModel.TZN.live}</small>`;
  else $("#clock").innerHTML = `00:00:00<small>還沒開跑</small>`;
}

async function load() {
  try { S = await Arena.readState({race: SRC === "live"}); render(); if ($("#racenote")) { const note = SRC === "live" ? Arena.raceNote(S) : ""; $("#racenote").innerHTML = note; $("#lede").style.display = note ? "none" : ""; $("#lu-btn").style.display = S.archived ? "none" : ""; } }
  catch (e) { $("#lb").textContent = "讀不到比賽資料：" + e.message; }
}
if (SRC === "live") Arena.raceBar($("#racepick"), load);
Arena.fitStage();
loadMe().then(() => M && render());
load();
setInterval(() => M && tick(), 1000);
if (SRC === "live") setInterval(load, 10000);
