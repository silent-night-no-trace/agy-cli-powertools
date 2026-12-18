import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJson } from '../lib/atomic-fs.mjs';
import { createExchangeRateStore, createPricingStore, estimateCost, formatCurrency } from '../lib/pricing.mjs';
import { parseSessionData } from '../lib/session-parser.mjs';
import { buildHookCommand, inferDataDirFromPayload, isEphemeralNpxPath } from './context-hook.mjs';
import { createStyler, formatPercent, formatTokens, visibleLength } from './format.mjs';
import { createCliSettingsStore, resolveCliPaths } from './paths.mjs';
import { collectSessionReport, collectStatsReport } from './stats.mjs';

const SUB_BLOCKS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];
const SPARK_BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
const DEFAULT_CACHE_TTL_MS = 15_000;
const SESSION_CACHE_TTL_MS = 2_000;

export function defaultStatusLineScriptPath() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cli-statusline.mjs');
}

export function isManagedStatusLineCommand(command = '') {
  return String(command || '').includes('cli-statusline.mjs');
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !existsSync(filePath)) return null;
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeAgySettingsSecure(filePath, data) {
  atomicWriteJson(filePath, data);
  if (process.platform !== 'win32') {
    try {
      chmodSync(filePath, 0o600);
    } catch {}
  }
}

function localDateKey(now = Date.now()) {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function renderGraphicalBar(percent, {
  width = 10,
  color = true,
  warnPercent = 70,
  criticalPercent = 85
} = {}) {
  const w = Math.max(4, Math.min(24, Math.round(Number(width) || 10)));
  const p = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  const exact = (p / 100) * w;
  const fullCount = Math.min(w, Math.floor(exact));
  const fracIndex = fullCount < w ? Math.floor((exact - fullCount) * 8) : 0;
  const hasPartial = fullCount < w && fracIndex > 0;
  const emptyCount = Math.max(0, w - fullCount - (hasPartial ? 1 : 0));

  const filledStr = '█'.repeat(fullCount) + (hasPartial ? SUB_BLOCKS[fracIndex] : '');
  const emptyStr = '░'.repeat(emptyCount);
  if (!color) return `${filledStr}${emptyStr}`;

  const fillAnsi = p >= criticalPercent ? '\x1b[91m' : (p >= warnPercent ? '\x1b[33m' : '\x1b[32m');
  const trackAnsi = '\x1b[90m';
  const reset = '\x1b[39m';
  return `${filledStr ? `${fillAnsi}${filledStr}${reset}` : ''}${emptyStr ? `${trackAnsi}${emptyStr}${reset}` : ''}`;
}

function formatResetCountdown(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 3600) return `${Math.max(1, Math.round(n / 60))}m`;
  if (n < 86400) return `${Math.round(n / 3600)}h`;
  return `${Math.round(n / 86400)}d`;
}

export function selectPrimaryQuotaPool(quotaMap, modelId = '') {
  if (!quotaMap || typeof quotaMap !== 'object') return null;
  const entries = Object.entries(quotaMap).filter(([, v]) => (
    v && typeof v === 'object' && Number.isFinite(Number(v.remaining_fraction))
  ));
  if (!entries.length) return null;

  const modelLower = String(modelId || '').toLowerCase();
  if (modelLower.includes('gemini') || modelLower.includes('neon') || modelLower.includes('carbon') || modelLower.includes('hydrogen')) {
    const geminiMatches = entries.filter(([k]) => k.toLowerCase().includes('gemini'));
    if (geminiMatches.length) {
      geminiMatches.sort((a, b) => Number(a[1].remaining_fraction) - Number(b[1].remaining_fraction));
      return { key: geminiMatches[0][0], ...geminiMatches[0][1] };
    }
  } else if (modelLower.includes('claude') || modelLower.includes('gpt') || modelLower.includes('opus') || modelLower.includes('sonnet')) {
    const nonGemini = entries.filter(([k]) => !k.toLowerCase().includes('gemini'));
    if (nonGemini.length) {
      nonGemini.sort((a, b) => Number(a[1].remaining_fraction) - Number(b[1].remaining_fraction));
      return { key: nonGemini[0][0], ...nonGemini[0][1] };
    }
  }

  entries.sort((a, b) => Number(a[1].remaining_fraction) - Number(b[1].remaining_fraction));
  return { key: entries[0][0], ...entries[0][1] };
}

