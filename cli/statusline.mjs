import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJson } from '../lib/atomic-fs.mjs';
import { createExchangeRateStore, createPricingStore, estimateCost, formatCurrency } from '../lib/pricing.mjs';
import { parseSessionData } from '../lib/session-parser.mjs';
import { buildHookCommand, inferDataDirFromPayload, isEphemeralNpxPath } from './context-hook.mjs';
import { createStyler, formatPercent, formatTokens, visibleLength } from './format.mjs';
import { createCliSettingsStore, parseQuotaMode, resolveCliPaths } from './paths.mjs';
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
  if (n < 3600) {
    const mins = Math.max(1, Math.round(n / 60));
    return mins >= 60 ? '1h' : `${mins}m`;
  }
  if (n < 86400) {
    const hrs = Math.round(n / 3600);
    return hrs >= 24 ? '1d' : `${hrs}h`;
  }
  return `${Math.round(n / 86400)}d`;
}

function classifyQuotaWindow(key = '', bucket = null) {
  const rawWin = String(bucket?.window || '').trim().toLowerCase();
  if (rawWin === '5h' || rawWin === '5hour' || rawWin === 'five-hour' || rawWin === 'five_hour') return '5h';
  if (rawWin === 'weekly' || rawWin === 'week' || rawWin === '7d') return 'weekly';
  const k = String(key || '').trim();
  if (/(?:^|[-_])5h(?:$|[-_])|5[-_]?hour|five[-_]?hour/i.test(k)) return '5h';
  if (/weekly|(?:^|[-_])(?:7d|week)(?:$|[-_])/i.test(k)) return 'weekly';
  return 'other';
}

function classifyQuotaGroup(key = '') {
  const k = String(key || '').trim();
  if (/argon/i.test(k)) return 'argon';
  if (/(?:^|[-_])3p(?:$|[-_])|claude|gpt|opus|sonnet|haiku|third[-_]?party/i.test(k)) return '3p';
  if (/gemini/i.test(k)) return 'gemini';
  return 'other';
}

function extractQuotaPrefix(key = '') {
  return String(key || '')
    .trim()
    .toLowerCase()
    .replace(/[-_](?:5h|5[-_]?hour|five[-_]?hour|weekly|week|7d)$/i, '');
}

function pickLowestRemaining(items = []) {
  if (!items.length) return null;
  const sorted = [...items].sort((a, b) => a.remaining_fraction - b.remaining_fraction);
  return sorted[0];
}

export function selectQuotaPools(quotaMap, modelId = '', { quotaBucket = '' } = {}) {
  const empty = { fiveHour: null, weekly: null, primary: null };
  if (!quotaMap || typeof quotaMap !== 'object') return empty;

  const entries = Object.entries(quotaMap)
    .filter(([, v]) => (
      v &&
      typeof v === 'object' &&
      v.disabled !== true &&
      v.remaining_fraction != null &&
      v.remaining_fraction !== '' &&
      Number.isFinite(Number(v.remaining_fraction))
    ))
    .map(([key, v]) => ({
      key,
      ...v,
      remaining_fraction: Number(v.remaining_fraction),
      window: classifyQuotaWindow(key, v),
      group: classifyQuotaGroup(key),
      prefix: extractQuotaPrefix(key)
    }));

  if (!entries.length) return empty;

  const hintKey = String(quotaBucket || '').trim();
  const hintEntry = hintKey
    ? entries.find(e => e.key.toLowerCase() === hintKey.toLowerCase()) || null
    : null;

  let candidates = [];
  if (hintEntry) {
    if (hintEntry.group !== 'other') {
      candidates = entries.filter(e => e.group === hintEntry.group);
    } else if (hintEntry.prefix) {
      candidates = entries.filter(e => e.prefix === hintEntry.prefix);
    }
  }

  if (!candidates.length) {
    const modelLower = String(modelId || '').toLowerCase();
    const is3p = /(?:^|[-_\s])3p(?:$|[-_\s])|claude|gpt|opus|sonnet|haiku/i.test(modelLower);
    const isArgon = !is3p && /argon/i.test(modelLower);
    const isGemini = !is3p && /gemini|neon|helium|carbon|hydrogen|argon|orchestrator/i.test(modelLower);

    if (isArgon) {
      candidates = entries.filter(e => e.group === 'argon');
      if (!candidates.length) candidates = entries.filter(e => e.group === 'gemini');
    } else if (is3p) {
      candidates = entries.filter(e => e.group === '3p');
      if (!candidates.length) candidates = entries.filter(e => e.group !== 'gemini' && e.group !== 'argon');
    } else if (isGemini) {
      candidates = entries.filter(e => e.group === 'gemini');
    }
  }

  const scoped = candidates.length ? candidates : entries;
  const fiveHour = pickLowestRemaining(scoped.filter(e => e.window === '5h'));
  const weekly = pickLowestRemaining(scoped.filter(e => e.window === 'weekly'));
  const other = pickLowestRemaining(scoped.filter(e => e.window === 'other'));
  const primary = fiveHour || weekly || other || pickLowestRemaining(scoped);

  return { fiveHour, weekly, primary };
}

