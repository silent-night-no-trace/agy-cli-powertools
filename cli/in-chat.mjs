import { formatCurrency } from '../lib/pricing.mjs';
import { createCliAccountsManager } from './accounts.mjs';
import {
  formatDurationMs,
  formatPercent,
  formatRelativeTime,
  formatTokens,
  renderProgressBar
} from './format.mjs';
import { createCliSettingsStore, parseQuotaMode, resolveCliPaths } from './paths.mjs';
import { collectSessionReport, collectStatsReport } from './stats.mjs';
import { disableStatusLine, enableStatusLine, getStatusLineStatus } from './statusline.mjs';

const PREFIX_RE = /^\s*(?::pt|\/pt)(?:\s+([\s\S]*))?$/i;

export function tokenizeCommand(input = '') {
  const tokens = [];
  let current = '';
  let quote = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\' && i + 1 < input.length) {
        current += input[++i];
      } else if (ch === quote) {
        quote = '';
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

export function parseInChatCommand(rawInput = '') {
  const text = String(rawInput || '').trim();
  const match = text.match(PREFIX_RE);
  if (!match) return null;
  const rest = (match[1] || '').trim();
  const argv = rest ? tokenizeCommand(rest) : ['help'];
  return { raw: text, argv };
}

function parseSimpleFlags(argv = []) {
  const positionals = [];
  const flags = {};
  const boolFlags = new Set([
    'help', 'today', 'yesterday', '24h', 'week', '7d', '30d', 'month', 'all',
    'by-project', 'requests', 'list', 'quota', 'force', 'no-restart', 'no-cost'
  ]);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq > 2) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next != null && !next.startsWith('-') && !boolFlags.has(key)) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function mdEscape(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function mdTable(headers, rows, aligns = []) {
  const sep = headers.map((_, i) => (aligns[i] === 'right' ? '---:' : ':---'));
  const lines = [
    `| ${headers.map(mdEscape).join(' | ')} |`,
    `| ${sep.join(' | ')} |`
  ];
  for (const row of rows) {
    lines.push(`| ${row.map(mdEscape).join(' | ')} |`);
  }
  return lines.join('\n');
}

export function formatStatsMarkdown(report, { byProject = false } = {}) {
  const fmtMoney = usd => formatCurrency(usd, report.currency, report.fxRates);
  const t = report.totals;
  const lines = [
    `### 📊 用量与费用统计（\`${report.range}\` · \`source=${report.source}\`）`,
    `- **请求**：\`${t.requests}\`（成功 ${t.success} / 失败 ${t.errors}）` +
      (t.cacheAnomalyCount > 0 ? ` · ⚠️ 缓存回落 ${t.cacheAnomalyCount} 次` : '') +
      (t.routingSwitchCount > 0 ? ` · 路由切换 ${t.routingSwitchCount} 次` : ''),
    `- **Token**：**${formatTokens(t.tokens)}**（Input ${formatTokens(t.inputTokens)} · Cache ${formatTokens(t.cacheReadTokens)} · Output ${formatTokens(t.outputTokens)}` +
      (t.thinkingTokens > 0 ? ` · Thinking ${formatTokens(t.thinkingTokens)}` : '') + '）',
    `- **缓存与费用**：命中率 **${t.cacheHitPercent != null ? formatPercent(t.cacheHitPercent) : '-'}** · 估算费用（${report.pricingMode}）**${fmtMoney(t.costUsd)}**` +
      (t.cacheSavingsUsd > 0 ? ` · 缓存节省 **${fmtMoney(t.cacheSavingsUsd)}**` : '') +
      (Number.isFinite(t.avgTtftMs) ? ` · Avg TTFT ${formatDurationMs(t.avgTtftMs)}` : '')
  ];

  if (report.models.length > 0) {
    lines.push('');
    lines.push(mdTable(
      ['Model', 'Reqs', 'Total', 'Input', 'Cache', 'Output', 'Hit%', 'Cost'],
      report.models.map(m => [
        m.id,
        String(m.requests),
        formatTokens(m.tokens),
        formatTokens(m.inputTokens),
        formatTokens(m.cacheReadTokens),
        formatTokens(m.outputTokens),
        formatPercent(m.cacheHitPercent),
        fmtMoney(m.cost)
      ]),
      ['left', 'right', 'right', 'right', 'right', 'right', 'right', 'right']
    ));
  } else {
    lines.push('\n> 当前时间范围内没有匹配的请求记录。');
  }

  if (byProject && Array.isArray(report.projects) && report.projects.length > 0) {
    lines.push('');
    lines.push('**按项目分布**');
    lines.push(mdTable(
      ['Project', 'Reqs', 'Tokens', 'Hit%', 'Cost'],
      report.projects.slice(0, 12).map(p => [
        p.label || p.name || p.key || '-',
        String(p.requests ?? 0),
        formatTokens(p.tokens ?? 0),
        formatPercent(p.cacheHitPercent),
        fmtMoney(p.cost)
      ]),
      ['left', 'right', 'right', 'right', 'right']
    ));
  }
  return lines.join('\n');
}

export function formatSessionMarkdown(report, { showRequests = false, listOnly = false } = {}) {
  if (listOnly) {
    const recent = report.recent || [];
    if (!recent.length) return '暂无最近会话记录。';
    return [
      '### 🗂️ 最近 CLI 会话',
      mdTable(
        ['ID (prefix)', 'Updated', 'Title'],
        recent.slice(0, 12).map(c => [
          `\`${c.conversationId.slice(0, 12)}\``,
          formatRelativeTime(c.updatedAtMs),
          (c.title || '(无标题)').replace(/\s+/g, ' ').slice(0, 56)
        ])
      )
    ].join('\n');
  }

  if (!report.found) {
    return `⚠️ 未找到会话记录（\`${report.conversationId || report.dataDir}\`）。`;
  }

  const fmtMoney = usd => formatCurrency(usd, report.currency, report.fxRates);
  const tel = report.telemetry || {};
  const ctx = report.contextWindow;
  const ws = typeof report.workspace === 'string'
    ? report.workspace
    : (report.workspace?.path || report.workspace?.name || '');

  const lines = [
    `### 🔍 会话上下文与消耗（\`${report.conversationId.slice(0, 12)}\`）`,
    `- **模型**：${report.modelName || '-'}` +
      (report.latestResponseModel ? `（返回 \`${report.latestResponseModel}\`）` : '') +
      (ws ? ` · 工作区 \`${ws}\`` : '')
  ];

  if (ctx) {
    lines.push(
      `- **上下文**：\`${renderProgressBar(ctx.usedPercent)}\` **${formatPercent(ctx.usedPercent)}**` +
      `（${formatTokens(ctx.usedTokens)} / ${formatTokens(ctx.maxTokens)}，剩余 ${formatPercent(ctx.freePercent)}）`
    );
    const cats = (ctx.categories || [])
      .filter(c => c.tone !== 'free' && c.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 5)
      .map(c => `${c.label} ${formatTokens(c.tokens)} (${formatPercent(c.percent)})`);
    if (cats.length) lines.push(`- **构成**：${cats.join(' · ')}`);
  }

  lines.push(
    `- **Token**：**${formatTokens(tel.totalTokens)}**（Input ${formatTokens(tel.inputTokens)} · Cache ${formatTokens(tel.cacheReadTokens)} · Output ${formatTokens(tel.outputTokens)}` +
    (tel.thinkingTokens > 0 ? ` · Thinking ${formatTokens(tel.thinkingTokens)}` : '') + '）'
  );
  lines.push(
    `- **缓存与费用**：命中率 **${tel.cacheHitPercent != null ? formatPercent(tel.cacheHitPercent) : '-'}**` +
    ` · 估算费用 **${fmtMoney(report.costUsd)}**` +
    (report.cacheSavingsUsd > 0 ? ` · 缓存节省 **${fmtMoney(report.cacheSavingsUsd)}**` : '') +
    ` · ${tel.turnCount ?? 0} 轮 / ${tel.requestCount ?? 0} 次请求` +
    (Number.isFinite(tel.tps) ? ` · ${tel.tps} tok/s` : '')
  );

  if (report.anomalies.length > 0) {
    lines.push(`- ⚠️ 检测到 **${report.anomalies.length}** 次短间隔缓存回落`);
  }
  if (report.routingSwitches.length > 0) {
    lines.push(`- ℹ️ 检测到 **${report.routingSwitches.length}** 次模型路由变化`);
  }

  if (showRequests && report.requests.length > 0) {
    const anomalyIds = new Set(report.anomalies.map(a => a.id));
    lines.push('');
    lines.push(mdTable(
      ['#', 'Model', 'Input', 'Cache', 'Output', 'Hit%', 'TTFT', 'Cost'],
      report.requests.slice(-10).map((r, idx, arr) => [
        `#${report.requests.length - arr.length + idx + 1}`,
        r.model || r.responseModel || '-',
        formatTokens(r.inputTokens),
        formatTokens(r.cacheReadTokens),
        formatTokens(r.outputTokens),
        `${formatPercent(r.cacheHitPercent)}${anomalyIds.has(r.id) ? ' !' : ''}`,
        formatDurationMs(r.ttftMs),
        fmtMoney(r.costUsd)
      ]),
      ['right', 'left', 'right', 'right', 'right', 'right', 'right', 'right']
    ));
  }
  return lines.join('\n');
}

function renderInChatHelp() {
  return [
    '### ⚡ Agy CLI Powertools 窗口内快捷命令（零模型 Token 消耗）',
    mdTable(
      ['命令', '说明'],
      [
        ['`:pt stats [--today|--week|--30d|--all] [--currency CNY] [--by-project]`', '查看用量、Token 与估算费用'],
        ['`:pt session [--requests|--list]`', '查看当前（或指定）会话的上下文占用与构成'],
        ['`:pt account status` / `:pt account list`', '查看当前账号与已保存多账号槽位'],
        ['`:pt account save [别名]` / `:pt account switch <别名>`', '保存当前号或安全切换账号'],
        ['`:pt hook status` / `:pt hook mode summary|alert` / `:pt hook on|off`', '管理每轮自动上下文/缓存提示'],
        ['`:pt statusline status` / `:pt statusline on|off|compact|bar` / `:pt statusline quota both|5h|weekly`', '管理底部图形化状态栏及 5h/周额度显示模式'],
        ['`:pt config [key] [value]`', '查看或修改默认币种 / 范围等配置']
      ]
    )
  ].join('\n');
}

export function executeInChatCommand(rawInput, {
  conversationId = '',
  paths = resolveCliPaths(),
  accountsManager = null
} = {}) {
  const parsed = parseInChatCommand(rawInput);
  if (!parsed) return { handled: false };

  const { positionals, flags } = parseSimpleFlags(parsed.argv);
  const cmd = String(positionals[0] || 'help').toLowerCase();

  try {
    if (cmd === 'help' || flags.help) {
      return { handled: true, ok: true, markdown: renderInChatHelp() };
    }

    if (cmd === 'stats') {
      let range;
      for (const k of ['today', 'yesterday', '24h', 'week', '7d', '30d', 'month', 'all']) {
        if (flags[k]) { range = k; break; }
      }
      if (!range && typeof flags.range === 'string') range = flags.range;
      const report = collectStatsReport({
        range,
        source: typeof flags.source === 'string' ? flags.source : undefined,
        currency: typeof flags.currency === 'string' ? flags.currency : undefined,
        pricingMode: typeof flags.pricing === 'string' ? flags.pricing : undefined,
        paths
      });
      return {
        handled: true,
        ok: true,
        markdown: formatStatsMarkdown(report, { byProject: Boolean(flags['by-project']) })
      };
    }

    if (cmd === 'session' || cmd === 'sessions') {
      const targetId = positionals[1] || conversationId || '';
      const report = collectSessionReport({
        conversationId: targetId,
        source: typeof flags.source === 'string' ? flags.source : 'cli',
        currency: typeof flags.currency === 'string' ? flags.currency : undefined,
        pricingMode: typeof flags.pricing === 'string' ? flags.pricing : undefined,
        paths
      });
      return {
        handled: true,
        ok: true,
        markdown: formatSessionMarkdown(report, {
          showRequests: Boolean(flags.requests),
          listOnly: Boolean(flags.list) || cmd === 'sessions'
        })
      };
    }

    if (cmd === 'account' || cmd === 'accounts') {
      const mgr = accountsManager || createCliAccountsManager({ paths });
      const sub = String(positionals[1] || (cmd === 'accounts' ? 'list' : 'status')).toLowerCase();

      if (sub === 'status') {
        const st = mgr.getStatus();
        const lines = [
          '### 👤 当前账号状态',
          `- **当前账号**：\`${st.activeEmail || '未登录'}\`` +
            (st.savedAccount?.alias ? `（别名 \`${st.savedAccount.alias}\`）` : '') +
            (st.savedAccount ? ` [${st.savedAccount.id}]` : '（尚未入库，可运行 `:pt account save`）'),
          `- **凭据库**：${st.vaultSupported ? `${st.vaultBackend}（已保存 ${st.savedCount} 个账号）` : '不支持'}`,
          `- **共享服务**：${st.server.running ? `运行中（活跃任务 ${st.server.activeTurns}）` : '未运行'}`
        ];
        return { handled: true, ok: true, markdown: lines.join('\n') };
      }

      if (sub === 'list' || sub === 'ls') {
        const list = mgr.listAccounts();
        if (!list.accounts.length) {
          return { handled: true, ok: true, markdown: '暂无已保存账号。先输入 `:pt account save main` 保存当前账号。' };
        }
        return {
          handled: true,
          ok: true,
          markdown: [
            `### 👥 已保存账号（${list.accounts.length}）`,
            mdTable(
              ['当前', 'ID', 'Alias', 'Email', 'Vault', 'Note'],
              list.accounts.map(a => [
                a.isCurrent ? '✓' : '',
                `\`${a.id}\``,
                a.alias || '-',
                a.email,
                a.hasCredential ? (a.credentialMatchesEmail ? 'OK' : 'Mismatch') : 'Missing',
                a.note || ''
              ])
            )
          ].join('\n')
        };
      }

      if (sub === 'save') {
        const alias = positionals[2] || (typeof flags.alias === 'string' ? flags.alias : '');
        const note = typeof flags.note === 'string' ? flags.note : undefined;
        const res = mgr.saveCurrent({ alias, note });
        return {
          handled: true,
          ok: true,
          markdown: `✅ ${res.created ? '已新增并保存' : '已更新保存'}账号 \`${res.account.email}\`${res.account.alias ? `（别名 \`${res.account.alias}\`）` : ''} [${res.account.id}]`
        };
      }

      if (sub === 'switch' || sub === 'use') {
        const target = positionals[2] || '';
        const res = mgr.switchAccount(target, {
          restartServer: !flags['no-restart'],
          force: Boolean(flags.force)
        });
        if (res.unchanged) {
          return { handled: true, ok: true, markdown: `当前已是账号 \`${res.account.email}\`，无需切换。` };
        }
        const notes = [`✅ 已切换至 \`${res.account.email}\`${res.account.alias ? `（${res.account.alias}）` : ''}`];
        if (res.backedUpEmail) notes.push(`- 已自动备份原账号：\`${res.backedUpEmail}\``);
        if (res.desktopWarning) notes.push('- ⚠️ 桌面端正在运行，如需桌面端同步请重启桌面客户端');
        notes.push('- 提示：当前独立 `agy` 终端会话如需立即使用新账号，请重开会话。');
        return { handled: true, ok: true, markdown: notes.join('\n') };
      }

      if (sub === 'alias') {
        const res = mgr.setAlias(positionals[2], positionals[3] ?? '');
        return { handled: true, ok: true, markdown: `✅ 已更新 \`${res.account.email}\` 别名为 \`${res.account.alias}\`` };
      }

      if (sub === 'note') {
        const res = mgr.setNote(positionals[2], positionals.slice(3).join(' '));
        return { handled: true, ok: true, markdown: `✅ 已更新 \`${res.account.email}\` 备注` };
      }

      if (sub === 'remove' || sub === 'rm') {
        const res = mgr.removeAccount(positionals[2]);
        return { handled: true, ok: true, markdown: `✅ 已移除账号槽位 \`${res.removed.email}\` [${res.removed.id}]` };
      }

      return { handled: true, ok: false, markdown: `⚠️ 未知账号子命令 \`${sub}\`，支持：\`status\` / \`list\` / \`save\` / \`switch\` / \`alias\` / \`note\` / \`remove\`。` };
    }

    if (cmd === 'hook') {
      const store = createCliSettingsStore(paths);
      const sub = String(positionals[1] || 'status').toLowerCase();
      if (sub === 'status') {
        const cfg = store.get().contextHook;
        return {
          handled: true,
          ok: true,
          markdown: `📊 自动上下文/缓存提示：**${cfg.enabled ? '开启' : '关闭'}** · mode=\`${cfg.mode}\` · warn=${cfg.warnPercent}% · critical=${cfg.criticalPercent}% · showCost=${cfg.showCost}`
        };
      }
      if (sub === 'on' || sub === 'enable') {
        const next = store.update({ contextHook: { enabled: true } });
        return { handled: true, ok: true, markdown: `✅ 已开启每轮自动上下文/缓存提示（mode=\`${next.contextHook.mode}\`）。` };
      }
      if (sub === 'off' || sub === 'disable') {
        store.update({ contextHook: { enabled: false } });
        return { handled: true, ok: true, markdown: '✅ 已关闭每轮自动上下文/缓存提示（`:pt ...` 快捷命令仍可随时使用）。' };
      }
      if (sub === 'mode') {
        const mode = positionals[2] === 'alert' ? 'alert' : 'summary';
        const next = store.update({ contextHook: { enabled: true, mode } });
        return { handled: true, ok: true, markdown: `✅ 已切换自动提示模式为 \`${next.contextHook.mode}\`。` };
      }
      return { handled: true, ok: false, markdown: '⚠️ 用法：`:pt hook status|on|off|mode summary|mode alert`' };
    }

    if (cmd === 'statusline' || cmd === 'sl') {
      const sub = String(positionals[1] || 'status').toLowerCase();
      if (sub === 'status') {
        const st = getStatusLineStatus({ paths });
        return {
          handled: true,
          ok: true,
          markdown: `📊 输入框底部图形化状态栏：**${st.enabled ? '开启' : '关闭'}** · style=\`${st.config.style}\` · quota=\`${st.config.quotaMode}\` · stack=\`${st.stackWithDefault}\` · warn=${st.config.warnPercent}% · critical=${st.config.criticalPercent}%`
        };
      }
      if (sub === 'on' || sub === 'enable') {
        const res = enableStatusLine({ paths });
        return {
          handled: true,
          ok: true,
          markdown: `✅ 已开启输入框底部图形化状态栏（\`stack_with_default=${res.stackWithDefault}\`），执行 \`/statusline enable\` 或重开 \`agy\` 生效。`
        };
      }
      if (sub === 'off' || sub === 'disable') {
        disableStatusLine({ paths });
        return { handled: true, ok: true, markdown: '✅ 已关闭输入框底部图形化状态栏。' };
      }
      if (sub === 'compact' || sub === 'bar') {
        const st = getStatusLineStatus({ paths });
        if (st.configured) {
          const next = createCliSettingsStore(paths).update({ statusLine: { style: sub } });
          return { handled: true, ok: true, markdown: `✅ 已切换底部状态栏样式为 \`${next.statusLine.style}\`。` };
        }
        const res = enableStatusLine({ paths, style: sub });
        return { handled: true, ok: true, markdown: `✅ 已切换底部状态栏样式为 \`${res.config.style}\`。` };
      }
      const directQuotaMode = sub === 'quota' ? parseQuotaMode(positionals[2]) : parseQuotaMode(sub);
      if (sub === 'quota' || directQuotaMode) {
        if (!directQuotaMode) {
          return { handled: true, ok: false, markdown: '⚠️ 用法：`:pt statusline quota both|5h|weekly`' };
        }
        const st = getStatusLineStatus({ paths });
        const nextMode = st.configured
          ? createCliSettingsStore(paths).update({ statusLine: { quotaMode: directQuotaMode, showQuota: true } }).statusLine.quotaMode
          : enableStatusLine({ paths, quotaMode: directQuotaMode, showQuota: true }).config.quotaMode;
        const desc = nextMode === 'both' ? '5h + 周额度同时显示' : (nextMode === '5h' ? '仅显示 5 小时额度' : '仅显示周额度');
        return { handled: true, ok: true, markdown: `✅ 已切换底部状态栏额度显示模式为 \`${nextMode}\`（${desc}）。` };
      }
      return { handled: true, ok: false, markdown: '⚠️ 用法：`:pt statusline status|on|off|compact|bar|quota both|5h|weekly`' };
    }

    if (cmd === 'config') {
      const store = createCliSettingsStore(paths);
      const key = positionals[1];
      const val = positionals[2];
      if (!key) {
        return { handled: true, ok: true, markdown: `\`\`\`json\n${JSON.stringify(store.get(), null, 2)}\n\`\`\`` };
      }
      if (val === undefined) {
        const cur = store.get();
        const value = key.startsWith('contextHook.')
          ? cur.contextHook[key.slice('contextHook.'.length)]
          : (key.startsWith('statusLine.') ? cur.statusLine[key.slice('statusLine.'.length)] : cur[key]);
        return { handled: true, ok: true, markdown: `\`${key}\` = \`${JSON.stringify(value)}\`` };
      }
      const patch = {};
      if (['currency', 'pricingMode', 'defaultRange', 'defaultSource'].includes(key)) {
        patch[key] = val;
      } else if (key.startsWith('contextHook.')) {
        const subKey = key.slice('contextHook.'.length);
        const parsedVal = val === 'true' ? true : val === 'false' ? false : (/^\d+$/.test(val) ? Number(val) : val);
        patch.contextHook = { [subKey]: parsedVal };
      } else if (key.startsWith('statusLine.')) {
        const subKey = key.slice('statusLine.'.length);
        if (subKey === 'quotaMode') {
          const parsedMode = parseQuotaMode(val);
          if (!parsedMode) {
            return { handled: true, ok: false, markdown: `⚠️ 不支持的配额显示模式 \`${val}\`，可选：\`both\` / \`5h\` / \`weekly\`` };
          }
          patch.statusLine = { quotaMode: parsedMode };
        } else {
          const parsedVal = val === 'true' ? true : val === 'false' ? false : (/^\d+$/.test(val) ? Number(val) : val);
          patch.statusLine = { [subKey]: parsedVal };
        }
      } else {
        return { handled: true, ok: false, markdown: `⚠️ 不支持的配置项 \`${key}\`` };
      }
      const next = store.update(patch);
      return { handled: true, ok: true, markdown: `✅ 已更新 \`${key}\`：\n\`\`\`json\n${JSON.stringify(next, null, 2)}\n\`\`\`` };
    }

    return { handled: true, ok: false, markdown: `⚠️ 未知命令 \`${cmd}\`，输入 \`:pt help\` 查看可用命令。` };
  } catch (error) {
    return { handled: true, ok: false, markdown: `⚠️ 执行失败：${error?.message || error}` };
  }
}
