// Build your own trader (build.html), one market at a time (?m=crypto | us):
//   1 market + data sources -> 2 factors + weights -> 3 vetoes -> 4 personality -> 5 risk (read-only)
// The bottom strip is the strategy card, redrawn on every change, with two downloads:
// the bot config (JSON, same shape as bots/*/bot.json) and the strategy card (Markdown).
// Everything stays in this page: no network calls besides /api/state, no trading, no backtest.
"use strict";
(() => {
const {esc} = Arena;
const $ = s => document.querySelector(s);

// Friendlier names for known sources (same wording as the factor network); others use the config.
const SRC_TXT = {
  c1: ["幣安現貨報價", "買價、賣價（只讀）"], c2: ["5 分鐘 K 線", "BTC · ETH · SOL · BNB · XRP"],
  c3: ["合約數據", "資金費率、持倉量（只讀）"], c4: ["市場情緒", "恐懼貪婪指數、BTC 市佔"],
  s3: ["經濟日曆", "CPI、利率會議"], s5: ["利率 · 美元", "美國 10 年期利率、美元指數、原油"], s4: ["新聞", "宏觀、個股新聞"],
  s1: ["即時報價", "買價、賣價、大盤指數（只讀）"], s2: ["5 分鐘 K 線", "SPY · QQQ · AAPL · NVDA 等"], s6: ["持倉申報", "13F、國會交易"],
};
const COLORS = ["#ff7eb6", "#3ddc97", "#6aa9ff", "#f5c26b", "#a08cff", "#4fd1d9"];
const DEF_NAME = window.I18N?.en ? "My trader" : "我的交易員";
const NO_DATA = "未接：選了也還不會有資料";

let S = null;                       // /api/state
let sending = false;                // a send to /api/submit is in flight
let MK = new URLSearchParams(location.search).get("m") === "us" ? "us" : "crypto";
const st = {
  src: new Set(),                   // chosen source ids (this market)
  pick: [],                         // chosen factor ids, in the order they were added
  w: {},                            // raw weight per factor id (0.05–0.5), remembered across toggles
  veto: new Set(),
  name: DEF_NAME, color: COLORS[0],
  buy: 0.35, stop: 1.2, take: 2.4, hold: 240, ai: true, short: false,
};

// ---------- data from config ----------
const allF = () => S?.factors?.factors || [];
const facts = () => allF().filter(f => (f.markets || []).includes(MK));
const FBY = id => allF().find(f => f.id === id);
const srcOf = f => (f.source && typeof f.source === "object") ? f.source[MK] : f.source;
const mkInfo = () => (S?.factors?.markets || []).find(m => m.id === MK) || {id: MK, name: MK === "us" ? "美股" : "加密貨幣"};
function sources() {
  const F = facts(), cfg = S?.factors?.sources || [];
  const order = mkInfo().sources || cfg.filter(s => (s.markets || []).includes(MK)).map(s => s.id);
  // also any source a factor of this market points to that the market list forgot
  for (const f of F) { const s = srcOf(f); if (s && !order.includes(s)) order.push(s); }
  return order.filter(id => F.some(f => srcOf(f) === id)).map(id => {
    const c = cfg.find(s => s.id === id) || {};
    const t = SRC_TXT[id] || [c.name || id, c.sub || ""];
    return {id, name: t[0], sub: t[1], off: !F.some(f => srcOf(f) === id && f.data !== false)};
  });
}
// factors with data first, the ones whose source is not connected yet after them
const visible = () => { const V = facts().filter(f => st.src.has(srcOf(f))); return [...V.filter(f => f.data !== false), ...V.filter(f => f.data === false)]; };
const vetoName = f => f.veto_label || `${f.name}訊號偏壞`;

// Normalised weights in thousandths that add up to exactly 1000.
function shares() {
  const ids = st.pick, raw = ids.map(id => st.w[id] ?? 0.25), sum = raw.reduce((a, b) => a + b, 0);
  if (!ids.length || !sum) return {};
  const th = raw.map(v => Math.round(v / sum * 1000));
  const fix = 1000 - th.reduce((a, b) => a + b, 0);
  if (fix) { const i = raw.indexOf(Math.max(...raw)); th[i] += fix; }
  return Object.fromEntries(ids.map((id, i) => [id, th[i] / 1000]));
}
const pct = v => Math.round(v * 100) + "%";
const holdTxt = m => m % 60 ? (m < 60 ? `${m} 分鐘` : `${Math.floor(m / 60)} 小時 ${m % 60} 分`) : `${m / 60} 小時`;
const num = (v, d = 1) => Number(v).toFixed(d);

// ---------- render: structure (rebuilt on clicks) ----------
function renderAll() {
  $("#mkname").textContent = mkInfo().name;
  $("#mk").innerHTML = (S?.factors?.markets?.length ? S.factors.markets : [{id: "crypto", name: "加密貨幣"}, {id: "us", name: "美股"}])
    .map(m => `<button data-mk="${esc(m.id)}" class="${m.id === MK ? "on" : ""}">${esc(m.name)}</button>`).join("");

  { const all = sources(), on = all.filter(x => st.src.has(x.id)).length, op = $("#srcs").classList.contains("open");
    $("#srcs-tg").innerHTML = `<span>已選 ${on} / ${all.length} 種資料</span><em>${op ? "收起 ▴" : "展開調整 ▾"}</em>`; }
  $("#srcs").innerHTML = sources().map(s => `<button class="sr${st.src.has(s.id) ? " on" : ""}${s.off ? " off" : ""}" data-src="${esc(s.id)}" data-tip="${esc(s.off ? `${s.name}：還沒接上，可以選，但選了也還不會有資料` : `${s.name}：${s.sub}`)}"><span class="ck"></span><span style="min-width:0"><b>${esc(s.name)}</b><span class="s">${esc(s.sub)}</span></span>${s.off ? `<span class="na">未接</span>` : ""}</button>`).join("");

  const V = visible(), sh = shares();
  $("#fxs").innerHTML = V.length ? V.map(f => {
    const on = st.pick.includes(f.id), nd = f.data === false;
    const tip = `${f.name}：${f.plain || f.short || ""}${nd ? `\n${NO_DATA}` : ""}`;
    return `<div class="fc${on ? " on" : ""}${nd ? " off" : ""}" data-f="${esc(f.id)}" data-tip="${esc(tip)}">
      <span class="nm"><i>${on ? "✓" : "+"}</i><span>${esc(f.name)}</span>${nd ? `<span class="na">未接</span>` : ""}</span>
      ${on ? `<span class="rt" data-rt="${esc(f.id)}">佔 ${pct(sh[f.id] || 0)}</span>` : `<span></span>`}
      ${on ? `<input type="range" min="0.05" max="0.5" step="0.01" value="${st.w[f.id] ?? 0.25}" data-w="${esc(f.id)}" aria-label="${esc(f.name)} 有多在意">`
           : `<span class="sh${nd ? " nd" : ""}">${esc(nd ? NO_DATA : f.short || "")}</span>`}
    </div>`;
  }).join("") : `<div class="empty">左邊先選至少一個數據來源，這裡才會出現能看的指標。</div>`;

  // vetoes: factors made to be vetoes (rows), then the chosen ones (chips); only from chosen sources
  const vtip = f => `看「${f.name}」：${f.plain || f.short || ""}${f.data === false ? `\n${NO_DATA}` : ""}`;
  const made = V.filter(f => f.veto_label), mine = V.filter(f => !f.veto_label && st.pick.includes(f.id));
  $("#vts").innerHTML = (made.length || mine.length) ?
    made.map(f => `<button class="vt${st.veto.has(f.id) ? " on" : ""}" data-v="${esc(f.id)}" data-tip="${esc(vtip(f))}"><span class="tx">${esc(vetoName(f))}<small>${esc(f.name)}${f.data === false ? " · 未接" : ""}</small></span><span class="sw">${st.veto.has(f.id) ? "碰到不買" : "不管"}</span></button>`).join("")
    + (mine.length ? `<div class="vh">你選的指標偏壞時，也可以不買：</div><div class="vcs">${mine.map(f => `<button class="vc2${st.veto.has(f.id) ? " on" : ""}" data-v="${esc(f.id)}" data-tip="${esc(vtip(f))}">${st.veto.has(f.id) ? "✕ " : ""}${esc(f.name)}</button>`).join("")}</div>` : "")
    : `<div class="empty">選了數據來源和指標後，這裡會列出可以設成「碰到就不買」的條件。</div>`;

  renderPersonality();
  renderRisk();
  update();
  fitGrid();
}

// Fit the factor grid: as many rows as needed, each between 44 and 60 px (scrolls past that).
function fitGrid() {
  const g = $("#fxs"), n = g.querySelectorAll(".fc").length, rows = Math.ceil(n / 3) || 1;
  g.style.gridAutoRows = Math.max(44, Math.min(60, Math.floor((g.clientHeight - (rows - 1) * 5) / rows))) + "px";
}

function renderPersonality() {
  $("#per").innerHTML = `
    <div class="bk"><div class="l">名字和顏色</div>
      <div class="nmrow"><input id="nm" maxlength="16" value="${esc(st.name)}" aria-label="交易員名字"><div class="sws">${COLORS.map(c => `<button class="swc${c === st.color ? " on" : ""}" data-c="${c}" style="background:${c}" aria-label="顏色 ${c}"></button>`).join("")}</div></div></div>
    <div class="bk"><div class="l">買進門檻<em id="v-buy"></em></div><input type="range" id="r-buy" min="0.2" max="0.6" step="0.05" value="${st.buy}"><p>指標加總的分數過了這條線才買；越高越少出手</p></div>
    <div class="bk"><div class="l">止損：跌多少認賠<em id="v-stop"></em></div><input type="range" id="r-stop" min="0.5" max="3" step="0.1" value="${st.stop}"><p>買進後跌了這麼多就賣掉，不硬撐</p></div>
    <div class="bk"><div class="l">停利：漲多少收手<em id="v-take"></em></div><input type="range" id="r-take" min="0.5" max="8" step="0.1" value="${st.take}"><p id="p-take"></p></div>
    <div class="bk"><div class="l">最多抱多久<em id="v-hold"></em></div><input type="range" id="r-hold" min="30" max="720" step="30" value="${st.hold}"><p>時間到了不管漲跌都賣掉</p></div>
    <div class="bk two"><div><div class="l">方向</div><div class="ai"><button data-sd="0" class="${st.short ? "" : "on"}">只做多</button><button data-sd="1" class="${st.short ? "on" : ""}"${canShort() ? "" : " disabled"}>也做空</button></div></div>
      <div><div class="l">問 AI（用你自己的 key）</div><div class="ai"><button data-ai="1" class="${st.ai ? "on" : ""}">會</button><button data-ai="0" class="${st.ai ? "" : "on"}">不會</button></div></div><p id="p-ai"></p></div>`;
}
// Shorting is paper only: a 1x perpetual short, allowed where config/risk.json short.allowed lists the market.
function canShort() {
  const sh = S?.risk?.short || {};
  return !!sh.allowed && (sh.markets || []).includes(MK);
}

// a trader built now races in the next race: use the limits in force now (risk.current when the running race
// started under older ones; see tools/serve.py risk_for)
function riskNow() { const r0 = S?.risk || {}, r = r0.current ? {...r0, ...r0.current} : r0, sc = S?.race?.risk_scaled; return sc ? {...r, ...sc} : r; }
const eqNow = () => +(S?.race?.start_equity || 10000);   // the race's starting capital (old races: 10,000)

function renderRisk() {
  const r = riskNow(), p = r.paper || {};
  const bp = v => v == null ? "—" : `${(v / 100).toFixed(2)}%`;
  $("#rk").innerHTML = `
    <div class="rule"><span>本金（這場）</span><b>${eqNow().toLocaleString("en-US")} U</b></div>
    <div class="rule"><span>單筆最多虧</span><b>${r.max_loss_per_trade_usdt ?? "—"} U</b></div>
    <div class="rule"><span>一天最多虧</span><b>${r.max_daily_loss_usdt ?? "—"} U</b></div>
    <div class="rule"><span>一筆最多用</span><b>本金 ${r.max_position_pct ?? "—"}%</b></div>
    <div class="rule"><span>價差超過</span><b>${p.max_spread_bps == null ? "—" : (p.max_spread_bps / 100).toFixed(2) + "%"} 不買</b></div>
    <div class="rule"><span>手續費</span><b>${bp(p.fee_bps)}</b></div>
    <div class="rule"><span>滑價</span><b>${bp(p.slippage_bps)}</b></div>
    ${MK === "crypto" && mkInfo().symbols ? `<div class="rule"><span>看哪些幣</span><b>全部 ${mkInfo().symbols.length} 個主流幣</b></div>` : ""}
    <div class="lock">這一關寫死在程式裡，自己配的也一樣。${MK === "crypto" && mkInfo().symbols ? `自己配的交易員會看全部 ${mkInfo().symbols.length} 個主流幣（${mkInfo().symbols.join("、")}）。` : ""}</div>`;
}

// ---------- update: values only (keeps sliders under the mouse) ----------
function card() {
  const sh = shares(), ids = st.pick;
  const top = ids.slice().sort((a, b) => (sh[b] || 0) - (sh[a] || 0))[0];
  const style = st.buy >= 0.45 ? "門檻高、少出手" : st.buy <= 0.3 ? "門檻低、常出手" : "門檻中等";
  const tagline = top ? `主要看${FBY(top)?.name}，${style}` : "還沒選指標";
  const vnames = [...st.veto].map(id => FBY(id)).filter(Boolean).map(vetoName);
  const summary = !top ? "先選至少一個指標。" :
    `看 ${ids.length} 個指標，最在意「${FBY(top)?.name}」（佔 ${pct(sh[top])}）。` +
    (vnames.length ? `${vnames.join("、")}時不買。` : "沒有設禁止條件。") +
    `跌 ${num(st.stop)}% 認賠、漲 ${num(st.take)}% 收手，最多抱 ${holdTxt(st.hold)}。` +
    (st.short ? "看漲做多、看跌做空。" : "只做多。") + (st.ai ? `分數過門檻後再問 AI（${AIK ? esc(AIK.model) : "主人自己的 key"}）。` : "不問 AI，照規則直接決定。");
  return {sh, tagline, summary, vnames};
}

function botId() {
  const slug = st.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return slug && /[a-z]/.test(slug) ? slug.slice(0, 40) : "my_trader";
}

function config() {
  const c = card();
  return {
    id: botId(), name_hant: st.name, market: MK, color: st.color, start_equity: 10000,
    factors: c.sh, vetoes: [...st.veto], brain: st.ai ? "hybrid" : "rules", sides: st.short ? ["long", "short"] : ["long"],
    rules: {buy_score: st.buy, stop_pct: st.stop, reward_risk: Math.round(st.take / st.stop * 100) / 100, max_hold_min: st.hold},
    card: {tagline: c.tagline, summary: c.summary},
    note: "由網頁產生的設定檔，只做紙面交易；還沒跑過，沒有成績" + (st.short ? "。要做空：維護的人照做多的條件反過來寫進 astra_rules.short（模擬永續合約 1 倍，風控跟做多一樣）" : ""),
  };
}

function update() {
  const c = card(), ok = st.pick.length > 0;
  document.querySelectorAll("[data-rt]").forEach(el => el.textContent = "佔 " + pct(c.sh[el.dataset.rt] || 0));
  const nd = st.pick.filter(id => FBY(id)?.data === false).length;
  $("#leg").innerHTML = `<span>已選 <b>${st.pick.length}</b> 個</span>${nd ? `<span style="color:#d9a866">其中 ${nd} 個未接，暫時不會有資料</span>` : ""}<span style="margin-left:auto">${document.documentElement.classList.contains("m") ? "選了的指標會在格子裡顯示白話說明" : "滑鼠停在指標上看白話說明"}</span>`;

  $("#v-buy").textContent = num(st.buy, 2);
  $("#v-stop").textContent = num(st.stop) + "%";
  $("#v-take").textContent = num(st.take) + "%";
  $("#v-hold").textContent = holdTxt(st.hold);
  const rr = st.take / st.stop;
  $("#p-take").innerHTML = `漲到這就賣，把賺的收起來；賺賠比 <b style="color:${rr >= 1.5 ? "var(--g)" : "var(--y)"}">${num(rr)} 倍</b>`;
  $("#p-ai").innerHTML = esc((!canShort() ? (MK === "us" ? "美股場不做空。" : "風控沒開放做空。") : st.short ? "跌的時候先賣、跌了買回來賺（模擬永續合約 1 倍）。" : "只在看漲時買進。"))
    + (!st.ai ? "完全照規則，不問 AI" : AIK ? `分數過門檻後，用你的 key 問 ${esc(AIK.model)} 決定` : `分數過門檻後問 AI：要先<a href="#" data-aikey>填你自己的 API key</a>（網站不用站長的額度）`);

  // what the fixed risk gate means for these settings (arithmetic, not a result)
  const r = riskNow(), cap = eqNow() * (r.max_position_pct ?? 10) / 100, lim = r.max_loss_per_trade_usdt ?? 25;
  const loss = cap * st.stop / 100;
  $("#mine").innerHTML = `<h4>套在你的設定上</h4>買滿 ${cap.toLocaleString("en-US")} U、跌 ${num(st.stop)}% 認賠，大約虧 <b>${num(loss)} U</b>。` +
    (loss > lim ? `<div class="w">超過單筆上限 ${lim} U，風控會自動把買的量縮小。</div>` : `<div>在單筆上限 ${lim} U 以內。</div>`);

  // bottom card
  const ex = $("#ex"); ex.style.setProperty("--c", st.color);
  $("#idn").innerHTML = `<span class="k">策略卡預覽 · ${esc(mkInfo().name)}</span><h2>${esc(st.name)}</h2><div class="tg">${st.pick.length ? `${st.pick.length} 個指標 · 停損 ${num(st.stop)}% · 停利 ${num(st.take)}% · ${st.ai ? "會問 AI" : "不問 AI"}` : "還沒選指標"}</div><div class="sm">${esc(c.summary)}</div><span class="nr">還沒跑過，沒有成績</span>`;
  const shown = st.pick.slice().sort((a, b) => c.sh[b] - c.sh[a]), MAXB = 8;
  const bars = shown.slice(0, shown.length > MAXB ? MAXB - 1 : MAXB).map(id => `<div class="bar"><span>${esc(FBY(id)?.name)}</span><i><u style="width:${c.sh[id] * 100}%"></u></i><b>${pct(c.sh[id])}</b></div>`).join("")
    + (shown.length > MAXB ? `<div class="bar"><span class="d">還有 ${shown.length - MAXB + 1} 個</span></div>` : "");
  $("#mid").innerHTML = `<span class="k">看什麼（佔比）</span>` + (ok ? `<div class="bars">${bars}</div>` : `<div class="hint">先在第 2 步至少選一個指標，才能下載。</div>`) +
    `<div class="ln" style="margin-top:auto">碰到就不買：${c.vnames.length ? c.vnames.map(v => `<span class="vc">${esc(v)}</span>`).join("、") : `<span class="d">沒有設</span>`}</div>` +
    `<div class="ln">出場：跌 ${num(st.stop)}% 認賠 · 漲 ${num(st.take)}% 收手 · 最多抱 ${holdTxt(st.hold)} · ${st.short ? "多空都做" : "只做多"} · ${st.ai ? "會問 AI" : "不問 AI"}</div>`;

  $("#go").disabled = !ok || sending;
  // at most 10 traders run at once (the baseline not counted): when the lineup is full the race engine turns a new one away
  const full = lineupFull();
  if (ok && full) $("#go").disabled = true;
  const h = $("#hint");
  h.className = ok && !full ? "" : "hint";
  if (ok && full) { h.innerHTML = ADMIN ? `場上已滿 ${full} 個。到<a href="#" data-golive>比分走勢</a>排名右上角按「調整陣容」，把一個「−」下場、把它「＋」上場，再按重新開始。` : `這場的 ${full} 個位置滿了，下一場開跑時再送。`; return; }
  h.textContent = ok ? `送上場後，比賽程式再檢查一次，合格就上場，之後每一筆都看得到；加入前的時間不補。${st.short ? "網頁送上場的先只做多。" : ""}` : "先到第 2 步選一個指標，按鈕就會亮。";
}

// how many run at once in crypto, if that is already the maximum (lineup.json, or the default: every trader not sent from the web)
// No race running → never full: the trader waits and joins the first round of the next race (or of a reset).
// (2026-12-17 fix: this used to count every house trader on disk, so with no race the button stayed off.)
function lineupFull() {
  if (S?.race?.status !== "running") return 0;
  const max = S?.lineup?.max || 10;
  const inRace = Object.keys(S.race.sources || {}).length ? Object.keys(S.race.sources) : (S.race.bots || []).map(b => b.id || b);
  const act = S?.lineup?.crypto?.active || inRace;
  return act.filter(id => !/baseline/.test(id)).length >= max ? max : 0;
}
// ---------- send it into the race ----------
// The server checks every field and writes the config to data/submissions/; the race engine adds it (paper only) from its next round.
async function send() {
  const out = $("#sent");
  sending = true; update();
  out.hidden = false; out.className = ""; out.textContent = "送出中…";
  try {
    const r = await fetch("/api/submit", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(config())});
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) {   // a trader belongs to someone: sign in by email first; keep this one to send right after
      localStorage.setItem("arena.pending", JSON.stringify(config()));
      out.hidden = true;
      return Me.login("送上場前先用 Email 登入：交易員會記在你名下，之後在哪台電腦都看得到它的成績。登入後會問你要不要把這一個送出去。", "send");
    }
    if (!r.ok || !j.ok) throw new Error(j.error || `伺服器回 ${r.status}`);
    const mine = JSON.parse(localStorage.getItem("arena.mine") || "[]");
    mine.push({id: j.id, name: st.name, at: j.submitted_at});
    localStorage.setItem("arena.mine", JSON.stringify(mine.slice(-20)));
    // a race started by the newer engine records "sources" and picks up web traders each round; an older one does not
    const now = S?.race?.status === "running" && S.race.sources;
    const u = await Me.state(true); mineSub(u);
    out.innerHTML = `已收到 <b>${esc(st.name)}</b>：${now ? `下一輪（最多 ${Math.max(1, Math.round((S.race?.interval_s || 60) / 60))} 分鐘）檢查，合格就從那一輪開始跑` : (u?.admin ? "現在沒有比賽在跑：到比分走勢排名右上角按「開始比賽」，它就在第一輪加入" : "現在沒有比賽在跑：下一場開跑的第一輪加入")}。2 秒後帶你去比分走勢…`;
    setTimeout(goLive, 2000);
  } catch (e) {
    out.className = "err"; out.textContent = "沒送出去：" + e.message;
    if (/API key/.test(e.message)) out.insertAdjacentHTML("beforeend", ` <a href="#" data-aikey>現在去填 →</a>`);
  } finally { sending = false; update(); }
}

