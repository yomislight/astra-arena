// Trading panel. Every number comes from /api/state (ledgers, replay + live events,
// config/risk.json). No K-line data exists yet, so no candles are drawn: only the
// recorded fill prices, stop and target. Bots that have not run show 待命.
"use strict";
const {esc, fmt, money, signed, equityAt, trades, refAttrs, px} = Arena;
const $ = s => document.querySelector(s);
const G = "#2fd08b", R = "#ff5a67", DIM = "#7c8190";
Arena.installSourceModal({title: "SOURCE · 原始纪录", loading: "读取中…", empty: "纪录为空", fail: "无法读取原始纪录，请检查本机服务。", close: "关闭"});

let S, BOTS = [], EVENTS = [], selected = null, tradeIdx = 0, tab = "eq";
const MARKET = new URLSearchParams(location.search).get("m") === "crypto" ? "crypto" : "us";
const MK = {us: {name: "美股", unit: "支", hours: "美东 09:30–16:00"}, crypto: {name: "加密货币", unit: "种", hours: "24 小时不休市 · 只做现货"}}[MARKET];

const isReplay = b => !!b?.replay_only;
const tzOf = b => isReplay(b) ? "America/Chicago" : (b.market || "crypto") === "crypto" ? "Asia/Tokyo" : "America/New_York";
const tzName = b => isReplay(b) ? "CT" : (b.market || "crypto") === "crypto" ? "日本時間" : "ET";
const botOf = id => BOTS.find(b => b.id === id);
const hasLedger = b => !!(b?.ledger && (b.ledger.fills || b.ledger.curve));
const startOf = b => b.ledger?.start_equity ?? b.start_equity ?? 10000;
const pct = (v, d = 2) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(d) + "%";

function label(e) {
  if (e.type === "missed") return ["漏跑 · 没补造", "r"];
  if (e.type === "fill") return e.action === "open_long" ? ["买入成交", "g"] : ["卖出成交", e.pnl < 0 ? "r" : "g"];
  if (e.action === "open_long") return ["决定买入", "g"];
  if (e.action === "close") return ["决定卖出", "r"];
  const k = e.plain?.k;
  if (k === "block") return [(e.vetoes_hit || []).length ? "禁止条件拦截" : "风控拦截", "r"];
  if (k === "hold") return ["继续拿着", "g"];
  if (k === "closed") return ["休市", ""];
  if (/拒绝成交/.test(e.text || "")) return ["风控拦截", "r"];
  return ["不交易", ""];
}

function stats(b) {
  const L = b.ledger, evs = EVENTS.filter(e => e.bot === b.id);
  const tr = trades(L), closed = tr.filter(t => t.close);
  const wins = closed.filter(t => t.close.pnl > 0), losses = closed.filter(t => t.close.pnl < 0);
  const eq = hasLedger(b) ? equityAt(L) : null;
  const avgW = wins.length ? wins.reduce((s, t) => s + t.close.pnl, 0) / wins.length : null;
  const avgL = losses.length ? -losses.reduce((s, t) => s + t.close.pnl, 0) / losses.length : null;
  let peak = -Infinity, dd = 0;
  for (const p of L?.curve || []) { peak = Math.max(peak, p.equity); dd = Math.min(dd, (p.equity - peak) / peak); }
  const holds = closed.map(t => (new Date(t.close.ts) - new Date(t.open.ts)) / 3.6e6);
  return {
    eq, pnl: eq == null ? null : eq - startOf(b), ret: eq == null ? null : (eq - startOf(b)) / startOf(b) * 100,
    trades: tr, closed, wins: wins.length, losses: losses.length,
    win: closed.length ? wins.length / closed.length * 100 : null,
    pf: avgW != null && avgL ? avgW / avgL : null, dd: dd * 100,
    hold: holds.length ? holds.reduce((a, z) => a + z, 0) / holds.length : null,
    decisions: evs.filter(e => e.type === "decision").length,
    noTrade: evs.filter(e => e.type === "decision" && e.action === "no_trade").length,
    missed: evs.filter(e => e.type === "missed").length,
    last: evs.at(-1),
  };
}

function status(b, st) {
  if (!hasLedger(b) && !st.last) return ["待命 · 未开跑", "#1d1f27", DIM];
  const pos = b.ledger?.positions || [];
  if (isReplay(b)) return [pos.length ? `回放结束 · 持有 ${pos.map(p => p.symbol).join("/")}` : `回放结束 · ${st.trades.length} 笔交易后空仓`, "#2a1d2c", "#c2b8ff"];
  if (pos.length) return [`持仓 ${pos.map(p => p.symbol).join("/")}`, "#123326", G];
  const [lab] = st.last ? label(st.last) : ["空仓"];
  return [lab, "#16213a", "#6aa9ff"];
}

