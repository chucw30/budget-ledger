export const DEFAULT_CATEGORIES = [
  { name: '早餐', kind: 'expense', icon: '🥐', color: '#f59e0b', default_budget: 2000, sort_order: 1, active: true },
  { name: '午餐', kind: 'expense', icon: '🍱', color: '#f97316', default_budget: 2500, sort_order: 2, active: true },
  { name: '晚餐', kind: 'expense', icon: '🍜', color: '#ef4444', default_budget: 3000, sort_order: 3, active: true },
  { name: '食物錢', kind: 'expense', icon: '☕', color: '#d97706', default_budget: 1500, sort_order: 4, active: true },
  { name: '娛樂', kind: 'expense', icon: '🎬', color: '#8b5cf6', default_budget: 7000, sort_order: 5, active: true },
  { name: '車油錢', kind: 'expense', icon: '⛽', color: '#64748b', default_budget: 1200, sort_order: 6, active: true },
  { name: '書', kind: 'expense', icon: '📚', color: '#0ea5e9', default_budget: 500, sort_order: 7, active: true },
  { name: '剪髮', kind: 'expense', icon: '✂️', color: '#ec4899', default_budget: 650, sort_order: 8, active: true },
  { name: '衣服', kind: 'expense', icon: '👕', color: '#14b8a6', default_budget: 1000, sort_order: 9, active: true },
  { name: '用品', kind: 'expense', icon: '🛒', color: '#3b82f6', default_budget: 1000, sort_order: 10, active: true },
  { name: '車錢', kind: 'expense', icon: '🚇', color: '#06b6d4', default_budget: 5000, sort_order: 11, active: true },
  { name: '其他', kind: 'expense', icon: '📦', color: '#6366f1', default_budget: 30000, sort_order: 12, active: true },
  { name: '學習', kind: 'expense', icon: '🎓', color: '#10b981', default_budget: 3500, sort_order: 13, active: true },
  { name: '薪資', kind: 'income', icon: '💼', color: '#10b981', default_budget: 0, sort_order: 101, active: true },
  { name: '獎金', kind: 'income', icon: '🎁', color: '#059669', default_budget: 0, sort_order: 102, active: true },
  { name: '股利投資', kind: 'income', icon: '📈', color: '#0d9488', default_budget: 0, sort_order: 103, active: true },
  { name: '其他收入', kind: 'income', icon: '💰', color: '#14b8a6', default_budget: 0, sort_order: 104, active: true },
];

export const DEFAULT_SETTINGS = {
  show_income: false,
  show_ar_ap: false,
  show_extra_io: false,
  show_accounts: false,
  pacing_mode: 'variable',
  email_reminder: false,
  currency: 'TWD',
};

export const PAYMENT_METHODS = ['現金', '信用卡', '悠遊卡', 'LINE Pay', '街口支付', 'Apple/Samsung Pay', '銀行轉帳'];

export const GEMINI_PROMPT_TEMPLATE = `你是我專屬的記帳解析助手。我會傳給你一段消費文字、發票照片、點餐明細或刷卡通知截圖。
請把每一筆消費轉換成純 JSON 陣列（不要加上任何其他說明文字），格式如下：
[
  {
    "date": "YYYY-MM-DD",
    "category": "分類名稱",
    "amount": 120,
    "note": "商家與簡短品項說明",
    "type": "expense",
    "payment_method": ""
  }
]

規則：
1. category 只能從以下 13 個支出分類挑選：
   早餐、午餐、晚餐、食物錢、娛樂、車油錢、書、剪髮、衣服、用品、車錢、其他、學習
   （若是收入則 type 填 "income"，category 從：薪資、獎金、股利投資、其他收入 挑選）
2. 若圖片或文字沒有年份，預設為今年；若沒寫日期，預設為今天。
3. 若為退款或別人轉回的分帳，type 填 "refund" 且 amount 填負數（例如 -500）。
4. 同一張收據若屬於同一類別，合併成一筆並把主要品項寫在 note；若明顯跨類別（例如含飲料與日用品）可拆筆。`;

/**
 * 僅供未連線 GAS 時體驗介面使用的示範資料（絕不含任何真實個人帳務）
 */
