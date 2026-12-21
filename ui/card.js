// Strategy card: one bot, in plain words, with its real results and the exact
// rules text handed to the AI. Download builds the files in the browser.
// Nothing is invented: bots that have not run show 待命, rules not yet written show 還沒定.
"use strict";
const {esc, fmt, money, signed, equityAt, trades, refAttrs} = Arena;
const $ = s => document.querySelector(s);
const modal = Arena.installSourceModal();
const want = new URLSearchParams(location.search).get("bot") || "crypto_momentum";
let S, B, FBY = {}, MK = {}, C = {};

const botName = b => b.name_hant || b.name;
const hasLedger = b => !!(b?.ledger && (b.ledger.fills || b.ledger.curve));
const market = b => MK[b.market || "us"] || {name: b.market};
const tz = b => b.replay_only ? "America/Chicago" : (b.market || "crypto") === "crypto" ? "Asia/Tokyo" : "America/New_York";

function sections(b) {
  const card = b.card || {}, r = S.risk || {}, m = b.market || "us";
  const watch = Object.entries(b.factors || {}).map(([f, w]) => ({f: FBY[f], w, veto: false}))
    .concat((b.vetoes || []).map(f => ({f: FBY[f], w: null, veto: true})));
  const R = b.rules || {}, fname = f => FBY[f]?.name || f;
  const nodata = f => FBY[f]?.data === false ? "（還沒接數據，這條目前沒檢查）" : "";
  const buy = card.buy ? {items: card.buy, todo: false}
    : R.buy_score != null ? {items: [
        `把 ${Object.keys(b.factors || {}).map(fname).join("、")} 各自的訊號（−1 到 +1）照權重平均成一個分數`,
        `分數 ≥ ${R.buy_score >= 0 ? "+" : ""}${R.buy_score} 才考慮買；有數據的因子要佔權重 ${Math.round((R.min_coverage ?? 0.6) * 100)}% 以上，數據不夠就不買`,
        "幾個同時過線，買分數最高、而且禁止條件都沒亮的那一個",
        `一次只拿一筆，每 ${Math.max(1, Math.round((S.race?.interval_s || 60) / 60))} 分鐘看一次盤`,
        ...(b.brain === "hybrid" ? ["過了以上，再交給 AI 做最後確認，AI 可以說不買，但不能跳過禁止條件和風控"] : []),
      ], todo: false}
    : {items: ["還沒定", `目前只有方向：${card.summary || b.style}`], todo: true};
  const forbid = (r.forbidden || []).map(k => ({options: "期權", futures: "期貨", dated_futures: "交割期貨", margin: "保證金借貸", leverage: "槓桿", low_liquidity: "低流動性標的"}[k] || k));
  // engine writes the plain sentence itself (risk.json forbidden_plain); show it verbatim, translate the keys only as a fallback
  const forbidLine = r.forbidden_plain || (forbid.length ? `${forbid.join("、")}一律不碰` : "");
  const noBuy = card.no_buy || [
    ...(b.vetoes || []).map(f => `「${fname(f)}」亮起就不准買（${FBY[f]?.short || ""}）${nodata(f)}`),
    ...((b.vetoes || []).includes("f_cal") ? ["比賽前沒人核對當天經濟日曆，也算亮起：查不到就不買"] : []),
    ...((b.vetoes || []).includes("f_spr") ? [`買賣價差超過 ${((r.paper?.max_spread_bps ?? 15) / 100).toFixed(2)}% 不買`] : []),
    ...(r.no_entry_when_market_closed && m === "us" ? ["休市和收盤前 30 分鐘不開新倉"] : []),
    ...(forbidLine ? [forbidLine] : []),
  ];
  const risk = card.risk || [
    ...(r.max_position_pct != null ? [`單筆最多用本金 ${r.max_position_pct}%（${money(b.start_equity * r.max_position_pct / 100, 0)} U）`] : []),
    ...(r.max_loss_per_trade_usdt != null ? [`單筆最多虧 ${r.max_loss_per_trade_usdt} U`] : []),
    ...(r.max_daily_loss_usdt != null ? [`單日最多虧 ${r.max_daily_loss_usdt} U，到了就停`] : []),
    ...(R.stop_pct != null ? [`停損：買入價往下 ${R.stop_pct}%；目標：停損距離的 ${R.reward_risk} 倍（往上 ${(R.stop_pct * R.reward_risk).toFixed(1)}%）`] : []),
    ...(R.exit_score != null ? [`分數掉到 ${R.exit_score} 以下，代表買的理由不在了，賣出`] : []),
    ...(R.max_hold_min ? [`最多拿 ${R.max_hold_min / 60} 小時，沒到目標也賣`] : []),
    ...(R.flatten_us_min ? [`收盤前 ${R.flatten_us_min} 分鐘全部賣掉，不留隔夜`] : []),
    ...(card.risk_extra || []),
  ];
  return {card, watch, buy, noBuy, risk};
}

function stats(b) {
  const L = b.ledger, evs = (S.replay_events || []).concat(S.events || []).filter(e => e.bot === b.id);
  const tr = trades(L), closed = tr.filter(t => t.close);
  const eq = hasLedger(b) ? equityAt(L) : null, start = L?.start_equity ?? b.start_equity ?? 10000;
  return {
    eq, pnl: eq == null ? null : eq - start, ret: eq == null ? null : (eq - start) / start * 100, tr, closed,
    wins: closed.filter(t => t.close.pnl > 0).length, losses: closed.filter(t => t.close.pnl < 0).length,
    decisions: evs.filter(e => e.type === "decision").length,
    noTrade: evs.filter(e => e.type === "decision" && e.action === "no_trade").length,
    missed: evs.filter(e => e.type === "missed").length,
    first: evs[0]?.ts, last: evs.at(-1)?.ts,
  };
}

