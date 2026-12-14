import type { QuestionType, WordImportContext, WordRawQuestion } from '../types/exam';
import {
  CHOICE_LETTERS,
  checkSyntaxBalance,
  parseLatexExam,
  parsePlainTextExam,
  stripTrailingOptionPunctuation,
} from './mathParser';
import { convertBbtTabularsToTkzTab } from './bbtTableConverter';
import { normalizeMathTextForExTest } from './exTestConverter';
import { restoreImgIdPlaceholders } from './docxParser';

export interface AnalyzedWordQuestion {
  index: number;
  type: QuestionType;
  stem: string;
  options: string[];
  trueIndices: number[];
  shortAnswer: string;
}

export interface WordPipelineProgress {
  step: 1 | 2 | 3 | 4;
  label: string;
  done?: number;
  total?: number;
}

const EXPLICIT_FIGURE_REFERENCE_RX =
  /(?:như\s+hình(?:\s+vẽ)?(?:\s+(?:bên|dưới|trên|sau))?|hình\s+(?:vẽ\s+)?(?:bên|dưới\s+đây|trên|sau)|đồ\s+thị\s+(?:như\s+hình|hình\s+bên|bên\s+dưới|dưới\s+đây|sau)|bảng\s+(?:biến\s+thiên|xét\s+dấu)\s+(?:như\s+sau|sau|dưới\s+đây|bên\s+dưới|hình\s+bên)|bảng\s+(?:số\s+liệu|thống\s+kê|tần\s+số|giá\s+trị)\s+(?:như\s+sau|sau|dưới\s+đây|bên)|biểu\s+đồ\s+(?:bên|dưới\s+đây|sau|như\s+hình|cột\s+bên|tròn\s+bên))/i;

const GARBLED_FONT_RX = /[\uF000-\uF8FF\uFFFD]/;

export function hasVisualFigure(text: string): boolean {
  return (
    /\\hinh\{/.test(text) ||
    /\[\[IMG_\d+\]\]/.test(text) ||
    /\\begin\{tikzpicture\}/.test(text) ||
    /\\dothi\{/.test(text) ||
    /\\bieudo\{/.test(text) ||
    /\\begin\{tabular\}/.test(text)
  );
}

export function promptExplicitlyReferencesFigure(stem: string): boolean {
  return EXPLICIT_FIGURE_REFERENCE_RX.test(stem.normalize('NFC'));
}

export function hasGarbledMathFont(text: string): boolean {
  return GARBLED_FONT_RX.test(text);
}

function normalizeQuestionType(raw: string | undefined, fallback: QuestionType | 'auto'): QuestionType {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'mc' || clean === 'tf' || clean === 'sa' || clean === 'tl') return clean;
  if (fallback === 'mc' || fallback === 'tf' || fallback === 'sa' || fallback === 'tl') {
    return fallback;
  }
  return 'mc';
}

function parseDataUrlParts(dataUrl: string): { mimeType: string; dataBase64: string } | null {
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  // Gemini inlineData supports standard raster MIME types (skip svg)
  const mime = m[1].toLowerCase();
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime)) {
    return null;
  }
  return { mimeType: mime, dataBase64: m[2] };
}

function applyEmbeddedAnswerKey(
  q: AnalyzedWordQuestion,
  embeddedKey: string | undefined,
): AnalyzedWordQuestion {
  if (!embeddedKey) return q;
  const key = embeddedKey.trim();
  if (!key) return q;

  if (q.type === 'mc' && q.trueIndices.length === 0 && /^[A-D]$/i.test(key)) {
    const idx = CHOICE_LETTERS.indexOf(key.toUpperCase());
    if (idx >= 0) return { ...q, trueIndices: [idx] };
  }
  if (q.type === 'tf' && q.trueIndices.length === 0 && /^[DSĐ]{4}$/i.test(key)) {
    const norm = key.toUpperCase().replace(/Đ/g, 'D');
    const indices: number[] = [];
    for (let i = 0; i < 4; i++) {
      if (norm[i] === 'D') indices.push(i);
    }
    return { ...q, trueIndices: indices };
  }
  if (q.type === 'sa' && !q.shortAnswer.trim()) {
    return { ...q, shortAnswer: key };
  }
  return q;
}

/**
 * Evaluates completeness of a single analyzed question BEFORE publishing.
 * Returns a list of concrete Vietnamese defect descriptions; empty array = complete & valid.
 */
