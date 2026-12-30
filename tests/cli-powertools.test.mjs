import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createCliAccountsManager,
  parseAgyLoginStatus,
  parseAgyServerStatus
} from '../cli/accounts.mjs';
import {
  buildContextHintMarkdown,
  CONTEXT_HOOK_KEY,
  disableContextHook,
  enableContextHook,
  evaluateContextHook,
  getContextHookStatus,
  inferDataDirFromPayload,
  isCliProductDir,
  isEphemeralNpxPath
} from '../cli/context-hook.mjs';
import { formatTokens, renderProgressBar, visibleLength } from '../cli/format.mjs';
import { executeInChatCommand, parseInChatCommand } from '../cli/in-chat.mjs';
import { parseArgs, runCli } from '../cli/index.mjs';
import { createCliSettingsStore, resolveCliPaths } from '../cli/paths.mjs';
import { getAgyPluginStatus, installAgyPlugin, uninstallAgyPlugin } from '../cli/plugin.mjs';
import { attachPricing, resolveRangePreset } from '../cli/stats.mjs';
import {
  disableStatusLine,
  enableStatusLine,
  getStatusLineStatus,
  renderGraphicalBar,
  renderStatusLine,
  selectPrimaryQuotaPool,
  selectQuotaPools
} from '../cli/statusline.mjs';
import { handleMcpRequest } from '../scripts/cli-mcp-server.mjs';