// The card shows one line per question; the download keeps every detail.
// Rules GPT-6.3 Astra designed (bot.json "astra_rules"): signal → AI decides → program exits.
function briefAstra(b) {
  const A = b.astra_rules, sig = A.signal || {}, ex = A.exit || {}, ai = A.ai || {}, C = RaceModel.condText;
  const inds = [...new Set([...(sig.all || []), ...(sig.any || [])].flatMap(c => [c.ind, c.ref]).filter(Boolean))];
  const watch = `<div class="chips">${inds.map(i => `<span class="chip">${esc(RaceModel.indName(i))}</span>`).join("")}</div>`;
  const anyL = (sig.any || []).map(C);
  const all = (sig.all || []).map(C).join("、"), any = anyL.length > 1 ? `而且 ${anyL.join(" 或 ")} 其中一個` : anyL[0] || "";
  const [lo, hi] = ai.size_pct_of_max || [];
  const direct = !!ai.direct_on_signal;   // demo setting: a lit signal trades by the rules, GPT-6.3 is not asked
  const ss = A.short?.signal, sAll = (ss?.all || []).map(C).join("、"), sAny = (ss?.any || []).map(C).join(" 或 ");
  const buy = `${[all, any].filter(Boolean).join("、")} → ${direct ? "訊號亮了就照規則直接買，不問 GPT-6.3" : `交給 GPT-6.3 決定買不買${lo ? `、買多少（上限的 ${lo}–${hi}%）` : ""}`}`
    + (ss ? `；做空：${[sAll, sAny].filter(Boolean).join("、")} → ${direct ? "照規則直接做空" : "交給 GPT-6.3 決定"}` : "");
  const no = (A.vetoes || []).length ? `<div class="chips">${A.vetoes.map(c => `<span class="chip no">${esc(C(c))}</span>`).join("")}</div>` : "不看任何條件";
  const st = ex.stop || {}, tp = ex.take_profit, tr = ex.trail;
  const stop = [
    st.type === "pct" ? `跌 ${st.value}% 就賣` : st.type === "atr" ? `跌 ${st.min_pct}–${st.max_pct}% 就賣（看波動）` : "",
    tp?.type === "rr" && st.type === "pct" ? `漲 ${+(st.value * tp.value).toFixed(2)}% 就收` : tp?.type === "rr" ? `賺到停損的 ${tp.value} 倍就收` : tp?.type === "pct" ? `漲 ${tp.value}% 就收` : "",
    tr ? `漲過 ${tr.activate_pct}% 後回落 ${tr.giveback_pct}% 就賣` : "",
    ex.max_hold_min ? `最多拿 ${+(ex.max_hold_min / 60).toFixed(1)} 小時` : "",
  ].filter(Boolean).join("，");
  const sx = A.short?.exit || (A.short ? ex : null), sst = sx?.stop || {}, stp = sx?.take_profit;
  const shortStop = sx ? `；做空反過來：漲 ${sst.type === "pct" ? `${sst.value}%` : sst.type === "atr" ? `${sst.min_pct}–${sst.max_pct}%` : "到停損"} 就認賠${stp?.type === "rr" && sst.type === "pct" ? `，跌 ${+(sst.value * stp.value).toFixed(2)}% 就收` : stp?.type === "pct" ? `，跌 ${stp.value}% 就收` : ""}` : "";
  return [["它看什麼", watch], ["什麼時候買", esc(buy)], ["什麼時候不買", no], ["怎麼停損", esc((stop || "還沒定") + shortStop)]];
}

function brief(b) {
  if (b.astra_rules) return briefAstra(b);
  const R = b.rules || {}, card = b.card || {}, short = card.short;
  const fl = Object.entries(b.factors || {});
  const watch = fl.length ? `<div class="chips">${fl.map(([f, w]) => `<span class="chip w">${esc(FBY[f]?.name || f)}${w != null ? `<b>${Math.round(w * 100)}%</b>` : ""}</span>`).join("")}</div>` : "什麼都不看";
  const buy = short?.buy || (R.benchmark ? `開賽就買 ${b.watchlist[0]}，一直拿著` : R.buy_score != null ? `上面 ${fl.length} 項照比重算出的分數夠高（≥ +${R.buy_score}）就買${(b.sides || []).includes("short") ? `，夠低（≤ −${R.buy_score}）就做空（模擬永續合約 1 倍）` : ""}，一次只拿一筆${b.brain === "hybrid" ? "，最後問 GPT-6.3" : "；照規則直接成交，不問 AI"}` : "還沒定");
  const no = short?.no_buy ? `<div class="chips">${short.no_buy.map(t => `<span class="chip no">${esc(t)}</span>`).join("")}</div>`
    : (b.vetoes || []).length ? `<div class="chips">${b.vetoes.map(f => FBY[f]?.data === false ? `<span class="chip off">${esc(FBY[f]?.veto_label || FBY[f]?.name)}（還沒接數據）</span>` : `<span class="chip no">${esc(FBY[f]?.veto_label || FBY[f]?.name || f)}</span>`).join("")}</div>`
    : "不看任何條件";
  const stop = short?.risk || (R.benchmark ? "不設停損，拿到比賽結束" : R.stop_pct != null ? `${(b.sides || []).includes("short") ? `往不利的方向走 ${R.stop_pct}% 就認賠，往有利的方向走 ${(R.stop_pct * R.reward_risk).toFixed(1)}% 就收` : `跌 ${R.stop_pct}% 就賣，漲 ${(R.stop_pct * R.reward_risk).toFixed(1)}% 就收`}，最多拿 ${R.max_hold_min / 60} 小時` : "還沒定");
  return [["它看什麼", watch], ["什麼時候買", esc(buy)], ["什麼時候不買", no], ["怎麼停損", esc(stop)]];
}

