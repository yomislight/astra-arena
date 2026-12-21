// 自己配一個, step by step: the five columns of build.html become five steps, one open at a time.
// On a phone there is no mouse and the risk sum sits below, not to the right: say it that way there.
const phoneWords = t => !document.documentElement.classList.contains("m") ? t
  : t.replace("滑鼠停在指標上看白話說明", "選了的指標會在格子裡顯示白話說明").replace("右邊算給你看", "下面算給你看");
// build.js still owns every control and the config; this file only shows one column and says how to fill it in.
"use strict";
(() => {
  const $ = s => document.querySelector(s);
  const cols = [...document.querySelectorAll("#stage > .col")];
  const n = sel => document.querySelectorAll(sel).length;
  const STEPS = [
    {t: "選市場和數據", how: "先決定它在哪裡比：加密貨幣或美股。下面打勾的資料它才讀得到；標「未接」的還沒有資料，選了也不會有。",
     tip: "新手：留著現貨報價和 5 分鐘 K 線就夠了。", sum: () => `${$("#mk .on")?.textContent || ""} · ${n("#srcs .sr.on")} 種資料`},
    {t: "選指標", how: "指標就是它決定要不要買的理由。點一下加入；拉桿調它有多在意，佔比會自動算成加總 100%。滑鼠停在指標上看白話說明。",
     tip: "新手：先挑 2 到 3 個，太多會互相打架。", sum: () => n("#fxs .fc.on") ? `已選 ${n("#fxs .fc.on")} 個指標` : "還沒選"},
    {t: "禁止條件", how: "碰到就不買，分數再高也一樣。像買賣價差太大、大數據公布前後，最容易白白虧錢。",
     tip: "新手：至少打開「點差太大」。", sum: () => `${n("#vts .vt.on") + n("#vts .vc2.on")} 個不買條件`},
    {t: "交易員個性", how: "取名字和顏色，再設它多挑剔（買進門檻）、跌多少認賠、漲多少收手、最多抱多久、要不要問 AI。",
     tip: "新手：停損 1% 到 1.5%，停利設停損的 2 倍。", sum: () => $("#nm")?.value || "還沒取名"},
    {t: "風控", how: "這幾條全場一樣，寫死在程式裡，你改不了。右邊算給你看：照你的設定，最多可能虧多少。看完就按下面的「送上場比賽」。",
     tip: "上場只用 Demo 資金，不會下真單。", sum: () => "全場一樣，不能改"},
  ];
  let cur = 0;
  document.getElementById("stage").classList.add("wiz");
  cols.forEach((c, i) => c.classList.add("c" + (i + 1)));
  function draw() {
    cols.forEach((c, i) => c.classList.toggle("cur", i === cur));
    $("#steps").innerHTML = STEPS.map((s, i) => `<button data-i="${i}" class="${i === cur ? "cur" : i < cur ? "done" : ""}"><span class="n">${i < cur ? "✓" : i + 1}</span><b>${s.t}</b><small>${Arena.esc(s.sum())}</small></button>`).join("");
    const s = STEPS[cur];
    $("#guide").innerHTML = `<div class="k">STEP ${cur + 1} / 5</div><h3>${s.t}</h3><p>${phoneWords(s.how)}</p><div class="tipx">${s.tip}</div>
      <div class="nav"><button class="pv" ${cur ? "" : "disabled"}>← 上一步</button><button class="nx">${cur < 4 ? "下一步 →" : "去送上場 ↓"}</button></div>`;
    // phones: the step row scrolls sideways; keep the step you are on in the middle of it
    if (document.documentElement.classList.contains("m")) {
      const row = $("#steps"), b = row.children[cur];
      if (b) row.scrollLeft = b.offsetLeft - (row.clientWidth - b.offsetWidth) / 2;
    }
  }
  function go(i) {
    if (i > 4) { const g = $("#go"); g.classList.remove("pulse"); void g.offsetWidth; g.classList.add("pulse"); g.focus(); return; }
    cur = Math.max(0, Math.min(4, i)); draw();
  }
  $("#steps").addEventListener("click", ev => { const b = ev.target.closest("[data-i]"); if (b) go(+b.dataset.i); });
  $("#guide").addEventListener("click", ev => { if (ev.target.closest(".pv")) go(cur - 1); else if (ev.target.closest(".nx")) go(cur + 1); });
  // keep the step summaries current after build.js has handled a click or a change
  const later = () => setTimeout(() => { $("#steps").innerHTML && draw(); }, 0);
  document.getElementById("stage").addEventListener("click", ev => { if (!ev.target.closest(".steps,.guide")) later(); });
  document.getElementById("stage").addEventListener("input", later);
  draw();
  setTimeout(draw, 600);   // after build.js has loaded the state and drawn the columns
})();
