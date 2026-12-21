// Entry: one sentence, three player cards, a countdown, one button.
"use strict";
const {esc, money} = Arena;
const $ = s => document.querySelector(s);
let S;

const hms = s => [s / 3600, s % 3600 / 60, s % 60].map(v => String(Math.floor(v)).padStart(2, "0")).join(":");

// the factors a trader reads (with weight) and the ones that stop it, by name from config/factors.json
function fchips(b) {
  const nm = Object.fromEntries((S.factors?.factors || []).map(f => [f.id, f.name]));
  const use = Object.entries(b.factors || {}).map(([id, w]) => `<span class="fc">${esc(nm[id] || id)}${w == null ? "" : `<b>${Math.round(w * 100)}%</b>`}</span>`);
  const no = (b.vetoes || []).map(id => `<span class="fc no">✕ ${esc(nm[id] || id)}</span>`);
  return use.length || no.length ? use.join("") + no.join("") : `<span class="fc">開賽買進後一直拿著</span>`;
}

function render() {
  const M = RaceModel.build(S, "live"), risk = S.risk || {};
  $("#cards").innerHTML = M.bots.map(b => {
    const eq = RaceModel.equity(b), start = RaceModel.startOf(b), d = eq == null ? null : eq - start;
    const val = eq == null ? `<span class="wait">待命</span><span class="d">${money(start, 0)} U</span>`
      : `<b>${money(eq)}</b><span class="${d > 0 ? "g" : d < 0 ? "r" : "d"}">${d > 0 ? "+" : d < 0 ? "−" : "±"}${money(Math.abs(d))} U</span>`;
    return `<a class="pc" href="/card.html?bot=${encodeURIComponent(b.id)}" style="--c:${b.color}">
      <div class="top"><div class="av">${esc(RaceModel.nameOf(b)[0])}</div><h2>${esc(RaceModel.nameOf(b))}</h2></div>
      <div class="line">${esc(b.card?.tagline || b.card?.summary || "")}</div>
      <div class="fs">${fchips(b)}</div>
      <div class="see">${Object.keys(b.factors || {}).length ? `看 ${Object.keys(b.factors).length} 個指標 · ${(b.vetoes || []).length} 個禁止條件 · 看策略卡 →` : "不看指標，開賽買了就不動 · 看策略卡 →"}</div>
      <div class="eq">${val}</div></a>`;
  }).join("");
  const p = risk.paper || {}, rows = [["交易的幣", "BTC · ETH · SOL · BNB · XRP"], ["本金", "每人 10,000 U Demo 資金"],
    ["一筆最多虧", `${risk.max_loss_per_trade_usdt ?? "—"} U`], ["一天最多虧", `${risk.max_daily_loss_usdt ?? "—"} U`],
    ["一筆最多用本金", `${risk.max_position_pct ?? "—"}%`], ["買賣價差超過", `${((p.max_spread_bps ?? 15) / 100).toFixed(2)}% 不買`], ["手續費 / 滑價", `${((p.fee_bps ?? 10) / 100).toFixed(2)}% / ${((p.slippage_bps ?? 2) / 100).toFixed(2)}%`]];
  $("#rules").innerHTML = rows.map(([k, v]) => `<div class="rule"><span>${k}</span><b>${esc(v)}</b></div>`).join("") + `<div class="note">只在模擬帳上成交，不接真錢。碰到任何一條，不管 AI 怎麼說都不買。</div>`;
  tick();
}

function tick() {
  const r = S?.race && (S.race.markets || []).includes("crypto") ? S.race : null, plan = S?.race_plan?.starts_at;
  let html;
  if (r?.status === "running") html = `${hms(Math.max(0, (new Date(r.ends_at) - Date.now()) / 1000))}<small>比賽進行中 · 還剩</small>`;
  else if (r?.status === "finished") html = `比賽結束<small>看最後排名</small>`;
  else if (plan && new Date(plan) > Date.now()) html = `${hms((new Date(plan) - Date.now()) / 1000)}<small>距離開跑</small>`;
  else html = `待命<small>開跑時間未定</small>`;
  $("#cd").innerHTML = html;
  const st = $("#st"), live = r?.status === "running";
  st.className = `st mode ${live ? "live" : "idle"}`; st.textContent = live ? "比賽進行中" : r?.status === "finished" ? "上一場已結束" : "待命";
  $("#src-note").textContent = r ? `第 1 場 · ${r.status === "running" ? "進行中" : r.status === "finished" ? "已結束" : "已停止"}` : "還沒開跑：沒有紀錄就不放數字";
}

async function load() {
  try { S = await Arena.readState(); render(); }
  catch (e) { $("#cards").textContent = "讀不到比賽資料：" + e.message; }
}
Arena.fitStage();
load();
setInterval(() => S && tick(), 1000);
setInterval(load, 10000);