// sending with the default name: ask for one first, so the leaderboard does not fill up with "我的交易員"
// (2026-12-17, design note)
function askName() {
  const out = $("#sent"); out.hidden = false; out.className = "ask";
  out.innerHTML = `<b>先給它取個名字</b><span>排名和比分走勢都會顯示這個名字，最多 16 個字</span>
    <div class="nmask"><input id="nm2" maxlength="16" placeholder="例如：小明的動能派" aria-label="交易員名字"><button id="nm2-go" type="button">取好了，送上場</button></div>`;
  const i = $("#nm2"); i.focus();
  i.onkeydown = e => { if (e.key === "Enter") $("#nm2-go").click(); };
  Arena.postHeight?.();
}

// after sending: go to 比分走勢 (on the one-page site, scroll the top page; opened alone, open the site there)
function goLive() {
  try { const top = window.top, el = top.document.getElementById("live");
    if (el && top.location.pathname === "/") { el.scrollIntoView({behavior: "smooth"}); return; } } catch (e) {}
  location.href = "/#live";
}

// ---------- in your own Hermes: what to say to it (the config rides along, so Hermes sends exactly this trader) ----------
function hermesAsk() {
  if (!st.pick.length) return "用 astra-arena 技能，看看我的交易員現在的成績。";
  return `用 astra-arena 技能，把這個交易員送上 ASTRA ARENA 比賽（只用 Demo 資金）：\n${JSON.stringify(config())}`;
}
let ADMIN = false;
let AIK = null;   // the viewer's own model key, as /api/me shows it (no key, only service / model / last 4)
function mineSub(u) {
  ADMIN = !!u?.admin; AIK = u?.aikey || null; if (S) update();
  const el = $("#mine-sub"); if (el) el.textContent = u ? `${u.traders.length} 個 · 看成績；跑出好成績，再在 Hermes 啟動` : "看成績、卸下來；跑出好成績，再在 Hermes 啟動";
  const g = $("#go-sub"); if (g) g.textContent = u ? `${Math.max(1, Math.round((S?.race?.interval_s || 60) / 60))} 分鐘內檢查 → 合格就上場 → 在比分走勢看成績` : "免費註冊 → 下一輪上場 → 在比分走勢看成績";
}
Me.state().then(mineSub);