// ---------- feed ----------
function renderFeed() {
  const idle = BOTS.filter(b => !hasLedger(b) && !EVENTS.some(e => e.bot === b.id));
  const replay = BOTS.filter(isReplay);
  $("#mode-chip").textContent = EVENTS.some(e => !botOf(e.bot)?.replay_only) ? "LIVE · 实时事件流，每 5 秒刷新"
    : replay.length ? `回放：${replay.map(b => b.name).join("、")} 9–10 月真实纪录（时间为美中 CT）` : `${MK.name}场还没开跑：全部待命，没有纪录就不放数字`;
  const idleCard = idle.length ? `<div class="fi idle"><div class="h">${idle.map(b => `<span class="av" style="background:${b.color};width:22px;height:22px">${esc(b.name[0])}</span>`).join("")}<b>${esc(idle.map(b => b.name).join(" · "))}</b></div><div class="b">待命：24 小时比赛还没开跑，没有任何决策。开跑后它们的买入、不交易、风控拦截都会出现在这里。</div></div>` : "";
  const items = [...EVENTS].sort((a, z) => z.ts.localeCompare(a.ts)).map(e => {
    const b = botOf(e.bot) || {name: e.bot, color: "#888"}, [lab, cl] = label(e);
    return `<div class="fi"><div class="h"><span class="av" style="background:${b.color}">${esc(b.name[0])}</span><b>${esc(b.name)}</b><span class="tag ${cl}">${esc(lab)}</span><span class="t">${fmt(e.ts, tzOf(b))}</span></div><div class="b" title="${esc(e.text)}">${e.symbol ? `<b style="color:#e7e9ee">${esc(e.symbol)}</b> ` : ""}${esc(e.text)}</div><a class="ref" href="#" ${refAttrs(e.ref)}>✓ 出处</a></div>`;
  }).join("");
  $("#fl").innerHTML = idleCard + items;
}

// ---------- race bar ----------
const hrs = s => s >= 3600 ? Math.round(s / 3600) : (s / 3600).toFixed(2);
function renderRace() {
  const contenders = BOTS.filter(b => !isReplay(b));
  const syms = new Set(contenders.flatMap(b => b.watchlist || []));
  const starts = [...new Set(contenders.map(startOf))];
  $("#rules").textContent = `规则相同 · 本金各 ${starts.map(v => money(v, 0)).join("/")} U · 共用一套风控 · ${MK.name} ${syms.size} ${MK.unit} · ${MK.hours}`;
  const live = (S.events || []).filter(e => botOf(e.bot));
  const race = S.race && (S.race.markets || []).includes(MARKET) ? S.race : null;
  if (race || live.length) {
    const t0 = new Date(race?.started_at || live[0].ts), t1 = race ? new Date(race.ends_at) : new Date(+t0 + 864e5);
    const total = (t1 - t0) / 1000, end = race?.status === "finished" ? new Date(race.finished_at) : new Date();
    const sec = Math.min(total, Math.max(0, (end - t0) / 1000));
    $("#clock").textContent = [sec / 3600, sec % 3600 / 60, sec % 60].map(v => String(Math.floor(v)).padStart(2, "0")).join(":");
    const hb = S.heartbeat, stale = hb && race?.status === "running" && Date.now() - new Date(hb.ts) > 2.5 * (race.interval_s || 300) * 1000;
    $("#clock-l").textContent = race?.status === "finished" ? `已结束 / 共 ${hrs(total)} 小时` : stale || hb?.status === "stopped" ? "程序停了 · 没在跑" : `已进行 / 共 ${hrs(total)} 小时`;
    $("#bar-fill").style.width = (sec / total * 100) + "%";
    $("#bar-note").textContent = `开跑 ${fmt(t0.toISOString())} ET · 每 ${Math.round((race?.interval_s || 300) / 60)} 分钟看一次盘`;
  } else {
    $("#clock").textContent = "00:00:00";
    $("#clock-l").textContent = "尚未开跑 / 共 24 小时";
    $("#bar-fill").style.width = "0%";
    $("#bar-note").textContent = "开跑后开始计时；经济日历事件接入后标在时间轴上";
  }
  // Calendar markers only when real calendar data exists (config not present yet).
  (S.calendar || []).forEach(ev => {
    const em = document.createElement("em"); em.style.left = ev.pct + "%";
    em.innerHTML = `<span>${esc(ev.label)}</span>`; $("#bar").appendChild(em);
  });
}

