// Accounts on the page: sign in by email, "my traders", and running a trader from your own Hermes.
// One overlay for the whole site: a screen inside the one-page site (an iframe) hands the call to the top page,
// so the sheet covers the window, not one section. Server side: tools/accounts.py + /api/me… in tools/serve.py.
// Paper only: nothing here can place a real order; the key only lets Hermes send and manage your own Demo traders.
(() => {
"use strict";
let top = null;
try { if (window.parent !== window && window.parent.Me && window.parent.location.origin === location.origin) top = window.parent.Me; } catch {}
if (top) { window.Me = top; return; }

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const post = (u, body) => fetch(u, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body || {})})
  .then(async r => ({ok: r.ok, status: r.status, j: await r.json().catch(() => ({}))}));

const css = `
#me-ov{position:fixed;inset:0;z-index:9000;display:grid;place-items:center;background:rgba(4,3,2,.72);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);opacity:0;transition:opacity .2s}
#me-ov.on{opacity:1}
#me-ov .sh{position:relative;width:min(620px,92vw);max-height:88vh;overflow:auto;padding:30px 34px 28px;background:#0b0806 linear-gradient(rgba(255,169,92,.035) 1px,transparent 1px) 0 0/22px 22px,#0b0806;border:1px solid #3a2d22;border-radius:6px;color:#efe3d3;font:400 15px/1.65 -apple-system,"PingFang TC","SF Pro Text",sans-serif;box-shadow:0 30px 80px rgba(0,0,0,.6);transform:translateY(10px);transition:transform .25s}
#me-ov.on .sh{transform:none}
#me-ov .sh:focus{outline:none}
#me-ov .sh::before,#me-ov .sh::after{content:"";position:absolute;width:14px;height:14px;border:2px solid #ffa95c;pointer-events:none}
#me-ov .sh::before{left:-1px;top:-1px;border-right:0;border-bottom:0}
#me-ov .sh::after{right:-1px;bottom:-1px;border-left:0;border-top:0}
#me-ov .x{position:absolute;right:14px;top:12px;width:34px;height:34px;border:0;background:none;color:#8a7c6d;font-size:22px;cursor:pointer}
#me-ov .x:hover{color:#ffc47a}
#me-ov .ey{font:600 12px "SF Mono",ui-monospace,monospace;letter-spacing:.16em;color:#ffa95c}
#me-ov h2{margin:6px 0 8px;font:700 28px/1.25 -apple-system,"PingFang TC",sans-serif;color:#f6ecdf}
#me-ov p{margin:0 0 14px;color:#b9a994}
#me-ov .d{color:#7d7064;font-size:13px}
#me-ov input{width:100%;box-sizing:border-box;height:52px;padding:0 16px;border:1px solid #3a2d22;border-radius:4px;background:#120d0a;color:#f6ecdf;font:500 18px -apple-system,sans-serif;outline:none}
#me-ov input:focus{border-color:#ffc47a}
#me-ov .b{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:50px;padding:0 22px;border:1px solid #ffc47a;border-radius:4px;background:#ffc47a;color:#1a0e05;font:700 17px -apple-system,"PingFang TC",sans-serif;cursor:pointer}
#me-ov .b.g{background:none;color:#ffc47a}
#me-ov .eq .b + .b{margin-left:8px}
#me-ov .b.s{height:36px;padding:0 14px;font-size:14px}
#me-ov .b:disabled{opacity:.45;cursor:default}
#me-ov .b:not(:disabled):hover{filter:brightness(1.08)}
#me-ov .row{display:flex;gap:10px;margin-top:12px}
#me-ov .msg{margin-top:12px;min-height:22px;font-size:14px;color:#8fe3b4}
#me-ov .msg.err{color:#ff8a8f}
#me-ov .msg a,#me-ov p a{color:#ffc47a}
#me-ov .who{display:flex;justify-content:space-between;align-items:center;padding:10px 0 14px;border-bottom:1px solid #2a201a;margin-bottom:6px;color:#b9a994;font-size:14px}
#me-ov .who button{background:none;border:0;color:#8a7c6d;cursor:pointer;font:inherit;text-decoration:underline}
#me-ov ul{list-style:none;margin:0;padding:0}
#me-ov li.t{display:grid;grid-template-columns:12px 1fr auto;gap:12px;align-items:center;padding:14px 0;border-bottom:1px dashed #2a201a}
#me-ov li.t i{width:10px;height:10px;border-radius:50%;background:var(--c,#c9b49a)}
#me-ov li.t b{display:block;font:600 17px -apple-system,"PingFang TC",sans-serif;color:#f6ecdf}
#me-ov li.t small{display:block;font-size:13px;color:#8a7c6d}
#me-ov li.t small.r{color:#ff8a8f}
#me-ov li.t .eq{font:600 15px "SF Mono",ui-monospace,monospace;color:#efe3d3;text-align:right}
#me-ov li.t .eq em{display:block;font-style:normal;font-size:12px}
#me-ov .up{color:#8fe3b4}#me-ov .dn{color:#ff5f6d}
#me-ov .st{margin:18px 0 0;padding:16px 0 0;border-top:1px solid #2a201a}
#me-ov .st h3{margin:0 0 6px;font:600 16px -apple-system,"PingFang TC",sans-serif;color:#f6ecdf}
#me-ov .st h3 span{display:inline-block;width:24px;height:24px;margin-right:8px;border:1px solid #ffa95c;border-radius:50%;text-align:center;line-height:22px;font:600 12px "SF Mono",monospace;color:#ffa95c}
#me-ov .st.ok h3 span{background:#ffa95c;color:#1a0e05}
#me-ov pre{position:relative;margin:8px 0 0;padding:14px 16px;padding-right:80px;border:1px solid #2a201a;border-radius:4px;background:#070504;color:#ffc47a;font:500 13px/1.6 "SF Mono",ui-monospace,monospace;white-space:pre-wrap;word-break:break-all}
#me-ov pre button{position:absolute;right:8px;top:8px;height:28px;padding:0 10px;border:1px solid #3a2d22;border-radius:3px;background:#120d0a;color:#b9a994;font:500 12px -apple-system,sans-serif;cursor:pointer}
#me-ov pre button:hover{color:#ffc47a;border-color:#ffc47a}
#me-ov .keys{margin-top:8px;font:500 13px "SF Mono",monospace;color:#8a7c6d}
#me-ov .keys button{margin-left:8px;background:none;border:0;color:#8a7c6d;text-decoration:underline;cursor:pointer;font:inherit}
#me-ov .safe{margin-top:18px;font-size:13px;color:#ffc47a}
#me-ov select{width:100%;box-sizing:border-box;height:52px;padding:0 14px;border:1px solid #3a2d22;border-radius:4px;background:#120d0a;color:#f6ecdf;font:500 17px -apple-system,sans-serif;outline:none}
#me-ov select:focus{border-color:#ffc47a}#me-ov .akf{display:grid;gap:10px;margin-top:10px}
#me-ov .akon{margin-top:8px;padding:12px 14px;border:1px solid #3a2d22;border-radius:4px;background:#0c0806;color:#f6ecdf;font-size:15px}
#me-ov .akon small{display:block;margin-top:4px;color:#8a7c6d;font:500 13px "SF Mono",ui-monospace,monospace}#me-ov .akon small.r{color:#ff8a8f}
#me-ov .st .d{font-size:13px;color:#8a7c6d;line-height:1.6;margin:8px 0 0}
#me-ov .gbox{margin:14px 0 6px}#me-ov .gbox .or{margin-top:14px;font-size:13px;color:#8a7c6d}
`;