export function evaluateAnalyzedQuestionCompleteness(
  q: AnalyzedWordQuestion,
  rawQ?: WordRawQuestion,
): string[] {
  const defects: string[] = [];

  const textOnlyStem = q.stem
    .replace(/\[\[IMG_\d+\]\]/g, '')
    .replace(/\\hinh\{[^}]*\}/g, '')
    .replace(/\\begin\{(?:tikzpicture|tabular)\}[\s\S]*?\\end\{(?:tikzpicture|tabular)\}/g, '')
    .trim();

  if (textOnlyStem.length < 4) {
    defects.push('Câu dẫn bị trống hoặc thiếu nội dung đề bài.');
  }

  const stemBal = checkSyntaxBalance(q.stem);
  if (stemBal.braceError) defects.push(`Lỗi ngoặc nhọn ở câu dẫn: ${stemBal.braceError}`);
  if (stemBal.mathError) defects.push(`Lỗi công thức $...$ ở câu dẫn: ${stemBal.mathError}`);

  if (hasGarbledMathFont(q.stem)) {
    defects.push('Câu dẫn còn ký tự lỗi font toán học chưa chuẩn hóa.');
  }

  if (q.type === 'mc' || q.type === 'tf') {
    if (q.options.length !== 4) {
      defects.push(`Chưa tách đủ 4 phương án (hiện có ${q.options.length}/4).`);
    }
    q.options.forEach((opt, k) => {
      const lbl = q.type === 'tf' ? `${'abcd'[k]})` : `${CHOICE_LETTERS[k]}.`;
      if (!opt.trim()) {
        defects.push(`Phương án ${lbl} bị trống.`);
      } else {
        const ob = checkSyntaxBalance(opt);
        if (ob.braceError) defects.push(`Lỗi ngoặc nhọn ở phương án ${lbl}.`);
        if (ob.mathError) defects.push(`Lỗi công thức $...$ ở phương án ${lbl}.`);
        if (hasGarbledMathFont(opt)) defects.push(`Phương án ${lbl} còn ký tự lỗi font.`);
      }
    });
  } else {
    // Check if options accidentally leaked into stem for sa/tl
    const hasMergedMc =
      /(?:^|\s)A\s*[.)]\s+\S+[\s\S]*?(?:^|\s)B\s*[.)]\s+\S+[\s\S]*?(?:^|\s)C\s*[.)]\s+\S+/.test(
        q.stem,
      );
    const hasMergedTf =
      /(?:^|\n)\s*a\)\s+\S+[\s\S]*?(?:^|\n)\s*b\)\s+\S+[\s\S]*?(?:^|\n)\s*c\)\s+\S+/.test(q.stem);
    if (hasMergedMc || hasMergedTf) {
      defects.push('Câu dẫn vẫn còn dính các phương án A/B/C/D hoặc a/b/c/d chưa tách riêng.');
    }
  }

  // Check figure preservation against raw Word question
  const combinedText = `${q.stem}\n${q.options.join('\n')}`;
  if (rawQ && rawQ.imageIds.length > 0) {
    const hasTkzTab = /\\tkzTabInit/.test(combinedText);
    const missingImgs = rawQ.imageIds.filter(
      (id) => !combinedText.includes(`[[${id}]]`) && !combinedText.includes('\\hinh{'),
    );
    if (missingImgs.length > 0 && !(hasTkzTab && rawQ.imageIds.length === 1)) {
      defects.push(`Bị sót hình ảnh nhúng từ file Word gốc (${missingImgs.join(', ')}).`);
    }
  }

  // Check explicit reference to figure/BBT/table when no visual element is present
  if (promptExplicitlyReferencesFigure(q.stem) && !hasVisualFigure(combinedText)) {
    defects.push('Câu dẫn có nhắc tới hình vẽ / đồ thị / bảng nhưng chưa có hình hoặc bảng kèm theo.');
  }

  return defects;
}

/**
 * Fast local deterministic analyzer for a single isolated WordRawQuestion.
 * Used as a guaranteed fallback if server AI is unavailable or drops a question.
 */
