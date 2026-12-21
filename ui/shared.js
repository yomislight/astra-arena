// Shared helpers for the home page (index.html) and the trading panel (panel.html).
// Reads only /api/state and /api/source on this machine. Paper trading only.
"use strict";

// The site is one page (index.html). A screen opened on its own (network.html, live.html …)
// goes back into that page, scrolled to its own section. ?alone=1 keeps it alone (for recording).
(() => {
  const SCREENS = ["/open.html", "/pulse.html", "/entry.html", "/live.html", "/trade.html", "/deals.html", "/card.html", "/network.html", "/flow.html", "/hero.html", "/zoom.html", "/build.html"];
  const q = new URLSearchParams(location.search);
  if (window.top !== window || q.has("embed") || q.has("alone") || !SCREENS.includes(location.pathname)) return;
  location.replace("/#go=" + encodeURIComponent(location.pathname + location.search));
})();

const Arena = (() => {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));

  // Which race the race screens show: "" = the one in data/ now; else a finished one in data/archive/.
  // Kept in sessionStorage: the screens of the one-page site (same-origin iframes in one tab) share it and all follow one pick, and a new visit starts on the newest race.
  const RACE_KEY = "arenaRace";
  const raceSel = () => { try { localStorage.removeItem(RACE_KEY); return sessionStorage.getItem(RACE_KEY) || ""; } catch { return ""; } };   // per tab: an old pick never sticks across visits
  async function readState(opts = {}) {
    if (location.protocol === "file:") throw new Error("請用本機服務打開頁面");
    const id = opts.race ? raceSel() : "";
    let r = await fetch(id ? `/api/state?race=${encodeURIComponent(id)}` : "/api/state", {cache: "no-store"});
    if (id && r.status === 404) { try { sessionStorage.removeItem(RACE_KEY); } catch {} r = await fetch("/api/state", {cache: "no-store"}); }
    if (!r.ok) throw new Error("狀態讀取失敗");
    return r.json();
  }

  // "12/16 09:54" in Japan time
  const tpe = ts => new Date(ts).toLocaleString("zh-TW", {timeZone: "Asia/Tokyo", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false}).replace(/\s+/g, " ");
  const raceLen = r => {
    const ms = Date.parse(r.planned_ends_at || r.ends_at) - Date.parse(r.started_at);
    return !(ms > 0) ? "" : ms >= 3600e3 ? `${+(ms / 3600e3).toFixed(1)} 小時` : `${Math.round(ms / 60e3)} 分鐘`;
  };
  const raceLabel = r => [tpe(r.started_at), raceLen(r) + "賽",
    r.status === "running" ? "比賽中" : r.status === "finished" ? "已結束" : "待命",
    r.finished_early ? "提前結束" : "", r.corrections?.length ? "有更正" : ""].filter(Boolean).join(" · ");

  // The race picker: a <select> of every race (/api/races), newest first. onChange reloads the screen.
  let raceCss = false;
  async function raceBar(el, onChange) {
    if (!el) return;
    if (!raceCss) {
      raceCss = true;
      const st = document.createElement("style");
      st.textContent = `.racepick{display:inline-flex;align-items:center;gap:8px;font:500 12px ui-monospace,SFMono-Regular,Menlo,monospace;color:#a8957f;letter-spacing:.04em}
.racepick select{appearance:none;-webkit-appearance:none;background:transparent;color:#f5c26b;border:1px solid rgba(245,194,107,.45);border-radius:6px;padding:5px 26px 5px 10px;font:600 13px -apple-system,"PingFang TC",sans-serif;cursor:pointer;
background-image:linear-gradient(45deg,transparent 50%,#f5c26b 50%),linear-gradient(135deg,#f5c26b 50%,transparent 50%);background-position:calc(100% - 13px) 52%,calc(100% - 8px) 52%;background-size:5px 5px;background-repeat:no-repeat}
.racepick select option{background:#14100c;color:#eadbc8}
.racenote{margin:6px 0 0;font:500 13px/1.55 -apple-system,"PingFang TC",sans-serif;color:#c9b49a;position:relative;z-index:60;white-space:nowrap}.racenote:empty{display:none}.racenote b{color:#f5c26b;font-weight:600}.racenote .y{color:#ffc47a}
.racenote summary{cursor:pointer;list-style:none}.racenote summary::-webkit-details-marker{display:none}.racenote u{color:#f5c26b;text-decoration:none;border-bottom:1px solid rgba(245,194,107,.5)}
.racenote details>div{position:absolute;z-index:30;left:0;top:26px;width:min(980px,90vw);white-space:normal;background:#14100c;border:1px solid rgba(245,194,107,.35);border-radius:8px;padding:12px 16px;box-shadow:0 12px 40px rgba(0,0,0,.6)}
html.m .racenote{white-space:normal}html.m #racepick{display:block;width:100%;margin-top:8px}html.m .racepick{display:flex;width:100%;white-space:nowrap}html.m .racepick select{flex:1;min-width:0;font-size:12px;text-overflow:ellipsis}.hd p.racenote{overflow:visible!important;text-overflow:clip!important;max-width:none}`;
      document.head.appendChild(st);
    }
    let races = [];
    try { races = (await (await fetch("/api/races", {cache: "no-store"})).json()).races || []; } catch {}
    if (!races.length) { el.innerHTML = ""; return; }
    const sel = raceSel(), cur = races.find(r => !r.archived);
    el.innerHTML = `<label class="racepick">場次 <select>${races.map(r =>
      `<option value="${r.archived ? esc(r.id) : ""}"${(r.archived ? r.id : "") === sel ? " selected" : ""}>${esc(raceLabel(r))}${r.archived ? "" : "（目前）"}</option>`).join("")}</select></label>`;
    if (!cur && !sel) el.querySelector("select").value = races[0].id;
    el.querySelector("select").onchange = ev => { try { ev.target.value ? sessionStorage.setItem(RACE_KEY, ev.target.value) : sessionStorage.removeItem(RACE_KEY); } catch {} onChange(); };
    if (!el.dataset.sync) {
      el.dataset.sync = 1;
      addEventListener("storage", ev => { if (ev.key === RACE_KEY) { raceBar(el, onChange); onChange(); } });
      // a new race starts, or one ends, while the page stays open: refresh the list (and the screen, if it shows "current")
      let sig = races.map(r => r.id + r.status).join();
      setInterval(async () => {
        try {
          const now = (await (await fetch("/api/races", {cache: "no-store"})).json()).races || [];
          const s2 = now.map(r => r.id + r.status).join();
          const fresh = now.find(r => !r.archived && r.status === "running" && !sig.includes(r.id + "running"));
          if (fresh) try { sessionStorage.removeItem(RACE_KEY); } catch {}   // a new race started: show it
          if (s2 !== sig) { sig = s2; await raceBar(el, onChange); if (!raceSel()) onChange(); }
        } catch {}
      }, 15000);
    }
  }

  // One line under the title for a finished race: when it ended, and anything that was not normal.
  function raceNote(S) {
    const r = S?.race;
    if (!r || r.status !== "finished") return "";
    const nm = id => { const b = (S.bots || []).find(x => x.id === id); return esc(b?.name_hant || b?.name || id); };
    const bits = [`<b>已結束</b>　${esc(tpe(r.started_at))} 開跑 → ${esc(tpe(r.finished_at || r.ends_at))} 收盤（日本時間）`];
    if (r.finished_early) bits.push(`<span class="y">提前結束</span>：${esc(r.early_note || "")}`);
    if (r.finished_late_min) bits.push(`<span class="y">晚收盤 ${r.finished_late_min} 分鐘</span>：電腦斷網，結算延後`);
    (r.unsettled || []).forEach(u => bits.push(`<span class="y">未結算</span>：${nm(u.bot)} 的 ${esc(u.symbol)} 收盤時抓不到價格，用 ${esc(tpe(u.mark_at))} 最後一次抓到的價格估值`));
    (r.corrections || []).forEach(c => bits.push(`<span class="y">事後更正</span>：${nm(c.bot)} ${money(c.was)} → ${money(c.now)}（${esc(String(c.why || "").replace(/^事後更正（[^）]*）：/, ""))}）`));
    if (S.risk?.as_of_race) bits.push(`這場的風控：一筆最多用本金 ${S.risk.max_position_pct}% · 單筆最多虧 ${S.risk.max_loss_per_trade_usdt} U · 一天最多虧 ${S.risk.max_daily_loss_usdt} U`);
    // one line on the screen; the whole story opens under 「詳情」
    const tags = [r.finished_early && "提前結束", r.finished_late_min && `晚收盤 ${r.finished_late_min} 分鐘`,
      (r.unsettled || []).length && `${r.unsettled.length} 筆未結算`, (r.corrections || []).length && `${r.corrections.length} 筆事後更正`].filter(Boolean);
    const head = `<b>已結束</b>　${esc(tpe(r.started_at))} → ${esc(tpe(r.finished_at || r.ends_at))}（日本時間）${tags.map(t => `　<span class="y">${t}</span>`).join("")}`;
    return bits.length > 1 ? `<details><summary>${head}　<u>詳情</u></summary><div>${bits.slice(1).join("<br>")}</div></details>` : head;
  }

  // "09-30 11:00" in the given time zone.
  function fmt(ts, tz = "America/New_York", withDate = true) {
    if (!ts) return "—";
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: tz, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(new Date(ts)).map(p => [p.type, p.value]));
    const hm = `${parts.hour === "24" ? "00" : parts.hour}:${parts.minute}`;
    return withDate ? `${parts.month}-${parts.day} ${hm}` : hm;
  }

  const money = (v, d = 2) => Number(v).toLocaleString("en-US", {minimumFractionDigits: d, maximumFractionDigits: d});
  const signed = (v, d = 2) => (v > 0 ? "+" : v < 0 ? "−" : "±") + money(Math.abs(v), d);

  // Equity of a ledger at time t, from realized P&L of closed fills (all real records).
  // "Now" for a live race includes open positions marked at the bid (equity_marked).
  function equityAt(ledger, t) {
    if (!ledger) return null;
    if (!t && ledger.equity_marked != null) return ledger.equity_marked;
    let eq = ledger.start_equity ?? 10000;
    for (const f of ledger.fills || []) if (f.pnl != null && (!t || f.ts <= t)) eq += f.pnl;
    return eq;
  }

  // Which factors a decision text mentions. Keyword match only.
  function recognize(text, factors) {
    const hits = [];
    if (!text) return hits;
    for (const f of factors || []) {
      if ((f.keywords || []).some(k => text.includes(k))) hits.push(f.id);
    }
    return hits;
  }

  // Pair open/close fills into round trips.
  function trades(ledger) {
    const out = [], open = {};
    for (const f of ledger?.fills || []) {
      if (f.action === "open_long") open[f.symbol] = f;
      else if (open[f.symbol]) { out.push({open: open[f.symbol], close: f}); delete open[f.symbol]; }
    }
    for (const s in open) out.push({open: open[s], close: null});
    return out;
  }

  // ✓ source links open the original record through /api/source.
  function refAttrs(ref) {
    if (!ref?.file) return "";
    return `data-file="${encodeURIComponent(ref.file)}" data-key="${encodeURIComponent(ref.key || "")}"`;
  }

  function installSourceModal(labels) {
    const L = Object.assign({title: "SOURCE · 原始紀錄", loading: "讀取中…", empty: "紀錄為空", fail: "無法讀取原始紀錄，請檢查本機服務。", close: "關閉"}, labels);
    const modal = document.createElement("div");
    modal.id = "modal"; modal.hidden = true;
    modal.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-head"><span id="modal-title">${esc(L.title)}</span><button id="modal-close" aria-label="${esc(L.close)}">✕</button></div>
      <div id="modal-file"></div><div id="modal-body"></div></div>`;
    (document.getElementById("stage") || document.body).appendChild(modal);
    const $ = s => modal.querySelector(s);
    let req, back;
    function open(title, html) {
      $("#modal-title").textContent = title;
      $("#modal-file").textContent = "";
      $("#modal-body").innerHTML = html;
      modal.hidden = false; $("#modal-close").focus();
    }
    function close() { req?.abort(); modal.hidden = true; back?.focus?.({preventScroll: true}); }
    document.addEventListener("click", async ev => {
      const el = ev.target.closest(".ref[data-file]");
      if (!el) return;
      ev.preventDefault();
      back = el;
      const file = decodeURIComponent(el.dataset.file), key = decodeURIComponent(el.dataset.key || "");
      $("#modal-title").textContent = L.title;
      $("#modal-file").textContent = file + (key ? "  →  " + key : "");
      const pre = document.createElement("pre"); pre.textContent = L.loading;
      $("#modal-body").replaceChildren(pre);
      modal.hidden = false; $("#modal-close").focus();
      req?.abort(); const r = req = new AbortController();
      try {
        const res = await fetch(`/api/source?file=${encodeURIComponent(file)}&key=${encodeURIComponent(key)}`, {signal: r.signal});
        const j = await res.json();
        if (!r.signal.aborted) pre.textContent = j.content ?? j.error ?? L.empty;
      } catch {
        if (!r.signal.aborted) pre.textContent = L.fail;
      }
    });
    $("#modal-close").onclick = close;
    modal.onclick = ev => { if (ev.target === modal) close(); };
    document.addEventListener("keydown", ev => { if (!modal.hidden && ev.key === "Escape") close(); });
    return {open, close, get isOpen() { return !modal.hidden; }};
  }

  // Keep the fixed 1920×1080 design and scale it to the window.
  // Phones (and any window under 820px): no scaling; the screen flows down the page (mobile.css + each screen's html.m rules).
  const MOBILE_W = 820;
  // a width media query follows the phone's own width (viewport meta), even while the 1920 stage, not yet unscaled,
  // has made the page wider (innerWidth then reads ~1560 on a phone opening a screen on its own)
  const isMobile = () => matchMedia(`(max-width:${MOBILE_W}px)`).matches;
  let mcss = null, hTimer = 0;
  function postHeight() {   // inside the one-page site, tell it how tall this screen is, so the frame grows to fit
    if (!EMBED || !document.documentElement.classList.contains("m")) return;
    cancelAnimationFrame(hTimer);
    hTimer = requestAnimationFrame(() => parent.postMessage({arenaH: Math.ceil(document.getElementById("stage")?.getBoundingClientRect().height || document.documentElement.scrollHeight)}, location.origin));
  }
  function mobileMode() {
    const m = isMobile();
    document.documentElement.classList.toggle("m", m);
    if (m && !mcss) { mcss = document.createElement("link"); mcss.rel = "stylesheet"; mcss.href = "mobile.css"; document.head.append(mcss); mcss.onload = postHeight; }
    return m;
  }
  if (window.ResizeObserver) addEventListener("DOMContentLoaded", () => { const s = document.getElementById("stage"); if (s) new ResizeObserver(postHeight).observe(s); });
  function fitStage() {
    const stage = document.getElementById("stage");
    // Inside the one-page site the screen's own menu is hidden: cut that empty band off the top,
    // so the title sits at the top of its section (index.html sizes the section to match).
    const cut = document.documentElement.classList.contains("embed") ? 48 : 0, h = 1080 - cut;
    const fit = () => {
      if (mobileMode()) { stage.style.transform = "none"; postHeight(); return; }
      const k = Math.min(innerWidth / 1920, innerHeight / h);
      // A screen whose title row sits at data-align-top (stage px) puts that row 24px down the window inside the site,
      // level with the sidebar logo (design note); the rest stays centred.
      const at = cut && stage.dataset.alignTop != null ? +stage.dataset.alignTop : null;
      let y = (innerHeight - h * k) / 2 - cut * k;
      if (at != null) {
        // the title's middle sits on the middle of the sidebar logo's text (same-origin parent; 40px if it cannot be read)
        let mid = 40;
        try { const rg = parent.document.createRange(); rg.selectNodeContents(parent.document.querySelector("#top .logo")); const q = rg.getBoundingClientRect(); if (q.height) mid = q.top + q.height / 2; } catch {}
        const h1 = stage.querySelector(".hd h1"), sr = stage.getBoundingClientRect(), kc = sr.width / 1920 || 1;
        const hm = h1 ? (h1.getBoundingClientRect().top - sr.top + h1.getBoundingClientRect().height / 2) / kc : at + 28;
        y = mid - hm * k;
      }
      stage.style.transform = `translate(${(innerWidth - 1920 * k) / 2}px,${y}px) scale(${k})`;
    };
    addEventListener("resize", fit); fit();
  }

  // Prices from 0.5 (XRP) to 90,000 (BTC): keep about five significant digits.
  // prices: 2 decimals from 100 up, 3 from 1 up; under 1 (DOGE 0.04441, ADA 0.1203) 4 significant digits, never rounded to 0.04
  const px = v => v == null ? "—" : Math.abs(v) < 1 && v !== 0 ? Number(v).toLocaleString("en-US", {minimumSignificantDigits: 4, maximumSignificantDigits: 4})
    : Number(v).toLocaleString("en-US", {minimumFractionDigits: v >= 100 ? 2 : 3, maximumFractionDigits: v >= 100 ? 2 : 3});
  // Inside the one-page site (index.html) every screen runs in a frame with ?embed=1:
  // its own menu is hidden, and a link to another screen asks the page to scroll there instead.
  const EMBED = new URLSearchParams(location.search).has("embed") && parent !== window;
  if (EMBED) {
    document.documentElement.classList.add("embed");
    document.addEventListener("click", ev => {
      const a = ev.target.closest && ev.target.closest("a[href^='/']");
      if (!a || a.hasAttribute("data-nogo") || ev.defaultPrevented || ev.metaKey || ev.ctrlKey) return;   // data-nogo: the screen routes it itself
      ev.preventDefault();
      parent.postMessage({arenaGo: a.getAttribute("href")}, location.origin);
    }, true);
  }
  // The engine's demo note (bot.json demo_tuning.why), word for word; its opening "示範設定（…）：" is set in bold.
  function demoNote(why) {
    const t = String(why || ""), m = t.match(/^(示範[^：:]*[：:])/);
    return m ? `<b>${esc(m[1])}</b>${esc(t.slice(m[1].length))}` : `<b>示範設定：</b>${esc(t)}`;
  }
  return {esc, readState, raceSel, raceBar, raceNote, raceLabel, demoNote, fmt, money, signed, equityAt, recognize, trades, refAttrs, installSourceModal, fitStage, px, EMBED, isMobile, postHeight};
})();
