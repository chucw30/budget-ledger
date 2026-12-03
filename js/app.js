import {
  DEFAULT_CATEGORIES,
  DEFAULT_SETTINGS,
  GEMINI_PROMPT_TEMPLATE,
  PAYMENT_METHODS,
} from './config.js';
import {
  callGas,
  getConnectionConfig,
  isLiveConnected,
  loadCachedData,
  normalizeData,
  resetDemoData,
  saveCachedData,
  saveConnectionConfig,
  testGasConnection,
} from './api.js';
import {
  autoCategorize,
  normalizeDateStr,
  parseGeminiBatchPaste,
  parseQuickText,
  safeEvalMath,
  todayStr,
} from './parser.js';
import {
  buildImportPreview,
  detectCsvPreset,
  parseCsvMatrix,
  readCsvFileSmart,
} from './csv-import.js';
import { InvoiceQRScanner } from './qr-invoice.js';

/* ==================== APP STATE ==================== */

const state = {
  data: loadCachedData() || {
    categories: DEFAULT_CATEGORIES,
    budgets: [],
    recurring: [],
    categoryRules: [],
    extraLedger: [],
    settings: { ...DEFAULT_SETTINGS },
    transactions: [],
  },
  currentMonth: todayStr().slice(0, 7),
  activeTab: 'dashboard',
  txFilter: { query: '', category: 'ALL', type: 'ALL' },
  importSubTab: 'gemini',
  importPreview: [],
  csvRawMatrix: null,
  csvMapping: null,
  csvSourceType: 'csv_card',
  analyticsRange: '12m',
  analyticsSearch: '',
  budgetEditScope: 'DEFAULT',
  syncing: false,
  charts: {},
  qrScanner: null,
};

/* ==================== HELPERS ==================== */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtMoney(n) {
  const num = Math.round(Number(n) || 0);
  return (num < 0 ? '-$' : '$') + Math.abs(num).toLocaleString('zh-TW');
}

function showToast(msg, duration = 2600) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), duration);
}

function getMonthProgressPct(ym) {
  const [y, m] = ym.split('-').map(Number);
  const now = new Date();
  const curY = now.getFullYear();
  const curM = now.getMonth() + 1;
  if (y < curY || (y === curY && m < curM)) return 100;
  if (y > curY || (y === curY && m > curM)) return 0;
  const daysInMonth = new Date(y, m, 0).getDate();
  return Math.round((now.getDate() / daysInMonth) * 100);
}

function shiftMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function getCategoryMeta(name) {
  return (
    state.data.categories.find(c => c.name === name) || {
      name,
      kind: 'expense',
      icon: '🏷️',
      color: '#6366f1',
      default_budget: 0,
      active: true,
    }
  );
}

function getActiveExpenseCategories() {
  return state.data.categories
    .filter(c => c.kind === 'expense' && c.active)
    .sort((a, b) => (a.sort_order || 99) - (b.sort_order || 99));
}

function getIncomeCategories() {
  return state.data.categories
    .filter(c => c.kind === 'income' && c.active)
    .sort((a, b) => (a.sort_order || 99) - (b.sort_order || 99));
}

function getBudgetFor(ym, categoryName) {
  const exact = state.data.budgets.find(b => b.month === ym && b.category === categoryName);
  if (exact) return Number(exact.budget_amount) || 0;
  const def = state.data.budgets.find(b => b.month === 'DEFAULT' && b.category === categoryName);
  if (def) return Number(def.budget_amount) || 0;
  return getCategoryMeta(categoryName).default_budget || 0;
}

function getMonthTransactions(ym) {
  return state.data.transactions.filter(t => String(t.date || '').startsWith(ym));
}

function isRegularBudgetTx(tx) {
  return tx.type === 'expense' || tx.type === 'refund';
}

/* ==================== SYNC & DATA MUTATIONS ==================== */

async function syncFromGas(silent = false) {
  if (!isLiveConnected()) {
    updateConnIndicator();
    return;
  }
  state.syncing = true;
  updateConnIndicator();
  try {
    const remote = await callGas('bootstrap', {});
    state.data = normalizeData(remote);
    saveCachedData(state.data);
    render();
    if (!silent) showToast('已從 Google Sheet 同步最新資料');
  } catch (err) {
    showToast('同步失敗：' + err.message, 3800);
  } finally {
    state.syncing = false;
    updateConnIndicator();
  }
}

async function mutateAction(action, payload, localApplyFn) {
  // 樂觀更新本地狀態並快取
  const localResult = localApplyFn();
  saveCachedData(state.data);
  render();

  if (!isLiveConnected()) {
    return localResult;
  }
  try {
    state.syncing = true;
    updateConnIndicator();
    const remoteRes = await callGas(action, payload);
    return remoteRes;
  } catch (err) {
    showToast('雲端寫入失敗，請檢查連線：' + err.message, 4000);
    throw err;
  } finally {
    state.syncing = false;
    updateConnIndicator();
  }
}

/* ==================== THEME & NAVIGATION ==================== */

function initTheme() {
  const saved = localStorage.getItem('budget_ledger_theme');
  if (saved === 'dark' || saved === 'light') {
    document.documentElement.setAttribute('data-theme', saved);
  } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('budget_ledger_theme', next);
  if (state.activeTab === 'analytics') render();
}

function getNavItems() {
  const items = [
    { id: 'dashboard', label: '總覽', icon: '📊' },
    { id: 'transactions', label: '明細', icon: '🧾' },
    { id: 'recurring', label: '固定', icon: '🔄' },
    { id: 'import', label: '匯入', icon: '✨' },
    { id: 'analytics', label: '分析', icon: '📈' },
  ];
  if (state.data.settings.show_ar_ap) {
    items.push({ id: 'extra', label: '分帳', icon: '🤝' });
  }
  items.push({ id: 'settings', label: '設定', icon: '⚙️' });
  return items;
}

function renderNav() {
  const items = getNavItems();
  const sidebarNav = $('#sidebarNav');
  sidebarNav.innerHTML = items
    .map(
      it => `
      <button class="nav-item ${state.activeTab === it.id ? 'active' : ''}" data-nav="${it.id}">
        <span class="nav-icon">${it.icon}</span>
        <span>${it.label}</span>
      </button>`
    )
    .join('');

  // 手機底部導覽列最多顯示 5～6 個核心分頁
  const bottomNav = $('#bottomNav');
  const mobileItems = items.slice(0, 6);
  bottomNav.innerHTML = mobileItems
    .map(
      it => `
      <button class="${state.activeTab === it.id ? 'active' : ''}" data-nav="${it.id}">
        <span class="b-ico">${it.icon}</span>
        <span>${it.label}</span>
      </button>`
    )
    .join('');

  $$('[data-nav]').forEach(btn => {
    btn.onclick = () => {
      if (state.qrScanner) state.qrScanner.stop();
      state.activeTab = btn.dataset.nav;
      render();
      window.scrollTo({ top: 0, behavior: 'instant' });
    };
  });
}

function updateConnIndicator() {
  const pill = $('#connPill');
  const txt = $('#connText');
  pill.classList.remove('live', 'syncing');
  if (state.syncing) {
    pill.classList.add('syncing');
    txt.textContent = '同步中...';
  } else if (isLiveConnected()) {
    pill.classList.add('live');
    txt.textContent = 'Google 同步';
  } else {
    txt.textContent = '示範模式';
  }
}

/* ==================== VIEW 1: DASHBOARD ==================== */