function resolveAccountLabel(email = '', planTier = '', paths = null) {
  const cleanEmail = String(email || '').trim();
  if (!cleanEmail) return '';
  let alias = '';
  try {
    const store = readJsonSafe(paths?.accountsPath);
    const list = Array.isArray(store?.accounts) ? store.accounts : [];
    const hit = list.find(a => String(a?.email || '').trim().toLowerCase() === cleanEmail.toLowerCase());
    if (hit?.alias) alias = String(hit.alias).trim();
  } catch {}
  const base = alias || cleanEmail.split('@')[0] || cleanEmail;
  const tier = String(planTier || '').trim();
  return tier ? `${base}·${tier}` : base;
}

function loadCachedTodaySummary(paths, settings, { cacheTtlMs = DEFAULT_CACHE_TTL_MS, now = Date.now() } = {}) {
  const key = `${localDateKey(now)}|${settings.defaultSource}|${settings.currency}|${settings.pricingMode}`;
  const fullCache = readJsonSafe(paths?.statusLineCachePath) || {};
  const cached = fullCache.today || (fullCache.key ? fullCache : null);
  if (
    cached &&
    cached.key === key &&
    Number.isFinite(cached.updatedAtMs) &&
    (now - cached.updatedAtMs) < cacheTtlMs &&
    cached.totals
  ) {
    return cached;
  }

  try {
    const report = collectStatsReport({
      range: 'today',
      source: settings.defaultSource,
      currency: settings.currency,
      pricingMode: settings.pricingMode,
      paths
    });
    const next = {
      key,
      updatedAtMs: now,
      currency: report.currency,
      fxRates: report.fxRates || {},
      totals: {
        requests: report.totals?.requests || 0,
        tokens: report.totals?.tokens || 0,
        costUsd: report.totals?.costUsd || 0,
        cacheSavingsUsd: report.totals?.cacheSavingsUsd || 0,
        cacheHitPercent: report.totals?.cacheHitPercent ?? null,
        cacheAnomalyCount: report.totals?.cacheAnomalyCount || 0
      }
    };
    if (paths?.statusLineCachePath) {
      try {
        atomicWriteJson(paths.statusLineCachePath, { ...fullCache, today: next });
      } catch {}
    }
    return next;
  } catch {
    return cached || null;
  }
}

function loadSessionTotals(payload = {}, paths, settings, { now = Date.now() } = {}) {
  const convId = String(payload?.conversation_id || payload?.session_id || '').trim();
  const cw = payload?.context_window && typeof payload.context_window === 'object' ? payload.context_window : null;
  const payloadIn = Number(cw?.total_input_tokens || 0);
  const payloadOut = Number(cw?.total_output_tokens || 0);
  const payloadTotal = (Number.isFinite(payloadIn) && payloadIn > 0 ? payloadIn : 0) +
    (Number.isFinite(payloadOut) && payloadOut > 0 ? payloadOut : 0);

  // Brand-new session before conversation_id is assigned: reset to 0 (or live payload tokens if any).
  if (!convId) {
    return {
      conversationId: '',
      totalTokens: payloadTotal,
      costUsd: null,
      cacheHitPercent: null
    };
  }

  const fullCache = readJsonSafe(paths?.statusLineCachePath) || {};
  const cached = fullCache.session;
  if (
    cached &&
    cached.conversationId === convId &&
    cached.payloadTotal === payloadTotal &&
    Number.isFinite(cached.updatedAtMs) &&
    (now - cached.updatedAtMs) < SESSION_CACHE_TTL_MS
  ) {
    return cached;
  }

  const dataDir = inferDataDirFromPayload({
    transcriptPath: payload?.transcript_path || payload?.transcriptPath || ''
  }, paths?.cliDataDir || '');

  let parsedTokens = 0;
  let parsedCostUsd = null;
  let parsedCacheHit = null;
  if (dataDir) {
    try {
      const parsed = parseSessionData(convId, {
        appDataDir: dataDir,
        includeSessions: false,
        includeToolDetails: false,
        strict: true
      });
      if (parsed?.telemetry) {
        parsedTokens = Number(parsed.telemetry.totalTokens || 0);
        parsedCacheHit = parsed.telemetry.cacheHitPercent ?? null;
        if (Array.isArray(parsed.requests) && parsed.requests.length > 0 && paths?.pluginDataDir) {
          const rates = createPricingStore(paths.pluginDataDir, { home: paths.home }).get().rates || [];
          if (rates.length) {
            let sum = 0;
            let priced = false;
            for (const req of parsed.requests) {
              const c = estimateCost(req, rates, { pricingMode: settings?.pricingMode || 'standard' });
              if (c != null) {
                sum += c;
                priced = true;
              }
            }
            if (priced) parsedCostUsd = sum;
          }
        }
      }
    } catch {}
  }

  const next = {
    conversationId: convId,
    updatedAtMs: now,
    payloadTotal,
    totalTokens: Math.max(parsedTokens, payloadTotal),
    costUsd: parsedCostUsd,
    cacheHitPercent: parsedCacheHit
  };
  if (paths?.statusLineCachePath) {
    try {
      atomicWriteJson(paths.statusLineCachePath, { ...fullCache, session: next });
    } catch {}
  }
  return next;
}

