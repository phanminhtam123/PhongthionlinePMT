import {
  resolveExamShuffleConfig,
  type ExamShuffleConfig,
  type QuestionType,
  type StudentQuestion,
} from '../types/exam';
import {
  CHOICE_LETTERS,
  hasLatexQuestionEnvironments,
  parsePlainTextExam,
} from './mathParser';

export interface ExamShuffleOptions {
  /** Trộn thứ tự các câu Trắc nghiệm 4 lựa chọn (TN) */
  shuffleMcQuestions: boolean;
  /** Trộn thứ tự các câu Trắc nghiệm Đúng / Sai */
  shuffleTfQuestions: boolean;
  /** Trộn thứ tự các câu Trả lời ngắn / Điền đáp số (TLN) */
  shuffleSaQuestions: boolean;
  /** Trộn 4 phương án A, B, C, D của câu Trắc nghiệm (\choice, \motcot, \haicot, \boncot) */
  shuffleMcOptions: boolean;
  /** Trộn 4 mệnh đề a, b, c, d của câu Đúng / Sai (\choiceTF, \choiceTFt) */
  shuffleTfOptions: boolean;
}

export const DEFAULT_EXAM_SHUFFLE_OPTIONS: ExamShuffleOptions = {
  shuffleMcQuestions: true,
  shuffleTfQuestions: true,
  shuffleSaQuestions: true,
  shuffleMcOptions: true,
  shuffleTfOptions: true,
};

export function hasAnyShuffleOptionEnabled(opts: ExamShuffleOptions): boolean {
  return Boolean(
    opts.shuffleMcQuestions ||
      opts.shuffleTfQuestions ||
      opts.shuffleSaQuestions ||
      opts.shuffleMcOptions ||
      opts.shuffleTfOptions,
  );
}

export interface ExamShuffleResult {
  latex: string;
  totalQuestions: number;
  counts: Record<QuestionType, number>;
  shuffledMcQuestions: boolean;
  shuffledTfQuestions: boolean;
  shuffledSaQuestions: boolean;
  shuffledMcOptionsCount: number;
  shuffledTfOptionsCount: number;
  skippedFixedMcCount: number;
}

const QUESTION_ENV_REGEX = /\\begin\{\s*(ex|bt|vd)\s*\}([\s\S]*?)\\end\{\s*\1\s*\}/gi;
const CHOICE_CMD_REGEX = /\\(choiceTFt?|choice|motcot|haicot|boncot|shortans)(?![a-zA-Z])[*!]?/;

/** Detects MC options that explicitly reference other option letters (e.g. "Cả A và B", "Tất cả các đáp án trên"). */
export const FIXED_OPTION_REF_REGEX =
  /(?:cả\s+(?:hai|ba|bốn|2|3|4|[a-d]\s*(?:và|,|&)\s*[a-d])|tất\s+cả\s+(?:các\s+)?(?:đáp\s+án|phương\s+án|câu|ý)\s+trên|các\s+(?:đáp\s+án|phương\s+án)\s+trên|không\s+có\s+(?:đáp\s+án|phương\s+án)\s+nào\s+(?:đúng|trên))/i;

/** Replaces unescaped LaTeX % comments with spaces, preserving 1-to-1 character offsets. */
function maskCommentsPreservingOffsets(src: string): string {
  return src
    .split('\n')
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\') {
          i++;
          continue;
        }
        if (line[i] === '%') {
          return line.slice(0, i) + ' '.repeat(line.length - i);
        }
      }
      return line;
    })
    .join('\n');
}

/** Finds a balanced `{ ... }` span starting at/after startIndex and returns exact [openIdx, afterCloseIdx] offsets. */
function findBalancedBraceSpan(s: string, startIndex: number): [number, number] | null {
  let i = startIndex;
  while (i < s.length && /\s/.test(s[i])) i++;
  if (s[i] !== '{') return null;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') {
      j++;
      continue;
    }
    if (s[j] === '{') depth++;
    if (s[j] === '}' && --depth === 0) {
      return [i, j + 1];
    }
  }
  return null;
}

/** Finds an optional balanced `[ ... ]` span starting at/after startIndex. */
function findBalancedBracketSpan(s: string, startIndex: number): [number, number] | null {
  let i = startIndex;
  while (i < s.length && /\s/.test(s[i])) i++;
  if (s[i] !== '[') return null;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') {
      j++;
      continue;
    }
    if (s[j] === '[') depth++;
    if (s[j] === ']' && --depth === 0) {
      return [i, j + 1];
    }
  }
  return null;
}