export function selectPrimaryQuotaPool(quotaMap, modelId = '', { preferWindow = '5h', quotaBucket = '' } = {}) {
  const pools = selectQuotaPools(quotaMap, modelId, { quotaBucket });
  if (preferWindow === 'weekly') {
    return pools.weekly || pools.fiveHour || pools.primary;
  }
  return pools.fiveHour || pools.weekly || pools.primary;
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

function measureTotalWidth(segments, sepWidth) {
  let count = 0;
  let total = 0;
  for (const seg of segments) {
    if (!seg) continue;
    total += (count > 0 ? sepWidth : 0) + visibleLength(seg);
    count += 1;
  }
  return total;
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

function formatQuotaPoolItem(pool, {
  s,
  now,
  showLabel = true,
  showSpark = true,
  showReset = true,
  tightReset = false
}) {
  if (!pool) return '';
  const frac = Math.max(0, Math.min(1, Number(pool.remaining_fraction)));
  const qPct = Math.round(frac * 100);
  const sparkIdx = Math.min(SPARK_BLOCKS.length - 1, Math.floor(frac * SPARK_BLOCKS.length));
  const spark = SPARK_BLOCKS[sparkIdx];
  const qColor = qPct > 50 ? s.green : (qPct > 20 ? s.yellow : s.red);
  const resetSec = Number.isFinite(Number(pool.reset_in_seconds))
    ? Number(pool.reset_in_seconds)
    : (pool.reset_time ? Math.max(0, (Date.parse(pool.reset_time) - now) / 1000) : 0);
  const resetLabel = showReset ? formatResetCountdown(resetSec) : '';
  const winLabel = pool.window === '5h' ? '5h' : (pool.window === 'weekly' ? '周' : '');
  const prefix = showLabel && winLabel ? s.dim(`${winLabel} `) : '';
  const body = qColor(showSpark ? `${spark} ${qPct}%` : `${qPct}%`);
  const suffix = resetLabel ? s.dim(tightReset ? `(${resetLabel})` : ` (${resetLabel})`) : '';
  return `${prefix}${body}${suffix}`;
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
  const quotaMode = parseQuotaMode(slCfg.quotaMode) || 'both';
  const terminalWidth = Number.isFinite(Number(payload?.terminal_width)) && Number(payload.terminal_width) > 20
    ? Math.floor(Number(payload.terminal_width))
    : 120;
  const maxWidth = Math.max(40, terminalWidth - 2);
  const s = createStyler(color);
  const sep = color ? `\x1b[90m │ \x1b[39m` : ' | ';
  const sepWidth = visibleLength(sep);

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

  const hitPct = slCfg.showCache !== false
    ? (ctx.cacheHitPercent != null
        ? ctx.cacheHitPercent
        : (sessionTotals?.cacheHitPercent ?? todaySummary?.totals?.cacheHitPercent ?? null))
    : null;

  const quotaPools = slCfg.showQuota !== false && payload?.quota
    ? selectQuotaPools(
        payload.quota,
        payload?.model?.id || payload?.model?.display_name || '',
        { quotaBucket: payload?.model?.quota_bucket || '' }
      )
    : null;

  const selectedQuotaList = [];
  if (quotaPools) {
    if (quotaMode === '5h') {
      const target = quotaPools.fiveHour || quotaPools.primary;
      if (target) selectedQuotaList.push(target);
    } else if (quotaMode === 'weekly') {
      const target = quotaPools.weekly || quotaPools.primary;
      if (target) selectedQuotaList.push(target);
    } else {
      if (quotaPools.fiveHour) selectedQuotaList.push(quotaPools.fiveHour);
      if (quotaPools.weekly) selectedQuotaList.push(quotaPools.weekly);
      if (!selectedQuotaList.length && quotaPools.primary) selectedQuotaList.push(quotaPools.primary);
    }
  }

  const baseBarWidth = slCfg.barWidth ?? 10;
  const compactBarWidth = Math.min(6, baseBarWidth);

  function buildSegmentsForProfile(profile) {
    // 1. Context Graphical Progress Bar
    const pct = ctx.usedPercent;
    const pctText = pct != null ? formatPercent(pct, profile.pctDigits) : '--%';
    const coloredPct = pct == null
      ? s.dim(pctText)
      : (pct >= criticalPercent ? s.bold(s.red(pctText)) : (pct >= warnPercent ? s.bold(s.yellow(pctText)) : s.green(pctText)));
    const bar = renderGraphicalBar(pct ?? 0, {
      width: profile.barWidth,
      color,
      warnPercent,
      criticalPercent
    });
    const tokenDetail = profile.showTokenDetail && ctx.usedTokens != null && ctx.maxTokens != null
      ? s.dim(` (${formatTokens(ctx.usedTokens)}/${formatTokens(ctx.maxTokens)})`)
      : '';
    const compactAlert = pct != null && pct >= criticalPercent
      ? ` ${s.bold(s.red('/compact'))}`
      : '';
    const ctxSegment = `${s.dim('CTX')} ${bar} ${coloredPct}${tokenDetail}${compactAlert}`;

    // 2. Cumulative Session Total Tokens
    let sessionTokensSegment = '';
    if (slCfg.showSessionTokens !== false) {
      const totalTok = Number.isFinite(Number(sessionTotals?.totalTokens)) ? Number(sessionTotals.totalTokens) : 0;
      sessionTokensSegment = `${s.dim(profile.tokLabel)}${s.bold(s.cyan(formatTokens(totalTok)))}`;
    }

    // 3. Cache Hit Rate
    let cacheSegment = '';
    if (hitPct != null) {
      const hitStr = formatPercent(hitPct, profile.pctDigits);
      const coloredHit = hitPct >= 80 ? s.green(hitStr) : (hitPct >= 50 ? s.yellow(hitStr) : s.red(hitStr));
      cacheSegment = `⚡ ${s.dim(profile.cacheLabel)}${coloredHit}`;
    }

    // 4. Cost (Session + Today + Cache Savings)
    let costSegment = '';
    if (sessionCostUsd != null || todayCostUsd != null) {
      const parts = [];
      if (sessionCostUsd != null) {
        parts.push(profile.sessionCostLabel ? `${profile.sessionCostLabel}${s.cyan(fmtMoney(sessionCostUsd))}` : s.cyan(fmtMoney(sessionCostUsd)));
      }
      if (todayCostUsd != null) {
        parts.push(`${s.dim(profile.todayCostLabel)}${s.bold(fmtMoney(todayCostUsd))}`);
      }
      const savingsText = profile.showSavings && savingsUsd != null
        ? s.dim(` (省 ${fmtMoney(savingsUsd)})`)
        : '';
      costSegment = `💰 ${parts.join(s.dim(' · '))}${savingsText}`;
    }

    // 5. Quota (5h + Weekly or Single Mode)
    let quotaSegment = '';
    if (selectedQuotaList.length) {
      const renderedPools = selectedQuotaList
        .map(pool => formatQuotaPoolItem(pool, {
          s,
          now,
          showLabel: true,
          showSpark: profile.quotaSpark,
          showReset: profile.quotaReset,
          tightReset: profile.quotaTightReset
        }))
        .filter(Boolean);
      quotaSegment = renderedPools.join(s.dim(' · '));
    }

    // 6. Account Alias / Plan Tier
    let accountSegment = '';
    if (slCfg.showAccount !== false && payload?.email) {
      const label = resolveAccountLabel(payload.email, profile.showPlanTier ? payload.plan_tier : '', paths);
      if (label) accountSegment = s.dim(`👤 ${label}`);
    }

    return [
      ctxSegment,
      sessionTokensSegment,
      cacheSegment,
      costSegment,
      quotaSegment,
      accountSegment
    ];
  }

  const fullProfiles = [
    {
      barWidth: baseBarWidth,
      pctDigits: 1,
      showTokenDetail: true,
      tokLabel: '总耗 ',
      cacheLabel: '缓存 ',
      sessionCostLabel: '会话 ',
      todayCostLabel: '今日 ',
      showSavings: true,
      quotaSpark: true,
      quotaReset: true,
      quotaTightReset: false,
      showPlanTier: true
    },
    {
      barWidth: baseBarWidth,
      pctDigits: 1,
      showTokenDetail: true,
      tokLabel: '总耗 ',
      cacheLabel: '缓存 ',
      sessionCostLabel: '会话 ',
      todayCostLabel: '今日 ',
      showSavings: false,
      quotaSpark: true,
      quotaReset: true,
      quotaTightReset: false,
      showPlanTier: true
    },
    {
      barWidth: baseBarWidth,
      pctDigits: 1,
      showTokenDetail: true,
      tokLabel: '总耗 ',
      cacheLabel: '',
      sessionCostLabel: '',
      todayCostLabel: '今日 ',
      showSavings: false,
      quotaSpark: true,
      quotaReset: true,
      quotaTightReset: false,
      showPlanTier: true
    },
    {
      barWidth: baseBarWidth,
      pctDigits: 1,
      showTokenDetail: false,
      tokLabel: '总耗 ',
      cacheLabel: '',
      sessionCostLabel: '',
      todayCostLabel: '今日 ',
      showSavings: false,
      quotaSpark: true,
      quotaReset: true,
      quotaTightReset: false,
      showPlanTier: true
    },
    {
      barWidth: baseBarWidth,
      pctDigits: 1,
      showTokenDetail: false,
      tokLabel: '总耗 ',
      cacheLabel: '',
      sessionCostLabel: '',
      todayCostLabel: '今日 ',
      showSavings: false,
      quotaSpark: true,
      quotaReset: true,
      quotaTightReset: true,
      showPlanTier: false
    }
  ];

  const compactProfiles = [
    {
      barWidth: compactBarWidth,
      pctDigits: maxWidth < 85 ? 0 : 1,
      showTokenDetail: false,
      tokLabel: 'Σ ',
      cacheLabel: '',
      sessionCostLabel: '',
      todayCostLabel: maxWidth >= 90 ? '今日 ' : '',
      showSavings: false,
      quotaSpark: true,
      quotaReset: true,
      quotaTightReset: true,
      showPlanTier: maxWidth >= 110
    },
    {
      barWidth: compactBarWidth,
      pctDigits: maxWidth < 85 ? 0 : 1,
      showTokenDetail: false,
      tokLabel: 'Σ ',
      cacheLabel: '',
      sessionCostLabel: '',
      todayCostLabel: '',
      showSavings: false,
      quotaSpark: false,
      quotaReset: true,
      quotaTightReset: true,
      showPlanTier: false
    },
    {
      barWidth: compactBarWidth,
      pctDigits: 0,
      showTokenDetail: false,
      tokLabel: 'Σ ',
      cacheLabel: '',
      sessionCostLabel: '',
      todayCostLabel: '',
      showSavings: false,
      quotaSpark: false,
      quotaReset: false,
      quotaTightReset: true,
      showPlanTier: false
    }
  ];

  const candidateProfiles = (compactStyle || maxWidth < 80)
    ? compactProfiles
    : [...fullProfiles, ...compactProfiles];

  let chosenSegments = null;
  for (const profile of candidateProfiles) {
    const segs = buildSegmentsForProfile(profile);
    if (measureTotalWidth(segs, sepWidth) <= maxWidth) {
      chosenSegments = segs;
      break;
    }
    chosenSegments = segs;
  }

  return joinFitting(chosenSegments, sep, maxWidth);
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
  quotaMode,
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
  if (quotaMode !== undefined) {
    const parsedQuotaMode = parseQuotaMode(quotaMode);
    if (!parsedQuotaMode) {
      throw new Error(`不支持的配额显示模式 "${quotaMode}"，可选：both, 5h, weekly`);
    }
    patch.quotaMode = parsedQuotaMode;
  }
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
      'gemini-5h': {
        remaining_fraction: 0.76,
        reset_in_seconds: 3 * 3600
      },
      'gemini-weekly': {
        remaining_fraction: 0.88,
        reset_in_seconds: 5 * 86400
      }
    },
    email: email || 'user@example.com',
    plan_tier: 'Pro'
  };
}
