import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readAccountFile } from '../lib/account-file.mjs';
import { atomicWriteJson } from '../lib/atomic-fs.mjs';
import { createCredentialVault } from '../lib/credential-vault.mjs';
import { createStyler, formatRelativeTime, renderTable } from './format.mjs';
import { resolveCliPaths } from './paths.mjs';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ACCOUNT_NOTE_MAX_LENGTH = 80;
const ACCOUNT_NOTE_CONTROL_RE = /[\u0000-\u001f\u007f]/g;

export function sanitizeAccountNote(raw) {
  if (raw == null) return '';
  if (typeof raw !== 'string') throw new Error('备注格式无效');
  const stripped = raw.replace(ACCOUNT_NOTE_CONTROL_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!stripped) return '';
  return Array.from(stripped).slice(0, ACCOUNT_NOTE_MAX_LENGTH).join('').trim();
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function defaultRunCommand(cmd, args = [], opts = {}) {
  return spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: opts.timeout ?? 15_000,
    stdio: opts.inherit ? 'inherit' : 'pipe'
  });
}

function defaultIsDesktopRunning(platform = process.platform, runCmd = defaultRunCommand) {
  if (platform === 'darwin') {
    const res = runCmd('pgrep', ['-x', 'Antigravity'], { timeout: 3000 });
    return res.status === 0;
  }
  if (platform === 'linux') {
    const res = runCmd('pgrep', ['-f', 'antigravity'], { timeout: 3000 });
    return res.status === 0;
  }
  return false;
}

export function parseAgyLoginStatus(output = '') {
  const text = String(output || '').trim();
  const match = text.match(/Signed in as\s+([^\s()]+@[^\s()]+)/i);
  return {
    signedIn: Boolean(match),
    email: match ? match[1].trim() : '',
    raw: text
  };
}

export function parseAgyServerStatus(output = '') {
  const text = String(output || '').trim();
  const inactive = /\bStatus:\s*inactive\b/i.test(text) || /\bnot running\b/i.test(text);
  const active = !inactive && (/\bStatus:\s*(?:running|active|healthy)\b/i.test(text) || /\bPID:\s*\d+/i.test(text));
  const activeTurnsMatch = text.match(/Active turns:\s*(\d+)/i);
  const activeTurns = activeTurnsMatch ? Number(activeTurnsMatch[1]) : 0;
  return { running: active, activeTurns, raw: text };
}

function loadAccountsState(accountsPath) {
  const parsed = readAccountFile(accountsPath);
  if (!parsed) {
    return {
      version: 2,
      activeId: '',
      recoverySlot: null,
      pendingAlias: '',
      pendingSwitch: null,
      lastAutoSwitchAtMs: 0,
      accounts: []
    };
  }
  return {
    version: 2,
    activeId: typeof parsed.activeId === 'string' ? parsed.activeId : '',
    recoverySlot: parsed.recoverySlot ?? null,
    pendingAlias: typeof parsed.pendingAlias === 'string' ? parsed.pendingAlias : '',
    pendingSwitch: parsed.pendingSwitch ?? null,
    lastAutoSwitchAtMs: Number.isFinite(parsed.lastAutoSwitchAtMs) ? parsed.lastAutoSwitchAtMs : 0,
    accounts: Array.isArray(parsed.accounts) ? parsed.accounts : []
  };
}

function saveAccountsState(accountsPath, state) {
  atomicWriteJson(accountsPath, {
    ...state,
    version: 2
  });
}

function findAccount(accounts, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return null;
  const exact = accounts.find(a =>
    String(a.id || '').toLowerCase() === needle ||
    normalizeEmail(a.email) === needle ||
    String(a.alias || '').trim().toLowerCase() === needle
  );
  if (exact) return exact;
  const prefixMatches = accounts.filter(a =>
    String(a.id || '').toLowerCase().startsWith(needle) ||
    normalizeEmail(a.email).startsWith(needle) ||
    (a.alias && String(a.alias).trim().toLowerCase().startsWith(needle))
  );
  if (prefixMatches.length === 1) return prefixMatches[0];
  if (prefixMatches.length > 1) {
    throw new Error(`"${query}" 匹配到多个账号：${prefixMatches.map(a => a.alias ? `${a.alias}(${a.email})` : a.email).join(', ')}`);
  }
  return null;
}

