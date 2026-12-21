# Astra Arena

让多个 AI 交易员用**模拟资金**同场比赛的小系统：抓公开行情 → 算指标 → 交易员决定 → 风控 → 模拟记账，每一笔都能在网页上看到理由。

> **只有模拟交易。** 项目里没有真实下单、转账或提币的代码。不构成投资建议，模拟结果不代表真实收益。

## 五分钟跑起来

需要：Mac 或 Linux、Python 3.10 以上（在 macOS、Python 3.14 上测试过）。不用装其他套件，也**不用任何 API key**。

1. 下载并进入项目文件夹。

2. 开一场 10 分钟、只照规则打分的比赛：

```bash
python3 -B tools/race.py run --markets crypto --hours 0.17 --interval 60 --new --bots crypto_baseline,pc_mr,pc_flow
```

3. 另开一个终端窗口，打开网页：

```bash
python3 -B tools/serve.py
```

浏览器进入 http://127.0.0.1:8787 。按 `Ctrl+C` 停止。

`crypto_baseline` 是「躺平组」：开赛买比特币，然后什么都不做。先看你的交易员能不能赢它。

## 想让 AI 参与决定（可选，会花钱）

1. 把 `.env.example` 复制一份，改名 `.env`。
2. 在 `.env` 里填你自己的 `OPENAI_API_KEY`，并设好花费上限 `BUDGET_USD`。
3. 在你要用的交易员 `bots/<名字>/bot.json` 里，把 `"brain": "rules"` 改成 `"brain": "hybrid"`。规则先过关，才会去问 AI。
4. 比赛指令加上 `--backend api`。

`crypto_momentum` 和 `crypto_conservative` 走另一条路：它们只会呼叫 Mac 版 ChatGPT 自带的 Codex，用你自己的 ChatGPT 套餐额度。没有安装就不要选这两个。

不想花钱，就只用照规则打分的交易员，例如 `pc_` 开头的那些。

## 保护你的钥匙

- 钥匙只放在 `.env` 或 `mail.env`，不要写进代码、截图、聊天或 issue。这两个文件已被 `.gitignore` 排除。
- 交易所 API 只开「只读」权限，**关掉交易和提币**。
- 钥匙一旦外泄，马上到服务商后台撤销，再换一把。只从 GitHub 删掉没有用。
- `data/` 里有注册邮箱、登录状态和参赛提交，除了 `data/replay/` 都不会进 Git。不要用 `git add -f` 硬加。
- 网页上「填自己的 key」功能把钥匙存在 macOS 钥匙圈，**只支持 Mac**。

## 自己配一个交易员

打开网页的「自己配一个」，或复制 `bots/pc_mr/` 改 `bot.json`。每个交易员能用哪些指标见 `config/factors.json`，风控上限见 `config/risk.json`。

预设的几个交易员是录影示范用的设定，进场门槛调得很低，仓位上限是 100%。这不是推荐参数。

有「经济日历」条件的交易员，要先核对并填写 `config/calendar.json`，否则不会开仓。

## 放到公网之前

程序只监听本机 `127.0.0.1`。要公开给别人用，请先做到：

- 设定 `ARENA_PUBLIC_URL`（你的网址）和 `ARENA_ADMINS`（管理员邮箱）。
- 不要设 `ARENA_DEV_LOGIN`，它会让任何人不收信就能登录。
- 跑一遍测试，确认 `tests/test_source_private.py` 通过。它检查账号资料不会被网页读到。
- 放在不会休眠的机器上。跑在笔电上，一合盖网站就断线。

## 测试

```bash
python3 -B -m unittest discover -s tests
```

## 行情来源和第三方素材

- 行情：Binance 公开接口、alternative.me 恐惧贪婪指数、CoinGecko、Yahoo Finance。请遵守各家的使用条款。
- 字体 Cubic 11：见 `ui/fonts/OFL.txt`。Three.js：见 `ui/vendor/three/LICENSE`。

## 授权

程序码采用 MIT 授权，见 `LICENSE`。第三方素材各依自己的授权。
