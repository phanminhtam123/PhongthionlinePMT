import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Ephemeral/env HMAC secret for student classroom Bearer sessions (never hardcoded, never stored on client disk)
const STUDENT_SESSION_SECRET =
  process.env.STUDENT_SESSION_SECRET && process.env.STUDENT_SESSION_SECRET.length >= 16
    ? process.env.STUDENT_SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const CLASS_CODE_REGEX = /^[A-Z0-9]{6}$/;
const SALT_HEX_REGEX = /^[a-f0-9]{32,64}$/;

const authRateBuckets = new Map<string, { count: number; resetAt: number }>();
const AUTH_RATE_WINDOW_MS = 5 * 60 * 1000;
const AUTH_RATE_MAX_PER_IP = 200; // Allow an entire school Wi-Fi classroom (~45 students) to join at once
const AUTH_RATE_MAX_PER_ACCOUNT = 15; // Strict per-account brute-force protection

function consumeRateBucket(key: string, maxRequests: number): boolean {
  const now = Date.now();
  const bucket = authRateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    authRateBuckets.set(key, { count: 1, resetAt: now + AUTH_RATE_WINDOW_MS });
    return true;
  }
  if (bucket.count >= maxRequests) {
    return false;
  }
  bucket.count += 1;
  return true;
}

function checkStudentAuthRateLimit(ipKey: string, accountScope?: string): boolean {
  if (!consumeRateBucket(`ip:${ipKey}`, AUTH_RATE_MAX_PER_IP)) {
    return false;
  }
  if (accountScope && !consumeRateBucket(`acct:${ipKey}:${accountScope}`, AUTH_RATE_MAX_PER_ACCOUNT)) {
    return false;
  }
  return true;
}

function normalizeStudentAccountId(raw: string): string {
  const trimmed = String(raw ?? '').trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.includes('@')) {
    return trimmed.replace(/\s+/g, '').slice(0, 120);
  }
  const compact = trimmed.replace(/\s+/g, '');
  if (/^\+?84[0-9]{8,10}$/.test(compact)) {
    return ('0' + compact.replace(/^\+?84/, '')).slice(0, 11);
  }
  return compact.slice(0, 120);
}

function computeClassroomAccountHash(classCode: string, normalizedAccountId: string): string {
  return crypto.createHash('sha256').update(`${classCode}:${normalizedAccountId}`).digest('hex');
}

function deriveClassroomAuthKey(password: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      const authKey = crypto.createHash('sha256').update(derivedKey).digest('hex');
      resolve(authKey);
    });
  });
}

