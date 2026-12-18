import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJson } from '../lib/atomic-fs.mjs';
import { annotateCacheAnomalies, annotateModelRoutingSwitches } from '../lib/dashboard.mjs';
import { createExchangeRateStore, createPricingStore, estimateCost, formatCurrency } from '../lib/pricing.mjs';
import { parseSessionData } from '../lib/session-parser.mjs';
import { formatPercent, formatTokens } from './format.mjs';
import { executeInChatCommand } from './in-chat.mjs';
import { createCliSettingsStore, resolveCliPaths } from './paths.mjs';

export const CONTEXT_HOOK_KEY = 'agy-cli-powertools-context';

export function inferDataDirFromPayload(payload = {}, fallbackDir = '') {
  const candidates = [payload.artifactDirectoryPath, payload.transcriptPath].filter(Boolean);
  for (const rawPath of candidates) {
    const normalized = String(rawPath).replace(/\\/g, '/');
    const brainIdx = normalized.indexOf('/brain/');
    if (brainIdx > 0) {
      return normalized.slice(0, brainIdx);
    }
  }
  return fallbackDir;
}

export function isCliProductDir(dataDir = '') {
  const normalized = String(dataDir || '').replace(/\\/g, '/').toLowerCase();
  return normalized.endsWith('/antigravity-cli') || normalized.includes('antigravity-cli');
}

