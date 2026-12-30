import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteJson } from '../lib/atomic-fs.mjs';
import {
  buildHookCommand,
  CONTEXT_HOOK_KEY,
  defaultHookScriptPath,
  disableContextHook,
  isEphemeralNpxPath
} from './context-hook.mjs';
import { createCliSettingsStore, resolveCliPaths } from './paths.mjs';
import {
  defaultStatusLineScriptPath,
  disableStatusLine,
  enableStatusLine,
  getStatusLineStatus
} from './statusline.mjs';

export const PLUGIN_DIR_NAME = 'agy-cli-powertools';

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export function defaultMcpScriptPath() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cli-mcp-server.mjs');
}

export function resolvePluginInstallDir(paths = resolveCliPaths()) {
  return join(paths.globalConfigDir, 'plugins', PLUGIN_DIR_NAME);
}

function buildSkillMarkdown() {
  return `---
name: agy-pt
description: >-
  Use when the user asks about Antigravity CLI (agy) token usage, estimated cost,
  cache hit rate, current session context window breakdown, or multi-account status/slots.
---

# Agy CLI Powertools (\`agy-pt\`)

Use the bundled MCP tools when the user asks for usage, cost, context, or account status inside an \`agy\` session:

- \`pt_stats\`: Query token usage, cache hit rate, estimated cost, cache savings, and model/project breakdowns (\`range\`: \`today\` | \`week\` | \`30d\` | \`month\` | \`all\`, \`currency\`: \`USD\` | \`CNY\`, \`byProject\`: boolean).
- \`pt_session\`: Inspect the current or recent CLI session's context window percentage, category breakdown, token totals, cache anomalies, and recent requests.
- \`pt_account_status\`: Check the currently signed-in account, OS keychain vault state, and shared \`agy server\` status.
- \`pt_account_list\`: List all saved multi-account slots (read-only).

## Zero-Token In-Window Shortcuts

Remind the user (when helpful) that they can also type these shortcuts directly in the \`agy\` input box with **zero model token cost**:

- \`:pt stats [--today|--week|--all] [--currency CNY] [--by-project]\`
- \`:pt session [--requests|--list]\`
- \`:pt account status\` / \`:pt account list\` / \`:pt account save [alias]\` / \`:pt account switch <alias>\`
- \`:pt statusline status\` / \`:pt statusline on|off|compact|bar\` / \`:pt statusline quota both|5h|weekly\`
- \`:pt hook status\` / \`:pt hook on|off\` / \`:pt hook mode summary|alert\`
`;
}