/** Masks `\loigiai[...]{...}` regions with spaces while preserving 1-to-1 character offsets. */
function maskLoigiaiPreservingOffsets(masked: string): string {
  const chars = masked.split('');
  const rx = /\\loigiai(?![a-zA-Z])/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(masked))) {
    let cursor = m.index + m[0].length;
    const opt = findBalancedBracketSpan(masked, cursor);
    if (opt) cursor = opt[1];
    const bodySpan = findBalancedBraceSpan(masked, cursor);
    const endIdx = bodySpan ? bodySpan[1] : masked.length;
    for (let k = m.index; k < endIdx; k++) {
      if (chars[k] !== '\n') chars[k] = ' ';
    }
    rx.lastIndex = endIdx;
  }
  return chars.join('');
}

function randomInt(maxExclusive: number, rng?: () => number): number {
  if (maxExclusive <= 1) return 0;
  if (rng) {
    return Math.floor(rng() * maxExclusive);
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

/** Deterministic FNV-1a 32-bit hash for per-student seeding */
function hashSeedString(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Mulberry32 fast deterministic PRNG in [0, 1) */
function createSeededRng(seedStr: string): () => number {
  let state = hashSeedString(seedStr) || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Unbiased Fisher-Yates permutation; when n >= 2, avoids the identity permutation so shuffle is visibly effective. */
function generatePermutation(
  length: number,
  preferNonIdentity = true,
  rng?: () => number,
): number[] {
  const arr = Array.from({ length }, (_, i) => i);
  if (length <= 1) return arr;

  const isIdentity = (a: number[]) => a.every((v, i) => v === i);
  const attempts = preferNonIdentity ? 5 : 1;

  for (let attempt = 0; attempt < attempts; attempt++) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = randomInt(i + 1, rng);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    if (!preferNonIdentity || !isIdentity(arr)) {
      return arr;
    }
  }

  if (isIdentity(arr)) {
    const tmp = arr[0];
    arr[0] = arr[1];
    arr[1] = tmp;
  }
  return arr;
}

function shuffleArray<T>(items: T[], rng?: () => number): T[] {
  if (items.length <= 1) return [...items];
  const perm = generatePermutation(items.length, true, rng);
  return perm.map((idx) => items[idx]);
}

/**
 * Permutes `\itemch ...` segments inside `\begin{itemchoice}...\end{itemchoice}`
 * using the exact same permutation `perm` applied to a True/False `\choiceTF` question,
 * keeping solution labels a), b), c), d) 100% synchronized with shuffled statements.
 */
export function permuteItemchoiceInSolution(src: string, perm: number[]): string {
  if (!src || perm.length < 2) return src;
  return src.replace(
    /(\\begin\{\s*itemchoice\s*\})([\s\S]*?)(\\end\{\s*itemchoice\s*\})/gi,
    (fullMatch, openTag: string, body: string, closeTag: string) => {
      const itemRx = /\\itemch(?![a-zA-Z])/g;
      const starts: number[] = [];
      let m: RegExpExecArray | null;
      while ((m = itemRx.exec(body))) {
        starts.push(m.index);
      }
      if (starts.length !== perm.length) {
        return fullMatch;
      }
      const prefix = body.slice(0, starts[0]);
      const segments = starts.map((pos, idx) => {
        const nextPos = idx + 1 < starts.length ? starts[idx + 1] : body.length;
        return body.slice(pos, nextPos).trimEnd();
      });
      const trailingWsMatch = body.match(/(\s*)$/);
      const trailingWs = trailingWsMatch ? trailingWsMatch[1] : '\n';
      const reordered = perm.map((origIdx) => segments[origIdx]).join('\n');
      return `${openTag}${prefix}${reordered}${trailingWs}${closeTag}`;
    },
  );
}

interface AnalyzedBlock {
  rawBlock: string;
  type: QuestionType;
  optionSpans: Array<[number, number]>;
}

function analyzeQuestionBlock(rawBlock: string): AnalyzedBlock {
  const noComments = maskCommentsPreservingOffsets(rawBlock);
  const searchable = maskLoigiaiPreservingOffsets(noComments);

  const cmd = CHOICE_CMD_REGEX.exec(searchable);
  if (!cmd) {
    return { rawBlock, type: 'tl', optionSpans: [] };
  }

  const cmdName = cmd[1];
  if (cmdName === 'shortans') {
    return { rawBlock, type: 'sa', optionSpans: [] };
  }

  const type: QuestionType = cmdName.includes('TF') ? 'tf' : 'mc';

  let cursor = cmd.index + cmd[0].length;
  let optBracket = findBalancedBracketSpan(searchable, cursor);
  while (optBracket) {
    cursor = optBracket[1];
    optBracket = findBalancedBracketSpan(searchable, cursor);
  }

  const optionSpans: Array<[number, number]> = [];
  let span: [number, number] | null;
  while (optionSpans.length < 4 && (span = findBalancedBraceSpan(searchable, cursor))) {
    optionSpans.push(span);
    cursor = span[1];
  }

  return { rawBlock, type, optionSpans };
}

function permuteOptionSpans(
  rawBlock: string,
  spans: Array<[number, number]>,
): { text: string; perm: number[] } {
  if (spans.length < 2) {
    return { text: rawBlock, perm: spans.map((_, i) => i) };
  }
  const originalSlices = spans.map(([start, end]) => rawBlock.slice(start, end));
  const perm = generatePermutation(spans.length, true);
  const permutedSlices = perm.map((idx) => originalSlices[idx]);

  let out = rawBlock;
  // Replace backwards so earlier character offsets remain untouched
  for (let i = spans.length - 1; i >= 0; i--) {
    const [start, end] = spans[i];
    out = out.slice(0, start) + permutedSlices[i] + out.slice(end);
  }
  return { text: out, perm };
}

/**
 * Losslessly shuffles an exam's questions (independently per type: TN, Đúng/Sai, TLN)
 * and options/statements while strictly preserving canonical question-type order:
 *   1. Trắc nghiệm nhiều lựa chọn (mc)
 *   2. Trắc nghiệm Đúng / Sai (tf)
 *   3. Trả lời ngắn / Điền đáp số (sa)
 *   4. Tự luận (tl, if present)
 *
 * Preserves \True markers, \loigiai{...} (including syncing \begin{itemchoice} \itemch order for Đúng/Sai),
 * TikZ figures, \tkzTabInit, \immini, and comments 100% verbatim.
 */
export function shuffleExamLatex(
  rawSrc: string,
  options: Partial<ExamShuffleOptions> = {},
): ExamShuffleResult {
  const opts: ExamShuffleOptions = {
    ...DEFAULT_EXAM_SHUFFLE_OPTIONS,
    ...options,
  };

  let normalized = rawSrc.replace(/\r\n?/g, '\n');
  if (!hasLatexQuestionEnvironments(normalized) && normalized.trim()) {
    const plain = parsePlainTextExam(normalized);
    if (plain.questionCount > 0) {
      normalized = plain.latex;
    }
  }

  const masked = maskCommentsPreservingOffsets(normalized);
  const rx = new RegExp(QUESTION_ENV_REGEX.source, 'gi');
  const rawBlocks: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = rx.exec(masked))) {
    rawBlocks.push(normalized.slice(m.index, m.index + m[0].length).trim());
  }

  if (rawBlocks.length === 0) {
    return {
      latex: rawSrc,
      totalQuestions: 0,
      counts: { mc: 0, tf: 0, sa: 0, tl: 0 },
      shuffledMcQuestions: false,
      shuffledTfQuestions: false,
      shuffledSaQuestions: false,
      shuffledMcOptionsCount: 0,
      shuffledTfOptionsCount: 0,
      skippedFixedMcCount: 0,
    };
  }

  const groups: Record<QuestionType, string[]> = {
    mc: [],
    tf: [],
    sa: [],
    tl: [],
  };

  let shuffledMcOptionsCount = 0;
  let shuffledTfOptionsCount = 0;
  let skippedFixedMcCount = 0;

  for (const block of rawBlocks) {
    const analyzed = analyzeQuestionBlock(block);
    let finalBlock = analyzed.rawBlock;

    if (analyzed.type === 'mc' && opts.shuffleMcOptions && analyzed.optionSpans.length >= 2) {
      const optionTexts = analyzed.optionSpans.map(([s, e]) => analyzed.rawBlock.slice(s, e));
      const hasRelativeOptionRef = optionTexts.some((txt) => FIXED_OPTION_REF_REGEX.test(txt));
      if (hasRelativeOptionRef) {
        skippedFixedMcCount++;
      } else {
        const res = permuteOptionSpans(analyzed.rawBlock, analyzed.optionSpans);
        finalBlock = res.text;
        shuffledMcOptionsCount++;
      }
    } else if (
      analyzed.type === 'tf' &&
      opts.shuffleTfOptions &&
      analyzed.optionSpans.length >= 2
    ) {
      const res = permuteOptionSpans(analyzed.rawBlock, analyzed.optionSpans);
      // Keep \begin{itemchoice} \itemch solution items synchronized with shuffled a, b, c, d statements
      finalBlock = permuteItemchoiceInSolution(res.text, res.perm);
      shuffledTfOptionsCount++;
    }

    groups[analyzed.type].push(finalBlock);
  }

  const mcList = opts.shuffleMcQuestions ? shuffleArray(groups.mc) : groups.mc;
  const tfList = opts.shuffleTfQuestions ? shuffleArray(groups.tf) : groups.tf;
  const saList = opts.shuffleSaQuestions ? shuffleArray(groups.sa) : groups.sa;
  const tlList = groups.tl;

  const finalBlocks = [...mcList, ...tfList, ...saList, ...tlList];

  return {
    latex: finalBlocks.join('\n\n'),
    totalQuestions: finalBlocks.length,
    counts: {
      mc: groups.mc.length,
      tf: groups.tf.length,
      sa: groups.sa.length,
      tl: groups.tl.length,
    },
    shuffledMcQuestions: opts.shuffleMcQuestions && groups.mc.length >= 2,
    shuffledTfQuestions: opts.shuffleTfQuestions && groups.tf.length >= 2,
    shuffledSaQuestions: opts.shuffleSaQuestions && groups.sa.length >= 2,
    shuffledMcOptionsCount,
    shuffledTfOptionsCount,
    skippedFixedMcCount,
  };
}

export function formatShuffleSummaryMessage(res: ExamShuffleResult): string {
  const typeParts = [
    res.counts.mc > 0 ? `${res.counts.mc} TN` : '',
    res.counts.tf > 0 ? `${res.counts.tf} Đúng/Sai` : '',
    res.counts.sa > 0 ? `${res.counts.sa} TLN` : '',
    res.counts.tl > 0 ? `${res.counts.tl} Tự luận` : '',
  ].filter(Boolean);

  const shuffledGroups = [
    res.shuffledMcQuestions ? `câu TN (${res.counts.mc})` : '',
    res.shuffledTfQuestions ? `câu Đúng/Sai (${res.counts.tf})` : '',
    res.shuffledSaQuestions ? `câu TLN (${res.counts.sa})` : '',
  ].filter(Boolean);

  const optionParts = [
    res.shuffledMcOptionsCount > 0 ? `đảo A–D (${res.shuffledMcOptionsCount} câu)` : '',
    res.shuffledTfOptionsCount > 0 ? `đảo a–d (${res.shuffledTfOptionsCount} câu)` : '',
  ].filter(Boolean);

  const fixedNote =
    res.skippedFixedMcCount > 0
      ? ` (giữ nguyên phương án ${res.skippedFixedMcCount} câu có "Cả A và B / Tất cả")`
      : '';

  const details = [...shuffledGroups, ...optionParts].join(', ');
  return `Đã trộn ${res.totalQuestions} câu theo thứ tự ${typeParts.join(' → ')}${
    details ? ` · ${details}` : ''
  }${fixedNote}.`;
}

// ============================================================================
// Deterministic Per-Student Online Runtime Shuffling + Canonical Answer Mapping
// ============================================================================

export interface StudentShufflePlan {
  /** displayIndex -> canonicalIndex */
  questionOrder: number[];
  /** canonicalIndex -> displayIndex */
  canonicalToDisplay: number[];
  /** displayIndex -> optionPerm (displayOptIdx -> canonicalOptIdx) or null if options kept verbatim */
  optionPerms: Array<number[] | null>;
  /** True when at least one question or option order changed */
  isShuffled: boolean;
  /** Short deterministic variant code (e.g. "M427") displayed to student */
  variantCode: string;
}

export interface StudentShuffledExamView {
  qs: StudentQuestion[];
  ans: string[];
  sols: string[];
  plan: StudentShufflePlan;
}

function remapMcKeyCanonicalToDisplay(canonKey: string, optPerm: number[]): string {
  const clean = String(canonKey || '').trim().toUpperCase();
  const canonIdx = CHOICE_LETTERS.indexOf(clean as (typeof CHOICE_LETTERS)[number]);
  if (canonIdx < 0) return canonKey;
  const dispIdx = optPerm.indexOf(canonIdx);
  return dispIdx >= 0 && dispIdx < CHOICE_LETTERS.length ? CHOICE_LETTERS[dispIdx] : canonKey;
}

function remapMcKeyDisplayToCanonical(dispKey: string, optPerm: number[]): string {
  const clean = String(dispKey || '').trim().toUpperCase();
  const dispIdx = CHOICE_LETTERS.indexOf(clean as (typeof CHOICE_LETTERS)[number]);
  if (dispIdx < 0 || dispIdx >= optPerm.length) return dispKey;
  const canonIdx = optPerm[dispIdx];
  return canonIdx >= 0 && canonIdx < CHOICE_LETTERS.length ? CHOICE_LETTERS[canonIdx] : dispKey;
}

function remapTfStringCanonicalToDisplay(canonStr: string, optPerm: number[]): string {
  if (!canonStr) return '';
  return optPerm.map((origIdx) => canonStr[origIdx] || '-').join('');
}

function remapTfStringDisplayToCanonical(dispStr: string, optPerm: number[]): string {
  if (!dispStr) return '';
  const out = Array.from({ length: optPerm.length }, () => '-');
  for (let dispIdx = 0; dispIdx < optPerm.length; dispIdx++) {
    const origIdx = optPerm[dispIdx];
    if (origIdx >= 0 && origIdx < out.length) {
      out[origIdx] = dispStr[dispIdx] || '-';
    }
  }
  return out.join('');
}

/**
 * Builds a deterministic per-student shuffled view of an online/portable exam,
 * strictly preserving section order: TN (mc) → Đúng/Sai (tf) → TLN (sa) → Tự luận (tl).
 * All submissions are mapped back to canonical indices before saving so teacher grading & stats stay 100% exact.
 */
export function buildStudentShuffledExamView(
  canonicalQs: StudentQuestion[],
  canonicalAns: string[],
  canonicalSols: string[] | undefined,
  rawConfig: Partial<ExamShuffleConfig> | null | undefined,
  seedKey: string,
): StudentShuffledExamView {
  const cfg = resolveExamShuffleConfig({ shuffleOptions: rawConfig });
  const total = canonicalQs.length;
  const identityOrder = Array.from({ length: total }, (_, i) => i);
  const safeSols = canonicalSols ?? [];

  if (
    !cfg.enabled ||
    total === 0 ||
    !(
      cfg.shuffleMcQuestions ||
      cfg.shuffleTfQuestions ||
      cfg.shuffleSaQuestions ||
      cfg.shuffleMcOptions ||
      cfg.shuffleTfOptions
    )
  ) {
    return {
      qs: canonicalQs,
      ans: canonicalAns,
      sols: safeSols,
      plan: {
        questionOrder: identityOrder,
        canonicalToDisplay: identityOrder,
        optionPerms: canonicalQs.map(() => null),
        isShuffled: false,
        variantCode: '',
      },
    };
  }

  const rng = createSeededRng(`exam-shuffle::${seedKey}`);
  const mcIndices: number[] = [];
  const tfIndices: number[] = [];
  const saIndices: number[] = [];
  const tlIndices: number[] = [];

  for (let i = 0; i < total; i++) {
    const t = canonicalQs[i].type;
    if (t === 'mc') mcIndices.push(i);
    else if (t === 'tf') tfIndices.push(i);
    else if (t === 'sa') saIndices.push(i);
    else tlIndices.push(i);
  }

  const orderedMc =
    cfg.shuffleMcQuestions && mcIndices.length >= 2 ? shuffleArray(mcIndices, rng) : mcIndices;
  const orderedTf =
    cfg.shuffleTfQuestions && tfIndices.length >= 2 ? shuffleArray(tfIndices, rng) : tfIndices;
  const orderedSa =
    cfg.shuffleSaQuestions && saIndices.length >= 2 ? shuffleArray(saIndices, rng) : saIndices;

  const questionOrder = [...orderedMc, ...orderedTf, ...orderedSa, ...tlIndices];
  const canonicalToDisplay = new Array<number>(total);
  for (let dispIdx = 0; dispIdx < total; dispIdx++) {
    canonicalToDisplay[questionOrder[dispIdx]] = dispIdx;
  }

  const qs: StudentQuestion[] = [];
  const ans: string[] = [];
  const sols: string[] = [];
  const optionPerms: Array<number[] | null> = [];
  let anyOptionShuffled = false;

  for (let dispIdx = 0; dispIdx < total; dispIdx++) {
    const origIdx = questionOrder[dispIdx];
    const origQ = canonicalQs[origIdx];
    const origAns = canonicalAns[origIdx] ?? '';
    const origSol = safeSols[origIdx] ?? '';

    let optPerm: number[] | null = null;
    if (origQ.type === 'mc' && cfg.shuffleMcOptions && origQ.o.length >= 2) {
      const hasFixedRef = origQ.o.some((opt) => FIXED_OPTION_REF_REGEX.test(opt));
      if (!hasFixedRef) {
        optPerm = generatePermutation(origQ.o.length, true, rng);
      }
    } else if (origQ.type === 'tf' && cfg.shuffleTfOptions && origQ.o.length >= 2) {
      optPerm = generatePermutation(origQ.o.length, true, rng);
    }

    optionPerms.push(optPerm);

    if (optPerm) {
      anyOptionShuffled = true;
      const nextOpts = optPerm.map((idx) => origQ.o[idx] ?? '');
      qs.push({ ...origQ, o: nextOpts });
      if (origQ.type === 'mc') {
        ans.push(origAns ? remapMcKeyCanonicalToDisplay(origAns, optPerm) : '');
        sols.push(origSol);
      } else {
        ans.push(origAns ? remapTfStringCanonicalToDisplay(origAns, optPerm) : '');
        sols.push(origSol ? permuteItemchoiceInSolution(origSol, optPerm) : '');
      }
    } else {
      qs.push(origQ);
      ans.push(origAns);
      sols.push(origSol);
    }
  }

  const orderChanged = questionOrder.some((origIdx, dispIdx) => origIdx !== dispIdx);
  const isShuffled = orderChanged || anyOptionShuffled;
  const codeNum = (hashSeedString(seedKey) % 900) + 100;

  return {
    qs,
    ans: canonicalAns.length > 0 ? ans : [],
    sols: safeSols.length > 0 ? sols : [],
    plan: {
      questionOrder,
      canonicalToDisplay,
      optionPerms,
      isShuffled,
      variantCode: isShuffled ? `M${codeNum}` : '',
    },
  };
}

/** Converts student answers entered on a shuffled paper back to canonical exam indices & option letters. */
export function mapShuffledAnswersToCanonical(
  displayedAnswers: string[],
  canonicalQs: StudentQuestion[],
  plan: StudentShufflePlan,
): string[] {
  if (!plan.isShuffled) {
    return canonicalQs.map((_, idx) => displayedAnswers[idx] || '');
  }
  const canonical = canonicalQs.map(() => '');
  for (let dispIdx = 0; dispIdx < plan.questionOrder.length; dispIdx++) {
    const origIdx = plan.questionOrder[dispIdx];
    const origQ = canonicalQs[origIdx];
    const rawAns = displayedAnswers[dispIdx] || '';
    const optPerm = plan.optionPerms[dispIdx];
    if (!rawAns || !optPerm || !origQ) {
      canonical[origIdx] = rawAns;
    } else if (origQ.type === 'mc') {
      canonical[origIdx] = remapMcKeyDisplayToCanonical(rawAns, optPerm);
    } else if (origQ.type === 'tf') {
      canonical[origIdx] = remapTfStringDisplayToCanonical(rawAns, optPerm);
    } else {
      canonical[origIdx] = rawAns;
    }
  }
  return canonical;
}

/** Converts canonical answers stored in Firestore back into the student's shuffled paper order for review. */
export function mapCanonicalAnswersToShuffled(
  canonicalAnswers: string[],
  canonicalQs: StudentQuestion[],
  plan: StudentShufflePlan,
): string[] {
  if (!plan.isShuffled) {
    return canonicalQs.map((_, idx) => canonicalAnswers[idx] || '');
  }
  return plan.questionOrder.map((origIdx, dispIdx) => {
    const origQ = canonicalQs[origIdx];
    const rawAns = canonicalAnswers[origIdx] || '';
    const optPerm = plan.optionPerms[dispIdx];
    if (!rawAns || !optPerm || !origQ) {
      return rawAns;
    }
    if (origQ.type === 'mc') {
      return remapMcKeyCanonicalToDisplay(rawAns, optPerm);
    }
    if (origQ.type === 'tf') {
      return remapTfStringCanonicalToDisplay(rawAns, optPerm);
    }
    return rawAns;
  });
}
