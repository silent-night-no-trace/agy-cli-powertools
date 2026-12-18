import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { formatTokens, renderProgressBar } from '../cli/format.mjs';
import { parseArgs, runCli } from '../cli/index.mjs';
import { createCliSettingsStore, resolveCliPaths } from '../cli/paths.mjs';
import { attachPricing, resolveRangePreset } from '../cli/stats.mjs';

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