function readHookState(statePath) {
  try {
    if (!statePath || !existsSync(statePath)) return {};
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeHookState(statePath, state) {
  if (!statePath) return;
  try {
    mkdirSync(dirname(statePath), { recursive: true });
    atomicWriteJson(statePath, state);
  } catch {}
}

export function buildContextHintMarkdown({
  parsed,
  latestRequest,
  latestAnomaly,
  latestRoutingSwitch,
  settings,
  rates = [],
  fxRates = {}
}) {
  const ctx = parsed?.contextWindow || null;
  const tel = parsed?.telemetry || {};
  const hookCfg = settings?.contextHook || {};
  const warnPct = hookCfg.warnPercent ?? 70;
  const critPct = hookCfg.criticalPercent ?? 85;
  const currency = settings?.currency || 'USD';
  const pricingMode = settings?.pricingMode || 'standard';

  const parts = [];
  let level = 'info';

  if (ctx && Number.isFinite(ctx.usedPercent)) {
    let icon = '📊';
    if (ctx.usedPercent >= critPct) {
      icon = '🔴';
      level = 'critical';
    } else if (ctx.usedPercent >= warnPct) {
      icon = '⚠️';
      level = 'warn';
    }
    const ctxText = `${icon} **上下文 ${formatPercent(ctx.usedPercent)}** (${formatTokens(ctx.usedTokens)}/${formatTokens(ctx.maxTokens)})`;
    parts.push(ctx.usedPercent >= critPct ? `${ctxText} · 建议 \`/compact\`` : ctxText);
  }

  const reqHit = latestRequest?.cacheHitPercent;
  const sessHit = tel.cacheHitPercent;
  if (Number.isFinite(reqHit)) {
    const hitSuffix = Number.isFinite(sessHit) ? ` (会话 ${formatPercent(sessHit)})` : '';
    parts.push(`缓存命中 **${formatPercent(reqHit)}**${hitSuffix}`);
  } else if (Number.isFinite(sessHit)) {
    parts.push(`缓存命中 **${formatPercent(sessHit)}**`);
  }

  if (latestRequest) {
    const reqTokens = `${formatTokens(latestRequest.inputTokens)} in / ${formatTokens(latestRequest.cacheReadTokens)} cache / ${formatTokens(latestRequest.outputTokens)} out`;
    let costText = '';
    if (hookCfg.showCost !== false && rates.length) {
      const reqCost = estimateCost(latestRequest, rates, { pricingMode });
      const sessCost = (parsed.requests || []).reduce(
        (sum, r) => sum + (estimateCost(r, rates, { pricingMode }) || 0),
        0
      );
      if (reqCost != null) {
        costText = ` (~${formatCurrency(reqCost, currency, fxRates)}`;
        if (sessCost > reqCost) costText += ` · 累计 ${formatCurrency(sessCost, currency, fxRates)}`;
        costText += ')';
      }
    }
    parts.push(`本轮 ${reqTokens}${costText}`);
  }

  const alerts = [];
  if (hookCfg.showCacheAnomaly !== false && latestAnomaly) {
    level = level === 'critical' ? 'critical' : 'warn';
    alerts.push('⚠️ 检测到短间隔缓存回落');
  }
  if (hookCfg.showRoutingSwitch !== false && latestRoutingSwitch) {
    alerts.push(`ℹ️ 模型路由变化 (${latestRequest?.responseModel || parsed?.latestResponseModel || 'switched'})`);
  }

  if (!parts.length && !alerts.length) return { markdown: '', level: 'none' };
  const line = [parts.join(' · '), ...alerts].filter(Boolean).join(' · ');
  return { markdown: line, level };
}

export function evaluateContextHook(payload = {}, {
  paths = resolveCliPaths(),
  settingsOverride = null,
  allowNonCli = false,
  persistState = true,
  accountsManager = null
} = {}) {
  const dataDir = inferDataDirFromPayload(payload, paths.cliDataDir);
  if (!allowNonCli && !isCliProductDir(dataDir)) {
    return { output: {}, skipped: 'non-cli-session' };
  }

  // Handle explicit in-chat `:pt ...` commands before calling the model (0 model tokens).
  if (
    payload.hookEventName === 'PreInvocation' &&
    (payload.invocationNum ?? 0) === 0 &&
    typeof payload.lastUserInput === 'string' &&
    payload.lastUserInput.trim()
  ) {
    const commandResult = executeInChatCommand(payload.lastUserInput, {
      conversationId: String(payload.conversationId || '').trim(),
      paths,
      accountsManager
    });
    if (commandResult.handled) {
      return {
        output: {
          injectSteps: [
            {
              systemMessage: {
                systemMessage: '',
                metadata: {
                  user_markdown: commandResult.markdown
                }
              }
            }
          ],
          terminationBehavior: 'terminate'
        },
        preview: commandResult.markdown,
        commandHandled: true,
        ok: commandResult.ok
      };
    }
  }

  const settings = settingsOverride || createCliSettingsStore(paths).get();
  const hookCfg = settings.contextHook || {};
  if (!hookCfg.enabled && !settingsOverride) {
    return { output: {}, skipped: 'disabled' };
  }

  const conversationId = String(payload.conversationId || '').trim();
  if (!conversationId) {
    return { output: {}, skipped: 'missing-conversation-id' };
  }

  const parsed = parseSessionData(conversationId, {
    appDataDir: dataDir,
    includeSessions: false,
    includeToolDetails: false,
    strict: true
  });
  if (!parsed) {
    return { output: {}, skipped: 'no-session-data' };
  }

  const requests = Array.isArray(parsed.requests) ? parsed.requests : [];
  const latestRequest = requests.at(-1) || null;
  if (!latestRequest && !parsed.contextWindow) {
    return { output: {}, skipped: 'empty-metrics' };
  }

  const statePath = payload.artifactDirectoryPath
    ? join(payload.artifactDirectoryPath, 'scratch', '.agy-pt-context-hook.json')
    : '';
  const allState = persistState && statePath ? readHookState(statePath) : {};
  const prev = allState[conversationId] || {};
  const latestId = latestRequest?.id || `count:${requests.length}`;

  // Deduplicate across PostInvocation / PreInvocation so each completed request is reported at most once.
  if (persistState && prev.lastRequestId === latestId && prev.lastRequestCount === requests.length) {
    return { output: {}, skipped: 'duplicate-request' };
  }

  const anomalies = annotateCacheAnomalies(requests);
  const routingSwitches = annotateModelRoutingSwitches(requests);
  const latestAnomaly = latestRequest ? (anomalies.get(latestRequest.id) || null) : null;
  const latestRoutingSwitch = latestRequest ? (routingSwitches.get(latestRequest.id) || null) : null;

  const pricingStore = createPricingStore(paths.pluginDataDir, { home: paths.home });
  const fxStore = createExchangeRateStore(paths.pluginDataDir, { home: paths.home });
  const { markdown, level } = buildContextHintMarkdown({
    parsed,
    latestRequest,
    latestAnomaly,
    latestRoutingSwitch,
    settings,
    rates: pricingStore.get().rates || [],
    fxRates: fxStore.get().rates || {}
  });

  if (!markdown) {
    return { output: {}, skipped: 'empty-markdown' };
  }

  const mode = hookCfg.mode === 'alert' ? 'alert' : 'summary';
  const shouldEmit = mode === 'summary' || level === 'warn' || level === 'critical' || Boolean(latestAnomaly) || Boolean(latestRoutingSwitch);

  if (persistState && statePath) {
    allState[conversationId] = {
      lastRequestId: latestId,
      lastRequestCount: requests.length,
      lastLevel: level,
      updatedAtMs: Date.now()
    };
    writeHookState(statePath, allState);
  }

  if (!shouldEmit) {
    return { output: {}, skipped: 'below-alert-threshold', preview: markdown };
  }

  return {
    output: {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: '',
            metadata: {
              user_markdown: markdown
            }
          }
        }
      ]
    },
    preview: markdown,
    level
  };
}

