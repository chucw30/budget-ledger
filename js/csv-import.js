import { autoCategorize, normalizeDateStr, safeEvalMath } from './parser.js';

/**
 * 自動偵測 UTF-8 / Big5 編碼讀取檔案（台灣銀行帳單 CSV 常用 Big5）
 */
export async function readCsvFileSmart(file) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);

  // 先嘗試嚴格 UTF-8
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return utf8.replace(/^\uFEFF/, '');
  } catch {
    // 退回 Big5
    try {
      return new TextDecoder('big5').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

/**
 * 標準 RFC4180 CSV 解析器（支援引號內逗號與換行）
 */
export function parseCsvMatrix(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(cell.trim());
        cell = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(cell.trim());
        rows.push(row);
        row = [];
        cell = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(cell.trim());
        rows.push(row);
        row = [];
        cell = '';
      } else {
        cell += ch;
      }
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }
  return rows.filter(r => r.some(c => c !== ''));
}

/**
 * 自動偵測財政部電子發票載具 CSV 或一般銀行信用卡帳單欄位
 */
export function detectCsvPreset(matrix) {
  // 財政部電子發票整合服務平台下載的載具 CSV 常見開頭：M|... / D|... 或含「發票日期」「商店名稱」「總金額」
  const firstLines = matrix.slice(0, 6);

  // 檢查是否為財政部管道符號 (|) 格式
  if (firstLines.some(r => r[0] && r[0].includes('|'))) {
    return { format: 'mof_pipe', headerRowIdx: 0, dateCol: 0, merchantCol: 1, amountCol: 2 };
  }

  let headerRowIdx = 0;
  let dateCol = -1;
  let merchantCol = -1;
  let amountCol = -1;

  for (let r = 0; r < Math.min(matrix.length, 10); r++) {
    const row = matrix[r];
    let dIdx = -1, mIdx = -1, aIdx = -1;
    row.forEach((colName, idx) => {
      const c = colName.replace(/\s+/g, '');
      if (dIdx === -1 && /(消費日|交易日|發票日期|日期|Date)/i.test(c)) dIdx = idx;
      if (mIdx === -1 && /(消費說明|交易說明|特店名稱|商店名稱|商店|品名|摘要|項目|Merchant|Description)/i.test(c)) mIdx = idx;
      if (aIdx === -1 && /(臺幣金額|台幣金額|新臺幣金額|消費金額|總金額|交易金額|金額|Amount)/i.test(c)) aIdx = idx;
    });
    if (dIdx !== -1 && aIdx !== -1) {
      headerRowIdx = r;
      dateCol = dIdx;
      merchantCol = mIdx !== -1 ? mIdx : (dIdx + 1);
      amountCol = aIdx;
      break;
    }
  }

  return {
    format: dateCol !== -1 ? 'table' : 'unknown',
    headerRowIdx,
    headers: matrix[headerRowIdx] || [],
    dateCol: dateCol !== -1 ? dateCol : 0,
    merchantCol: merchantCol !== -1 ? merchantCol : 1,
    amountCol: amountCol !== -1 ? amountCol : Math.min(2, (matrix[headerRowIdx]?.length || 3) - 1),
  };
}

/**
 * 轉換 CSV 矩陣為待審核交易陣列，並自動分類＋偵測疑似重複交易
 */
export function buildImportPreview(matrix, mapping, existingTx, categories, categoryRules, sourceType = 'csv_card') {
  const items = [];

  if (mapping.format === 'mof_pipe') {
    // 財政部載具 M|載具名稱|載具號碼|發票日期|商店統編|商店店名|發票號碼|總金額|發票狀態
    for (const r of matrix) {
      const line = r.join(',');
      if (!line.startsWith('M|')) continue;
      const parts = line.split('|');
      const date = normalizeDateStr(parts[3]);
      const merchant = (parts[5] || '').trim();
      const amount = safeEvalMath(parts[7]);
      if (isNaN(amount) || amount === 0) continue;
      items.push({
        date,
        amount,
        note: merchant,
        category: autoCategorize(merchant, categoryRules, categories),
        type: amount < 0 ? 'refund' : 'expense',
        payment_method: '載具發票',
        is_fixed: false,
        status: 'confirmed',
        source: 'csv_invoice',
      });
    }
  } else {
    for (let i = mapping.headerRowIdx + 1; i < matrix.length; i++) {
      const row = matrix[i];
      if (!row || row.length <= Math.max(mapping.dateCol, mapping.amountCol)) continue;
      const rawDate = row[mapping.dateCol];
      const rawAmt = row[mapping.amountCol];
      const rawMerchant = row[mapping.merchantCol] || '';

      if (!rawDate || !rawAmt) continue;
      const amount = safeEvalMath(String(rawAmt).replace(/NT\$|\$|TWD|元/gi, ''));
      if (isNaN(amount) || amount === 0) continue;

      // 跳過「小計 / 總計 / 上期繳款 / 自動扣繳」等非消費列
      if (/^(小計|總計|合計|上期應繳|繳款|自動扣繳|轉帳繳款)/.test(rawMerchant)) continue;

      const date = normalizeDateStr(rawDate);
      items.push({
        date,
        amount,
        note: rawMerchant.trim(),
        category: autoCategorize(rawMerchant, categoryRules, categories),
        type: amount < 0 ? 'refund' : 'expense',
        payment_method: sourceType === 'csv_invoice' ? '電子發票' : '信用卡',
        is_fixed: false,
        status: 'confirmed',
        source: sourceType,
      });
    }
  }

  // 防重複比對：同金額且同分類在 ±1 天內（或同日同金額且備註相符）
  return items.map((it, idx) => {
    const itTime = new Date(it.date + 'T00:00:00').getTime();
    const dupMatch = existingTx.find(ex => {
      if (Math.abs(Number(ex.amount) - it.amount) > 0.01) return false;
      const exTime = new Date(String(ex.date).slice(0, 10) + 'T00:00:00').getTime();
      const dayDiff = Math.abs(itTime - exTime);
      if (dayDiff > 86400000) return false;
      const sameCat = String(ex.category) === String(it.category);
      const sameDay = dayDiff === 0;
      const noteMatch = it.note && ex.note && (String(ex.note).includes(it.note) || it.note.includes(String(ex.note)));
      return sameCat || (sameDay && noteMatch);
    });
    return {
      ...it,
      _idx: idx,
      _isDuplicate: Boolean(dupMatch),
      _dupReason: dupMatch ? `與 ${dupMatch.date} [${dupMatch.category}] $${dupMatch.amount} 疑似重複` : '',
      _selected: !dupMatch,
    };
  });
}
