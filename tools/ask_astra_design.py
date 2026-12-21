"""Ask GPT-6.3 Astra to redesign the God View UI.

Usage: python3 -B tools/ask_astra_design.py [screenshot.png] [--note "extra feedback"]
Sends the brief, the current UI source and (optionally) a screenshot.
Saves Astra's answer to data/design/round-N/ for Claude to review and apply.
"""
import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from core.astra_client import ask, image_part  # noqa: E402

BRIEF = """你是这个项目的设计师。项目叫 ASTRA BOT ARENA：多个 AI 交易 bot（一个策略一个 bot）同场做 24 小时美股模拟交易，主页是「上帝视角」。

视觉参考：MiroFish God View 终端——纯黑底、细白线、等宽字、几十个节点方块，粒子沿连线流动，顶部状态栏，左边滚动纪录。要酷，但这个页面也要实用：看一眼就知道各 bot 现在怎样、谁赚谁赔、刚刚为什么这样做。

固定要求（不能改）：
- 顶部一直显示「PAPER 模拟」，底部一直显示「模拟交易 · 不构成投资建议」。
- 每个数字都来自账本，旁边的「✓ 出处」链接必须保留。
- 不引入任何外部 CDN、字体或图片；纯 HTML/CSS/Canvas，本机离线可用。
- 主要用来 1920×1080 录屏，画面要稳、动画顺，不要闪烁。
- 节点和数据结构（app.js 的 buildGraph、apply、/api/state）不要改坏；你可以改视觉、排版、配色、动画、节点外观。

请交付：
1. design_notes：你的设计思路（中文，10 句以内），以及你认为现在这一版最需要改的 5 个地方。
2. style_css：完整的新 style.css。
3. app_js：完整的新 app.js（保留全部功能，只做视觉和动画上的改进）。
4. index_html：完整的新 index.html（如果需要改）。"""

SCHEMA = {
    "name": "ui_redesign",
    "schema": {
        "type": "object",
        "additionalProperties": False,
        "required": ["design_notes", "index_html", "style_css", "app_js"],
        "properties": {
            "design_notes": {"type": "string"},
            "index_html": {"type": "string"},
            "style_css": {"type": "string"},
            "app_js": {"type": "string"},
        },
    },
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("screenshot", nargs="?")
    ap.add_argument("--note", default="")
    ap.add_argument("--effort", default="medium")
    args = ap.parse_args()

    files = {name: (ROOT / "ui" / name).read_text() for name in ("index.html", "style.css", "app.js")}
    content = [{"type": "input_text", "text": BRIEF + ("\n\n使用者补充：" + args.note if args.note else "")}]
    for name, text in files.items():
        content.append({"type": "input_text", "text": f"\n===== 当前 {name} =====\n{text}"})
    if args.screenshot:
        content.append({"type": "input_text", "text": "\n下面是当前画面的截图（1920×1080）："})
        content.append(image_part(args.screenshot))

    result = ask("你是资深的数据可视化与界面设计师，也是严谨的前端工程师。", content,
                 purpose="ui_design", effort=args.effort, schema=SCHEMA, timeout=1200)
    out_root = ROOT / "data" / "design"
    n = len(list(out_root.glob("round-*"))) + 1 if out_root.exists() else 1
    out = out_root / f"round-{n}"
    out.mkdir(parents=True, exist_ok=True)
    data = json.loads(result["text"])
    (out / "design_notes.md").write_text(data["design_notes"])
    (out / "index.html").write_text(data["index_html"])
    (out / "style.css").write_text(data["style_css"])
    (out / "app.js").write_text(data["app_js"])
    (out / "meta.json").write_text(json.dumps({
        "model": result["model"], "usage": result["usage"], "cost_usd": result["cost_usd"],
        "at": datetime.now().isoformat(), "note": args.note, "screenshot": bool(args.screenshot),
    }, ensure_ascii=False, indent=1))
    print(json.dumps({"saved": str(out), "model": result["model"], "cost_usd": round(result["cost_usd"], 4)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