export function createCliAccountsManager({
  paths = resolveCliPaths(),
  vault = createCredentialVault({ home: paths.home }),
  runCommand = defaultRunCommand,
  isDesktopRunning = () => defaultIsDesktopRunning(process.platform, runCommand),
  now = () => Date.now(),
  agyBin = 'agy'
} = {}) {
  function checkAgyLoginStatus() {
    const res = runCommand(agyBin, ['login', '--status']);
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    return {
      exitCode: res.status ?? 1,
      ...parseAgyLoginStatus(combined)
    };
  }

  function checkAgyServerStatus() {
    const res = runCommand(agyBin, ['server', 'status']);
    const combined = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
    return {
      exitCode: res.status ?? 1,
      ...parseAgyServerStatus(combined)
    };
  }

  function fetchAgyUsageJson() {
    const res = runCommand(agyBin, ['usage', '--json'], { timeout: 20_000 });
    if (res.status !== 0) return null;
    try {
      return JSON.parse(String(res.stdout || '').trim());
    } catch {
      return null;
    }
  }

  function inspectActiveCredential() {
    const cap = typeof vault.probe === 'function' ? vault.probe() : { supported: Boolean(vault.supported), backend: vault.backend || '' };
    if (!cap.supported) {
      return { supported: false, reason: cap.reason || '当前系统不支持凭据库', exists: false, email: '', hash: '', refreshHash: '' };
    }
    const info = vault.inspectActive() || {};
    return {
      supported: true,
      backend: cap.backend || vault.backend || '',
      exists: Boolean(info.exists),
      unavailable: Boolean(info.unavailable),
      email: info.email || '',
      hash: info.hash || '',
      refreshHash: info.refreshHash || ''
    };
  }

  function getStatus({ includeQuota = false } = {}) {
    const state = loadAccountsState(paths.accountsPath);
    const activeCred = inspectActiveCredential();
    const agyLogin = checkAgyLoginStatus();
    const server = checkAgyServerStatus();
    const email = activeCred.email || agyLogin.email;
    const matched = email ? state.accounts.find(a => normalizeEmail(a.email) === normalizeEmail(email)) || null : null;
    const quota = includeQuota ? fetchAgyUsageJson() : null;
    return {
      vaultSupported: activeCred.supported,
      vaultBackend: activeCred.backend || '',
      activeEmail: email,
      credentialPresent: activeCred.exists,
      agySignedIn: agyLogin.signedIn,
      agyLoginRaw: agyLogin.raw,
      savedAccount: matched ? { id: matched.id, alias: matched.alias || '', note: matched.note || '', hasCredential: matched.hasCredential !== false } : null,
      savedCount: state.accounts.length,
      server,
      desktopRunning: isDesktopRunning(),
      ...(quota ? { quota } : {})
    };
  }

  function listAccounts() {
    const state = loadAccountsState(paths.accountsPath);
    const activeCred = inspectActiveCredential();
    const activeEmail = normalizeEmail(activeCred.email);
    const items = state.accounts.map(acct => {
      const saved = activeCred.supported ? (vault.inspectSaved(acct.id) || {}) : { exists: false };
      const isCurrent = activeEmail
        ? normalizeEmail(acct.email) === activeEmail
        : acct.id === state.activeId;
      return {
        id: acct.id,
        email: acct.email,
        alias: acct.alias || '',
        note: acct.note || '',
        disabled: Boolean(acct.disabled),
        quarantined: Boolean(acct.quarantined),
        isCurrent,
        hasCredential: Boolean(saved.exists),
        credentialMatchesEmail: !saved.exists || !saved.email || normalizeEmail(saved.email) === normalizeEmail(acct.email),
        lastUsedAtMs: acct.lastUsedAtMs ?? null,
        syncedAtMs: acct.syncedAtMs ?? null
      };
    });
    return {
      vaultSupported: activeCred.supported,
      vaultBackend: activeCred.backend || '',
      activeEmail: activeCred.email || '',
      activeId: state.activeId,
      accounts: items
    };
  }

  function saveCurrent({ alias = '', note } = {}) {
    const activeCred = inspectActiveCredential();
    if (!activeCred.supported) throw new Error(activeCred.reason || '当前系统不支持系统凭据库');
    if (activeCred.unavailable) throw new Error('无法读取系统钥匙串，请先解锁钥匙串后重试');
    if (!activeCred.exists) throw new Error('未检测到当前登录凭据，请先执行 agy login 登录账号');

    const agyLogin = checkAgyLoginStatus();
    const email = (activeCred.email || agyLogin.email || '').trim();
    if (!EMAIL_RE.test(email)) {
      throw new Error('无法识别当前登录账号邮箱，请先确认 agy login --status 正常');
    }

    const state = loadAccountsState(paths.accountsPath);
    const ts = now();
    let target = state.accounts.find(a => normalizeEmail(a.email) === normalizeEmail(email));
    const isNew = !target;
    if (!target) {
      target = {
        id: `acct-${randomUUID().slice(0, 8)}`,
        email,
        name: '',
        alias: '',
        avatarUrl: '',
        tier: { id: '', name: '' },
        groups: [],
        disabled: false,
        hasCredential: true,
        credHash: '',
        refreshHash: '',
        invalidCredHash: '',
        invalidRefreshHash: '',
        quarantined: false,
        onboardingAccepted: true,
        isGcpTos: null,
        syncedAtMs: ts,
        quotaObservedAtMs: null,
        lastUsedAtMs: ts
      };
      state.accounts.push(target);
    }

    const saved = vault.saveActiveTo(target.id, { expectedEmail: email });
    if (!saved?.ok) {
      throw new Error(saved?.error || '保存凭据到系统钥匙串失败');
    }

    if (typeof alias === 'string' && alias.trim()) {
      target.alias = alias.trim().slice(0, 48);
    }
    if (typeof note === 'string') {
      target.note = sanitizeAccountNote(note);
    }
    target.hasCredential = true;
    target.quarantined = false;
    target.credHash = saved.hash || activeCred.hash || target.credHash || '';
    target.refreshHash = saved.refreshHash || activeCred.refreshHash || target.refreshHash || '';
    target.lastUsedAtMs = ts;
    target.syncedAtMs = ts;
    state.activeId = target.id;
    state.pendingSwitch = null;

    saveAccountsState(paths.accountsPath, state);
    return {
      ok: true,
      created: isNew,
      account: { id: target.id, email: target.email, alias: target.alias || '', note: target.note || '' }
    };
  }

  function switchAccount(query, { restartServer = true, force = false } = {}) {
    if (!String(query || '').trim()) {
      throw new Error('请指定目标账号（邮箱、别名或 ID），例如：agy-pt account switch work');
    }
    const activeCred = inspectActiveCredential();
    if (!activeCred.supported) throw new Error(activeCred.reason || '当前系统不支持凭据切换');
    if (activeCred.unavailable) throw new Error('系统钥匙串不可用或已锁定，请先解锁后重试');

    const state = loadAccountsState(paths.accountsPath);
    const target = findAccount(state.accounts, query);
    if (!target) {
      throw new Error(`未找到账号 "${query}"，可先运行 agy-pt account list 查看已保存账号`);
    }
    if (target.disabled) {
      throw new Error(`账号 ${target.email} 已被禁用`);
    }
    if (target.quarantined) {
      throw new Error(`账号 ${target.email} 的本地凭据已隔离，请重新登录并 save`);
    }

    const savedInfo = vault.inspectSaved(target.id) || {};
    if (!savedInfo.exists) {
      throw new Error(`账号 ${target.email} 尚未保存有效凭据，请先登录该账号并执行 agy-pt account save`);
    }
    if (savedInfo.email && normalizeEmail(savedInfo.email) !== normalizeEmail(target.email)) {
      throw new Error(`凭据校验失败：槽位凭据属于 ${savedInfo.email}，与目标 ${target.email} 不一致`);
    }

    if (activeCred.exists && activeCred.email && normalizeEmail(activeCred.email) === normalizeEmail(target.email)) {
      state.activeId = target.id;
      saveAccountsState(paths.accountsPath, state);
      return {
        ok: true,
        unchanged: true,
        account: { id: target.id, email: target.email, alias: target.alias || '' },
        serverRestarted: false,
        desktopWarning: false
      };
    }

    // 1. Check shared CLI server before touching keychain so old LS cannot overwrite active credential.
    const serverBefore = checkAgyServerStatus();
    if (serverBefore.running && serverBefore.activeTurns > 0 && !force) {
      throw new Error(`共享 agy server 当前有 ${serverBefore.activeTurns} 个活跃任务。请等待任务完成，或传入 --force 强制重启切换。`);
    }

    // 2. Auto-backup current active account before swapping (only when email matches its slot).
    let backedUpEmail = '';
    if (activeCred.exists && activeCred.email) {
      const currentAcct = state.accounts.find(a => normalizeEmail(a.email) === normalizeEmail(activeCred.email));
      if (currentAcct && currentAcct.id !== target.id) {
        const backup = vault.saveActiveTo(currentAcct.id, { expectedEmail: currentAcct.email });
        if (backup?.ok) {
          currentAcct.hasCredential = true;
          if (backup.hash) currentAcct.credHash = backup.hash;
          if (backup.refreshHash) currentAcct.refreshHash = backup.refreshHash;
          backedUpEmail = currentAcct.email;
        }
      }
    }

    // 3. Stop running agy server prior to keychain swap to avoid stale-LS writeback.
    let stoppedServer = false;
    if (serverBefore.running && restartServer) {
      const stopRes = runCommand(agyBin, ['server', 'stop']);
      if (stopRes.status !== 0 && !force) {
        throw new Error(`停止 agy server 失败，已中止切号以防串号：${(stopRes.stderr || stopRes.stdout || '').trim()}`);
      }
      stoppedServer = true;
    }

    // 4. Restore target credential to active keychain target.
    const restored = vault.restoreToActive(target.id, { expectedEmail: target.email });
    if (!restored?.ok) {
      if (stoppedServer) runCommand(agyBin, ['server', 'start']);
      throw new Error(restored?.error || `恢复账号 ${target.email} 的凭据失败`);
    }

    const postCred = inspectActiveCredential();
    if (!postCred.exists || (postCred.email && normalizeEmail(postCred.email) !== normalizeEmail(target.email))) {
      if (stoppedServer) runCommand(agyBin, ['server', 'start']);
      throw new Error(`切号后校验失败：当前钥匙串为 ${postCred.email || '空'}，预期 ${target.email}`);
    }

    // 5. Update accounts.json metadata (compatible with desktop Powertools).
    const ts = now();
    target.hasCredential = true;
    if (restored.hash) target.credHash = restored.hash;
    if (restored.refreshHash) target.refreshHash = restored.refreshHash;
    target.lastUsedAtMs = ts;
    state.activeId = target.id;
    state.pendingSwitch = null;
    saveAccountsState(paths.accountsPath, state);

    // 6. Restart agy server if it was running before.
    let serverRestarted = false;
    if (stoppedServer) {
      const startRes = runCommand(agyBin, ['server', 'start']);
      serverRestarted = startRes.status === 0;
    }

    const verifyLogin = checkAgyLoginStatus();
    return {
      ok: true,
      unchanged: false,
      backedUpEmail,
      account: { id: target.id, email: target.email, alias: target.alias || '' },
      verifiedLoginEmail: verifyLogin.email || postCred.email,
      serverWasRunning: serverBefore.running,
      serverRestarted,
      desktopWarning: isDesktopRunning()
    };
  }

  function setAlias(query, alias = '') {
    const state = loadAccountsState(paths.accountsPath);
    const target = findAccount(state.accounts, query);
    if (!target) throw new Error(`未找到账号 "${query}"`);
    target.alias = String(alias || '').trim().slice(0, 48);
    saveAccountsState(paths.accountsPath, state);
    return { ok: true, account: { id: target.id, email: target.email, alias: target.alias } };
  }

  function setNote(query, note = '') {
    const state = loadAccountsState(paths.accountsPath);
    const target = findAccount(state.accounts, query);
    if (!target) throw new Error(`未找到账号 "${query}"`);
    target.note = sanitizeAccountNote(note);
    saveAccountsState(paths.accountsPath, state);
    return { ok: true, account: { id: target.id, email: target.email, note: target.note } };
  }

  function removeAccount(query) {
    const state = loadAccountsState(paths.accountsPath);
    const target = findAccount(state.accounts, query);
    if (!target) throw new Error(`未找到账号 "${query}"`);
    state.accounts = state.accounts.filter(a => a.id !== target.id);
    if (state.activeId === target.id) state.activeId = '';
    try { vault.removeSaved?.(target.id); } catch {}
    saveAccountsState(paths.accountsPath, state);
    return { ok: true, removed: { id: target.id, email: target.email, alias: target.alias || '' } };
  }

  function addAccountInteractive({ alias = '', note } = {}) {
    // Save current account first if signed in, so adding a new one never loses the existing slot.
    let backedUp = null;
    const currentStatus = getStatus();
    if (currentStatus.credentialPresent && currentStatus.activeEmail) {
      try {
        backedUp = saveCurrent();
      } catch {}
    }

    const logoutRes = runCommand(agyBin, ['logout'], { inherit: true, timeout: 30_000 });
    if (logoutRes.status !== 0) {
      throw new Error('执行 agy logout 失败，已保留原账号槽位，未做进一步修改');
    }
    const loginRes = runCommand(agyBin, ['login'], { inherit: true, timeout: 300_000 });
    if (loginRes.status !== 0) {
      throw new Error('执行 agy login 未完成。如需恢复原账号，请运行 agy-pt account switch <原账号>');
    }
    const saved = saveCurrent({ alias, note });
    return { ok: true, backedUp: backedUp?.account || null, added: saved.account };
  }

  return {
    getStatus,
    listAccounts,
    saveCurrent,
    switchAccount,
    setAlias,
    setNote,
    removeAccount,
    addAccountInteractive
  };
}

