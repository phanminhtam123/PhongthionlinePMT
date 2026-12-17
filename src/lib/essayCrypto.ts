import type {
  EncryptedEssayImagePage,
  EssayPromptPage,
} from '../types/essay';

export interface OptimizedEssayImage {
  pageIndex: number;
  fileName: string;
  mimeType: 'image/jpeg';
  dataUrl: string;
  bytesArray: Uint8Array;
  originalWidth: number;
  originalHeight: number;
  optimizedWidth: number;
  optimizedHeight: number;
  originalBytes: number;
  optimizedBytes: number;
  sha256: string;
}

export interface DecryptedEssayImage {
  pageIndex: number;
  dataUrl: string;
  mimeType: 'image/jpeg';
  originalWidth: number;
  originalHeight: number;
  optimizedWidth: number;
  optimizedHeight: number;
  originalBytes: number;
  optimizedBytes: number;
  sha256: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(view: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await window.crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  const out = new Uint8Array(digest);
  return Array.from(out)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function loadImageSource(file: File): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  const objectUrl = URL.createObjectURL(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(`Không đọc được tệp ảnh "${file.name}".`));
    el.src = objectUrl;
  });

  return {
    width: img.naturalWidth || img.width || 1200,
    height: img.naturalHeight || img.height || 1600,
    draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
    cleanup: () => URL.revokeObjectURL(objectUrl),
  };
}

function canvasToJpegBytes(
  canvas: HTMLCanvasElement,
  quality: number,
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error('Trình duyệt không nén được ảnh sang JPEG.'));
          return;
        }
        const ab = await blob.arrayBuffer();
        resolve(new Uint8Array(ab));
      },
      'image/jpeg',
      quality,
    );
  });
}

/**
 * Tự động chuẩn hoá độ phân giải ảnh chụp bài làm (tối đa maxDim px) và nén JPEG thông minh
 * để chữ viết tay & công thức toán rõ nét cho OCR nhưng vẫn gọn nhẹ dưới ngưỡng lưu trữ.
 */
export async function optimizeEssayImageFile(
  file: File,
  pageIndex: number,
  options?: { maxDimension?: number; targetMaxBytes?: number },
): Promise<OptimizedEssayImage> {
  const initialMaxDim = options?.maxDimension ?? 1440;
  const targetMaxBytes = options?.targetMaxBytes ?? 145 * 1024;
  const source = await loadImageSource(file);

  try {
    const origW = Math.max(1, source.width);
    const origH = Math.max(1, source.height);

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Trình duyệt không hỗ trợ xử lý ảnh Canvas.');
    }

    const dimensionSteps = [initialMaxDim, 1200, 960];
    const qualitySteps = [0.82, 0.72, 0.62, 0.52];

    let bestBytes: Uint8Array | null = null;
    let bestW = origW;
    let bestH = origH;

    for (const dimCap of dimensionSteps) {
      const longest = Math.max(origW, origH);
      const scale = longest > dimCap ? dimCap / longest : 1;
      const targetW = Math.max(1, Math.round(origW * scale));
      const targetH = Math.max(1, Math.round(origH * scale));

      canvas.width = targetW;
      canvas.height = targetH;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
      source.draw(ctx, targetW, targetH);

      for (const q of qualitySteps) {
        const bytes = await canvasToJpegBytes(canvas, q);
        bestBytes = bytes;
        bestW = targetW;
        bestH = targetH;
        if (bytes.byteLength <= targetMaxBytes) {
          break;
        }
      }

      if (bestBytes && bestBytes.byteLength <= targetMaxBytes) {
        break;
      }
    }

    if (!bestBytes) {
      throw new Error(`Không thể tối ưu ảnh "${file.name}".`);
    }

    const sha256 = await computeSha256Hex(bestBytes);
    const b64 = bytesToBase64(bestBytes);

    return {
      pageIndex,
      fileName: file.name,
      mimeType: 'image/jpeg',
      dataUrl: `data:image/jpeg;base64,${b64}`,
      bytesArray: bestBytes,
      originalWidth: origW,
      originalHeight: origH,
      optimizedWidth: bestW,
      optimizedHeight: bestH,
      originalBytes: file.size || bestBytes.byteLength,
      optimizedBytes: bestBytes.byteLength,
      sha256,
    };
  } finally {
    source.cleanup();
  }
}

export async function optimizeTeacherPromptImages(
  files: File[],
  maxPages = 4,
): Promise<EssayPromptPage[]> {
  const selected = files.slice(0, maxPages);
  const pages: EssayPromptPage[] = [];
  for (let i = 0; i < selected.length; i++) {
    const opt = await optimizeEssayImageFile(selected[i], i, {
      maxDimension: 1440,
      targetMaxBytes: 150 * 1024,
    });
    pages.push({
      pageIndex: i,
      mimeType: 'image/jpeg',
      dataUrl: opt.dataUrl,
      width: opt.optimizedWidth,
      height: opt.optimizedHeight,
      bytes: opt.optimizedBytes,
    });
  }
  return pages;
}