function makeTempPaths(t) {
  const root = mkdtempSync(join(tmpdir(), 'agy-pt-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const paths = resolveCliPaths({
    home: root,
    env: {
      ANTIGRAVITY_CLI_DATA_DIR: join(root, '.gemini', 'antigravity-cli'),
      ANTIGRAVITY_APP_DATA_DIR: join(root, '.gemini', 'antigravity'),
      AGY_PT_DATA_DIR: join(root, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools')
    }
  });
  mkdirSync(paths.cliDataDir, { recursive: true });
  mkdirSync(paths.pluginDataDir, { recursive: true });
  mkdirSync(paths.globalConfigDir, { recursive: true });
  return { root, paths };
}

function makeMockVault(initialActive = null) {
  let active = initialActive ? { ...initialActive } : null;
  const slots = new Map();
  return {
    supported: true,
    backend: 'mock-vault',
    probe: () => ({ supported: true, backend: 'mock-vault' }),
    inspectActive: () => active ? { exists: true, ...active } : { exists: false, email: '', hash: '', refreshHash: '' },
    inspectSaved: id => slots.has(id) ? { exists: true, ...slots.get(id) } : { exists: false, email: '', hash: '', refreshHash: '' },
    saveActiveTo(id, { expectedEmail } = {}) {
      if (!active) return { ok: false, error: 'no active credential' };
      if (expectedEmail && active.email.toLowerCase() !== expectedEmail.toLowerCase()) {
        return { ok: false, error: 'email mismatch' };
      }
      slots.set(id, { ...active });
      return { ok: true, hash: active.hash, refreshHash: active.refreshHash };
    },
    restoreToActive(id, { expectedEmail } = {}) {
      const slot = slots.get(id);
      if (!slot) return { ok: false, error: 'missing slot' };
      if (expectedEmail && slot.email.toLowerCase() !== expectedEmail.toLowerCase()) {
        return { ok: false, error: 'email mismatch' };
      }
      active = { ...slot };
      return { ok: true, hash: slot.hash, refreshHash: slot.refreshHash };
    },
    removeSaved(id) {
      slots.delete(id);
      return { ok: true };
    },
    _setActive(next) {
      active = next ? { ...next } : null;
    }
  };
}

test('CLI arg parsing, formatting, and range presets', () => {
  const parsed = parseArgs(['stats', '--week', '--source', 'all', '--currency=CNY', '--by-project', '--json']);
  assert.deepEqual(parsed.positionals, ['stats']);
  assert.equal(parsed.flags.week, true);
  assert.equal(parsed.flags.source, 'all');
  assert.equal(parsed.flags.currency, 'CNY');
  assert.equal(parsed.flags['by-project'], true);
  assert.equal(parsed.flags.json, true);

  assert.equal(resolveRangePreset('7d'), 'week');
  assert.equal(resolveRangePreset('today'), 'today');
  assert.throws(() => resolveRangePreset('bogus'), /不支持的时间范围/);

  assert.equal(formatTokens(126441), '126.4K');
  assert.equal(formatTokens(2468260), '2.47M');
  assert.equal(renderProgressBar(50, 10), '[#####-----]');

  const priced = attachPricing([
    { model: 'Gemini 4 Neon (High)', inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0 }
  ], [{ model: 'gemini-4-neon', input: 3, cache: 0.15, output: 15 }]);
  assert.equal(priced[0].costUsd, 3);
});

test('CLI settings store inherits desktop currency and persists local updates', t => {
  const { paths } = makeTempPaths(t);
  writeFileSync(paths.desktopSettingsPath, JSON.stringify({ currency: 'CNY', pricingMode: 'promo' }));
  const store = createCliSettingsStore(paths);
  assert.equal(store.get().currency, 'CNY');
  assert.equal(store.get().pricingMode, 'promo');

  // Inside `agy` CLI subshells, ANTIGRAVITY_APP_DATA_DIR is set to ~/.gemini/antigravity-cli.
  // resolveCliPaths must keep appDataDir distinct from cliDataDir so source='cli' works.
  const fakeHome = resolve(paths.home, 'fake-home');
  const cliEnvPaths = resolveCliPaths({
    home: fakeHome,
    env: { ANTIGRAVITY_APP_DATA_DIR: join(fakeHome, '.gemini', 'antigravity-cli') }
  });
  assert.equal(cliEnvPaths.cliDataDir, join(fakeHome, '.gemini', 'antigravity-cli'));
  assert.equal(cliEnvPaths.appDataDir, join(fakeHome, '.gemini', 'antigravity'));
  assert.equal(cliEnvPaths.pluginDataDir, join(fakeHome, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools'));

  store.update({ currency: 'USD', contextHook: { enabled: true, mode: 'alert', warnPercent: 75 } });
  const reloaded = store.get();
  assert.equal(reloaded.currency, 'USD');
  assert.equal(reloaded.contextHook.enabled, true);
  assert.equal(reloaded.contextHook.mode, 'alert');
  assert.equal(reloaded.contextHook.warnPercent, 75);
});

test('Multi-account save, list, safe switch with agy server stop/start, and active-turn guard', t => {
  const { paths } = makeTempPaths(t);
  assert.deepEqual(parseAgyLoginStatus('Signed in as alice@example.com (Google OAuth).'), {
    signedIn: true,
    email: 'alice@example.com',
    raw: 'Signed in as alice@example.com (Google OAuth).'
  });
  assert.equal(parseAgyServerStatus('Status: inactive').running, false);
  assert.deepEqual(parseAgyServerStatus('Status: running\nPID: 1234\nActive turns: 2'), {
    running: true,
    activeTurns: 2,
    raw: 'Status: running\nPID: 1234\nActive turns: 2'
  });

  const vault = makeMockVault({ email: 'alice@example.com', hash: 'aaaa11112222', refreshHash: 'rrrr11112222' });
  let serverRunning = true;
  let activeTurns = 0;
  const cmdLog = [];
  const mgr = createCliAccountsManager({
    paths,
    vault,
    isDesktopRunning: () => false,
    runCommand(cmd, args) {
      cmdLog.push([cmd, ...args].join(' '));
      if (args[0] === 'login' && args[1] === '--status') {
        const cur = vault.inspectActive();
        return { status: cur.exists ? 0 : 1, stdout: cur.exists ? `Signed in as ${cur.email} (Google OAuth).\n` : '', stderr: '' };
      }
      if (args[0] === 'server' && args[1] === 'status') {
        return {
          status: 0,
          stdout: serverRunning ? `Status: running\nPID: 999\nActive turns: ${activeTurns}\n` : 'Status: inactive\n',
          stderr: ''
        };
      }
      if (args[0] === 'server' && args[1] === 'stop') {
        serverRunning = false;
        return { status: 0, stdout: 'stopped\n', stderr: '' };
      }
      if (args[0] === 'server' && args[1] === 'start') {
        serverRunning = true;
        return { status: 0, stdout: 'started\n', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    }
  });

  const s1 = mgr.saveCurrent({ alias: 'work', note: 'Primary account' });
  assert.equal(s1.created, true);
  assert.equal(s1.account.email, 'alice@example.com');

  // Simulate logging into a second account and saving it.
  vault._setActive({ email: 'bob@example.com', hash: 'bbbb33334444', refreshHash: 'rrrr33334444' });
  const s2 = mgr.saveCurrent({ alias: 'personal' });
  assert.equal(s2.created, true);
  assert.equal(mgr.listAccounts().accounts.length, 2);

  // Guard: refuse to switch when active turns exist without --force.
  activeTurns = 1;
  assert.throws(() => mgr.switchAccount('work'), /活跃任务/);

  // Clear active turns and perform safe switch back to 'work' (alice).
  activeTurns = 0;
  cmdLog.length = 0;
  const switched = mgr.switchAccount('work');
  assert.equal(switched.ok, true);
  assert.equal(switched.unchanged, false);
  assert.equal(switched.account.email, 'alice@example.com');
  assert.equal(switched.backedUpEmail, 'bob@example.com');
  assert.equal(switched.serverRestarted, true);
  assert.equal(vault.inspectActive().email, 'alice@example.com');
  assert.ok(cmdLog.includes('agy server stop'));
  assert.ok(cmdLog.includes('agy server start'));
  assert.ok(cmdLog.indexOf('agy server stop') < cmdLog.indexOf('agy server start'));

  // Alias, note, remove
  mgr.setAlias('personal', 'home');
  mgr.setNote('home', 'Weekend quota');
  const afterEdit = mgr.listAccounts().accounts.find(a => a.email === 'bob@example.com');
  assert.equal(afterEdit.alias, 'home');
  assert.equal(afterEdit.note, 'Weekend quota');

  mgr.removeAccount('home');
  assert.equal(mgr.listAccounts().accounts.length, 1);
});

test('Context hook registration preserves existing global hooks and builds strict protojson output', t => {
  const { paths } = makeTempPaths(t);
  writeFileSync(paths.globalHooksPath, JSON.stringify({ 'my-existing-hook': { enabled: true, Stop: [] } }, null, 2));

  const enabled = enableContextHook({
    mode: 'summary',
    warnPercent: 70,
    criticalPercent: 85,
    paths,
    nodePath: '/usr/local/bin/node',
    scriptPath: '/tmp/cli-context-hook.mjs'
  });
  assert.equal(enabled.ok, true);

  const hooksJson = JSON.parse(readFileSync(paths.globalHooksPath, 'utf8'));
  assert.ok(hooksJson['my-existing-hook'], 'existing user hook must be preserved');
  assert.equal(hooksJson[CONTEXT_HOOK_KEY].enabled, true);
  assert.equal(hooksJson[CONTEXT_HOOK_KEY].PostInvocation.length, 1);
  assert.equal(hooksJson[CONTEXT_HOOK_KEY].PreInvocation.length, 1);

  const status = getContextHookStatus({ paths });
  assert.equal(status.registered, true);
  assert.equal(status.hookEnabled, true);
  assert.equal(status.settingsEnabled, true);

  assert.equal(isEphemeralNpxPath('/Users/u/.npm/_npx/1234/node_modules/agy-cli-powertools/scripts/cli-context-hook.mjs'), true);
  assert.equal(isEphemeralNpxPath('/usr/local/lib/node_modules/agy-cli-powertools/scripts/cli-context-hook.mjs'), false);
  const npxRes = enableContextHook({
    paths,
    nodePath: '/usr/local/bin/node',
    scriptPath: '/Users/u/.npm/_npx/abc/node_modules/agy-cli-powertools/scripts/cli-context-hook.mjs'
  });
  assert.match(npxRes.ephemeralWarning, /npm i -g/);

  disableContextHook({ paths });
  const afterDisable = getContextHookStatus({ paths });
  assert.equal(afterDisable.hookEnabled, false);
  assert.equal(afterDisable.settingsEnabled, false);

  // Markdown formatting and product dir detection
  assert.equal(inferDataDirFromPayload({
    transcriptPath: '/Users/u/.gemini/antigravity-cli/brain/abc/.system_generated/logs/transcript.jsonl'
  }), '/Users/u/.gemini/antigravity-cli');
  assert.equal(isCliProductDir('/Users/u/.gemini/antigravity-cli'), true);
  assert.equal(isCliProductDir('/Users/u/.gemini/antigravity'), false);

  const built = buildContextHintMarkdown({
    parsed: {
      contextWindow: { usedTokens: 450_000, maxTokens: 512_000, usedPercent: 87.9 },
      telemetry: { cacheHitPercent: 91.2 },
      requests: [{ model: 'Gemini 4 Neon (High)', inputTokens: 3000, cacheReadTokens: 120000, outputTokens: 800 }]
    },
    latestRequest: { model: 'Gemini 4 Neon (High)', inputTokens: 3000, cacheReadTokens: 120000, outputTokens: 800, cacheHitPercent: 97.6 },
    latestAnomaly: { reason: 'drop' },
    latestRoutingSwitch: null,
    settings: { currency: 'USD', pricingMode: 'standard', contextHook: { warnPercent: 70, criticalPercent: 85, showCost: true } },
    rates: [{ model: 'gemini-4-neon', input: 3, cache: 0.15, output: 15 }]
  });
  assert.equal(built.level, 'critical');
  assert.match(built.markdown, /87\.9%/);
  assert.match(built.markdown, /\/compact/);
  assert.match(built.markdown, /缓存回落/);

  // Non-CLI session is skipped
  const desktopSkip = evaluateContextHook({
    conversationId: 'conv-1',
    transcriptPath: '/Users/u/.gemini/antigravity/brain/conv-1/.system_generated/logs/transcript.jsonl'
  }, { paths, settingsOverride: { contextHook: { enabled: true } } });
  assert.deepEqual(desktopSkip.output, {});
  assert.equal(desktopSkip.skipped, 'non-cli-session');
});

test('runCli handles help, config, and hook status cleanly', async t => {
  const { paths } = makeTempPaths(t);
  const out = [];
  const err = [];
  const code1 = await runCli(['--help'], { paths, stdout: s => out.push(s), stderr: s => err.push(s) });
  assert.equal(code1, 0);
  assert.match(out.join('\n'), /agy-pt/);

  out.length = 0;
  const code2 = await runCli(['config', 'currency', 'CNY'], { paths, stdout: s => out.push(s), stderr: s => err.push(s) });
  assert.equal(code2, 0);
  assert.equal(JSON.parse(out.join('\n')).currency, 'CNY');

  out.length = 0;
  const code3 = await runCli(['hook', 'status', '--json'], { paths, stdout: s => out.push(s), stderr: s => err.push(s) });
  assert.equal(code3, 0);
  assert.equal(JSON.parse(out.join('\n')).registered, false);
  assert.equal(err.length, 0);
});

test('In-chat :pt commands intercept PreInvocation with zero model tokens and Markdown output', t => {
  const { paths } = makeTempPaths(t);
  assert.equal(parseInChatCommand('hello world'), null);
  assert.deepEqual(parseInChatCommand(':pt stats --week --currency CNY').argv, ['stats', '--week', '--currency', 'CNY']);
  assert.deepEqual(parseInChatCommand(':pt account save main --note "Primary work"').argv, ['account', 'save', 'main', '--note', 'Primary work']);

  const helpRes = executeInChatCommand(':pt help', { paths });
  assert.equal(helpRes.handled, true);
  assert.equal(helpRes.ok, true);
  assert.match(helpRes.markdown, /:pt stats/);

  // Works on PreInvocation even when auto-hint is disabled
  const hookRes = evaluateContextHook({
    conversationId: 'conv-inchat',
    transcriptPath: join(paths.cliDataDir, 'brain', 'conv-inchat', '.system_generated', 'logs', 'transcript.jsonl'),
    hookEventName: 'PreInvocation',
    invocationNum: 0,
    lastUserInput: ':pt hook status'
  }, { paths });
  assert.equal(hookRes.commandHandled, true);
  assert.equal(hookRes.output.terminationBehavior, 'terminate');
  assert.equal(hookRes.output.injectSteps.length, 1);
  assert.equal(hookRes.output.injectSteps[0].systemMessage.systemMessage, '');
  assert.match(hookRes.output.injectSteps[0].systemMessage.metadata.user_markdown, /自动上下文\/缓存提示/);

  // Toggle auto-hint from inside chat
  const toggleRes = executeInChatCommand(':pt hook mode alert', { paths });
  assert.equal(toggleRes.ok, true);
  assert.equal(createCliSettingsStore(paths).get().contextHook.mode, 'alert');
  assert.equal(createCliSettingsStore(paths).get().contextHook.enabled, true);
});

test('Stdio MCP server handles initialize, tools/list, and tools/call cleanly', t => {
  const { paths } = makeTempPaths(t);
  const initResp = handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, { paths });
  assert.equal(initResp.result.serverInfo.name, 'agy-cli-powertools');

  const listResp = handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { paths });
  const names = listResp.result.tools.map(tool => tool.name);
  assert.deepEqual(names, ['pt_stats', 'pt_session', 'pt_account_status', 'pt_account_list']);

  const vault = makeMockVault({ email: 'mcp@example.com', hash: '111122223333', refreshHash: '444455556666' });
  const mgr = createCliAccountsManager({
    paths,
    vault,
    isDesktopRunning: () => false,
    runCommand: () => ({ status: 0, stdout: 'Status: inactive\n', stderr: '' })
  });
  mgr.saveCurrent({ alias: 'mcp-main' });

  const callResp = handleMcpRequest({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'pt_account_list', arguments: {} }
  }, { paths, accountsManager: mgr });
  assert.equal(callResp.result.isError, false);
  const payload = JSON.parse(callResp.result.content[0].text);
  assert.equal(payload.accounts.length, 1);
  assert.equal(payload.accounts[0].alias, 'mcp-main');
});

test('Plugin installer creates native agy plugin, deduplicates global hook, and uninstalls cleanly', t => {
  const { paths } = makeTempPaths(t);
  // Pre-seed global hook to ensure plugin install removes the duplicate entry.
  enableContextHook({ paths, nodePath: '/usr/local/bin/node', scriptPath: '/tmp/hook.mjs' });
  assert.equal(getContextHookStatus({ paths }).registered, true);

  const installed = installAgyPlugin({
    paths,
    nodePath: '/usr/local/bin/node',
    hookScriptPath: '/usr/local/lib/node_modules/agy-cli-powertools/scripts/cli-context-hook.mjs',
    mcpScriptPath: '/usr/local/lib/node_modules/agy-cli-powertools/scripts/cli-mcp-server.mjs',
    mode: 'alert',
    warnPercent: 75
  });
  assert.equal(installed.ok, true);
  assert.equal(existsSync(join(installed.pluginDir, 'plugin.json')), true);
  assert.equal(existsSync(join(installed.pluginDir, 'hooks.json')), true);
  assert.equal(existsSync(join(installed.pluginDir, 'mcp_config.json')), true);
  assert.equal(existsSync(join(installed.pluginDir, 'skills', 'agy-pt', 'SKILL.md')), true);
  // Duplicate global hook was cleaned up
  assert.equal(getContextHookStatus({ paths }).registered, false);

  const status = getAgyPluginStatus({ paths });
  assert.equal(status.installed, true);
  assert.equal(status.hasHooks, true);
  assert.equal(status.hasMcp, true);
  assert.equal(status.hasSkill, true);
  assert.equal(status.statusLine.enabled, true);
  assert.equal(status.statusLine.managedByUs, true);
  assert.equal(status.autoHint.mode, 'alert');

  const removed = uninstallAgyPlugin({ paths });
  assert.equal(removed.removed, true);
  assert.equal(removed.statusLineRemoved, true);
  assert.equal(getAgyPluginStatus({ paths }).installed, false);
  assert.equal(getStatusLineStatus({ paths }).configured, false);
});

test('Graphical statusLine renders ANSI progress bars, quota, costs, and adapts to terminal width', t => {
  const { paths } = makeTempPaths(t);
  mkdirSync(paths.pluginDataDir, { recursive: true });
  writeFileSync(paths.accountsPath, JSON.stringify({
    accounts: [{ id: 'acc-1', email: 'dev@example.com', alias: 'main' }]
  }), 'utf8');

  const bar = renderGraphicalBar(50, { width: 10, color: false });
  assert.equal(bar.length, 10);
  assert.equal(bar, '█████░░░░░');

  const pool = selectPrimaryQuotaPool({
    'gemini-weekly': { remaining_fraction: 0.92, reset_in_seconds: 5 * 86400 },
    'claude-weekly': { remaining_fraction: 0.35, reset_in_seconds: 2 * 3600 }
  }, 'gemini-4-neon');
  assert.equal(pool.key, 'gemini-weekly');

  // Regression: when both weekly and 5h buckets exist, 5h must be primary even if weekly has lower remaining_fraction or comes first
  const realisticQuota = {
    'gemini-weekly': { remaining_fraction: 0.51, reset_in_seconds: 31 * 3600 },
    'gemini-5h': { remaining_fraction: 0.85, reset_in_seconds: 3 * 3600 },
    '3p-weekly': { remaining_fraction: 1 },
    '3p-5h': { remaining_fraction: 1 },
    'gemini-disabled': { remaining_fraction: null, disabled: true }
  };
  assert.equal(selectPrimaryQuotaPool(realisticQuota, 'Gemini Carbon (High)').key, 'gemini-5h');
  assert.equal(selectPrimaryQuotaPool(realisticQuota, 'Gemini Helium').key, 'gemini-5h');
  assert.equal(selectPrimaryQuotaPool(realisticQuota, 'Orchestrator (Neon)').key, 'gemini-5h');
  assert.equal(selectPrimaryQuotaPool(realisticQuota, 'Claude Opus 5.5').key, '3p-5h');
  assert.equal(selectPrimaryQuotaPool(realisticQuota, 'Orchestrator (Claude Opus 5.5)').key, '3p-5h');

  const dualPools = selectQuotaPools(realisticQuota, 'Gemini Carbon (High)');
  assert.equal(dualPools.fiveHour?.key, 'gemini-5h');
  assert.equal(dualPools.weekly?.key, 'gemini-weekly');

  // Hint from agy model.quota_bucket resolves custom/future bucket prefixes accurately
  const hintedPools = selectQuotaPools({
    'gemini-5h': { remaining_fraction: 0.4 },
    'gemini-weekly': { remaining_fraction: 0.5 },
    'custom-tier-5h': { remaining_fraction: 0.72 },
    'custom-tier-weekly': { remaining_fraction: 0.9 }
  }, 'future-unknown-model', { quotaBucket: 'custom-tier-5h' });
  assert.equal(hintedPools.fiveHour?.key, 'custom-tier-5h');
  assert.equal(hintedPools.weekly?.key, 'custom-tier-weekly');

  const samplePayload = {
    conversation_id: 'conv-resume-1',
    terminal_width: 145,
    model: { id: 'gemini-4-neon', display_name: 'Gemini 4 Neon' },
    context_window: {
      used_percentage: 24.5,
      context_window_size: 512000,
      total_input_tokens: 150000,
      total_output_tokens: 12000,
      current_usage: {
        input_tokens: 5000,
        cache_read_input_tokens: 120000,
        output_tokens: 600
      }
    },
    cost: { total_usd: 0.42 },
    quota: {
      'gemini-weekly': { remaining_fraction: 0.92, reset_in_seconds: 5 * 86400 }
    },
    email: 'dev@example.com',
    plan_tier: 'Pro'
  };
  const todaySummary = {
    currency: 'USD',
    fxRates: {},
    totals: { costUsd: 12.34, cacheSavingsUsd: 88.5, cacheHitPercent: 95.1 }
  };

  // Seed persisted transcript for conv-resume-1 so resumed conversation accumulates all historical requests
  const resumeLogDir = join(paths.cliDataDir, 'brain', 'conv-resume-1', '.system_generated', 'logs');
  mkdirSync(resumeLogDir, { recursive: true });
  writeFileSync(join(resumeLogDir, 'transcript.jsonl'), [
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-18T10:00:00Z',
      model: 'gemini-4-neon',
      input_tokens: 50000,
      cache_read_tokens: 1200000,
      output_tokens: 8000
    }),
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-18T12:00:00Z',
      model: 'gemini-4-neon',
      input_tokens: 40000,
      cache_read_tokens: 1500000,
      output_tokens: 12000
    })
  ].join('\n'), 'utf8');

  const wide = renderStatusLine(samplePayload, { paths, todaySummaryOverride: todaySummary, color: false });
  assert.match(wide, /CTX/);
  assert.match(wide, /24\.5%/);
  assert.match(wide, /总耗 2\.81M/);
  assert.match(wide, /96\.0%/);
  assert.match(wide, /\$0\.42/);
  assert.match(wide, /\$12\.34/);
  assert.match(wide, /\$88\.50/);
  assert.match(wide, /92% \(5d\)/);
  assert.match(wide, /main·Pro/);

  // Dual quota rendering (both 5h and weekly displayed side-by-side by default, fitting cleanly at 120 cols)
  const dualPayload120 = {
    ...samplePayload,
    terminal_width: 120,
    model: { id: 'gemini-carbon-high', display_name: 'Gemini Carbon (High)', quota_bucket: 'gemini-5h' },
    quota: realisticQuota
  };
  const dual120 = renderStatusLine(dualPayload120, { paths, todaySummaryOverride: todaySummary, color: false });
  assert.match(dual120, /5h .*85% \(3h\)/);
  assert.match(dual120, /周 .*51% \(1d\)/);
  assert.match(dual120, /main·Pro/);
  assert.ok(visibleLength(dual120) <= 118, `expected 120-col dual quota line <= 118 cols, got ${visibleLength(dual120)}: ${dual120}`);

  const only5h = renderStatusLine(dualPayload120, {
    paths,
    todaySummaryOverride: todaySummary,
    settingsOverride: { ...createCliSettingsStore(paths).get(), statusLine: { quotaMode: '5h' } },
    color: false
  });
  assert.match(only5h, /5h .*85% \(3h\)/);
  assert.doesNotMatch(only5h, /周 .*51%/);

  const onlyWeekly = renderStatusLine(dualPayload120, {
    paths,
    todaySummaryOverride: todaySummary,
    settingsOverride: { ...createCliSettingsStore(paths).get(), statusLine: { quotaMode: 'weekly' } },
    color: false
  });
  assert.match(onlyWeekly, /周 .*51% \(1d\)/);
  assert.doesNotMatch(onlyWeekly, /5h .*85%/);

  // Starting a brand-new conversation resets cumulative session tokens to 0
  const freshSession = renderStatusLine({
    conversation_id: 'conv-brand-new',
    terminal_width: 140,
    context_window: { used_percentage: 0, context_window_size: 512000 }
  }, { paths, todaySummaryOverride: todaySummary, color: false });
  assert.match(freshSession, /总耗 0/);

  const critical = renderStatusLine({
    ...samplePayload,
    context_window: { ...samplePayload.context_window, used_percentage: 89.2 }
  }, { paths, todaySummaryOverride: todaySummary, color: false });
  assert.match(critical, /\/compact/);

  const narrow = renderStatusLine({ ...samplePayload, terminal_width: 64 }, {
    paths,
    todaySummaryOverride: todaySummary,
    color: false
  });
  assert.match(narrow, /Σ 2\.81M/);
  assert.ok(visibleLength(narrow) <= 62, `expected narrow line <= 62 cols, got ${visibleLength(narrow)}: ${narrow}`);
});