export function formatAccountStatus(status, { color } = {}) {
  const s = createStyler(color);
  const lines = [
    s.bold('Agy CLI 多账号状态'),
    `  当前账号: ${status.activeEmail ? s.green(status.activeEmail) : s.yellow('未登录')}` +
      (status.savedAccount?.alias ? ` (${s.cyan(status.savedAccount.alias)})` : '') +
      (status.savedAccount ? s.dim(` [${status.savedAccount.id}]`) : s.yellow(' [尚未保存到多账号槽位，可执行 agy-pt account save]')),
    `  凭据后端: ${status.vaultSupported ? `${status.vaultBackend} (已保存 ${status.savedCount} 个账号)` : s.red('不支持')}`,
    `  共享服务: ${status.server.running ? s.green(`运行中 (活跃任务 ${status.server.activeTurns})`) : s.dim('未运行 (inactive)')}`
  ];
  if (status.desktopRunning) {
    lines.push(`  桌面客户端: ${s.yellow('运行中（切号后如需桌面端同步，请重启桌面端 Antigravity）')}`);
  }
  return lines.join('\n');
}

export function formatAccountList(list, { color } = {}) {
  const s = createStyler(color);
  if (!list.accounts.length) {
    return `${s.bold('已保存账号 (0)')}\n  ${s.dim('暂无已保存账号。先运行 agy-pt account save 保存当前登录账号。')}`;
  }
  const rows = list.accounts.map(a => [
    a.isCurrent ? s.green('*') : '',
    a.id,
    a.alias || '-',
    a.email,
    a.hasCredential ? (a.credentialMatchesEmail ? s.green('OK') : s.red('Mismatch')) : s.yellow('Missing'),
    formatRelativeTime(a.lastUsedAtMs),
    a.note || ''
  ]);
  return [
    s.bold(`已保存账号 (${list.accounts.length} · 后端 ${list.vaultBackend || 'unknown'})`),
    renderTable(['', 'ID', 'Alias', 'Email', 'Vault', 'Last Used', 'Note'], rows, { indent: '  ' })
  ].join('\n');
}
