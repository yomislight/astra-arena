// One data model for the four script screens. Two sources:
//   live    the crypto race (data/ or ARENA_DATA): bots with market "crypto"
//   legacy  the old Astra's real Sept–Oct US-stock records (replay only)
// Every sentence below is built from a record that has a ✓出處. Nothing is invented:
// no record -> 待命 / 沒有紀錄.
"use strict";
const RaceModel = (() => {
  const {fmt, money, px} = Arena;
  const TZ = {live: "Asia/Tokyo", legacy: "America/New_York"};
  const TZN = {live: "日本時間", legacy: "美東時間"};

  const nameOf = b => b?.name_hant || b?.name || "";
  const hasLedger = b => !!(b?.ledger && (b.ledger.fills || b.ledger.curve));
  const startOf = b => b?.ledger?.start_equity ?? b?.start_equity ?? 10000;
  const equity = b => !hasLedger(b) ? null : b.ledger.equity_marked ?? Arena.equityAt(b.ledger);

  function build(S, src) {
    const FBY = Object.fromEntries((S.factors?.factors || []).map(f => [f.id, f]));
    const bots = src === "legacy" ? (S.bots || []).filter(b => b.replay_only)
      : (S.bots || []).filter(b => b.market === "crypto");
    const ids = new Set(bots.map(b => b.id));
    // lineup / submission events say who joined or rested, not what was traded: they stay out of the moments
    const raw = (src === "legacy" ? S.replay_events || [] : (S.events || []).filter(e => ids.has(e.bot) && e.type !== "lineup" && e.type !== "submission"))
      .slice().sort((a, z) => a.ts.localeCompare(z.ts));
    const PLAIN = S.replay_plain?.by_ref || {};
    const botOf = id => bots.find(b => b.id === id);
    // A fill event joins the decision that caused it; the ledger has the exact numbers.
    const ledgerFill = (e) => botOf(e.bot)?.ledger?.fills?.find(f => f.ref?.key && f.ref.key === e.ref?.key) || e;
    const moments = [];
    for (const e of raw) {
      if (e.type === "fill") {
        const host = [...moments].reverse().find(m => m.e.bot === e.bot && m.e.symbol === e.symbol && m.e.action === e.action && !m.fill);
        if (host) { host.fill = ledgerFill(e); host.fillEv = e; continue; }
        moments.push({e: {...e, type: "decision"}, fill: ledgerFill(e), fillEv: e});
        continue;
      }
      moments.push({e, fill: null});
    }
    moments.forEach((m, i) => {
      if (m.fill?.action === "open_long") {
        const c = moments.slice(i + 1).find(x => x.e.bot === m.e.bot && x.fill?.action === "close" && x.fill.symbol === m.fill.symbol);
        m.closeFill = c?.fill || null;
      }
      m.i = i;
      m.bot = botOf(m.e.bot);
      m.plain = m.e.plain || PLAIN[m.e.ref?.file] || null;
      Object.assign(m, steps(m, FBY, src));
    });
    const race = src === "live" ? S.race : null;
    return {src, bots, moments, botOf, FBY, race, tz: TZ[src], tzName: TZN[src], live: src === "live" && moments.length > 0};
  }

  const unit = (m, src) => src === "legacy" ? "股" : m.e.symbol;
  const qty = q => (+q).toPrecision(4).replace(/\.?0+$/, "");

  // The three steps of one decision, each one short line.
  function steps(m, FBY, src) {
    const e = m.e, p = m.plain, rd = e.readings || {}, sym = e.symbol || "";
    const nm = f => FBY[f]?.name || f;
    let verdict, vc, saw, gate, gc, result;
    const ai = e.ai || null, AID = {buy: "買", skip: "不買", hold: "繼續拿著", close: "賣"};
    if (e.type === "missed") { verdict = "漏跑"; vc = "d"; }
    else if (e.action === "ask_ai") { verdict = `問 AI${sym ? "：" + sym : ""}`; vc = "p"; }
    else if (e.action === "no_decision") { verdict = "AI 沒有決策"; vc = "r"; }
    else if (e.action === "open_long") { verdict = `買入 ${sym}`; vc = "g"; }
    else if (e.action === "close") { verdict = `賣出 ${sym}`; vc = "y"; }
    else if (ai?.decision === "skip") { verdict = "AI 決定不買"; vc = "d"; }
    else if (ai?.decision === "hold") { verdict = `AI：繼續拿著 ${sym}`; vc = "g"; }
    else if (p?.k === "hold") { verdict = `拿著 ${sym}`; vc = "g"; }
    else if (p?.k === "closed") { verdict = "休市"; vc = "d"; }
    else { verdict = "不買"; vc = "d"; }

    // 1. what it saw
    if (e.type === "missed") saw = "這一輪程式沒跑起來，沒有看到任何資料";
    else if (ai?.reason_plain) saw = `「${ai.reason_plain}」`;
    else if (e.action === "no_decision") saw = `本來要問 GPT-6.3${sym ? ` ${sym} 怎麼做` : ""}（${/check/i.test(ai?.trigger || "") ? "定時檢查" : "信號亮了"}）`;
    else if (e.action === "ask_ai") saw = p?.g || e.text || "";
    else if (src === "legacy") saw = p?.d ? p.d.split("→")[0].trim() : (e.text || "").slice(0, 46);
    else if (m.fill?.action === "close" && m.fill.entry) {
      const c = m.fill, ch = (c.price / c.entry - 1) * 100;
      saw = `${c.symbol} 現在 ${px(c.price)}，買在 ${px(c.entry)}（${ch >= 0 ? "+" : "−"}${Math.abs(ch).toFixed(2)}%）`;
    }
    else if ((e.factors_used || []).length && Object.keys(rd).length) saw = `${sym}：${e.factors_used.slice(0, 3).map(f => rd[f]).filter(Boolean).join("、")}`;
    else saw = p?.g || e.text || "";

    // 2. did the risk rules let it through
    const k = p?.k;
    if (e.type === "missed") { gate = "沒有紀錄，事後不補造"; gc = "r"; }
    else if (e.action === "ask_ai") { gate = /check/i.test(ai?.trigger || "") ? "定時檢查 → 交給 GPT-6.3 決定" : "規則亮燈 → 交給 GPT-6.3 決定"; gc = "p"; }
    else if (e.action === "no_decision") { gate = `沒有決策：${aiFail(ai, e)}`; gc = "r"; }
    else if (ai?.decision && k !== "block" && !m.fill) { gate = `GPT-6.3 決定：${AID[ai.decision] || ai.decision}`; gc = ai.decision === "skip" ? "d" : "p"; }
    else if (src === "live" && k === "block") {
      const hit = e.vetoes_hit || [];
      gate = hit.length ? `擋下：${hit.map(f => `${FBY[f]?.veto_label || nm(f)}（${rd[f] || ""}）`).join("、")}` : `擋下：${(p.g.split("風控擋下：")[1] || p.g)}`;
      gc = "r";
    } else if (k === "block") { gate = `擋下：${p.g}`; gc = "r"; }
    else if (k === "pass") { gate = src === "live" ? "放行：禁止條件都沒亮，風控都通過" : `放行：${p.g}`; gc = "g"; }
    else if (k === "exit") {
      const EXIT = {race_end: "時間到：比賽結束一律賣出結算", stop: "碰到停損線：照規則一定賣，AI 改不了", target: "到目標價：照規則收",
                    time: "拿太久了：到最長持有時間就賣", flatten: "收盤前清倉：不留過夜"};
      gate = EXIT[m.fill?.reason] || `賣出理由：${p.g}`; gc = "y";
    }
    else if (k === "wait") { gate = `還輪不到風控：${(p.g.match(/分數.*?買入線 [+−-]?[\d.]+/) || [p.g])[0]}`; gc = "d"; }
    else if (k === "hold") { gate = "拿著，等停損或目標"; gc = "d"; }
    else if (k === "closed") { gate = p.g; gc = "d"; }
    else { gate = p?.g || "—"; gc = "d"; }

    // 3. what happened
    const f = m.fill;
    if (f?.action === "open_long") {
      result = `買了 ${qty(f.quantity)} ${unit(m, src)}，每${src === "legacy" ? "股" : "顆"} ${px(f.price)}（約 ${money(f.quantity * f.price, 0)} U）`;
      if (m.closeFill) {
        const c = m.closeFill;
        result += ` → ${fmt(c.ts, TZ[src], false)} 賣出，${c.pnl < 0 ? "虧" : "賺"} ${money(Math.abs(c.pnl))} U`;
      } else result += " → 還拿著";
      if (ai?.size_pct) result += `（AI 選上限的 ${Math.round(ai.size_pct)}%）`;
    } else if (f?.action === "close") result = `賣在 ${px(f.price)}，這筆${f.pnl < 0 ? "虧" : "賺"} ${money(Math.abs(f.pnl))} U`;
    else if (e.type === "missed") result = "漏了就是漏了，帳本不動";
    else if (e.action === "ask_ai") result = "等 GPT-6.3 回覆";
    else if (e.action === "no_decision") result = "照實記「沒有決策」，不補，帳本不動";
    else result = "沒下單，資金不變";
    return {verdict, vc, saw, gate, gc, result, aiMeta: aiMeta(ai), rc: f?.pnl != null ? (f.pnl < 0 ? "r" : "g") : m.closeFill ? (m.closeFill.pnl < 0 ? "r" : "g") : f ? "g" : "d"};
  }

  // Why GPT-6.3 gave no decision, in plain words.
  function aiFail(ai, e) {
    const t = `${ai?.kind || ""} ${ai?.error || ""} ${e.text || ""}`;
    return /quota|usage|額度/i.test(t) ? "額度用完" : /timeout|超時/i.test(t) ? "超時沒回" : /schema|json|格式/i.test(t) ? "回覆格式不對" : (e.plain?.g || "沒有正常回覆");
  }
  // "想了 42 秒 · 3,120 tokens" (only what the record has)
  function aiMeta(ai) {
    if (!ai) return "";
    const t = ai.tokens, n = typeof t === "number" ? t : t ? (t.total_tokens ?? ((t.input_tokens || 0) + (t.output_tokens || 0))) : null;
    return [ai.duration_s != null ? `GPT-6.3 想了 ${Math.round(ai.duration_s)} 秒` : "", n ? `${Math.round(n).toLocaleString("en-US")} tokens` : ""].filter(Boolean).join(" · ");
  }

  // Moments worth stopping on: trades, blocks, missed runs, every answer (or non-answer) from the AI.
  const isKey = m => m.fill || m.e.type === "missed" || m.plain?.k === "block" || m.e.action === "close"
    || m.e.action === "no_decision" || !!m.e.ai?.decision;

  // Rule indicators (GPT-6.3 Astra's rules.json) in plain words: [label, unit].
  const IND = {
    price: ["價格", ""], ret_5m: ["5 分鐘漲跌", "%"], ret_15m: ["15 分鐘漲跌", "%"], ret_30m: ["30 分鐘漲跌", "%"],
    ret_60m: ["1 小時漲跌", "%"], ret_4h: ["4 小時漲跌", "%"], ret_24h: ["24 小時漲跌", "%"],
    ema_9: ["9 根均線", ""], ema_21: ["21 根均線", ""], ema_50: ["50 根均線", ""], ema_200: ["200 根均線", ""],
    px_vs_ema_21: ["價格比 21 根均線", "%"], px_vs_ema_50: ["價格比 50 根均線", "%"], px_vs_ema_200: ["價格比 200 根均線", "%"],
    px_vs_high_1h: ["離 1 小時高點", "%"], px_vs_high_4h: ["離 4 小時高點", "%"], px_vs_high_24h: ["離 24 小時高點", "%"],
    atr_pct_14: ["波動幅度", "%"], vwap_24h: ["24 小時平均成本", ""], px_vs_vwap_24h: ["價格比平均成本", "%"],
    rsi_14: ["RSI 熱度", ""], vol_ratio_30m: ["成交量倍數", " 倍"], range_pos_24h: ["在 24 小時區間的位置", ""],
    zscore_20: ["偏離平常的程度", ""], spread_bps: ["買賣價差", "%"], rs_vs_btc_4h: ["4 小時比 BTC 強", "%"],
    funding_rate: ["資金費率", "%"], oi_chg_24h: ["合約持倉 24 小時變化", "%"],
    btc_ret_60m: ["BTC 1 小時漲跌", "%"], btc_ret_4h: ["BTC 4 小時漲跌", "%"], btc_ret_24h: ["BTC 24 小時漲跌", "%"],
    btc_px_vs_ema_50: ["BTC 比 50 根均線", "%"], btc_px_vs_vwap_24h: ["BTC 比平均成本", "%"],
    fng: ["恐懼貪婪指數", ""], btc_dom_chg_1h: ["BTC 市佔 1 小時變化", ""], econ_event_min: ["離大數據公布", " 分鐘"],
  };
  const indName = i => IND[i]?.[0] || i;
  const OPZ = {">": "＞", ">=": "≥", "<": "＜", "<=": "≤"};
  const condText = c => c.plain || ("ref" in c ? `${indName(c.ind)}${{">": "高於", ">=": "不低於", "<": "低於", "<=": "不高於"}[c.op] || c.op}${/^[\dA-Za-z]/.test(indName(c.ref)) ? " " : ""}${indName(c.ref)}` : `${indName(c.ind)} ${OPZ[c.op] || c.op} ${c.ind === "spread_bps" ? +(c.value / 100).toFixed(3) : c.value}${IND[c.ind]?.[1] || ""}`);

  function curve(b) {
    const L = b.ledger;
    if (!L) return [];
    return (L.curve_marked || []).length > 1 ? L.curve_marked : L.curve || [];
  }

  // Where a trader stands in the race (race.json bots / resting, lineup.json active; see the engine's notes):
  // run = running, rest = resting, torest = rests from the next round, join = joins at the next round, next = next race, idle = no race
  function stateOf(S, b) {
    const r = S?.race, bench = /baseline/.test(b.id) || !!b.rules?.benchmark, act = S?.lineup?.[b.market || "crypto"]?.active;
    if (!r || !Array.isArray(r.bots)) return {k: "idle", label: "待命"};
    const newEng = Array.isArray(r.resting);   // a race run by the engine that reads lineup.json
    if (r.bots.includes(b.id)) {
      if ((r.resting || []).includes(b.id)) return {k: "rest", label: "休息中"};
      if (!bench && act && !act.includes(b.id) && r.status === "running") return {k: "torest", label: newEng ? "下一輪休息" : "下一場休息"};
      return {k: "run", label: r.status === "running" ? "比賽中" : "已結束"};
    }
    if (r.status === "running" && newEng && act?.includes(b.id)) return {k: "join", label: "下一輪加入"};
    if (act && !act.includes(b.id) && !bench) return {k: "off", label: "休息"};
    return {k: "next", label: "下一場上場"};
  }
  return {build, stateOf, nameOf, hasLedger, startOf, equity, isKey, curve, TZ, TZN, IND, indName, condText};
})();