function extractContextMetrics(payload = {}, paths = null) {
  const cw = payload?.context_window && typeof payload.context_window === 'object' ? payload.context_window : null;
  if (cw) {
    const maxTokens = Number(cw.context_window_size || cw.total_tokens || 0);
    const cu = cw.current_usage && typeof cw.current_usage === 'object' ? cw.current_usage : null;
    const cuInput = Number(cu?.input_tokens || 0);
    const cuCacheRead = Number(cu?.cache_read_input_tokens || 0);
    const cuCacheCreate = Number(cu?.cache_creation_input_tokens || 0);
    const cuTotal = cuInput + cuCacheRead + cuCacheCreate;

    let usedPercent = Number.isFinite(Number(cw.used_percentage)) ? Number(cw.used_percentage) : null;
    let usedTokens = Number.isFinite(Number(cw.used_tokens)) ? Number(cw.used_tokens) : null;
    if (usedTokens == null && cuTotal > 0) usedTokens = cuTotal;
    if (usedTokens == null && usedPercent != null && maxTokens > 0) {
      usedTokens = Math.round((usedPercent / 100) * maxTokens);
    }
    if (usedPercent == null && usedTokens != null && maxTokens > 0) {
      usedPercent = (usedTokens / maxTokens) * 100;
    }

    const cacheHitPercent = cuTotal > 0 ? (cuCacheRead / cuTotal) * 100 : null;
    return {
      usedPercent,
      usedTokens,
      maxTokens: maxTokens > 0 ? maxTokens : null,
      cacheHitPercent
    };
  }

  // Fallback when invoked without stdin payload (e.g. preview) or missing context_window
  const convId = String(payload?.conversation_id || payload?.session_id || '').trim();
  if (convId && paths?.cliDataDir) {
    try {
      const parsed = parseSessionData(convId, {
        appDataDir: paths.cliDataDir,
        includeSessions: false,
        includeToolDetails: false,
        strict: true
      });
      if (parsed?.contextWindow) {
        return {
          usedPercent: parsed.contextWindow.usedPercent ?? null,
          usedTokens: parsed.contextWindow.usedTokens ?? null,
          maxTokens: parsed.contextWindow.maxTokens ?? null,
          cacheHitPercent: parsed.telemetry?.cacheHitPercent ?? null
        };
      }
    } catch {}
  }

  return { usedPercent: null, usedTokens: null, maxTokens: null, cacheHitPercent: null };
}

function joinFitting(segments, sep, maxWidth) {
  const out = [];
  const sepWidth = visibleLength(sep);
  let currentWidth = 0;
  for (const seg of segments) {
    if (!seg) continue;
    const w = visibleLength(seg);
    const nextWidth = out.length ? currentWidth + sepWidth + w : w;
    if (out.length > 0 && nextWidth > maxWidth) continue;
    out.push(seg);
    currentWidth = nextWidth;
  }
  return out.join(sep);
}

