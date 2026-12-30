import { readFileSync } from 'node:fs';
import { createCliAccountsManager, formatAccountList, formatAccountStatus } from './accounts.mjs';
import {
  disableContextHook,
  enableContextHook,
  evaluateContextHook,
  getContextHookStatus
} from './context-hook.mjs';
import { createStyler } from './format.mjs';
import { createCliSettingsStore, parseQuotaMode, resolveCliPaths } from './paths.mjs';
import { getAgyPluginStatus, installAgyPlugin, uninstallAgyPlugin } from './plugin.mjs';
import {
  buildPreviewPayload,
  disableStatusLine,
  enableStatusLine,
  getStatusLineStatus,
  renderStatusLine
} from './statusline.mjs';
import {
  collectSessionReport,
  collectStatsReport,
  formatSessionReport,
  formatStatsReport,
  resolveCliConversation
} from './stats.mjs';

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export function parseArgs(argv = []) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq > 2) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next != null && !next.startsWith('-') && !isBooleanFlag(key)) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (token === '-h') {
      flags.help = true;
    } else if (token === '-v') {
      flags.version = true;
    } else if (token === '-j') {
      flags.json = true;
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function isBooleanFlag(key) {
  return new Set([
    'help', 'version', 'json', 'today', 'yesterday', '24h', 'week', '7d', '30d', 'month', 'all',
    'by-project', 'requests', 'list', 'quota', 'force', 'no-restart', 'no-cost', 'no-mcp', 'no-auto-hint',
    'no-statusline', 'replace', 'stack', 'compact', 'bar', 'no-today', 'no-tokens', 'no-cache', 'no-quota', 'no-account',
    'keep-statusline', 'remove', 'color', 'no-color'
  ]).has(key);
}

function resolveRangeFromFlags(flags, fallback) {
  for (const key of ['today', 'yesterday', '24h', 'week', '7d', '30d', 'month', 'all']) {
    if (flags[key]) return key;
  }
  if (typeof flags.range === 'string') return flags.range;
  return fallback;
}

export function renderHelp() {
  return [
    `agy-pt v${PKG.version} (Agy CLI Powertools)`,
    '',
    '用法:',
    '  agy-pt <command> [subcommand] [options]',
    '',
    '命令:',
    '  stats [options]                 查看用量、Token 消耗与估算费用统计',
    '    --today | --24h | --week | --30d | --month | --all | --range <r>',
    '    --source <cli|app|all>        数据来源（默认 cli）',
    '    --currency <USD|CNY|...>      显示币种（默认跟随设置）',
    '    --pricing <standard|promo>    计费口径',
    '    --by-project                  同时显示按项目分布',
    '    --json                        以 JSON 输出',
    '',
    '  session [id|prefix] [options]   查看单个 CLI 会话的上下文占用、缓存命中与 Token 明细',
    '    --list                        列出最近会话',
    '    --requests                    输出末尾 15 次请求明细表',
    '    --source <cli|app>            数据来源（默认 cli）',
    '    --currency <USD|CNY|...>      显示币种',
    '    --json                        以 JSON 输出',
    '',
    '  account <subcommand>            多账号管理与安全切号（共用系统钥匙串凭据库）',
    '    status [--quota]              查看当前登录账号、槽位与 agy server 状态',
    '    list                          列出所有已保存账号',
    '    save [alias] [--note <text>]  保存当前登录账号到凭据槽位',
    '    switch <alias|email|id>       备份当前号 → 停 agy server → 切号 → 重启校验',
    '           [--no-restart] [--force]',
    '    add [alias] [--note <text>]   备份当前号并引导登录新账号入库',
    '    alias <target> <alias>        设置账号别名',
    '    note <target> <note>          设置账号备注',
    '    remove <target>               从槽位中移除账号并清理对应钥匙串槽位',
    '',
    '  plugin <subcommand>             安装/管理 agy 窗口内集成（底部图形状态栏 + :pt 零 Token 指令 + 自动提示 + MCP/Skill）',
    '    install [--mode summary|alert] [--warn 70] [--critical 85] [--quota-mode both|5h|weekly] [--no-statusline] [--replace] [--no-mcp] [--no-auto-hint]',
    '    status                        查看插件与底部状态栏集成状态',
    '    uninstall [--keep-statusline] 卸载插件目录（保留所有个人配置与账号数据）',
    '',
    '  statusline <subcommand>         管理 agy 输入框底部图形化状态栏 (~/.gemini/antigravity-cli/settings.json)',
    '    enable [--stack|--replace] [--compact|--bar] [--quota-mode both|5h|weekly] [--warn 70] [--critical 85] [--no-today] [--no-quota] [--no-account]',
    '    disable [--remove]            关闭（或移除）底部状态栏',
    '    status                        查看底部状态栏配置状态',
    '    preview [--width 120]         使用当前本地数据预览底部状态栏渲染效果',
    '',
    '  hook <subcommand>               管理对话内上下文 / 缓存提示 Hook (~/.gemini/config/hooks.json)',
    '    status                        查看 Hook 注册与配置状态',
    '    enable [--mode summary|alert] [--warn 70] [--critical 85] [--no-cost]',
    '    disable [--remove]            关闭（或移除）Hook',
    '    test [conversationId]         用真实 CLI 会话模拟运行并预览输出',
    '',
    '  config [key] [value]            查看或修改 CLI 配置 (currency / pricingMode / defaultRange / defaultSource)',
    ''
  ].join('\n');
}

export async function runCli(argv = process.argv.slice(2), {
  paths = resolveCliPaths(),
  stdout = text => process.stdout.write(`${text}\n`),
  stderr = text => process.stderr.write(`${text}\n`),
  accountsManager = null
} = {}) {
  const { positionals, flags } = parseArgs(argv);
  const color = flags['no-color'] ? false : (flags.color ? true : undefined);
  const s = createStyler(color);

  if (flags.version) {
    stdout(`agy-pt ${PKG.version}`);
    return 0;
  }
  const cmd = positionals[0];
  if (!cmd || flags.help && !positionals.length || cmd === 'help') {
    stdout(renderHelp());
    return 0;
  }

  try {
    if (cmd === 'stats') {
      const range = resolveRangeFromFlags(flags, undefined);
      const report = collectStatsReport({
        range,
        source: typeof flags.source === 'string' ? flags.source : undefined,
        currency: typeof flags.currency === 'string' ? flags.currency : undefined,
        pricingMode: typeof flags.pricing === 'string' ? flags.pricing : undefined,
        paths
      });
      if (flags.json) {
        stdout(JSON.stringify(report, null, 2));
      } else {
        stdout(formatStatsReport(report, { byProject: Boolean(flags['by-project']), color }));
      }
      return 0;
    }

    if (cmd === 'session' || cmd === 'sessions') {
      const source = typeof flags.source === 'string' ? flags.source : 'cli';
      const report = collectSessionReport({
        conversationId: positionals[1] || '',
        source,
        currency: typeof flags.currency === 'string' ? flags.currency : undefined,
        pricingMode: typeof flags.pricing === 'string' ? flags.pricing : undefined,
        paths
      });
      if (flags.json) {
        stdout(JSON.stringify(report, null, 2));
      } else {
        stdout(formatSessionReport(report, {
          showRequests: Boolean(flags.requests),
          listOnly: Boolean(flags.list) || cmd === 'sessions',
          color
        }));
      }
      return 0;
    }

    if (cmd === 'account' || cmd === 'accounts') {
      const mgr = accountsManager || createCliAccountsManager({ paths });
      const sub = positionals[1] || (cmd === 'accounts' ? 'list' : 'status');

      if (sub === 'status') {
        const status = mgr.getStatus({ includeQuota: Boolean(flags.quota) });
        if (flags.json) stdout(JSON.stringify(status, null, 2));
        else stdout(formatAccountStatus(status, { color }));
        return 0;
      }

      if (sub === 'list' || sub === 'ls') {
        const list = mgr.listAccounts();
        if (flags.json) stdout(JSON.stringify(list, null, 2));
        else stdout(formatAccountList(list, { color }));
        return 0;
      }

      if (sub === 'save') {
        const alias = positionals[2] || (typeof flags.alias === 'string' ? flags.alias : '');
        const note = typeof flags.note === 'string' ? flags.note : undefined;
        const result = mgr.saveCurrent({ alias, note });
        if (flags.json) {
          stdout(JSON.stringify(result, null, 2));
        } else {
          const tag = result.created ? '已新增并保存' : '已更新保存';
          stdout(s.green(`✓ ${tag}账号 ${result.account.email}${result.account.alias ? ` (${result.account.alias})` : ''} [${result.account.id}]`));
        }
        return 0;
      }

      if (sub === 'switch' || sub === 'use') {
        const target = positionals[2] || '';
        const result = mgr.switchAccount(target, {
          restartServer: !flags['no-restart'],
          force: Boolean(flags.force)
        });
        if (flags.json) {
          stdout(JSON.stringify(result, null, 2));
        } else if (result.unchanged) {
          stdout(s.cyan(`当前已是账号 ${result.account.email}${result.account.alias ? ` (${result.account.alias})` : ''}，无需切换。`));
        } else {
          stdout(s.green(`✓ 已切换至 ${result.account.email}${result.account.alias ? ` (${result.account.alias})` : ''}`));
          if (result.backedUpEmail) stdout(`  已自动备份原账号凭据: ${result.backedUpEmail}`);
          if (result.serverWasRunning) {
            stdout(`  共享 agy server: ${result.serverRestarted ? s.green('已重启并恢复') : s.yellow('请手动执行 agy server restart')}`);
          }
          if (result.desktopWarning) {
            stdout(s.yellow('  提示: 检测到桌面端 Antigravity 正在运行，如需桌面端同步新账号请重启桌面客户端。'));
          }
        }
        return 0;
      }

      if (sub === 'add') {
        const alias = positionals[2] || (typeof flags.alias === 'string' ? flags.alias : '');
        const note = typeof flags.note === 'string' ? flags.note : undefined;
        const result = mgr.addAccountInteractive({ alias, note });
        if (flags.json) stdout(JSON.stringify(result, null, 2));
        else stdout(s.green(`✓ 已添加并保存新账号 ${result.added.email}${result.added.alias ? ` (${result.added.alias})` : ''}`));
        return 0;
      }

      if (sub === 'alias') {
        const result = mgr.setAlias(positionals[2], positionals[3] ?? '');
        if (flags.json) stdout(JSON.stringify(result, null, 2));
        else stdout(s.green(`✓ 已更新 ${result.account.email} 别名为 "${result.account.alias}"`));
        return 0;
      }

      if (sub === 'note') {
        const result = mgr.setNote(positionals[2], positionals.slice(3).join(' '));
        if (flags.json) stdout(JSON.stringify(result, null, 2));
        else stdout(s.green(`✓ 已更新 ${result.account.email} 备注`));
        return 0;
      }

      if (sub === 'remove' || sub === 'rm') {
        const result = mgr.removeAccount(positionals[2]);
        if (flags.json) stdout(JSON.stringify(result, null, 2));
        else stdout(s.green(`✓ 已移除账号槽位 ${result.removed.email} [${result.removed.id}]`));
        return 0;
      }

      throw new Error(`未知 account 子命令 "${sub}"，可选：status, list, save, switch, add, alias, note, remove`);
    }

    if (cmd === 'plugin') {
      const sub = positionals[1] || 'status';

      if (sub === 'status') {
        const status = getAgyPluginStatus({ paths });
        if (flags.json) {
          stdout(JSON.stringify(status, null, 2));
        } else {
          stdout(s.bold('Agy CLI 插件集成状态'));
          stdout(`  安装状态: ${status.installed ? s.green(`已安装 (v${status.version})`) : s.dim('未安装（运行 agy-pt plugin install 一键启用）')}`);
          stdout(`  插件目录: ${status.pluginDir}`);
          if (status.installed) {
            stdout(`  集成组件: Hooks=${status.hasHooks ? '✓' : '-'} · MCP=${status.hasMcp ? '✓' : '-'} · Skill=${status.hasSkill ? '✓' : '-'} · StatusLine=${status.statusLine?.enabled ? '✓' : '-'}`);
          }
          stdout(`  自动提示: ${status.autoHint.enabled ? s.green(`开启 (${status.autoHint.mode}, warn=${status.autoHint.warnPercent}%, critical=${status.autoHint.criticalPercent}%)`) : s.dim('关闭（:pt 快捷命令仍可用）')}`);
          stdout(`  底部状态栏: ${status.statusLine?.enabled ? s.green(`开启 (${status.statusLine.stackWithDefault ? '叠加在原生栏下方' : '替换原生栏'})`) : s.dim('未启用（运行 agy-pt statusline enable 开启）')}`);
        }
        return 0;
      }

      if (sub === 'install') {
        const result = installAgyPlugin({
          paths,
          enableAutoHint: !flags['no-auto-hint'],
          enableMcp: !flags['no-mcp'],
          enableStatusLine: !flags['no-statusline'],
          stackWithDefault: flags.replace ? false : (flags.stack ? true : undefined),
          mode: typeof flags.mode === 'string' ? flags.mode : undefined,
          warnPercent: flags.warn != null ? Number(flags.warn) : undefined,
          criticalPercent: flags.critical != null ? Number(flags.critical) : undefined,
          quotaMode: typeof flags['quota-mode'] === 'string' ? flags['quota-mode'] : undefined
        });
        if (flags.json) {
          stdout(JSON.stringify(result, null, 2));
        } else {
          stdout(s.green(`✓ 已将 Agy CLI Powertools v${result.version} 集成到 agy`));
          stdout(`  插件目录: ${result.pluginDir}`);
          stdout(`  已启用能力:`);
          stdout(`    1. 输入框底部图形化状态栏: ${result.statusLineEnabled ? `开启 (${result.statusLine.stackWithDefault ? '叠加在原生栏下方' : '替换原生栏'})` : '已跳过'}`);
          stdout(`    2. 窗口内零 Token 快捷命令: 在 agy 对话框直接输入 :pt stats / :pt session / :pt account list`);
          stdout(`    3. 每轮自动上下文/缓存提示: ${result.config.enabled ? `开启 (${result.config.mode})` : '关闭'}`);
          stdout(`    4. 自然语言 MCP + Skill: ${result.mcpEnabled ? '已启用（可直接问“今天花了多少 Token”）' : '已跳过'}`);
          if (result.ephemeralWarning) {
            stdout(s.yellow(`  注意: ${result.ephemeralWarning}`));
          }
          stdout(s.dim('  提示: 在当前 agy 中运行 /statusline enable 可立即刷新底部状态栏；重开 agy 后全部插件能力生效。'));
        }
        return 0;
      }

      if (sub === 'uninstall' || sub === 'remove') {
        const result = uninstallAgyPlugin({ paths, keepStatusLine: Boolean(flags['keep-statusline']) });
        if (flags.json) stdout(JSON.stringify(result, null, 2));
        else {
          const parts = [];
          if (result.removed) parts.push(`插件目录 ${result.pluginDir}`);
          if (result.statusLineRemoved) parts.push('底部状态栏配置');
          stdout(parts.length ? s.green(`✓ 已移除 ${parts.join(' 与 ')}`) : s.dim('插件尚未安装，无需卸载。'));
        }
        return 0;
      }

      throw new Error(`未知 plugin 子命令 "${sub}"，可选：install, status, uninstall`);
    }

    if (cmd === 'statusline' || cmd === 'sl') {
      const sub = positionals[1] || 'status';

      if (sub === 'status') {
        const status = getStatusLineStatus({ paths });
        if (flags.json) {
          stdout(JSON.stringify(status, null, 2));
        } else {
          stdout(s.bold('Agy CLI 输入框底部图形化状态栏 (statusLine)'));
          stdout(`  当前状态: ${status.enabled ? s.green(status.managedByUs ? '已启用 (agy-pt)' : '已启用 (自定义脚本)') : s.dim('未启用')}`);
          stdout(`  显示模式: ${status.stackWithDefault ? '叠加在原生状态栏下方 (stack_with_default=true)' : '替换原生状态栏'}`);
          stdout(`  样式选项: style=${status.config.style} · barWidth=${status.config.barWidth} · quotaMode=${status.config.quotaMode} · warn=${status.config.warnPercent}% · critical=${status.config.criticalPercent}%`);
          stdout(`  配置文件: ${status.settingsPath}`);
        }
        return 0;
      }

      if (sub === 'enable' || sub === 'on') {
        const result = enableStatusLine({
          paths,
          stackWithDefault: flags.replace ? false : (flags.stack ? true : undefined),
          style: flags.compact ? 'compact' : (flags.bar ? 'bar' : undefined),
          barWidth: flags['bar-width'] != null ? Number(flags['bar-width']) : undefined,
          warnPercent: flags.warn != null ? Number(flags.warn) : undefined,
          criticalPercent: flags.critical != null ? Number(flags.critical) : undefined,
          quotaMode: typeof flags['quota-mode'] === 'string' ? flags['quota-mode'] : undefined,
          showTodayCost: flags['no-today'] ? false : undefined,
          showSessionTokens: flags['no-tokens'] ? false : undefined,
          showCache: flags['no-cache'] ? false : undefined,
          showQuota: flags['no-quota'] ? false : (typeof flags['quota-mode'] === 'string' ? true : undefined),
          showAccount: flags['no-account'] ? false : undefined
        });
        if (flags.json) {
          stdout(JSON.stringify(result, null, 2));
        } else {
          stdout(s.green(`✓ 已启用 agy 输入框底部图形化状态栏 (${result.stackWithDefault ? '叠加在原生栏下方' : '替换原生栏'})`));
          stdout(`  写入配置: ${result.settingsPath}`);
          const sample = renderStatusLine(buildPreviewPayload({ paths, width: process.stdout?.columns || 120 }), {
            paths,
            color: color !== false
          });
          if (sample) stdout(`  渲染预览: ${sample}`);
          if (result.ephemeralWarning) stdout(s.yellow(`  注意: ${result.ephemeralWarning}`));
          stdout(s.dim('  提示: 重开 agy，或在当前 agy 输入框执行 /statusline enable 即可立即显示。'));
        }
        return 0;
      }

      if (sub === 'disable' || sub === 'off') {
        const result = disableStatusLine({ paths, removeEntry: Boolean(flags.remove) });
        if (flags.json) stdout(JSON.stringify(result, null, 2));
        else stdout(result.changed ? s.green(`✓ 已${result.removed ? '移除' : '关闭'}底部图形化状态栏 (${result.settingsPath})`) : s.dim('底部状态栏尚未配置，无需关闭。'));
        return 0;
      }

      if (sub === 'preview' || sub === 'test') {
        const width = flags.width != null ? Number(flags.width) : (process.stdout?.columns || 120);
        const payload = buildPreviewPayload({ paths, width });
        const line = renderStatusLine(payload, { paths, color: color !== false });
        if (flags.json) stdout(JSON.stringify({ payload, line }, null, 2));
        else stdout(line);
        return 0;
      }

      throw new Error(`未知 statusline 子命令 "${sub}"，可选：status, enable, disable, preview`);
    }

    if (cmd === 'hook') {
      const sub = positionals[1] || 'status';

      if (sub === 'status') {
        const status = getContextHookStatus({ paths });
        if (flags.json) {
          stdout(JSON.stringify(status, null, 2));
        } else {
          stdout(s.bold('对话内上下文 / 缓存提示 Hook 状态'));
          stdout(`  注册状态: ${status.registered ? (status.hookEnabled ? s.green('已启用') : s.yellow('已注册但未启用')) : s.dim('未注册')}`);
          stdout(`  配置开关: ${status.settingsEnabled ? s.green('开启') : s.dim('关闭')}`);
          stdout(`  模式阈值: mode=${status.config.mode} · warn=${status.config.warnPercent}% · critical=${status.config.criticalPercent}% · showCost=${status.config.showCost}`);
          stdout(`  Hook 文件: ${status.hooksPath}`);
        }
        return 0;
      }

      if (sub === 'enable') {
        const result = enableContextHook({
          mode: typeof flags.mode === 'string' ? flags.mode : undefined,
          warnPercent: flags.warn != null ? Number(flags.warn) : undefined,
          criticalPercent: flags.critical != null ? Number(flags.critical) : undefined,
          showCost: flags['no-cost'] ? false : undefined,
          paths
        });
        if (flags.json) {
          stdout(JSON.stringify(result, null, 2));
        } else {
          stdout(s.green(`✓ 已启用对话内上下文/缓存提示 Hook (mode=${result.config.mode}, warn=${result.config.warnPercent}%, critical=${result.config.criticalPercent}%)`));
          stdout(`  写入位置: ${result.hooksPath}`);
          if (result.ephemeralWarning) {
            stdout(s.yellow(`  注意: ${result.ephemeralWarning}`));
          }
          stdout(s.dim('  提示: 新开或继续 agy 会话即可生效（不消耗模型上下文 Token）。'));
        }
        return 0;
      }

      if (sub === 'disable') {
        const result = disableContextHook({ paths, removeEntry: Boolean(flags.remove) });
        if (flags.json) stdout(JSON.stringify(result, null, 2));
        else stdout(s.green(`✓ 已关闭对话内上下文/缓存提示 Hook (${result.hooksPath})`));
        return 0;
      }

      if (sub === 'test') {
        const { conversation } = resolveCliConversation(positionals[2] || '', { dataDir: paths.cliDataDir });
        if (!conversation) throw new Error(`未在 ${paths.cliDataDir} 中找到 CLI 会话记录`);
        const settings = createCliSettingsStore(paths).get();
        const evaluated = evaluateContextHook({
          conversationId: conversation.conversationId,
          transcriptPath: `${paths.cliDataDir}/brain/${conversation.conversationId}/.system_generated/logs/transcript.jsonl`,
          artifactDirectoryPath: `${paths.cliDataDir}/brain/${conversation.conversationId}`,
          hookEventName: 'PostInvocation'
        }, {
          paths,
          settingsOverride: {
            ...settings,
            contextHook: {
              ...settings.contextHook,
              enabled: true,
              ...(typeof flags.mode === 'string' ? { mode: flags.mode } : {})
            }
          },
          persistState: false
        });
        if (flags.json) {
          stdout(JSON.stringify(evaluated, null, 2));
        } else {
          stdout(s.bold(`Hook 模拟测试 · ${conversation.conversationId}`));
          if (evaluated.preview) {
            stdout(`  预览内容: ${evaluated.preview}`);
          }
          if (evaluated.skipped) {
            stdout(`  触发判定: ${s.yellow(`跳过 (${evaluated.skipped})`)}`);
          } else {
            stdout(`  触发判定: ${s.green('注入 user_markdown (0 模型上下文消耗)')}`);
          }
        }
        return 0;
      }

      throw new Error(`未知 hook 子命令 "${sub}"，可选：status, enable, disable, test`);
    }

    if (cmd === 'config') {
      const store = createCliSettingsStore(paths);
      const key = positionals[1];
      const val = positionals[2];
      if (!key) {
        const current = store.get();
        stdout(JSON.stringify(current, null, 2));
        return 0;
      }
      if (val === undefined) {
        const current = store.get();
        const value = key.startsWith('contextHook.')
          ? current.contextHook[key.slice('contextHook.'.length)]
          : (key.startsWith('statusLine.') ? current.statusLine[key.slice('statusLine.'.length)] : current[key]);
        stdout(JSON.stringify(value));
        return 0;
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
          if (!parsedMode) throw new Error(`不支持的配额显示模式 "${val}"，可选：both, 5h, weekly`);
          patch.statusLine = { quotaMode: parsedMode };
        } else {
          const parsedVal = val === 'true' ? true : val === 'false' ? false : (/^\d+$/.test(val) ? Number(val) : val);
          patch.statusLine = { [subKey]: parsedVal };
        }
      } else {
        throw new Error(`不支持的配置项 "${key}"`);
      }
      const next = store.update(patch);
      stdout(JSON.stringify(next, null, 2));
      return 0;
    }

    throw new Error(`未知命令 "${cmd}"，请运行 agy-pt --help 查看帮助`);
  } catch (error) {
    stderr(s.red(`错误: ${error?.message || error}`));
    return 1;
  }
}