// ---------- leaderboard ----------
function renderBoard() {
  const rows = BOTS.map(b => ({b, st: stats(b)}));
  const ranked = rows.filter(r => r.st.ret != null).sort((a, z) => z.st.ret - a.st.ret);
  const idle = rows.filter(r => r.st.ret == null);
  $("#lb tbody").innerHTML = [...ranked, ...idle].map((r, i) => {
    const {b, st} = r, has = st.ret != null, cl = !has ? "d" : st.pnl > 0 ? "g" : st.pnl < 0 ? "r" : "d";
    const [pill, pbg, pfg] = status(b, st);
    const sub = isReplay(b) ? `${b.name_en} · ${b.model || ""} · 9–10 月真实纪录` : `${b.name_en} · ${b.rules?.benchmark ? "买入不动" : b.brain === "rules" ? "规则打分 · 不用 AI" : b.brain === "hybrid" ? "规则筛选 + " + (b.model || "AI").toUpperCase() + " 确认" : (b.model || "").toUpperCase()}`;
    return `<tr class="${b.id === selected ? "sel" : ""}" data-id="${b.id}"><td><span class="rk">${has ? i + 1 : "—"}</span> <span class="av" style="display:inline-grid;width:22px;height:22px;background:${b.color};vertical-align:middle;margin:0 6px">${esc(b.name[0])}</span><span class="nm">${esc(b.name)}</span> <div class="sub" style="margin-left:58px">${esc(sub)}</div></td>
<td class="num ${cl}">${has ? pct(st.ret) : "—"}</td><td class="num ${cl}">${has ? signed(st.pnl) + " U" : "—"}</td>
<td class="num">${st.win == null ? "—" : st.win.toFixed(1) + "%"}${st.closed.length ? `<div class="sub">${st.wins} 胜 ${st.losses} 负</div>` : ""}</td>
<td class="num">${has ? st.trades.length : "—"}</td>
<td class="num d">${st.decisions || st.missed ? `${st.decisions} / ${st.noTrade}` : "—"}${st.missed ? `<div class="sub">漏跑 ${st.missed}（没补造）</div>` : ""}</td>
<td>${b.ledger?.curve?.length > 1 ? `<canvas class="sp" data-id="${b.id}" width="240" height="56" style="width:120px;height:28px"></canvas>` : `<span class="d">—</span>`}</td>
<td><span class="st-pill" style="background:${pbg};color:${pfg}">${esc(pill)}</span></td><td><span class="btn">看详情</span></td></tr>`;
  }).join("");
  document.querySelectorAll(".sp").forEach(c => {
    const b = botOf(c.dataset.id), d = b.ledger.curve.map(p => p.equity - startOf(b)), x = c.getContext("2d");
    const mn = Math.min(...d, -2), mx = Math.max(...d, 2);
    x.lineWidth = 3; x.strokeStyle = d.at(-1) > 0 ? G : d.at(-1) < 0 ? R : DIM; x.beginPath();
    const t0 = +new Date(b.ledger.curve[0].ts), t1 = +new Date(b.ledger.curve.at(-1).ts);
    b.ledger.curve.forEach((p, k) => {
      const X = (new Date(p.ts) - t0) / (t1 - t0 || 1) * 236 + 2, Y = 52 - (d[k] - mn) / (mx - mn) * 48;
      if (!k) x.moveTo(X, Y); else { x.lineTo(X, 52 - (d[k - 1] - mn) / (mx - mn) * 48); x.lineTo(X, Y); }
    });
    x.stroke();
  });
  document.querySelectorAll("#lb tbody tr").forEach(tr => tr.onclick = () => { selected = tr.dataset.id; tradeIdx = 0; tab = "eq"; render(); });
}

// ---------- detail: equity ----------
function hiDPI(c, w, h) { c.width = w * 2; c.height = h * 2; c.style.width = w + "px"; c.style.height = h + "px"; const x = c.getContext("2d"); x.scale(2, 2); return x; }