let me = null, meAt = 0, gcid = null, mailOk = true;   // gcid: the public Google client id, when the site has one
async function state(fresh) {
  if (!fresh && me !== null && Date.now() - meAt < 8000) return me || null;
  const r = await fetch("/api/me", {cache: "no-store"}).catch(() => null);
  const j = r && r.ok ? await r.json().catch(() => null) : null;
  me = j?.signed_in ? j : false; meAt = Date.now();
  if (j && !j.signed_in) { gcid = j.google || null; mailOk = j.mail !== false; }
  bar();
  return me || null;
}

// ---------- the sheet ----------
let ov = null;
function sheet(html) {
  if (!document.getElementById("me-css")) { const s = document.createElement("style"); s.id = "me-css"; s.textContent = css; document.head.append(s); }
  if (!ov) {
    ov = document.createElement("div"); ov.id = "me-ov";
    ov.addEventListener("click", ev => { if (ev.target === ov || ev.target.closest(".x")) close(); });
    addEventListener("keydown", ev => { if (ev.key === "Escape" && ov?.isConnected) close(); });
  }
  ov.innerHTML = `<div class="sh" role="dialog" aria-modal="true" tabindex="-1"><button class="x" aria-label="關閉">×</button>${html}</div>`;
  if (!ov.isConnected) { document.body.append(ov); requestAnimationFrame(() => ov.classList.add("on")); }
  // opened from a screen inside the site (an iframe): take the focus up here, or Esc would go to that screen
  ov.querySelector(".sh").focus({preventScroll: true});
  ov.querySelectorAll("pre button").forEach(b => b.onclick = () => {
    navigator.clipboard?.writeText(b.parentElement.dataset.copy || b.parentElement.firstChild.textContent).then(() => { b.textContent = "複製了"; setTimeout(() => b.textContent = "複製", 1400); });
  });
  return ov.querySelector(".sh");
}
function close() { ov?.classList.remove("on"); setTimeout(() => ov?.remove(), 200); }
const copyBlock = (text, shown) => (text = window.I18N ? text.split("\n").map(I18N.tr).join("\n") : text) && `<pre data-copy="${esc(text)}">${esc(shown ?? text)}<button type="button">複製</button></pre>`;