export function fallbackAnalyzeSingleWordQuestion(rawQ: WordRawQuestion): AnalyzedWordQuestion {
  const sectionPrefix =
    rawQ.sectionType === 'mc'
      ? 'PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn\n'
      : rawQ.sectionType === 'tf'
        ? 'PHẦN II. Câu trắc nghiệm đúng sai\n'
        : rawQ.sectionType === 'sa'
          ? 'PHẦN III. Câu trắc nghiệm trả lời ngắn\n'
          : '';

  const parsed = parsePlainTextExam(`${sectionPrefix}${rawQ.rawText}`);
  const first = parseLatexExam(parsed.latex)[0];

  if (!first) {
    const cleanedStem = rawQ.rawText.replace(/^(?:Câu|Bài|Question|Problem)\s*\d+\s*[.:)\-–]?\s*/i, '').trim();
    return applyEmbeddedAnswerKey(
      {
        index: rawQ.index,
        type: normalizeQuestionType(rawQ.sectionType, 'sa'),
        stem: normalizeMathTextForExTest(convertBbtTabularsToTkzTab(cleanedStem)),
        options: [],
        trueIndices: [],
        shortAnswer: '',
      },
      rawQ.embeddedAnswerKey,
    );
  }

  const normalizedType = normalizeQuestionType(
    first.type,
    rawQ.sectionType === 'auto' ? first.type : rawQ.sectionType,
  );
  const options =
    normalizedType === 'mc' || normalizedType === 'tf'
      ? [0, 1, 2, 3].map((k) =>
          stripTrailingOptionPunctuation(normalizeMathTextForExTest(first.o[k] ?? '')),
        )
      : [];

  return applyEmbeddedAnswerKey(
    {
      index: rawQ.index,
      type: normalizedType,
      stem: normalizeMathTextForExTest(convertBbtTabularsToTkzTab(first.t)).trim(),
      options,
      trueIndices: (first.trueIndices || []).filter((i) => i >= 0 && i <= 3),
      shortAnswer: normalizedType === 'sa' ? (first.a || '').trim() : '',
    },
    rawQ.embeddedAnswerKey,
  );
}

/**
 * Guarantees lossless preservation of every image belonging to rawQ, restores [[IMG_k]] -> \hinh{...},
 * converts any remaining BBT tabular -> tkz-tab, cleans option punctuation, and applies embedded answer keys.
 */
export function finalizeAnalyzedQuestion(
  rawItem: Partial<AnalyzedWordQuestion>,
  rawQ: WordRawQuestion | undefined,
  imagesById: Record<string, string>,
): AnalyzedWordQuestion {
  const type = normalizeQuestionType(rawItem.type, rawQ?.sectionType ?? 'mc');
  let stem = convertBbtTabularsToTkzTab(normalizeMathTextForExTest(String(rawItem.stem ?? ''))).trim();

  // Strip accidental leading "Câu 1." if model kept it
  stem = stem.replace(/^(?:Câu|Bài|Question)\s*\d{1,3}\s*[.:)\-–]\s*/i, '').trim();

  const rawOptions = Array.isArray(rawItem.options) ? rawItem.options : [];
  let options: string[] = [];
  if (type === 'mc' || type === 'tf') {
    options = [0, 1, 2, 3].map((k) => {
      const rawOpt = String(rawOptions[k] ?? '').trim();
      const withoutLabel =
        type === 'mc'
          ? rawOpt.replace(/^(?:\\True\s*)?[A-D]\s*[.)]\s*/, '')
          : rawOpt.replace(/^(?:\\True\s*)?[a-d]\s*[).]\s*/, '');
      return stripTrailingOptionPunctuation(normalizeMathTextForExTest(withoutLabel));
    });
  }

  // Guarantee ZERO dropped images from Word: if an IMG_k from rawQ wasn't placed anywhere and wasn't converted to tkz-tab, re-attach to stem!
  if (rawQ && rawQ.imageIds.length > 0) {
    const combined = `${stem}\n${options.join('\n')}`;
    const hasTkzTab = /\\tkzTabInit/.test(combined);
    for (const imgId of rawQ.imageIds) {
      const token = `[[${imgId}]]`;
      if (!combined.includes(token) && !(hasTkzTab && rawQ.imageIds.length === 1)) {
        stem = `${stem}\n${token}`.trim();
      }
    }
  }

  // Restore [[IMG_k]] -> \hinh{data:image/...}
  stem = restoreImgIdPlaceholders(stem, imagesById);
  options = options.map((opt) => restoreImgIdPlaceholders(opt, imagesById));

  const trueIndices = Array.isArray(rawItem.trueIndices)
    ? Array.from(
        new Set(
          rawItem.trueIndices
            .map((n) => Number(n))
            .filter((n) => Number.isInteger(n) && n >= 0 && n <= 3),
        ),
      ).sort((a, b) => a - b)
    : [];

  const shortAnswer = type === 'sa' ? String(rawItem.shortAnswer ?? '').trim() : '';

  const finalized: AnalyzedWordQuestion = {
    index: rawQ ? rawQ.index : Number(rawItem.index ?? 0),
    type,
    stem,
    options,
    trueIndices: type === 'mc' ? trueIndices.slice(0, 1) : type === 'tf' ? trueIndices : [],
    shortAnswer,
  };

  return applyEmbeddedAnswerKey(finalized, rawQ?.embeddedAnswerKey);
}

/**
 * Formats one AnalyzedWordQuestion into a clean `ex_test` `\begin{ex}...\end{ex}` block.
 */