export function renderStatusLine(payload = {}, {
  paths = resolveCliPaths(),
  settingsOverride = null,
  todaySummaryOverride = undefined,
  sessionTotalsOverride = undefined,
  color = true,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  now = Date.now()
} = {}) {
  const settings = settingsOverride || createCliSettingsStore(paths).get();
  const slCfg = settings.statusLine || {};
  const warnPercent = slCfg.warnPercent ?? 70;
  const criticalPercent = slCfg.criticalPercent ?? 85;
  const compactStyle = slCfg.style === 'compact';
  const terminalWidth = Number.isFinite(Number(payload?.terminal_width)) && Number(payload.terminal_width) > 20
    ? Math.floor(Number(payload.terminal_width))
    : 120;
  const maxWidth = Math.max(40, terminalWidth - 2);
  const s = createStyler(color);
  const sep = color ? `\x1b[90m │ \x1b[39m` : ' | ';

  const ctx = extractContextMetrics(payload, paths);
  const sessionTotals = sessionTotalsOverride !== undefined
    ? sessionTotalsOverride
    : loadSessionTotals(payload, paths, settings, { now });
  const todaySummary = todaySummaryOverride !== undefined
    ? todaySummaryOverride
    : (slCfg.showTodayCost !== false ? loadCachedTodaySummary(paths, settings, { cacheTtlMs, now }) : null);

  let fxRates = todaySummary?.fxRates;
  if (!fxRates) {
    try {
      fxRates = createExchangeRateStore(paths.pluginDataDir, { home: paths.home }).get().rates || {};
    } catch {
      fxRates = {};
    }
  }
  const currency = settings.currency || 'USD';
  const fmtMoney = usd => formatCurrency(usd, currency, fxRates);

  // 1. Context Graphical Progress Bar
  const effectiveBarWidth = compactStyle || maxWidth < 80
    ? Math.min(6, slCfg.barWidth ?? 10)
    : (slCfg.barWidth ?? 10);
  const pct = ctx.usedPercent;
  const pctText = pct != null ? formatPercent(pct, maxWidth < 85 ? 0 : 1) : '--%';
  const coloredPct = pct == null
    ? s.dim(pctText)
    : (pct >= criticalPercent ? s.bold(s.red(pctText)) : (pct >= warnPercent ? s.bold(s.yellow(pctText)) : s.green(pctText)));
  const bar = renderGraphicalBar(pct ?? 0, {
    width: effectiveBarWidth,
    color,
    warnPercent,
    criticalPercent
  });
  const tokenDetail = !compactStyle && maxWidth >= 104 && ctx.usedTokens != null && ctx.maxTokens != null
    ? s.dim(` (${formatTokens(ctx.usedTokens)}/${formatTokens(ctx.maxTokens)})`)
    : '';
  const compactAlert = pct != null && pct >= criticalPercent
    ? ` ${s.bold(s.red('/compact'))}`
    : '';
  const ctxSegment = `${s.dim('CTX')} ${bar} ${coloredPct}${tokenDetail}${compactAlert}`;

  // 2. Cumulative Session Total Tokens (resumes with conversation_id, resets on new session)
  let sessionTokensSegment = '';
  if (slCfg.showSessionTokens !== false) {
    const totalTok = Number.isFinite(Number(sessionTotals?.totalTokens)) ? Number(sessionTotals.totalTokens) : 0;
    const tokLabel = maxWidth >= 88 && !compactStyle ? '总耗 ' : 'Σ ';
    sessionTokensSegment = `${s.dim(tokLabel)}${s.bold(s.cyan(formatTokens(totalTok)))}`;
  }

  // 3. Cache Hit Rate
  let cacheSegment = '';
  if (slCfg.showCache !== false) {
    const hitPct = ctx.cacheHitPercent != null
      ? ctx.cacheHitPercent
      : (sessionTotals?.cacheHitPercent ?? todaySummary?.totals?.cacheHitPercent ?? null);
    if (hitPct != null) {
      const hitStr = formatPercent(hitPct, maxWidth < 85 ? 0 : 1);
      const coloredHit = hitPct >= 80 ? s.green(hitStr) : (hitPct >= 50 ? s.yellow(hitStr) : s.red(hitStr));
      const label = maxWidth >= 115 && !compactStyle ? '缓存 ' : '';
      cacheSegment = `⚡ ${s.dim(label)}${coloredHit}`;
    }
  }

  // 4. Cost (Session + Today + Cache Savings)
  let costSegment = '';
  const payloadCostUsd = Number.isFinite(Number(payload?.cost?.total_usd)) && Number(payload.cost.total_usd) > 0
    ? Number(payload.cost.total_usd)
    : null;
  const sessionCostUsd = payloadCostUsd ?? (
    Number.isFinite(Number(sessionTotals?.costUsd)) && Number(sessionTotals.costUsd) > 0
      ? Number(sessionTotals.costUsd)
      : null
  );
  const todayCostUsd = slCfg.showTodayCost !== false && Number.isFinite(Number(todaySummary?.totals?.costUsd))
    ? Number(todaySummary.totals.costUsd)
    : null;
  const savingsUsd = Number.isFinite(Number(todaySummary?.totals?.cacheSavingsUsd)) && Number(todaySummary.totals.cacheSavingsUsd) > 0
    ? Number(todaySummary.totals.cacheSavingsUsd)
    : null;

  if (sessionCostUsd != null || todayCostUsd != null) {
    const parts = [];
    if (sessionCostUsd != null) {
      parts.push(maxWidth >= 112 && !compactStyle ? `会话 ${s.cyan(fmtMoney(sessionCostUsd))}` : s.cyan(fmtMoney(sessionCostUsd)));
    }
    if (todayCostUsd != null) {
      const todayLabel = maxWidth >= 90 ? '今日 ' : '';
      parts.push(`${s.dim(todayLabel)}${s.bold(fmtMoney(todayCostUsd))}`);
    }
    const savingsText = savingsUsd != null && maxWidth >= 132 && !compactStyle
      ? s.dim(` (省 ${fmtMoney(savingsUsd)})`)
      : '';
    costSegment = `💰 ${parts.join(s.dim(' · '))}${savingsText}`;
  }

  // 5. Quota Spark Block + Reset Countdown
  let quotaSegment = '';
  if (slCfg.showQuota !== false && payload?.quota) {
    const pool = selectPrimaryQuotaPool(payload.quota, payload?.model?.id || payload?.model?.display_name || '');
    if (pool) {
      const frac = Math.max(0, Math.min(1, Number(pool.remaining_fraction)));
      const qPct = Math.round(frac * 100);
      const sparkIdx = Math.min(SPARK_BLOCKS.length - 1, Math.floor(frac * SPARK_BLOCKS.length));
      const spark = SPARK_BLOCKS[sparkIdx];
      const qColor = qPct > 50 ? s.green : (qPct > 20 ? s.yellow : s.red);
      const resetSec = Number.isFinite(Number(pool.reset_in_seconds))
        ? Number(pool.reset_in_seconds)
        : (pool.reset_time ? Math.max(0, (Date.parse(pool.reset_time) - now) / 1000) : 0);
      const resetLabel = formatResetCountdown(resetSec);
      quotaSegment = `${qColor(`${spark} ${qPct}%`)}${resetLabel ? s.dim(` (${resetLabel})`) : ''}`;
    }
  }

  // 6. Account Alias / Plan Tier
  let accountSegment = '';
  if (slCfg.showAccount !== false && payload?.email) {
    const label = resolveAccountLabel(payload.email, maxWidth >= 116 ? payload.plan_tier : '', paths);
    if (label) accountSegment = s.dim(`👤 ${label}`);
  }

  return joinFitting([
    ctxSegment,
    sessionTokensSegment,
    cacheSegment,
    costSegment,
    quotaSegment,
    accountSegment
  ], sep, maxWidth);
}