/** Tạo cặp khóa RSA-OAEP 2048-bit (SHA-256) riêng cho mỗi đề thi Tự luận */
export async function generateEssayRsaKeyPair(): Promise<{
  publicKeySpkiB64: string;
  privateKeyPkcs8B64: string;
}> {
  const pair = await window.crypto.subtle.generateKey(
    {
      name: 'RSA-OAEP',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['encrypt', 'decrypt'],
  );

  const spki = await window.crypto.subtle.exportKey('spki', pair.publicKey);
  const pkcs8 = await window.crypto.subtle.exportKey('pkcs8', pair.privateKey);

  return {
    publicKeySpkiB64: bytesToBase64(new Uint8Array(spki)),
    privateKeyPkcs8B64: bytesToBase64(new Uint8Array(pkcs8)),
  };
}

/**
 * Mã hoá ảnh bài làm bằng mã hoá lai AES-256-GCM + RSA-OAEP-2048:
 * - Sinh khóa ngẫu nhiên AES-256-GCM cho phiên nộp bài
 * - Mã hóa từng trang ảnh bằng AES-256-GCM với IV 12-byte ngẫu nhiên
 * - Bọc khóa AES bằng khóa công khai RSA-OAEP của giáo viên (chỉ giáo viên mới giải mã được)
 */
export async function encryptEssayPagesForExam(
  optimizedPages: OptimizedEssayImage[],
  publicKeySpkiB64: string,
): Promise<{
  wrappedAesKeyB64: string;
  encryptionAlgo: 'RSA-OAEP-AES-256-GCM';
  pages: EncryptedEssayImagePage[];
}> {
  if (!publicKeySpkiB64) {
    throw new Error('Đề thi thiếu khóa công khai mã hóa ảnh. Hãy liên hệ giáo viên.');
  }

  const spkiBytes = base64ToBytes(publicKeySpkiB64);
  const rsaPublicKey = await window.crypto.subtle.importKey(
    'spki',
    toArrayBuffer(spkiBytes),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt'],
  );

  const aesKey = await window.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );

  const rawAesBytes = new Uint8Array(
    await window.crypto.subtle.exportKey('raw', aesKey),
  );
  const wrappedAesBuf = await window.crypto.subtle.encrypt(
    { name: 'RSA-OAEP' },
    rsaPublicKey,
    toArrayBuffer(rawAesBytes),
  );

  const encryptedPages: EncryptedEssayImagePage[] = [];
  for (let i = 0; i < optimizedPages.length; i++) {
    const page = optimizedPages[i];
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const cipherBuf = await window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(page.bytesArray),
    );
    encryptedPages.push({
      pageIndex: i,
      mimeType: 'image/jpeg',
      originalWidth: page.originalWidth,
      originalHeight: page.originalHeight,
      optimizedWidth: page.optimizedWidth,
      optimizedHeight: page.optimizedHeight,
      originalBytes: page.originalBytes,
      optimizedBytes: page.optimizedBytes,
      sha256: page.sha256,
      ivB64: bytesToBase64(iv),
      ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
    });
  }

  return {
    wrappedAesKeyB64: bytesToBase64(new Uint8Array(wrappedAesBuf)),
    encryptionAlgo: 'RSA-OAEP-AES-256-GCM',
    pages: encryptedPages,
  };
}

/** Giáo viên dùng khóa bí mật RSA để giải mã lại ảnh bài làm của học sinh ngay trên trình duyệt */
export async function decryptEssayPagesForTeacher(
  wrappedAesKeyB64: string,
  encryptedPages: EncryptedEssayImagePage[],
  privateKeyPkcs8B64: string,
): Promise<DecryptedEssayImage[]> {
  if (!privateKeyPkcs8B64 || !wrappedAesKeyB64) {
    throw new Error('Thiếu khóa giải mã bài thi tự luận.');
  }

  const pkcs8Bytes = base64ToBytes(privateKeyPkcs8B64);
  const rsaPrivateKey = await window.crypto.subtle.importKey(
    'pkcs8',
    toArrayBuffer(pkcs8Bytes),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['decrypt'],
  );

  const wrappedBytes = base64ToBytes(wrappedAesKeyB64);
  const rawAesBuf = await window.crypto.subtle.decrypt(
    { name: 'RSA-OAEP' },
    rsaPrivateKey,
    toArrayBuffer(wrappedBytes),
  );

  const aesKey = await window.crypto.subtle.importKey(
    'raw',
    rawAesBuf,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );

  const out: DecryptedEssayImage[] = [];
  for (const page of encryptedPages) {
    const iv = base64ToBytes(page.ivB64);
    const cipherBytes = base64ToBytes(page.ciphertextB64);
    const plainBuf = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv) },
      aesKey,
      toArrayBuffer(cipherBytes),
    );
    const plainBytes = new Uint8Array(plainBuf);
    const b64 = bytesToBase64(plainBytes);
    out.push({
      pageIndex: page.pageIndex,
      mimeType: 'image/jpeg',
      dataUrl: `data:image/jpeg;base64,${b64}`,
      originalWidth: page.originalWidth,
      originalHeight: page.originalHeight,
      optimizedWidth: page.optimizedWidth,
      optimizedHeight: page.optimizedHeight,
      originalBytes: page.originalBytes,
      optimizedBytes: page.optimizedBytes,
      sha256: page.sha256,
    });
  }
  return out;
}