export function buildExTestBlockFromAnalyzed(
  q: AnalyzedWordQuestion,
  sectionLocalNum?: number,
): string {
  const headerComment = sectionLocalNum ? `% Câu ${sectionLocalNum}\n` : '';
  if (q.type === 'mc') {
    const opts = [0, 1, 2, 3].map((k) => {
      const isTrue = q.trueIndices.includes(k);
      return `{${isTrue ? '\\True ' : ''}${q.options[k] ?? ''}}`;
    });
    return `${headerComment}\\begin{ex}\n${q.stem}\n\\choice\n${opts.join('\n')}\n\\end{ex}`;
  }
  if (q.type === 'tf') {
    const opts = [0, 1, 2, 3].map((k) => {
      const isTrue = q.trueIndices.includes(k);
      return `{${isTrue ? '\\True ' : ''}${q.options[k] ?? ''}}`;
    });
    return `${headerComment}\\begin{ex}\n${q.stem}\n\\choiceTF\n${opts.join('\n')}\n\\end{ex}`;
  }
  if (q.type === 'sa') {
    return `${headerComment}\\begin{ex}\n${q.stem}\n\\shortans{${q.shortAnswer}}\n\\end{ex}`;
  }
  return `${headerComment}\\begin{ex}\n${q.stem}\n\\end{ex}`;
}

export function assembleExTestDocumentFromAnalyzed(items: AnalyzedWordQuestion[]): string {
  const out: string[] = [];
  let lastType: QuestionType | null = null;
  let localNum = 0;

  const sectionHeaderFor = (type: QuestionType): string => {
    if (type === 'mc') return '% ===== PHẦN I. CÂU TRẮC NGHIỆM NHIỀU PHƯƠNG ÁN LỰA CHỌN =====';
    if (type === 'tf') return '% ===== PHẦN II. CÂU TRẮC NGHIỆM ĐÚNG SAI =====';
    if (type === 'sa') return '% ===== PHẦN III. CÂU TRẮC NGHIỆM TRẢ LỜI NGẮN =====';
    return '% ===== PHẦN TỰ LUẬN =====';
  };

  for (const q of items) {
    if (q.type !== lastType) {
      if (out.length > 0) out.push('');
      out.push(sectionHeaderFor(q.type));
      lastType = q.type;
      localNum = 0;
    }
    localNum++;
    out.push(buildExTestBlockFromAnalyzed(q, localNum));
  }

  return out.join('\n\n').trim();
}

async function callBatchAnalyzeEndpoint(
  batch: WordRawQuestion[],
  fileName: string,
): Promise<{
  available: boolean;
  quotaExceeded?: boolean;
  items: Partial<AnalyzedWordQuestion>[];
}> {
  let res: Response;
  try {
    res = await fetch('/api/analyze-word-questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName,
        questions: batch.map((q) => ({
          index: q.index,
          sourceNumber: q.sourceNumber,
          sectionType: q.sectionType,
          sectionLabel: q.sectionLabel,
          rawText: q.rawText,
          imageIds: q.imageIds,
          embeddedAnswerKey: q.embeddedAnswerKey,
        })),
      }),
    });
  } catch {
    return { available: false, items: [] };
  }

  if (res.status === 404) {
    return { available: false, items: [] };
  }

  const data = (await res.json().catch(() => ({}))) as {
    questions?: Partial<AnalyzedWordQuestion>[];
    error?: string;
    quotaExceeded?: boolean;
  };

  if (res.status === 429 || data.quotaExceeded) {
    return { available: false, quotaExceeded: true, items: [] };
  }

  if (!res.ok) {
    throw new Error(data.error || `Lỗi phân tích câu hỏi từ máy chủ (${res.status}).`);
  }

  return {
    available: true,
    items: Array.isArray(data.questions) ? data.questions : [],
  };
}

