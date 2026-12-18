# Agy CLI Powertools (`agy-pt`)

> **项目声明与致谢**：本项目基于优秀的开源项目 **[WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)**（MIT License）进行二次开发，在完整保留原版 Antigravity 桌面端增强能力的同时，新增独立的 **`agy` CLI 支持层**（`cli/`、`bin/agy-pt.mjs`、`scripts/cli-context-hook.mjs`），以极低侵入的方式为终端版 `agy` CLI 提供用量统计、多账号切号与对话内上下文/缓存提示。

---

## 为什么需要 `agy-cli-powertools`

原版 [Agy Powertools](https://github.com/WhiteBr1ck/agy-powertools) 面向 **Antigravity 桌面客户端（Electron）**，通过本机调试端口（CDP）与 Sidecar 面板实现界面增强。而 **`agy` CLI** 是原生终端程序，没有 Electron DOM 界面，扩展机制基于官方 **Hooks / Skills / MCP**。

本项目直接复用上游经过验证的核心解析与凭据库（`lib/analytics.mjs`、`lib/database.mjs`、`lib/session-parser.mjs`、`lib/dashboard.mjs`、`lib/pricing.mjs`、`lib/credential-vault.mjs`），在独立目录中构建面向 `agy` CLI 的工具链，不破坏原桌面端功能，也便于随时同步上游对新模型、protobuf 结构与价格表的更新。

---

## 核心功能

### 1. 用量 / Token 消耗 / 费用统计（`agy-pt stats`）
- 读取 `~/.gemini/antigravity-cli/` 本地会话数据库与日志（支持 `ANTIGRAVITY_CLI_DATA_DIR`），默认仅统计 `cli` 来源，也可通过 `--source all` 合并桌面端与 CLI 数据。
- 汇总 **请求数（成功/失败）**、**总 Token（Input / Cache Read / Output / Thinking）**、**缓存命中率**、**估算费用**、**缓存节省金额**、**Avg/P50 TTFT**，并标注短间隔缓存回落与模型路由切换次数。
- 支持时间范围（`--today`、`--yesterday`、`--24h`、`--week`、`--30d`、`--month`、`--all`）、多币种（`--currency USD|CNY|...`）、计费口径（`--pricing standard|promo`）、按模型与按项目（`--by-project`）分布，以及 `--json` 机器可读输出。

### 2. 单会话上下文与请求明细分析（`agy-pt session`）
- 默认分析最近一次 `agy` CLI 会话，也支持传入会话 ID 或 ID 前缀，或通过 `--list` 浏览最近会话列表。
- 展示 **上下文窗口进度条与占用百分比**、**上下文构成拆解**（Chat Messages / Tools / System Prompt / Skills / Subagents）、单会话 Token / 费用 / 缓存节省 / 速度统计，并可通过 `--requests` 查看末尾 15 次逐条请求明细。

### 3. 多账号管理与安全切号（`agy-pt account`）
- 复用原项目 [credential-vault.mjs](../lib/credential-vault.mjs) 的系统凭据库隔离方案（macOS 钥匙串 / Windows 凭据管理器 / Linux Secret Service），与桌面端 Powertools 共用 `accounts.json` 与凭据槽位，数据互通。
- 针对 `agy` CLI 的共享后台 `agy server` 做了安全切号保护：
  1. 切号前校验目标槽位凭据完整性与邮箱归属；
  2. 自动检测 `agy server status`——若存在运行中的活跃任务默认拒绝强切（需显式传入 `--force`）；
  3. 自动将当前登录凭据备份到其对应槽位，避免丢失账号；
  4. 先停止 `agy server`（防止旧 language server 回写覆盖钥匙串导致串号），再恢复目标凭据并校验；
  5. 切换完成后自动重启 `agy server` 并通过 `agy login --status` 二次核验；若检测到桌面端正在运行则给出同步重启提示。

### 4. 对话内上下文 / 缓存提示 Hook（`agy-pt hook`）
- 基于 `agy` CLI 官方 `hooks.json` 生命周期机制（`PostInvocation` + `PreInvocation`），通过 `injectSteps` 的 `systemMessage: ""` + `metadata.user_markdown` 在对话流中行内渲染紧凑提示：
  ```text
  📊 上下文 27.1% (138.9K/512.0K) · 缓存命中 97.8% (会话 93.3%) · 本轮 3.1K in / 135.8K cache / 336 out (~$0.03 · 累计 $2.10)
  ```
- **零模型上下文开销**：`systemMessage` 置空，内容仅展示给用户，不发送给模型、不占用上下文 Token。
- **防刷屏与智能提醒**：
  - 按请求 ID 去重，同一轮调用只提示一次；
  - 自动识别并跳过桌面端（`antigravity/`）会话，避免与桌面端原生指示器重复；
  - 支持两种模式：
    - `summary`（默认）：每完成一次请求输出一行紧凑摘要；
    - `alert`：仅在上下文超过阈值（默认 `warn=70%`、`critical=85%`，达到 critical 时提示 `/compact`）、发生短间隔缓存回落或模型路由变化时才提醒。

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
# 1. 用量、Token 与费用统计
agy-pt stats --today --by-project
agy-pt stats --week --currency CNY
agy-pt stats --all --source all --by-project

# 2. 单会话上下文与请求明细
agy-pt session --list
agy-pt session --requests
agy-pt session <id前缀> --currency CNY

# 3. 多账号保存、查看与安全切号
agy-pt account status
agy-pt account save main --note "主力账号"
agy-pt account add work --note "备用账号"
agy-pt account list
agy-pt account switch main
agy-pt account alias work team
agy-pt account remove team

# 4. 对话内上下文 / 缓存提示 Hook
agy-pt hook status
agy-pt hook test                                       # 用真实 CLI 会话预览渲染效果
agy-pt hook enable --mode summary --warn 70 --critical 85
agy-pt hook enable --mode alert --warn 75 --critical 88
agy-pt hook disable

# 5. 默认配置管理
agy-pt config
agy-pt config currency CNY
agy-pt config defaultRange week
```

---

## 配置与数据路径

| 路径 | 说明 |
| :--- | :--- |
| `~/.gemini/antigravity-cli/` | `agy` CLI 会话数据库与日志目录（支持 `ANTIGRAVITY_CLI_DATA_DIR` 覆盖） |
| `~/.gemini/antigravity/plugin_data/agy-powertools/` | 与桌面版 Powertools 共享的数据目录（`accounts.json`、`pricing.json`、`cli-settings.json`） |
| `~/.gemini/config/hooks.json` | 全局 `agy` Hook 注册文件（仅读写 `agy-cli-powertools-context` 键，保留已有其他 Hook） |

---

## 同步上游更新

本仓库仅保留上游 [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools) 的 16 个纯后端核心模块（`lib/`）及对应测试，可通过内置脚本一键从 `upstream/main` 选择性同步核心文件并运行测试（零合并冲突）：

```bash
npm run sync:upstream
# 或直接执行：sh ./scripts/sync-upstream.sh
```

更完整的日常发布（OIDC 无密钥发包）与上游同步维护流程，请参见 **[docs/MAINTAINING.md](MAINTAINING.md)**。

---

## 致谢与许可

- 原项目：[WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)
- 开源协议：遵循原项目 [MIT License](../LICENSE)