function signStudentSessionToken(payload: {
  classCode: string;
  authKey: string;
  accountHash: string;
  exp: number;
}): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', STUDENT_SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyStudentSessionToken(
  token: string,
): { classCode: string; authKey: string; accountHash: string; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;
  const expectedSig = crypto
    .createHmac('sha256', STUDENT_SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  const bufA = Buffer.from(providedSig, 'utf8');
  const bufB = Buffer.from(expectedSig, 'utf8');
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      classCode?: string;
      authKey?: string;
      accountHash?: string;
      exp?: number;
    };
    if (
      typeof parsed.classCode === 'string' &&
      CLASS_CODE_REGEX.test(parsed.classCode) &&
      typeof parsed.authKey === 'string' &&
      /^[a-f0-9]{64}$/.test(parsed.authKey) &&
      typeof parsed.accountHash === 'string' &&
      /^[a-f0-9]{64}$/.test(parsed.accountHash) &&
      typeof parsed.exp === 'number' &&
      Date.now() < parsed.exp
    ) {
      return {
        classCode: parsed.classCode,
        authKey: parsed.authKey,
        accountHash: parsed.accountHash,
        exp: parsed.exp,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Chưa có khóa GEMINI_API_KEY trên máy chủ. Hãy kiểm tra lại trong Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const EXTEST_CONVERSION_SYSTEM_INSTRUCTION = `Bạn là chuyên gia số hóa đề thi Toán THPT Việt Nam sang mã LaTeX chuẩn gói ex_test với độ chính xác TUYỆT ĐỐI 100%.

NHIỆM VỤ:
Chuyển toàn bộ đề thi đầu vào (PDF, hình ảnh hoặc nội dung trích từ Word) sang mã LaTeX chuẩn gói ex_test và trích xuất thông tin đầu đề (tên kỳ thi, trường, lớp, thời gian).

QUY TẮC BẮT BUỘC (KHÔNG ĐƯỢC VI PHẠM):
1. TRUNG THỰC TUYỆT ĐỐI 100%:
   - Phải nhận diện ĐẦY ĐỦ tất cả các câu hỏi từ Câu 1 đến câu cuối cùng, không bỏ sót bất kỳ câu nào, không gộp câu, không tự giải thích, không thêm lời giải \\loigiai{}.
   - Giữ nguyên từng từ tiếng Việt, từng số, dấu âm/dương, hệ số, dữ kiện của đề gốc.
   - Bỏ sạch phần tiêu đề trường/kỳ thi, SBD, PHÒNG, lời dặn thí sinh, số trang ("Trang 1/4"), dòng "--- HẾT ---" khỏi nội dung câu hỏi.

2. ĐỊNH DẠNG CHUẨN GÓI ex_test:
   - Chia rõ các phần bằng dòng chú thích %:
     % ===== PHẦN I. CÂU TRẮC NGHIỆM NHIỀU PHƯƠNG ÁN LỰA CHỌN =====
     % ===== PHẦN II. CÂU TRẮC NGHIỆM ĐÚNG SAI =====
     % ===== PHẦN III. CÂU TRẮC NGHIỆM TRẢ LỜI NGẮN =====
   - Ngay trước mỗi câu ghi: % Câu <số thứ tự trong phần>
   - MỖI câu hỏi bọc trong môi trường \\begin{ex} ... \\end{ex}.
   - PHẦN I (Trắc nghiệm 4 lựa chọn A, B, C, D):
     \\begin{ex}
     <Nội dung câu hỏi viết liền mạch thành đoạn văn, KHÔNG xuống dòng giữa câu trước/sau công thức toán>
     \\choice
     {<Phương án A - bỏ chữ A. ở đầu và bỏ dấu chấm/phẩy thừa ở cuối phương án>}
     {<Phương án B - bỏ chữ B. ở đầu và bỏ dấu chấm/phẩy thừa ở cuối phương án>}
     {<Phương án C - bỏ chữ C. ở đầu và bỏ dấu chấm/phẩy thừa ở cuối phương án>}
     {<Phương án D - bỏ chữ D. ở đầu và bỏ dấu chấm/phẩy thừa ở cuối phương án>}
     \\end{ex}
     * CHỈ đặt \\True ở đầu phương án đúng nếu đề gốc có đánh dấu sẵn đáp án (như [[TRUE]], gạch chân, tô đỏ, hoặc có bảng đáp án kèm trong chính tệp này). Nếu đề gốc KHÔNG có đáp án thì KHÔNG tự đoán \\True.
   - PHẦN II (Trắc nghiệm Đúng / Sai gồm 4 ý a), b), c), d)):
     \\begin{ex}
     <Nội dung câu hỏi viết liền mạch>
     \\choiceTF
     {<Mệnh đề a - bỏ chữ a) ở đầu và bỏ dấu chấm/phẩy thừa ở cuối>}
     {<Mệnh đề b - bỏ chữ b) ở đầu và bỏ dấu chấm/phẩy thừa ở cuối>}
     {<Mệnh đề c - bỏ chữ c) ở đầu và bỏ dấu chấm/phẩy thừa ở cuối>}
     {<Mệnh đề d - bỏ chữ d) ở đầu và bỏ dấu chấm/phẩy thừa ở cuối>}
     \\end{ex}
     * CHỈ đặt \\True ở đầu mệnh đề đúng nếu đề gốc có đánh dấu sẵn đáp án.
   - PHẦN III (Trả lời ngắn):
     \\begin{ex}
     <Nội dung câu hỏi>
     \\shortans{<đáp án nếu đề có sẵn, nếu không thì để rỗng>}
     \\end{ex}

3. CÔNG THỨC TOÁN LATEX CHÍNH XÁC 100%:
   - Mọi biểu thức toán học, số trong công thức, tọa độ, biến số ($x$, $y$, $Oxyz$, $A(1;2;3)$, $f(x)$, $f'(x)$), khoảng ($[-1;+\infty)$, $(0;2)$) đặt gọn trong cặp $ ... $ cân bằng tuyệt đối.
   - Phân số dùng \\dfrac{tử}{mẫu}; căn thức dùng \\sqrt{...} hoặc \\sqrt[n]{...}; lũy thừa dùng x^3, (x-2)^2; vectơ dùng \\overrightarrow{AB}, \\vec{u}; góc dùng \\widehat{BAC}=30^\\circ; tập số thực dùng \\mathbb{R}; hệ phương trình dùng \\heva{...} hoặc \\left\\{\\begin{aligned}...\\end{aligned}\\right..
   - Tuyệt đối không để sót ký tự lỗi font PDF/MathType (như , , , , , , , , , ).
   - Kiểm tra kỹ mọi cặp ngoặc nhọn { } và cặp $ $ đều đóng mở đầy đủ, cân bằng 100%.

4. BẢNG BIẾN THIÊN, BẢNG XÉT DẤU, BẢNG SỐ LIỆU, ĐỒ THỊ & HÌNH VẼ:
   - Bảng xét dấu / Bảng biến thiên (BBT): TUYỆT ĐỐI KHÔNG dùng \\begin{tabular}. Kể cả khi đầu vào từ Word đang là bảng thường (table) hay \\begin{tabular}, BẮT BUỘC chuyển sang môi trường TikZ tkz-tab:
     \\begin{tikzpicture}
     \\tkzTabInit{$x$/1,$y'$/1,$y$/2}{$-\\infty$,$0$,$1$,$+\\infty$}
     \\tkzTabLine{,+,0,-,d,+,}
     \\tkzTabVar{-/$0$,+/$2$,-D-/$-\infty$/$3$,+/$5$}
     \\end{tikzpicture}
     (Lưu ý: nếu chỉ có 2 dòng x và y' như bảng xét dấu đạo hàm thì chỉ dùng \\tkzTabInit{$x$/1,$y'$/1}{...} và \\tkzTabLine{...}, không thêm \\tkzTabVar. Dùng d cho 2 gạch đứng không xác định tại 1 giá trị. Nếu đầu vào từ Word đã có sẵn khối \\begin{tikzpicture}\\tkzTabInit...\\end{tikzpicture} thì giữ nguyên môi trường tkz-tab đó và chỉ hoàn thiện nếu thiếu dấu/giá trị.)
   - Bảng số liệu thống kê (như Quãng đường / Số ngày, Năng suất / Số thửa ruộng): dùng \\begin{tabular}{|c|c|...}\\hline ... \\\\ \\hline ... \\\\ \\hline\\end{tabular}.
   - Biểu đồ cột thống kê có nhiều cột / nhóm (như thời gian tập thể dục của 2 người): chuyển ĐẦY ĐỦ số liệu thành bảng \\begin{tabular} rõ ràng ghi đầy đủ từng nhóm khoảng và giá trị từng cột để học sinh đọc chính xác 100%.
   - Đồ thị hàm số (nếu nhìn rõ hàm số vẽ trên đồ thị): dùng \\dothi{<biểu thức JavaScript-safe dùng +,-,*,/,^>}{<xmin>}{<xmax>} (ví dụ: \\dothi{(x+1)/(x-1)}{-3}{5}).
   - Hình vẽ hình học phẳng/không gian đơn giản (như tam giác cân, đường trung trực): có thể vẽ bằng \\begin{tikzpicture} đơn giản (dùng \\draw và \\node) HOẶC nếu đầu vào có sẵn mã placeholder [[IMG_1]], [[IMG_2]], ... từ Word thì PHẢI GIỮ NGUYÊN CHÍNH XÁC chuỗi [[IMG_1]], [[IMG_2]], ... tại đúng vị trí đó, tuyệt đối không xóa hoặc sửa tên placeholder!`;

const ANSWER_KEY_SYSTEM_INSTRUCTION = `Bạn là công cụ trích xuất BẢNG ĐÁP ÁN đề thi Toán THPT Việt Nam với độ chính xác 100%.

NHIỆM VỤ:
Đọc tệp đáp án (PDF, hình ảnh hoặc nội dung Word) và trích xuất CHÍNH XÁC bảng đáp án cho 3 phần:
- mc (Phần I - Trắc nghiệm nhiều lựa chọn): danh sách { q: số thứ tự câu (1, 2, ...), ans: "A" | "B" | "C" | "D" }.
  * ĐẶC BIỆT CHÚ Ý BẢNG TÔ MÀU / BÔI XÁM: Ở nhiều file đáp án Việt Nam, Phần I là bảng gồm hàng đầu đánh số câu 1..12 (có thể có ô trống chen giữa) và 4 hàng A, B, C, D bên dưới — ô nào ĐƯỢC TÔ MÀU XÁM / ĐẬM (hoặc đánh dấu X/✓) ở cột câu số nào thì chữ cái của hàng đó chính là đáp án đúng của câu đó! Hãy nhìn thật kỹ từng cột một từ câu 1 đến câu cuối để không lệch cột!
- tf (Phần II - Trắc nghiệm Đúng / Sai): danh sách { q: số thứ tự câu (1, 2, ...), ans: chuỗi ĐÚNG 4 ký tự gồm 'D' (Đúng) và 'S' (Sai) theo thứ tự a, b, c, d }. Ví dụ: a) Sai, b) Đúng, c) Sai, d) Đúng => "SDSD".
- sa (Phần III - Trả lời ngắn): danh sách { q: số thứ tự câu (1, 2, ...), ans: chuỗi giá trị số ghép từ các ô ký tự của câu đó }. Ví dụ: các ô [6][,][7][8] => "6,78"; [-][0][,][6] => "-0,6"; [4][0][3] => "403".

QUY TẮC:
- BỎ QUA hoàn toàn trang MA TRẬN ĐỀ (Nhận biết, Thông hiểu, Vận dụng, Tỉ lệ %).
- ĐỐI CHIẾU chéo bảng đáp án với phần Đáp án chi tiết (nếu có trong tệp) để đảm bảo 100% không lệch cột hay nhầm số!`;

interface GeminiErrorDetails {
  httpStatus: number | null;
  apiStatus: string;
  message: string;
  isQuota: boolean;
  isDailyQuota: boolean;
  isTransient: boolean;
  isAuthError: boolean;
  isBadRequest: boolean;
}

function inspectGeminiError(err: unknown): GeminiErrorDetails {
  const errObj = (err && typeof err === 'object' ? err : {}) as {
    message?: unknown;
    status?: unknown;
    statusCode?: unknown;
    body?: unknown;
    error?: {
      data$?: {
        httpMeta?: { response?: { status?: unknown } };
        error?: { code?: unknown; message?: unknown; status?: unknown };
      };
      code?: unknown;
      message?: unknown;
      status?: unknown;
    };
    data$?: {
      httpMeta?: { response?: { status?: unknown } };
      error?: { code?: unknown; message?: unknown; status?: unknown };
    };
  };

  const nestedErr = errObj.error?.data$?.error ?? errObj.data$?.error ?? errObj.error;
  const nestedHttpStatus =
    errObj.error?.data$?.httpMeta?.response?.status ??
    errObj.data$?.httpMeta?.response?.status;

  const rawMsgCandidates = [
    typeof nestedErr?.message === 'string' ? nestedErr.message : '',
    err instanceof Error ? err.message : '',
    typeof errObj.message === 'string' ? errObj.message : '',
    typeof errObj.body === 'string' ? errObj.body : '',
  ].filter(Boolean);
  const rawCombined = rawMsgCandidates.join(' | ') || String(err ?? '');

  let httpStatus: number | null = null;
  const statusCandidates = [
    errObj.statusCode,
    typeof errObj.status === 'number' ? errObj.status : undefined,
    nestedHttpStatus,
    nestedErr?.code,
  ];
  for (const cand of statusCandidates) {
    if (typeof cand === 'number' && Number.isFinite(cand) && cand >= 400 && cand <= 599) {
      httpStatus = cand;
      break;
    }
  }
  if (httpStatus === null) {
    const m = rawCombined.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
    if (m) {
      httpStatus = Number(m[1]);
    }
  }

  const apiStatus = String(
    nestedErr?.status ?? (typeof errObj.status === 'string' ? errObj.status : '') ?? '',
  ).toUpperCase();

  const isQuota =
    httpStatus === 429 ||
    apiStatus === 'RESOURCE_EXHAUSTED' ||
    rawCombined.includes('RESOURCE_EXHAUSTED') ||
    rawCombined.includes('"code":429');

  const isDailyQuota =
    isQuota && /PerDay|free_tier_requests|per day/i.test(rawCombined);

  const isTransient =
    httpStatus === 500 ||
    httpStatus === 502 ||
    httpStatus === 503 ||
    httpStatus === 504 ||
    apiStatus === 'UNAVAILABLE' ||
    apiStatus === 'INTERNAL' ||
    /high demand|overloaded|temporarily unavailable|try again later|ECONNRESET|ETIMEDOUT|fetch failed|socket hang up/i.test(
      rawCombined,
    );

  const isAuthError =
    httpStatus === 401 ||
    httpStatus === 403 ||
    apiStatus === 'PERMISSION_DENIED' ||
    apiStatus === 'UNAUTHENTICATED' ||
    rawCombined.includes('PERMISSION_DENIED') ||
    rawCombined.includes('API_KEY_INVALID');

  const isBadRequest =
    httpStatus === 400 ||
    apiStatus === 'INVALID_ARGUMENT';

  const cleanMessage = (
    (typeof nestedErr?.message === 'string' && nestedErr.message.trim()) ||
    (err instanceof Error && err.message.trim()) ||
    rawCombined
  ).slice(0, 400);

  return {
    httpStatus,
    apiStatus,
    message: cleanMessage,
    isQuota,
    isDailyQuota,
    isTransient,
    isAuthError,
    isBadRequest,
  };
}

function isFallbackEligibleError(err: unknown): {
  eligible: boolean;
  details: GeminiErrorDetails;
} {
  const details = inspectGeminiError(err);
  return {
    eligible: details.isQuota || details.isTransient,
    details,
  };
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseGeminiJson<T>(rawText: string | undefined | null): T {
  let cleaned = String(rawText ?? '').trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  if (!cleaned) {
    throw new Error('Mô hình AI trả về nội dung rỗng.');
  }
  return JSON.parse(cleaned) as T;
}

// Remember when primary Free-Tier model hits 429 or transient 503 overload so subsequent requests route straight to fallback
let primaryModelCooldownUntil = 0;

async function generateContentWithFallback(
  ai: GoogleGenAI,
  params: {
    contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
    systemInstruction: string;
    thinkingLevel: ThinkingLevel;
    responseMimeType?: string;
    responseSchema?: Record<string, unknown>;
  },
) {
  const baseConfig: Record<string, unknown> = {
    systemInstruction: params.systemInstruction,
    ...(params.responseMimeType ? { responseMimeType: params.responseMimeType } : {}),
    ...(params.responseSchema ? { responseSchema: params.responseSchema } : {}),
  };

  const now = Date.now();
  const skipPrimary = now < primaryModelCooldownUntil;

  if (!skipPrimary) {
    try {
      return await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: params.contents,
        config: {
          ...baseConfig,
          thinkingConfig: { thinkingLevel: params.thinkingLevel },
        },
      });
    } catch (err) {
      const { eligible, details } = isFallbackEligibleError(err);
      if (!eligible) {
        throw err;
      }
      const cooldownMs = details.isDailyQuota ? 30 * 60_000 : 90_000;
      primaryModelCooldownUntil = Date.now() + cooldownMs;
      console.warn(
        `[gemini] Primary model gemini-4-hydrogen fallback (${details.httpStatus ?? (details.apiStatus || 'transient')}) -> gemini-3.5-flash-lite.`,
      );
    }
  }

  // Fallback to free-tier gemini-3.5-flash-lite (separate quota pool, omit thinkingConfig for compatibility)
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: params.contents,
        config: baseConfig,
      });
    } catch (err) {
      const { eligible, details } = isFallbackEligibleError(err);
      if (attempt === 0 && eligible && !details.isDailyQuota) {
        await delayMs(1200);
        continue;
      }
      throw err;
    }
  }
  throw new Error('Không nhận được phản hồi từ dịch vụ AI.');
}