export async function callRescanSingleQuestionEndpoint(
  rawQ: WordRawQuestion,
  imagesById: Record<string, string>,
  currentIssues: string[],
): Promise<{
  available: boolean;
  quotaExceeded?: boolean;
  item?: Partial<AnalyzedWordQuestion>;
}> {
  const attachedImages: Array<{ id: string; mimeType: string; dataBase64: string }> = [];
  for (const id of rawQ.imageIds) {
    const dataUrl = imagesById[id];
    if (!dataUrl) continue;
    const parts = parseDataUrlParts(dataUrl);
    if (parts) {
      attachedImages.push({ id, ...parts });
    }
  }

  let res: Response;
  try {
    res = await fetch('/api/rescan-word-question', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: {
          index: rawQ.index,
          sourceNumber: rawQ.sourceNumber,
          sectionType: rawQ.sectionType,
          sectionLabel: rawQ.sectionLabel,
          rawText: rawQ.rawText,
          imageIds: rawQ.imageIds,
          embeddedAnswerKey: rawQ.embeddedAnswerKey,
        },
        currentIssues,
        attachedImages,
      }),
    });
  } catch {
    return { available: false };
  }

  if (res.status === 404) {
    return { available: false };
  }

  const data = (await res.json().catch(() => ({}))) as {
    question?: Partial<AnalyzedWordQuestion>;
    error?: string;
    quotaExceeded?: boolean;
  };

  if (res.status === 429 || data.quotaExceeded) {
    return { available: false, quotaExceeded: true };
  }

  if (!res.ok) {
    throw new Error(data.error || `Không thể quét lại câu ${rawQ.index + 1} (${res.status}).`);
  }

  return { available: true, item: data.question };
}

/**
 * Full 4-Step Word Pipeline:
 *  1. Receive pre-split individual WordRawQuestion blocks.
 *  2. Analyze isolated questions (stem, options, figures, BBT) in quota-efficient batches (up to 25 questions/request, stopping cleanly on 429).
 *  3. Audit completeness of EVERY question (stem, 4 options, syntax balance, images/figures).
 *  4. Automatically deep re-scan incomplete questions (with images attached) when quota allows.
 */
