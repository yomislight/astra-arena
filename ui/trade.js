// One decision in three steps: what it saw -> did the rules let it through -> what happened.
//   ?src=legacy        the old Astra's real records (all 60, one by one)
//   ?n=20              stop on record #20 (numbers match the list on the left)
//   ?play=1&ms=2500    autoplay: reveal the steps one by one, then move on
//   ?all=1             live race: also list the "still waiting" checks
// Keys: ← → previous / next, space play / pause.
"use strict";
const {esc, fmt} = Arena;
const $ = s => document.querySelector(s);
const P = new URLSearchParams(location.search);
const SRC = P.get("src") === "legacy" ? "legacy" : "live";
const MS = Math.max(600, +P.get("ms") || 2200);
Arena.installSourceModal();
let S, M, list = [], cur = 0, step = 3, playing = P.get("play") === "1", timer, who = P.get("bot") || "";   // who: one trader's id, "" = all

function pick() {
  M = RaceModel.build(S, SRC);
  const all = SRC === "legacy" || P.get("all") === "1" ? M.moments : M.moments.filter(RaceModel.isKey);
  if (who && !M.bots.some(b => b.id === who)) who = "";
  list = who ? all.filter(m => m.e.bot === who) : all;
  // tabs: 全部, then each trader with how many records it has (traders first, the yardstick last)
  const n = id => all.filter(m => m.e.bot === id).length, bench = b => /baseline/.test(b.id) || b.rules?.benchmark;
  const bots = M.bots.filter(b => !bench(b)).sort((a, z) => n(z.id) - n(a.id)).concat(M.bots.filter(bench));
  $("#tabs").innerHTML = `<a data-who="" class="${who ? "" : "on"}">全部<i>${all.length}</i></a>` + bots.map(b =>
    `<a data-who="${esc(b.id)}" class="${who === b.id ? "on" : ""}${n(b.id) ? "" : " zero"}"><span class="dot" style="background:${b.color}"></span>${esc(RaceModel.nameOf(b))}<i>${n(b.id) || (M.race?.bots && !M.race.bots.includes(b.id) ? "下一場" : 0)}</i></a>`).join("");
}
function switchWho(id) {
  who = id; playing = false; pick();
  const lastFill = list.map(m => !!m.fill).lastIndexOf(true);
  cur = lastFill >= 0 ? lastFill : Math.max(0, list.length - 1); step = 3;
  if (list.length) go(cur, 3); else { history.replaceState(null, "", "?" + new URLSearchParams({...(SRC === "legacy" ? {src: "legacy"} : {}), bot: who})); renderList(); renderMain(); }
}
document.addEventListener("click", ev => { const a = ev.target.closest("#tabs a"); if (a) { ev.preventDefault(); switchWho(a.dataset.who); } });
// phone (html.m): the stage is as tall as the whole screen, so the ✓ source box opens beside the link that was tapped, not mid-stage
document.addEventListener("click", ev => {
  const el = ev.target.closest(".ref[data-file]"), box = document.querySelector("#modal .modal-box");
  if (!el || !box || !document.documentElement.classList.contains("m")) return;
  const sr = document.getElementById("stage").getBoundingClientRect(), y = el.getBoundingClientRect().top - sr.top;
  box.style.setProperty("--mt", Math.max(12, Math.min(y - 260, sr.height - 560)) + "px");
});