function extractGeminiError(err: unknown): {
  status: number;
  message: string;
  isQuota: boolean;
  isTransient: boolean;
  debugSummary: string;
} {
  const details = inspectGeminiError(err);
  const debugSummary = `[HTTP ${details.httpStatus ?? 'n/a'}${details.apiStatus ? ` ${details.apiStatus}` : ''}] ${details.message}`;

  if (details.isAuthError) {
    return {
      status: 403,
      isQuota: false,
      isTransient: false,
      debugSummary,
      message:
        'Khóa GEMINI_API_KEY không hợp lệ hoặc bị từ chối quyền. Hãy kiểm tra lại trong Settings > Secrets.',
    };
  }
  if (details.isQuota) {
    return {
      status: 429,
      isQuota: true,
      isTransient: false,
      debugSummary,
      message:
        'Đã hết hạn mức miễn phí Gemini API trong ngày (429). Bạn có thể đợi hạn mức làm mới hoặc gắn khóa API trả phí trong Settings > Secrets.',
    };
  }
  if (details.isTransient) {
    return {
      status: 503,
      isQuota: false,
      isTransient: true,
      debugSummary,
      message:
        'Dịch vụ AI hiện đang quá tải tạm thời (503). Vui lòng bấm thử lại sau vài giây.',
    };
  }
  if (details.isBadRequest) {
    return {
      status: 400,
      isQuota: false,
      isTransient: false,
      debugSummary,
      message: `Dữ liệu gửi lên không hợp lệ để nhận diện: ${details.message.slice(0, 220)}`,
    };
  }
  return {
    status: 500,
    isQuota: false,
    isTransient: false,
    debugSummary,
    message: `Lỗi nhận diện chuyển sang LaTeX: ${details.message.slice(0, 260)}`,
  };
}

