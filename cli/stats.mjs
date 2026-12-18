import { usageDashboard } from '../lib/analytics.mjs';
import {
  annotateCacheAnomalies,
  annotateModelRoutingSwitches,
  dateRange,
  summarizeProjects,
  summarizeRequests
} from '../lib/dashboard.mjs';
import {
  createExchangeRateStore,
  createPricingStore,
  estimateCacheSavingsUsd,
  estimateCost,
  formatCurrency
} from '../lib/pricing.mjs';
import { listRecentConversations, parseSessionData } from '../lib/session-parser.mjs';
import {
  createStyler,
  formatDurationMs,
  formatPercent,
  formatRelativeTime,
  formatTokens,
  renderProgressBar,
  renderTable
} from './format.mjs';
import { createCliSettingsStore, resolveCliPaths } from './paths.mjs';

const RANGE_ALIASES = new Map([
  ['today', 'today'],
  ['yesterday', 'yesterday'],
  ['24h', '24h'],
  ['7d', 'week'],
  ['week', 'week'],
  ['30d', '30d'],
  ['month', 'month'],
  ['all', 'all']
]);

export function resolveRangePreset(raw = 'today') {
  const key = String(raw || 'today').trim().toLowerCase();
  const mapped = RANGE_ALIASES.get(key);
  if (!mapped) {
    throw new Error(`不支持的时间范围 "${raw}"，可选：today, yesterday, 24h, week, 30d, month, all`);
  }
  return mapped;
}

export function attachPricing(requests, rates, { pricingMode = 'standard' } = {}) {
  return (Array.isArray(requests) ? requests : []).map(req => {
    const costUsd = req.costUsd != null ? req.costUsd : estimateCost(req, rates, { pricingMode });
    return costUsd != null ? { ...req, costUsd } : req;
  });
}

export function collectStatsReport({
  range = 'today',
  source = 'cli',
  currency,
  pricingMode,
  paths = resolveCliPaths(),
  now = Date.now()
} = {}) {
  const settings = createCliSettingsStore(paths).get();
  const resolvedCurrency = (currency || settings.currency || 'USD').toUpperCase();
  const resolvedPricingMode = pricingMode || settings.pricingMode || 'standard';
  const rangePreset = resolveRangePreset(range || settings.defaultRange || 'today');
  const sourceFilter = ['cli', 'app', 'all'].includes(source) ? source : (settings.defaultSource || 'cli');

  const pricingStore = createPricingStore(paths.pluginDataDir, { home: paths.home });
  const fxStore = createExchangeRateStore(paths.pluginDataDir, { home: paths.home });
  const rates = pricingStore.get().rates || [];
  const fxRates = fxStore.get().rates || {};

  const dashboard = usageDashboard(paths.appDataDir, {
    cliDataDir: paths.cliDataDir,
    includeCli: true,
    force: true
  });

  const allRequests = attachPricing(dashboard.requests || [], rates, { pricingMode: resolvedPricingMode });
  const oldestTimestamp = allRequests.reduce(
    (min, req) => (Number.isFinite(req.timestampMs) && req.timestampMs < min ? req.timestampMs : min),
    Infinity
  );
  const windowRange = dateRange(rangePreset, now, {
    oldestTimestamp: Number.isFinite(oldestTimestamp) ? oldestTimestamp : 0
  });
  const summary = summarizeRequests(allRequests, windowRange, [], { source: sourceFilter });
  const cacheSavingsUsd = estimateCacheSavingsUsd(summary.requests, rates, { pricingMode: resolvedPricingMode });
  const projects = summarizeProjects(summary.requests, {
    start: windowRange.start,
    end: windowRange.end
  });
  const anomalies = annotateCacheAnomalies(summary.requests);
  const routingSwitches = annotateModelRoutingSwitches(summary.requests);

  return {
    range: rangePreset,
    window: { start: windowRange.start, end: windowRange.end },
    source: sourceFilter,
    currency: resolvedCurrency,
    pricingMode: resolvedPricingMode,
    fxRates,
    totals: {
      requests: summary.requests.length,
      success: summary.success,
      errors: summary.errors,
      recorded: summary.recorded,
      tokens: summary.tokens,
      inputTokens: summary.inputTokens,
      cacheReadTokens: summary.cacheReadTokens,
      outputTokens: summary.outputTokens,
      thinkingTokens: summary.thinkingTokens,
      cacheHitPercent: summary.cacheHitPercent,
      avgTtftMs: summary.avgTtftMs,
      p50TtftMs: summary.p50TtftMs,
      costUsd: summary.cost,
      pricedRequests: summary.priced,
      cacheSavingsUsd,
      cacheAnomalyCount: anomalies.size,
      routingSwitchCount: routingSwitches.size
    },
    models: summary.models,
    projects
  };
}