function renderDashboard() {
  const ym = state.currentMonth;
  const timePct = getMonthProgressPct(ym);
  const mode = state.data.settings.pacing_mode || 'variable';
  const monthTx = getMonthTransactions(ym);

  // 篩選本月預算內的支出/退款
  const allRegular = monthTx.filter(isRegularBudgetTx);
  const variableRegular = allRegular.filter(t => !t.is_fixed);
  const fixedRegular = allRegular.filter(t => t.is_fixed);
  const pendingBills = monthTx.filter(t => t.status === 'pending');

  const activeRegular =
    mode === 'variable' ? variableRegular : mode === 'fixed' ? fixedRegular : allRegular;

  // 計算各類別的支出與預算
  const activeCats = getActiveExpenseCategories();
  // 若該月有歷史退休類別的消費，一併納入顯示
  const extraHistCats = [...new Set(activeRegular.map(t => t.category))].filter(
    name => !activeCats.some(c => c.name === name)
  );
  const displayCats = [
    ...activeCats,
    ...extraHistCats.map(name => getCategoryMeta(name)),
  ];

  // 計算當月固定支出每類總額（用於「日常變動」模式下從該類預算扣除已保留固定額度，或直接顯示可控餘額）
  const fixedByCat = {};
  fixedRegular.forEach(t => {
    fixedByCat[t.category] = (fixedByCat[t.category] || 0) + Number(t.amount);
  });

  let totalSpent = 0;
  let totalBudget = 0;

  const catCardsData = displayCats.map(cat => {
    const rawBudget = getBudgetFor(ym, cat.name);
    const spent = activeRegular
      .filter(t => t.category === cat.name)
      .reduce((s, t) => s + Number(t.amount), 0);
    const fixedAmt = fixedByCat[cat.name] || 0;

    // 在「日常變動」模式下，該類別可支配的變動預算 = 類別預算 - 該類固定支出（下限 0），讓時間進度完全準確！
    const effectiveBudget =
      mode === 'variable'
        ? Math.max(0, rawBudget - fixedAmt)
        : mode === 'fixed'
        ? fixedAmt || rawBudget
        : rawBudget;

    totalSpent += spent;
    totalBudget += effectiveBudget;

    const remain = effectiveBudget - spent;
    const pct = effectiveBudget > 0 ? Math.round((spent / effectiveBudget) * 100) : spent > 0 ? 100 : 0;
    const isOverPace = spent > 0 && (pct > timePct || remain < 0);

    return { cat, spent, rawBudget, effectiveBudget, fixedAmt, remain, pct, isOverPace };
  });

  const totalRemain = totalBudget - totalSpent;
  const totalPct = totalBudget > 0 ? Math.round((totalSpent / totalBudget) * 100) : 0;
  const totalOverPace = totalSpent > 0 && (totalPct > timePct || totalRemain < 0);

  // 可隱藏模組統計
  const s = state.data.settings;
  const monthIncome = monthTx
    .filter(t => t.type === 'income')
    .reduce((sum, t) => sum + Number(t.amount), 0);
  const monthAllExpense = allRegular.reduce((sum, t) => sum + Number(t.amount), 0);
  const monthExtraIn = monthTx
    .filter(t => t.type === 'extra_income')
    .reduce((sum, t) => sum + Number(t.amount), 0);
  const monthExtraOut = monthTx
    .filter(t => t.type === 'extra_expense')
    .reduce((sum, t) => sum + Number(t.amount), 0);
  const openReceivables = state.data.extraLedger
    .filter(e => e.status === 'open' && e.kind === 'receivable')
    .reduce((sum, e) => sum + Number(e.amount), 0);
  const openPayables = state.data.extraLedger
    .filter(e => e.status === 'open' && e.kind === 'payable')
    .reduce((sum, e) => sum + Number(e.amount), 0);

  const modeHint =
    mode === 'variable'
      ? `僅計算日常變動消費（已排除本月固定帳單 ${fmtMoney(
          fixedRegular.reduce((a, b) => a + b.amount, 0)
        )}，時間進度更精準）`
      : mode === 'fixed'
      ? '僅顯示本月固定／週期帳單項目'
      : '合併計算日常變動＋固定帳單（全 13 類別總預算）';

  const html = `
    <!-- 1. 一句話極速記帳列 -->
    <div class="quick-bar">
      <span style="font-size:18px;">⚡</span>
      <input id="dashQuickInput" type="text" placeholder="一句話快記：例如「午餐 120 牛肉麵」或「全聯 389」按 Enter" autocomplete="off" />
      <button class="btn btn-primary btn-sm" id="dashQuickSubmit">入帳</button>
    </div>
    <div id="dashQuickPreview" class="quick-preview hidden"></div>

    <!-- 2. 待確認浮動固定帳單提醒（如水電費） -->
    ${
      pendingBills.length > 0
        ? `
      <div class="pending-banner">
        <div style="font-weight:800;font-size:14px;color:var(--amber);margin-bottom:4px;">
          🔔 本月有 ${pendingBills.length} 筆浮動金額帳單待確認
        </div>
        ${pendingBills
          .map(
            p => `
          <div class="pending-item">
            <div>
              <div style="font-weight:700;">${esc(p.note || p.category)} <span class="tag">${esc(p.category)}</span></div>
              <div class="text-xs muted">${esc(p.date)} ・ 預估 ${fmtMoney(p.amount)}</div>
            </div>
            <div style="display:flex;gap:6px;align-items:center;">
              <input class="pending-input num" id="pending-inp-${esc(p.id)}" name="pending_amount" type="number" step="1" data-pending-input="${esc(p.id)}" value="${p.amount}" />
              <button class="btn btn-emerald btn-sm" data-confirm-pending="${esc(p.id)}">確認入帳</button>
            </div>
          </div>`
          )
          .join('')}
      </div>`
        : ''
    }

    <!-- 3. 核心預算節奏總覽卡片 -->
    <div class="card hero-card">
      <div class="hero-top">
        <div>
          <div class="text-xs" style="opacity:0.85;font-weight:700;">
            ${ym} ${mode === 'variable' ? '日常變動支出' : mode === 'fixed' ? '固定帳單支出' : '本月總支出'}
          </div>
          <div class="hero-amount num">${fmtMoney(totalSpent)}</div>
          <div class="hero-sub">${modeHint}</div>
        </div>
        <div class="segmented" id="pacingModeSeg">
          <button data-mode="variable" class="${mode === 'variable' ? 'active' : ''}">日常變動</button>
          <button data-mode="all" class="${mode === 'all' ? 'active' : ''}">全部合計</button>
          <button data-mode="fixed" class="${mode === 'fixed' ? 'active' : ''}">固定帳單</button>
        </div>
      </div>

      <div style="margin-top:14px;">
        <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;">
          <span>預算消耗 ${totalPct}% ${totalOverPace ? '⚠️ 超前時間進度' : '✅ 節奏健康'}</span>
          <span>目前時間進度 ${timePct}%</span>
        </div>
        <div class="pacing-track">
          <div class="pacing-fill ${totalOverPace ? 'over' : 'ok'}" style="width:${Math.min(100, Math.max(0, totalPct))}%"></div>
          <div class="time-needle" style="left:${timePct}%" title="目前時間進度 ${timePct}%"></div>
        </div>
      </div>

      <div class="hero-stats">
        <div>
          <div class="hero-stat-label">${mode === 'variable' ? '可控變動預算' : '本月總預算'}</div>
          <div class="hero-stat-val num">${fmtMoney(totalBudget)}</div>
        </div>
        <div>
          <div class="hero-stat-label">剩餘可用餘額</div>
          <div class="hero-stat-val num" style="color:${totalRemain < 0 ? '#fecdd3' : '#a7f3d0'}">${fmtMoney(totalRemain)}</div>
        </div>
        <div>
          <div class="hero-stat-label">本月總筆數</div>
          <div class="hero-stat-val num">${activeRegular.length} 筆</div>
        </div>
      </div>
    </div>

    <!-- 4. 可隱藏進階模組 KPI（僅在設定開啟時呈現） -->
    ${
      s.show_income || s.show_extra_io || s.show_ar_ap
        ? `
      <div class="kpi-strip">
        ${
          s.show_income
            ? `
          <div class="kpi-box">
            <div class="kpi-label">💼 本月總收入</div>
            <div class="kpi-value num text-emerald">${fmtMoney(monthIncome)}</div>
            <div class="text-xs muted">結餘 ${fmtMoney(monthIncome - monthAllExpense)} ・ 儲蓄率 ${
                monthIncome > 0 ? Math.round(((monthIncome - monthAllExpense) / monthIncome) * 100) : 0
              }%</div>
          </div>`
            : ''
        }
        ${
          s.show_extra_io
            ? `
          <div class="kpi-box">
            <div class="kpi-label">✨ 額外收支（不計預算）</div>
            <div class="kpi-value num">${fmtMoney(monthExtraIn - monthExtraOut)}</div>
            <div class="text-xs muted">收 ${fmtMoney(monthExtraIn)} / 支 ${fmtMoney(monthExtraOut)}</div>
          </div>`
            : ''
        }
        ${
          s.show_ar_ap
            ? `
          <div class="kpi-box" style="cursor:pointer;" id="jumpExtraBtn">
            <div class="kpi-label">🤝 未結清應收／應付</div>
            <div class="kpi-value num">${fmtMoney(openReceivables - openPayables)}</div>
            <div class="text-xs muted">應收 ${fmtMoney(openReceivables)} ・ 應付 ${fmtMoney(openPayables)}</div>
          </div>`
            : ''
        }
      </div>`
        : ''
    }

    <!-- 5. 13 類別預算進度卡片 -->
    <div class="card-header" style="margin-top:4px;">
      <h2 class="card-title">類別預算進度（垂直白／黑線 = 目前時間 ${timePct}%）</h2>
      <button class="btn btn-sm" id="dashRunRecBtn">⚡ 檢查本月固定帳單</button>
    </div>

    <div class="cat-grid">
      ${catCardsData
        .map(
          item => `
        <div class="cat-card ${item.isOverPace ? 'alert-pacing' : ''}" data-cat-jump="${esc(item.cat.name)}">
          <div class="cat-top">
            <div class="cat-name">
              <span>${item.cat.icon || '🏷️'}</span>
              <span>${esc(item.cat.name)}</span>
            </div>
            <span class="cat-badge ${item.isOverPace ? 'over' : 'ok'} num">
              ${item.pct}%${item.isOverPace ? ' ⚠️' : ''}
            </span>
          </div>
          <div class="pacing-track">
            <div class="pacing-fill ${item.remain < 0 ? 'over' : item.isOverPace ? 'warn' : 'ok'}" style="width:${Math.min(100, Math.max(0, item.pct))}%"></div>
            <div class="time-needle" style="left:${timePct}%"></div>
          </div>
          <div class="cat-meta num">
            <span>已花 <b>${fmtMoney(item.spent)}</b> / ${fmtMoney(item.effectiveBudget)}</span>
            <span class="${item.remain < 0 ? 'text-danger' : 'text-emerald'}" style="font-weight:700;">
              餘 ${fmtMoney(item.remain)}
            </span>
          </div>
          ${
            mode === 'variable' && item.fixedAmt > 0
              ? `<div class="text-xs muted" style="margin-top:4px;">含固定保留 ${fmtMoney(item.fixedAmt)}（總預算 ${fmtMoney(item.rawBudget)}）</div>`
              : ''
          }
        </div>`
        )
        .join('')}
    </div>
  `;

  $('#viewRoot').innerHTML = html;

  // Bind Dashboard Events
  const qInput = $('#dashQuickInput');
  const qPrev = $('#dashQuickPreview');
  const updateQuickPreview = () => {
    const parsed = parseQuickText(qInput.value, state.data.categories, state.data.categoryRules);
    if (!parsed) {
      qPrev.classList.add('hidden');
      return;
    }
    const meta = getCategoryMeta(parsed.category);
    qPrev.classList.remove('hidden');
    qPrev.innerHTML = `
      <span>解析預覽：<b>${parsed.date}</b> ・ ${meta.icon} <b>${esc(parsed.category)}</b> ・ <b class="num">${fmtMoney(parsed.amount)}</b> ${
      parsed.note ? `（${esc(parsed.note)}）` : ''
    }</span>
      <span class="text-xs">按 Enter 直接寫入</span>
    `;
  };
  qInput.addEventListener('input', updateQuickPreview);
  const submitQuick = async () => {
    const parsed = parseQuickText(qInput.value, state.data.categories, state.data.categoryRules);
    if (!parsed) {
      showToast('請輸入金額與項目，例如：午餐 120 排骨飯');
      return;
    }
    qInput.value = '';
    qPrev.classList.add('hidden');
    const newTx = {
      ...parsed,
      id: 'tx_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      created_at: new Date().toISOString(),
    };
    await mutateAction('add_transaction', newTx, () => {
      state.data.transactions.push(newTx);
      return newTx;
    });
    showToast(`已入帳：${newTx.category} ${fmtMoney(newTx.amount)}`);
  };
  qInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') submitQuick();
  });
  $('#dashQuickSubmit').onclick = submitQuick;

  // Pacing Mode Toggle
  $$('#pacingModeSeg button').forEach(btn => {
    btn.onclick = async () => {
      const nextMode = btn.dataset.mode;
      await mutateAction('save_settings', { pacing_mode: nextMode }, () => {
        state.data.settings.pacing_mode = nextMode;
      });
    };
  });

  // Confirm pending variable bills
  $$('[data-confirm-pending]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.confirmPending;
      const inp = $(`[data-pending-input="${id}"]`);
      const newAmt = Number(inp.value);
      if (isNaN(newAmt)) return;
      await mutateAction('update_transaction', { id, amount: newAmt, status: 'confirmed' }, () => {
        const tx = state.data.transactions.find(t => t.id === id);
        if (tx) {
          tx.amount = newAmt;
          tx.status = 'confirmed';
        }
      });
      showToast(`已確認金額 ${fmtMoney(newAmt)} 並入帳`);
    };
  });

  // Jump to category transactions
  $$('[data-cat-jump]').forEach(card => {
    card.onclick = () => {
      state.txFilter.category = card.dataset.catJump;
      state.activeTab = 'transactions';
      render();
    };
  });

  if ($('#jumpExtraBtn')) {
    $('#jumpExtraBtn').onclick = () => {
      state.activeTab = 'extra';
      render();
    };
  }

  $('#dashRunRecBtn').onclick = () => runRecurringForCurrentMonth();
}