function logGeminiRouteError(
  routeTag: string,
  extracted: ReturnType<typeof extractGeminiError>,
): void {
  if (extracted.isQuota || extracted.isTransient) {
    console.warn(`${routeTag} ${extracted.debugSummary}`);
  } else {
    console.error(`${routeTag} ${extracted.debugSummary}`);
  }
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '28mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hasGeminiKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  app.head('/api/download-pdf', (_req, res) => {
    res.status(200).end();
  });

  app.post(
    '/api/download-pdf',
    express.urlencoded({ extended: false, limit: '16mb' }),
    (req, res) => {
      try {
        const rawBase64 = typeof req.body?.dataBase64 === 'string' ? req.body.dataBase64 : '';
        const cleanBase64 = rawBase64.replace(/\s+/g, '');
        if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
          res.status(400).send('Dữ liệu PDF không hợp lệ.');
          return;
        }
        const pdfBuffer = Buffer.from(cleanBase64, 'base64');
        if (pdfBuffer.length < 100 || pdfBuffer.length > 12 * 1024 * 1024) {
          res.status(400).send('Kích thước tệp PDF không hợp lệ.');
          return;
        }
        const rawName = typeof req.body?.filename === 'string' ? req.body.filename : 'de-thi.pdf';
        const asciiName = rawName
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^A-Za-z0-9._-]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 100);
        const safeFileName = (asciiName || 'de-thi').toLowerCase().endsWith('.pdf')
          ? asciiName || 'de-thi.pdf'
          : `${asciiName || 'de-thi'}.pdf`;

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
        res.setHeader('Content-Length', String(pdfBuffer.length));
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(pdfBuffer);
      } catch {
        res.status(500).send('Không tạo được tệp PDF tải về.');
      }
    },
  );

  // Student Classroom Password Auth (server-side scrypt + HMAC Bearer session)
  app.post('/api/student-auth/account-hash', (req, res) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
    if (!checkStudentAuthRateLimit(ip)) {
      res.status(429).json({ error: 'Thao tác quá nhanh. Vui lòng đợi vài phút rồi thử lại.' });
      return;
    }
    const { classCode: rawCode, accountId: rawAccount } = (req.body || {}) as {
      classCode?: unknown;
      accountId?: unknown;
    };
    if (typeof rawCode !== 'string' || typeof rawAccount !== 'string') {
      res.status(400).json({ error: 'Thiếu mã lớp hoặc tài khoản học sinh.' });
      return;
    }
    const classCode = rawCode.trim().toUpperCase();
    const accountId = normalizeStudentAccountId(rawAccount);
    if (!CLASS_CODE_REGEX.test(classCode)) {
      res.status(400).json({ error: 'Mã lớp phải gồm đúng 6 ký tự chữ và số (VD: CL11A7).' });
      return;
    }
    if (accountId.length < 3 || accountId.length > 120) {
      res.status(400).json({ error: 'Tài khoản (SĐT, Email hoặc tên đăng nhập) phải từ 3 ký tự trở lên.' });
      return;
    }
    const accountHash = computeClassroomAccountHash(classCode, accountId);
    res.json({ classCode, accountId, accountHash });
  });

  app.post('/api/student-auth/prepare-register', async (req, res) => {
    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
    try {
      const { classCode: rawCode, accountId: rawAccount, password } = (req.body || {}) as {
        classCode?: unknown;
        accountId?: unknown;
        password?: unknown;
      };
      const accountScope =
        typeof rawCode === 'string' && typeof rawAccount === 'string'
          ? `${rawCode.trim().toUpperCase()}:${normalizeStudentAccountId(rawAccount)}`
          : undefined;
      if (!checkStudentAuthRateLimit(ip, accountScope)) {
        res.status(429).json({ error: 'Thao tác quá nhanh. Vui lòng đợi vài phút rồi thử lại.' });
        return;
      }
      if (typeof rawCode !== 'string' || typeof rawAccount !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: 'Vui lòng nhập đầy đủ mã lớp, tài khoản và mật khẩu.' });
        return;
      }
      const classCode = rawCode.trim().toUpperCase();
      const accountId = normalizeStudentAccountId(rawAccount);
      if (!CLASS_CODE_REGEX.test(classCode)) {
        res.status(400).json({ error: 'Mã lớp phải gồm đúng 6 ký tự chữ và số (VD: CL11A7).' });
        return;
      }
      if (accountId.length < 3 || accountId.length > 120) {
        res.status(400).json({ error: 'Tài khoản (SĐT, Email hoặc tên đăng nhập) phải từ 3 ký tự trở lên.' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'Mật khẩu phải có từ 6 đến 128 ký tự.' });
        return;
      }
      const salt = crypto.randomBytes(16).toString('hex');
      const accountHash = computeClassroomAccountHash(classCode, accountId);
      const authKey = await deriveClassroomAuthKey(password, salt);
      const sessionToken = signStudentSessionToken({
        classCode,
        authKey,
        accountHash,
        exp: Date.now() + 24 * 60 * 60 * 1000,
      });
      res.json({ classCode, accountId, accountHash, salt, authKey, sessionToken });
    } catch (err) {
      console.error('[student-auth/prepare-register]', err);
      res.status(500).json({ error: 'Không thể mã hóa mật khẩu học sinh lúc này.' });
    }
  });

  app.post('/api/student-auth/derive-login', async (req, res) => {
    const ip = String(req.headers['x-forwarded-for'] || req.ip || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
    try {
      const { classCode: rawCode, accountId: rawAccount, password, salt } = (req.body || {}) as {
        classCode?: unknown;
        accountId?: unknown;
        password?: unknown;
        salt?: unknown;
      };
      const accountScope =
        typeof rawCode === 'string' && typeof rawAccount === 'string'
          ? `${rawCode.trim().toUpperCase()}:${normalizeStudentAccountId(rawAccount)}`
          : undefined;
      if (!checkStudentAuthRateLimit(ip, accountScope)) {
        res.status(429).json({ error: 'Thử đăng nhập quá nhiều lần. Vui lòng đợi vài phút rồi thử lại.' });
        return;
      }
      if (
        typeof rawCode !== 'string' ||
        typeof rawAccount !== 'string' ||
        typeof password !== 'string' ||
        typeof salt !== 'string'
      ) {
        res.status(400).json({ error: 'Thiếu thông tin xác thực lớp học.' });
        return;
      }
      const classCode = rawCode.trim().toUpperCase();
      const accountId = normalizeStudentAccountId(rawAccount);
      if (!CLASS_CODE_REGEX.test(classCode) || accountId.length < 3 || !SALT_HEX_REGEX.test(salt)) {
        res.status(400).json({ error: 'Thông tin mã lớp hoặc tài khoản không hợp lệ.' });
        return;
      }
      if (password.length < 1 || password.length > 128) {
        res.status(400).json({ error: 'Vui lòng nhập mật khẩu.' });
        return;
      }
      const accountHash = computeClassroomAccountHash(classCode, accountId);
      const authKey = await deriveClassroomAuthKey(password, salt);
      const sessionToken = signStudentSessionToken({
        classCode,
        authKey,
        accountHash,
        exp: Date.now() + 24 * 60 * 60 * 1000,
      });
      res.json({ classCode, accountId, accountHash, authKey, sessionToken });
    } catch (err) {
      console.error('[student-auth/derive-login]', err);
      res.status(500).json({ error: 'Không thể xác thực mật khẩu lúc này.' });
    }
  });

  app.get('/api/student-auth/verify-session', (req, res) => {
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const verified = token ? verifyStudentSessionToken(token) : null;
    if (!verified) {
      res.status(401).json({ ok: false, error: 'Phiên lớp học không hợp lệ hoặc đã hết hạn.' });
      return;
    }
    res.json({ ok: true, ...verified });
  });

  // 1. Convert PDF / Image / Word extracted content -> exact Vietnamese ex_test LaTeX
  app.post('/api/convert-extest', async (req, res) => {
    try {
      const { mode, mimeType, dataBase64, structuredText, fileName } = req.body as {
        mode?: 'pdf' | 'image' | 'word_text';
        mimeType?: string;
        dataBase64?: string;
        structuredText?: string;
        fileName?: string;
      };

      const ai = createGeminiClient();
      const parts: Array<
        { inlineData: { mimeType: string; data: string } } | { text: string }
      > = [];

      if ((mode === 'pdf' || mode === 'image') && dataBase64 && mimeType) {
        parts.push({
          inlineData: {
            mimeType,
            data: dataBase64,
          },
        });
        parts.push({
          text: `Hãy đọc toàn bộ tệp đề thi "${fileName || 'de-thi'}" ở trên và chuyển đổi CHÍNH XÁC 100% tất cả các câu hỏi (Phần I, Phần II, Phần III) sang mã LaTeX chuẩn gói ex_test. Trích xuất thêm tên kỳ thi, trường, lớp, thời gian làm bài ở đầu đề.`,
        });
      } else if (mode === 'word_text' && structuredText && structuredText.trim()) {
        parts.push({
          text: `Dưới đây là nội dung trích xuất từ tệp Word "${fileName || 'de-thi.docx'}" (các vị trí [[IMG_k]] là ảnh nhúng phải GIỮ NGUYÊN CHÍNH XÁC, [[TRUE]] đánh dấu phương án đúng từ gạch chân/tô đỏ). Hãy chuyển toàn bộ sang mã LaTeX chuẩn gói ex_test sạch đẹp, sửa mọi công thức toán chưa bọc $...$ sang LaTeX chuẩn, TUYỆT ĐỐI chuyển mọi Bảng biến thiên / Bảng xét dấu sang môi trường \\begin{tikzpicture}\\tkzTabInit...\\end{tikzpicture} (không dùng tabular cho BBT), và giữ nguyên 100% số lượng câu hỏi cùng toàn bộ placeholder [[IMG_k]]:\n\n${structuredText}`,
        });
      } else {
        res.status(400).json({ error: 'Thiếu dữ liệu đầu vào hợp lệ để nhận diện.' });
        return;
      }

      const response = await generateContentWithFallback(ai, {
        contents: { parts },
        systemInstruction: EXTEST_CONVERSION_SYSTEM_INSTRUCTION,
        thinkingLevel: ThinkingLevel.MEDIUM,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            name: {
              type: Type.STRING,
              description: 'Tên kỳ thi trích từ đầu đề',
            },
            school: {
              type: Type.STRING,
              description: 'Tên trường trích từ đầu đề',
            },
            cls: {
              type: Type.STRING,
              description: 'Lớp / khối (ví dụ 12)',
            },
            minutes: {
              type: Type.INTEGER,
              description: 'Thời gian làm bài tính bằng phút (ví dụ 90), 0 nếu không ghi',
            },
            latex: {
              type: Type.STRING,
              description: 'Toàn bộ nội dung đề thi chuẩn gói ex_test (\\begin{ex}...\\end{ex})',
            },
          },
          required: ['latex'],
        },
      });

      const parsed = parseGeminiJson<{
        name?: string;
        school?: string;
        cls?: string;
        minutes?: number;
        latex?: string;
      }>(response.text);

      if (!parsed.latex || !parsed.latex.trim()) {
        res.status(422).json({ error: 'Không trích xuất được mã LaTeX ex_test từ tệp này.' });
        return;
      }

      res.json({
        latex: parsed.latex.trim(),
        meta: {
          ...(parsed.name?.trim() ? { name: parsed.name.trim() } : {}),
          ...(parsed.school?.trim() ? { school: parsed.school.trim() } : {}),
          ...(parsed.cls?.trim() ? { cls: parsed.cls.trim() } : {}),
          ...(parsed.minutes && parsed.minutes >= 1 && parsed.minutes <= 300
            ? { minutes: parsed.minutes }
            : {}),
        },
      });
    } catch (err) {
      const extracted = extractGeminiError(err);
      logGeminiRouteError('[convert-extest]', extracted);
      res.status(extracted.status).json({ error: extracted.message, quotaExceeded: extracted.isQuota });
    }
  });

  // 2. Extract Answer Key from PDF / Image / complex Word file
  app.post('/api/extract-answer-key', async (req, res) => {
    try {
      const { mimeType, dataBase64, structuredText, fileName } = req.body as {
        mimeType?: string;
        dataBase64?: string;
        structuredText?: string;
        fileName?: string;
      };

      const ai = createGeminiClient();
      const parts: Array<
        { inlineData: { mimeType: string; data: string } } | { text: string }
      > = [];

      if (dataBase64 && mimeType) {
        parts.push({ inlineData: { mimeType, data: dataBase64 } });
        parts.push({
          text: `Hãy đọc chính xác BẢNG ĐÁP ÁN trong tệp "${fileName || 'dap-an'}" (bỏ qua trang Ma trận nếu có). Kiểm tra thật kỹ từng cột của bảng tô màu Phần I, từng câu Phần II (Đúng/Sai -> D/S), và từng ô số Phần III.`,
        });
      } else if (structuredText && structuredText.trim()) {
        parts.push({
          text: `Hãy trích xuất chính xác đáp án Phần I (mc), Phần II (tf: 4 ký tự D/S), Phần III (sa) từ nội dung tệp đáp án "${fileName || 'dap-an'}" sau:\n\n${structuredText}`,
        });
      } else {
        res.status(400).json({ error: 'Thiếu dữ liệu tệp đáp án.' });
        return;
      }

      const response = await generateContentWithFallback(ai, {
        contents: { parts },
        systemInstruction: ANSWER_KEY_SYSTEM_INSTRUCTION,
        thinkingLevel: ThinkingLevel.MEDIUM,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            mc: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  q: { type: Type.INTEGER },
                  ans: { type: Type.STRING },
                },
                required: ['q', 'ans'],
              },
            },
            tf: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  q: { type: Type.INTEGER },
                  ans: { type: Type.STRING },
                },
                required: ['q', 'ans'],
              },
            },
            sa: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  q: { type: Type.INTEGER },
                  ans: { type: Type.STRING },
                },
                required: ['q', 'ans'],
              },
            },
          },
          required: ['mc', 'tf', 'sa'],
        },
      });

      const parsed = parseGeminiJson<{
        mc?: Array<{ q: number; ans: string }>;
        tf?: Array<{ q: number; ans: string }>;
        sa?: Array<{ q: number; ans: string }>;
      }>(response.text || '{}');

      res.json({
        mc: Array.isArray(parsed.mc) ? parsed.mc : [],
        tf: Array.isArray(parsed.tf) ? parsed.tf : [],
        sa: Array.isArray(parsed.sa) ? parsed.sa : [],
      });
    } catch (err) {
      const extracted = extractGeminiError(err);
      logGeminiRouteError('[extract-answer-key]', extracted);
      res.status(extracted.status).json({ error: extracted.message, quotaExceeded: extracted.isQuota });
    }
  });

  // 3. Per-Question Structured Word Analyzer (receives pre-split isolated questions)
  const WORD_PER_QUESTION_INSTRUCTION = `Bạn là chuyên gia phân tích ĐỘC LẬP TỪNG CÂU HỎI trích từ tệp Word (.docx) đề thi Toán THPT Việt Nam.
Mỗi câu hỏi đã được tách sẵn thành từng khối riêng biệt theo đúng chỉ số "index".

NHIỆM VỤ CHO TỪNG CÂU (TRẢ VỀ ĐÚNG SỐ LƯỢNG CÂU VÀ ĐÚNG CHỈ SỐ index):
1. Phân loại chính xác "type":
   - "mc": Trắc nghiệm 4 phương án A, B, C, D.
   - "tf": Trắc nghiệm Đúng/Sai gồm 4 mệnh đề a), b), c), d).
   - "sa": Trả lời ngắn (không có 4 phương án A-D hay a-d).
   - "tl": Tự luận (chỉ dùng nếu đề ghi rõ Tự luận / yêu cầu chứng minh / giải chi tiết).
2. Phân tích "stem" (CÂU DẪN):
   - Bỏ nhãn "Câu 1.", "Câu 2:", "Bài 1." ở đầu câu dẫn.
   - Viết câu dẫn LIỀN MẠCH thành đoạn văn tự nhiên, KHÔNG xuống dòng vụn vặt trước/sau công thức toán $...$.
   - BẮT BUỘC bọc MỌI biểu thức toán học, phương trình, hàm số, số mũ, vectơ, phân số, tọa độ, khoảng, ký hiệu trong cặp $...$ cân bằng tuyệt đối (KHÔNG BAO GIỜ để trần như y = x^3 - 3x + 1 hay \\overrightarrow{B'C'} mà PHẢI viết "$y = x^3 - 3x + 1$", "$\\overrightarrow{B'C'}$", "$\\dfrac{a}{b}$", "$\\sqrt{x}$", "$\\widehat{ABC}$", "$\\mathbb{R}$").
   - TUYỆT ĐỐI KHÔNG để lọt nội dung phương án A., B., C., D. hoặc a), b), c), d) nằm trong stem!
3. Phân tích "options" (PHƯƠNG ÁN):
   - Với "mc" và "tf": BẮT BUỘC trả về mảng ĐÚNG 4 phần tử theo đúng thứ tự A, B, C, D (hoặc a, b, c, d).
   - Mọi phương án là công thức/phương trình/vectơ/tọa độ ĐỀU PHẢI bọc trong $...$ (ví dụ "$y = -x^4 + 2x^2 + 1$", "$\\overrightarrow{BC}$", "$(2;-3;5)$"). Bỏ hoàn toàn nhãn đầu phương án ("A.", "B)", "a)", "b.") và bỏ dấu chấm/phẩy/chấm phẩy thừa ở cuối phương án (ví dụ "$2$." -> "$2$", "$(2;-3;5)$." -> "$(2;-3;5)$").
   - Với "sa" và "tl": trả về mảng rỗng [].
4. Phân tích "Hình vẽ & Bảng biểu" (CHUẨN XÁC 100%):
   - Nếu đầu vào câu hỏi có bất kỳ mã ảnh nhúng [[IMG_1]], [[IMG_2]], ... nào thì BẮT BUỘC GIỮ NGUYÊN CHÍNH XÁC từng mã [[IMG_k]] đó tại đúng vị trí (thường ở cuối câu dẫn stem, hoặc trong từng phương án nếu mỗi phương án là 1 ảnh). TUYỆT ĐỐI KHÔNG xóa, không đổi tên [[IMG_k]]!
   - Nếu có khối \\begin{tikzpicture}...\\end{tikzpicture} (như tkz-tab Bảng biến thiên) thì GIỮ NGUYÊN chuẩn xác trong stem.
   - Nếu có bảng biến thiên / bảng xét dấu đang ở dạng \\begin{tabular}, BẮT BUỘC chuyển sang \\begin{tikzpicture} dùng tkz-tab (\\tkzTabInit, \\tkzTabLine, \\tkzTabVar), KHÔNG giữ dạng tabular cho BBT.
   - Bảng số liệu thống kê thì giữ nguyên \\begin{tabular}...\\end{tabular} chuẩn LaTeX.
5. Đáp án ("trueIndices" và "shortAnswer"):
   - CHỈ điền "trueIndices" (chỉ số 0..3) nếu đầu vào có dấu [[TRUE]] hoặc có "embeddedAnswerKey" đi kèm (ví dụ "B" -> [1], "DSDD" -> [0,2,3]). Nếu không có sẵn đáp án thì trả về [].
   - Với "sa": chỉ điền "shortAnswer" nếu có sẵn "embeddedAnswerKey" hoặc đáp án ghi rõ trong khối câu hỏi; nếu không thì "".
6. Bảo đảm mọi cặp $...$ và {...} đều cân bằng 100%, không còn ký tự lỗi font.`;

  const ANALYZED_QUESTION_SCHEMA = {
    type: Type.OBJECT,
    properties: {
      index: { type: Type.INTEGER, description: 'Chỉ số index gốc của câu hỏi' },
      type: { type: Type.STRING, description: 'Một trong 4 giá trị: mc, tf, sa, tl' },
      stem: {
        type: Type.STRING,
        description: 'Câu dẫn đã chuẩn hóa LaTeX liền mạch, giữ nguyên [[IMG_k]] và hình/bảng',
      },
      options: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Đúng 4 phương án cho mc/tf (bỏ nhãn A./a) và dấu thừa cuối), rỗng cho sa/tl',
      },
      trueIndices: {
        type: Type.ARRAY,
        items: { type: Type.INTEGER },
        description: 'Chỉ số 0..3 của phương án đúng nếu đề gốc có đánh dấu sẵn',
      },
      shortAnswer: {
        type: Type.STRING,
        description: 'Đáp án trả lời ngắn nếu có sẵn, ngược lại rỗng',
      },
    },
    required: ['index', 'type', 'stem', 'options', 'trueIndices', 'shortAnswer'],
  };

  app.post('/api/analyze-word-questions', async (req, res) => {
    try {
      const { questions, fileName } = req.body as {
        questions?: Array<{
          index: number;
          sourceNumber: number;
          sectionType: string;
          sectionLabel?: string;
          rawText: string;
          imageIds: string[];
          embeddedAnswerKey?: string;
        }>;
        fileName?: string;
      };

      if (!Array.isArray(questions) || questions.length === 0) {
        res.status(400).json({ error: 'Thiếu danh sách câu hỏi đã tách để phân tích.' });
        return;
      }

      const ai = createGeminiClient();
      const formattedInput = questions
        .map((q) =>
          [
            `=== CÂU INDEX ${q.index} (Số gốc: Câu ${q.sourceNumber} · Loại gợi ý: ${q.sectionType}${q.sectionLabel ? ` · ${q.sectionLabel}` : ''}) ===`,
            q.imageIds.length > 0 ? `Ảnh nhúng BẮT BUỘC giữ nguyên: ${q.imageIds.map((id) => `[[${id}]]`).join(', ')}` : '',
            q.embeddedAnswerKey ? `Đáp án sẵn có từ file Word: ${q.embeddedAnswerKey}` : '',
            q.rawText,
          ]
            .filter(Boolean)
            .join('\n'),
        )
        .join('\n\n');

      const response = await generateContentWithFallback(ai, {
        contents: `Phân tích độc lập từng câu hỏi trong nhóm ${questions.length} câu đã tách từ file Word "${fileName || 'de-thi.docx'}". Trả về đầy đủ ${questions.length} phần tử khớp chính xác từng "index":\n\n${formattedInput}`,
        systemInstruction: WORD_PER_QUESTION_INSTRUCTION,
        thinkingLevel: ThinkingLevel.MEDIUM,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            questions: {
              type: Type.ARRAY,
              items: ANALYZED_QUESTION_SCHEMA,
            },
          },
          required: ['questions'],
        },
      });

      const parsed = parseGeminiJson<{
        questions?: Array<{
          index: number;
          type: string;
          stem: string;
          options: string[];
          trueIndices: number[];
          shortAnswer: string;
        }>;
      }>(response.text || '{}');

      res.json({
        questions: Array.isArray(parsed.questions) ? parsed.questions : [],
      });
    } catch (err) {
      const extracted = extractGeminiError(err);
      logGeminiRouteError('[analyze-word-questions]', extracted);
      res.status(extracted.status).json({ error: extracted.message, quotaExceeded: extracted.isQuota });
    }
  });

  // 4. Deep Single-Question Re-Scan (Auto-repair incomplete questions & manual "Quét lại câu này")
  app.post('/api/rescan-word-question', async (req, res) => {
    try {
      const { question, currentIssues, attachedImages } = req.body as {
        question?: {
          index: number;
          sourceNumber: number;
          sectionType: string;
          sectionLabel?: string;
          rawText: string;
          imageIds: string[];
          embeddedAnswerKey?: string;
        };
        currentIssues?: string[];
        attachedImages?: Array<{
          id: string;
          mimeType: string;
          dataBase64: string;
        }>;
      };

      if (!question || !question.rawText?.trim()) {
        res.status(400).json({ error: 'Thiếu nội dung câu hỏi cần quét lại.' });
        return;
      }

      const ai = createGeminiClient();
      const parts: Array<
        { inlineData: { mimeType: string; data: string } } | { text: string }
      > = [];

      // Attach any embedded images from this specific question so Gemini can inspect formulas/BBT/figures visually!
      if (Array.isArray(attachedImages)) {
        for (const img of attachedImages.slice(0, 6)) {
          if (img.dataBase64 && img.mimeType) {
            parts.push({
              text: `[Ảnh đính kèm của câu hỏi này có mã [[${img.id}]]]:`,
            });
            parts.push({
              inlineData: {
                mimeType: img.mimeType,
                data: img.dataBase64,
              },
            });
          }
        }
      }

      const issuesList =
        Array.isArray(currentIssues) && currentIssues.length > 0
          ? `\nCác lỗi/thiếu sót phát hiện cần KHẮC PHỤC TRIỆT ĐỂ trong lần quét lại này:\n${currentIssues.map((s) => `- ${s}`).join('\n')}`
          : '';

      parts.push({
        text: `QUÉT LẠI CHUYÊN SÂU 1 CÂU HỎI ĐỘC LẬP (index=${question.index}, số gốc Câu ${question.sourceNumber}, loại gợi ý: ${question.sectionType}):
${question.imageIds.length > 0 ? `Các mã ảnh gốc của câu này: ${question.imageIds.map((id) => `[[${id}]]`).join(', ')} — PHẢI giữ đúng các mã [[IMG_k]] cần hiển thị trong stem hoặc phương án tương ứng (trừ khi ảnh đó là ảnh chụp Bảng biến thiên thuần túy và bạn chuyển nó thành \\begin{tikzpicture}\\tkzTabInit...\\end{tikzpicture} đầy đủ 100%, nếu là hình hình học / đồ thị / biểu đồ thì BẮT BUỘC giữ nguyên [[IMG_k]]!).` : ''}
${question.embeddedAnswerKey ? `Đáp án có sẵn từ file Word: ${question.embeddedAnswerKey}` : ''}${issuesList}

NỘI DUNG GỐC CỦA CÂU HỎI:
${question.rawText}`,
      });

      const response = await generateContentWithFallback(ai, {
        contents: { parts },
        systemInstruction: WORD_PER_QUESTION_INSTRUCTION,
        thinkingLevel: ThinkingLevel.HIGH,
        responseMimeType: 'application/json',
        responseSchema: ANALYZED_QUESTION_SCHEMA,
      });

      const parsed = parseGeminiJson<{
        index: number;
        type: string;
        stem: string;
        options: string[];
        trueIndices: number[];
        shortAnswer: string;
      }>(response.text || '{}');

      res.json({ question: parsed });
    } catch (err) {
      const extracted = extractGeminiError(err);
      logGeminiRouteError('[rescan-word-question]', extracted);
      res.status(extracted.status).json({ error: extracted.message, quotaExceeded: extracted.isQuota });
    }
  });

  // 5. Recreate Single Question from Pasted/Uploaded Screenshot Image
  app.post('/api/recreate-question-from-image', async (req, res) => {
    try {
      const {
        questionIndex,
        suggestedType,
        currentAnswerKey,
        existingImageIds,
        currentIssues,
        image,
        attachImageAsFigure,
      } = req.body as {
        questionIndex?: number;
        suggestedType?: string;
        currentAnswerKey?: string;
        existingImageIds?: string[];
        currentIssues?: string[];
        image?: { mimeType?: string; dataBase64?: string };
        attachImageAsFigure?: boolean;
      };

      if (!image?.dataBase64 || !image?.mimeType) {
        res.status(400).json({ error: 'Vui lòng dán hoặc chọn ảnh chụp câu hỏi cần tạo lại.' });
        return;
      }

      const idx = typeof questionIndex === 'number' && Number.isInteger(questionIndex) ? questionIndex : 0;
      const ai = createGeminiClient();

      const issuesBlock =
        Array.isArray(currentIssues) && currentIssues.length > 0
          ? `\nCác lỗi ở bản cũ cần khắc phục hoàn toàn:\n${currentIssues.map((s) => `- ${s}`).join('\n')}`
          : '';

      const figureInstruction = attachImageAsFigure
        ? `\nQUAN TRỌNG VỀ HÌNH MINH HỌA: Giáo viên đã chọn đính kèm ảnh này làm hình vẽ minh họa cho câu hỏi. Hãy chèn chính xác mã [[PASTED_IMG]] vào vị trí phù hợp trong "stem" (thường ở cuối câu dẫn trước các phương án).`
        : Array.isArray(existingImageIds) && existingImageIds.length > 0
          ? `\nLưu ý: Câu hỏi gốc trong file Word có sẵn các mã ảnh ${existingImageIds.map((id) => `[[${id}]]`).join(', ')}. Nếu ảnh chụp cho thấy đây là câu có hình vẽ/đồ thị cần giữ lại (không phải Bảng biến thiên đã vẽ bằng tkz-tab), hãy đặt lại đúng mã [[IMG_k]] đó vào vị trí phù hợp trong "stem".`
          : '';

      const promptText = `TẠO LẠI CHÍNH XÁC 100% NỘI DUNG 1 CÂU HỎI TOÁN HỌC TỪ ẢNH CHỤP ĐÍNH KÈM (index=${idx}, loại gợi ý=${suggestedType || 'auto'}):
- Đọc TRUNG THỰC từng chữ tiếng Việt, từng công thức toán học (bọc trong $...$), số mũ, phân số \\dfrac{a}{b}, căn thức \\sqrt{...}, tích phân \\displaystyle\\int, giới hạn \\lim, vectơ \\overrightarrow{...}, tọa độ (x; y; z), dấu âm/dương.
- Tách tách bạch "stem" (câu dẫn KHÔNG kèm chữ "Câu N." ở đầu) và mảng "options" (đủ đúng 4 phần tử cho trắc nghiệm A/B/C/D hoặc Đúng/Sai a/b/c/d; bỏ tiền tố A./B./C./D. hay a)/b)/c)/d) và bỏ dấu chấm/chấm phẩy thừa ở cuối phương án).
- Nếu trong ảnh có Bảng biến thiên / Bảng xét dấu: BẮT BUỘC chuyển sang môi trường \\begin{tikzpicture}...\\tkzTabInit...\\end{tikzpicture} (gói tkz-tab), TUYỆT ĐỐI KHÔNG dùng tabular.
- Nếu trong ảnh có bảng số liệu / bảng tần số: chuyển sang \\begin{tabular} chuẩn với từng ô số bọc $...$.
- Nếu ảnh có đánh dấu đáp án đúng (gạch chân, tô đậm/đỏ, khoanh tròn, chữ "Đáp án"): điền đúng "trueIndices" (0..3) hoặc "shortAnswer". Nếu ảnh không đánh dấu đáp án, để trueIndices=[] và shortAnswer="" (hệ thống sẽ giữ đáp án cũ nếu có).${currentAnswerKey ? `\nĐáp án hiện tại đang có của câu này: ${currentAnswerKey}` : ''}${figureInstruction}${issuesBlock}`;

      const response = await generateContentWithFallback(ai, {
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: image.mimeType,
                data: image.dataBase64,
              },
            },
            { text: promptText },
          ],
        },
        systemInstruction: WORD_PER_QUESTION_INSTRUCTION,
        thinkingLevel: ThinkingLevel.HIGH,
        responseMimeType: 'application/json',
        responseSchema: ANALYZED_QUESTION_SCHEMA,
      });

      const parsed = parseGeminiJson<{
        index: number;
        type: string;
        stem: string;
        options: string[];
        trueIndices: number[];
        shortAnswer: string;
      }>(response.text || '{}');

      res.json({ question: { ...parsed, index: idx } });
    } catch (err) {
      const extracted = extractGeminiError(err);
      logGeminiRouteError('[recreate-question-from-image]', extracted);
      res.status(extracted.status).json({ error: extracted.message, quotaExceeded: extracted.isQuota });
    }
  });

  // Helper: Interactions API call with automatic 429 / 503 fallback to gemini-3.5-flash-lite + brief retry
  const ALLOWED_ESSAY_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
  const ALLOWED_ESSAY_DOC_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

  async function createInteractionWithFallback(
    ai: GoogleGenAI,
    params: {
      input: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; mime_type: string; data: string }
        | { type: 'document'; mime_type: string; data: string }
      >;
      systemInstruction: string;
      thinkingLevel: 'low' | 'medium' | 'high';
      schema: Record<string, unknown>;
    },
  ): Promise<{ outputText: string; modelUsed: string }> {
    const now = Date.now();
    const skipPrimary = now < primaryModelCooldownUntil;

    if (!skipPrimary) {
      try {
        const interaction = await ai.interactions.create({
          model: 'gemini-4-hydrogen',
          input: params.input as never,
          system_instruction: params.systemInstruction,
          generation_config: { thinking_level: params.thinkingLevel },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: params.schema,
          },
          store: false,
        });
        return {
          outputText: (interaction.output_text ?? '').trim(),
          modelUsed: 'gemini-4-hydrogen',
        };
      } catch (err) {
        const { eligible, details } = isFallbackEligibleError(err);
        if (!eligible) {
          throw err;
        }
        const cooldownMs = details.isDailyQuota ? 30 * 60_000 : 90_000;
        primaryModelCooldownUntil = Date.now() + cooldownMs;
        console.warn(
          `[gemini-interactions] Primary model gemini-4-hydrogen fallback (${details.httpStatus ?? (details.apiStatus || 'transient')}) -> gemini-3.5-flash-lite.`,
        );
      }
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fallback = await ai.interactions.create({
          model: 'gemini-3.5-flash-lite',
          input: params.input as never,
          system_instruction: params.systemInstruction,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: params.schema,
          },
          store: false,
        });
        return {
          outputText: (fallback.output_text ?? '').trim(),
          modelUsed: 'gemini-3.5-flash-lite',
        };
      } catch (err) {
        const { eligible, details } = isFallbackEligibleError(err);
        if (attempt === 0 && eligible && !details.isDailyQuota) {
          await delayMs(1200);
          continue;
        }
        throw err;
      }
    }
    throw new Error('Không nhận được phản hồi từ dịch vụ AI.');
  }

  // 6. Essay Mode: Extract clean LaTeX/Vietnamese text from uploaded PDF / Image (Prompt or Answer Key)
  app.post('/api/essay-extract-document', async (req, res) => {
    try {
      const { role, fileName, files } = req.body as {
        role?: 'prompt' | 'answer';
        fileName?: string;
        files?: Array<{ mimeType?: string; dataBase64?: string }>;
      };

      if (!Array.isArray(files) || files.length === 0 || files.length > 4) {
        res.status(400).json({ error: 'Vui lòng gửi từ 1 đến 4 tệp ảnh hoặc PDF hợp lệ.' });
        return;
      }

      const contentBlocks: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; mime_type: string; data: string }
        | { type: 'document'; mime_type: string; data: string }
      > = [];

      for (const f of files) {
        const mime = String(f?.mimeType || '').trim().toLowerCase();
        const b64 = String(f?.dataBase64 || '').trim();
        if (!ALLOWED_ESSAY_DOC_MIMES.has(mime) || !b64 || b64.length > 18_000_000) {
          res.status(400).json({ error: 'Định dạng hoặc kích thước tệp không hợp lệ.' });
          return;
        }
        if (mime === 'application/pdf') {
          contentBlocks.push({ type: 'document', mime_type: 'application/pdf', data: b64 });
        } else {
          contentBlocks.push({ type: 'image', mime_type: mime, data: b64 });
        }
      }

      const isAnswer = role === 'answer';
      contentBlocks.push({
        type: 'text',
        text: isAnswer
          ? `Hãy đọc toàn bộ tệp ĐÁP ÁN / BIỂU ĐIỂM TỰ LUẬN "${fileName || 'dap-an'}" đính kèm và chuyển thành văn bản tiếng Việt chuẩn kèm công thức toán LaTeX ($...$ và $$...$$). Ghi rõ từng Câu/Ý, các bước biến đổi chính, kết quả cuối cùng và thang điểm từng phần nếu có trong tệp.`
          : `Hãy đọc toàn bộ tệp ĐỀ THI TỰ LUẬN "${fileName || 'de-thi'}" đính kèm và trích xuất trung thực 100% thành văn bản tiếng Việt kèm công thức toán LaTeX ($...$ và $$...$$), giữ nguyên từng Câu 1, Câu 2,... các ý a), b), c)... và tiêu đề kỳ thi nếu có.`,
      });

      const ai = createGeminiClient();
      const { outputText, modelUsed } = await createInteractionWithFallback(ai, {
        input: contentBlocks,
        systemInstruction:
          'Bạn là chuyên gia số hóa đề thi và đáp án Tự luận Toán học Việt Nam sang văn bản tiếng Việt chuẩn kèm LaTeX ($...$ cho công thức inline, $$...$$ cho công thức khối). Tuyệt đối trung thực dữ kiện, số liệu, dấu âm/dương và công thức.',
        thinkingLevel: 'medium',
        schema: {
          type: 'object',
          properties: {
            suggestedTitle: { type: 'string', description: 'Tên đề thi nếu đọc được ở tiêu đề, ngược lại chuỗi rỗng' },
            extractedText: { type: 'string', description: 'Nội dung đầy đủ bằng tiếng Việt và LaTeX ($...$)' },
          },
          required: ['suggestedTitle', 'extractedText'],
        },
      });

      const parsed = parseGeminiJson<{
        suggestedTitle?: string;
        extractedText?: string;
      }>(outputText || '{}');

      res.json({
        suggestedTitle: String(parsed.suggestedTitle || '').trim(),
        extractedText: String(parsed.extractedText || '').trim(),
        modelUsed,
      });
    } catch (err) {
      const extracted = extractGeminiError(err);
      logGeminiRouteError('[essay-extract-document]', extracted);
      res.status(extracted.status).json({ error: extracted.message, quotaExceeded: extracted.isQuota });
    }
  });

  // 7. Essay Mode: OCR Student Handwritten Photos & Standardize/Match Against Teacher Answer Key
  app.post('/api/essay-ocr-grade', async (req, res) => {
    try {
      const {
        examTitle,
        studentName,
        studentClass,
        promptText,
        promptImages,
        promptPdf,
        answerText,
        answerImages,
        studentImages,
      } = req.body as {
        examTitle?: string;
        studentName?: string;
        studentClass?: string;
        promptText?: string;
        promptImages?: Array<{ mimeType?: string; dataBase64?: string }>;
        promptPdf?: { mimeType?: string; dataBase64?: string };
        answerText?: string;
        answerImages?: Array<{ mimeType?: string; dataBase64?: string }>;
        studentImages?: Array<{ mimeType?: string; dataBase64?: string }>;
      };

      if (!Array.isArray(studentImages) || studentImages.length === 0 || studentImages.length > 6) {
        res.status(400).json({ error: 'Thiếu ảnh bài làm của học sinh để chuẩn hoá OCR.' });
        return;
      }

      const contentBlocks: Array<
        | { type: 'text'; text: string }
        | { type: 'image'; mime_type: string; data: string }
        | { type: 'document'; mime_type: string; data: string }
      > = [];

      const safePromptText = String(promptText || '').trim().slice(0, 60000);
      const safeAnswerText = String(answerText || '').trim().slice(0, 60000);

      contentBlocks.push({
        type: 'text',
        text: `BÀI THI TỰ LUẬN: "${String(examTitle || 'Đề tự luận').slice(0, 200)}"\nThí sinh: ${String(studentName || 'Học sinh').slice(0, 120)} · Lớp: ${String(studentClass || '').slice(0, 60)}`,
      });

      if (promptPdf?.dataBase64 && String(promptPdf.mimeType || '').toLowerCase() === 'application/pdf') {
        const pdfB64 = String(promptPdf.dataBase64).trim();
        if (pdfB64 && pdfB64.length <= 14_000_000) {
          contentBlocks.push({ type: 'text', text: '=== ĐỀ BÀI TỰ LUẬN GỐC (PDF) ===' });
          contentBlocks.push({ type: 'document', mime_type: 'application/pdf', data: pdfB64 });
        }
      }

      if (safePromptText) {
        contentBlocks.push({
          type: 'text',
          text: `=== ĐỀ BÀI (VĂN BẢN) ===\n${safePromptText}`,
        });
      }

      if (Array.isArray(promptImages)) {
        for (let i = 0; i < Math.min(4, promptImages.length); i++) {
          const img = promptImages[i];
          const mime = String(img?.mimeType || '').trim().toLowerCase();
          const b64 = String(img?.dataBase64 || '').trim();
          if (ALLOWED_ESSAY_IMAGE_MIMES.has(mime) && b64 && b64.length <= 2_000_000) {
            contentBlocks.push({ type: 'text', text: `[Ảnh Đề bài - Trang ${i + 1}]` });
            contentBlocks.push({ type: 'image', mime_type: mime, data: b64 });
          }
        }
      }

      if (safeAnswerText) {
        contentBlocks.push({
          type: 'text',
          text: `=== ĐÁP ÁN & BIỂU ĐIỂM CHUẨN CỦA GIÁO VIÊN ===\n${safeAnswerText}`,
        });
      }

      if (Array.isArray(answerImages)) {
        for (let i = 0; i < Math.min(4, answerImages.length); i++) {
          const img = answerImages[i];
          const mime = String(img?.mimeType || '').trim().toLowerCase();
          const b64 = String(img?.dataBase64 || '').trim();
          if (ALLOWED_ESSAY_IMAGE_MIMES.has(mime) && b64 && b64.length <= 2_000_000) {
            contentBlocks.push({ type: 'text', text: `[Ảnh Đáp án chuẩn của giáo viên - Trang ${i + 1}]` });
            contentBlocks.push({ type: 'image', mime_type: mime, data: b64 });
          }
        }
      }

      for (let i = 0; i < studentImages.length; i++) {
        const img = studentImages[i];
        const mime = String(img?.mimeType || '').trim().toLowerCase();
        const b64 = String(img?.dataBase64 || '').trim();
        if (!ALLOWED_ESSAY_IMAGE_MIMES.has(mime) || !b64 || b64.length > 2_500_000) {
          res.status(400).json({ error: `Ảnh bài làm trang ${i + 1} không hợp lệ.` });
          return;
        }
        contentBlocks.push({ type: 'text', text: `[ẢNH CHỤP BÀI LÀM VIẾT TAY CỦA HỌC SINH - TRANG ${i + 1}]` });
        contentBlocks.push({ type: 'image', mime_type: mime, data: b64 });
      }

      contentBlocks.push({
        type: 'text',
        text: `NHIỆM VỤ CHUẨN HOÁ OCR THEO ĐÁP ÁN:
1. Đọc chữ viết tay & công thức toán trên các trang ảnh chụp bài làm của học sinh, trình bày lại sạch sẽ thành văn bản tiếng Việt kết hợp LaTeX ($...$ và $$...$$) trong "standardizedLatex".
2. Chuẩn hoá cấu trúc từng Câu / Ý của học sinh khớp với thứ tự Câu / Ý trong Đáp án của giáo viên; những chỗ viết tay mờ/khó đọc hãy ghi rõ [chưa rõ], tuyệt đối không tự bịa thêm bước giải mà học sinh không viết.
3. Đối chiếu từng bước làm bài của học sinh với Đáp án chuẩn của giáo viên, lập bảng đánh giá "questionChecks" và gợi ý thang điểm tổng trên thang 10 ("suggestedTotalScore").`,
      });

      const ai = createGeminiClient();
      const { outputText, modelUsed } = await createInteractionWithFallback(ai, {
        input: contentBlocks,
        systemInstruction: `Bạn là trợ lý chấm bài và chuẩn hoá OCR bài thi Tự luận Toán học Việt Nam cho giáo viên.
QUY TẮC:
- Chuyển chính xác chữ viết tay và biểu thức toán (phân số \\dfrac, căn \\sqrt, tích phân, phương trình, hệ phương trình, hình học) sang LaTeX bọc $...$ hoặc $$...$$ cân bằng ngoặc 100%.
- Luôn đối chiếu trung thực từng bước với Đáp án chuẩn giáo viên cung cấp. Chỉ chấm đúng cho các bước thực sự xuất hiện trên ảnh chụp của học sinh; chỉ rõ lỗi sai dấu, sai công thức hoặc thiếu điều kiện nếu có.
- Tổng suggestedTotalScore nằm trong khoảng 0 đến 10 (làm tròn 0.25 hoặc 0.5).`,
        thinkingLevel: 'high',
        schema: {
          type: 'object',
          properties: {
            standardizedLatex: {
              type: 'string',
              description: 'Toàn bộ bài làm viết tay của học sinh sau khi OCR và chuẩn hoá theo từng câu bằng tiếng Việt + LaTeX',
            },
            matchedSummary: {
              type: 'string',
              description: 'Nhận xét tổng quát ngắn gọn đối chiếu bài làm với đáp án chuẩn',
            },
            suggestedTotalScore: {
              type: 'number',
              description: 'Điểm gợi ý trên thang 10 (0 đến 10)',
            },
            questionChecks: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  questionLabel: { type: 'string', description: 'Nhãn câu/ý, ví dụ Câu 1a' },
                  recognizedWork: { type: 'string', description: 'Nội dung OCR nhận diện được từ bài học sinh (LaTeX)' },
                  expectedKey: { type: 'string', description: 'Ý chính hoặc đáp số từ đáp án chuẩn giáo viên (LaTeX)' },
                  status: {
                    type: 'string',
                    description: 'Một trong 4 giá trị: correct, partial, wrong, missing',
                  },
                  suggestedScore: { type: 'number', description: 'Điểm gợi ý cho câu/ý này' },
                  maxScore: { type: 'number', description: 'Điểm tối đa của câu/ý theo biểu điểm' },
                  comment: { type: 'string', description: 'Nhận xét đối chiếu cụ thể theo đáp án' },
                },
                required: [
                  'questionLabel',
                  'recognizedWork',
                  'expectedKey',
                  'status',
                  'suggestedScore',
                  'maxScore',
                  'comment',
                ],
              },
            },
          },
          required: ['standardizedLatex', 'matchedSummary', 'suggestedTotalScore', 'questionChecks'],
        },
      });

      const parsed = parseGeminiJson<{
        standardizedLatex?: string;
        matchedSummary?: string;
        suggestedTotalScore?: number;
        questionChecks?: Array<{
          questionLabel?: string;
          recognizedWork?: string;
          expectedKey?: string;
          status?: string;
          suggestedScore?: number;
          maxScore?: number;
          comment?: string;
        }>;
      }>(outputText || '{}');

      const clampScore10 = (v: unknown) => {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) return 0;
        return Math.min(10, Math.round(n * 100) / 100);
      };

      const normalizedChecks = Array.isArray(parsed.questionChecks)
        ? parsed.questionChecks.slice(0, 30).map((item) => {
            const st = String(item.status || '').trim();
            const safeStatus =
              st === 'correct' || st === 'partial' || st === 'wrong' || st === 'missing'
                ? st
                : 'partial';
            const maxScore = Math.max(0, Math.min(10, Number(item.maxScore) || 0));
            const suggestedScore = Math.max(
              0,
              Math.min(maxScore > 0 ? maxScore : 10, Number(item.suggestedScore) || 0),
            );
            return {
              questionLabel: String(item.questionLabel || 'Câu').slice(0, 80),
              recognizedWork: String(item.recognizedWork || '').slice(0, 12000),
              expectedKey: String(item.expectedKey || '').slice(0, 12000),
              status: safeStatus,
              suggestedScore: Math.round(suggestedScore * 100) / 100,
              maxScore: Math.round(maxScore * 100) / 100,
              comment: String(item.comment || '').slice(0, 600),
            };
          })
        : [];

      res.json({
        report: {
          standardizedLatex: String(parsed.standardizedLatex || '').slice(0, 60000),
          matchedSummary: String(parsed.matchedSummary || '').slice(0, 2000),
          suggestedTotalScore: clampScore10(parsed.suggestedTotalScore),
          questionChecks: normalizedChecks,
          gradedAtMs: Date.now(),
          modelUsed,
        },
      });
    } catch (err) {
      const extracted = extractGeminiError(err);
      logGeminiRouteError('[essay-ocr-grade]', extracted);
      res.status(extracted.status).json({ error: extracted.message, quotaExceeded: extracted.isQuota });
    }
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint không tồn tại.' });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });

    // When HMR/WS is disabled, Vite 8's /@vite/client still creates a WebSocket transport
    // and connects unconditionally, causing "WebSocket closed without opened." errors.
    // Replacing the WebSocket transport with a synchronous no-op transport keeps the client
    // in a connected state (so plugins like vite-plugin-pwa calling import.meta.hot.send()
    // never throw SendBeforeConnectError) while opening zero WebSockets.
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) return next();
        const patchedCode = result.code.replace(
          /const transport = normalizeModuleRunnerTransport\(\(\(\) => \{[\s\S]*?\}\)\(\)\);/,
          'const transport = normalizeModuleRunnerTransport({ connect() {}, disconnect() {}, send() {} });',
        );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patchedCode);
      } catch (err) {
        next(err);
      }
    });

    app.get('/scanner', (_req, res) => {
      res.redirect(302, '/scanner/');
    });

    app.get('/scanner/', async (req, res, next) => {
      try {
        const scannerHtmlPath = path.resolve(__dirname, 'scanner/index.html');
        const rawHtml = fs.readFileSync(scannerHtmlPath, 'utf-8');
        const html = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(html);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/scanner', (_req, res) => {
      res.redirect(302, '/scanner/');
    });
    app.get('/scanner/', (_req, res) => {
      res.sendFile(path.join(distDir, 'scanner/index.html'));
    });
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
