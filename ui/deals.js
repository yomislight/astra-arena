// 逐筆交易: every round trip of one race as a card. Reads /api/state (or /api/state?race=<id> for a finished
// race, picked in the 場次 menu). Nothing here is made up: a trade still open says 持有中, one that could not be
// priced at the close says 未結算, and a trader with no trades says so. Paper trading only.
"use strict";
const $ = s => document.querySelector(s);
const {esc, fmt, money, signed, px} = Arena;
const TZ = "Asia/Tokyo";
Arena.installSourceModal();
let S, who = new URLSearchParams(location.search).get("bot") || "";

const SIDE = {open_long: "做多", open_short: "做空"};
const EXIT = {
  stop: "碰到停損線，照規則一定賣", target: "到了目標價，照規則收", trail: "從高點回落到移動停損線，賣出",
  liquidation: "空單被強制平倉", rule_exit: "出場條件成立，照規則賣出", time: "拿太久了，到最長持有時間就賣",
  signal: "分數轉弱，不再看好，賣出", ai_close: "GPT-6.3 決定賣出", race_end: "比賽時間到，一律賣出結算", flatten: "收盤前清倉",
};
// "price 55.2 < ema_9（55.2）" → "價格 55.2 低於 9 根均線（55.2）"
const plain = s => String(s || "").replace(/\b([a-z][a-z0-9_]*)\b/g, w => RaceModel.IND[w] ? RaceModel.indName(w) : w).replace(/ < /g, " 低於 ").replace(/ > /g, " 高於 ").replace(/ <= /g, " 不高於 ").replace(/ >= /g, " 不低於 ");
const hold = ms => { const m = Math.round(ms / 60e3); return m < 60 ? `${m} 分鐘` : m < 1440 ? `${Math.floor(m / 60)} 小時 ${m % 60} 分` : `${Math.floor(m / 1440)} 天 ${Math.floor(m % 1440 / 60)} 小時`; };
const t = ts => fmt(ts, TZ);
const bench = b => /baseline/.test(b.id) || b.rules?.benchmark;
const name = b => RaceModel.nameOf(b);

// one card per round trip: an open fill and the close that ends it (long and short)
function deals(b) {
  const out = [], open = {}, fills = b.ledger?.fills || [];
  for (const f of fills) {
    if (f.action === "open_long" || f.action === "open_short") open[f.symbol + f.action] = f;
    else {
      const k = f.symbol + (f.action === "close_short" ? "open_short" : "open_long");
      out.push({b, open: open[k] || null, close: f}); delete open[k];
    }
  }
  for (const k in open) out.push({b, open: open[k], close: null});
  return out;
}

function evFor(ref) { return ref?.key ? (S.events || []).find(e => e.ref?.key === ref.key) : null; }