/* ==================== VIEW 2: TRANSACTIONS ==================== */

function renderTransactions() {
  const ym = state.currentMonth;
  const f = state.txFilter;
  const monthTx = getMonthTransactions(ym);

  const filtered = monthTx
    .filter(tx => {
      if (f.category !== 'ALL' && tx.category !== f.category) return false;
      if (f.type === 'variable' && (tx.is_fixed || !isRegularBudgetTx(tx))) return false;
      if (f.type === 'fixed' && !tx.is_fixed) return false;
      if (f.type === 'refund' && tx.type !== 'refund') return false;
      if (f.type === 'income' && tx.type !== 'income') return false;
      if (f.type === 'extra' && !['extra_income', 'extra_expense'].includes(tx.type)) return false;
      if (f.query) {
        const q = f.query.toLowerCase();
        const hay = `${tx.category} ${tx.note} ${tx.payment_method} ${tx.amount}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  // 依日期分組
  const groups = {};
  filtered.forEach(tx => {
    const d = tx.date || '未知日期';
    if (!groups[d]) groups[d] = [];
    groups[d].push(tx);
  });

  const sumFiltered = filtered.reduce((s, t) => s + Number(t.amount), 0);
  const allCats = [...new Set([...getActiveExpenseCategories().map(c => c.name), ...monthTx.map(t => t.category)])];

  $('#viewRoot').innerHTML = `
    <div class="card">
      <div class="form-grid" style="margin-bottom:0;">
        <input class="input" id="txSearchInp" type="search" placeholder="🔍 搜尋品項、備註、金額..." value="${esc(f.query)}" />
        <select class="select" id="txCatSel">
          <option value="ALL">全部分類</option>
          ${allCats.map(c => `<option value="${esc(c)}" ${f.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
        <select class="select" id="txTypeSel">
          <option value="ALL" ${f.type === 'ALL' ? 'selected' : ''}>全部類型</option>
          <option value="variable" ${f.type === 'variable' ? 'selected' : ''}>僅日常變動</option>
          <option value="fixed" ${f.type === 'fixed' ? 'selected' : ''}>僅固定帳單</option>
          <option value="refund" ${f.type === 'refund' ? 'selected' : ''}>退款／分帳回沖</option>
          ${state.data.settings.show_income ? `<option value="income" ${f.type === 'income' ? 'selected' : ''}>收入</option>` : ''}
          ${state.data.settings.show_extra_io ? `<option value="extra" ${f.type === 'extra' ? 'selected' : ''}>額外收支</option>` : ''}
        </select>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;font-size:13px;">
        <span class="muted">共 <b>${filtered.length}</b> 筆符合條件</span>
        <span class="num">小計：<b>${fmtMoney(sumFiltered)}</b></span>
      </div>
    </div>

    ${
      filtered.length === 0
        ? `<div class="card" style="text-align:center;padding:36px 16px;">
             <div style="font-size:32px;margin-bottom:8px;">📭</div>
             <div style="font-weight:700;">本月目前沒有符合的紀錄</div>
             <div class="text-sm muted" style="margin-top:4px;">點右下角「＋」快速記帳，或切換上方月份查看歷史帳務</div>
           </div>`
        : Object.keys(groups)
            .sort((a, b) => b.localeCompare(a))
            .map(date => {
              const daySum = groups[date]
                .filter(isRegularBudgetTx)
                .reduce((s, t) => s + Number(t.amount), 0);
              return `
                <div class="tx-day-header">
                  <span>${date}</span>
                  <span class="num">${fmtMoney(daySum)}</span>
                </div>
                ${groups[date]
                  .map(tx => {
                    const meta = getCategoryMeta(tx.category);
                    const isPositiveIn = tx.type === 'income' || tx.type === 'extra_income' || tx.amount < 0;
                    return `
                    <div class="tx-row" data-edit-tx="${esc(tx.id)}">
                      <div class="tx-left">
                        <div class="tx-icon">${meta.icon || '🏷️'}</div>
                        <div class="tx-info">
                          <div class="tx-title">${esc(tx.note || tx.category)}</div>
                          <div class="tx-sub">
                            <span>${esc(tx.category)}</span>
                            ${tx.is_fixed ? `<span class="tag fixed">固定</span>` : ''}
                            ${tx.status === 'pending' ? `<span class="tag pending">待確認</span>` : ''}
                            ${tx.type === 'refund' ? `<span class="tag refund">退款/分帳</span>` : ''}
                            ${tx.type === 'income' ? `<span class="tag refund">收入</span>` : ''}
                            ${tx.type.startsWith('extra_') ? `<span class="tag">額外收支</span>` : ''}
                            ${state.data.settings.show_accounts && tx.payment_method ? `<span class="tag">${esc(tx.payment_method)}</span>` : ''}
                          </div>
                        </div>
                      </div>
                      <div class="tx-amt num ${isPositiveIn ? 'text-emerald' : ''}">
                        ${tx.type === 'income' || tx.type === 'extra_income' ? '+' : ''}${fmtMoney(tx.amount)}
                      </div>
                    </div>`;
                  })
                  .join('')}
              `;
            })
            .join('')
    }
  `;

  $('#txSearchInp').oninput = e => {
    state.txFilter.query = e.target.value;
    renderTransactions();
  };
  $('#txCatSel').onchange = e => {
    state.txFilter.category = e.target.value;
    renderTransactions();
  };
  $('#txTypeSel').onchange = e => {
    state.txFilter.type = e.target.value;
    renderTransactions();
  };
  $$('[data-edit-tx]').forEach(row => {
    row.onclick = () => {
      const tx = state.data.transactions.find(t => t.id === row.dataset.editTx);
      if (tx) openTxModal(tx);
    };
  });
}

/* ==================== VIEW 3: RECURRING RULES ==================== */

async function runRecurringForCurrentMonth() {
  const ym = state.currentMonth;
  if (isLiveConnected()) {
    try {
      state.syncing = true;
      updateConnIndicator();
      const res = await callGas('run_recurring', { month: ym });
      await syncFromGas(true);
      showToast(
        res.created && res.created.length > 0
          ? `已為 ${ym} 自動建立 ${res.created.length} 筆固定帳單！`
          : `${ym} 的固定帳單皆已存在，無需重複建立`
      );
    } catch (err) {
      showToast('執行失敗：' + err.message);
    } finally {
      state.syncing = false;
      updateConnIndicator();
    }
    return;
  }

  // 示範模式本地執行相同冪等邏輯
  const [y, m] = ym.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const existingRecIds = new Set(
    getMonthTransactions(ym).map(t => t.recurring_id).filter(Boolean)
  );
  let created = 0;
  state.data.recurring.forEach(rule => {
    if (!rule.enabled || existingRecIds.has(rule.id)) return;
    if (rule.frequency === 'odd_months' && m % 2 === 0) return;
    if (rule.frequency === 'even_months' && m % 2 === 1) return;
    if (rule.frequency === 'yearly' && Number(rule.active_month) !== m) return;
    const day = String(Math.min(daysInMonth, Math.max(1, Number(rule.day_of_month) || 1))).padStart(2, '0');
    const amt = rule.formula ? safeEvalMath(rule.formula) || rule.amount : rule.amount;
    state.data.transactions.push({
      id: 'tx_rec_' + Date.now() + '_' + created,
      date: `${ym}-${day}`,
      type: 'expense',
      amount: amt,
      category: rule.category,
      note: rule.note || rule.name,
      is_fixed: true,
      recurring_id: rule.id,
      status: rule.is_variable ? 'pending' : 'confirmed',
      payment_method: rule.payment_method || '',
      source: 'recurring',
    });
    created++;
  });
  saveCachedData(state.data);
  render();
  showToast(created > 0 ? `已為 ${ym} 建立 ${created} 筆固定帳單` : `${ym} 的固定帳單都已經建立過了`);
}

function renderRecurring() {
  const rules = state.data.recurring;
  const freqLabel = r => {
    if (r.frequency === 'odd_months') return `單數月 ${r.day_of_month} 日`;
    if (r.frequency === 'even_months') return `雙數月 ${r.day_of_month} 日`;
    if (r.frequency === 'yearly') return `每年 ${r.active_month || 1} 月 ${r.day_of_month} 日`;
    return `每月 ${r.day_of_month} 日`;
  };
  const monthlyEst = rules
    .filter(r => r.enabled)
    .reduce((sum, r) => {
      const a = r.formula ? safeEvalMath(r.formula) || r.amount : r.amount;
      if (r.frequency === 'odd_months' || r.frequency === 'even_months') return sum + a / 2;
      if (r.frequency === 'yearly') return sum + a / 12;
      return sum + a;
    }, 0);

  $('#viewRoot').innerHTML = `
    <div class="card">
      <div class="card-header" style="margin-bottom:6px;">
        <div>
          <div class="card-title">週期性固定帳單引擎</div>
          <div class="text-xs muted">每月 1 號由 Google Apps Script 自動入帳，月均固定支出約 <b class="num">${fmtMoney(monthlyEst)}</b></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sm" id="runRecNowBtn">⚡ 補跑 ${state.currentMonth}</button>
          <button class="btn btn-primary btn-sm" id="addRecBtn">＋ 新增規則</button>
        </div>
      </div>
    </div>

    ${rules
      .map(r => {
        const meta = getCategoryMeta(r.category);
        const calcAmt = r.formula ? safeEvalMath(r.formula) || r.amount : r.amount;
        return `
        <div class="tx-row" style="opacity:${r.enabled ? 1 : 0.55};" data-edit-rec="${esc(r.id)}">
          <div class="tx-left">
            <div class="tx-icon">${meta.icon || '🔄'}</div>
            <div class="tx-info">
              <div class="tx-title">${esc(r.name)} ${!r.enabled ? '<span class="tag">已停用</span>' : ''}</div>
              <div class="tx-sub">
                <span class="tag fixed">${freqLabel(r)}</span>
                <span>${esc(r.category)}</span>
                ${r.is_variable ? '<span class="tag pending">浮動金額・每月待確認</span>' : ''}
                ${r.formula ? `<span class="tag">公式 ${esc(r.formula)}</span>` : ''}
              </div>
            </div>
          </div>
          <div class="tx-amt num">${fmtMoney(calcAmt)}</div>
        </div>`;
      })
      .join('')}
  `;

  $('#runRecNowBtn').onclick = () => runRecurringForCurrentMonth();
  $('#addRecBtn').onclick = () => openRecurringModal(null);
  $$('[data-edit-rec]').forEach(el => {
    el.onclick = () => {
      const rule = state.data.recurring.find(r => r.id === el.dataset.editRec);
      if (rule) openRecurringModal(rule);
    };
  });
}

/* ==================== VIEW 4: IMPORT & GEMINI AI ==================== */

function renderImport() {
  const sub = state.importSubTab;
  const activeCats = getActiveExpenseCategories();

  $('#viewRoot').innerHTML = `
    <div class="subtabs">
      <button class="subtab ${sub === 'gemini' ? 'active' : ''}" data-imptab="gemini">✨ Gemini 對話匯入（文字／照片）</button>
      <button class="subtab ${sub === 'csv' ? 'active' : ''}" data-imptab="csv">📄 載具 / 信用卡 CSV 匯入</button>
      <button class="subtab ${sub === 'qr' ? 'active' : ''}" data-imptab="qr">📷 紙本電子發票 QR 掃碼</button>
    </div>

    ${
      sub === 'gemini'
        ? `
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">搭配 Gemini 對話窗零成本記帳</div>
            <div class="text-xs muted">在手機 Gemini App 傳收據照片或消費明細 → 複製回覆貼到下方 → 一鍵預覽並寫入 Google Sheet</div>
          </div>
          <button class="btn btn-sm" id="copyGeminiPromptBtn">📋 複製 Gemini 專用指令</button>
        </div>
        <div class="field">
          <label>貼上 Gemini 回覆（支援 JSON、Markdown 程式碼區塊、CSV 或多行文字）</label>
          <textarea class="textarea" id="geminiPasteBox" placeholder='例如貼上 Gemini 回覆的 JSON，或直接輸入多行：\n12/2 午餐 145 排骨飯\n12/2 全聯 389 衛生紙與牛奶'></textarea>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button class="btn btn-primary" id="parseGeminiBtn">🔍 解析預覽</button>
        </div>
      </div>`
        : ''
    }

    ${
      sub === 'csv'
        ? `
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">財政部電子發票載具 ／ 銀行信用卡帳單 CSV 匯入</div>
            <div class="text-xs muted">100% 瀏覽器本地解析（自動支援 UTF-8 與台灣銀行常用 Big5 編碼），自動套用關鍵字分類＋偵測重複交易</div>
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>資料來源類型</label>
            <select class="select" id="csvSourceSel">
              <option value="csv_card" ${state.csvSourceType === 'csv_card' ? 'selected' : ''}>信用卡對帳單 CSV</option>
              <option value="csv_invoice" ${state.csvSourceType === 'csv_invoice' ? 'selected' : ''}>財政部電子發票載具 CSV</option>
            </select>
          </div>
          <div class="field">
            <label>選擇 CSV 檔案</label>
            <input class="input" type="file" id="csvFileInput" accept=".csv,.txt" />
          </div>
        </div>

        ${
          state.csvMapping && state.csvMapping.format !== 'mof_pipe' && state.csvMapping.headers.length > 0
            ? `
          <div style="margin-top:8px;padding-top:12px;border-top:1px solid var(--border);">
            <div class="text-xs muted" style="font-weight:700;margin-bottom:8px;">欄位對應確認（若自動偵測有誤可手動調整）：</div>
            <div class="form-grid">
              <div class="field">
                <label>日期欄</label>
                <select class="select" id="mapDateCol">
                  ${state.csvMapping.headers.map((h, i) => `<option value="${i}" ${state.csvMapping.dateCol === i ? 'selected' : ''}>${esc(h || `第 ${i + 1} 欄`)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label>商店／消費說明欄</label>
                <select class="select" id="mapMerchCol">
                  ${state.csvMapping.headers.map((h, i) => `<option value="${i}" ${state.csvMapping.merchantCol === i ? 'selected' : ''}>${esc(h || `第 ${i + 1} 欄`)}</option>`).join('')}
                </select>
              </div>
              <div class="field">
                <label>金額欄</label>
                <select class="select" id="mapAmtCol">
                  ${state.csvMapping.headers.map((h, i) => `<option value="${i}" ${state.csvMapping.amountCol === i ? 'selected' : ''}>${esc(h || `第 ${i + 1} 欄`)}</option>`).join('')}
                </select>
              </div>
            </div>
            <button class="btn btn-sm" id="reparseCsvBtn">套用欄位重新解析</button>
          </div>`
            : ''
        }
      </div>`
        : ''
    }

    ${
      sub === 'qr'
        ? `
      <div class="card" style="text-align:center;">
        <div class="card-title" style="margin-bottom:6px;">台灣紙本電子發票左側 QR Code 掃碼</div>
        <div class="text-xs muted" style="margin-bottom:12px;">完全於手機瀏覽器離線解析民國日期、總金額與品項，不需付費 OCR API</div>
        <div class="qr-box">
          <video id="qrVideo" playsinline muted></video>
          <div class="qr-frame"></div>
        </div>
        <div style="display:flex;gap:10px;justify-content:center;">
          <button class="btn btn-primary" id="startQrBtn">📷 開啟相機掃描</button>
          <button class="btn" id="stopQrBtn">⏹ 停止</button>
        </div>
        <div id="qrStatus" class="text-sm muted" style="margin-top:10px;"></div>
      </div>`
        : ''
    }

    <!-- 共用匯入預覽確認表 -->
    ${
      state.importPreview.length > 0
        ? `
      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">匯入預覽（已勾選 ${state.importPreview.filter(x => x._selected).length} / ${state.importPreview.length} 筆）</div>
            <div class="text-xs muted">疑似與既有帳務重複的項目已自動取消勾選；你可修改任何一筆的分類</div>
          </div>
          <div style="display:flex;gap:8px;">
            <button class="btn btn-sm" id="clearPreviewBtn">清空</button>
            <button class="btn btn-emerald btn-sm" id="commitImportBtn">✅ 確認寫入勾選項目</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>匯入</th>
                <th>日期</th>
                <th>分類</th>
                <th>品項／商家備註</th>
                <th class="right">金額</th>
                <th>狀態</th>
              </tr>
            </thead>
            <tbody>
              ${state.importPreview
                .map(
                  (it, idx) => `
                <tr>
                  <td><input type="checkbox" data-imp-chk="${idx}" ${it._selected ? 'checked' : ''} /></td>
                  <td class="num">${esc(it.date)}</td>
                  <td>
                    <select class="select" style="padding:4px 8px;width:auto;" data-imp-cat="${idx}">
                      ${activeCats.map(c => `<option value="${esc(c.name)}" ${it.category === c.name ? 'selected' : ''}>${c.icon} ${esc(c.name)}</option>`).join('')}
                    </select>
                  </td>
                  <td><input class="input" style="padding:4px 8px;min-width:140px;" data-imp-note="${idx}" value="${esc(it.note)}" /></td>
                  <td class="right num"><b>${fmtMoney(it.amount)}</b></td>
                  <td>${it._isDuplicate ? `<span class="tag dup" title="${esc(it._dupReason)}">疑似重複</span>` : `<span class="tag">新資料</span>`}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`
        : ''
    }
  `;

  $$('[data-imptab]').forEach(btn => {
    btn.onclick = () => {
      if (state.qrScanner) state.qrScanner.stop();
      state.importSubTab = btn.dataset.imptab;
      renderImport();
    };
  });

  if (sub === 'gemini') {
    $('#copyGeminiPromptBtn').onclick = async () => {
      try {
        await navigator.clipboard.writeText(GEMINI_PROMPT_TEMPLATE);
        showToast('已複製 Gemini 記帳專用指令！可直接貼到 Gemini 建立 Gem 或開始對話');
      } catch {
        openInfoModal('Gemini 記帳專用指令（請全選複製）', `<textarea class="textarea" style="min-height:280px;">${esc(GEMINI_PROMPT_TEMPLATE)}</textarea>`);
      }
    };
    $('#parseGeminiBtn').onclick = () => {
      const raw = $('#geminiPasteBox').value;
      const items = parseGeminiBatchPaste(raw, state.data.categories, state.data.categoryRules);
      if (items.length === 0) {
        showToast('無法解析出有效消費，請確認包含金額與項目');
        return;
      }
      // 防重複比對（同金額＋同分類 ±1 天，或同日且備註相符）
      state.importPreview = items.map((it, idx) => {
        const itTime = new Date(it.date + 'T00:00:00').getTime();
        const dup = state.data.transactions.find(ex => {
          if (Math.abs(Number(ex.amount) - it.amount) > 0.01) return false;
          const exTime = new Date(String(ex.date).slice(0, 10) + 'T00:00:00').getTime();
          const dayDiff = Math.abs(itTime - exTime);
          if (dayDiff > 86400000) return false;
          const sameCat = String(ex.category) === String(it.category);
          const noteMatch = it.note && ex.note && (String(ex.note).includes(it.note) || it.note.includes(String(ex.note)));
          return sameCat || (dayDiff === 0 && noteMatch);
        });
        return { ...it, _idx: idx, _isDuplicate: Boolean(dup), _dupReason: dup ? `疑似與 ${dup.date} [${dup.category}] 紀錄重複` : '', _selected: !dup };
      });
      renderImport();
      showToast(`已成功解析 ${items.length} 筆消費，請確認分類後寫入`);
    };
  }

  if (sub === 'csv') {
    $('#csvSourceSel').onchange = e => (state.csvSourceType = e.target.value);
    $('#csvFileInput').onchange = async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await readCsvFileSmart(file);
      const matrix = parseCsvMatrix(text);
      const preset = detectCsvPreset(matrix);
      state.csvRawMatrix = matrix;
      state.csvMapping = preset;
      state.importPreview = buildImportPreview(
        matrix,
        preset,
        state.data.transactions,
        state.data.categories,
        state.data.categoryRules,
        state.csvSourceType
      );
      renderImport();
      showToast(`已讀取 ${state.importPreview.length} 筆帳單紀錄`);
    };
    if ($('#reparseCsvBtn')) {
      $('#reparseCsvBtn').onclick = () => {
        state.csvMapping.dateCol = Number($('#mapDateCol').value);
        state.csvMapping.merchantCol = Number($('#mapMerchCol').value);
        state.csvMapping.amountCol = Number($('#mapAmtCol').value);
        state.importPreview = buildImportPreview(
          state.csvRawMatrix,
          state.csvMapping,
          state.data.transactions,
          state.data.categories,
          state.data.categoryRules,
          state.csvSourceType
        );
        renderImport();
      };
    }
  }

  if (sub === 'qr') {
    $('#startQrBtn').onclick = () => {
      const video = $('#qrVideo');
      const status = $('#qrStatus');
      status.textContent = '相機啟動中，請將紙本電子發票「左側 QR Code」對準綠框...';
      state.qrScanner = new InvoiceQRScanner(
        video,
        decoded => {
          status.textContent = `掃描成功！${decoded.date} ・ ${decoded.note} ・ ${fmtMoney(decoded.amount)}`;
          openTxModal({
            date: decoded.date,
            amount: decoded.amount,
            category: decoded.category,
            note: decoded.note,
            type: 'expense',
            source: 'qr_invoice',
            is_fixed: false,
          });
        },
        errMsg => {
          status.textContent = errMsg;
        }
      );
      state.qrScanner.start(state.data.categories, state.data.categoryRules);
    };
    $('#stopQrBtn').onclick = () => {
      if (state.qrScanner) state.qrScanner.stop();
      $('#qrStatus').textContent = '已停止相機';
    };
  }

  // Preview table bindings
  $$('[data-imp-chk]').forEach(cb => {
    cb.onchange = () => {
      state.importPreview[Number(cb.dataset.impChk)]._selected = cb.checked;
      renderImport();
    };
  });
  $$('[data-imp-cat]').forEach(sel => {
    sel.onchange = () => {
      state.importPreview[Number(sel.dataset.impCat)].category = sel.value;
    };
  });
  $$('[data-imp-note]').forEach(inp => {
    inp.oninput = () => {
      state.importPreview[Number(inp.dataset.impNote)].note = inp.value;
    };
  });
  if ($('#clearPreviewBtn')) {
    $('#clearPreviewBtn').onclick = () => {
      state.importPreview = [];
      renderImport();
    };
  }
  if ($('#commitImportBtn')) {
    $('#commitImportBtn').onclick = async () => {
      const chosen = state.importPreview
        .filter(x => x._selected)
        .map(({ _idx, _isDuplicate, _dupReason, _selected, ...clean }) => ({
          ...clean,
          id: 'tx_imp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          created_at: new Date().toISOString(),
        }));
      if (chosen.length === 0) {
        showToast('請至少勾選一筆要匯入的資料');
        return;
      }
      await mutateAction('batch_add_transactions', { items: chosen }, () => {
        state.data.transactions.push(...chosen);
        state.importPreview = [];
      });
      showToast(`已成功寫入 ${chosen.length} 筆交易至 Google Sheet！`);
    };
  }
}

/* ==================== VIEW 5: ANALYTICS ==================== */

function renderAnalytics() {
  Object.values(state.charts).forEach(ch => ch && ch.destroy());
  state.charts = {};

  const regularTx = state.data.transactions.filter(isRegularBudgetTx);
  const allMonths = [...new Set(regularTx.map(t => String(t.date).slice(0, 7)))].sort();

  const limit = state.analyticsRange === '6m' ? 6 : state.analyticsRange === '12m' ? 12 : allMonths.length;
  const targetMonths = allMonths.slice(-limit);
  const inRangeTx = regularTx.filter(t => targetMonths.includes(String(t.date).slice(0, 7)));

  const monthlyVar = targetMonths.map(ym =>
    inRangeTx.filter(t => t.date.startsWith(ym) && !t.is_fixed).reduce((s, t) => s + t.amount, 0)
  );
  const monthlyFix = targetMonths.map(ym =>
    inRangeTx.filter(t => t.date.startsWith(ym) && t.is_fixed).reduce((s, t) => s + t.amount, 0)
  );
  const grandTotal = inRangeTx.reduce((s, t) => s + t.amount, 0);
  const monthAvg = targetMonths.length > 0 ? grandTotal / targetMonths.length : 0;

  // 各類別統計與月平均比較
  const catTotals = {};
  inRangeTx.forEach(t => {
    catTotals[t.category] = (catTotals[t.category] || 0) + t.amount;
  });
  const catRows = Object.entries(catTotals)
    .map(([name, total]) => ({
      name,
      meta: getCategoryMeta(name),
      total,
      avg: targetMonths.length > 0 ? total / targetMonths.length : 0,
      budget: getBudgetFor('DEFAULT', name),
    }))
    .sort((a, b) => b.total - a.total);

  // 全歷史關鍵字搜尋
  const q = state.analyticsSearch.trim().toLowerCase();
  const searchHits = q
    ? state.data.transactions
        .filter(t => `${t.date} ${t.category} ${t.note} ${t.amount}`.toLowerCase().includes(q))
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 50)
    : [];

  $('#viewRoot').innerHTML = `
    <div class="card">
      <div class="card-header" style="margin-bottom:8px;">
        <div>
          <div class="card-title">跨月與年度消費趨勢（共 ${allMonths.length} 個月歷史資料）</div>
          <div class="text-xs muted">區間總花費 <b class="num">${fmtMoney(grandTotal)}</b> ・ 月均 <b class="num">${fmtMoney(monthAvg)}</b></div>
        </div>
        <div class="segmented light-seg" id="rangeSeg">
          <button data-range="6m" class="${state.analyticsRange === '6m' ? 'active' : ''}">近 6 月</button>
          <button data-range="12m" class="${state.analyticsRange === '12m' ? 'active' : ''}">近 12 月</button>
          <button data-range="all" class="${state.analyticsRange === 'all' ? 'active' : ''}">全部年份</button>
        </div>
      </div>
      <div class="chart-wrap"><canvas id="monthlyTrendChart"></canvas></div>
    </div>

    <div class="form-grid" style="grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));">
      <div class="card">
        <div class="card-title" style="margin-bottom:10px;">區間分類佔比</div>
        <div class="chart-wrap" style="height:260px;"><canvas id="catShareChart"></canvas></div>
      </div>
      <div class="card">
        <div class="card-title" style="margin-bottom:10px;">分類月平均 vs 預設月預算</div>
        <div class="table-wrap" style="max-height:260px;overflow-y:auto;">
          <table class="data-table">
            <thead>
              <tr><th>分類</th><th class="right">月均實際</th><th class="right">預設預算</th><th class="right">差異</th></tr>
            </thead>
            <tbody>
              ${catRows
                .map(r => {
                  const diff = r.budget - r.avg;
                  return `
                  <tr>
                    <td>${r.meta.icon} ${esc(r.name)}</td>
                    <td class="right num"><b>${fmtMoney(r.avg)}</b></td>
                    <td class="right num muted">${fmtMoney(r.budget)}</td>
                    <td class="right num ${diff < 0 ? 'text-danger' : 'text-emerald'}">${diff >= 0 ? '+' : ''}${fmtMoney(diff)}</td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title" style="margin-bottom:8px;">🔎 跨年度歷史消費全文檢索</div>
      <input class="input" id="histSearchInp" type="search" placeholder="輸入關鍵字搜尋所有歷史年份（例如：全聯、藏壽司、診所、Kobo、學費...）" value="${esc(state.analyticsSearch)}" />
      ${
        q
          ? `<div class="text-xs muted" style="margin:8px 0;">找到 ${searchHits.length} 筆（最多顯示最新 50 筆），合計 <b class="num">${fmtMoney(
              searchHits.reduce((s, t) => s + t.amount, 0)
            )}</b></div>
             <div style="max-height:300px;overflow-y:auto;">
               ${searchHits
                 .map(
                   t => `
                 <div class="tx-row" data-edit-hist="${esc(t.id)}">
                   <div class="tx-left">
                     <div class="tx-icon">${getCategoryMeta(t.category).icon}</div>
                     <div class="tx-info">
                       <div class="tx-title">${esc(t.note || t.category)}</div>
                       <div class="tx-sub"><span>${t.date}</span><span>${esc(t.category)}</span></div>
                     </div>
                   </div>
                   <div class="tx-amt num">${fmtMoney(t.amount)}</div>
                 </div>`
                 )
                 .join('')}
             </div>`
          : ''
      }
    </div>
  `;

  $$('#rangeSeg button').forEach(b => {
    b.onclick = () => {
      state.analyticsRange = b.dataset.range;
      renderAnalytics();
    };
  });
  $('#histSearchInp').oninput = e => {
    state.analyticsSearch = e.target.value;
    renderAnalytics();
  };
  $$('[data-edit-hist]').forEach(el => {
    el.onclick = () => {
      const tx = state.data.transactions.find(t => t.id === el.dataset.editHist);
      if (tx) openTxModal(tx);
    };
  });

  // Render Chart.js Charts
  if (typeof window.Chart === 'function' && targetMonths.length > 0) {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const textColor = isDark ? '#94a3b8' : '#475569';
    const gridColor = isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.07)';

    state.charts.trend = new window.Chart($('#monthlyTrendChart'), {
      type: 'bar',
      data: {
        labels: targetMonths,
        datasets: [
          { label: '日常變動', data: monthlyVar, backgroundColor: '#6366f1', borderRadius: 4, stack: 's' },
          { label: '固定帳單', data: monthlyFix, backgroundColor: '#0ea5e9', borderRadius: 4, stack: 's' },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: textColor } } },
        scales: {
          x: { stacked: true, ticks: { color: textColor }, grid: { display: false } },
          y: { stacked: true, ticks: { color: textColor }, grid: { color: gridColor } },
        },
      },
    });

    const topCats = catRows.slice(0, 8);
    state.charts.share = new window.Chart($('#catShareChart'), {
      type: 'doughnut',
      data: {
        labels: topCats.map(r => r.name),
        datasets: [
          {
            data: topCats.map(r => Math.max(0, r.total)),
            backgroundColor: topCats.map(r => r.meta.color || '#6366f1'),
            borderWidth: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '62%',
        plugins: { legend: { position: 'right', labels: { color: textColor, boxWidth: 12 } } },
      },
    });
  }
}

/* ==================== VIEW 6: EXTRA AR/AP & SPLITS (OPTIONAL) ==================== */

function renderExtraLedger() {
  const list = [...state.data.extraLedger].sort((a, b) => (a.status === 'open' ? -1 : 1));
  const openRec = list.filter(x => x.status === 'open' && x.kind === 'receivable').reduce((s, x) => s + x.amount, 0);
  const openPay = list.filter(x => x.status === 'open' && x.kind === 'payable').reduce((s, x) => s + x.amount, 0);

  $('#viewRoot').innerHTML = `
    <div class="kpi-strip">
      <div class="kpi-box">
        <div class="kpi-label">待收回（應收帳款）</div>
        <div class="kpi-value num text-emerald">${fmtMoney(openRec)}</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">待支付（應付帳款）</div>
        <div class="kpi-value num text-danger">${fmtMoney(openPay)}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-header" style="margin-bottom:0;">
        <div class="card-title">應收／應付與分帳追蹤（可於設定頁隨時隱藏）</div>
        <button class="btn btn-primary btn-sm" id="addExtraBtn">＋ 新增紀錄</button>
      </div>
    </div>

    ${
      list.length === 0
        ? `<div class="card muted" style="text-align:center;padding:28px;">目前沒有應收／應付或分帳紀錄</div>`
        : list
            .map(
              e => `
          <div class="tx-row" style="opacity:${e.status === 'settled' ? 0.55 : 1};">
            <div class="tx-left">
              <div class="tx-icon">${e.kind === 'receivable' ? '📥' : e.kind === 'payable' ? '📤' : '🤝'}</div>
              <div class="tx-info">
                <div class="tx-title">${esc(e.title)} ${e.counterparty ? `（${esc(e.counterparty)}）` : ''}</div>
                <div class="tx-sub">
                  <span>${esc(e.date)}</span>
                  <span class="tag">${e.kind === 'receivable' ? '應收' : e.kind === 'payable' ? '應付' : '分帳'}</span>
                  <span class="tag ${e.status === 'open' ? 'pending' : 'refund'}">${e.status === 'open' ? '未結清' : `已結清 ${e.settled_date || ''}`}</span>
                </div>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="tx-amt num">${fmtMoney(e.amount)}</span>
              ${
                e.status === 'open'
                  ? `<button class="btn btn-emerald btn-sm" data-settle-extra="${esc(e.id)}">結清</button>`
                  : `<button class="btn btn-danger btn-sm" data-del-extra="${esc(e.id)}">刪除</button>`
              }
            </div>
          </div>`
            )
            .join('')
    }
  `;

  $('#addExtraBtn').onclick = () => openExtraModal();
  $$('[data-settle-extra]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.settleExtra;
      const item = state.data.extraLedger.find(x => x.id === id);
      if (!item) return;
      const updated = { ...item, status: 'settled', settled_date: todayStr() };
      await mutateAction('save_extra', updated, () => {
        Object.assign(item, updated);
      });
      showToast('已標記為結清');
    };
  });
  $$('[data-del-extra]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.delExtra;
      await mutateAction('delete_extra', { id }, () => {
        state.data.extraLedger = state.data.extraLedger.filter(x => x.id !== id);
      });
      showToast('已刪除紀錄');
    };
  });
}

/* ==================== VIEW 7: SETTINGS ==================== */

function renderSettings() {
  const conn = getConnectionConfig();
  const s = state.data.settings;
  const activeCats = getActiveExpenseCategories();
  const scope = state.budgetEditScope;
  const sumBudget = activeCats.reduce((acc, c) => acc + getBudgetFor(scope, c.name), 0);

  $('#viewRoot').innerHTML = `
    <!-- 1. Google Sheet 連線設定 -->
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">🔗 Google Sheet 雲端資料庫連線（免費私有）</div>
          <div class="text-xs muted">貼上您部署的 Google Apps Script Web App 網址與私人金鑰（僅存於此裝置瀏覽器）</div>
        </div>
      </div>
      <div class="field">
        <label>Apps Script Web App 網址（https://script.google.com/macros/s/.../exec）</label>
        <input class="input" id="gasUrlInp" value="${esc(conn.url)}" placeholder="https://script.google.com/macros/s/xxxxx/exec" />
      </div>
      <div class="field">
        <label>私人 API Token（於 GAS 執行 initializeSystem() 後取得）</label>
        <input class="input" id="gasTokenInp" type="password" value="${esc(conn.token)}" placeholder="bl_xxxxxxxxxxxxxxxx" />
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn" id="testConnBtn">🧪 測試連線</button>
        <button class="btn btn-primary" id="saveConnBtn">💾 儲存並同步 Google Sheet</button>
        ${
          isLiveConnected()
            ? `<button class="btn btn-danger" id="disconnectBtn">切換回示範模式</button>`
            : `<button class="btn" id="resetDemoBtn">重置示範資料</button>`
        }
      </div>
    </div>

    <!-- 2. 可隱藏模組開關 -->
    <div class="card">
      <div class="card-title" style="margin-bottom:4px;">🎛️ 進階模組顯示開關（預設極簡隱藏）</div>
      <div class="text-xs muted" style="margin-bottom:8px;">需要時隨時開啟，不用時隱藏保持介面乾淨</div>

      ${[
        ['show_income', '💼 收入與儲蓄率', '紀錄薪資、獎金、股利，於總覽頁計算每月結餘與儲蓄率'],
        ['show_ar_ap', '🤝 應收／應付帳款與分帳', '開啟獨立「分帳」分頁，追蹤代墊款、應收應付與結清狀態'],
        ['show_extra_io', '✨ 額外收支（不計入月預算）', '獨立記錄紅包、退稅或非日常大筆開銷，不干擾月預算進度條'],
        ['show_accounts', '💳 付款方式／帳戶欄位', '在記帳表單與明細中顯示現金、信用卡、悠遊卡等付款方式'],
        ['email_reminder', '📧 每月 1 號固定帳單 Email 提醒', '自動產生當月固定帳單與水電待辦後，寄送一封摘要到您的 Gmail'],
      ]
        .map(
          ([key, title, desc]) => `
        <div class="switch-row">
          <div>
            <div style="font-weight:700;font-size:14px;">${title}</div>
            <div class="text-xs muted">${desc}</div>
          </div>
          <label class="switch">
            <input type="checkbox" data-setting-toggle="${key}" ${s[key] ? 'checked' : ''} />
            <span class="slider"></span>
          </label>
        </div>`
        )
        .join('')}
    </div>

    <!-- 3. 預算管理 -->
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">🎯 13 類別月預算設定（合計 <span class="num">${fmtMoney(sumBudget)}</span>）</div>
          <div class="text-xs muted">可調整長期預設預算，或僅針對 ${state.currentMonth} 單月覆蓋</div>
        </div>
        <div class="segmented light-seg" id="budgetScopeSeg">
          <button data-bscope="DEFAULT" class="${scope === 'DEFAULT' ? 'active' : ''}">預設每月</button>
          <button data-bscope="${state.currentMonth}" class="${scope !== 'DEFAULT' ? 'active' : ''}">僅 ${state.currentMonth}</button>
        </div>
      </div>
      <div class="form-grid">
        ${activeCats
          .map(
            c => `
          <div class="field" style="margin-bottom:4px;">
            <label>${c.icon} ${esc(c.name)}</label>
            <input class="input num" type="number" data-budget-cat="${esc(c.name)}" value="${getBudgetFor(scope, c.name)}" />
          </div>`
          )
          .join('')}
      </div>
      <div style="margin-top:12px;display:flex;justify-content:flex-end;">
        <button class="btn btn-primary" id="saveBudgetsBtn">💾 儲存預算設定</button>
      </div>
    </div>

    <!-- 4. 自動分類規則庫 -->
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">🧠 自動分類關鍵字規則（共 ${state.data.categoryRules.length} 條）</div>
          <div class="text-xs muted">用於一句話快記、載具發票與信用卡 CSV 匯入時的自動分類</div>
        </div>
      </div>
      <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap;">
        <input class="input" id="newRuleKw" style="flex:1;min-width:140px;" placeholder="輸入商家或關鍵字（如：家樂福）" />
        <select class="select" id="newRuleCat" style="width:auto;">
          ${activeCats.map(c => `<option value="${esc(c.name)}">${c.icon} ${esc(c.name)}</option>`).join('')}
        </select>
        <button class="btn btn-primary btn-sm" id="addRuleBtn">＋ 新增</button>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;max-height:190px;overflow-y:auto;">
        ${state.data.categoryRules
          .map(
            r => `
          <span class="tag" style="padding:5px 9px;gap:6px;font-size:12px;">
            <b>${esc(r.keyword)}</b> → ${esc(r.category)}
            <button data-del-rule="${esc(r.id)}" style="border:none;background:transparent;color:var(--danger);cursor:pointer;font-weight:700;padding:0;">×</button>
          </span>`
          )
          .join('')}
      </div>
    </div>

    <!-- 5. 備份匯出 -->
    <div class="card">
      <div class="card-header" style="margin-bottom:0;">
        <div>
          <div class="card-title">💾 本機 JSON 快照備份</div>
          <div class="text-xs muted">隨時下載一份完整資料檔案留存</div>
        </div>
        <button class="btn btn-sm" id="exportJsonBtn">⬇️ 下載備份</button>
      </div>
    </div>
  `;

  // Connection handlers
  $('#testConnBtn').onclick = async () => {
    const url = $('#gasUrlInp').value.trim();
    const token = $('#gasTokenInp').value.trim();
    if (!url || !token) return showToast('請先填入網址與 Token');
    showToast('測試連線中...');
    try {
      const info = await testGasConnection(url, token);
      showToast(`連線成功！讀取到 ${info.categoriesCount} 個分類、${info.recurringCount} 條固定規則`, 3500);
    } catch (err) {
      showToast('連線失敗：' + err.message, 4000);
    }
  };
  $('#saveConnBtn').onclick = async () => {
    saveConnectionConfig($('#gasUrlInp').value, $('#gasTokenInp').value);
    await syncFromGas(false);
  };
  if ($('#disconnectBtn')) {
    $('#disconnectBtn').onclick = () => {
      saveConnectionConfig('', '');
      state.data = loadCachedData();
      updateConnIndicator();
      render();
      showToast('已切換回示範模式');
    };
  }
  if ($('#resetDemoBtn')) {
    $('#resetDemoBtn').onclick = () => {
      state.data = resetDemoData();
      render();
      showToast('已重置示範資料');
    };
  }

  // Setting toggles
  $$('[data-setting-toggle]').forEach(cb => {
    cb.onchange = async () => {
      const key = cb.dataset.settingToggle;
      const val = cb.checked;
      await mutateAction('save_settings', { [key]: val ? 'TRUE' : 'FALSE' }, () => {
        state.data.settings[key] = val;
      });
      showToast(val ? '已開啟模組' : '已隱藏模組');
    };
  });

  // Budget scope & save
  $$('#budgetScopeSeg button').forEach(b => {
    b.onclick = () => {
      state.budgetEditScope = b.dataset.bscope;
      renderSettings();
    };
  });
  $('#saveBudgetsBtn').onclick = async () => {
    const budgetsObj = {};
    $$('[data-budget-cat]').forEach(inp => {
      budgetsObj[inp.dataset.budgetCat] = Number(inp.value) || 0;
    });
    const m = state.budgetEditScope;
    await mutateAction('save_budgets_batch', { month: m, budgets: budgetsObj }, () => {
      Object.entries(budgetsObj).forEach(([cat, amt]) => {
        const ex = state.data.budgets.find(b => b.month === m && b.category === cat);
        if (ex) ex.budget_amount = amt;
        else state.data.budgets.push({ month: m, category: cat, budget_amount: amt });
        if (m === 'DEFAULT') {
          const cObj = state.data.categories.find(c => c.name === cat);
          if (cObj) cObj.default_budget = amt;
        }
      });
    });
    showToast('預算設定已儲存！');
  };

  // Rules
  $('#addRuleBtn').onclick = async () => {
    const kw = $('#newRuleKw').value.trim();
    const cat = $('#newRuleCat').value;
    if (!kw) return showToast('請輸入關鍵字');
    const rule = { id: 'rule_' + Date.now(), keyword: kw, category: cat, priority: 10, match_count: 0 };
    await mutateAction('save_category_rule', rule, () => {
      state.data.categoryRules.push(rule);
    });
    showToast(`已新增規則：${kw} → ${cat}`);
  };
  $$('[data-del-rule]').forEach(btn => {
    btn.onclick = async () => {
      const id = btn.dataset.delRule;
      await mutateAction('delete_category_rule', { id }, () => {
        state.data.categoryRules = state.data.categoryRules.filter(r => r.id !== id);
      });
    };
  });

  $('#exportJsonBtn').onclick = () => {
    const blob = new Blob([JSON.stringify(state.data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `budget-ledger-backup-${todayStr()}.json`;
    a.click();
  };
}

/* ==================== MODALS ==================== */

function openModal(html) {
  $('#modalSheet').innerHTML = html;
  $('#modalBackdrop').classList.remove('hidden');
}

function closeModal() {
  $('#modalBackdrop').classList.add('hidden');
}

function openInfoModal(title, bodyHtml) {
  openModal(`
    <div class="modal-head">
      <h3>${esc(title)}</h3>
      <button class="icon-btn" id="closeModalBtn">✕</button>
    </div>
    ${bodyHtml}
  `);
  $('#closeModalBtn').onclick = closeModal;
}

function openTxModal(existing = null) {
  const isEdit = Boolean(existing && existing.id);
  const s = state.data.settings;
  let txType = existing?.type || 'expense';
  let selectedCat = existing?.category || '午餐';
  const activeExpCats = getActiveExpenseCategories();
  const incCats = getIncomeCategories();

  const renderForm = () => {
    const isInc = txType === 'income' || txType === 'extra_income';
    const cats = isInc ? incCats : activeExpCats;
    if (!cats.some(c => c.name === selectedCat)) selectedCat = cats[0]?.name || '其他';

    openModal(`
      <div class="modal-head">
        <h3>${isEdit ? '編輯交易明細' : '快速記帳'}</h3>
        <button class="icon-btn" id="closeModalBtn">✕</button>
      </div>

      ${
        !isEdit
          ? `
        <div class="field">
          <label>⚡ 一句話快記（可選，輸入自動填好下方欄位）</label>
          <input class="input" id="mQuickLine" placeholder="例如：午餐 120 牛肉麵 或 全聯 389" />
        </div>`
          : ''
      }

      <div class="subtabs" style="margin-bottom:12px;">
        <button class="subtab ${txType === 'expense' ? 'active' : ''}" data-mtype="expense">支出</button>
        <button class="subtab ${txType === 'refund' ? 'active' : ''}" data-mtype="refund">退款／分帳回沖</button>
        ${s.show_income ? `<button class="subtab ${txType === 'income' ? 'active' : ''}" data-mtype="income">收入</button>` : ''}
        ${s.show_extra_io ? `<button class="subtab ${txType === 'extra_expense' ? 'active' : ''}" data-mtype="extra_expense">額外支出</button>` : ''}
        ${s.show_extra_io ? `<button class="subtab ${txType === 'extra_income' ? 'active' : ''}" data-mtype="extra_income">額外收入</button>` : ''}
      </div>

      <div class="form-grid">
        <div class="field">
          <label>金額（支援算式如 105+45 或 34135/2）</label>
          <input class="input num" id="mAmount" style="font-size:20px;font-weight:800;" inputmode="decimal"
            value="${existing?.amount !== undefined ? Math.abs(existing.amount) : ''}" placeholder="0" autofocus />
        </div>
        <div class="field">
          <label>日期</label>
          <input class="input" id="mDate" type="date" value="${esc(existing?.date || todayStr())}" />
        </div>
      </div>

      <div class="field">
        <label>分類</label>
        <div class="cat-chips">
          ${cats
            .map(
              c => `
            <button type="button" class="cat-chip ${selectedCat === c.name ? 'selected' : ''}" data-mcat="${esc(c.name)}">
              <span style="font-size:18px;">${c.icon}</span>
              <span>${esc(c.name)}</span>
            </button>`
            )
            .join('')}
        </div>
      </div>

      <div class="field">
        <label>備註／品項說明</label>
        <input class="input" id="mNote" value="${esc(existing?.note || '')}" placeholder="商家、品項或備忘（選填）" />
      </div>

      <div class="form-grid">
        ${
          s.show_accounts
            ? `
          <div class="field">
            <label>付款方式／帳戶</label>
            <select class="select" id="mPay">
              <option value="">不指定</option>
              ${PAYMENT_METHODS.map(p => `<option value="${p}" ${existing?.payment_method === p ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
          </div>`
            : ''
        }
        <div class="field" style="justify-content:center;">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:14px;">
            <input type="checkbox" id="mIsFixed" ${existing?.is_fixed ? 'checked' : ''} />
            <span>標記為固定支出</span>
          </label>
        </div>
      </div>

      <div style="display:flex;gap:10px;margin-top:10px;">
        ${isEdit ? `<button class="btn btn-danger" id="mDeleteBtn">刪除</button>` : ''}
        <button class="btn btn-primary btn-block" id="mSaveBtn">${isEdit ? '儲存變更' : '確認入帳'}</button>
      </div>
    `);

    $('#closeModalBtn').onclick = closeModal;
    $$('[data-mtype]').forEach(b => {
      b.onclick = () => {
        txType = b.dataset.mtype;
        renderForm();
      };
    });
    $$('[data-mcat]').forEach(b => {
      b.onclick = () => {
        selectedCat = b.dataset.mcat;
        $$('[data-mcat]').forEach(x => x.classList.toggle('selected', x.dataset.mcat === selectedCat));
      };
    });
    if ($('#mQuickLine')) {
      $('#mQuickLine').oninput = e => {
        const p = parseQuickText(e.target.value, state.data.categories, state.data.categoryRules);
        if (!p) return;
        $('#mAmount').value = Math.abs(p.amount);
        $('#mDate').value = p.date;
        $('#mNote').value = p.note;
        selectedCat = p.category;
        if (p.amount < 0) txType = 'refund';
        $$('[data-mcat]').forEach(x => x.classList.toggle('selected', x.dataset.mcat === selectedCat));
      };
    }

    $('#mSaveBtn').onclick = async () => {
      const rawVal = safeEvalMath($('#mAmount').value);
      if (isNaN(rawVal) || rawVal === 0) return showToast('請輸入有效金額或算式');
      const finalAmt = txType === 'refund' ? -Math.abs(rawVal) : Math.abs(rawVal);
      const record = {
        id: isEdit ? existing.id : 'tx_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        date: $('#mDate').value || todayStr(),
        type: txType,
        amount: finalAmt,
        category: selectedCat,
        note: $('#mNote').value.trim(),
        is_fixed: $('#mIsFixed').checked,
        recurring_id: existing?.recurring_id || '',
        status: 'confirmed',
        payment_method: $('#mPay') ? $('#mPay').value : existing?.payment_method || '',
        source: existing?.source || 'manual',
        created_at: existing?.created_at || new Date().toISOString(),
      };
      closeModal();
      if (isEdit) {
        await mutateAction('update_transaction', record, () => {
          const idx = state.data.transactions.findIndex(t => t.id === record.id);
          if (idx >= 0) state.data.transactions[idx] = record;
        });
        showToast('已更新交易明細');
      } else {
        await mutateAction('add_transaction', record, () => {
          state.data.transactions.push(record);
        });
        showToast(`已入帳：${record.category} ${fmtMoney(record.amount)}`);
      }
    };

    if (isEdit && $('#mDeleteBtn')) {
      $('#mDeleteBtn').onclick = async () => {
        closeModal();
        await mutateAction('delete_transaction', { id: existing.id }, () => {
          state.data.transactions = state.data.transactions.filter(t => t.id !== existing.id);
        });
        showToast('已刪除該筆明細');
      };
    }
  };

  renderForm();
}

function openRecurringModal(rule = null) {
  const isEdit = Boolean(rule && rule.id);
  const cats = getActiveExpenseCategories();
  openModal(`
    <div class="modal-head">
      <h3>${isEdit ? '編輯週期帳單規則' : '新增週期帳單規則'}</h3>
      <button class="icon-btn" id="closeModalBtn">✕</button>
    </div>
    <div class="form-grid">
      <div class="field">
        <label>名稱</label>
        <input class="input" id="rName" value="${esc(rule?.name || '')}" placeholder="如：Spotify、亞太電信" />
      </div>
      <div class="field">
        <label>分類</label>
        <select class="select" id="rCat">
          ${cats.map(c => `<option value="${esc(c.name)}" ${(rule?.category || '其他') === c.name ? 'selected' : ''}>${c.icon} ${esc(c.name)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="form-grid">
      <div class="field">
        <label>金額</label>
        <input class="input num" id="rAmt" type="number" value="${rule?.amount || ''}" placeholder="588" />
      </div>
      <div class="field">
        <label>分帳算式（選填，優先於金額）</label>
        <input class="input" id="rFormula" value="${esc(rule?.formula || '')}" placeholder="例如：34135/2-0.5" />
      </div>
    </div>
    <div class="form-grid">
      <div class="field">
        <label>頻率</label>
        <select class="select" id="rFreq">
          <option value="monthly" ${(rule?.frequency || 'monthly') === 'monthly' ? 'selected' : ''}>每月</option>
          <option value="odd_months" ${rule?.frequency === 'odd_months' ? 'selected' : ''}>單數月（1/3/5/7/9/11月）</option>
          <option value="even_months" ${rule?.frequency === 'even_months' ? 'selected' : ''}>雙數月（2/4/6/8/10/12月）</option>
          <option value="yearly" ${rule?.frequency === 'yearly' ? 'selected' : ''}>每年指定月份</option>
        </select>
      </div>
      <div class="field">
        <label>扣款日（1～31）</label>
        <input class="input num" id="rDay" type="number" min="1" max="31" value="${rule?.day_of_month || 1}" />
      </div>
      <div class="field">
        <label>年繳月份（僅「每年」需填）</label>
        <input class="input num" id="rActMonth" type="number" min="1" max="12" value="${rule?.active_month || ''}" placeholder="如：4" />
      </div>
    </div>
    <div class="field">
      <label>備註</label>
      <input class="input" id="rNote" value="${esc(rule?.note || '')}" placeholder="寫入明細時的備註文字" />
    </div>
    <div style="display:flex;gap:18px;margin-bottom:14px;flex-wrap:wrap;">
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
        <input type="checkbox" id="rVar" ${rule?.is_variable ? 'checked' : ''} />
        <span>浮動金額（如水電費，每月先建立「待確認」卡片）</span>
      </label>
      <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
        <input type="checkbox" id="rEnabled" ${rule ? (rule.enabled ? 'checked' : '') : 'checked'} />
        <span>啟用此規則</span>
      </label>
    </div>
    <div style="display:flex;gap:10px;">
      ${isEdit ? `<button class="btn btn-danger" id="rDelBtn">刪除</button>` : ''}
      <button class="btn btn-primary btn-block" id="rSaveBtn">儲存規則</button>
    </div>
  `);

  $('#closeModalBtn').onclick = closeModal;
  $('#rSaveBtn').onclick = async () => {
    const formula = $('#rFormula').value.trim();
    const amt = formula ? safeEvalMath(formula) || Number($('#rAmt').value) || 0 : Number($('#rAmt').value) || 0;
    const item = {
      id: isEdit ? rule.id : 'rec_' + Date.now(),
      name: $('#rName').value.trim() || $('#rCat').value,
      category: $('#rCat').value,
      amount: amt,
      formula,
      day_of_month: Math.min(31, Math.max(1, Number($('#rDay').value) || 1)),
      frequency: $('#rFreq').value,
      active_month: $('#rActMonth').value,
      is_variable: $('#rVar').checked,
      payment_method: rule?.payment_method || '',
      note: $('#rNote').value.trim() || $('#rName').value.trim(),
      enabled: $('#rEnabled').checked,
    };
    closeModal();
    await mutateAction('save_recurring', item, () => {
      const idx = state.data.recurring.findIndex(x => x.id === item.id);
      if (idx >= 0) state.data.recurring[idx] = item;
      else state.data.recurring.push(item);
    });
    showToast('已儲存固定帳單規則');
  };
  if (isEdit && $('#rDelBtn')) {
    $('#rDelBtn').onclick = async () => {
      closeModal();
      await mutateAction('delete_recurring', { id: rule.id }, () => {
        state.data.recurring = state.data.recurring.filter(x => x.id !== rule.id);
      });
      showToast('已刪除固定帳單規則');
    };
  }
}

function openExtraModal() {
  openModal(`
    <div class="modal-head">
      <h3>新增應收／應付或分帳紀錄</h3>
      <button class="icon-btn" id="closeModalBtn">✕</button>
    </div>
    <div class="form-grid">
      <div class="field">
        <label>類型</label>
        <select class="select" id="eKind">
          <option value="receivable">應收帳款（別人欠我／代墊）</option>
          <option value="payable">應付帳款（我欠別人）</option>
          <option value="split">共同分帳追蹤</option>
        </select>
      </div>
      <div class="field">
        <label>金額</label>
        <input class="input num" id="eAmt" type="number" placeholder="1200" />
      </div>
    </div>
    <div class="form-grid">
      <div class="field">
        <label>事由</label>
        <input class="input" id="eTitle" placeholder="如：聚餐先刷、水電共攤" />
      </div>
      <div class="field">
        <label>對象</label>
        <input class="input" id="eParty" placeholder="如：伴侶、同事A" />
      </div>
    </div>
    <div class="field">
      <label>日期</label>
      <input class="input" id="eDate" type="date" value="${todayStr()}" />
    </div>
    <button class="btn btn-primary btn-block" id="eSaveBtn">新增紀錄</button>
  `);
  $('#closeModalBtn').onclick = closeModal;
  $('#eSaveBtn').onclick = async () => {
    const amt = Number($('#eAmt').value);
    if (!amt) return showToast('請輸入金額');
    const rec = {
      id: 'ext_' + Date.now(),
      kind: $('#eKind').value,
      date: $('#eDate').value || todayStr(),
      title: $('#eTitle').value.trim() || '未命名帳款',
      amount: amt,
      counterparty: $('#eParty').value.trim(),
      status: 'open',
      settled_date: '',
      note: '',
      created_at: new Date().toISOString(),
    };
    closeModal();
    await mutateAction('save_extra', rec, () => {
      state.data.extraLedger.push(rec);
    });
    showToast('已新增帳款追蹤');
  };
}

/* ==================== MAIN RENDER & INIT ==================== */

function render() {
  const titles = {
    dashboard: '本月總覽',
    transactions: '收支明細',
    recurring: '固定帳單',
    import: '匯入與 AI 快記',
    analytics: '跨月分析',
    extra: '應收／應付與分帳',
    settings: '系統設定',
  };
  $('#pageTitle').textContent = titles[state.activeTab] || '預算記帳';
  $('#monthLabel').textContent = state.currentMonth;
  $('#monthPicker').classList.toggle('hidden', ['analytics', 'settings', 'extra'].includes(state.activeTab));

  renderNav();
  updateConnIndicator();

  switch (state.activeTab) {
    case 'dashboard': renderDashboard(); break;
    case 'transactions': renderTransactions(); break;
    case 'recurring': renderRecurring(); break;
    case 'import': renderImport(); break;
    case 'analytics': renderAnalytics(); break;
    case 'extra': renderExtraLedger(); break;
    case 'settings': renderSettings(); break;
  }
}

function init() {
  initTheme();

  $('#prevMonthBtn').onclick = () => {
    state.currentMonth = shiftMonth(state.currentMonth, -1);
    render();
  };
  $('#nextMonthBtn').onclick = () => {
    state.currentMonth = shiftMonth(state.currentMonth, 1);
    render();
  };
  $('#monthLabel').onclick = () => {
    state.currentMonth = todayStr().slice(0, 7);
    render();
  };
  $('#connPill').onclick = () => {
    state.activeTab = 'settings';
    render();
  };
  $('#syncBtn').onclick = () => {
    if (isLiveConnected()) syncFromGas(false);
    else showToast('目前為示範模式，請至「設定」貼上您的 GAS 網址與金鑰連線');
  };
  $('#themeBtn').onclick = toggleTheme;
  $('#mobileSettingsBtn').onclick = () => {
    if (state.qrScanner) state.qrScanner.stop();
    state.activeTab = 'settings';
    render();
  };
  $('#fabBtn').onclick = () => openTxModal(null);
  $('#sidebarQuickAddBtn').onclick = () => openTxModal(null);
  $('#modalBackdrop').onclick = e => {
    if (e.target.id === 'modalBackdrop') closeModal();
  };

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  render();
  if (isLiveConnected()) {
    syncFromGas(true);
  }
}

init();
