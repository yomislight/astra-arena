// The factor network as five readable steps, one market at a time (?m=crypto | us):
//   1 data sources -> 2 factors -> 3 traders (bots) -> 4 AI -> 5 risk gate + ledger
// Lines show which trader reads which factor. The strip at the bottom replays one real
// decision step by step and lights the boxes it went through. No record -> 待命.
"use strict";
const {esc, fmt, money} = Arena;
const $ = s => document.querySelector(s);
const MK = new URLSearchParams(location.search).get("m") === "us" ? "us" : "crypto";
let S, M, FBY = {}, BOTS = [], EX = [], ei = 0, step = 0, timer, exLegacy = false, hovering = false;

// Plain names for the data sources (the config keeps the short ones for the old page).
const SRC_TXT = {
  c1: ["幣安現貨報價", "買價、賣價（只讀，不能下單）"], c2: ["5 分鐘 K 線", "BTC · ETH · SOL · BNB · XRP"],
  c3: ["合約數據", "資金費率、持倉量（只讀）"], c4: ["市場情緒", "恐懼貪婪指數、BTC 市佔"],
  s3: ["經濟日曆", "CPI、利率會議（人工核對）"], s5: ["利率 · 美元", "美國 10 年期利率、美元指數"], s4: ["新聞", "還沒接"],
  s1: ["即時報價", "買價、賣價、大盤指數（只讀）"], s2: ["5 分鐘 K 線", "SPY · QQQ · AAPL · NVDA 等 6 支"], s6: ["持倉申報", "13F、國會交易（還沒接）"],
};
const SRC_ORDER = MK === "us" ? ["s1", "s2", "s3", "s5", "s6", "s4"] : ["c1", "c2", "c3", "c4", "s3", "s5", "s4"];
const BENCH = MK === "us" ? "SPY 基準" : "BTC 基準";
const srcOf = f => typeof f.source === "object" ? f.source[MK] : f.source;

// What each round ended as, counted from the real records of this market's traders (0 stays 0).
function outcomeBox() {
  const mine = new Set(BOTS.map(b => b.id)), ev = [...(S.events || []), ...(S.replay_events || [])].filter(e => mine.has(e.bot) && e.type !== "fill");
  const oc = (e => e.outcome || ((e.plain?.k) === "block" ? "blocked" : {open_long: "long", open_short: "short", close: "close", close_short: "close", hold: "hold", ask_ai: "pending"}[e.action] || "none")), n = fn => ev.filter(fn).length;
  const sh = S.risk?.short || {}, shortOn = !!sh.allowed && (sh.markets || []).includes(MK);
  const shorters = BOTS.filter(b => b.astra_rules?.short), ns = n(e => oc(e) === "short");
  const row = (k, v, c, tip) => `<div class="oi" data-tip="${esc(tip)}"><span>${k}</span><b class="${c}">${v}</b></div>`;
  return `<h4 class="och">⑥ 每一輪的結果</h4><div class="oc">`
    + row("做多", n(e => oc(e) === "long") + " 筆", "g", "先買進，漲了賣掉就賺，跌了就虧。")
    + row("做空", !shortOn ? "不開放" : ns || shorters.length ? ns + " 筆" : "待上線", "d", shortOn ? "先賣出，跌了買回來就賺，漲了就虧。模擬永續合約 1 倍，不加槓桿，風控跟做多一樣。" : "這個市場不做空。")
    + row("不交易", n(e => ["none", "hold"].includes(oc(e)) && e.action !== "missed" && e.action !== "no_decision") + " 輪", "", "沒信號、信號不夠，或手上拿著不動。也照實記。")
    + row("被攔下", n(e => oc(e) === "blocked") + " 輪", "r", "想做，但碰到風控或禁止條件，AI 也改不了。") + `</div>`;
}