export function formatStatsReport(report, { byProject = false, color } = {}) {
  const s = createStyler(color);
  const fmtMoney = usd => formatCurrency(usd, report.currency, report.fxRates);
  const t = report.totals;
  const lines = [];

  lines.push(s.bold(`Agy CLI Powertools · 用量与费用统计 (${report.range} · source=${report.source})`));
  lines.push(
    `  请求数: ${s.bold(String(t.requests))} (成功 ${t.success} / 失败 ${t.errors})` +
    (t.cacheAnomalyCount > 0 ? ` · ${s.yellow(`缓存回落 ${t.cacheAnomalyCount} 次`)}` : '') +
    (t.routingSwitchCount > 0 ? ` · ${s.cyan(`路由切换 ${t.routingSwitchCount} 次`)}` : '')
  );
  lines.push(
    `  Token 消耗: ${s.bold(formatTokens(t.tokens))}` +
    `  (Input ${formatTokens(t.inputTokens)} · Cache ${s.green(formatTokens(t.cacheReadTokens))} · Output ${formatTokens(t.outputTokens)}` +
    (t.thinkingTokens > 0 ? ` · Thinking ${formatTokens(t.thinkingTokens)}` : '') + ')'
  );
  lines.push(
    `  缓存命中率: ${t.cacheHitPercent != null ? s.green(formatPercent(t.cacheHitPercent)) : '-'}` +
    `  ·  估算费用(${report.pricingMode}): ${s.bold(fmtMoney(t.costUsd))}` +
    (t.cacheSavingsUsd > 0 ? `  ·  缓存节省: ${s.green(fmtMoney(t.cacheSavingsUsd))}` : '')
  );
  if (Number.isFinite(t.avgTtftMs)) {
    lines.push(`  响应耗时: Avg TTFT ${formatDurationMs(t.avgTtftMs)} · P50 TTFT ${formatDurationMs(t.p50TtftMs)}`);
  }

  if (report.models.length > 0) {
    lines.push('');
    lines.push(s.bold('按模型分布:'));
    const rows = report.models.map(m => [
      m.id,
      String(m.requests),
      formatTokens(m.tokens),
      formatTokens(m.inputTokens),
      formatTokens(m.cacheReadTokens),
      formatTokens(m.outputTokens),
      formatPercent(m.cacheHitPercent),
      fmtMoney(m.cost)
    ]);
    lines.push(renderTable(
      ['Model', 'Reqs', 'Total', 'Input', 'Cache', 'Output', 'Hit%', 'Cost'],
      rows,
      { align: ['left', 'right', 'right', 'right', 'right', 'right', 'right', 'right'], indent: '  ' }
    ));
  } else {
    lines.push('');
    lines.push(s.dim('  当前时间范围内没有匹配的请求记录。'));
  }

  if (byProject && Array.isArray(report.projects) && report.projects.length > 0) {
    lines.push('');
    lines.push(s.bold('按项目分布:'));
    const rows = report.projects.slice(0, 15).map(p => [
      p.label || p.name || p.key || '-',
      String(p.requests ?? 0),
      formatTokens(p.tokens ?? 0),
      formatPercent(p.cacheHitPercent),
      fmtMoney(p.cost)
    ]);
    lines.push(renderTable(
      ['Project', 'Reqs', 'Tokens', 'Hit%', 'Cost'],
      rows,
      { align: ['left', 'right', 'right', 'right', 'right'], indent: '  ' }
    ));
  }

  return lines.join('\n');
}

