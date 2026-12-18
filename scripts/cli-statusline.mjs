#!/usr/bin/env node
import { renderStatusLine } from '../cli/statusline.mjs';

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { raw += chunk; });
process.stdin.on('end', () => {
  try {
    const payload = raw.trim() ? JSON.parse(raw) : {};
    const line = renderStatusLine(payload, { color: true });
    if (line) process.stdout.write(`${line}\n`);
  } catch {
    // Fail silently so agy CLI never counts consecutive statusLine failures.
  }
});