// ---------- the cards (a card game: the hand at the bottom, the picked card dealt big on the left) ----------
const isBench = b => !!b.rules?.benchmark || /baseline/.test(b.id);
const inRace = b => !(S.race?.status === "running" && Array.isArray(S.race.bots)) || S.race.bots.includes(b.id) || b.replay_only;
const plain = h => { const d = document.createElement("div"); d.innerHTML = h; return d.textContent; };
const hrs = m => m == null ? "—" : `${+(m / 60).toFixed(1)}h`;
const pc = v => v == null ? "—" : `${+(+v).toFixed(2)}%`;
// on a phone (shared.js puts "m" on <html> under 820px) the big card is drawn to the screen's width, not 416px
const phone = () => document.documentElement.classList.contains("m");
const bpW = () => phone() ? Math.max(260, Math.min(416, innerWidth - 64)) : 416;   // stage padding 2×16, card frame 2×10, blueprint margin 2×6
// everything printed on a card, read from bot.json
function cardData(b) {
  const A = b.astra_rules, R = b.rules || {};
  let looks, nVeto, stop, take, hold;
  if (A) {
    const sig = A.signal || {}, ex = A.exit || {}, st = ex.stop || {}, tp = ex.take_profit;
    looks = [...new Set([...(sig.all || []), ...(sig.any || [])].flatMap(c => [c.ind, c.ref]).filter(Boolean))].map(i => ({name: RaceModel.indName(i), w: null}));
    nVeto = (A.vetoes || []).length;
    stop = st.type === "pct" ? pc(st.value) : st.type === "atr" ? `${st.min_pct}–${st.max_pct}%` : "—";
    take = tp?.type === "pct" ? pc(tp.value) : tp?.type === "rr" && st.type === "pct" ? pc(st.value * tp.value) : tp?.type === "rr" ? `${tp.value}×` : "—";
    hold = hrs(ex.max_hold_min);
  } else {
    looks = Object.entries(b.factors || {}).map(([f, w]) => ({name: FBY[f]?.name || f, w, off: FBY[f]?.data === false}));
    nVeto = (b.vetoes || []).length;
    stop = R.stop_pct != null ? pc(R.stop_pct) : "—";
    take = R.stop_pct != null && R.reward_risk ? pc(R.stop_pct * R.reward_risk) : "—";
    hold = R.benchmark ? "到結束" : hrs(R.max_hold_min);
  }
  const ai = isBench(b) ? ["對照組", "不做決定"] : A?.ai?.direct_on_signal ? ["交易員", "訊號亮就成交，不問 GPT-6.3"] : A || b.brain === "hybrid" ? ["交易員", "最後問 GPT-6.3"] : ["交易員", "只照規則，不問 AI"];
  const side = (b.sides || ["long"]).includes("short") || A?.short ? "多空都做" : "只做多";
  return {looks, nVeto, stop, take, hold, ai, side};
}
function equityOf(b) {
  const st = stats(b);
  if (st.eq == null) return {txt: `${RaceModel.stateOf(S, b).label} · 還沒有紀錄`, st};
  return {st};
}
// the hand's order: traders by money now (no record → after), the yardstick last
function handList() {
  const all = S.bots.filter(x => x.market === "crypto" || x === B);
  const eq = x => stats(x).eq;
  return all.filter(x => !isBench(x)).sort((a, z) => (eq(z) ?? -1e12) - (eq(a) ?? -1e12)).concat(all.filter(isBench));
}
// the big card, drawn like a blueprint: the glyph in outline, the factors it watches as labelled parts on leader lines
function face(b) {
  const d = cardData(b), q = equityOf(b), st = q.st, c = b.color || "#ffa95c";
  const M = phone(), W = bpW(), H = 262, cx = W / 2, cy = H / 2 - 6, R = M ? 46 : 70, pw = M ? Math.floor((W - 2 * (R + 16)) / 2) - 4 : 118, ph = 36;
  const L = d.looks.slice(0, 6), slots = [22, 104, 186];
  let svg = `<circle class="ring" cx="${cx}" cy="${cy}" r="${R + 22}"/><circle class="ring2" cx="${cx}" cy="${cy}" r="${R}"/>`;
  if (M) svg = `<circle class="ring" cx="${cx}" cy="${cy}" r="${R + 16}"/><circle class="ring2" cx="${cx}" cy="${cy}" r="${R}"/>`;
  for (let k = 0; k < 24; k++) { const a = k / 24 * Math.PI * 2, r1 = R + (k % 6 ? 3 : 8); svg += `<line class="tick" x1="${cx + Math.cos(a) * R}" y1="${cy + Math.sin(a) * R}" x2="${cx + Math.cos(a) * r1}" y2="${cy + Math.sin(a) * r1}"/>`; }
  const parts = L.map((x, i) => {
    const left = i % 2 === 0, y = slots[Math.floor(i / 2)], px = left ? 4 : W - 4 - pw;
    const ex = left ? px + pw : px, ey = y + ph / 2, mx = left ? ex + 18 : ex - 18;
    const a = Math.atan2(ey - cy, (left ? -1 : 1) * 1e-9 + (mx - cx)), tx = cx + Math.cos(a) * (R + 2), ty = cy + Math.sin(a) * (R + 2);
    svg += `<polyline class="lead" style="animation-delay:${-i * .3}s" points="${ex},${ey} ${mx},${ey} ${tx.toFixed(1)},${ty.toFixed(1)}"/><circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="2.5" fill="${c}"/>`;
    return `<div class="part ${left ? "l" : ""}${x.off ? " off" : ""}" style="left:${px}px;top:${y}px${M ? `;width:${pw}px` : ""}"><b>${x.w != null ? Math.round(x.w * 100) + "%" : "條件"}</b>${esc(x.name)}${x.off ? " · 未接" : ""}</div>`;
  }).join("");
  const list = handList(), idx = Math.max(0, list.indexOf(b)), pad = n => String(n).padStart(2, "0");
  const tag = b.card?.tagline || b.astra_rules?.summary || b.card?.summary || "";
  const eq = st.eq == null ? `<div class="eq w">${q.txt}</div>`
    : `<div class="eq">${money(st.eq)} U<small class="${st.pnl > 0 ? "g" : st.pnl < 0 ? "r" : ""}">${signed(st.pnl)}</small></div>`;
  return `<div class="bp-hd"><span class="bp-ic">${esc(botName(b)[0] || "?")}</span><i></i>
      <div class="nm"><b>${esc(botName(b))}</b><span>${esc((b.name_en || b.id).toUpperCase())}</span></div><span class="mk">${esc(market(b).name || "")}</span></div>
    <div class="bp"><svg viewBox="0 0 ${W} ${H}">${svg}</svg>${parts}<div class="glyph">${esc(botName(b)[0] || "?")}</div>
      ${L.length ? `<div class="cap">LOOKS AT · ${pad(d.looks.length)}${d.looks.length > L.length ? ` · 顯示前 ${L.length}` : ""}</div>` : `<div class="none">什麼都不看，開賽買了就放著</div>`}</div>
    <div class="bp-tag"><b>${esc(tag)}</b><span>${d.ai[0]} · ${d.ai[1]} · ${d.side} · ${d.nVeto} 個不買條件</span></div>
    <div class="bp-tb"><div class="s"><b>${d.stop}</b><span>停損</span></div><div class="t"><b>${d.take}</b><span>停利</span></div><div class="h"><b>${d.hold}</b><span>最多抱</span></div></div>
    <div class="bp-nav"><div class="ct">${pad(idx + 1)} / ${pad(list.length)}</div><div class="tt">${esc(botName(b))}</div>
      <div class="row2"><button data-step="-1" title="上一張">‹</button>${eq}<button data-step="1" title="下一張">›</button></div></div>`;
}
function hand() {
  const list = handList(), eq = x => stats(x).eq;
  const n = list.length + 1, W = 1840, cw = 128, gap = Math.min(152, (W - cw) / Math.max(1, n - 1)), x0 = (W - (cw + gap * (n - 1))) / 2, mid = (n - 1) / 2;
  const pos = i => `left:${x0 + i * gap}px;--rot:${((i - mid) * 1.4).toFixed(2)}deg;--dy:${((i - mid) ** 2 * 0.6).toFixed(1)}px;--d:${(i * 0.05).toFixed(2)}s`;
  let rank = 0;
  $("#hand").innerHTML = `<span class="lbl">手牌 · ${list.filter(x => !isBench(x)).length} 個交易員${list.some(isBench) ? " + 1 個對照組" : ""} · 點一張換上去，最後一張自己搓</span>` + list.map((x, i) => {
    const e = eq(x), st = stats(x), r = !isBench(x) && e != null ? ++rank : null;
    const k = RaceModel.stateOf(S, x).k;
    const tag = isBench(x) ? "對照組" : k === "rest" ? "休息中" : x.source === "web" ? "網頁配的" : !inRace(x) ? "下一場" : x.replay_only ? "舊版" : "";
    return `<div class="mc${x.id === B.id ? " on" : ""}" data-id="${esc(x.id)}" style="--c:${x.color || "#ffa95c"};${pos(i)}">
      ${r ? `<span class="rk">${r}</span>` : ""}${tag ? `<span class="tg">${tag}</span>` : ""}
      <div class="g">${esc(botName(x)[0] || "?")}</div><div class="n">${esc(botName(x))}</div><div class="t">${esc(x.card?.tagline || "")}</div>
      <div class="e">${e == null ? `<span class="wt">${RaceModel.stateOf(S, x).label}</span>` : `<span>${money(e, 0)}</span><span class="${st.pnl > 0 ? "g" : st.pnl < 0 ? "r" : "d"}">${signed(st.pnl)}</span>`}</div></div>`;
  }).join("") + `<a class="mc add" href="/build.html?m=crypto" style="${pos(list.length)}"><b>＋</b><span>自己搓一張</span><small>選指標、設停損，送上場</small></a>`;
  // the cards sit in one .strip (display:contents on desktop, so they still place against #hand; a swipe row on a phone)
  const h = $("#hand"), lbl = h.querySelector(".lbl"), strip = document.createElement("div");
  strip.className = "strip"; strip.append(...[...h.children].filter(x => x !== lbl)); h.append(strip);
  showOn();
}
// on a phone, scroll the swipe row (not the page) so the picked card is in view
function showOn(smooth) {
  const s = $("#hand .strip"), on = s?.querySelector(".mc.on");
  if (!phone() || !on) return;
  const left = on.offsetLeft - (s.clientWidth - on.offsetWidth) / 2;
  s.scrollTo({left: Math.max(0, left), behavior: smooth ? "smooth" : "auto"});
}
function render() {
  if ($("#quick")) $("#quick").hidden = !Object.keys(B?.factors || {}).length || !!B?.rules?.benchmark;   // the benchmark has nothing to copy
  const b = B, st = stats(b), idle = !hasLedger(b), r = S.risk || {};
  document.title = `ASTRA ARENA · ${botName(b)} 策略卡`;
  $("#tc").style.setProperty("--c", b.color || "#ffa95c");
  $("#face").innerHTML = face(b);
  $("#ttl-sub").textContent = b.astra_rules ? (b.astra_rules.ai?.direct_on_signal ? "規則由 GPT-6.3 Astra 設計；示範設定：訊號亮就照規則成交，不問 GPT-6.3" : "規則由 GPT-6.3 Astra 設計；停損和風控由程式執行，AI 改不了") : isBench(b) ? "對照組：開賽買了就不動" : "規則打分，過了門檻才考慮買";
  $("#rows").innerHTML = brief(b).map(([k, v]) => `<div class="rowx"><div class="k">${k}</div><div class="v">${v}</div></div>`).join("");
  // the engine's demo note (bot.json demo_tuning.why), shown word for word
  $("#demo").hidden = !b.demo_tuning?.why; $("#demo").classList.remove("open"); $("#demo").onclick = () => { $("#demo").classList.toggle("open"); Arena.postHeight?.(); }; if (b.demo_tuning?.why) $("#demo").innerHTML = Arena.demoNote(b.demo_tuning.why);
  $("#hard").textContent = b.replay_only ? "舊版 9–10 月真實規則（兩筆成交時是更早的試運行版）" : `全場共用：單筆最多虧 ${r.max_loss_per_trade_usdt} U · 一天最多虧 ${r.max_daily_loss_usdt} U · 一筆最多用 ${r.max_position_pct}% 本金 · 寫死在程式裡，AI 改不了${r.as_of_race && r.current ? `（這是這場開賽時的設定；之後的場次改成 ${r.current.max_position_pct}% · ${r.current.max_loss_per_trade_usdt} U · ${r.current.max_daily_loss_usdt} U）` : r.changed?.from ? `（調整之前的場次用的是 ${r.changed.from.max_position_pct}% · ${r.changed.from.max_loss_per_trade_usdt} U · ${r.changed.from.max_daily_loss_usdt} U）` : ""}`;
  if (idle) $("#result").innerHTML = `<div class="wait">${RaceModel.stateOf(S, b).label}<br><small>${inRace(b) ? "還沒開跑，沒有成績" : "這場開跑時還沒有它，下一場才開始算"}</small></div>`;
  else {
    const cl = st.pnl > 0 ? "g" : st.pnl < 0 ? "r" : "";
    const k = (v, l, c = "") => `<div><span class="l">${l}</span><span class="v ${c}">${v}</span></div>`;
    $("#result").innerHTML = `<div class="kp">${k(money(st.eq) + " U", "現在", cl)}${k(signed(st.pnl) + " U", "盈虧", cl)}${k(`${st.tr.length} 筆`, st.closed.length ? `交易（${st.wins} 賺 ${st.losses} 虧）` : "交易")}${b.replay_only ? k(`${st.noTrade} / ${st.decisions}`, "判斷了但不買") : ""}</div>`
      + `<div class="small">${st.closed.length ? st.closed.map(t => `${esc(t.open.symbol)} <span class="${t.close.pnl < 0 ? "r" : "g"}">${signed(t.close.pnl)} U</span> <a class="ref" href="#" ${refAttrs(t.close.ref)}>✓</a>`).join("　") : "還沒有平倉的交易"}</div>`;
  }
  const pr = promptOf(b);
  $("#pr-full").disabled = !pr;
  $("#pr-full").textContent = pr ? "看給 AI 的指令原文" : b.rules?.benchmark ? "這個不用 AI，沒有指令" : "還沒有指令原文";
}
// pick a card from the hand: the big one flips over and the new one is dealt; the address keeps ?bot= (and ?embed=)
let busy = false;
function pick(id) {
  const nb = S.bots.find(x => x.id === id);
  if (!nb || nb === B || busy) return;
  busy = true;
  const tc = $("#tc");
  tc.classList.remove("deal"); tc.classList.add("out");
  document.querySelectorAll(".mc").forEach(m => m.classList.toggle("on", m.dataset.id === id));
  showOn(true);
  setTimeout(() => {
    B = nb; render();
    $("#sc").classList.remove("fade"); void $("#sc").offsetWidth; $("#sc").classList.add("fade");
    tc.classList.remove("out"); void tc.offsetWidth; tc.classList.add("deal");
    const u = new URL(location.href); u.searchParams.set("bot", id); history.replaceState(null, "", u);
    busy = false;
  }, 210);
}
$("#hand").addEventListener("click", ev => { const m = ev.target.closest(".mc"); if (m && !m.classList.contains("add")) pick(m.dataset.id); });
// ‹ › on the card: the previous / next card in the hand
$("#face").addEventListener("click", ev => {
  const s = ev.target.closest("[data-step]"); if (!s) return;
  const list = handList(), i = list.indexOf(B);
  pick(list[(i + +s.dataset.step + list.length) % list.length].id);
});
// the big card leans toward the mouse
$(".stagecard").addEventListener("mousemove", ev => {
  if (phone()) return;   // no tilt on a phone (a tap also sends a mousemove)
  const r = ev.currentTarget.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width - .5, y = (ev.clientY - r.top) / r.height - .5;
  $("#tc").style.transform = `rotateY(${(x * 6).toFixed(2)}deg) rotateX(${(-y * 4).toFixed(2)}deg)`;
});
$(".stagecard").addEventListener("mouseleave", () => { $("#tc").style.transform = ""; });