function render() {
  const F = (S.factors?.factors || []).filter(f => (f.markets || []).includes(MK));
  FBY = Object.fromEntries(F.map(f => [f.id, f]));
  BOTS = (S.bots || []).filter(b => b.market === MK);
  M = RaceModel.build(S, "live");
  const used = new Set(BOTS.flatMap(b => [...Object.keys(b.factors || {}), ...(b.vetoes || [])]));
  const vetoOf = new Set(BOTS.flatMap(b => b.vetoes || []));
  // latest reading of each factor, from the newest decision that has one
  const rd = {};
  const mine = new Set(BOTS.map(b => b.id));          // only this market's readings
  for (const e of [...(S.events || [])].reverse().filter(e => mine.has(e.bot))) for (const [k, v] of Object.entries(e.readings || {})) if (!(k in rd)) rd[k] = v;

  // 1 sources
  const srcIds = SRC_ORDER.filter(id => F.some(f => srcOf(f) === id) || id === "s4");
  const srcOff = id => !F.some(f => srcOf(f) === id && f.data !== false);
  // connected sources one per row; every source not connected yet shares one row at the bottom
  const nameOfSrc = id => SRC_TXT[id]?.[0] || (S.factors?.sources || []).find(x => x.id === id)?.name || id;
  const allSrc = [...new Set([...srcIds, ...F.map(srcOf)])];
  const offSrc = allSrc.filter(srcOff);
  $("#c1").innerHTML = allSrc.filter(id => !srcOff(id)).map(id => `<div class="src" data-src="${id}" data-tip="${esc(SRC_TXT[id]?.[1] || "")}"><b>${esc(SRC_TXT[id]?.[0] || id)}</b><span>${esc(SRC_TXT[id]?.[1] || "")}</span></div>`).join("")
    + (offSrc.length ? `<div class="src off" data-tip="這些數據源還沒接上。沒有數據就不算，也不會假裝有。"><b>還沒接上 · ${offSrc.length} 個</b><span>${offSrc.map(id => esc(nameOfSrc(id))).join("、")}</span></div>` : "");

  // 2 factors: the ones the traders use first, then the rest, then one row for "no data yet"
  const on = F.filter(f => f.data !== false).sort((a, z) => used.has(z.id) - used.has(a.id));
  const off = F.filter(f => f.data === false);
  $("#c2").innerHTML = on.map(f => `<div class="fx" data-f="${f.id}" data-tip="${esc(f.plain)}"><b>${esc(f.name)}</b><span class="s">${esc(f.short)}</span>${vetoOf.has(f.id) ? `<span class="veto">禁止條件</span>` : rd[f.id] ? `<span class="v">${esc(rd[f.id])}</span>` : ""}</div>`).join("")
    + (off.length ? `<div class="fx off" data-tip="這些指標的數據來源還沒接上。沒有數據就不算，也不會假裝有。"><b>還沒接數據</b><span class="s">${off.map(f => esc(f.name)).join("、")}</span></div>` : "");

  // 3 traders
  $("#c3").classList.toggle("many", BOTS.length > 3);
  $("#c3").innerHTML = BOTS.map(b => {
    const n = Object.keys(b.factors || {}).length, v = (b.vetoes || []).length, eq = RaceModel.equity(b);
    const meta = b.rules?.benchmark ? "不看指標，開賽買了就不動" : `看 ${n} 個指標${v ? ` · ${v} 個禁止條件` : ""}`;
    return `<div class="bt" data-b="${b.id}" style="--c:${b.color};border-color:${b.color}55" data-tip="${esc(b.card?.summary || b.style || "")}"><h3><span class="dot" style="background:${b.color};width:14px;height:14px"></span>${esc(RaceModel.nameOf(b))}</h3><div class="tg">${esc(b.card?.tagline || "")}</div><div class="mt">${meta}</div></div>`;
  }).join("");

  // 4 AI: say plainly whether GPT-6.3 is in the loop right now
  const aiOn = BOTS.some(b => b.brain === "hybrid" || b.astra_rules);
  $("#c4").innerHTML = `<div class="box" id="ai" style="flex:1"><h3>GPT-6.3 Astra</h3>
    <p>交易員的分數過了門檻，才把數字交給 AI。</p><p>AI 決定兩件事：<b>買不買</b>、<b>買多少</b>。</p><p>${BENCH}不問 AI。</p>
    ${aiOn ? `<span class="pill g">已接上：每次決定都會記下 AI 的理由</span>` : `<span class="pill y">現在沒有 token：先暫停 AI，由規則直接決定</span>`}</div>`;

  // 5 risk + ledger
  const r = S.risk || {};
  $("#c5").innerHTML = `<div class="box" id="risk"><h3>風控（寫死）</h3>
      <div class="rule"><span>一筆最多虧</span><b>${r.max_loss_per_trade_usdt} U</b></div>
      <div class="rule"><span>一天最多虧</span><b>${r.max_daily_loss_usdt} U</b></div>
      <div class="rule"><span>一筆最多用本金</span><b>${r.max_position_pct}%</b></div>
      <div class="rule"><span>買賣價差超過</span><b>${((r.paper?.max_spread_bps ?? 15) / 100).toFixed(2)}% 不買</b></div></div>
    <div class="box" id="led" style="flex:1"><h3>模擬帳本</h3>${BOTS.map(b => { const eq = RaceModel.equity(b); return `<div class="eq"><span class="dot" style="background:${b.color}"></span>${esc(RaceModel.nameOf(b))}<b class="${eq == null ? "d" : eq > RaceModel.startOf(b) ? "g" : eq < RaceModel.startOf(b) ? "r" : ""}">${eq == null ? "待命" : money(eq) + " U"}</b></div>`; }).join("")}<p style="font-size:13px;color:var(--dim);margin:2px 0 4px;line-height:1.3">每人 10,000 U，只記帳不下真單</p>${outcomeBox()}</div>`;

  const st = $("#st"), race = S.race;
  $("#mkname").textContent = MK === "us" ? "美股" : "加密貨幣";
  if (MK === "us") { st.className = "st mode idle"; st.textContent = "美股場待命"; }
  else if (race?.status === "running") { st.className = "st mode live"; st.textContent = "比賽進行中"; }
  else if (race?.status === "finished") { st.className = "st mode replay"; st.textContent = "比賽已結束"; }
  else { st.className = "st mode idle"; st.textContent = "比賽待命"; }

  requestAnimationFrame(() => { wires(); hookHover(); });
  examples();
}