// ---------- 1. sign in ----------
// after signing in: a function (Google, same page) or a name ("hermes" / "mine", also after the email link)
function after(then) {
  if (typeof then === "function") return then();
  return then === "hermes" ? hermes() : mine();
}
// Google Identity Services: free, needs only the public client id; the server checks the token with Google
function loadGsi() {
  if (window.google?.accounts?.id) return Promise.resolve();
  return new Promise((ok, no) => {
    const sc = Object.assign(document.createElement("script"), {src: "https://accounts.google.com/gsi/client", async: true});
    sc.onload = ok; sc.onerror = no; document.head.append(sc);
  });
}
async function login(reason, then) {
  if (gcid === null && me === null) await state(true).catch(() => null);
  const sh = sheet(`<div class="ey">SIGN IN · 不用密碼</div><h2>${gcid ? "註冊 / 登入" : "用 Email 登入"}</h2>
    <p>${esc(reason || "我們寄一個登入連結到你的信箱，點了就登入。你送上場的交易員會記在你名下，之後在哪台電腦都看得到。")}</p>
    ${gcid ? `<div class="gbox"><div id="g-btn" style="min-height:44px"></div>${mailOk ? `<div class="or">或用 Email 收登入連結</div>` : ""}</div>` : ""}
    <form${gcid && !mailOk ? " hidden" : ""}><input type="email" name="e" placeholder="you@example.com" autocomplete="email" required>
    <div class="row"><button class="b" type="submit">寄登入連結</button></div></form><div class="msg"></div>
    <div class="safe">只用 Demo 資金，不接真錢、不下真單。Email 只拿來登入。</div>`);
  const f = sh.querySelector("form"), m = sh.querySelector(".msg");
  if (typeof then === "string") localStorage.setItem("arena.after", then);   // the mail's link may open in a new tab
  if (gcid) loadGsi().then(() => {
    google.accounts.id.initialize({client_id: gcid, callback: async res => {
      m.className = "msg"; m.textContent = "登入中…";
      const r = await post("/api/auth/google", {credential: res.credential}).catch(() => ({ok: false, j: {error: "連不到伺服器"}}));
      if (!r.ok) { m.className = "msg err"; m.textContent = r.j.error || "Google 登入沒有成功"; return; }
      localStorage.removeItem("arena.after");
      await state(true); close(); setTimeout(() => after(then), 220);
    }});
    const box = sh.querySelector("#g-btn");
    if (box) google.accounts.id.renderButton(box, {theme: "filled_black", size: "large", text: "continue_with", shape: "rectangular", locale: "zh_TW", width: 320});
  }).catch(() => { const g = sh.querySelector(".gbox"); if (g) g.innerHTML = `<p class="d">Google 登入載入不了，先用 Email。</p>`; });
  setTimeout(() => f.e.focus(), 60);
  f.onsubmit = async ev => {
    ev.preventDefault();
    const btn = f.querySelector("button"); btn.disabled = true; m.className = "msg"; m.textContent = "寄送中…";
    const r = await post("/api/auth/request", {email: f.e.value}).catch(() => ({ok: false, j: {error: "連不到伺服器"}}));
    btn.disabled = false;
    if (!r.ok) { m.className = "msg err"; m.textContent = r.j.error || "沒寄出去"; return; }
    if (r.j.mailed) m.innerHTML = "信寄出了。去信箱點「登入 ASTRA ARENA」那封信的連結，15 分鐘內有效。";
    else if (r.j.dev_link) m.innerHTML = `這台電腦還沒接寄信服務，信先存在伺服器上。測試用：<a href="${esc(r.j.dev_link)}" target="_top">直接點這裡登入 →</a>`;
    else m.innerHTML = "這台伺服器還沒接寄信服務，登入信沒有寄出。請管理員設定寄信。";
  };
}