export async function runPerQuestionWordPipeline(
  rawQuestions: WordRawQuestion[],
  imagesById: Record<string, string>,
  fileName: string,
  onProgress?: (p: WordPipelineProgress) => void,
): Promise<{
  latex: string;
  analyzed: AnalyzedWordQuestion[];
  autoRescannedCount: number;
  remainingIncompleteCount: number;
  usedServerAi: boolean;
  notes: string[];
}> {
  const total = rawQuestions.length;
  const results = new Array<AnalyzedWordQuestion>(total);
  const rawDraftResults = new Array<Partial<AnalyzedWordQuestion> | null>(total).fill(null);
  let serverAvailable = true;
  let quotaHit = false;
  let usedServerAi = false;

  // Step 2: Pack up to 25 isolated questions per single API call (sequential) to conserve Free-Tier quota
  const BATCH_SIZE = 25;
  const batches: WordRawQuestion[][] = [];
  for (let i = 0; i < total; i += BATCH_SIZE) {
    batches.push(rawQuestions.slice(i, i + BATCH_SIZE));
  }

  let completedCount = 0;
  onProgress?.({
    step: 2,
    label: `Bước 2/4: Phân tích từng câu dẫn, phương án & hình vẽ (0/${total} câu)...`,
    done: 0,
    total,
  });

  for (const batch of batches) {
    if (serverAvailable && !quotaHit) {
      try {
        const resp = await callBatchAnalyzeEndpoint(batch, fileName);
        if (resp.quotaExceeded) {
          quotaHit = true;
          serverAvailable = false;
        } else if (!resp.available) {
          serverAvailable = false;
        } else {
          usedServerAi = true;
          const byIdx = new Map<number, Partial<AnalyzedWordQuestion>>();
          for (const item of resp.items) {
            if (typeof item.index === 'number') {
              byIdx.set(item.index, item);
            }
          }
          for (const rawQ of batch) {
            rawDraftResults[rawQ.index] = byIdx.get(rawQ.index) ?? null;
          }
        }
      } catch {
        // Fall back to deterministic per-question parser for this batch so nothing is lost
      }
    }
    completedCount += batch.length;
    onProgress?.({
      step: 2,
      label: `Bước 2/4: Phân tích từng câu dẫn, phương án & hình vẽ (${Math.min(completedCount, total)}/${total} câu)...`,
      done: Math.min(completedCount, total),
      total,
    });
  }

  // Finalize initial pass (keeping [[IMG_k]] first for completeness check)
  const intermediate = rawQuestions.map((rawQ, idx) => {
    const aiItem = rawDraftResults[idx];
    if (aiItem) {
      return finalizeAnalyzedQuestion(aiItem, rawQ, {});
    }
    return fallbackAnalyzeSingleWordQuestion(rawQ);
  });

  // Step 3: Per-question completeness audit
  onProgress?.({
    step: 3,
    label: `Bước 3/4: Đang rà soát độ đầy đủ nội dung toàn bộ ${total} câu...`,
    done: total,
    total,
  });

  const incompleteIndices: Array<{ idx: number; defects: string[] }> = [];
  for (let i = 0; i < total; i++) {
    const defects = evaluateAnalyzedQuestionCompleteness(intermediate[i], rawQuestions[i]);
    if (defects.length > 0) {
      incompleteIndices.push({ idx: i, defects });
    }
  }

  // Step 4: Automatically deep re-scan up to 3 incomplete questions (preserving quota; teacher can rescan/paste image on any remaining ones)
  let autoRescannedCount = 0;
  if (serverAvailable && !quotaHit && incompleteIndices.length > 0) {
    const toRescan = incompleteIndices.slice(0, 3);
    for (let k = 0; k < toRescan.length; k++) {
      if (quotaHit) break;
      const { idx, defects } = toRescan[k];
      const rawQ = rawQuestions[idx];
      onProgress?.({
        step: 4,
        label: `Bước 4/4: Quét lại tự động Câu ${idx + 1} chưa đầy đủ (${k + 1}/${toRescan.length})...`,
        done: k + 1,
        total: toRescan.length,
      });

      try {
        const rescanResp = await callRescanSingleQuestionEndpoint(rawQ, imagesById, defects);
        if (rescanResp.quotaExceeded) {
          quotaHit = true;
          break;
        }
        if (rescanResp.available && rescanResp.item) {
          const candidate = finalizeAnalyzedQuestion(rescanResp.item, rawQ, {});
          const newDefects = evaluateAnalyzedQuestionCompleteness(candidate, rawQ);
          if (newDefects.length <= defects.length) {
            intermediate[idx] = candidate;
            autoRescannedCount++;
          }
        }
      } catch {
        // Keep current version and let teacher use manual rescan / paste-image recreate
      }
    }
  }

  // Final lossless restoration of [[IMG_k]] -> \hinh{data:image/...}
  let remainingIncompleteCount = 0;
  for (let i = 0; i < total; i++) {
    const finalItem = finalizeAnalyzedQuestion(intermediate[i], rawQuestions[i], imagesById);
    results[i] = finalItem;
    if (evaluateAnalyzedQuestionCompleteness(finalItem, rawQuestions[i]).length > 0) {
      remainingIncompleteCount++;
    }
  }

  const latex = assembleExTestDocumentFromAnalyzed(results);
  const notes: string[] = [];
  if (quotaHit && !usedServerAi) {
    notes.push(
      `Hạn mức AI miễn phí trong ngày tạm hết — hệ thống đã tự động phân tích cục bộ độc lập từng câu (${total}/${total} câu) giữ nguyên công thức Word Equation, ảnh và bảng biến thiên.`,
    );
  } else {
    notes.push(
      usedServerAi
        ? `Bước 2: Đã phân tích độc lập từng câu (${total}/${total} câu) tách riêng câu dẫn, phương án, hình vẽ và bảng biến thiên.`
        : `Bước 2: Đã phân tích cục bộ từng câu (${total}/${total} câu) tách riêng câu dẫn, phương án và hình vẽ.`,
    );
  }
  if (autoRescannedCount > 0) {
    notes.push(
      `Bước 3–4: Tự động phát hiện và quét lại chuyên sâu ${autoRescannedCount} câu chưa đầy đủ nội dung.`,
    );
  }
  if (remainingIncompleteCount > 0) {
    notes.push(
      `Còn ${remainingIncompleteCount} câu cần giáo viên rà soát — có thể bấm "Quét lại câu" hoặc "Dán ảnh tạo lại" tại mục Kiểm duyệt đề.`,
    );
  } else {
    notes.push(`Rà soát đầy đủ nội dung: ${total}/${total} câu đã có đủ câu dẫn, phương án và hình vẽ.`);
  }

  return {
    latex,
    analyzed: results,
    autoRescannedCount,
    remainingIncompleteCount,
    usedServerAi,
    notes,
  };
}

/**
 * Replaces ONLY the `targetIndex`-th `\begin{ex|bt|vd}...\end{...}` block in `currentLatex`
 * with a newly rescanned `ex_test` block (leaving every other question 100% untouched).
 */
function replaceNthQuestionBlock(
  currentLatex: string,
  targetIndex: number,
  replacementBlock: string,
): string {
  const envRegex = /\\begin\{\s*(ex|bt|vd)\s*\}([\s\S]*?)\\end\{\s*\1\s*\}/gi;
  let seen = 0;
  let replaced = false;
  const updated = currentLatex.replace(envRegex, (full) => {
    if (seen === targetIndex) {
      seen++;
      replaced = true;
      return replacementBlock;
    }
    seen++;
    return full;
  });
  return replaced ? updated : currentLatex;
}

/**
 * Manual single-question re-scan triggered from ExamAuditTab ("Quét lại câu này").
 * Works BOTH for Word-imported questions (using their original isolated Word rawText + embedded images)
 * AND for any existing LaTeX question (masking its inline images temporarily so AI can inspect them too!).
 */