// ---------- downloads (kept for the record; the page now sends instead) ----------
function save(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], {type}));
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function markdown() {
  const cfg = config(), c = card(), r = riskNow(), p = r.paper || {};
  const L = [];
  L.push(`# ${st.name}（${mkInfo().name}）`, "", `> ${c.tagline}`, "", c.summary, "", "**成績：還沒跑過，沒有成績。**", "");
  L.push("## 看哪些指標", "", "| 指標 | 佔比 | 在看什麼 |", "|---|---|---|");
  for (const id of Object.keys(cfg.factors).sort((a, b) => cfg.factors[b] - cfg.factors[a])) {
    const f = FBY(id) || {};
    L.push(`| ${f.name || id}${f.data === false ? "（未接：選了也還不會有資料）" : ""} | ${pct(cfg.factors[id])} | ${(f.plain || f.short || "").replace(/\|/g, "／")} |`);
  }
  L.push("", "## 碰到就不買", "");
  if (cfg.vetoes.length) for (const id of cfg.vetoes) { const f = FBY(id) || {}; L.push(`- ${vetoName(f)}（看「${f.name || id}」）`); }
  else L.push("- 沒有設");
  L.push("", "## 怎麼買、怎麼賣", "",
    `- 選的指標加總打分，超過 ${num(st.buy, 2)} 才考慮買`,
    `- 跌 ${num(st.stop)}% 認賠賣出`,
    `- 漲 ${num(st.take)}% 收手（可能賺的是可能虧的 ${num(cfg.rules.reward_risk)} 倍）`,
    `- 最多抱 ${holdTxt(st.hold)}，時間到就賣`,
    `- 方向：${st.short ? "多空都做。做空是模擬永續合約 1 倍：先賣，跌了買回來賺，漲了就虧；止損是往上漲多少認賠" : "只做多"}`,
    `- 問 AI：${st.ai ? `會。分數過門檻後，用你自己的 API key 問${AIK ? " " + AIK.model : "你選的模型"}，決定買不買` : "不會。完全照規則"}`);
  L.push("", "## 風控（全場一樣，寫死在程式裡，自己配的也一樣）", "",
    `- 單筆最多虧 ${r.max_loss_per_trade_usdt ?? "—"} U`,
    `- 一天最多虧 ${r.max_daily_loss_usdt ?? "—"} U`,
    `- 一筆最多用本金 ${r.max_position_pct ?? "—"}%`,
    `- 買賣價差超過 ${p.max_spread_bps ?? "—"} bps 不買`,
    `- 手續費 ${p.fee_bps ?? "—"} bps、滑價 ${p.slippage_bps ?? "—"} bps（模擬時照算）`);
  L.push("", "---", "", "模擬交易 · 不構成投資建議。只用 Demo 資金，不會下真單，也不接真錢。", "",
    "想讓它上場比賽：在「自己配一個」按「送上場比賽」，下一輪開始跑。", "");
  return L.join("\n");
}

