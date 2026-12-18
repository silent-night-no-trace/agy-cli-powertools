# 维护与发布指南（Maintaining & Releasing）

本文档记录 `agy-cli-powertools` 的**日常发版流程**、**上游核心模块同步流程**以及**本地开发联调速查**。

---

## 一、日常发布新版本（全自动 OIDC 免密钥）

本仓库已配置 **npm OIDC Trusted Publishing**（[.github/workflows/publish.yml](../.github/workflows/publish.yml)），发布新版本**不需要 `NPM_TOKEN`**，也不会受 npm 2027 年禁用 Bypass 2FA Token 政策影响。

### 标准发版 3 步

```bash
cd /usr/local/develop/agy-cli-powertools

# 1. 确保工作区干净且全量测试通过
git status -sb
npm test

# 2. 自动升级 package.json 版本号并生成对应 Git commit + tag
#    - 补丁/修复版（0.1.1 -> 0.1.2）：npm version patch
#    - 新功能版  （0.1.1 -> 0.2.0）：npm version minor
#    - 破坏性更新（0.1.1 -> 1.0.0）：npm version major
npm version patch

# 3. 推送 main 分支及刚生成的 v* tag
git push origin main --follow-tags
```

推送后约 30 秒内会自动触发两个 GitHub Actions 工作流：
1. **`CI`**（[.github/workflows/ci.yml](../.github/workflows/ci.yml)）：在 `ubuntu-latest`、`macos-latest`、`windows-latest` 上跑全量单元测试。
2. **`Publish to npm`**（[.github/workflows/publish.yml](../.github/workflows/publish.yml)）：
   - 校验 Git tag 与 `package.json` 版本号严格一致；
   - 使用 Node 24 + `npm@latest`（满足 OIDC 要求 `npm >= 11.5.1`）跑 `npm test`；
   - 通过 OIDC Trusted Publishing 执行 `npm publish --provenance --access public`（自动附带 Sigstore 溯源签名）；
   - 自动创建对应的 GitHub Release 并生成变更说明。

### 发布后核对命令

```bash
# 查看 Actions 执行状态
gh run list -R silent-night-no-trace/agy-cli-powertools -L 4

# 核对 npm 官方源最新版本（刚发布后 CDN 可能需要 1~3 分钟生效）
npm view agy-cli-powertools version dist-tags --registry=https://registry.npmjs.org
```

### Trusted Publisher 关键配置备忘
若未来迁移仓库名或重新绑定，在 `https://www.npmjs.com/package/agy-cli-powertools/access` 中保持以下配置：
- **Trusted Publisher (GitHub Actions)**：
  - Organization or user：`silent-night-no-trace`
  - Repository：`agy-cli-powertools`
  - Workflow filename：`publish.yml`
  - Environment name：留空
  - **Allowed actions**：勾选允许直接发布与管理 dist-tags（否则工作流只能走 `--stage` 草稿发布）
- **Publishing access**：选择 **`Require two-factor authentication and disallow bypass 2fa tokens (recommended)`**（既最安全，又完全兼容 OIDC Trusted Publisher）。
- **`package.json` 要求**：`repository.url` 必须保持 `git+https://github.com/silent-night-no-trace/agy-cli-powertools.git` 格式，否则 provenance 校验会报 `422`。

### 应急手动发包（仅在需要本机直发时使用）
若本机默认 npm 源为国内镜像（如 `https://registry.npmmirror.com`），登录和发包必须显式指定官方源（无需改掉默认下载镜像）：

```bash
npm login --registry=https://registry.npmjs.org
npm publish --access public --registry=https://registry.npmjs.org
```

---

## 二、日常同步上游更新（`WhiteBr1ck/agy-powertools`）

本仓库移除了上游桌面端 UI / 多语种文件，仅保留并复用上游 **16 个纯后端核心模块**与 **4 个核心单元测试**。因此同步上游时**不要整库 `git merge upstream/main`**（会产生大量已删文件冲突），而是使用内置的选择性同步脚本 [scripts/sync-upstream.sh](../scripts/sync-upstream.sh)。

### 标准同步流程

```bash
cd /usr/local/develop/agy-cli-powertools

# 1. 一键拉取 upstream/main 的核心模块并自动运行 npm test
npm run sync:upstream

# 2. 检查本次上游更新了哪些内容（如新模型枚举、protobuf 字段、官方单价等）
git diff --stat
git diff lib/

# 3. 用本机真实 CLI 数据做一次只读冒烟测试
./bin/agy-pt.mjs stats --today
./bin/agy-pt.mjs session
./bin/agy-pt.mjs hook test

# 4. 提交同步结果（若需立即发版，直接接上方的 npm version patch && git push）
git add -A
git commit -m "chore(upstream): sync core modules from WhiteBr1ck/agy-powertools"
git push origin main
```

### 同步范围说明
[scripts/sync-upstream.sh](../scripts/sync-upstream.sh) 当前同步以下文件：
- **数据解析与统计**：`lib/database.mjs`、`lib/protobuf.mjs`、`lib/session-parser.mjs`、`lib/context.mjs`、`lib/progress.mjs`、`lib/analytics.mjs`、`lib/acp-discovery.mjs`、`lib/dashboard.mjs`
- **计费与代理**：`lib/pricing.mjs`、`lib/proxy.mjs`
- **多账号凭据与基础工具**：`lib/credential-vault.mjs`、`lib/account-file.mjs`、`lib/ssh-account.mjs`、`lib/atomic-fs.mjs`、`lib/sensitive-text.mjs`、`lib/wsl.mjs`
- **上游核心测试**：`tests/context.test.mjs`、`tests/dashboard.test.mjs`、`tests/progress.test.mjs`、`tests/proxy.test.mjs`

### 上游新增依赖时的处理
如果同步后 `npm test` 报错 `ERR_MODULE_NOT_FOUND`（说明某个已保留的 `lib/*.mjs` 新引用了上游新增的辅助模块）：
1. 查看报错缺失的文件路径，例如 `lib/xxx.mjs`；
2. 用 `git checkout upstream/main -- lib/xxx.mjs` 拉取该文件；
3. 将 `lib/xxx.mjs` 补加到 [scripts/sync-upstream.sh](../scripts/sync-upstream.sh) 的 `CORE_FILES` 列表中；
4. 重新运行 `npm test` 和 `npm pack --dry-run` 确认打包白名单已覆盖，然后一起提交。

---

## 三、本地开发与联调速查

```bash
# 运行全部单元测试（零外部依赖，约 1~2 秒）
npm test

# 校验将要发布到 npm 的 tarball 内容与体积
npm pack --dry-run

# 将本地开发版全局链接为 agy-pt 方便日常联调
npm link

# 取消全局链接（切回 npm 安装版前执行）
npm unlink -g agy-cli-powertools
```