// ---------- 2. my traders ----------
const STATE = {waiting: "已送出 · 下一輪就會檢查", in: "比賽中", rest: "休息中", rejected: "沒上場", off: "這場沒上 · 下一場上場"};
async function mine(opt = {}) {
  const u = await state(true);
  if (!u) return login("登入後就看得到你送上場的交易員和它們的成績。", "mine");
  const S = await fetch("/api/state", {cache: "no-store"}).then(r => r.json()).catch(() => ({}));
  const resting = new Set(S.race?.resting || []), inRace = new Set(S.race?.bots || []);
  const rows = u.traders.map(t => {
    const b = (S.bots || []).find(x => x.id === t.id), eq = b?.ledger?.equity_marked ?? b?.ledger?.equity;
    let k = t.state;
    if (k === "in") k = resting.has(t.id) ? "rest" : inRace.size && !inRace.has(t.id) ? "off" : "in";
    const pnl = eq != null ? eq - (b?.ledger?.start_equity ?? 10000) : null;
    const herm = eq != null ? `<button class="b g s" data-herm="${esc(t.id)}" data-nm="${esc(t.name || t.id)}">在 Hermes 啟動</button>` : "";
    const act = k === "in" ? `<button class="b g s" data-rest="${esc(t.id)}" data-v="1">卸下來（休息）</button>` : k === "rest" ? `<button class="b g s" data-rest="${esc(t.id)}" data-v="0">放回場上</button>` : "";
    return `<li class="t" style="--c:${esc(t.color || "#c9b49a")}"><i></i><div><b>${esc(t.name || t.id)}</b>
      <small class="${k === "rejected" ? "r" : ""}">${esc(STATE[k] || k)}${k === "rejected" && t.errors?.length ? "：" + esc(t.errors.join("；")) : ""}</small></div>
      <div class="eq">${eq != null ? `${eq.toLocaleString("en-US", {maximumFractionDigits: 2})} U<em class="${pnl >= 0 ? "up" : "dn"}">${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)}</em>` : ""}${act}${herm}</div></li>`;
  }).join("");
  const sh = sheet(`<div class="ey">MY TRADERS</div><h2>我的交易員</h2>
    <div class="who"><span>${esc(u.email)}</span><button data-out>登出</button></div>
    ${rows ? `<ul>${rows}</ul>` : `<p>還沒有交易員。送一個上場，它就會出現在這裡。</p>`}
    <p class="d" style="margin-top:12px">先在比賽場跑出成績（Demo 資金）。跑完覺得這個策略好，交易員旁邊會出現「在 Hermes 啟動」。</p>
    <div class="row" style="margin-top:14px"><button class="b" data-go="build">${rows ? "再配一個" : "去配一個"}</button></div><div class="msg"></div>
    ${akBox(u)}
    <div class="safe">模擬交易 · 不構成投資建議。休息從下一輪（約 ${Math.max(1, Math.round((S.race?.interval_s || 60) / 60))} 分鐘內）開始，帳本留著，休息的時間不補。</div>`);
  const m = sh.querySelector(".msg");
  if (opt.ak) setTimeout(() => sh.querySelector("#ak")?.scrollIntoView({behavior: "smooth", block: "start"}), 150);
  sh.onclick = async ev => {
    const t = ev.target;
    if (t.dataset.ak) return akClick(t, sh, u);
    if (t.dataset.out !== undefined) { await post("/api/auth/logout"); me = false; bar(); close(); return; }
    if (t.dataset.go === "hermes") return hermes();
    if (t.dataset.herm) return hermes({ask: `用 astra-arena 技能，幫我盯著我的交易員「${t.dataset.nm}」的成績；覺得哪裡可以改，就照它的設定改一版、取個新名字再送上場（只用 Demo 資金）。`});
    if (t.dataset.go === "build") { close(); const top = window.top; try { if (top.location.pathname === "/" && top.document.getElementById("build")) { top.document.getElementById("build").scrollIntoView({behavior: "smooth"}); return; } } catch (e) {} location.href = "/#build"; return; }
    if (t.dataset.rest) {
      t.disabled = true;
      const r = await post("/api/me/rest", {id: t.dataset.rest, rest: t.dataset.v === "1"});
      if (!r.ok) { t.disabled = false; m.className = "msg err"; m.textContent = r.j.error || "沒改成"; return; }
      m.className = "msg"; m.textContent = t.dataset.v === "1" ? "好，下一輪起休息。" : "好，下一輪起回來上場。";
      t.textContent = "已排好";
    }
  };
}