// ---------- wires ----------
const K = () => document.getElementById("stage").getBoundingClientRect().width / 1920;
function box(el) {
  const s = document.getElementById("stage").getBoundingClientRect(), r = el.getBoundingClientRect(), k = K();
  return {l: (r.left - s.left) / k, r: (r.right - s.left) / k, t: (r.top - s.top) / k, b: (r.bottom - s.top) / k, y: (r.top + r.height / 2 - s.top) / k};
}
const curve = (x1, y1, x2, y2) => `M${x1},${y1} C${(x1 + x2) / 2},${y1} ${(x1 + x2) / 2},${y2} ${x2},${y2}`;
function wires(hot) {
  const out = [];
  const add = (d, a) => out.push(`<path d="${d}" fill="none" ${a}/>`);
  // sources -> factors
  document.querySelectorAll("#c2 .fx[data-f]").forEach(fx => {
    const s = document.querySelector(`#c1 [data-src="${srcOf(FBY[fx.dataset.f])}"]`);
    if (!s) return;
    const a = box(s), b = box(fx);
    add(curve(a.r, a.y, b.l, b.y), `stroke="#3a2e26" stroke-width="1.5"`);
  });
  // factors -> traders (colour = trader, thickness = weight, dashed red = veto)
  for (const bt of BOTS) {
    const bEl = document.querySelector(`#c3 [data-b="${bt.id}"]`);
    if (!bEl) continue;
    const B = box(bEl), on = !hot || !hot.bot || hot.bot === bt.id;
    for (const [f, w] of Object.entries(bt.factors || {})) {
      const el = document.querySelector(`#c2 [data-f="${f}"]`); if (!el) continue;
      const A = box(el), lit = hot?.factors?.includes(f) && on;
      add(curve(A.r, A.y, B.l, B.y), `stroke="${bt.color}" stroke-width="${(1.5 + w * 8).toFixed(1)}" stroke-opacity="${!hot ? .55 : lit ? 1 : on ? .35 : .07}"`);
    }
    for (const f of bt.vetoes || []) {
      const el = document.querySelector(`#c2 [data-f="${f}"]`); if (!el) continue;
      const A = box(el);
      add(curve(A.r, A.y, B.l, B.y), `stroke="#ff5f6d" stroke-width="1.5" stroke-dasharray="5 6" stroke-opacity="${!hot ? .35 : on ? .5 : .05}"`);
    }
    // trader -> AI (the benchmark skips the AI and goes straight to the risk gate)
    const ai = box($("#ai")), risk = box($("#risk"));
    if (bt.rules?.benchmark) add(curve(B.r, B.y, risk.l, risk.y), `stroke="${bt.color}" stroke-width="2" stroke-opacity="${on ? .5 : .08}" stroke-dasharray="2 6"`);
    else add(curve(B.r, B.y, ai.l, ai.y), `stroke="${bt.color}" stroke-width="3" stroke-opacity="${on ? .6 : .08}"`);
  }
  const ai = box($("#ai")), risk = box($("#risk")), led = box($("#led"));
  add(curve(ai.r, ai.y, risk.l, risk.y), `stroke="#ffa95c" stroke-width="3" stroke-opacity=".6" marker-end="url(#ar)"`);
  add(`M${(risk.l + risk.r) / 2},${risk.b} L${(led.l + led.r) / 2},${led.t}`, `stroke="#ffa95c" stroke-width="3" stroke-opacity=".6" marker-end="url(#ar)"`);
  $("#wires").innerHTML = `<defs><marker id="ar" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#ffa95c"/></marker></defs>` + out.join("");
}