function card(d) {
  const {b, open: o, close: c} = d, race = S.race || {};
  const side = SIDE[o?.action] || (c?.action === "close_short" ? "做空" : "做多");
  const sym = (o || c).symbol, qty = (o || c).quantity, entry = o?.price ?? c?.entry, openedAt = o?.ts ?? c?.opened_at;
  const pos = (b.ledger?.positions || []).find(p => p.symbol === sym);
  const unsettled = !c && (race.unsettled || []).find(u => u.bot === b.id && u.symbol === sym);
  // P&L: closed → the fill's own pnl (two fees in). Open → marked at the last price the race saw, labelled as not yet real.
  let pnl = c?.pnl, mark = null, markAt = null, state, cls;
  if (c) { state = c.pnl > 0 ? "賺" : c.pnl < 0 ? "虧" : "打平"; cls = c.pnl > 0 ? "g" : c.pnl < 0 ? "r" : "d"; }
  else {
    mark = unsettled?.mark_px ?? pos?.mark_px; markAt = unsettled?.mark_at ?? pos?.mark_at;
    if (mark != null && entry != null) pnl = (side === "做空" ? entry - mark : mark - entry) * qty - (o?.fee || 0);
    state = unsettled || race.status === "finished" ? "未結算" : "持有中"; cls = state === "未結算" ? "y" : "b";
  }
  const notional = (entry || 0) * (qty || 0);
  const openEv = evFor(o && {key: o.event_id}), closeEv = evFor(c && {key: c.event_id});
  const dec = o?.decision_ref ? (S.events || []).find(e => e.ref?.key === o.decision_ref.key) : null;
  const ai = dec?.ai;
  const rows = [
    [side === "做空" ? "開空" : "買入", o ? t(o.ts) : (c?.opened_at ? t(c.opened_at) : "—"), px(entry)],
    c ? [side === "做空" ? "回補" : "賣出", t(c.ts), px(c.price)] : [state === "未結算" ? "估值" : "現價", markAt ? t(markAt) : "—", mark != null ? px(mark) : "—"],
    ["數量", `${+Number(qty).toPrecision(4)} ${esc(sym)}`, `約 ${money(notional, 0)} U`],
    ["拿了", c && openedAt ? hold(Date.parse(c.ts) - Date.parse(openedAt)) : openedAt ? hold(Date.now() - Date.parse(openedAt)) + "（還拿著）" : "—", ""],
  ];
  const fees = (o?.fee || 0) + (c?.fee || 0);
  if (fees) rows.push(["手續費", c ? "買賣兩次" : "買入一次", `${money(fees)} U`]);
  if (o?.stop != null) rows.push(["停損", px(o.stop), o.planned_loss != null ? `最多虧約 ${money(o.planned_loss)} U` : ""]);
  if (o?.target != null) rows.push(["目標", px(o.target), ""]);
  const why = [];
  why.push(`<p><span class="k">${side === "做空" ? "為什麼空" : "為什麼買"}</span>${esc(plain(openEv?.text || dec?.text) || (o ? "—" : "這筆的買入在比賽開始前，紀錄裡沒有"))}</p>`);
  const tok = typeof ai?.tokens === "number" ? ai.tokens : ai?.tokens ? (ai.tokens.input_tokens || 0) + (ai.tokens.output_tokens || 0) : 0;
  if (ai?.duration_s) why.push(`<p class="ai">GPT-6.3 想了 ${Math.round(ai.duration_s)} 秒${tok ? ` · ${money(tok, 0)} tokens` : ""}</p>`);
  if (c) why.push(`<p><span class="k">${side === "做空" ? "為什麼回補" : "為什麼賣"}</span>${esc(closeEv?.text && c.reason !== "race_end" ? plain(closeEv.text) : EXIT[c.reason] || c.reason)}</p>`);
  else if (state === "未結算") why.push(`<p><span class="k">為什麼沒賣</span>比賽收盤時抓不到價格，沒有成交。用 ${markAt ? esc(t(markAt)) : "最後一次"} 抓到的價格估值，不是真的賣掉。</p>`);
  else why.push(`<p><span class="k">${side === "做空" ? "還沒回補" : "還沒賣"}</span>等停損、目標或出場條件。上面的盈虧是照現價估的，還不算數。</p>`);
  const notes = [];
  const corr = b.ledger?.correction;
  if (corr && (b.ledger.fills || []).at(-1) === (c || o)) notes.push(`事後更正：${esc(corr.why || "帳面已更正")}`);
  const dt = b.demo_tuning;
  if (dt?.at && race.started_at && Date.parse(race.started_at) >= Date.parse(dt.at) - 5 * 60e3) notes.push(Arena.demoNote(dt.why || ""));
  const src = [o && `<a class="ref" href="#" ${Arena.refAttrs(o.ref)}>✓ ${side === "做空" ? "開空" : "買入"}紀錄</a>`, c && `<a class="ref" href="#" ${Arena.refAttrs(c.ref)}>✓ ${side === "做空" ? "回補" : "賣出"}紀錄</a>`,
    o?.decision_ref && `<a class="ref" href="#" ${Arena.refAttrs(o.decision_ref)}>✓ 當時的判斷</a>`].filter(Boolean).join("");
  return `<div class="deal" style="--c:${b.color}">
    <div class="top"><span class="dot" style="background:${b.color}"></span>${esc(name(b))}<span class="sym">${esc(sym)}</span><span class="side">${side}</span>
      <span class="badge ${cls}">${c ? `${side === "做空" ? "已回補" : "已賣出"} · ${state}` : state}</span></div>
    <div class="amt ${pnl == null ? "d" : pnl > 0 ? "g" : pnl < 0 ? "r" : "d"}">${pnl == null ? "—" : signed(pnl) + " U"}<small>${pnl != null && notional ? `${signed(pnl / notional * 100)}%` : ""}${!c && pnl != null ? " · 估的，還不算數" : ""}</small></div>
    <button class="tg" type="button">看細節</button>
    <div class="more"><div class="rows">${rows.map(([k, a, v]) => `<span class="k">${k}</span><span>${esc(a)}</span><span class="v">${esc(v)}</span>`).join("")}</div>
    <div class="why">${why.join("")}</div>
    ${notes.map(n => `<div class="note">${n}</div>`).join("")}
    <div class="refs">${src}</div></div></div>`;
}