test('statusLine manager preserves existing agy settings.json keys and supports CLI enable/disable/preview', async t => {
  const { paths } = makeTempPaths(t);
  mkdirSync(paths.cliDataDir, { recursive: true });
  writeFileSync(paths.agyCliSettingsPath, JSON.stringify({
    colorScheme: 'dark',
    usageIndicators: ['context']
  }), 'utf8');

  const enabled = enableStatusLine({
    paths,
    nodePath: '/usr/local/bin/node',
    scriptPath: '/usr/local/lib/node_modules/agy-cli-powertools/scripts/cli-statusline.mjs',
    stackWithDefault: true
  });
  assert.equal(enabled.ok, true);
  const rawAfter = JSON.parse(readFileSync(paths.agyCliSettingsPath, 'utf8'));
  assert.equal(rawAfter.colorScheme, 'dark');
  assert.deepEqual(rawAfter.usageIndicators, ['context']);
  assert.equal(rawAfter.statusLine.type, 'command');
  assert.equal(rawAfter.statusLine.enabled, true);
  assert.equal(rawAfter.statusLine.stack_with_default, true);
  assert.match(rawAfter.statusLine.command, /cli-statusline\.mjs/);

  const out = [];
  const code = await runCli(['statusline', 'status', '--json'], { paths, stdout: s => out.push(s), stderr: () => {} });
  assert.equal(code, 0);
  const parsedStatus = JSON.parse(out.join('\n'));
  assert.equal(parsedStatus.managedByUs, true);
  assert.equal(parsedStatus.config.quotaMode, 'both');

  // CLI --quota-mode & in-chat :pt statusline quota switching
  const codeMode = await runCli(['statusline', 'enable', '--quota-mode', '5h', '--json'], { paths, stdout: () => {}, stderr: () => {} });
  assert.equal(codeMode, 0);
  assert.equal(createCliSettingsStore(paths).get().statusLine.quotaMode, '5h');

  const inChatQuota = executeInChatCommand(':pt statusline quota both', { paths });
  assert.equal(inChatQuota.ok, true);
  assert.equal(createCliSettingsStore(paths).get().statusLine.quotaMode, 'both');

  const inChatCfg = executeInChatCommand(':pt config statusLine.quotaMode weekly', { paths });
  assert.equal(inChatCfg.ok, true);
  assert.equal(createCliSettingsStore(paths).get().statusLine.quotaMode, 'weekly');

  disableStatusLine({ paths, removeEntry: false });
  assert.equal(JSON.parse(readFileSync(paths.agyCliSettingsPath, 'utf8')).statusLine.enabled, false);

  disableStatusLine({ paths, removeEntry: true });
  assert.equal(JSON.parse(readFileSync(paths.agyCliSettingsPath, 'utf8')).statusLine, undefined);
  assert.equal(JSON.parse(readFileSync(paths.agyCliSettingsPath, 'utf8')).colorScheme, 'dark');
});