function renderList() {
  $("#mkname").textContent = SRC === "legacy" ? "舊版美股 9–10 月" : "加密貨幣";
  const wb = who && M.bots.find(b => b.id === who);
  $("#list-t").textContent = SRC === "legacy" ? "舊版 Astra 全部紀錄" : wb ? `${RaceModel.nameOf(wb)}的關鍵時刻` : "比賽裡的關鍵時刻";
  $("#list-s").textContent = `${list.length} 筆 · 點一筆，右邊拆給你看`;
  $("#list-h").innerHTML = SRC === "legacy" ? `舊版 Astra 全部紀錄<small>${list.length} 筆</small>` : `比賽裡的關鍵時刻<small>${list.length} 筆</small>`;
  $("#items").innerHTML = list.map((m, k) => `<a class="it${k === cur ? " on" : ""}" data-k="${k}" href="?${qs(m)}"><span class="dot" style="background:${m.bot?.color || "#888"}"></span><span class="t">${fmt(m.e.ts, M.tz)}</span><span class="${m.vc}">${esc(m.verdict)}</span></a>`).join("");
  $("#items").querySelectorAll(".it").forEach(a => a.onclick = ev => { ev.preventDefault(); go(+a.dataset.k, playing ? 0 : 3); });
  // centre the picked record inside the list only (scrollIntoView would also scroll the one-page site around this frame)
  { const it = $("#items .on"), box = $("#items"); if (it && box) box.scrollTop += it.getBoundingClientRect().top - box.getBoundingClientRect().top - (box.clientHeight - it.offsetHeight) / 2; }
}

function qs(m) {
  const q = new URLSearchParams(); if (SRC === "legacy") q.set("src", "legacy"); if (P.get("all") === "1") q.set("all", "1");
  if (who) q.set("bot", who);
  q.set("n", m.i + 1); return q.toString();
}

function renderMain() {
  const m = list[cur];
  if (!m) {
    const wb = who && M.bots.find(b => b.id === who);
    if (wb) { $("#main").innerHTML = `<div class="empty">${esc(RaceModel.nameOf(wb))}還沒有紀錄<br><small>${M.race?.bots && !M.race.bots.includes(wb.id) ? "這場開跑時還沒有它，下一場開始才會有" : "它還沒買、沒賣，也沒有被擋下"}</small></div>`; return; }
    const run = S?.race?.status === "running" && !S?.archived;
    $("#main").innerHTML = `<div class="empty">${SRC !== "live" ? "沒有紀錄" : run ? "這場剛開始，還沒有交易<br><small>每 " + Math.max(1, Math.round((S.race.interval_s || 60) / 60)) + " 分鐘算一輪；有人買、賣或被擋下，這裡會自己出現，不用重新整理</small>" : "待命 · 比賽還沒開跑<br><small>開跑後，每一筆買入、賣出、被擋下都會在這裡拆成 3 步</small>"}</div>`;
    return;
  }
  const b = m.bot || {}, ai = SRC === "legacy" || b.brain === "hybrid" || !!b.astra_rules || !!m.e.ai;
  const st = (n, cls, lab, txt) => `<div class="step ${cls}${step < n ? " off" : ""}"><div class="n">${n}</div><div><div class="lab">${lab}</div><div class="txt">${esc(txt)}</div></div></div>`;
  $("#main").innerHTML = `<div class="who"><div class="av" style="--c:${b.color}">${esc(RaceModel.nameOf(b)[0] || "?")}</div><b>${esc(RaceModel.nameOf(b))}</b><span class="when">${fmt(m.e.ts, M.tz)} ${M.tzName}</span>${m.aiMeta ? `<span class="chip p">${esc(m.aiMeta)}</span>` : ""}</div>
    <div class="verdict ${m.vc}">${esc(m.verdict)}</div>
    ${st(1, "", ai ? "AI 看到什麼" : "它看到什麼", m.saw)}
    ${st(2, m.gc, "風控放不放行", m.gate)}
    ${st(3, m.rc, "結果", m.result)}
    <div class="ctrl"><button class="btn ghost" id="prev">← 上一筆</button><button class="btn ghost" id="play">${playing ? "暫停" : "自動播放"}</button><button class="btn ghost" id="next">下一筆 →</button>
      <span class="src">第 ${cur + 1} / ${list.length} 筆　<a class="ref" href="#" ${Arena.refAttrs(m.e.ref)}>✓ 原始紀錄</a>${m.fillEv ? `　<a class="ref" href="#" ${Arena.refAttrs(m.fillEv.ref)}>✓ 成交紀錄</a>` : ""}</span></div>`;
  $("#prev").onclick = () => go(cur - 1, 3); $("#next").onclick = () => go(cur + 1, 3);
  $("#play").onclick = () => { playing = !playing; if (playing && step >= 3) go(cur + 1, 0); else { renderMain(); schedule(); } };
  $("#src-note").textContent = SRC === "legacy" ? "美東時間 · 「看到什麼」是整理自 AI 原文的白話，原文在 ✓ 原始紀錄" : `${M.tzName} · 每一句都來自比賽紀錄，數字在 ✓ 原始紀錄`;
}

