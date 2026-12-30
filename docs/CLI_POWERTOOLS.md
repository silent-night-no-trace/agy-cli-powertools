# Agy CLI Powertools (`agy-pt`) 详细使用手册

> **项目声明与致谢**：本项目基于开源项目 **[WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)**（MIT License）二次开发并精简。原项目面向 Antigravity 桌面客户端（Electron UI），本仓库移除了桌面端界面、Sidecar 与多语种前端资源，仅保留并复用其核心后端解析、计费与系统凭据库模块（`lib/`），专注服务于终端版 **`agy` CLI**。

<p align="center">
  <img src="assets/statusline-preview.png" alt="Agy CLI Powertools 窗口内效果图（底部图形化状态栏与 :pt 零 Token 指令）" width="100%" />
</p>

---

## 为什么需要 `agy-cli-powertools`

原版 [Agy Powertools](https://github.com/WhiteBr1ck/agy-powertools) 面向 **Antigravity 桌面客户端（Electron）**，通过本机调试端口（CDP）与 Sidecar 面板实现界面增强。而 **`agy` CLI** 是原生终端程序，没有 Electron DOM 界面，扩展机制基于官方 **`statusLine` / Plugins / Hooks / Skills / MCP**。

本项目直接复用上游经过验证的核心解析与凭据库（`lib/analytics.mjs`、`lib/database.mjs`、`lib/session-parser.mjs`、`lib/dashboard.mjs`、`lib/pricing.mjs`、`lib/credential-vault.mjs`），在不影响桌面端 Powertools 数据互通的前提下，为 `agy` CLI 提供开箱即用的窗口内图形状态栏、零 Token 快捷指令、多账号安全切号与用量分析工具链。

---

## 核心功能

### 1. 输入框底部图形化状态栏（`agy-pt statusline`）
基于 `agy` CLI 官方 `~/.gemini/antigravity-cli/settings.json` 的 `statusLine` 脚本能力，在输入框正下方常驻渲染彩色 Unicode 进度条与实时遥测：

```text
CTX ███▉░░░░░░ 39.0% (199.5K/512.0K) │ 总耗 9.76M │ ⚡ 缓存 98.7% │ 💰 会话 $4.03 · 今日 $19.97 (省 $152.87) │ 5h ▆ 76% (3h) · 周 █ 88% (5d) │ 👤 main·Pro
```

- **默认叠加不遮挡原生栏**：默认写入 `stack_with_default: true`，完整保留 `agy` 原生底部栏（模型、模式、快捷键提示）并在其下方叠加显示；也支持 `--replace` 替换原生状态栏。
- **上下文占用 vs. 本会话累计总消耗**：
  - **`CTX` 图形进度条**：实时展示当前上下文窗口占用与精确子字符进度条，按阈值自动变色（`<70%` 绿色、`≥70%` 黄色、`≥85%` 亮红并高亮提示 `/compact`）。
  - **`总耗`（窄屏 `Σ`）**：按 `conversation_id` 累加当前会话所有历史与本轮请求的 Input / Cache / Output / Thinking Token——**`/resume` 恢复会话自动延续累计，新开会话 / `/new` 自动归零重新计算**。
- **缓存、费用、双窗口配额与账号**：
  - `⚡ 缓存`：当前轮（或会话）缓存命中率，按 `≥80%` / `50–80%` / `<50%` 自动着色。
  - `💰 会话 · 今日 (省 ...)`：支持 `USD`、`CNY` 等多币种与 `standard` / `promo` 计费口径。
  - `5h ▆ 76% (3h) · 周 █ 88% (5d)`：自动匹配当前模型所属配额组（Gemini / Claude & GPT / Argon），**默认同时渲染 5 小时额度与周额度**的 8 级竖条块及重置倒计时；也支持通过 `--quota-mode both|5h|weekly` 或 `:pt statusline quota both|5h|weekly` 切换为单窗口显示。
  - `👤 别名·套餐`：自动映射 `accounts.json` 中的友好别名（无别名时截取邮箱前缀）。
- **宽/中/窄终端逐级自适应与轻量缓存**：依据 `terminal_width` 先精简次要标签与修饰、再折叠低优先级分段防止折行；今日统计采用 15 秒磁盘缓存、当前会话累计采用 2 秒缓存（会话 ID 或 Token 总量变动即刻失效），常态刷新仅约 `60ms`，异常静默降级不触发 `agy` 连续失败保护。

### 2. 窗口内原生插件集成（`agy-pt plugin`）
运行 `agy-pt plugin install` 一键注册到 `~/.gemini/config/plugins/agy-cli-powertools/` 并同步开启底部状态栏，全程无需离开 `agy` 窗口：
- **输入框底部图形化状态栏**：默认开启（传 `--no-statusline` 可跳过）。
- **`:pt` 零 Token 快捷指令**：直接在 `agy` 对话框发送 `:pt ...`，在调用大模型前由 `PreInvocation` Hook 毫秒级拦截并返回 Markdown 表格（`terminationBehavior: "terminate"`），**0 模型 Token 消耗**：
  - `:pt stats [--today|--week|--30d|--all] [--currency CNY] [--by-project]`
  - `:pt session [--requests|--list]`
  - `:pt account status|list|save|switch|alias|note|remove`
  - `:pt statusline status|on|off|compact|bar|quota both|5h|weekly`
  - `:pt hook status|on|off|mode summary|mode alert`
  - `:pt config [key] [value]`
- **每轮自动上下文 / 缓存提示**：通过 `hooks.json` 的 `systemMessage: ""` + `metadata.user_markdown` 在对话流中行内渲染紧凑提示，不发送给模型、不占上下文 Token，按请求 ID 去重并自动跳过桌面端会话。
- **自然语言查询（内置只读 MCP + Skill）**：注册本地 stdio MCP 工具（`pt_stats`、`pt_session`、`pt_account_status`、`pt_account_list`）与 `agy-pt` Skill，可直接用自然语言提问“今天花了多少 Token？”。
- **去重与安全卸载**：安装插件时若检测到旧版全局 `~/.gemini/config/hooks.json` 存在同名 Hook 会自动清理去重；运行 `agy-pt plugin uninstall` 仅移除插件目录与自身托管的 `statusLine`（传 `--keep-statusline` 可保留状态栏，且绝不触碰用户的自定义状态栏脚本、个人配置或账号数据）。

### 3. 用量 / Token 消耗 / 费用统计（`agy-pt stats`）
- 只读解析 `~/.gemini/antigravity-cli/` 本地会话数据库与日志（支持 `ANTIGRAVITY_CLI_DATA_DIR`），默认仅统计 `cli` 来源，也可通过 `--source all` 合并桌面端与 CLI 数据。
- 汇总 **请求数（成功/失败）**、**总 Token（Input / Cache Read / Output / Thinking）**、**缓存命中率**、**估算费用**、**缓存节省金额**、**Avg/P50 TTFT**，并标注短间隔缓存回落与模型路由切换次数。
- 支持时间范围（`--today`、`--yesterday`、`--24h`、`--week`、`--30d`、`--month`、`--all`）、多币种（`--currency USD|CNY|...`）、计费口径（`--pricing standard|promo`）、按模型与按项目（`--by-project`）分布，以及 `--json` 机器可读输出。

### 4. 单会话上下文与请求明细分析（`agy-pt session`）
- 默认分析最近一次 `agy` CLI 会话，也支持传入会话 ID 或 ID 前缀，或通过 `--list` 浏览最近会话列表。
- 展示 **上下文窗口进度条与占用百分比**、**上下文构成拆解**（Chat Messages / Tools / System Prompt / Skills / Subagents）、单会话 Token / 费用 / 缓存节省 / 速度统计，并可通过 `--requests` 查看末尾 15 次逐条请求明细。

### 5. 多账号管理与安全切号（`agy-pt account`）
- 复用原项目 [credential-vault.mjs](../lib/credential-vault.mjs) 的系统凭据库隔离方案（macOS 钥匙串 / Windows 凭据管理器 / Linux Secret Service），与桌面端 Powertools 共用 `accounts.json` 与凭据槽位，数据互通。
- 针对 `agy` CLI 的共享后台 `agy server` 做了安全切号保护：
  1. 切号前校验目标槽位凭据完整性与邮箱归属；
  2. 自动检测 `agy server status`——若存在运行中的活跃任务默认拒绝强切（需显式传入 `--force`）；
  3. 自动将当前登录凭据备份到其对应槽位，避免丢失账号；
  4. 先停止 `agy server`（防止旧 language server 回写覆盖钥匙串导致串号），再恢复目标凭据并校验；
  5. 切换完成后自动重启 `agy server` 并通过 `agy login --status` 二次核验；若检测到桌面端正在运行则给出同步重启提示。

---

## 快速开始

### 环境要求
- 已安装并登录过 `agy` CLI
- Node.js `>= 22.13`

### 安装

```bash
# 方式一：从 npm 全局安装（推荐）
npm i -g agy-cli-powertools

# 方式二：免安装临时运行
npx agy-cli-powertools stats --today

# 方式三：直接从 GitHub 安装最新 main 分支
npm i -g github:silent-night-no-trace/agy-cli-powertools

# 开发者本地源码联调：
# git clone https://github.com/silent-night-no-trace/agy-cli-powertools.git
# cd agy-cli-powertools && npm link
```

### 常用命令

```bash
# 0. 一键集成到 agy 窗口内（底部图形状态栏 + :pt 零 Token 指令 + 自动提示 + MCP）
agy-pt plugin install
agy-pt plugin status
agy-pt plugin uninstall

# 1. 输入框底部图形化状态栏（statusLine）
agy-pt statusline preview                     # 实时预览效果（支持 --width 90 / --no-color）
agy-pt statusline status                      # 查看当前状态栏配置
agy-pt statusline enable --stack              # 叠加在 agy 原生状态栏下方（默认同时显示 5h + 周额度）
agy-pt statusline enable --quota-mode 5h      # 切换配额显示模式（both | 5h | weekly）
agy-pt statusline enable --replace --compact  # 替换原生状态栏并启用紧凑样式
agy-pt statusline enable --warn 75 --critical 90 --no-account
agy-pt statusline disable                     # 关闭（--remove 可删除 statusLine 字段）

# 2. 用量、Token 与费用统计
agy-pt stats --today --by-project
agy-pt stats --week --currency CNY
agy-pt stats --all --source all --by-project

# 3. 单会话上下文与请求明细
agy-pt session --list
agy-pt session --requests
agy-pt session <id前缀> --currency CNY

# 4. 多账号保存、查看与安全切号
agy-pt account status
agy-pt account save main --note "主力账号"
agy-pt account add work --note "备用账号"
agy-pt account list
agy-pt account switch main
agy-pt account alias work team
agy-pt account remove team

# 5. 单独管理对话内上下文 / 缓存提示 Hook（未安装 plugin 时可单独使用）
agy-pt hook status
agy-pt hook test                              # 用真实 CLI 会话预览渲染效果
agy-pt hook enable --mode summary --warn 70 --critical 85
agy-pt hook enable --mode alert --warn 75 --critical 88
agy-pt hook disable

# 6. 默认配置管理
agy-pt config
agy-pt config currency CNY
agy-pt config defaultRange week
agy-pt config statusLine.barWidth 8
agy-pt config statusLine.quotaMode both
```

---

## 配置与数据路径

| 路径 | 说明 |
| :--- | :--- |
| `~/.gemini/antigravity-cli/` | `agy` CLI 会话数据库与日志目录（支持 `ANTIGRAVITY_CLI_DATA_DIR` 覆盖） |
| `~/.gemini/antigravity-cli/settings.json` | `agy` CLI 配置文件（`agy-pt statusline` 仅安全读写 `statusLine` 键，保留原有全部配置并维持 `0600` 权限） |
| `~/.gemini/config/plugins/agy-cli-powertools/` | 原生 `agy` 插件目录（含 `plugin.json`、`hooks.json`、`mcp_config.json`、`skills/agy-pt/SKILL.md`） |
| `~/.gemini/antigravity/plugin_data/agy-powertools/` | 与桌面版 Powertools 共享的数据目录（`accounts.json`、`pricing.json`、`cli-settings.json`、`statusline-cache.json`） |
| `~/.gemini/config/hooks.json` | 全局 `agy` Hook 文件（仅在使用独立 `agy-pt hook enable` 时写入 `agy-cli-powertools-context` 键；安装插件时自动去重） |

---

## 同步上游更新

本仓库仅保留上游 [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools) 的纯后端核心模块（`lib/`）及对应测试，可通过内置脚本一键从 `upstream/main` 选择性同步核心文件并运行测试（零合并冲突）：

```bash
npm run sync:upstream
# 或直接执行：sh ./scripts/sync-upstream.sh
```

更完整的日常发布（OIDC 无密钥发包）与上游同步维护流程，请参见 **[docs/MAINTAINING.md](MAINTAINING.md)**。

---

## 致谢与许可

- 原项目：[WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)
- 开源协议：遵循原项目 [MIT License](../LICENSE)