// ---------- your own AI key (2026-12-17, design note) ----------
// A web trader that asks AI asks ITS OWNER's model with the owner's key; never the site's. Server: /api/me/aikey
// (tools/byok.py keeps the key in the macOS keychain; the page only ever sees the last 4 characters).
let akKey = "";   // held only between "check" and "save", then dropped
function akBox(u) {
  if (!u.ai_providers) return "";   // the server does not offer own keys yet
  const a = u.aikey, P = u.ai_providers || [];
  const when = t => t ? new Date(t).toLocaleString("zh-TW", {month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"}) : "";
  const body = a ? `<div class="akon">${esc(a.provider_name)} · <b>${esc(a.model)}</b>
      <small>key 尾碼 •••• ${esc(a.last4)} · ${when(a.saved_at)} 存的${a.last_used_at ? ` · 上次用 ${when(a.last_used_at)}（共 ${a.calls || 0} 次）` : " · 還沒用過"}</small>
      ${a.last_error ? `<small class="r">上次出錯：${esc(a.last_error)}</small>` : ""}</div>
      <div class="row"><button class="b g s" data-ak="change">換一把 / 換模型</button><button class="b g s" data-ak="del">刪掉</button></div>`
    : akForm(P);
  return `<div class="st ${a ? "ok" : ""}" id="ak"><h3><span>AI</span>你自己的大模型 API key</h3>${body}
    <p class="d">交易員選了「問 AI」，比賽時就用這把 key 問你選的模型（每個交易員每天最多問 6 次、至少隔 15 分鐘）。網站不會用站長的 AI 額度，也不會把你的 key 給別人用。</p>
    <p class="d">key 加密存在伺服器的系統鑰匙圈，網頁上只看得到最後 4 碼，隨時可以刪。建議開一把專用的 key，並在服務商那邊設好花費上限。</p><div class="msg" id="ak-msg"></div></div>`;
}
function akForm(P) {
  return `<div class="akf"><select id="ak-p">${P.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select>
    <input id="ak-k" type="password" autocomplete="off" spellcheck="false" placeholder="貼上你的 API key">
    <div id="ak-m"></div><div class="row" style="margin-top:0"><button class="b s" data-ak="check">檢查這把 key</button></div></div>`;
}
const AK_PICK = /^(gpt-4o-mini|gpt-4\.1-mini|gpt-5-mini|claude-.*haiku|gemini-.*flash|deepseek-chat)/;
async function akClick(t, sh, u) {
  const msg = sh.querySelector("#ak-msg"), say = (x, err) => { msg.className = "msg" + (err ? " err" : ""); msg.textContent = x; };
  const box = sh.querySelector("#ak");
  if (t.dataset.ak === "change") { box.querySelector(".akon").outerHTML = akForm(u.ai_providers || []); t.parentElement.remove(); return; }
  if (t.dataset.ak === "del") {
    if (!confirm("刪掉你存的 API key？\n刪了之後，你的交易員就不再問 AI（沒有 AI 確認就不買）。")) return;
    t.disabled = true; const r = await post("/api/me/aikey/delete");
    if (!r.ok) { t.disabled = false; return say(r.j.error || "沒刪成", true); }
    return mine({ak: true});
  }
  const pSel = sh.querySelector("#ak-p"), prov = pSel?.value, inp = sh.querySelector("#ak-k");
  if (t.dataset.ak === "check") {
    akKey = (inp?.value || "").trim();
    if (!akKey) return say("先貼上 key", true);
    t.disabled = true; say("檢查中…（只列出這把 key 能用的模型，不花錢）");
    const r = await post("/api/me/aikey", {provider: prov, key: akKey});
    t.disabled = false;
    if (!r.ok) { akKey = ""; return say(r.j.error || "檢查失敗", true); }
    const ms = r.j.models || [], def = ms.find(x => AK_PICK.test(x)) || ms[0];
    sh.querySelector("#ak-m").innerHTML = `<select id="ak-model">${ms.map(x => `<option${x === def ? " selected" : ""}>${esc(x)}</option>`).join("")}</select>`;
    inp.value = ""; inp.placeholder = "key 檢查過了（欄位已清空）"; inp.disabled = true; pSel.disabled = true;
    t.textContent = "存好"; t.dataset.ak = "save";
    return say(`這把 key 可以用，看得到 ${ms.length} 個模型。選一個（便宜、快的就夠了），按「存好」。`);
  }
  if (t.dataset.ak === "save") {
    const model = sh.querySelector("#ak-model")?.value;
    t.disabled = true; say("存的時候會再檢查一次…");
    const r = await post("/api/me/aikey", {provider: prov, key: akKey, model});
    akKey = "";
    if (!r.ok) {
      t.disabled = false; t.textContent = "檢查這把 key"; t.dataset.ak = "check"; inp.disabled = false; inp.placeholder = "貼上你的 API key"; pSel.disabled = false;
      sh.querySelector("#ak-m").innerHTML = ""; return say(r.j.error || "沒存成", true);
    }
    me = null; return mine({ak: true});
  }
}
// ---------- 3. run it from your own Hermes ----------
// ask = what to say to Hermes; card = a short line naming the card it starts from
async function hermes(opt = {}) {
  if (opt.ask) sessionStorage.setItem("arena.hermesAsk", opt.ask);
  const ask = opt.ask || sessionStorage.getItem("arena.hermesAsk") || "用 astra-arena 技能，看看我的交易員現在的成績。";
  const u = await state(true);
  const site = u?.site || location.origin, local = /^https?:\/\/(127\.0\.0\.1|localhost)/.test(site);
  const fresh = opt.key;
  const keys = u?.keys || [];
  const install = `hermes skills install ${site}/hermes/SKILL.md`;
  const setKey = `hermes config set ASTRA_ARENA_KEY ${fresh?.key || "<你的金鑰>"}`;
  const sh = sheet(`<div class="ey">HERMES · 用你自己的 AI 助手</div><h2>在 Hermes 啟動你的交易員</h2>
    <p>先在比賽場跑出成績、覺得這個策略好，再交給 Hermes：它會幫你盯成績，照你的意思改一版、取新名字再送上場比。一樣只用 Demo 資金，不下真單。</p>
    <div class="st ${u ? "ok" : ""}"><h3><span>1</span>登入</h3>${u ? `<p class="d">已登入：${esc(u.email)}</p>` : `<p>先用 Email 登入，金鑰才會記在你名下。</p><button class="b s" data-login>用 Email 登入</button>`}</div>
    <div class="st ${fresh || keys.length ? "ok" : ""}"><h3><span>2</span>拿一把金鑰</h3>
      ${!u ? `<p class="d">登入後才能拿。</p>` : fresh ? `<p>這把金鑰只顯示這一次，現在複製起來。它只能管你自己的 Demo 交易員，不能下真單。</p>${copyBlock(fresh.key)}`
        : `<p>金鑰讓 Hermes 用你的名義送交易員上場。它只能管你自己的 Demo 交易員。</p><button class="b s" data-key>做一把新金鑰</button>`}
      ${u && keys.length ? `<div class="keys">${keys.map(k => `你的金鑰：•••• ${esc(k.last4)}<button data-revoke="${esc(k.id)}">停用</button>`).join("　")}</div>` : ""}</div>
    <div class="st"><h3><span>3</span>在你的電腦上，貼進終端機</h3>${copyBlock(install + "\n" + setKey)}
      ${local ? `<p class="d" style="margin-top:8px">網站現在只開在這台電腦上，Hermes 也要裝在這台電腦。網站上線後，這裡會換成正式網址。</p>` : ""}</div>
    <div class="st"><h3><span>4</span>跟 Hermes 說</h3>${copyBlock(ask)}</div>
    <div class="msg"></div>
    <div class="safe">模擬交易 · 不構成投資建議。Hermes 只會在比賽場上用 Demo 資金跑，不會碰你的交易所帳號；不要把交易所金鑰給它。</div>`);
  const m = sh.querySelector(".msg");
  sh.onclick = async ev => {
    const t = ev.target;
    if (t.dataset.login !== undefined) return login("登入後拿一把金鑰，讓 Hermes 用你的名義送交易員上場。", "hermes");
    if (t.dataset.key !== undefined) {
      t.disabled = true;
      const r = await post("/api/me/keys");
      if (!r.ok) { t.disabled = false; m.className = "msg err"; m.textContent = r.j.error || "沒做成"; return; }
      return hermes({key: r.j});
    }
    if (t.dataset.revoke) {
      const r = await post("/api/me/keys/revoke", {id: t.dataset.revoke});
      if (r.ok) return hermes();
      m.className = "msg err"; m.textContent = r.j.error || "沒停用成";
    }
  };
}

// ---------- a trader configured before signing in ----------
// build.js keeps it in localStorage "arena.pending" when the send needed a sign-in; after signing in, offer to send it.
function pending() {
  let cfg = null;
  try { cfg = JSON.parse(localStorage.getItem("arena.pending") || "null"); } catch {}
  if (!cfg) return false;
  const sh = sheet(`<div class="ey">SIGNED IN</div><h2>登入了</h2><p>你登入前配好的「${esc(cfg.name_hant)}」還沒送上場，現在送嗎？</p>
    <div class="row"><button class="b" data-send>▶ 送上場比賽</button><button class="b g" data-no>先不要</button></div><div class="msg"></div>`);
  const m = sh.querySelector(".msg");
  sh.onclick = async ev => {
    const t = ev.target;
    if (t.dataset.no !== undefined) { localStorage.removeItem("arena.pending"); return mine(); }
    if (t.dataset.send === undefined) return;
    t.disabled = true; m.className = "msg"; m.textContent = "送出中…";
    const r = await post("/api/submit", cfg).catch(() => ({ok: false, j: {error: "連不到伺服器"}}));
    if (!r.ok || !r.j.ok) { t.disabled = false; m.className = "msg err"; m.textContent = "沒送出去：" + (r.j.error || r.status); return; }
    localStorage.removeItem("arena.pending");
    mine();
  };
  return true;
}

// ---------- the sign-in chip in the site's menu ----------
function bar() {
  const el = document.getElementById("me-chip");
  if (!el) return;
  el.textContent = me ? "我的交易員" : "登入";
  el.title = me ? me.email : "用 Email 登入";
}
document.addEventListener("click", ev => { if (ev.target.closest("#me-chip")) { ev.preventDefault(); me ? mine() : login(null, "mine"); } });

// back from the email link: /?login=ok or /?login=expired
const q = new URLSearchParams(location.search).get("login");
if (q) {
  const u = new URL(location.href); u.searchParams.delete("login"); history.replaceState(null, "", u.pathname + u.search + u.hash);
  addEventListener("load", () => {
    const afterName = localStorage.getItem("arena.after"); localStorage.removeItem("arena.after");
    if (q === "ok") { if (!pending()) (afterName === "hermes" ? hermes : mine)(); }
    else login("這個登入連結過期或已經用過了，再寄一次。");
  });
}
window.Me = {state, login, mine, hermes, close, aikey: () => mine({ak: true})};
state();
})();