function go(k, s = 3) {
  if (!list.length) return;
  cur = Math.max(0, Math.min(list.length - 1, k)); step = s;
  history.replaceState(null, "", "?" + qs(list[cur]) + (playing ? `&play=1${P.get("ms") ? "&ms=" + MS : ""}` : ""));
  renderList(); renderMain(); schedule();
}

function schedule() {
  clearTimeout(timer);
  if (!playing) return;
  timer = setTimeout(() => { if (step < 3) { step++; renderMain(); schedule(); } else if (cur < list.length - 1) go(cur + 1, 0); else { playing = false; renderMain(); } }, MS);
}

document.addEventListener("keydown", ev => {
  if (ev.key === "ArrowRight") go(cur + 1, 3);
  else if (ev.key === "ArrowLeft") go(cur - 1, 3);
  else if (ev.key === " ") { ev.preventDefault(); $("#play")?.click(); }
});

async function load() {
  try { S = await Arena.readState({race: SRC === "live"}); }
  catch (e) { $("#main").textContent = "讀不到資料：" + e.message; return; }
  if ($("#racenote")) { const note = SRC === "live" ? Arena.raceNote(S) : ""; $("#racenote").innerHTML = note; $(".hd > p:not(.racenote)").style.display = note ? "none" : ""; }
  $("#nav-live").classList.toggle("on", SRC === "live"); $("#nav-legacy").classList.toggle("on", SRC === "legacy");
  pick();
  const n = +P.get("n");
  const k = n ? list.findIndex(m => m.i === n - 1) : -1;
  // open on the latest real buy or sell; missed runs stay in the list, they are just not the first thing shown
  const lastFill = list.map(m => !!m.fill).lastIndexOf(true);
  cur = k >= 0 ? k : SRC === "live" ? (lastFill >= 0 ? lastFill : list.length - 1) : 0;
  step = playing ? 0 : 3;
  renderList(); renderMain(); schedule();
}
// 2026-12-17 (design note): while a race runs, read it again every 15 s. Someone
// on the newest trade follows the new newest; someone who clicked an older one stays on it.
async function refresh() {
  if (SRC !== "live" || playing || S?.archived) return;
  let s2; try { s2 = await Arena.readState({race: true}); } catch { return; }
  if (s2?.race?.id !== S?.race?.id) { S = s2; who = ""; pick(); const lf = list.map(m => !!m.fill).lastIndexOf(true); cur = lf >= 0 ? lf : Math.max(0, list.length - 1); step = 3; renderList(); renderMain(); return; }   // a new race began while the page was open
  if (S?.race?.status !== "running" && s2?.race?.status !== "running") return;
  const was = list[cur], atEnd = !list.length || cur >= list.length - 1 || cur === list.map(m => !!m.fill).lastIndexOf(true), n0 = list.length;
  S = s2; pick();
  if (list.length === n0 && was) return;
  const k = was ? list.findIndex(m => m.i === was.i) : -1, lastFill = list.map(m => !!m.fill).lastIndexOf(true);
  cur = atEnd || k < 0 ? (lastFill >= 0 ? lastFill : list.length - 1) : k; step = 3;
  renderList(); renderMain();
}
Arena.fitStage();
load();
if (SRC === "live") setInterval(refresh, 15000);
if (SRC === "live") Arena.raceBar($("#racepick"), () => { who = ""; playing = false; load(); });
