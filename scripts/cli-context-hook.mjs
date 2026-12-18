#!/usr/bin/env node
import { evaluateContextHook } from '../cli/context-hook.mjs';

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { raw += chunk; });
process.stdin.on('end', () => {
  try {
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const { output } = evaluateContextHook(payload);
    process.stdout.write(`${JSON.stringify(output || {})}\n`);
  } catch (error) {
    process.stderr.write(`[agy-cli-powertools-context] ${error?.message || error}\n`);
    process.stdout.write('{}\n');
  }
});