export function resolveCliConversation(idOrPrefix = '', { dataDir, limit = 50 } = {}) {
  const recent = listRecentConversations({ appDataDir: dataDir }).slice(0, limit);
  if (!idOrPrefix) {
    return { conversation: recent[0] || null, recent };
  }
  const needle = String(idOrPrefix).trim().toLowerCase();
  const exact = recent.find(c => c.conversationId.toLowerCase() === needle);
  if (exact) return { conversation: exact, recent };
  const matches = recent.filter(c => c.conversationId.toLowerCase().startsWith(needle));
  if (matches.length === 1) return { conversation: matches[0], recent };
  if (matches.length > 1) {
    throw new Error(`会话前缀 "${idOrPrefix}" 匹配多个会话：${matches.slice(0, 5).map(m => m.conversationId).join(', ')}`);
  }
  // Fall back to direct ID lookup even if older than `limit`
  return { conversation: { conversationId: idOrPrefix, title: '', updatedAtMs: null }, recent };
}

export function collectSessionReport({
  conversationId = '',
  source = 'cli',
  currency,
  pricingMode,
  paths = resolveCliPaths(),
  recentLimit = 20
} = {}) {
  const settings = createCliSettingsStore(paths).get();
  const resolvedCurrency = (currency || settings.currency || 'USD').toUpperCase();
  const resolvedPricingMode = pricingMode || settings.pricingMode || 'standard';
  const dataDir = source === 'app' ? paths.appDataDir : paths.cliDataDir;

  const { conversation, recent } = resolveCliConversation(conversationId, { dataDir, limit: recentLimit });
  if (!conversation) {
    return { found: false, dataDir, recent: [] };
  }

  const parsed = parseSessionData(conversation.conversationId, {
    appDataDir: dataDir,
    includeSessions: false,
    strict: true
  });
  if (!parsed) {
    return { found: false, dataDir, conversationId: conversation.conversationId, recent };
  }

  const pricingStore = createPricingStore(paths.pluginDataDir, { home: paths.home });
  const fxStore = createExchangeRateStore(paths.pluginDataDir, { home: paths.home });
  const rates = pricingStore.get().rates || [];
  const fxRates = fxStore.get().rates || {};

  const requests = attachPricing(parsed.requests || [], rates, { pricingMode: resolvedPricingMode });
  const totalCostUsd = requests.reduce((sum, req) => sum + (req.costUsd || 0), 0);
  const pricedCount = requests.filter(req => req.costUsd != null).length;
  const cacheSavingsUsd = estimateCacheSavingsUsd(requests, rates, { pricingMode: resolvedPricingMode });
  const anomalies = annotateCacheAnomalies(requests);
  const routingSwitches = annotateModelRoutingSwitches(requests);

  return {
    found: true,
    dataDir,
    conversationId: parsed.conversationId,
    title: conversation.title || '',
    updatedAtMs: conversation.updatedAtMs || null,
    modelName: parsed.modelName || '',
    latestResponseModel: parsed.latestResponseModel || '',
    routingKind: parsed.routingKind || '',
    routingBadge: parsed.routingBadge || '',
    variantSwitched: Boolean(parsed.variantSwitched),
    workspace: parsed.workspace || '',
    contextWindow: parsed.contextWindow || null,
    telemetry: parsed.telemetry || {},
    currency: resolvedCurrency,
    pricingMode: resolvedPricingMode,
    fxRates,
    costUsd: pricedCount > 0 ? totalCostUsd : (requests.length ? null : 0),
    cacheSavingsUsd,
    anomalies: [...anomalies.entries()].map(([id, info]) => ({ id, ...info })),
    routingSwitches: [...routingSwitches.entries()].map(([id, info]) => ({ id, ...info })),
    requests,
    recent
  };
}

