# Agy CLI Powertools (`agy-pt`)

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a" height="20" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.13-339933" height="20" alt="Node.js >= 22.13" />
  <img src="https://img.shields.io/badge/Dependencies-0-2563eb" height="20" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows-475569" height="20" alt="Platform" />
</p>

<p><strong>简体中文</strong> | <a href="README_EN.md">English</a> | <a href="docs/CLI_POWERTOOLS.md">详细使用手册</a> | <a href="docs/MAINTAINING.md">维护与发版指南</a></p>

**面向 Antigravity CLI（`agy`）的轻量化增强工具集** — 零第三方依赖，提供用量/Token/费用统计、单会话上下文分析、多账号安全切号与对话内上下文/缓存实时提示。

> **基于原项目开发声明**：本项目基于开源项目 **[WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)**（MIT License）二次开发并精简。原项目面向 Antigravity 桌面客户端（Electron UI），本仓库移除了桌面端界面、Sidecar 与多语种前端资源，仅保留并复用其核心数据解析、计费与系统凭据库模块（`lib/`），专注服务于终端版 `agy` CLI。

---

## 核心功能

- **用量 / Token / 费用统计（`agy-pt stats`）**
  - 只读解析 `~/.gemini/antigravity-cli/` 本地数据库与日志，按日 / 24h / 周 / 月 / 30 天 / 全量汇总请求数、总 Token（Input / Cache Read / Output / Thinking）、缓存命中率、估算费用、缓存节省金额与 TTFT。
  - 支持多币种（`USD`、`CNY` 等）、计费口径（`standard` / `promo`）、按模型与按项目分布、合并桌面端统计（`--source all`）以及 `--json` 输出。
- **单会话上下文拆解（`agy-pt session`）**
  - 实时查看指定或最近一次 CLI 会话的上下文窗口进度条、占用百分比、分类构成（Chat Messages / Tools / System Prompt / Skills / Subagents）、短间隔缓存回落检测、模型路由变化与末尾请求明细。
- **多账号管理与安全切号（`agy-pt account`）**
  - 复用系统凭据库（macOS 钥匙串 / Windows 凭据管理器 / Linux Secret Service），与桌面版 Powertools 共用 `accounts.json` 与凭据槽位。
  - 切号时自动备份当前登录账号、检查 `agy server` 活跃任务（默认拒绝强切防中断）、先停 `agy server` 防旧 language server 回写串号、写回目标凭据后再重启并二次校验。
- **窗口内原生集成（`agy-pt plugin install`）**
  - 一键注册为 `agy` 官方插件（`~/.gemini/config/plugins/agy-cli-powertools/`），**完全不用切出 `agy` 窗口**：
  - **`:pt` 零 Token 快捷命令**：直接在 `agy` 输入框发送 `:pt stats`、`:pt session`、`:pt account list`、`:pt hook mode alert` 等，在调用大模型前由 `PreInvocation` Hook 毫秒级拦截并返回 Markdown 表格，**不调用模型、不花 Token**。
  - **每轮自动上下文 / 缓存实时提示**：基于 `hooks.json` 的 `systemMessage: ""` + `metadata.user_markdown` 在对话流中行内渲染紧凑提示，**零模型上下文开销**：
    ```text
    📊 上下文 27.1% (138.9K/512.0K) · 缓存命中 97.8% (会话 93.3%) · 本轮 3.1K in / 135.8K cache / 336 out (~$0.03 · 累计 $2.10)
    ```
  - **自然语言查询（内置只读 MCP + Skill）**：直接在 `agy` 窗口里问“今天花了多少 Token？”、“当前上下文占用多少？”，Agent 自动调用本地 `pt_*` MCP 工具回答。

---

## 快速开始

### 环境要求
- 已安装并登录过 `agy` CLI
- Node.js `>= 22.13`（无需 `npm install`，零外部依赖）

### 安装

```bash
# 方式一：从 npm 全局安装（推荐，跨 macOS / Linux / Windows）
npm i -g agy-cli-powertools

# 方式二：免安装临时试用（适合先体验 stats / session）
npx agy-cli-powertools stats --today

# 方式三：直接从 GitHub 安装最新主分支
npm i -g github:silent-night-no-trace/agy-cli-powertools
```

> 提示：如需启用常驻的对话内 Hook（`agy-pt hook enable`），建议使用方式一或方式三全局安装，避免临时 `npx` 缓存被清理导致路径失效。

### 常用命令

```bash
# 0. 一键集成到 agy 窗口内（推荐！装完重开 agy 即可在窗口内直接用 :pt 命令 + 自动提示 + MCP）
agy-pt plugin install

# 之后直接在 agy 对话框里输入（零模型 Token 消耗）：
#   :pt stats --today --by-project
#   :pt session --requests
#   :pt account list
#   :pt hook mode alert

# 也可以在外部终端随时执行：
# 1. 用量、Token 与费用统计
agy-pt stats --today --by-project
agy-pt stats --week --currency CNY
agy-pt stats --all --source all --by-project

# 2. 单会话上下文与请求明细
agy-pt session --list
agy-pt session --requests

# 3. 多账号保存、查看与安全切号
agy-pt account status
agy-pt account save main --note "主力账号"
agy-pt account add work --note "备用账号"
agy-pt account list
agy-pt account switch main
```

更多参数、数据路径与配置说明请见 **[docs/CLI_POWERTOOLS.md](docs/CLI_POWERTOOLS.md)**。

---

## 同步上游核心更新

当上游 [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools) 更新了新模型枚举、protobuf 解析、官方单价或凭据库修复时，可直接一键同步保留的核心 `lib/` 文件并自动运行测试：

```bash
npm run sync:upstream
```

---

## 致谢与协议

- 上游原项目：**[WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)**
- 开源协议：[MIT License](LICENSE)