export function installAgyPlugin({
  paths = resolveCliPaths(),
  nodePath = process.execPath,
  hookScriptPath = defaultHookScriptPath(),
  mcpScriptPath = defaultMcpScriptPath(),
  statusLineScriptPath = defaultStatusLineScriptPath(),
  enableAutoHint = true,
  mode,
  warnPercent,
  criticalPercent,
  quotaMode,
  enableMcp = true,
  enableStatusLine: shouldEnableStatusLine = true,
  stackWithDefault
} = {}) {
  const pluginDir = resolvePluginInstallDir(paths);
  const skillDir = join(pluginDir, 'skills', 'agy-pt');
  mkdirSync(skillDir, { recursive: true });

  // 1. plugin.json
  atomicWriteJson(join(pluginDir, 'plugin.json'), {
    name: PLUGIN_DIR_NAME,
    displayName: 'Agy CLI Powertools',
    version: PKG.version,
    description: PKG.description,
    repository: PKG.repository
  });

  // 2. hooks.json (both `:pt ...` in-window zero-token commands and automatic context/cache hints)
  const hookCommand = buildHookCommand({ nodePath, scriptPath: hookScriptPath });
  atomicWriteJson(join(pluginDir, 'hooks.json'), {
    [CONTEXT_HOOK_KEY]: {
      enabled: true,
      PreInvocation: [{ type: 'command', command: hookCommand, timeout: 5 }],
      PostInvocation: [{ type: 'command', command: hookCommand, timeout: 5 }]
    }
  });

  // 3. skills/agy-pt/SKILL.md
  writeFileSync(join(skillDir, 'SKILL.md'), buildSkillMarkdown(), 'utf8');

  // 4. mcp_config.json (optional, enabled by default)
  const mcpPath = join(pluginDir, 'mcp_config.json');
  if (enableMcp) {
    atomicWriteJson(mcpPath, {
      mcpServers: {
        'agy-cli-powertools': {
          command: nodePath,
          args: [mcpScriptPath]
        }
      }
    });
  } else if (existsSync(mcpPath)) {
    rmSync(mcpPath, { force: true });
  }

  // 5. Avoid duplicate hook execution if previously installed in global ~/.gemini/config/hooks.json
  if (existsSync(paths.globalHooksPath)) {
    try {
      const globalHooks = JSON.parse(readFileSync(paths.globalHooksPath, 'utf8'));
      if (globalHooks && Object.hasOwn(globalHooks, CONTEXT_HOOK_KEY)) {
        disableContextHook({ paths, removeEntry: true });
      }
    } catch {}
  }

  // 6. Persist CLI auto-hint settings
  const settings = createCliSettingsStore(paths).update({
    contextHook: {
      enabled: Boolean(enableAutoHint),
      ...(mode ? { mode } : {}),
      ...(warnPercent != null ? { warnPercent } : {}),
      ...(criticalPercent != null ? { criticalPercent } : {})
    }
  });

  // 7. Configure graphical bottom statusLine in ~/.gemini/antigravity-cli/settings.json
  let statusLineResult = null;
  if (shouldEnableStatusLine) {
    statusLineResult = enableStatusLine({
      paths,
      nodePath,
      scriptPath: statusLineScriptPath,
      ...(stackWithDefault !== undefined ? { stackWithDefault } : {}),
      ...(warnPercent != null ? { warnPercent } : {}),
      ...(criticalPercent != null ? { criticalPercent } : {}),
      ...(quotaMode !== undefined ? { quotaMode } : {})
    });
  }

  const ephemeralWarning = isEphemeralNpxPath(hookScriptPath)
    ? '检测到当前通过临时 npx 缓存安装，缓存清理后插件脚本可能失效；建议先执行 `npm i -g agy-cli-powertools` 后再运行 `agy-pt plugin install`。'
    : '';

  return {
    ok: true,
    version: PKG.version,
    pluginDir,
    mcpEnabled: Boolean(enableMcp),
    statusLineEnabled: Boolean(statusLineResult?.ok),
    statusLine: statusLineResult,
    config: settings.contextHook,
    ...(ephemeralWarning ? { ephemeralWarning } : {})
  };
}

export function uninstallAgyPlugin({ paths = resolveCliPaths(), keepStatusLine = false } = {}) {
  const pluginDir = resolvePluginInstallDir(paths);
  const existed = existsSync(pluginDir);
  if (existed) {
    rmSync(pluginDir, { recursive: true, force: true });
  }
  let statusLineRemoved = false;
  if (!keepStatusLine) {
    const slStatus = getStatusLineStatus({ paths });
    if (slStatus.managedByUs) {
      disableStatusLine({ paths, removeEntry: true });
      statusLineRemoved = true;
    }
  }
  return { ok: true, removed: existed, statusLineRemoved, pluginDir };
}

export function getAgyPluginStatus({ paths = resolveCliPaths() } = {}) {
  const pluginDir = resolvePluginInstallDir(paths);
  const manifestPath = join(pluginDir, 'plugin.json');
  let manifest = null;
  try {
    if (existsSync(manifestPath)) manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {}
  const settings = createCliSettingsStore(paths).get();
  const statusLine = getStatusLineStatus({ paths });
  return {
    installed: Boolean(manifest),
    version: manifest?.version || '',
    pluginDir,
    hasHooks: existsSync(join(pluginDir, 'hooks.json')),
    hasMcp: existsSync(join(pluginDir, 'mcp_config.json')),
    hasSkill: existsSync(join(pluginDir, 'skills', 'agy-pt', 'SKILL.md')),
    autoHint: settings.contextHook,
    statusLine
  };
}
