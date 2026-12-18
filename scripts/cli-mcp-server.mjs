#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createCliAccountsManager } from '../cli/accounts.mjs';
import { formatSessionMarkdown, formatStatsMarkdown } from '../cli/in-chat.mjs';
import { resolveCliPaths } from '../cli/paths.mjs';
import { collectSessionReport, collectStatsReport } from '../cli/stats.mjs';

const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const PROTOCOL_VERSION = '2024-11-05';

export const MCP_TOOLS = [
  {
    name: 'pt_stats',
    description: 'Query local Antigravity CLI (agy) token usage, cache hit rate, estimated cost, cache savings, and model/project breakdowns.',
    inputSchema: {
      type: 'object',
      properties: {
        range: {
          type: 'string',
          enum: ['today', 'yesterday', '24h', 'week', '30d', 'month', 'all'],
          description: 'Time window preset (default: today)'
        },
        source: {
          type: 'string',
          enum: ['cli', 'app', 'all'],
          description: 'Usage source filter (default: cli)'
        },
        currency: {
          type: 'string',
          description: 'Display currency code, e.g. USD or CNY'
        },
        byProject: {
          type: 'boolean',
          description: 'Include per-project breakdown table'
        }
      }
    }
  },
  {
    name: 'pt_session',
    description: 'Inspect a local Antigravity CLI session: context window usage %, category breakdown, token totals, cache hit rate, cache-drop anomalies, and recent requests.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: 'Conversation ID or prefix (omit to inspect the most recent CLI session)'
        },
        showRequests: {
          type: 'boolean',
          description: 'Include recent per-request table'
        },
        listOnly: {
          type: 'boolean',
          description: 'List recent CLI conversations instead of inspecting one'
        },
        currency: {
          type: 'string',
          description: 'Display currency code, e.g. USD or CNY'
        }
      }
    }
  },
  {
    name: 'pt_account_status',
    description: 'Inspect the currently signed-in Antigravity CLI account, OS keychain vault state, and shared agy server status.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'pt_account_list',
    description: 'List saved Antigravity multi-account slots stored in the OS credential vault (read-only).',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  }
];

export function handleMcpRequest(msg, { paths = resolveCliPaths(), accountsManager = null } = {}) {
  if (!msg || typeof msg !== 'object') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const { id, method, params = {} } = msg;

  // Notifications have no id and expect no response.
  if (id === undefined && (method === 'notifications/initialized' || method?.startsWith('notifications/'))) {
    return null;
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: {
          name: 'agy-cli-powertools',
          version: PKG.version
        }
      }
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: MCP_TOOLS }
    };
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name || '');
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    try {
      let text = '';
      if (toolName === 'pt_stats') {
        const report = collectStatsReport({
          range: args.range,
          source: args.source,
          currency: args.currency,
          paths
        });
        text = formatStatsMarkdown(report, { byProject: Boolean(args.byProject) });
      } else if (toolName === 'pt_session') {
        const report = collectSessionReport({
          conversationId: args.conversationId || '',
          currency: args.currency,
          paths
        });
        text = formatSessionMarkdown(report, {
          showRequests: Boolean(args.showRequests),
          listOnly: Boolean(args.listOnly)
        });
      } else if (toolName === 'pt_account_status') {
        const mgr = accountsManager || createCliAccountsManager({ paths });
        const st = mgr.getStatus();
        text = JSON.stringify({
          activeEmail: st.activeEmail,
          savedAccount: st.savedAccount,
          savedCount: st.savedCount,
          vaultBackend: st.vaultBackend,
          serverRunning: st.server.running,
          activeTurns: st.server.activeTurns
        }, null, 2);
      } else if (toolName === 'pt_account_list') {
        const mgr = accountsManager || createCliAccountsManager({ paths });
        const list = mgr.listAccounts();
        text = JSON.stringify(list, null, 2);
      } else {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` }
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text }],
          isError: false
        }
      };
    } catch (error) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `Error: ${error?.message || error}` }],
          isError: true
        }
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code: -32601, message: `Method not found: ${method}` }
  };
}

function startStdio() {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  const dispatch = line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      return;
    }
    const resp = handleMcpRequest(parsed);
    if (resp) process.stdout.write(`${JSON.stringify(resp)}\n`);
  };

  process.stdin.on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) dispatch(line);
  });
  process.stdin.on('end', () => {
    if (buffer.trim()) dispatch(buffer);
  });
}

const isDirectRun = process.argv[1] && new URL(import.meta.url).pathname.endsWith(process.argv[1].replace(/\\/g, '/').split('/').slice(-2).join('/'));
if (isDirectRun) {
  startStdio();
}