export function formatSessionReport(report, { showRequests = false, listOnly = false, color } = {}) {
  const s = createStyler(color);
  if (listOnly) {
    const recent = report.recent || [];
    if (!recent.length) return s.dim('未找到任何会话记录。');
    const rows = recent.map(c => [
      c.conversationId.slice(0, 12),
      formatRelativeTime(c.updatedAtMs),
      (c.title || '(无标题)').replace(/\s+/g, ' ').slice(0, 60)
    ]);
    return `${s.bold(`最近会话 (${report.dataDir}):`)}\n${renderTable(['ID (prefix)', 'Updated', 'Title'], rows, { indent: '  ' })}`;
  }

  if (!report.found) {
    return s.yellow(`未找到会话记录 (${report.conversationId || report.dataDir})。`);
  }

  const fmtMoney = usd => formatCurrency(usd, report.currency, report.fxRates);
  const tel = report.telemetry || {};
  const ctx = report.contextWindow;
  const lines = [];

  lines.push(s.bold(`会话明细 · ${report.conversationId}`));
  if (report.title) lines.push(`  标题: ${report.title.replace(/\s+/g, ' ').slice(0, 90)}`);
  const workspaceLabel = typeof report.workspace === 'string'
    ? report.workspace
    : (report.workspace?.path || report.workspace?.name || '');
  lines.push(
    `  模型: ${s.cyan(report.modelName || '-')}` +
    (report.latestResponseModel ? ` (实际返回: ${report.latestResponseModel})` : '') +
    (workspaceLabel ? ` · 工作区: ${workspaceLabel}` : '')
  );

  if (ctx) {
    const pctColor = ctx.usedPercent >= 85 ? s.red : ctx.usedPercent >= 70 ? s.yellow : s.green;
    lines.push(
      `  上下文: ${renderProgressBar(ctx.usedPercent)} ${pctColor(formatPercent(ctx.usedPercent))}` +
      ` (${formatTokens(ctx.usedTokens)} / ${formatTokens(ctx.maxTokens)}, 剩余 ${formatPercent(ctx.freePercent)})`
    );
    if (Array.isArray(ctx.categories) && ctx.categories.length) {
      const topCats = ctx.categories
        .filter(c => c.tone !== 'free' && c.tokens > 0)
        .sort((a, b) => b.tokens - a.tokens)
        .slice(0, 5)
        .map(c => `${c.label} ${formatTokens(c.tokens)}(${formatPercent(c.percent)})`);
      if (topCats.length) lines.push(`  上下文构成: ${s.dim(topCats.join(' · '))}`);
    }
  } else {
    lines.push(`  上下文: ${s.dim('暂无上下文窗口快照')}`);
  }

  lines.push(
    `  Token 统计: ${s.bold(formatTokens(tel.totalTokens))}` +
    ` (Input ${formatTokens(tel.inputTokens)} · Cache ${s.green(formatTokens(tel.cacheReadTokens))} · Output ${formatTokens(tel.outputTokens)}` +
    (tel.thinkingTokens > 0 ? ` · Thinking ${formatTokens(tel.thinkingTokens)}` : '') + ')'
  );
  lines.push(
    `  缓存与费用: 命中率 ${tel.cacheHitPercent != null ? s.green(formatPercent(tel.cacheHitPercent)) : '-'}` +
    ` · 估算费用 ${s.bold(fmtMoney(report.costUsd))}` +
    (report.cacheSavingsUsd > 0 ? ` · 缓存节省 ${s.green(fmtMoney(report.cacheSavingsUsd))}` : '')
  );
  lines.push(
    `  请求与速度: ${tel.turnCount ?? 0} 轮 / ${tel.requestCount ?? 0} 次请求` +
    (Number.isFinite(tel.avgTtftMs) ? ` · Avg TTFT ${formatDurationMs(tel.avgTtftMs)}` : '') +
    (Number.isFinite(tel.tps) ? ` · ${tel.tps} tok/s` : '')
  );

  if (report.anomalies.length > 0) {
    lines.push(`  ${s.yellow(`⚠️ 检测到 ${report.anomalies.length} 次短间隔缓存回落`)}`);
  }
  if (report.routingSwitches.length > 0) {
    lines.push(`  ${s.cyan(`ℹ️ 检测到 ${report.routingSwitches.length} 次模型路由变化`)}`);
  }

  if (showRequests && report.requests.length > 0) {
    lines.push('');
    lines.push(s.bold(`最近请求 (共 ${report.requests.length} 条，显示末尾 15 条):`));
    const anomalyIds = new Set(report.anomalies.map(a => a.id));
    const rows = report.requests.slice(-15).map((r, idx, arr) => [
      `#${report.requests.length - arr.length + idx + 1}`,
      r.model || r.responseModel || '-',
      formatTokens(r.inputTokens),
      formatTokens(r.cacheReadTokens),
      formatTokens(r.outputTokens),
      `${formatPercent(r.cacheHitPercent)}${anomalyIds.has(r.id) ? ' !' : ''}`,
      formatDurationMs(r.ttftMs),
      fmtMoney(r.costUsd)
    ]);
    lines.push(renderTable(
      ['#', 'Model', 'Input', 'Cache', 'Output', 'Hit%', 'TTFT', 'Cost'],
      rows,
      { align: ['right', 'left', 'right', 'right', 'right', 'right', 'right', 'right'], indent: '  ' }
    ));
  }

  return lines.join('\n');
}