export function getStatusLineStatus({ paths = resolveCliPaths() } = {}) {
  const settings = createCliSettingsStore(paths).get();
  const agySettings = readJsonSafe(paths.agyCliSettingsPath) || {};
  const sl = agySettings.statusLine && typeof agySettings.statusLine === 'object' ? agySettings.statusLine : null;
  const command = typeof sl?.command === 'string' ? sl.command : '';
  return {
    configured: Boolean(sl && command),
    enabled: Boolean(sl && command && sl.enabled !== false),
    managedByUs: isManagedStatusLineCommand(command),
    stackWithDefault: sl ? sl.stack_with_default === true : settings.statusLine.stackWithDefault,
    command,
    settingsPath: paths.agyCliSettingsPath,
    config: settings.statusLine
  };
}

export function enableStatusLine({
  paths = resolveCliPaths(),
  nodePath = process.execPath,
  scriptPath = defaultStatusLineScriptPath(),
  stackWithDefault,
  style,
  barWidth,
  warnPercent,
  criticalPercent,
  showTodayCost,
  showSessionTokens,
  showCache,
  showQuota,
  showAccount
} = {}) {
  const settingsStore = createCliSettingsStore(paths);
  const patch = {};
  if (stackWithDefault !== undefined) patch.stackWithDefault = Boolean(stackWithDefault);
  if (style === 'bar' || style === 'compact') patch.style = style;
  if (barWidth != null) patch.barWidth = Number(barWidth);
  if (warnPercent != null) patch.warnPercent = Number(warnPercent);
  if (criticalPercent != null) patch.criticalPercent = Number(criticalPercent);
  if (showTodayCost !== undefined) patch.showTodayCost = Boolean(showTodayCost);
  if (showSessionTokens !== undefined) patch.showSessionTokens = Boolean(showSessionTokens);
  if (showCache !== undefined) patch.showCache = Boolean(showCache);
  if (showQuota !== undefined) patch.showQuota = Boolean(showQuota);
  if (showAccount !== undefined) patch.showAccount = Boolean(showAccount);

  const nextSettings = settingsStore.update({ statusLine: patch });
  const command = buildHookCommand({ nodePath, scriptPath });

  const agySettings = readJsonSafe(paths.agyCliSettingsPath) || {};
  agySettings.statusLine = {
    type: 'command',
    command,
    enabled: true,
    stack_with_default: nextSettings.statusLine.stackWithDefault
  };
  writeAgySettingsSecure(paths.agyCliSettingsPath, agySettings);

  const ephemeralWarning = isEphemeralNpxPath(scriptPath)
    ? '检测到当前通过临时 npx 缓存运行，缓存清理后 statusLine 脚本可能失效；建议先执行 `npm i -g agy-cli-powertools` 后再运行 `agy-pt statusline enable`。'
    : '';

  return {
    ok: true,
    settingsPath: paths.agyCliSettingsPath,
    command,
    stackWithDefault: nextSettings.statusLine.stackWithDefault,
    config: nextSettings.statusLine,
    ...(ephemeralWarning ? { ephemeralWarning } : {})
  };
}