// ---------- downloads ----------
function cleanBot(b) { const {ledger, prompt, ...rest} = b; return rest; }
function bundle(b) {
  const ids = [...Object.keys(b.factors || {}), ...(b.vetoes || [])];
  return {
    note: "ASTRA ARENA 策略設定 · 只用於紙面（模擬）交易 · 不構成投資建議",
    bot: cleanBot(b),
    factors: ids.map(id => FBY[id]).filter(Boolean).map(({keywords, ...f}) => f),
    risk: S.risk,
    prompt: b.prompt || null,
  };
}
function markdown(b) {
  const sec = sections(b), st = stats(b), mk = market(b), L = [];
  L.push(`# ${botName(b)}（${b.name_en}）策略卡 · ${mk.name}`, "", "> 模擬交易 · 不構成投資建議。這張卡教你怎麼配置和檢驗策略，不是保證賺錢的方法。", "");
  L.push("## 一句話", b.astra_rules?.summary || sec.card.summary || b.style, "");
  if (b.astra_rules) {
    // same four lines as the page, as plain text
    const text = h => { const d = document.createElement("div"); d.innerHTML = h; const c = [...d.querySelectorAll(".chip")]; return c.length ? c.map(x => x.textContent).join("、") : d.textContent; };
    brief(b).forEach(([k, v], i) => L.push(`## ${i + 1}. ${k}`, text(v), ""));
    L.push(b.astra_rules.ai?.direct_on_signal ? "規則由 GPT-6.3 Astra 在比賽前設計；示範設定：訊號亮了就照規則直接成交，GPT-6.3 不參與；禁止條件、停損和風控由程式執行。" : "規則由 GPT-6.3 Astra 在比賽前設計；比賽中買不買、買多少由 GPT-6.3 決定；禁止條件、停損和風控由程式執行，AI 改不了。");
    if (b.demo_tuning?.why) L.push("", b.demo_tuning.why);
  } else {
  L.push("## 1. 它看什麼");
  sec.watch.filter(x => !x.veto).forEach(x => L.push(`- ${x.f?.name}${x.w != null ? `（權重 ${x.w.toFixed(2)}）` : ""}：${x.f?.plain || x.f?.short || ""}`));
  if (!sec.watch.length) L.push("- 不看任何因子");
  if (sec.card.watch_note) L.push("", sec.card.watch_note);
  L.push("", "## 2. 什麼時候買", ...sec.buy.items.map(t => `- ${t}`), "");
  L.push("## 3. 什麼時候禁止買", ...sec.noBuy.map(t => `- ${t}`), "");
  L.push("## 4. 停損與倉位", ...sec.risk.map(t => `- ${t}`));
  if (sec.card.note) L.push("", sec.card.note);
  }
  L.push("", "## 這次的結果");
  if (!hasLedger(b)) L.push("待命：還沒開跑，沒有成績。");
  else {
    L.push(`- 收益率 ${st.ret.toFixed(2)}%，盈虧 ${signed(st.pnl)} U`, `- 交易 ${st.tr.length} 筆（${st.wins} 勝 ${st.losses} 負），決策 ${st.decisions} 次，其中 ${st.noTrade} 次選擇不交易，漏跑 ${st.missed} 次（沒補造）`);
    st.closed.forEach(t => L.push(`- ${fmt(t.open.ts, tz(b))} ${t.open.symbol}：買 ${Arena.px(t.open.price)} → 賣 ${Arena.px(t.close.price)}，${signed(t.close.pnl)} U（原始紀錄：${t.close.ref?.file} → ${t.close.ref?.key}）`));
    L.push("", "樣本很小，只能看出它怎麼做決定，不能證明它會賺錢。");
  }
  L.push("", "## 設定檔", "```json", JSON.stringify({bot: cleanBot(b), risk: S.risk}, null, 1), "```");
  L.push("", `## ${sec.card.prompt_title || "給 AI 的指令原文"}`, promptOf(b) || "還沒有。");
  return L.join("\n");
}
function save(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], {type}));
  const a = Object.assign(document.createElement("a"), {href: url, download: name});
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// Looking at a card is open to everyone; taking it away (Hermes, configuring your own from it, the prompt) needs an account.
// The page gate is a sign-up step, not a lock: the rules the race uses are public in /api/state.
async function needSignIn(go) {
  if (await Me.state(true)) return go();
  Me.login("免費註冊（登入）後，就能把這張策略卡拿去用：照這張卡自己配、送上場比賽、看給 AI 的指令原文。只用 Demo 資金，不接真錢。", go);
}
// No files to download: configure your own from it. (2026-12-17: the Hermes button left this page — design note
// "大家先跑完覺得這個策略好，再在 Hermes 裡啟動" — Hermes now sits next to a trader with results in 我的交易員.)
if ($("#hermes")) $("#hermes").onclick = () => needSignIn(() => {
  const d = cardData(B), name = B.name_hant || B.name;
  const looks = Object.keys(B.factors || {}).map(id => FBY[id]?.name).filter(Boolean).join("、");
  Me.hermes({ask: `用 astra-arena 技能，照 ASTRA ARENA 上「${name}」這張卡的思路，幫我配一個自己的交易員送上場（只用 Demo 資金）：` +
    `${looks ? `看 ${looks}；` : ""}停損 ${d.stop}、停利 ${d.take}、最多抱 ${d.hold}。不確定的地方先問我。`});
});
// ---------- "直接用這張卡上場" (2026-12-17, design note) ----------
// One step: name it, send it. The settings are this card's, kept inside what a web trader may use (the server and
// the race engine check again): indicators with data, at most 6 vetoes, long only, exits inside the engine's limits.
// The window lists exactly what is sent, so a value that had to be moved into range is visible, not hidden.
const QCOLORS = ["#ff7ab6", "#7ad7ff", "#b7ff7a", "#ffd36b", "#c79bff", "#ff9f6b"];
function quickConfig(b, name, aik) {
  const fac = Object.entries(b.factors || {}).filter(([f, w]) => w > 0 && FBY[f] && FBY[f].data !== false && (FBY[f].markets || ["crypto"]).includes("crypto")).slice(0, 8);
  const tot = fac.reduce((s, [, w]) => s + w, 0) || 1;
  const factors = Object.fromEntries(fac.map(([f, w]) => [f, Math.round(w / tot * 10000) / 10000]));
  const vetoes = (b.vetoes || []).filter(v => FBY[v] && (FBY[v].markets || ["crypto"]).includes("crypto")).slice(0, 6);
  const R = b.rules || {}, cl = (v, lo, hi, d) => Math.min(hi, Math.max(lo, typeof v === "number" ? v : d));
  const rules = {buy_score: +cl(R.buy_score, 0.1, 1, 0.3).toFixed(2), stop_pct: +cl(R.stop_pct, 0.3, 5, 1.2).toFixed(2),
    reward_risk: +cl(R.reward_risk, 1, 5, 2).toFixed(2), max_hold_min: Math.round(cl(R.max_hold_min, 15, 1440, 240))};
  const used = new Set((S.bots || []).map(x => (x.color || "").toLowerCase()));
  const color = QCOLORS.find(c => !used.has(c)) || QCOLORS[Math.floor(Math.random() * QCOLORS.length)];
  return {id: `${b.id}_copy`, name_hant: name, market: "crypto", color, start_equity: 10000, factors, vetoes,
    brain: b.brain === "hybrid" && aik ? "hybrid" : "rules", sides: ["long"], rules,   // AI only with the viewer's OWN key
    card: {tagline: (b.card?.tagline || "").slice(0, 40), summary: `照「${b.name_hant || b.id}」這張卡直接上場。`.slice(0, 200)},
    note: "由網頁「直接用這張卡上場」產生，只做紙面交易"};
}
function quickGoLive() {
  try { const top = window.top, el = top.document.getElementById("live");
    if (el && top.location.pathname === "/") { el.scrollIntoView({behavior: "smooth"}); return; } } catch (e) {}
  location.href = "/#live";
}
async function quickOpen() {
  const u = await Me.state(true), aik = u?.aikey || null;
  const b = B, nm = b.name_hant || b.id, c = quickConfig(b, "", aik), R = b.rules || {};
  const looks = Object.entries(c.factors).map(([f, w]) => `${esc(FBY[f]?.name || f)} ${Math.round(w * 100)}%`).join("、") || "—";
  const moved = R.buy_score != null && Math.abs(R.buy_score - c.rules.buy_score) > 1e-9 ? `<small>（卡上是 ${R.buy_score}，網頁送的最低 0.1）</small>` : "";
  const short = (b.sides || []).includes("short") ? `<small>（卡上多空都做，網頁送的先只做多）</small>` : "";
  modal.open(`直接用「${nm}」上場`, `<div class="qk">
    <p class="qk-l">會送上場的設定（照這張卡）</p>
    <table class="qk-t">
      <tr><th>看什麼</th><td>${looks}</td></tr>
      <tr><th>碰到就不買</th><td>${c.vetoes.length ? c.vetoes.map(v => esc(FBY[v]?.name || v)).join("、") : "沒有設"}</td></tr>
      <tr><th>買進門檻</th><td>${c.rules.buy_score} ${moved}</td></tr>
      <tr><th>出場</th><td>跌 ${c.rules.stop_pct}% 認賠 · 漲 ${+(c.rules.stop_pct * c.rules.reward_risk).toFixed(2)}% 收手 · 最多抱 ${hrs(c.rules.max_hold_min)}</td></tr>
      <tr><th>方向</th><td>只做多 ${short}</td></tr>
      <tr><th>決定方式</th><td>${c.brain === "hybrid" ? `分數過門檻後，用你自己的 key 問 ${esc(aik.model)}` : b.brain === "hybrid"
        ? `照規則直接決定 <small>（這張卡原本會問 AI；你還沒填自己的 API key，網站不用站長的額度。<a href="#" data-aikey>去填 key</a>，填好再送就會問你的 AI）</small>` : "照規則直接決定，不問 AI"}</td></tr>
    </table>
    <label class="qk-l" for="qk-nm">給它取個名字（排名和比分走勢都顯示這個，最多 16 個字）</label>
    <div class="qk-row"><input id="qk-nm" maxlength="16" placeholder="例如：小明的${esc(nm.slice(0, 6))}"><button class="btn" id="qk-go">送上場</button></div>
    <p class="qk-msg" id="qk-msg"></p>
    <p class="qk-safe">從 ${(+(S?.race?.start_equity || 10000)).toLocaleString("en-US")} U Demo 資金開始（跟這場其他人一樣）· 模擬交易 · 不構成投資建議</p></div>`);
  const i = document.getElementById("qk-nm"); i.focus({preventScroll: true});
  try {   // phone: the page is one long column, so bring the window into view in the top page
    if (document.documentElement.classList.contains("m") && window.frameElement) {
      const r = document.querySelector(".modal-box").getBoundingClientRect(), f = window.frameElement.getBoundingClientRect();
      window.top.scrollTo({top: window.top.scrollY + f.top + r.top - 70, behavior: "smooth"});
    }
  } catch (e) {}
  i.onkeydown = e => { if (e.key === "Enter") document.getElementById("qk-go").click(); };
  document.getElementById("qk-go").onclick = async ev => {
    const name = i.value.trim(), msg = document.getElementById("qk-msg"), btn = ev.currentTarget;
    if (!name) { msg.className = "qk-msg err"; msg.textContent = "先取個名字。"; i.focus(); return; }
    btn.disabled = true; msg.className = "qk-msg"; msg.textContent = "送出中…";
    try {
      const r = await fetch("/api/submit", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(quickConfig(b, name, aik))});
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { modal.close(); return Me.login("送上場前先登入：交易員會記在你名下。", () => quickOpen()); }
      if (!r.ok || !j.ok) throw new Error(j.error || `伺服器回 ${r.status}`);
      const run = S?.race?.status === "running";
      msg.className = "qk-msg ok";
      msg.textContent = `已收到「${name}」：${run ? "下一輪（約 1 分鐘）檢查，合格就上場" : "現在沒有比賽在跑，下一場開跑的第一輪加入"}。2 秒後帶你去比分走勢…`;
      Me.state?.(true);
      setTimeout(() => { modal.close(); quickGoLive(); }, 2000);
    } catch (e) { btn.disabled = false; msg.className = "qk-msg err"; msg.textContent = "沒送出去：" + e.message; }
  };
}
$("#quick").onclick = () => needSignIn(quickOpen);
document.addEventListener("click", ev => { if (ev.target.closest("[data-aikey]")) { ev.preventDefault(); modal.close(); Me.aikey(); } });