// decisions where the rules said "could buy" but GPT-6.3 said no: one line each, newest first
function misses(ids) {
  const ev = (S.events || []).filter(e => e.type === "decision" && e.ai && e.action === "no_trade" && ids.includes(e.bot)).reverse();
  if (!ev.length) return "";
  const byId = Object.fromEntries(S.bots.map(b => [b.id, b]));
  return `<div class="miss"><h4>差一點買：訊號亮了，GPT-6.3 判斷不買（${ev.length} 次）</h4>${ev.slice(0, 30).map(e =>
    `<div class="ln"><span class="t">${esc(t(e.ts))}</span><span style="color:${byId[e.bot]?.color}">${esc(name(byId[e.bot] || {id: e.bot}))} · ${esc(e.symbol || "")}</span><span>${esc(String(e.text || "").replace(/^(規則說可以買 \S+，AI 判斷不買|GPT-6\.3 決定不買)：/, ""))}</span></div>`).join("")}</div>`;
}

function render() {
  const race = S.race || {};
  const ran = race.bots || null;
  const bots = S.bots.filter(b => b.market === "crypto" && !b.replay_only && (!ran || ran.includes(b.id)));
  if (who && !bots.some(b => b.id === who)) who = "";
  const all = bots.flatMap(deals).sort((a, z) => Date.parse((z.close || z.open).ts) - Date.parse((a.close || a.open).ts));
  const n = id => all.filter(d => d.b.id === id).length;
  const order = bots.filter(b => !bench(b)).sort((a, z) => n(z.id) - n(a.id)).concat(bots.filter(bench));
  $("#tabs").innerHTML = `<a data-who="" class="${who ? "" : "on"}">全部<i>${all.length}</i></a>` + order.map(b =>
    `<a data-who="${esc(b.id)}" class="${who === b.id ? "on" : ""}${n(b.id) ? "" : " zero"}"><span class="dot" style="background:${b.color}"></span>${esc(name(b))}<i>${n(b.id)}</i></a>`).join("");
  const list = who ? all.filter(d => d.b.id === who) : all;
  const closed = list.filter(d => d.close), won = closed.filter(d => d.close.pnl > 0), lost = closed.filter(d => d.close.pnl < 0);
  const tot = closed.reduce((s, d) => s + (d.close.pnl || 0), 0);
  const openN = list.filter(d => !d.close).length;
  const r = S.risk || {};
  $("#sum").innerHTML = `<span><b>${list.length}</b>筆交易</span><span class="g"><b>${won.length}</b>賺</span><span class="r"><b>${lost.length}</b>虧</span>
    <span class="${tot > 0 ? "g" : tot < 0 ? "r" : ""}"><b>${closed.length ? signed(tot) : "—"}</b>U 已賣出的合計</span>${openN ? `<span class="y"><b>${openN}</b>${race.status === "finished" ? "未結算" : "還沒賣（持有中）"}</span>` : ""}
    <span class="rule">${r.max_position_pct != null ? `這場風控：一筆最多用本金 ${r.max_position_pct}% · 單筆最多虧 ${r.max_loss_per_trade_usdt} U · 一天最多虧 ${r.max_daily_loss_usdt} U` : ""}</span>`;
  const ids = who ? [who] : bots.map(b => b.id);
  const empty = !list.length ? `<div class="empty">${race.status === "running" ? "這場還沒有成交" : "這場沒有成交"}<br><small>${race.status === "running" ? `每 ${Math.max(1, Math.round((race.interval_s || 300) / 60))} 分鐘看一次盤，有買賣就會出現在這裡；下面是訊號亮了但沒買的紀錄。` : "可以在上面「場次」換一場看看。"}</small></div>` : "";
  $("#grid").innerHTML = (empty || list.map(card).join("")) + misses(ids);
  Arena.postHeight();
}

$("#grid").addEventListener("click", ev => { const b = ev.target.closest(".tg"); if (!b) return; const d = b.closest(".deal"); const o = d.classList.toggle("open"); b.textContent = o ? "收起" : "看細節"; Arena.postHeight(); });
$("#tabs").addEventListener("click", ev => { const a = ev.target.closest("a[data-who]"); if (!a) return; who = a.dataset.who; render(); });

async function load() {
  try { S = await Arena.readState({race: true}); }
  catch (e) { $("#grid").innerHTML = `<div class="empty">讀不到資料：${esc(e.message)}</div>`; return; }
  const note = Arena.raceNote(S); $("#racenote").innerHTML = note; $("#lede").style.display = note ? "none" : "";
  render();
}
Arena.fitStage();
load();
Arena.raceBar($("#racepick"), () => { who = ""; load(); });
setInterval(() => { if (!S?.archived && S?.race?.status === "running") load(); }, 15000);