function renderEquity(b, st) {
  $("#eq-h").textContent = `${b.name} · ${{eq: "资金曲线", pos: "持仓", ord: "订单", fill: "成交"}[tab]}`;
  document.querySelectorAll("#tabs span").forEach(s => s.classList.toggle("on", s.dataset.t === tab));
  const body = $("#eq-body"), w = $("#c-eq").clientWidth - 28;
  if (!hasLedger(b)) {
    body.innerHTML = `<div class="empty" style="height:320px">待命 · 24 小时比赛开跑后，这里画它的资金曲线<br><span style="font-size:12px">还没有交易，不显示任何数字</span></div>`;
  } else if (tab === "eq") {
    body.innerHTML = `<canvas id="eq"></canvas>`;
    drawEquity($("#eq"), w, 320, b, st);
  } else if (tab === "pos") {
    const pos = b.ledger.positions || [];
    body.innerHTML = pos.length ? `<table class="list"><tr><th>标的</th><th>数量</th><th>成本</th><th>止损</th><th>目标</th><th>买入时间</th></tr>${pos.map(p => `<tr><td>${esc(p.symbol)}</td><td>${p.quantity != null ? (+p.quantity).toPrecision(5) : "—"}</td><td>${px(p.entry ?? p.avg_price)}</td><td class="r">${px(p.stop)}</td><td class="g">${px(p.target)}</td><td>${p.opened_at ? fmt(p.opened_at, tzOf(b)) : "—"}</td></tr>`).join("")}</table>`
      : `<div class="empty" style="height:320px">空仓：账本里目前没有持仓${b.ledger.ref ? `<a class="ref" href="#" ${refAttrs(b.ledger.ref)}>✓ 出处</a>` : ""}</div>`;
  } else if (tab === "ord") {
    body.innerHTML = `<div class="empty" style="height:320px">账本里没有单独的挂单纪录<br><span style="font-size:12px">纸面引擎每笔都是即时模拟成交，见「成交」</span></div>`;
  } else {
    const fills = [...(b.ledger.fills || [])].reverse();
    body.innerHTML = `<div style="height:320px;overflow:auto"><table class="list"><tr><th>时间（${tzName(b)}）</th><th>方向</th><th>标的</th><th>数量</th><th>成交价</th><th>手续费</th><th>净盈亏</th><th></th></tr>${fills.map(f => `<tr><td>${fmt(f.ts, tzOf(b))}</td><td class="${f.action === "open_long" ? "g" : "r"}">${f.action === "open_long" ? "买入" : "卖出"}</td><td>${esc(f.symbol)}</td><td>${(+f.quantity).toPrecision(5)}</td><td>${px(f.price)}</td><td>${f.fee.toFixed(2)}</td><td class="${f.pnl < 0 ? "r" : f.pnl > 0 ? "g" : "d"}">${f.pnl == null ? "—" : signed(f.pnl)}</td><td><a class="ref" href="#" ${refAttrs(f.ref)}>✓ 出处</a></td></tr>`).join("")}</table></div>`;
  }
  const k = (v, l, cl = "") => `<div class="kpi"><div class="v ${cl}">${v}</div><div class="l">${l}</div></div>`;
  $("#kpis").innerHTML = !hasLedger(b)
    ? k("—", "胜率") + k("—", "盈亏比") + k("—", "最大回撤") + k("—", "平均持仓")
    : k(st.win == null ? "—" : st.win.toFixed(1) + "%", st.closed.length ? `胜率（${st.wins} 胜 ${st.losses} 负）` : "胜率（还没有平仓）", st.win > 50 ? "g" : st.win != null && st.win < 50 ? "r" : "")
    + k(st.pf == null ? "—" : st.pf.toFixed(2), st.pf == null ? (st.wins ? "盈亏比（没有亏损交易）" : "盈亏比（没有盈利交易）") : "盈亏比（平均赚 / 平均亏）")
    + k(st.dd ? pct(st.dd) : "0.00%", "最大回撤", st.dd < 0 ? "r" : "")
    + k(st.hold == null ? "—" : st.hold.toFixed(1) + "h", "平均持仓");
}