// the builder opens with this card's indicators, vetoes and exits filled in (?from=<bot id>)
const ownHref = () => `/build.html?m=${B.market === "us" ? "us" : "crypto"}&from=${encodeURIComponent(B.id)}`;
const ownLink = () => { $("#mk-own").setAttribute("href", ownHref()); $("#mk-own").setAttribute("data-nogo", ""); };
$("#mk-own").addEventListener("click", ev => {
  ev.preventDefault(); ev.stopPropagation();
  needSignIn(() => { const h = ownHref(); if (Arena.EMBED) parent.postMessage({arenaGo: h}, location.origin); else location.href = h; });
}, true);
// The instructions the race actually sends: prompt.md when there is one, else the brief Astra wrote.
const promptOf = b => (b.prompt || "").replace(/^<!--[\s\S]*?-->\s*/, "") || b.astra_rules?.trader_brief || "";
$("#pr-full").onclick = () => needSignIn(() => { const pr = promptOf(B); if (pr) modal.open(B.card?.prompt_title || (B.brain === "rules" ? "給 AI 的指令原文（現在用規則打分，這段還沒送出過）" : "給 GPT-6.3 的指令原文（比賽中每次問它都附這段）"), `<pre>${esc(pr)}</pre>`); });

async function boot() {
  try { S = await Arena.readState(); }
  catch (err) { $("#hd").textContent = "讀不到 /api/state：" + err.message; return; }
  S.factors = S.factors || {};
  FBY = Object.fromEntries((S.factors.factors || []).map(f => [f.id, f]));
  MK = Object.fromEntries((S.factors.markets || []).map(m => [m.id, m]));
  B = S.bots.find(b => b.id === want) || S.bots.find(b => b.market === "crypto") || S.bots[0];
  render(); hand(); ownLink();
}
Arena.fitStage();
boot();
// the blueprint is drawn to the card's width: redraw it when that width changes (a phone turned, a window crossing 820px)
let lastW = bpW();
addEventListener("resize", () => { const w = bpW(); if (B && w !== lastW) { lastW = w; $("#face").innerHTML = face(B); } });
