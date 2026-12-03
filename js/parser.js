/**
 * 安全計算簡單加減乘除算式，例如 "105+45" 或 "34135/2-0.5"
 */
export function safeEvalMath(expr) {
  if (typeof expr === 'number') return expr;
  const cleaned = String(expr || '').trim().replace(/^=/, '').replace(/,/g, '').replace(/\s+/g, '');
  if (!cleaned) return NaN;
  if (!/^[0-9+\-*/().]+$/.test(cleaned)) return NaN;
  try {
    const val = Number(Function('"use strict"; return (' + cleaned + ')')());
    return Number.isFinite(val) ? Math.round(val * 100) / 100 : NaN;
  } catch {
    return NaN;
  }
}

export function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function normalizeDateStr(input) {
  const raw = String(input || '').trim();
  if (!raw) return todayStr();

  // YYYY-MM-DD or YYYY/MM/DD
  let m = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }
  // YYYYMMDD
  m = raw.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) {
    return `${m[1]}-${m[2]}-${m[3]}`;
  }
  // 民國年 115/12/02 or 115-12-02 or 1151202
  m = raw.match(/^(\d{2,3})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) {
    const y = parseInt(m[1], 10) + 1911;
    return `${y}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }
  m = raw.match(/^(\d{3})(\d{2})(\d{2})$/);
  if (m) {
    const y = parseInt(m[1], 10) + 1911;
    return `${y}-${m[2]}-${m[3]}`;
  }
  // MM/DD or M/D or M月D日
  m = raw.match(/^(\d{1,2})[\/\-月](\d{1,2})日?$/);
  if (m) {
    const y = new Date().getFullYear();
    return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  return todayStr();
}

/**
 * 依據 CategoryRules 關鍵字自動推斷分類
 */
export function autoCategorize(text, categoryRules = [], categories = []) {
  const lower = String(text || '').toLowerCase();
  if (!lower) return '其他';

  // 先檢查是否直接包含分類名稱
  const activeExpenseCats = categories.filter(c => c.kind === 'expense' && c.active);
  for (const c of activeExpenseCats) {
    if (lower.includes(c.name.toLowerCase())) return c.name;
  }

  // 再依 priority 排序比對關鍵字規則
  const sorted = [...categoryRules].sort((a, b) => (b.priority || 0) - (a.priority || 0));
  for (const r of sorted) {
    if (r.keyword && lower.includes(String(r.keyword).toLowerCase())) {
      return r.category;
    }
  }
  return '其他';
}

/**
 * 自然語言單筆快記解析，支援：
 * - "午餐 120 牛肉麵"
 * - "全聯 389 衛生紙"
 * - "12/1 早餐 65+25 蛋餅奶茶"
 * - "-500 娛樂 朋友轉回分帳"
 */
export function parseQuickText(input, categories = [], categoryRules = []) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  let text = raw;
  let date = todayStr();

  // 偵測開頭或任意處日期 (YYYY-MM-DD / YYYY/MM/DD / M/D / M月D日)
  const datePatterns = [
    /\b(\d{4}[-/]\d{1,2}[-/]\d{1,2})\b/,
    /\b(\d{1,2}\/\d{1,2})\b/,
    /(\d{1,2}月\d{1,2}日?)/,
  ];
  for (const pat of datePatterns) {
    const dm = text.match(pat);
    if (dm) {
      date = normalizeDateStr(dm[1]);
      text = text.replace(dm[0], ' ').trim();
      break;
    }
  }

  if (text.includes('昨天')) {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    text = text.replace('昨天', ' ').trim();
  }

  // 偵測金額或算式（例如 120, -500, 105+45, 34135/2）
  const tokens = text.split(/\s+/).filter(Boolean);
  let amount = NaN;
  let amtIdx = -1;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i].replace(/^\$|元$/g, '');
    if (/^-?[0-9]+([.,][0-9]+)?([+\-*/][0-9]+(\.[0-9]+)?)*$/.test(t)) {
      const val = safeEvalMath(t);
      if (!isNaN(val) && val !== 0) {
        amount = val;
        amtIdx = i;
        break;
      }
    }
  }

  if (isNaN(amount)) return null;

  const restTokens = tokens.filter((_, idx) => idx !== amtIdx);
  const fullRest = restTokens.join(' ').trim();

  // 檢查是否有明確的分類詞（支出或收入）
  let matchedCat = null;
  let type = amount < 0 ? 'refund' : 'expense';
  const noteTokens = [];

  for (const tok of restTokens) {
    const found = categories.find(c => c.name === tok && c.active);
    if (found && !matchedCat) {
      matchedCat = found.name;
      if (found.kind === 'income') type = 'income';
    } else {
      noteTokens.push(tok);
    }
  }

  const category = matchedCat || autoCategorize(fullRest, categoryRules, categories);
  const note = noteTokens.join(' ').trim() || (matchedCat ? '' : fullRest);

  return {
    date,
    amount,
    category,
    type,
    note,
    is_fixed: false,
    status: 'confirmed',
    source: 'manual',
  };
}

/**
 * 解析從 Gemini 對話窗複製回來的批次結果（支援 JSON 陣列、Markdown ```json 區塊、CSV 或多行文字）
 */
export function parseGeminiBatchPaste(rawText, categories = [], categoryRules = []) {
  const text = String(rawText || '').trim();
  if (!text) return [];

  // 1. 嘗試擷取 JSON（含 ```json ... ``` 區塊）
  const jsonBlock = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = jsonBlock ? jsonBlock[1].trim() : text;

  if (candidate.startsWith('[') || candidate.startsWith('{')) {
    try {
      const parsed = JSON.parse(candidate);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      return arr
        .map(item => {
          const amt = safeEvalMath(item.amount);
          if (isNaN(amt) || amt === 0) return null;
          const catRaw = String(item.category || '').trim();
          const validCat = categories.find(c => c.name === catRaw)
            ? catRaw
            : autoCategorize(`${catRaw} ${item.note || ''}`, categoryRules, categories);
          const type = item.type || (amt < 0 ? 'refund' : 'expense');
          return {
            date: normalizeDateStr(item.date),
            amount: amt,
            category: validCat,
            type,
            note: String(item.note || item.title || item.description || '').trim(),
            payment_method: String(item.payment_method || '').trim(),
            is_fixed: false,
            status: 'confirmed',
            source: 'gemini_ai',
          };
        })
        .filter(Boolean);
    } catch { /* fallback to line parser */ }
  }

  // 2. 退回逐行解析（支援逗號 CSV 或自然語言每行一筆）
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const results = [];
  for (const line of lines) {
    if (/^(date|日期)[,\t]/i.test(line)) continue;
    if (line.includes(',') || line.includes('\t')) {
      const cols = line.split(/[,\t]/).map(s => s.trim().replace(/^"|"$/g, ''));
      // 嘗試猜測 date, category, amount, note
      let date = todayStr();
      let amount = NaN;
      let rest = [];
      for (const c of cols) {
        if (/^(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{2,3}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}\/\d{1,2})$/.test(c)) {
          date = normalizeDateStr(c);
        } else if (isNaN(amount) && /^-?\$?[\d,]+(\.\d+)?$/.test(c)) {
          amount = safeEvalMath(c.replace(/\$/g, ''));
        } else if (c) {
          rest.push(c);
        }
      }
      if (!isNaN(amount) && amount !== 0) {
        const joined = rest.join(' ');
        const matched = rest.find(r => categories.some(c => c.name === r));
        const category = matched || autoCategorize(joined, categoryRules, categories);
        const note = rest.filter(r => r !== matched).join(' ').trim();
        results.push({
          date,
          amount,
          category,
          type: amount < 0 ? 'refund' : 'expense',
          note,
          payment_method: '',
          is_fixed: false,
          status: 'confirmed',
          source: 'gemini_ai',
        });
        continue;
      }
    }
    const q = parseQuickText(line, categories, categoryRules);
    if (q) {
      q.source = 'gemini_ai';
      results.push(q);
    }
  }
  return results;
}