function drawEquity(c, W, H, b, st) {
  const marked = (b.ledger.curve_marked || []).length > 1;
  const x = hiDPI(c, W, H), curve = marked ? b.ledger.curve_marked : b.ledger.curve, start = startOf(b);
  const t0 = +new Date(curve[0].ts), t1 = +new Date(curve.at(-1).ts);
  const vals = curve.map(p => p.equity), mn = Math.min(...vals, start) - 4, mx = Math.max(...vals, start) + 4;
  const pad = {l: 8, r: 10, t: 34, b: 26};
  const X = ts => pad.l + (new Date(ts) - t0) / (t1 - t0 || 1) * (W - pad.l - pad.r);
  const Y = v => H - pad.b - (v - mn) / (mx - mn) * (H - pad.t - pad.b);
  x.strokeStyle = "#22252d"; x.setLineDash([4, 6]); x.beginPath(); x.moveTo(0, Y(start)); x.lineTo(W, Y(start)); x.stroke(); x.setLineDash([]);
  x.fillStyle = DIM; x.font = "11px Menlo"; x.fillText(`${money(start, 0)} 起点`, 6, Y(start) - 6);
  const col = st.pnl > 0 ? G : st.pnl < 0 ? R : DIM;
  const path = () => { x.beginPath(); curve.forEach((p, k) => { if (!k) x.moveTo(X(p.ts), Y(p.equity)); else { x.lineTo(X(p.ts), Y(curve[k - 1].equity)); x.lineTo(X(p.ts), Y(p.equity)); } }); };
  const g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, col + "40"); g.addColorStop(1, col + "00");
  path(); x.lineTo(X(curve.at(-1).ts), H - pad.b); x.lineTo(X(curve[0].ts), H - pad.b); x.fillStyle = g; x.fill();
  path(); x.strokeStyle = col; x.lineWidth = 2; x.stroke();
  // fills on the curve
  const eqAt = ts => { let v = curve[0].equity; for (const p of curve) if (p.ts <= ts) v = p.equity; return v; };
  x.font = "bold 11px -apple-system,PingFang SC";
  for (const f of b.ledger.fills || []) {
    const fx = X(f.ts), fy = Y(eqAt(f.ts)), buy = f.action === "open_long";
    x.fillStyle = buy ? G : R; x.beginPath();
    if (buy) { x.moveTo(fx, fy + 6); x.lineTo(fx - 6, fy + 16); x.lineTo(fx + 6, fy + 16); }
    else { x.moveTo(fx, fy - 6); x.lineTo(fx - 6, fy - 16); x.lineTo(fx + 6, fy - 16); }
    x.fill();
    x.textAlign = "center"; x.fillText(`${buy ? "买" : "卖"} ${f.symbol}`, fx + (buy ? -24 : 24), buy ? fy + 28 : fy - 20);
  }
  // date axis
  x.fillStyle = DIM; x.font = "11px Menlo"; x.textAlign = "left";
  x.fillText(fmt(curve[0].ts, tzOf(b)).slice(0, 5), pad.l, H - 6);
  x.textAlign = "right"; x.fillText(fmt(curve.at(-1).ts, tzOf(b)).slice(0, 5), W - pad.r, H - 6);
  x.textAlign = "right"; x.fillStyle = "#fff"; x.font = "bold 14px Menlo";
  x.fillText(`${money(st.eq)} U  ${pct(st.ret)}`, W - pad.r, 18);
  x.textAlign = "left"; x.fillStyle = DIM; x.font = "11px -apple-system,PingFang SC";
  x.fillText(marked ? `含持仓的浮动盈亏（按买一价估），每 ${Math.max(1, Math.round((S.race?.interval_s || 300) / 60))} 分钟一点` : "资金只在平仓时变动（已实现盈亏）", 6, 16);
}

// ---------- detail: trade price levels (no candles) ----------
function openDecision(b, f) {
  return [...EVENTS].reverse().find(e => e.bot === b.id && e.type === "decision" && e.action === "open_long" && e.symbol === f.symbol && e.ts <= f.ts);
}
function closeDecision(b, t) {
  if (!t.close) return null;
  return [...EVENTS].reverse().find(e => e.bot === b.id && e.type === "decision" && e.action === "close" && e.symbol === t.open.symbol && e.ts <= t.close.ts && e.ts >= t.open.ts);
}
const reasonZh = r => ({stop: "触发止损", thesis_invalid: "交易理由失效", strategy_entry: "策略入场", target: "到达目标", signal: "分数掉下去，理由不在了", time: "持有时间到", flatten: "收盘前清仓", race_end: "比赛结束结算"}[r] || r || "—");
const unit = s => MARKET === "crypto" ? s : "股";