// ---------- events ----------
function setMarket(m) {
  if (m === MK) return;
  MK = m;
  st.src = new Set(sources().map(s => s.id));
  st.pick = []; st.veto.clear();
  st.stop = MK === "us" ? 1.0 : 1.2; st.take = Math.round(st.stop * 2 * 10) / 10;
  renderAll();
}

document.addEventListener("click", ev => {
  if (ev.target.closest("[data-aikey]")) { ev.preventDefault?.(); return Me.aikey(); }
  const t = ev.target.closest("button,[data-f],[data-mine],[data-golive]");
  if (!t || t.disabled) return;
  if (t.dataset.golive !== undefined) { ev.preventDefault?.(); return goLive(); }
  if (t.id === "srcs-tg") { const o = $("#srcs").classList.toggle("open"); t.querySelector("em").textContent = o ? "收起 ▴" : "展開調整 ▾"; Arena.postHeight?.(); return; }
  if (t.dataset.mk) return setMarket(t.dataset.mk);
  if (t.dataset.src) {
    const id = t.dataset.src;
    if (st.src.has(id)) {
      st.src.delete(id);
      const gone = new Set(facts().filter(f => srcOf(f) === id).map(f => f.id));
      st.pick = st.pick.filter(f => !gone.has(f)); gone.forEach(f => st.veto.delete(f));
    } else st.src.add(id);
    return renderAll();
  }
  if (t.dataset.f) {
    if (ev.target.closest("input")) return;      // dragging the weight
    const id = t.dataset.f, i = st.pick.indexOf(id);
    if (i >= 0) st.pick.splice(i, 1); else { st.pick.push(id); st.w[id] ??= 0.25; }
    return renderAll();
  }
  if (t.dataset.v) { const id = t.dataset.v; st.veto.has(id) ? st.veto.delete(id) : st.veto.add(id); return renderAll(); }
  if (t.dataset.c) { st.color = t.dataset.c; document.querySelectorAll(".swc").forEach(b => b.classList.toggle("on", b === t)); return update(); }
  if (t.dataset.sd) { if (t.disabled) return; st.short = t.dataset.sd === "1"; document.querySelectorAll("[data-sd]").forEach(b => b.classList.toggle("on", b === t)); return update(); }
  if (t.dataset.ai) { st.ai = t.dataset.ai === "1"; if (st.ai) Me.state(true).then(mineSub); document.querySelectorAll(".ai button").forEach(b => b.classList.toggle("on", b === t)); return update(); }
  if (t.id === "go") return st.name === DEF_NAME ? askName() : send();
  if (t.id === "nm2-go") { const v = ($("#nm2")?.value || "").trim(); if (!v || v === DEF_NAME) { $("#nm2")?.focus(); return; }
    st.name = v; const nm = $("#nm"); if (nm) nm.value = v; update(); return send(); }
  if (t.id === "mine-btn" || t.dataset.mine !== undefined) { ev.preventDefault(); return Me.mine(); }
  if (t.id === "hermes") return Me.hermes({ask: hermesAsk()});
});