export async function rescanSingleQuestionInExam(
  currentLatex: string,
  questionIndex: number,
  currentIssues: string[],
  wordContext?: WordImportContext | null,
): Promise<{
  latex: string;
  rescannedQuestion: AnalyzedWordQuestion;
  remainingDefects: string[];
}> {
  const parsedList = parseLatexExam(currentLatex);
  const currentQ = parsedList[questionIndex];
  if (!currentQ) {
    throw new Error(`Không tìm thấy Câu ${questionIndex + 1} trong nội dung đề hiện tại.`);
  }

  const wordRaw = wordContext?.questions[questionIndex];
  let rawQToScan: WordRawQuestion;
  let imagesMap: Record<string, string>;

  if (wordRaw && wordContext) {
    rawQToScan = wordRaw;
    imagesMap = wordContext.imagesById;
  } else {
    // Build an isolated raw block from the current LaTeX question (temporarily masking \hinh{data:image/...})
    const localImgs: Record<string, string> = {};
    const imageIds: string[] = [];
    const maskedRaw = (currentQ.rawBlock || currentQ.t).replace(
      /\\hinh\{(data:image\/[^}]+)\}/g,
      (_, url: string) => {
        const id = `IMG_${imageIds.length + 1}`;
        imageIds.push(id);
        localImgs[id] = url;
        return `[[${id}]]`;
      },
    );
    rawQToScan = {
      index: questionIndex,
      sourceNumber: questionIndex + 1,
      sectionType: currentQ.type,
      sectionLabel:
        currentQ.type === 'mc'
          ? 'Phần I'
          : currentQ.type === 'tf'
            ? 'Phần II'
            : currentQ.type === 'sa'
              ? 'Phần III'
              : 'Tự luận',
      rawText: maskedRaw,
      imageIds,
      hasBbtTikz: /\\tkzTabInit/.test(maskedRaw),
      hasDataTable: /\\begin\{tabular\}/.test(maskedRaw),
      hasLegacyOle: false,
      embeddedAnswerKey: currentQ.a || undefined,
    };
    imagesMap = localImgs;
  }

  const resp = await callRescanSingleQuestionEndpoint(rawQToScan, imagesMap, currentIssues);
  if (resp.quotaExceeded) {
    throw new Error(
      'Đã hết hạn mức miễn phí Gemini API trong ngày (429). Bạn có thể chờ làm mới hạn mức hoặc gắn khóa API trả phí trong Settings > Secrets.',
    );
  }
  if (!resp.available || !resp.item) {
    throw new Error('Dịch vụ quét lại chuyên sâu chưa sẵn sàng trên máy chủ.');
  }

  // Preserve existing answer key if the question already had one and rescan didn't supply one
  const mergedRawQ: WordRawQuestion = {
    ...rawQToScan,
    embeddedAnswerKey: rawQToScan.embeddedAnswerKey || currentQ.a || undefined,
  };

  const finalized = finalizeAnalyzedQuestion(resp.item, mergedRawQ, imagesMap);
  const newBlock = buildExTestBlockFromAnalyzed(finalized);
  const updatedLatex = replaceNthQuestionBlock(currentLatex, questionIndex, newBlock);
  const remainingDefects = evaluateAnalyzedQuestionCompleteness(finalized, mergedRawQ);

  return {
    latex: updatedLatex,
    rescannedQuestion: finalized,
    remainingDefects,
  };
}

/**
 * Normalizes and gently resizes a pasted/uploaded screenshot data URL in browser
 * so Gemini receives crisp text/formulas while keeping embedded \hinh{...} lightweight.
 */