// ---------- hover: plain explanations, and a trader's own factors ----------
function hookHover() {
  const tip = $("#tip");
  document.querySelectorAll("[data-tip]").forEach(el => {
    el.onmouseenter = () => {
      if (!el.dataset.tip) return;
      const b = box(el); tip.textContent = el.dataset.tip; tip.hidden = false;
      tip.style.left = Math.min(1480, b.l) + "px"; tip.style.top = (b.b + 8) + "px";
      clearTimeout(timer); hovering = true;          // the example waits while you read
      if (el.dataset.b) focusBot(el.dataset.b);
    };
    el.onmouseleave = () => { tip.hidden = true; hovering = false; if (el.dataset.b) focusBot(null); timer = setTimeout(next, 1200); };
  });
  document.querySelectorAll("#c3 .bt").forEach(el => el.onclick = () => go(`/card.html?bot=${encodeURIComponent(el.dataset.b)}`));
}
function focusBot(id) {
  if (!id) { clearLit(); wires(); return; }
  const b = BOTS.find(x => x.id === id), fs = [...Object.keys(b.factors || {}), ...(b.vetoes || [])];
  document.querySelectorAll("#c2 .fx[data-f]").forEach(el => el.classList.toggle("dim", !fs.includes(el.dataset.f)));
  document.querySelectorAll("#c3 .bt").forEach(el => el.classList.toggle("dim", el.dataset.b !== id));
  wires({bot: id, factors: fs});
}
function clearLit() { document.querySelectorAll(".dim,.lit").forEach(el => el.classList.remove("dim", "lit")); }
// links go through the one-page site when embedded
function go(href) { if (Arena.EMBED) parent.postMessage({arenaGo: href}, location.origin); else location.href = href; }

// ---------- the example strip ----------
function examples() {
  EX = MK === "us" ? [] : M.moments.filter(RaceModel.isKey);
  // examples: real buys and sells first, then blocks; missed runs only if nothing else happened yet
  { const fills = EX.filter(m => m.fill), blocks = EX.filter(m => !m.fill && m.e.type !== "missed");
    const pick = [...fills.slice(-4), ...blocks.slice(-2)].sort((a, b) => a.i - b.i);
    EX = pick.length ? pick : EX.slice(-6); }   // the US race has not run: its examples are the old Astra's
  exLegacy = false;
  if (!EX.length && MK === "us") {   // US: the race has not run, so show real decisions of the old Astra (US stocks), clearly labelled
    const L = RaceModel.build(S, "legacy");
    const blocks = L.moments.filter(m => !m.fill && m.plain?.k === "block" && /點差|數據|大盤|風險|報價/.test(m.gate + m.saw));
    EX = [...L.moments.filter(m => m.fill?.action === "open_long"), ...blocks.slice(0, 3)];
    EX.tz = L.tz; exLegacy = true;
  }
  ei = Math.min(ei, Math.max(0, EX.length - 1));
  play();
}
function play() { clearTimeout(timer); step = 0; drawEx(); if (!hovering) timer = setTimeout(next, 1700); }
function next() { if (hovering) return; if (++step > 5) { ei = (ei + 1) % Math.max(1, EX.length); play(); return; } drawEx(); timer = setTimeout(next, step === 5 ? 3200 : 1700); }