function renderTrade(b, st) {
  const tr = [...st.trades].reverse();
  const t = tr[tradeIdx];
  $("#trade-tabs").innerHTML = tr.map((z, i) => `<span data-i="${i}" class="${i === tradeIdx ? "on" : ""}">${esc(z.open.symbol)} ${fmt(z.open.ts, tzOf(b)).slice(0, 5)}</span>`).join("");
  document.querySelectorAll("#trade-tabs span").forEach(s => s.onclick = () => { tradeIdx = +s.dataset.i; render(); });
  if (!t) {
    $("#k-h").innerHTML = `K 线 · 买卖点 <span class="d" style="font-weight:400;font-size:12px">待命</span>`;
    $("#k-body").innerHTML = `<div class="empty" style="height:440px">24 小时比赛开跑后显示 5 分钟 K 线、买卖点、止损和 VWAP<br><span style="font-size:12px">没有真实 K 线数据就不画</span></div>`;
    return null;
  }
  const dec = openDecision(b, t.open);
  $("#k-h").innerHTML = `${esc(t.open.symbol)} · 成交价位 <span class="d" style="font-weight:400;font-size:12px">没有 K 线数据，只标纪录里的价位</span>`;
  $("#k-body").innerHTML = `<canvas id="k"></canvas><table class="levels" id="lv"></table>`;
  const W = $("#c-k").clientWidth - 28;
  const x = hiDPI($("#k"), W, 340);
  const levels = [t.open.price, t.close?.price, dec?.stop, dec?.target].filter(v => v != null);
  const mn = Math.min(...levels), mx = Math.max(...levels), span = (mx - mn) || 1;
  const lo = mn - span * .15, hi = mx + span * .15, H = 340;
  const Y = v => 16 + (hi - v) / (hi - lo) * (H - 46);
  const ta = +new Date(t.open.ts), tb = t.close ? +new Date(t.close.ts) : ta + 3.6e6;
  const X = ts => 70 + (ts - ta) / (tb - ta || 1) * (W - 160);
  const hline = (v, c, txt) => { x.strokeStyle = c; x.setLineDash([6, 6]); x.lineWidth = 1; x.beginPath(); x.moveTo(0, Y(v)); x.lineTo(W, Y(v)); x.stroke(); x.setLineDash([]); x.fillStyle = c; x.font = "11px Menlo"; x.textAlign = "right"; x.fillText(txt, W - 6, Y(v) - 5); };
  if (dec?.stop != null) hline(dec.stop, R, `止损 ${px(dec.stop)}`);
  if (dec?.target != null) hline(dec.target, G, `目标 ${px(dec.target)}`);
  const ax = X(ta), ay = Y(t.open.price);
  if (t.close) {
    const bx = X(tb), by = Y(t.close.price);
    x.strokeStyle = "#3a3e4a"; x.setLineDash([2, 4]); x.beginPath(); x.moveTo(ax, ay); x.lineTo(bx, by); x.stroke(); x.setLineDash([]);
    x.fillStyle = DIM; x.font = "11px -apple-system,PingFang SC"; x.textAlign = "center";
    x.fillText("中间走势：没有 K 线数据，不画", (ax + bx) / 2, Math.min(ay, by) - 40 > 20 ? Math.min(ay, by) - 40 : Math.max(ay, by) + 46);
    x.fillStyle = R; x.beginPath(); x.moveTo(bx, by + 4); x.lineTo(bx - 9, by - 12); x.lineTo(bx + 9, by - 12); x.fill();
    x.font = "bold 12px -apple-system,PingFang SC"; x.fillText(`卖 ${px(t.close.price)}`, bx, by - 18);
    x.fillStyle = "rgba(255,255,255,.8)"; x.font = "11px Menlo"; x.fillText(fmt(t.close.ts, tzOf(b), false), bx, H - 6);
  }
  x.fillStyle = G; x.beginPath(); x.moveTo(ax, ay - 4); x.lineTo(ax - 9, ay + 12); x.lineTo(ax + 9, ay + 12); x.fill();
  x.font = "bold 12px -apple-system,PingFang SC"; x.textAlign = "center"; x.fillText(`买 ${px(t.open.price)}`, ax, ay + 28);
  x.fillStyle = "rgba(255,255,255,.8)"; x.font = "11px Menlo"; x.fillText(fmt(t.open.ts, tzOf(b), false), ax, H - 6);
  x.textAlign = "left"; x.fillStyle = DIM; x.fillText(tzName(b), 4, H - 6);
  const sp = t.open.bid && t.open.ask ? (t.open.ask - t.open.bid) / ((t.open.ask + t.open.bid) / 2) * 1e4 : null;
  const row = (k, v, ref) => `<tr><td>${k}${ref ? `<a class="ref" href="#" ${refAttrs(ref)}>✓ 出处</a>` : ""}</td><td>${v}</td></tr>`;
  $("#lv").innerHTML = row("买入成交", `${(+t.open.quantity).toPrecision(5)} ${unit(t.open.symbol)} @ ${px(t.open.price)}`, t.open.ref)
    + (sp != null ? row("成交时买一 / 卖一", `${px(t.open.bid)} / ${px(t.open.ask)} · 点差 ${sp.toFixed(2)} bps`) : "")
    + (dec ? row("计划止损 / 目标", `${px(dec.stop)} / ${px(dec.target)}`, dec.ref) : "")
    + (t.close ? row(`卖出成交 · ${reasonZh(t.close.reason)}`, `${px(t.close.price)}`, t.close.ref) : row("状态", "持仓中"))
    + (t.close ? row("净盈亏（含手续费）", `<span class="${t.close.pnl < 0 ? "r" : "g"}">${signed(t.close.pnl)} U</span>`) : "");
  return {t, dec};
}

