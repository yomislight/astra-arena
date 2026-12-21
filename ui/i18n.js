// Language switch: 中 / EN. Chinese is the original page, untouched. In English this file swaps the text just before it is shown
// (page text, tooltips, canvas labels); records, API data and what is sent to the server are never changed.
// Dictionary: i18n-en.js. A key may hold {} for anything that changes (numbers, names); {} parts are translated too.
// Pick: ?lang=en in the address, or the switch in the menu (kept in localStorage "arenaLang").
(() => {
"use strict";
const KEY = "arenaLang", q = new URLSearchParams(location.search).get("lang");
let lang = "zh";
try { if (q === "en" || q === "zh") localStorage.setItem(KEY, q); lang = q || localStorage.getItem(KEY) || "zh"; } catch { lang = q || "zh"; }
if (lang !== "en") lang = "zh";
const set = l => {
  try { localStorage.setItem(KEY, l); } catch {}
  const u = new URL(location.href); u.searchParams.delete("lang"); if (l === "en") u.searchParams.set("lang", "en");
  history.replaceState(null, "", u.pathname + u.search + u.hash); location.reload();
};
const I = window.I18N = {lang, set, en: lang === "en", tr: s => s, miss: new Set()};
if (!I.en) return;
document.documentElement.classList.add("en"); document.documentElement.lang = "en";

const CJK = /[\u3400-\u9fff\u3001\u3002\u300c\u300d\uff01-\uff5e]/, HAN = /[\u3400-\u9fff]/;
const D = window.I18N_EN || {exact: {}, css: ""};
const exact = new Map(), pats = [], cache = new Map();
const norm = s => s.replace(/[\s\u3000]+/g, " ").trim();
for (const [k, v] of Object.entries(D.exact)) {
  const n = norm(k);
  if (!n.includes("{}")) { exact.set(n, v); continue; }
  const lit = n.split("{}");
  pats.push([new RegExp("^" + lit.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("([\\s\\S]*?)") + "$"), v, lit.join("").length, lit.reduce((a, b) => b.length > a.length ? b : a, "")]);
}
pats.sort((a, b) => b[2] - a[2]);   // the most specific wording first
const PUNCT = {"，": ", ", "。": ". ", "、": ", ", "；": "; ", "：": ": ", "（": " (", "）": ")", "「": "“", "」": "”", "／": " / ", "！": "! ", "？": "? ", "＋": "+", "－": "−", "｜": " | ", "％": "%"};
const punct = s => s.replace(/[，。、；：（）「」／！？＋－｜％]/g, c => PUNCT[c]).replace(/ {2,}/g, " ").replace(/ ([,.;:)])/g, "$1").replace(/\( /g, "(");
// ways to cut a longer text into parts that are translated on their own
const CUTS = [/( · )/, /([。；！？])/, /(　)/, /( → )/, /([，：])/, /([、／])/, /([（）「」])/];
function look(n, depth) {
  if (!HAN.test(n)) return punct(n);
  const e = exact.get(n); if (e != null) return e;
  for (const [re, v, , key] of pats) {
    if (!n.includes(key)) continue;
    const m = re.exec(n); if (!m) continue;
    const a = m.slice(1).map(x => HAN.test(x) ? look(norm(x), depth + 1) : punct(x));
    if (a.some(x => x == null)) continue;
    let i = 0; return v.replace(/\{(\d*)\}/g, (_, d) => a[d === "" ? i++ : +d] ?? "");
  }
  if (depth > 12) return null;
  const nv = /^(.+?) ([+−-]?[\d.,]+%?|待命)$/.exec(n);   // "name 0.30", "name 待命"
  if (nv) { const h = look(nv[1], depth + 1); if (h != null) return h + " " + (nv[2] === "待命" ? look(nv[2], depth + 1) : nv[2]); }
  const c1 = n.indexOf("：");                               // "name：explanation" keeps the explanation whole first
  if (c1 > 0 && c1 < n.length - 1) { const h = look(norm(n.slice(0, c1)), depth + 1), r = h == null ? null : look(norm(n.slice(c1 + 1)), depth + 1); if (r != null) return punct(h) + ": " + r; }
  for (const c of CUTS) {
    const p = n.split(c); if (p.length < 3) continue;
    const out = p.map((x, i) => i % 2 || !x.trim() ? x : look(norm(x), depth + 1));
    if (out.some(x => x == null)) continue;
    return punct(out.join(""));
  }
  return null;
}
function tr(s) {
  if (typeof s !== "string" || !CJK.test(s)) return s;
  let r = cache.get(s); if (r !== undefined) return r;
  const t = look(norm(s), 0);
  if (t == null) { I.miss.add(norm(s)); r = s; }
  else r = (/^[\s\u3000]/.test(s) ? " " + t.trimStart() : t).replace(/\s+$/, m => m && " ") + (/[\s\u3000]$/.test(s) && !/\s$/.test(t) ? " " : "");
  if (cache.size > 6000) cache.clear();
  cache.set(s, r); return r;
}
I.tr = tr;

const ATTRS = ["title", "placeholder", "aria-label", "data-tip", "alt", "label"];
const skip = el => !el || /^(SCRIPT|STYLE|TEXTAREA)$/.test(el.nodeName) || (el.closest("pre,[data-i18n-off]") && !el.closest("button"));
const text = n => { if (skip(n.parentElement)) return; const v = n.nodeValue, fix = n.parentElement.dataset.en, t = fix != null && HAN.test(v) ? fix : tr(v);   // data-en="…" on an element: this exact English
  if (t !== v) n.nodeValue = t; };
const attrs = el => { for (const a of ATTRS) { const v = el.getAttribute(a); if (v && CJK.test(v)) { const t = tr(v); if (t !== v) el.setAttribute(a, t); } } };
function walk(n) {
  if (n.nodeType === 3) return text(n);
  if (n.nodeType !== 1) return;
  attrs(n);
  const w = document.createTreeWalker(n, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (w.nextNode()) w.currentNode.nodeType === 3 ? text(w.currentNode) : attrs(w.currentNode);
}
new MutationObserver(ms => { for (const m of ms) m.type === "childList" ? m.addedNodes.forEach(walk) : m.type === "characterData" ? text(m.target) : attrs(m.target); })
  .observe(document, {subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS});
walk(document.documentElement);

const C = CanvasRenderingContext2D.prototype;
for (const f of ["fillText", "strokeText", "measureText"]) { const o = C[f]; C[f] = function (s, ...a) { return o.call(this, tr(s), ...a); }; }
for (const f of ["alert", "confirm", "prompt"]) { const o = window[f]; window[f] = (s, ...a) => o.call(window, String(s).split("\n").map(tr).join("\n"), ...a); }
if (D.css) { const s = document.createElement("style"); s.textContent = D.css; const put = () => document.head.append(s); document.readyState === "loading" ? addEventListener("DOMContentLoaded", put) : put(); }
})();