async function normalizeImageDataUrl(dataUrl: string, maxDim = 1600): Promise<string> {
  if (typeof document === 'undefined' || !dataUrl.startsWith('data:image/')) {
    return dataUrl;
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(dataUrl);
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      // Use PNG for small/sharp screenshots or JPEG for large photos to balance sharpness & size
      const out =
        canvas.width * canvas.height <= 900_000
          ? canvas.toDataURL('image/png')
          : canvas.toDataURL('image/jpeg', 0.88);
      resolve(out);
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/**
 * Recreates ONLY the `questionIndex`-th question in `currentLatex` from a pasted or uploaded
 * screenshot image via `/api/recreate-question-from-image`.
 */
export async function recreateQuestionFromImageInExam(
  currentLatex: string,
  questionIndex: number,
  rawImageDataUrl: string,
  options: {
    attachImageAsFigure?: boolean;
    currentIssues?: string[];
    wordContext?: WordImportContext | null;
  } = {},
): Promise<{
  latex: string;
  recreatedQuestion: AnalyzedWordQuestion;
  remainingDefects: string[];
}> {
  const parsedList = parseLatexExam(currentLatex);
  const currentQ = parsedList[questionIndex];
  if (!currentQ) {
    throw new Error(`Không tìm thấy Câu ${questionIndex + 1} trong nội dung đề hiện tại.`);
  }

  const normalizedDataUrl = await normalizeImageDataUrl(rawImageDataUrl, 1600);
  const imgParts = parseDataUrlParts(normalizedDataUrl);
  if (!imgParts) {
    throw new Error('Định dạng ảnh chưa được hỗ trợ. Hãy dùng ảnh PNG, JPG hoặc WebP.');
  }

  // Collect any existing images from this question (Word source or inline \hinh{...})
  const wordRaw = options.wordContext?.questions[questionIndex];
  const imagesMap: Record<string, string> = {
    ...(options.wordContext?.imagesById ?? {}),
  };
  const existingImageIds: string[] = wordRaw ? [...wordRaw.imageIds] : [];

  if (existingImageIds.length === 0 && currentQ.rawBlock) {
    const inlineMatches = currentQ.rawBlock.matchAll(/\\hinh\{(data:image\/[^}]+)\}/g);
    let n = 1;
    for (const m of inlineMatches) {
      const id = `IMG_${n++}`;
      existingImageIds.push(id);
      imagesMap[id] = m[1];
    }
  }

  if (options.attachImageAsFigure) {
    // Also produce a slightly more compact figure copy for \hinh{...} embedding
    imagesMap.PASTED_IMG = await normalizeImageDataUrl(rawImageDataUrl, 1000);
  }

  let res: Response;
  try {
    res = await fetch('/api/recreate-question-from-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        questionIndex,
        suggestedType: currentQ.type,
        currentAnswerKey: currentQ.a || wordRaw?.embeddedAnswerKey || '',
        existingImageIds,
        currentIssues: options.currentIssues ?? [],
        image: imgParts,
        attachImageAsFigure: Boolean(options.attachImageAsFigure),
      }),
    });
  } catch {
    throw new Error('Không kết nối được máy chủ để nhận diện ảnh câu hỏi.');
  }

  const data = (await res.json().catch(() => ({}))) as {
    question?: Partial<AnalyzedWordQuestion>;
    error?: string;
  };

  if (!res.ok || !data.question) {
    throw new Error(
      data.error || `Không thể tạo lại Câu ${questionIndex + 1} từ ảnh (${res.status}).`,
    );
  }

  // If teacher opted to attach the pasted image as a figure, guarantee [[PASTED_IMG]] is preserved
  const candidateItem: Partial<AnalyzedWordQuestion> = { ...data.question };
  if (options.attachImageAsFigure) {
    const stemStr = String(candidateItem.stem ?? '');
    const optsStr = Array.isArray(candidateItem.options) ? candidateItem.options.join('\n') : '';
    if (!`${stemStr}\n${optsStr}`.includes('[[PASTED_IMG]]')) {
      candidateItem.stem = `${stemStr.trim()}\n[[PASTED_IMG]]`.trim();
    }
  }

  const syntheticRawQ: WordRawQuestion = {
    index: questionIndex,
    sourceNumber: wordRaw?.sourceNumber ?? questionIndex + 1,
    sectionType: wordRaw?.sectionType ?? currentQ.type,
    sectionLabel: wordRaw?.sectionLabel ?? '',
    rawText: wordRaw?.rawText ?? currentQ.rawBlock ?? currentQ.t,
    imageIds: options.attachImageAsFigure ? [] : existingImageIds,
    hasBbtTikz: false,
    hasDataTable: false,
    hasLegacyOle: false,
    embeddedAnswerKey: wordRaw?.embeddedAnswerKey || currentQ.a || undefined,
  };

  let finalized = finalizeAnalyzedQuestion(candidateItem, syntheticRawQ, imagesMap);
  if (options.attachImageAsFigure && imagesMap.PASTED_IMG) {
    finalized = {
      ...finalized,
      stem: finalized.stem.replace(/\[\[PASTED_IMG\]\]/g, `\\hinh{${imagesMap.PASTED_IMG}}`),
      options: finalized.options.map((o) =>
        o.replace(/\[\[PASTED_IMG\]\]/g, `\\hinh{${imagesMap.PASTED_IMG}}`),
      ),
    };
  }

  const newBlock = buildExTestBlockFromAnalyzed(finalized);
  const updatedLatex = replaceNthQuestionBlock(currentLatex, questionIndex, newBlock);
  const remainingDefects = evaluateAnalyzedQuestionCompleteness(finalized);

  return {
    latex: updatedLatex,
    recreatedQuestion: finalized,
    remainingDefects,
  };
}