// ---------- detail: why ----------
function marketOpen(ts) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false}).formatToParts(new Date(ts)).map(q => [q.type, q.value]));
  const m = (+p.hour % 24) * 60 + +p.minute;
  return !["Sat", "Sun"].includes(p.weekday) && m >= 570 && m < 960;
}

function renderWhy(b, st, sel) {
  if (!sel) {
    $("#why-body").innerHTML = `<h3>这笔为什么买？</h3><div class="empty" style="height:200px">${hasLedger(b) ? "还没有交易" : "待命 · 还没有交易"}<br><span style="font-size:12px">开跑后这里显示：流程进度、白话理由、4 条风控勾选、同一时刻其他 AI 怎么想</span></div>`;
    return;
  }
  const {t, dec} = sel, R0 = S.risk || {}, tz = tzOf(b);
  // limits changed between races: a trade opened before risk.changed.at was checked against the old ones
  // (the server already gives a past race its own limits: as_of_race; otherwise look the trade's time up in the history)
  const hist = R0.changed?.history || (R0.changed?.from ? [{until: R0.changed.at, limits: R0.changed.from}] : []);
  const lim = R0.as_of_race ? null : hist.slice().sort((a, z) => Date.parse(a.until) - Date.parse(z.until)).find(h => Date.parse(t.open.ts) < Date.parse(h.until))?.limits;
  const r = lim ? {...R0, ...lim} : R0;
  const eqBefore = equityAt(b.ledger, new Date(new Date(t.open.ts) - 1).toISOString());
  const notional = t.open.quantity * t.open.price;
  const posPct = notional / eqBefore * 100;
  const day = fmt(t.open.ts, tz).slice(0, 5);
  const dayLoss = -(b.ledger.fills || []).filter(f => f.pnl != null && f.ts < t.open.ts && fmt(f.ts, tz).slice(0, 5) === day).reduce((s, f) => s + Math.min(0, f.pnl), 0);
  const chk = (name, val, ok, warn) => `<div class="chk"><span>${name}</span><span class="${ok ? "g" : warn ? "y" : "r"}">${val} ${ok ? "✓" : warn ? "!" : "✗"}</span></div>`;
  const checks = [];
  if (r.max_position_pct != null) {
    const ok = posPct <= r.max_position_pct + 1e-9, warn = !ok && posPct - r.max_position_pct < 0.05;
    checks.push(chk(`单笔仓位 ≤ ${r.max_position_pct}%`, `${posPct.toFixed(2)}%`, ok, warn));
  }
  if (r.max_loss_per_trade_usdt != null) checks.push(chk(`单笔最多亏 ${r.max_loss_per_trade_usdt} U（计划）`, t.open.planned_loss != null ? `${t.open.planned_loss.toFixed(2)} U` : "无纪录", t.open.planned_loss != null && t.open.planned_loss <= r.max_loss_per_trade_usdt, t.open.planned_loss == null));
  if (r.max_daily_loss_usdt != null) checks.push(chk(`当日最多亏 ${r.max_daily_loss_usdt} U`, `当日已亏 ${dayLoss.toFixed(2)} U`, dayLoss <= r.max_daily_loss_usdt));
  if (r.no_entry_when_market_closed && MARKET === "us") checks.push(chk("休市不开仓", `${marketOpen(t.open.ts) ? "盘中" : "休市"} ${fmt(t.open.ts, "America/New_York", false)} ET`, marketOpen(t.open.ts)));
  const overNote = r.max_position_pct != null && posPct > r.max_position_pct ? `<div class="why y" style="font-size:11.5px;margin-top:4px">旧版按名义 ${money(notional)} U 下单，比本场上限多 ${(posPct - r.max_position_pct).toFixed(2)}%（旧版当时用自己的规则）</div>` : "";
  const cdec = closeDecision(b, t);
  const others = BOTS.filter(o => o.id !== b.id);
  const near = o => EVENTS.find(e => e.bot === o.id && Math.abs(new Date(e.ts) - new Date(t.open.ts)) < 30 * 60e3);
  const silent = others.filter(o => !near(o)), spoke = others.filter(near);
  $("#why-body").innerHTML = `<h3>这笔为什么买？ <span class="d" style="font-weight:400;font-size:12px">${esc(t.open.symbol)} · ${fmt(t.open.ts, tz)} ${tzName(b)}</span></h3>
   <div class="steps"><div class="ok">扫描</div><div class="ok">研究</div><div class="ok">风控</div><div class="ok">下单</div><div class="${t.close ? "ok" : "now"}">${t.close ? "已平仓" : "持仓中"}</div></div>
   <div class="why" style="max-height:186px;overflow:hidden">${dec ? esc(dec.text) : "没有找到对应的决策纪录"}${dec ? `<a class="ref" href="#" ${refAttrs(dec.ref)}>✓ 出处</a>` : ""}</div>
   <div style="margin-top:8px"><div class="sub" style="margin-bottom:2px">按本场 ${checks.length} 条风控回看</div>${checks.join("")}${overNote}</div>
   <div class="why d" style="margin-top:6px">${dec?.stop != null ? `计划：止损 ${px(dec.stop)} · 目标 ${px(dec.target)}` : ""}${t.close ? ` → ${fmt(t.close.ts, tz, false)} ${tzName(b)} 卖出 ${px(t.close.price)}（${reasonZh(t.close.reason)}）<span class="${t.close.pnl < 0 ? "r" : "g"}">${signed(t.close.pnl)} U</span>` : ""}${cdec ? `<a class="ref" href="#" ${refAttrs(cdec.ref)}>✓ 出处</a>` : ""}</div>
   <h3 style="margin-top:12px">同一时刻，其他 bot 怎么想？</h3>
   ${spoke.map(o => { const e = near(o); return `<div class="why"><b style="color:${o.color}">${esc(o.name)}</b>：${esc(label(e)[0])} · ${esc((e.text || "").slice(0, 60))}<a class="ref" href="#" ${refAttrs(e.ref)}>✓ 出处</a></div>`; }).join("")}
   ${silent.length ? `<div class="why">${silent.map(o => `<b style="color:${o.color}">${esc(o.name)}</b>`).join("、")}：${silent.some(o => EVENTS.some(e => e.bot === o.id)) ? "前后 30 分钟没有新纪录（只在有变化时发一条）" : `${fmt(t.open.ts, tz).slice(0, 5).replace("-", "/")} 那时还没上线，没有纪录（不补造）`}。</div>` : ""}`;
}