document.addEventListener("input", ev => {
  const el = ev.target;
  if (el.dataset.w) { st.w[el.dataset.w] = Number(el.value); return update(); }
  if (el.id === "nm") { st.name = el.value.trim() || DEF_NAME; return update(); }
  const k = {"r-buy": "buy", "r-stop": "stop", "r-take": "take", "r-hold": "hold"}[el.id];
  if (k) { st[k] = Number(el.value); update(); }
});

// hover: plain explanation under the element
const K = () => $("#stage").getBoundingClientRect().width / 1920;
document.addEventListener("mouseover", ev => {
  const el = ev.target.closest("[data-tip]"), tip = $("#tip");
  // phones: no floating tip (it is placed in 1920 stage pixels); a chosen factor shows the explanation in its own box
  if (!el || !el.dataset.tip || document.documentElement.classList.contains("m")) { tip.hidden = true; return; }
  const s = $("#stage").getBoundingClientRect(), r = el.getBoundingClientRect(), k = K();
  tip.style.whiteSpace = "pre-line";
  tip.textContent = el.dataset.tip; tip.hidden = false;
  const left = (r.left - s.left) / k, bottom = (r.bottom - s.top) / k, top = (r.top - s.top) / k;
  tip.style.left = Math.max(20, Math.min(1480, left)) + "px";
  tip.style.top = (bottom + 8) + "px";
  if (bottom + 8 + tip.offsetHeight > 1060) tip.style.top = (top - 8 - tip.offsetHeight) + "px";
});

