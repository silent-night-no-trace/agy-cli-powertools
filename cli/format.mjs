const useColor = (stream = process.stdout) => {
  if (process.env.NO_COLOR != null && process.env.NO_COLOR !== '') return false;
  if (process.env.FORCE_COLOR === '0') return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
  return Boolean(stream?.isTTY);
};

export function createStyler(enabled = useColor()) {
  const wrap = (open, close) => text => (enabled ? `\x1b[${open}m${text}\x1b[${close}m` : String(text));
  return {
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    red: wrap(31, 39),
    green: wrap(32, 39),
    yellow: wrap(33, 39),
    blue: wrap(34, 39),
    cyan: wrap(36, 39),
    gray: wrap(90, 39)
  };
}

export function formatTokens(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${Math.round(abs)}`;
}

export function formatPercent(value, digits = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return `${n.toFixed(digits)}%`;
}

export function formatDurationMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '-';
  if (n < 1000) return `${Math.round(n)}ms`;
  if (n < 60_000) return `${(n / 1000).toFixed(1)}s`;
  const mins = Math.floor(n / 60_000);
  const secs = Math.round((n % 60_000) / 1000);
  return `${mins}m${secs}s`;
}

export function formatRelativeTime(timestampMs, now = Date.now()) {
  if (!Number.isFinite(timestampMs)) return '-';
  const diff = Math.max(0, now - timestampMs);
  if (diff < 60_000) return `${Math.max(1, Math.round(diff / 1000))}s ago`;
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
  return `${Math.round(diff / 86_400_000)}d ago`;
}

export function renderProgressBar(percent, width = 20) {
  const p = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  const filled = Math.round((p / 100) * width);
  return `[${'#'.repeat(filled)}${'-'.repeat(Math.max(0, width - filled))}]`;
}

export function visibleLength(str) {
  const plain = String(str ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  let width = 0;
  for (const ch of plain) {
    const code = ch.codePointAt(0);
    // Approximate East Asian Wide/Fullwidth characters as width 2
    if (
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0x1f300 && code <= 0x1faff)
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

function padCell(str, targetWidth, align = 'left') {
  const s = String(str ?? '');
  const pad = Math.max(0, targetWidth - visibleLength(s));
  return align === 'right' ? `${' '.repeat(pad)}${s}` : `${s}${' '.repeat(pad)}`;
}

export function renderTable(headers, rows, { align = [], indent = '' } = {}) {
  const widths = headers.map((h, i) => Math.max(
    visibleLength(h),
    ...rows.map(r => visibleLength(r[i] ?? ''))
  ));
  const sep = widths.map(w => '-'.repeat(w)).join('  ');
  const lines = [
    `${indent}${headers.map((h, i) => padCell(h, widths[i], align[i])).join('  ')}`,
    `${indent}${sep}`
  ];
  for (const row of rows) {
    lines.push(`${indent}${row.map((cell, i) => padCell(cell, widths[i], align[i])).join('  ')}`);
  }
  return lines.join('\n');
}