// ---------- render ----------
function render() {
  const b = botOf(selected); if (!b) return;
  const st = stats(b);
  renderBoard();
  renderEquity(b, st);
  const sel = renderTrade(b, st);
  renderWhy(b, st, sel);
}

document.querySelectorAll("#tabs span").forEach(s => s.onclick = () => { tab = s.dataset.t; render(); });
$("#nav-feed").onclick = ev => { ev.preventDefault(); $("#fl").scrollTo({top: 0, behavior: "smooth"}); };

async function load(first) {
  try { S = await Arena.readState(); }
  catch (err) { if (first) $("#fl").innerHTML = `<div class="fi"><div class="b">读不到 /api/state：${esc(err.message)}</div></div>`; return; }
  BOTS = (S.bots || []).filter(b => (b.market || "us") === MARKET);
  const ids = new Set(BOTS.map(b => b.id));
  EVENTS = [...(S.replay_events || []), ...(S.events || [])].filter(e => ids.has(e.bot)).sort((a, z) => a.ts.localeCompare(z.ts));
  document.querySelectorAll("#mk a").forEach(a => a.classList.toggle("on", a.dataset.m === MARKET));
  if (!botOf(selected)) {
    const withData = BOTS.filter(hasLedger).map(b => ({b, r: stats(b).ret})).sort((a, z) => z.r - a.r);
    selected = (withData[0]?.b || BOTS[0])?.id;
  }
  $("#wm").textContent = BOTS.some(isReplay) ? "旧版 Astra 为 9–10 月真实纪录回放 · 新 bot 待命，未开跑不显示数字" : "";
  renderFeed(); renderRace(); render();
}
Arena.fitStage();
load(true);
setInterval(() => { if (S?.mode === "live") load(false); else renderRace(); }, 5000);