function drawEx() {
  const m = EX[ei];
  if (!m) { $("#ex-t").innerHTML = `例子 <small>加密貨幣場還沒開跑。開跑後，這裡會一步一步播放每一筆真實決定（美股的舊紀錄放在美股那邊，不混在一起）</small>`; $("#ex-s").innerHTML = ""; return; }
  const b = m.bot || {}, e = m.e, sym = e.symbol || m.fill?.symbol || "";
  const fs = (e.factors_used?.length ? e.factors_used : Arena.recognize(m.plain?.d || e.text || "", S.factors?.factors || [])).filter(f => FBY[f]);
  const ai = e.ai ? (e.ai.reason_plain ? `「${e.ai.reason_plain}」` : e.action === "no_decision" ? "AI 沒有回覆，照實記錄" : "交給 AI")
    : exLegacy ? "舊版：AI 直接讀數字做判斷" : b.rules?.benchmark ? `${BENCH}不問 AI` : "沒用 AI（現在由規則決定）";
  const S5 = [
    ["① 看行情", exLegacy ? `抓到 ${sym || "各股"} 的最新報價` : `抓到 ${sym || "各幣"} 的最新價格和 K 線`],
    ["② 算指標", m.saw || "—"],
    ["③ 交易員打分", `${RaceModel.nameOf(b)}：${m.verdict}`],
    ["④ AI 判斷", ai],
    ["⑤ 風控 · 記帳", `${m.gate}${m.result ? " → " + m.result : ""}`],
  ];
  const cols = [[40, 290], [330, 890], [950, 1250], [1300, 1570], [1610, 1880]];
  $("#ex-t").innerHTML = `例子 ${ei + 1}/${EX.length}：<span style="color:${b.color}">${esc(RaceModel.nameOf(b))}</span> <span class="${m.vc}">${esc(m.verdict)}</span> <small>${fmt(e.ts, exLegacy ? EX.tz : RaceModel.TZ.live)} ${exLegacy ? "美東時間 · 取自舊版 9–10 月真實紀錄（新比賽還沒開跑）" : "日本時間"}</small><a href="#" id="ex-go">看完整拆解 →</a>`;
  $("#ex-go").onclick = ev => { ev.preventDefault(); go(`/trade.html?${exLegacy ? "src=legacy&" : ""}n=${m.i + 1}`); };
  $("#ex-s").innerHTML = S5.map(([k, t], i) => `<div class="sx${i < step ? " on" : ""}${i === step - 1 ? " now" : ""}" style="left:${cols[i][0] - 60}px;width:${cols[i][1] - cols[i][0]}px"><div class="k">${k}</div><div class="x">${esc(t)}</div></div>`).join("");
  // light the boxes the example went through, step by step
  clearLit();
  // the old Astra's examples use US-stock factors and a bot that is not on this page: light nothing rather than dim everything
  if (step >= 2 && fs.length) document.querySelectorAll("#c2 .fx[data-f]").forEach(el => el.classList.toggle(fs.includes(el.dataset.f) ? "lit" : "dim", true));
  if (step >= 3 && BOTS.some(x => x.id === b.id)) document.querySelectorAll("#c3 .bt").forEach(el => el.classList.toggle(el.dataset.b === b.id ? "lit" : "dim", true));
  if (step >= 4) $("#ai")?.classList.add("lit");
  if (step >= 5) { $("#risk")?.classList.add("lit"); $("#led")?.classList.add("lit"); }
  wires(step >= 2 && fs.length ? {bot: step >= 3 && BOTS.some(x => x.id === b.id) ? b.id : null, factors: fs} : null);
}

async function load() {
  try { S = await Arena.readState(); render(); }
  catch (err) { $("#c2").textContent = "讀不到資料：" + err.message; }
}
Arena.fitStage();
addEventListener("resize", () => requestAnimationFrame(() => wires()));
load();
setInterval(async () => { try { const n = await Arena.readState(); if ((n.events || []).length !== (S.events || []).length || n.race?.status !== S.race?.status) { S = n; render(); } } catch {} }, 15000);