export function buildDemoState() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const prevDate = new Date(y, now.getMonth() - 1, 1);
  const py = prevDate.getFullYear();
  const pm = String(prevDate.getMonth() + 1).padStart(2, '0');
  const prev2Date = new Date(y, now.getMonth() - 2, 1);
  const p2y = prev2Date.getFullYear();
  const p2m = String(prev2Date.getMonth() + 1).padStart(2, '0');

  const ym = `${y}-${m}`;
  const pym = `${py}-${pm}`;
  const p2ym = `${p2y}-${p2m}`;

  return {
    categories: DEFAULT_CATEGORIES.map(c => ({ ...c })),
    budgets: DEFAULT_CATEGORIES.filter(c => c.kind === 'expense').map(c => ({
      month: 'DEFAULT',
      category: c.name,
      budget_amount: c.default_budget,
    })),
    recurring: [
      { id: 'demo_r1', name: '串流音樂訂閱', category: '娛樂', amount: 228, formula: '', day_of_month: 13, frequency: 'monthly', active_month: '', is_variable: false, payment_method: '信用卡', note: '音樂訂閱', enabled: true },
      { id: 'demo_r2', name: '健身房會費', category: '娛樂', amount: 588, formula: '', day_of_month: 14, frequency: 'monthly', active_month: '', is_variable: false, payment_method: '信用卡', note: '健身房', enabled: true },
      { id: 'demo_r3', name: '電信費（單數月）', category: '用品', amount: 599, formula: '', day_of_month: 10, frequency: 'odd_months', active_month: '', is_variable: false, payment_method: '信用卡', note: '單數月電信費', enabled: true },
      { id: 'demo_r4', name: '水電費（浮動）', category: '其他', amount: 2800, formula: '', day_of_month: 25, frequency: 'monthly', active_month: '', is_variable: true, payment_method: '銀行轉帳', note: '水電費待確認', enabled: true },
      { id: 'demo_r5', name: '房租均分', category: '其他', amount: 15000, formula: '30000/2', day_of_month: 30, frequency: 'monthly', active_month: '', is_variable: false, payment_method: '銀行轉帳', note: '房租均分', enabled: true },
    ],
    categoryRules: [
      { id: 'r1', keyword: '全聯', category: '用品', priority: 10, match_count: 5 },
      { id: 'r2', keyword: '蝦皮', category: '用品', priority: 10, match_count: 3 },
      { id: 'r3', keyword: '中油', category: '車油錢', priority: 10, match_count: 4 },
      { id: 'r4', keyword: '悠遊卡', category: '車錢', priority: 10, match_count: 2 },
      { id: 'r5', keyword: '7-ELEVEN', category: '食物錢', priority: 6, match_count: 8 },
      { id: 'r6', keyword: '全家', category: '食物錢', priority: 6, match_count: 4 },
      { id: 'r7', keyword: '星巴克', category: '食物錢', priority: 8, match_count: 2 },
      { id: 'r8', keyword: '誠品', category: '書', priority: 10, match_count: 1 },
    ],
    extraLedger: [
      { id: 'ext_1', kind: 'receivable', date: `${ym}-01`, title: '聚餐先代墊', amount: 1200, counterparty: '朋友A', status: 'open', settled_date: '', note: '週末聚餐' },
    ],
    settings: { ...DEFAULT_SETTINGS },
    transactions: [
      { id: 'd1', date: `${ym}-01`, type: 'expense', amount: 85, category: '早餐', note: '蛋餅＋豆漿', is_fixed: false, recurring_id: '', status: 'confirmed', payment_method: '現金', source: 'manual' },
      { id: 'd2', date: `${ym}-01`, type: 'expense', amount: 135, category: '午餐', note: '雞腿便當', is_fixed: false, recurring_id: '', status: 'confirmed', payment_method: 'LINE Pay', source: 'manual' },
      { id: 'd3', date: `${ym}-02`, type: 'expense', amount: 420, category: '用品', note: '全聯日用品', is_fixed: false, recurring_id: '', status: 'confirmed', payment_method: '信用卡', source: 'csv_invoice' },
      { id: 'd4', date: `${ym}-02`, type: 'expense', amount: 260, category: '晚餐', note: '拉麵', is_fixed: false, recurring_id: '', status: 'confirmed', payment_method: '信用卡', source: 'manual' },
      { id: 'd5', date: `${ym}-13`, type: 'expense', amount: 228, category: '娛樂', note: '音樂訂閱', is_fixed: true, recurring_id: 'demo_r1', status: 'confirmed', payment_method: '信用卡', source: 'recurring' },
      { id: 'd6', date: `${ym}-25`, type: 'expense', amount: 2800, category: '其他', note: '水電費待確認', is_fixed: true, recurring_id: 'demo_r4', status: 'pending', payment_method: '銀行轉帳', source: 'recurring' },
      { id: 'd7', date: `${ym}-30`, type: 'expense', amount: 15000, category: '其他', note: '房租均分', is_fixed: true, recurring_id: 'demo_r5', status: 'confirmed', payment_method: '銀行轉帳', source: 'recurring' },
      // Previous months for demo chart
      { id: 'p1', date: `${pym}-05`, type: 'expense', amount: 15000, category: '其他', note: '房租均分', is_fixed: true, recurring_id: 'demo_r5', status: 'confirmed', payment_method: '銀行轉帳', source: 'recurring' },
      { id: 'p2', date: `${pym}-10`, type: 'expense', amount: 2150, category: '午餐', note: '月餐費示範', is_fixed: false, recurring_id: '', status: 'confirmed', payment_method: '現金', source: 'manual' },
      { id: 'p3', date: `${pym}-15`, type: 'expense', amount: 3400, category: '娛樂', note: '週末出遊示範', is_fixed: false, recurring_id: '', status: 'confirmed', payment_method: '信用卡', source: 'manual' },
      { id: 'p4', date: `${pym}-20`, type: 'expense', amount: 1850, category: '用品', note: '日用品採購', is_fixed: false, recurring_id: '', status: 'confirmed', payment_method: '信用卡', source: 'manual' },
      { id: 'p5', date: `${p2ym}-05`, type: 'expense', amount: 15000, category: '其他', note: '房租均分', is_fixed: true, recurring_id: 'demo_r5', status: 'confirmed', payment_method: '銀行轉帳', source: 'recurring' },
      { id: 'p6', date: `${p2ym}-12`, type: 'expense', amount: 2600, category: '晚餐', note: '聚餐與外食', is_fixed: false, recurring_id: '', status: 'confirmed', payment_method: '信用卡', source: 'manual' },
      { id: 'p7', date: `${p2ym}-18`, type: 'expense', amount: 4200, category: '學習', note: '線上課程', is_fixed: false, recurring_id: '', status: 'confirmed', payment_method: '信用卡', source: 'manual' },
    ],
  };
}