export function disableStatusLine({ paths = resolveCliPaths(), removeEntry = false } = {}) {
  const agySettings = readJsonSafe(paths.agyCliSettingsPath);
  if (!agySettings || !agySettings.statusLine || typeof agySettings.statusLine !== 'object') {
    return { ok: true, changed: false, settingsPath: paths.agyCliSettingsPath };
  }
  if (removeEntry) {
    delete agySettings.statusLine;
  } else {
    agySettings.statusLine = { ...agySettings.statusLine, enabled: false };
  }
  writeAgySettingsSecure(paths.agyCliSettingsPath, agySettings);
  return { ok: true, changed: true, removed: Boolean(removeEntry), settingsPath: paths.agyCliSettingsPath };
}

export function buildPreviewPayload({ paths = resolveCliPaths(), width = 120 } = {}) {
  let report = null;
  try {
    const res = collectSessionReport({ source: 'cli', paths });
    if (res?.found) report = res;
  } catch {}
  const latestReq = report?.requests?.at(-1) || null;
  const ctx = report?.contextWindow || null;
  let email = '';
  try {
    const accounts = readJsonSafe(paths.accountsPath);
    if (Array.isArray(accounts?.accounts) && accounts.accounts.length) {
      email = accounts.accounts[0].email || '';
    }
  } catch {}
  return {
    conversation_id: report?.conversationId || '',
    terminal_width: width,
    model: {
      id: report?.modelName || 'gemini-4-neon',
      display_name: report?.modelName || 'Gemini 4 Neon'
    },
    context_window: ctx
      ? {
          used_percentage: ctx.usedPercent ?? 0,
          used_tokens: ctx.usedTokens ?? 0,
          context_window_size: ctx.maxTokens ?? 512000,
          total_input_tokens: (report?.telemetry?.inputTokens || 0) + (report?.telemetry?.cacheReadTokens || 0),
          total_output_tokens: report?.telemetry?.outputTokens || 0,
          current_usage: latestReq
            ? {
                input_tokens: latestReq.inputTokens || 0,
                cache_read_input_tokens: latestReq.cacheReadTokens || 0,
                output_tokens: latestReq.outputTokens || 0
              }
            : undefined
        }
      : {
          used_percentage: 24.5,
          used_tokens: 125400,
          context_window_size: 512000,
          current_usage: {
            input_tokens: 4200,
            cache_read_input_tokens: 121200,
            output_tokens: 680
          }
        },
    cost: {
      total_usd: report?.costUsd ?? 0.42
    },
    quota: {
      'gemini-weekly': {
        remaining_fraction: 0.88,
        reset_in_seconds: 5 * 86400
      }
    },
    email: email || 'user@example.com',
    plan_tier: 'Pro'
  };
}