// "照這張卡自己配": start from a card's indicators, vetoes and exits (only what this builder can express; web traders only buy)
function fromCard(id) {
  const b = id && (S?.bots || []).find(x => x.id === id);
  if (!b || b.market !== MK) return;
  const ok = new Set(facts().filter(f => f.data !== false).map(f => f.id));
  const fs = Object.entries(b.factors || {}).filter(([k, v]) => ok.has(k) && v > 0);
  const top = Math.max(...fs.map(([, v]) => v), 0) || 1;
  st.pick = fs.map(([k]) => k);
  fs.forEach(([k, v]) => { st.w[k] = Math.min(0.5, Math.max(0.05, Math.round(v / top * 50) / 100)); });
  st.veto = new Set((b.vetoes || []).filter(k => ok.has(k)));
  // kept inside what the sliders can show
  const r = b.rules || {}, cl = (v, lo, hi, step) => Math.min(hi, Math.max(lo, Math.round(v / step) * step));
  if (r.buy_score > 0) st.buy = +cl(r.buy_score, 0.2, 0.6, 0.05).toFixed(2);
  if (r.stop_pct > 0) { st.stop = +cl(r.stop_pct, 0.5, 3, 0.1).toFixed(1); st.take = +cl(st.stop * (r.reward_risk || 2), 0.5, 8, 0.1).toFixed(1); }
  if (r.max_hold_min > 0) st.hold = cl(r.max_hold_min, 30, 720, 30);
  st.ai = b.brain === "hybrid";
  st.name = window.I18N?.en ? `My ${I18N.tr(b.name_hant || b.name || "")}`.slice(0, 16) : `${(b.name_hant || b.name || "").slice(0, 10)}・我的版本`;
  const nm = document.getElementById("nm"); if (nm) nm.value = st.name;
}

// ---------- start ----------
Arena.fitStage();
Arena.readState().then(s => {
  S = s;
  if (!(S.factors?.markets || []).some(m => m.id === MK) && S.factors?.markets?.length) MK = S.factors.markets[0].id;
  st.src = new Set(sources().map(x => x.id));
  st.stop = MK === "us" ? 1.0 : 1.2; st.take = Math.round(st.stop * 2 * 10) / 10;
  fromCard(new URLSearchParams(location.search).get("from"));
  renderAll();
}).catch(e => {
  $("#fxs").innerHTML = `<div class="empty">${esc(e.message || "讀不到設定")}。請用本機服務打開這一頁。</div>`;
  $("#go").disabled = true;
});
})();
