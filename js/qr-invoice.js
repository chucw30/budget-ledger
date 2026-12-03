import { autoCategorize } from './parser.js';

/**
 * 解析台灣紙本電子發票左側 QR Code（財政部公開規格，100% 瀏覽器本地離線解碼）
 * 格式前 77 碼固定：
 * [0..9]   發票號碼 (10碼，例如 AB12345678)
 * [10..16] 開立日期 (民國 YYYMMDD，例如 1151202)
 * [17..20] 隨機碼 (4碼)
 * [21..28] 銷售額 (Hex 8碼)
 * [29..36] 總計額 (Hex 8碼，含稅總金額)
 * [37..44] 買方統編 (8碼)
 * [45..52] 賣方統編 (8碼)
 * [53..76] 加密驗證資訊 (24碼)
 * [77..]   :區隔之品項資訊，如 :**********:1:1:1:咖啡:1:65
 */
export function decodeTaiwanInvoiceQR(raw) {
  const str = String(raw || '').trim();
  if (str.length < 77) return null;
  if (!/^[A-Z]{2}\d{8}\d{7}/.test(str)) return null;

  const invoiceNo = str.slice(0, 10);
  const rocY = parseInt(str.slice(10, 13), 10);
  const mm = str.slice(13, 15);
  const dd = str.slice(15, 17);
  const date = `${rocY + 1911}-${mm}-${dd}`;

  const totalHex = str.slice(29, 37);
  const totalAmount = parseInt(totalHex, 16);
  if (isNaN(totalAmount) || totalAmount <= 0) return null;

  const sellerTaxId = str.slice(45, 53);

  // 嘗試擷取後半段品項名稱
  let itemNames = [];
  if (str.length > 77 && str.includes(':')) {
    const rest = str.slice(77).split(':');
    // 標準格式：['', '**********', 總項數, 本碼項數, 編碼(0/1/2), 品名1, 數量1, 單價1, ...]
    for (let i = 5; i < rest.length; i += 3) {
      if (rest[i]) itemNames.push(rest[i].trim());
    }
  }

  return {
    invoiceNo,
    date,
    amount: totalAmount,
    sellerTaxId,
    items: itemNames,
    note: itemNames.length > 0 ? `${itemNames.slice(0, 3).join('、')} (${invoiceNo})` : `發票 ${invoiceNo}`,
  };
}

/**
 * 啟動相機掃描電子發票 QR Code（需 HTTPS 或 localhost，依賴全域 window.jsQR）
 */
export class InvoiceQRScanner {
  constructor(videoEl, onDecoded, onError) {
    this.videoEl = videoEl;
    this.onDecoded = onDecoded;
    this.onError = onError;
    this.stream = null;
    this.rafId = null;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.running = false;
  }

  async start(categories, categoryRules) {
    if (typeof window.jsQR !== 'function') {
      this.onError('尚未載入 QR 掃碼函式庫（請確認網路連線）');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.onError('此瀏覽器或環境不支援開啟相機（需使用 HTTPS 網址）');
      return;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      this.videoEl.srcObject = this.stream;
      await this.videoEl.play();
      this.running = true;

      const tick = () => {
        if (!this.running) return;
        if (this.videoEl.readyState === this.videoEl.HAVE_ENOUGH_DATA) {
          this.canvas.width = this.videoEl.videoWidth;
          this.canvas.height = this.videoEl.videoHeight;
          this.ctx.drawImage(this.videoEl, 0, 0, this.canvas.width, this.canvas.height);
          const imgData = this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height);
          const code = window.jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'dontInvert' });
          if (code && code.data) {
            const parsed = decodeTaiwanInvoiceQR(code.data);
            if (parsed) {
              this.stop();
              parsed.category = autoCategorize(parsed.note, categoryRules, categories);
              this.onDecoded(parsed);
              return;
            }
          }
        }
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    } catch (err) {
      this.onError('無法啟動相機：' + (err.message || err));
    }
  }

  stop() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
      this.stream = null;
    }
    if (this.videoEl) this.videoEl.srcObject = null;
  }
}