function readGlobalHooks(hooksPath) {
  try {
    if (!existsSync(hooksPath)) return {};
    const parsed = JSON.parse(readFileSync(hooksPath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function defaultHookScriptPath() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cli-context-hook.mjs');
}

export function isEphemeralNpxPath(scriptPath = '') {
  const normalized = String(scriptPath || '').replace(/\\/g, '/').toLowerCase();
  return normalized.includes('/_npx/') || normalized.includes('/npm-cache/_npx/');
}

function quoteCommandArg(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function buildHookCommand({ nodePath = process.execPath, scriptPath = defaultHookScriptPath() } = {}) {
  return `${quoteCommandArg(nodePath)} ${quoteCommandArg(scriptPath)}`;
}

export function getContextHookStatus({ paths = resolveCliPaths() } = {}) {
  const settings = createCliSettingsStore(paths).get();
  const hooks = readGlobalHooks(paths.globalHooksPath);
  const entry = hooks[CONTEXT_HOOK_KEY] || null;
  return {
    registered: Boolean(entry),
    hookEnabled: Boolean(entry && entry.enabled !== false),
    settingsEnabled: Boolean(settings.contextHook.enabled),
    hooksPath: paths.globalHooksPath,
    settingsPath: paths.cliSettingsPath,
    config: settings.contextHook,
    entry
  };
}

export function enableContextHook({
  mode,
  warnPercent,
  criticalPercent,
  showCost,
  paths = resolveCliPaths(),
  nodePath = process.execPath,
  scriptPath = defaultHookScriptPath()
} = {}) {
  const settingsStore = createCliSettingsStore(paths);
  const nextSettings = settingsStore.update({
    contextHook: {
      enabled: true,
      ...(mode ? { mode } : {}),
      ...(warnPercent != null ? { warnPercent } : {}),
      ...(criticalPercent != null ? { criticalPercent } : {}),
      ...(showCost != null ? { showCost } : {})
    }
  });

  const hooks = readGlobalHooks(paths.globalHooksPath);
  const command = buildHookCommand({ nodePath, scriptPath });
  hooks[CONTEXT_HOOK_KEY] = {
    enabled: true,
    PostInvocation: [
      {
        type: 'command',
        command,
        timeout: 5
      }
    ],
    PreInvocation: [
      {
        type: 'command',
        command,
        timeout: 5
      }
    ]
  };
  atomicWriteJson(paths.globalHooksPath, hooks);
  const ephemeralWarning = isEphemeralNpxPath(scriptPath)
    ? '检测到当前通过临时 npx 缓存运行，缓存清理后 Hook 可能失效；建议先执行 `npm i -g agy-cli-powertools` 后再运行 `agy-pt hook enable`。'
    : '';
  return {
    ok: true,
    hooksPath: paths.globalHooksPath,
    command,
    config: nextSettings.contextHook,
    ...(ephemeralWarning ? { ephemeralWarning } : {})
  };
}

export function disableContextHook({ paths = resolveCliPaths(), removeEntry = false } = {}) {
  const settingsStore = createCliSettingsStore(paths);
  const nextSettings = settingsStore.update({
    contextHook: { enabled: false }
  });
  const hooks = readGlobalHooks(paths.globalHooksPath);
  if (Object.hasOwn(hooks, CONTEXT_HOOK_KEY)) {
    if (removeEntry) {
      delete hooks[CONTEXT_HOOK_KEY];
    } else {
      hooks[CONTEXT_HOOK_KEY] = { ...hooks[CONTEXT_HOOK_KEY], enabled: false };
    }
    atomicWriteJson(paths.globalHooksPath, hooks);
  }
  return {
    ok: true,
    hooksPath: paths.globalHooksPath,
    config: nextSettings.contextHook
  };
}
