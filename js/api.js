import { buildDemoState, DEFAULT_SETTINGS } from './config.js';

const STORAGE_CONN = 'budget_ledger_conn_v2';
const STORAGE_CACHE = 'budget_ledger_cache_v2';
const STORAGE_DEMO = 'budget_ledger_demo_v2';

export function getConnectionConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_CONN);
    return raw ? JSON.parse(raw) : { url: '', token: '' };
  } catch {
    return { url: '', token: '' };
  }
}

export function saveConnectionConfig(url, token) {
  localStorage.setItem(STORAGE_CONN, JSON.stringify({
    url: (url || '').trim(),
    token: (token || '').trim(),
  }));
}

export function isLiveConnected() {
  const c = getConnectionConfig();
  return Boolean(c.url && c.token);
}

export function loadCachedData() {
  try {
    const key = isLiveConnected() ? STORAGE_CACHE : STORAGE_DEMO;
    const raw = localStorage.getItem(key);
    if (raw) return normalizeData(JSON.parse(raw));
  } catch { /* ignore */ }
  if (!isLiveConnected()) {
    const demo = normalizeData(buildDemoState());
    localStorage.setItem(STORAGE_DEMO, JSON.stringify(demo));
    return demo;
  }
  return null;
}

export function saveCachedData(data) {
  try {
    const key = isLiveConnected() ? STORAGE_CACHE : STORAGE_DEMO;
    localStorage.setItem(key, JSON.stringify(data));
  } catch { /* quota ignore */ }
}

export function resetDemoData() {
  const demo = normalizeData(buildDemoState());
  localStorage.setItem(STORAGE_DEMO, JSON.stringify(demo));
  return demo;
}

function toBool(v) {
  if (typeof v === 'boolean') return v;
  return String(v).toUpperCase() === 'TRUE' || v === '1' || v === 1;
}

export function normalizeData(raw) {
  const settings = { ...DEFAULT_SETTINGS };
  if (raw.settings) {
    Object.keys(raw.settings).forEach(k => {
      const val = raw.settings[k];
      if (['show_income', 'show_ar_ap', 'show_extra_io', 'show_accounts', 'email_reminder'].includes(k)) {
        settings[k] = toBool(val);
      } else {
        settings[k] = val;
      }
    });
  }
  return {
    categories: (raw.categories || []).map(c => ({
      ...c,
      default_budget: Number(c.default_budget) || 0,
      sort_order: Number(c.sort_order) || 99,
      active: toBool(c.active !== undefined ? c.active : true),
    })),
    budgets: (raw.budgets || []).map(b => ({
      month: String(b.month || 'DEFAULT').trim(),
      category: String(b.category || '').trim(),
      budget_amount: Number(b.budget_amount) || 0,
    })),
    recurring: (raw.recurring || []).map(r => ({
      ...r,
      amount: Number(r.amount) || 0,
      day_of_month: Number(r.day_of_month) || 1,
      is_variable: toBool(r.is_variable),
      enabled: toBool(r.enabled !== undefined ? r.enabled : true),
    })),
    categoryRules: (raw.categoryRules || []).map(r => ({
      ...r,
      priority: Number(r.priority) || 5,
      match_count: Number(r.match_count) || 0,
    })),
    extraLedger: (raw.extraLedger || []).map(e => ({
      ...e,
      amount: Number(e.amount) || 0,
      date: String(e.date || '').slice(0, 10),
    })),
    settings,
    transactions: (raw.transactions || []).map(t => ({
      ...t,
      date: String(t.date || '').slice(0, 10),
      amount: Number(t.amount) || 0,
      is_fixed: toBool(t.is_fixed),
      status: t.status || 'confirmed',
      type: t.type || (Number(t.amount) < 0 ? 'refund' : 'expense'),
    })),
  };
}

/**
 * 呼叫 Google Apps Script API（使用 text/plain 避開跨網域 CORS preflight 限制）
 */
export async function callGas(action, payload = {}, overrideConfig = null) {
  const cfg = overrideConfig || getConnectionConfig();
  if (!cfg.url || !cfg.token) {
    throw new Error('尚未設定 Google Apps Script 網址與金鑰');
  }
  const res = await fetch(cfg.url, {
    method: 'POST',
    mode: 'cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ token: cfg.token, action, payload }),
  });
  if (!res.ok) {
    throw new Error(`HTTP 錯誤 ${res.status}`);
  }
  const json = await res.json();
  if (!json.ok) {
    throw new Error(json.error || 'Apps Script 回傳錯誤');
  }
  return json.data;
}

export async function testGasConnection(url, token) {
  const data = await callGas('bootstrap', { month: '9999-99' }, { url: url.trim(), token: token.trim() });
  return {
    categoriesCount: (data.categories || []).length,
    recurringCount: (data.recurring || []).length,
    serverTime: data.serverTime,
  };
}
