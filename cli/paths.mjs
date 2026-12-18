import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { atomicWriteJson } from '../lib/atomic-fs.mjs';

export const DEFAULT_CLI_SETTINGS = Object.freeze({
  currency: 'USD',
  pricingMode: 'standard',
  defaultRange: 'today',
  defaultSource: 'cli',
  contextHook: Object.freeze({
    enabled: false,
    mode: 'summary', // 'summary' | 'alert'
    warnPercent: 70,
    criticalPercent: 85,
    showCost: true,
    showCacheAnomaly: true,
    showRoutingSwitch: true
  })
});

function isCliDirPath(dirPath = '') {
  return /(?:^|[\\/])antigravity-cli$/i.test(String(dirPath || '').trim().replace(/[\\/]+$/, ''));
}

export function resolveCliPaths({ home = homedir(), env = process.env } = {}) {
  const rawAppEnv = typeof env.ANTIGRAVITY_APP_DATA_DIR === 'string' ? env.ANTIGRAVITY_APP_DATA_DIR.trim() : '';
  const rawCliEnv = typeof env.ANTIGRAVITY_CLI_DATA_DIR === 'string' ? env.ANTIGRAVITY_CLI_DATA_DIR.trim() : '';

  const cliDataDir = rawCliEnv
    ? resolve(rawCliEnv)
    : (rawAppEnv && isCliDirPath(rawAppEnv) ? resolve(rawAppEnv) : join(home, '.gemini', 'antigravity-cli'));

  // Inside `agy` CLI subshells, ANTIGRAVITY_APP_DATA_DIR points to ~/.gemini/antigravity-cli.
  // Keep desktop appDataDir distinct so analytics sources ('cli' vs 'app') and shared plugin_data work reliably.
  const appDataDir = rawAppEnv && !isCliDirPath(rawAppEnv)
    ? resolve(rawAppEnv)
    : join(home, '.gemini', 'antigravity');

  const pluginDataDir = env.AGY_PT_DATA_DIR
    ? resolve(env.AGY_PT_DATA_DIR)
    : join(appDataDir, 'plugin_data', 'agy-powertools');
  const globalConfigDir = join(home, '.gemini', 'config');
  return {
    home,
    cliDataDir,
    appDataDir,
    pluginDataDir,
    globalConfigDir,
    globalHooksPath: join(globalConfigDir, 'hooks.json'),
    desktopSettingsPath: join(pluginDataDir, 'settings.json'),
    cliSettingsPath: join(pluginDataDir, 'cli-settings.json'),
    accountsPath: join(pluginDataDir, 'accounts.json')
  };
}

function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function normalizeCliSettings(raw = {}, desktopSettings = null) {
  const desktopCurrency = typeof desktopSettings?.currency === 'string' && desktopSettings.currency.trim()
    ? desktopSettings.currency.trim().toUpperCase()
    : DEFAULT_CLI_SETTINGS.currency;
  const desktopPricingMode = desktopSettings?.pricingMode === 'promo' ? 'promo' : DEFAULT_CLI_SETTINGS.pricingMode;
  const currency = typeof raw?.currency === 'string' && raw.currency.trim()
    ? raw.currency.trim().toUpperCase()
    : desktopCurrency;
  const pricingMode = raw?.pricingMode === 'promo' || raw?.pricingMode === 'standard'
    ? raw.pricingMode
    : desktopPricingMode;
  const defaultRange = typeof raw?.defaultRange === 'string' && raw.defaultRange.trim()
    ? raw.defaultRange.trim()
    : DEFAULT_CLI_SETTINGS.defaultRange;
  const defaultSource = ['cli', 'app', 'all'].includes(raw?.defaultSource)
    ? raw.defaultSource
    : DEFAULT_CLI_SETTINGS.defaultSource;
  const rawHook = raw?.contextHook && typeof raw.contextHook === 'object' ? raw.contextHook : {};
  const warnPercent = Number.isFinite(Number(rawHook.warnPercent))
    ? Math.max(10, Math.min(99, Number(rawHook.warnPercent)))
    : DEFAULT_CLI_SETTINGS.contextHook.warnPercent;
  const criticalPercent = Number.isFinite(Number(rawHook.criticalPercent))
    ? Math.max(warnPercent, Math.min(100, Number(rawHook.criticalPercent)))
    : Math.max(warnPercent, DEFAULT_CLI_SETTINGS.contextHook.criticalPercent);
  return {
    currency,
    pricingMode,
    defaultRange,
    defaultSource,
    contextHook: {
      enabled: Boolean(rawHook.enabled),
      mode: rawHook.mode === 'alert' ? 'alert' : 'summary',
      warnPercent,
      criticalPercent,
      showCost: rawHook.showCost !== false,
      showCacheAnomaly: rawHook.showCacheAnomaly !== false,
      showRoutingSwitch: rawHook.showRoutingSwitch !== false
    }
  };
}

export function createCliSettingsStore(paths = resolveCliPaths()) {
  function get() {
    const desktop = readJsonSafe(paths.desktopSettingsPath);
    const local = readJsonSafe(paths.cliSettingsPath);
    return normalizeCliSettings(local || {}, desktop);
  }
  function update(patch = {}) {
    const current = get();
    const next = normalizeCliSettings({
      ...current,
      ...patch,
      contextHook: {
        ...current.contextHook,
        ...(patch?.contextHook && typeof patch.contextHook === 'object' ? patch.contextHook : {})
      }
    });
    atomicWriteJson(paths.cliSettingsPath, next);
    return next;
  }
  return { get, update, path: paths.cliSettingsPath };
}
