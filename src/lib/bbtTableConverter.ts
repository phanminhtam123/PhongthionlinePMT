import { readGroup } from './mathParser';

export interface BbtTableCell {
  text: string;
  colSpan?: number;
  vMerge?: 'restart' | 'continue' | 'none';
  vAlign?: 'top' | 'center' | 'bottom' | '';
  hasDoubleLeftBorder?: boolean;
  hasDoubleRightBorder?: boolean;
  rawLines?: string[];
}

interface ExpandedCell {
  text: string;
  startCol: number;
  endCol: number; // inclusive
  centerCol: number;
  vMerge: 'restart' | 'continue' | 'none';
  vAlign: 'top' | 'center' | 'bottom' | '';
  hasDoubleLeftBorder: boolean;
  hasDoubleRightBorder: boolean;
  rawLines: string[];
}

const ARROW_UP_RX = /↗|↑|\\nearrow(?![a-zA-Z])|\\uparrow(?![a-zA-Z])/;
const ARROW_DOWN_RX = /↘|↓|\\searrow(?![a-zA-Z])|\\downarrow(?![a-zA-Z])/;
const ANY_ARROW_GLOBAL_RX =
  /↗|↘|↑|↓|→|←|↖|↙|\\(?:nearrow|searrow|uparrow|downarrow|to|rightarrow|longrightarrow)(?![a-zA-Z])/g;
const DOUBLE_BAR_RX = /\|\||‖|║|\\\|(?:\s*\\\|)?|\bKXĐ\b|\bKXD\b/i;

function normalizeMathFragment(raw: string): string {
  return raw
    .replace(/\u00A0/g, ' ')
    .replace(/[−–—]/g, '-')
    .replace(/[′’`]/g, "'")
    .replace(/∞/g, '\\infty')
    .replace(/π/g, '\\pi')
    .replace(/\\hinh\{[^}]*\}/g, '')
    .replace(/\[\[IMG_\d+\]\]/g, '')
    .replace(/\[\[TRUE\]\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripDollars(s: string): string {
  return s.replace(/\$/g, '').trim();
}

function stripOuterBraces(s: string): string {
  let out = s.trim();
  while (out.startsWith('{') && out.endsWith('}')) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < out.length - 1; i++) {
      if (out[i] === '{') depth++;
      else if (out[i] === '}') {
        depth--;
        if (depth === 0) {
          wrapsWhole = false;
          break;
        }
      }
    }
    if (!wrapsWhole) break;
    out = out.slice(1, -1).trim();
  }
  return out;
}

/** Converts simple ASCII fractions like `-3/2` or `1/2` into `\dfrac` so tkz-tab `/` delimiter never splits them. */
function protectSlashesAndCommasForTkzTab(expr: string): string {
  let out = stripOuterBraces(stripDollars(normalizeMathFragment(expr)))
    .replace(/\\left\s*\(/g, '(')
    .replace(/\\right\s*\)/g, ')')
    .replace(/\\infty/g, '\\infty')
    .trim();

  // Replace simple plain fractions a/b (outside \frac/\dfrac) with \dfrac{a}{b}
  if (!/\\(?:d?frac|tfrac)\b/.test(out) && /^([+-]?[0-9a-zA-Z\\]+(?:\{[^{}]*\})?)\s*\/\s*([0-9a-zA-Z\\]+(?:\{[^{}]*\})?)$/.test(out)) {
    const m = /^([+-]?[0-9a-zA-Z\\]+(?:\{[^{}]*\})?)\s*\/\s*([0-9a-zA-Z\\]+(?:\{[^{}]*\})?)$/.exec(out);
    if (m) {
      const sign = m[1].startsWith('-') ? '-' : m[1].startsWith('+') ? '+' : '';
      const num = sign ? m[1].slice(1) : m[1];
      out = `${sign}\\dfrac{${num}}{${m[2]}}`;
    }
  } else if (out.includes('/')) {
    out = out.replace(/\//g, '\\div ');
  }

  // Normalize "+ \infty" / "- \infty" spacing
  out = out.replace(/([+-])\s*\\infty/g, '$1\\infty');

  // If expr contains a top-level comma (e.g. Vietnamese decimal `1,5` or `-0,5`), wrap in `{...}` so tkz-tab & splitTopLevel keep it intact
  if (out.includes(',')) {
    out = `{${out}}`;
  }

  return `$${out}$`;
}

function formatRowHeaderForTkzTab(raw: string): string {
  const cleaned = stripDollars(normalizeMathFragment(raw))
    .replace(/\^\{\\prime\}/g, "'")
    .replace(/\\prime/g, "'")
    .replace(/\s+/g, '');
  if (!cleaned) return '$y$';
  return `$${cleaned}$`;
}

function classifyHeaderLabel(raw: string): 'x' | 'deriv' | 'func' | 'expr' | 'empty' | 'other' {
  const s = stripDollars(normalizeMathFragment(raw))
    .replace(/\^\{\\prime\}/g, "'")
    .replace(/\\prime/g, "'")
    .replace(/\s+/g, '');
  if (!s) return 'empty';
  if (/^[xtun]$/i.test(s)) return 'x';
  if (/^(?:y|f|g|h|u|v|P|Q|S|A|V)['’]{1,2}(?:\([xtun]\))?$/i.test(s)) return 'deriv';
  if (/^(?:y|f\([xtun]\)|g\([xtun]\)|h\([xtun]\)|y=f\([xtun]\)|y=g\([xtun]\)|f|g|P\([xtun]\)|Q\([xtun]\))$/i.test(s)) {
    return 'func';
  }
  // Algebraic factor row in multi-row sign tables (e.g. `x-1`, `2x+3`, `x^2-4`)
  if (/^[0-9a-zA-Z()+\-^_{}\\]+$/.test(s) && s.length <= 16 && /[xtun]/i.test(s)) {
    return 'expr';
  }
  return 'other';
}

function expandRow(cells: BbtTableCell[]): ExpandedCell[] {
  const out: ExpandedCell[] = [];
  let col = 0;
  for (const cell of cells) {
    const span = Math.max(1, Math.round(cell.colSpan ?? 1));
    const startCol = col;
    const endCol = col + span - 1;
    out.push({
      text: cell.text || '',
      startCol,
      endCol,
      centerCol: (startCol + endCol) / 2,
      vMerge: cell.vMerge ?? 'none',
      vAlign: cell.vAlign ?? '',
      hasDoubleLeftBorder: Boolean(cell.hasDoubleLeftBorder),
      hasDoubleRightBorder: Boolean(cell.hasDoubleRightBorder),
      rawLines: cell.rawLines ?? (cell.text ? cell.text.split('\n') : []),
    });
    col += span;
  }
  return out;
}

/** Splits a single cell containing multiple space-separated tokens (used in 2-column Word BBT tables). */
function splitInlineMathTokens(raw: string): string[] {
  const norm = normalizeMathFragment(raw);
  if (!norm) return [];
  // Keep `$...$` groups intact when splitting on whitespace
  const tokens: string[] = [];
  let cur = '';
  let inDollar = false;
  let braceDepth = 0;
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === '\\' && i + 1 < norm.length) {
      cur += ch + norm[i + 1];
      i++;
      continue;
    }
    if (ch === '$') {
      inDollar = !inDollar;
      cur += ch;
      continue;
    }
    if (ch === '{') braceDepth++;
    if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    if (!inDollar && braceDepth === 0 && /\s/.test(ch)) {
      if (cur.trim()) tokens.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) tokens.push(cur.trim());
  return tokens;
}

function isPureArrowText(raw: string): boolean {
  const stripped = stripDollars(normalizeMathFragment(raw)).replace(ANY_ARROW_GLOBAL_RX, '').trim();
  return stripped.length === 0 && ANY_ARROW_GLOBAL_RX.test(normalizeMathFragment(raw));
}

function looksLikeStatInterval(raw: string): boolean {
  const s = stripDollars(normalizeMathFragment(raw));
  return /^[\[(]\s*-?\d+(?:[.,]\d+)?\s*[;,]\s*-?\d+(?:[.,]\d+)?\s*[\])]$/.test(s);
}

function looksLikeProseHeader(raw: string): boolean {
  const s = stripDollars(normalizeMathFragment(raw));
  // Multi-word Vietnamese prose (like "Quãng đường", "Số ngày", "Giá trị", "Tần số")
  return /[àáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵđ]/i.test(s);
}

type SignTokenKind = '+' | '-' | '0' | 'd' | 'h' | 't';

interface PositionedSignToken {
  kind: SignTokenKind;
  col: number;
}

function tokenizeSignCell(cell: ExpandedCell): PositionedSignToken[] {
  const out: PositionedSignToken[] = [];
  if (cell.hasDoubleLeftBorder) {
    out.push({ kind: 'd', col: cell.startCol - 0.5 });
  }

  const raw = stripDollars(normalizeMathFragment(cell.text));
  if (raw) {
    const pieces = raw
      .replace(/(\|\||‖|║|\\\|\\\|)/g, ' || ')
      .replace(/([+\-0])/g, ' $1 ')
      .split(/\s+/)
      .filter(Boolean);

    const n = pieces.length;
    pieces.forEach((p, idx) => {
      const col =
        n === 1
          ? cell.centerCol
          : cell.startCol + ((cell.endCol - cell.startCol + 0.8) * (idx + 0.5)) / n - 0.4;
      if (p === '+') out.push({ kind: '+', col });
      else if (p === '-') out.push({ kind: '-', col });
      else if (p === '0' || p.toLowerCase() === 'z') out.push({ kind: '0', col });
      else if (DOUBLE_BAR_RX.test(p) || p.toLowerCase() === 'd') out.push({ kind: 'd', col });
      else if (p.toLowerCase() === 'h') out.push({ kind: 'h', col });
      else if (p.toLowerCase() === 't' || p === '|') out.push({ kind: 't', col });
    });
  }

  if (cell.hasDoubleRightBorder) {
    out.push({ kind: 'd', col: cell.endCol + 0.5 });
  }
  return out;
}

/** Checks if a row's data cells are a valid sign row (contains +/- signs and no arbitrary numbers/prose). */
function isSignRow(dataCells: ExpandedCell[]): { valid: boolean; tokens: PositionedSignToken[] } {
  const tokens: PositionedSignToken[] = [];
  let nonSignContentCount = 0;

  for (const cell of dataCells) {
    const raw = stripDollars(normalizeMathFragment(cell.text));
    const cellTokens = tokenizeSignCell(cell);
    tokens.push(...cellTokens);

    if (raw) {
      // Remove recognized sign symbols and see if unrelated text/numbers remain
      const residual = raw
        .replace(/\|\||‖|║|\\\|/g, '')
        .replace(/\b(?:KXĐ|KXD)\b/gi, '')
        .replace(/[+\-0dzht|,\s]/gi, '');
      if (residual.length > 0) {
        nonSignContentCount++;
      }
    }
  }

  const plusMinusCount = tokens.filter((t) => t.kind === '+' || t.kind === '-').length;
  return {
    valid: plusMinusCount >= 1 && nonSignContentCount === 0,
    tokens,
  };
}

/**
 * Aligns sign tokens onto `2*m - 1` tkzTabLine slots for `m` x-values.
 * Even slot `2*i`: under `x_i` (`""`, `"0"`, `"d"`, `"t"`).
 * Odd slot `2*i + 1`: interval `(x_i, x_{i+1})` (`"+"`, `"-"`, `"h"`, `""`).
 */
function buildTkzTabLineSlots(
  tokens: PositionedSignToken[],
  xPositions: number[],
): string[] {
  const m = xPositions.length;
  const slots = Array<string>(2 * m - 1).fill('');
  if (tokens.length === 0) return slots;

  // Deduplicate adjacent identical 'd' generated by both left/right double borders on shared edge
  const deduped: PositionedSignToken[] = [];
  for (const t of tokens) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.kind === 'd' && t.kind === 'd' && Math.abs(prev.col - t.col) <= 0.6) {
      continue;
    }
    deduped.push(t);
  }

  const signCount = deduped.filter((t) => t.kind === '+' || t.kind === '-' || t.kind === 'h').length;

  // Strategy 1: Sequential walk when token stream matches the interval count cleanly (most reliable across merged Word cells!)
  if (signCount === m - 1) {
    let intervalIdx = 0;
    for (let i = 0; i < deduped.length; i++) {
      const tok = deduped[i];
      if (tok.kind === '+' || tok.kind === '-' || tok.kind === 'h') {
        if (intervalIdx < m - 1) {
          slots[2 * intervalIdx + 1] = tok.kind;
          intervalIdx++;
        }
      } else {
        // Point marker ('0', 'd', 't'): belongs at boundary x_{intervalIdx}
        const slotIdx = Math.min(2 * (m - 1), 2 * intervalIdx);
        // Prefer 'd' over '0' if both appear at the same point
        if (!slots[slotIdx] || tok.kind === 'd') {
          slots[slotIdx] = tok.kind;
        }
      }
    }
    return slots;
  }

  // Strategy 2: Column-coordinate nearest-slot matching (handles sparse/partial tables cleanly)
  for (const tok of deduped) {
    if (tok.kind === '+' || tok.kind === '-' || tok.kind === 'h') {
      // Find nearest interval midpoint (x_i + x_{i+1}) / 2
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < m - 1; i++) {
        const mid = (xPositions[i] + xPositions[i + 1]) / 2;
        const d = Math.abs(tok.col - mid);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (!slots[2 * bestIdx + 1]) {
        slots[2 * bestIdx + 1] = tok.kind;
      }
    } else {
      // Find nearest x_i
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < m; i++) {
        const d = Math.abs(tok.col - xPositions[i]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (!slots[2 * bestIdx] || tok.kind === 'd') {
        slots[2 * bestIdx] = tok.kind;
      }
    }
  }

  return slots;
}

interface ExtractedYItem {
  val: string;
  col: number;
  sideHint?: 'left' | 'right';
  vHint?: '+' | '-';
}

function inferVHintFromCell(
  cell: ExpandedCell,
  bandRowIdx: number,
  bandRowCount: number,
): '+' | '-' | undefined {
  // 1. Multi-row y band: top row -> '+', bottom row -> '-'
  if (bandRowCount >= 2) {
    if (bandRowIdx === 0) return '+';
    if (bandRowIdx === bandRowCount - 1) return '-';
  }
  // 2. Explicit Word vertical alignment
  if (cell.vAlign === 'top') return '+';
  if (cell.vAlign === 'bottom') return '-';
  // 3. Leading/trailing blank paragraphs inside the cell
  if (cell.rawLines.length >= 2) {
    const firstNonEmpty = cell.rawLines.findIndex((l) => l.trim().length > 0);
    let lastNonEmpty = -1;
    for (let i = cell.rawLines.length - 1; i >= 0; i--) {
      if (cell.rawLines[i].trim().length > 0) {
        lastNonEmpty = i;
        break;
      }
    }
    if (firstNonEmpty > 0 && lastNonEmpty === cell.rawLines.length - 1) return '-';
    if (firstNonEmpty === 0 && lastNonEmpty < cell.rawLines.length - 1) return '+';
  }
  return undefined;
}

function extractYItemsFromBand(
  yBandRows: ExpandedCell[][],
  xPositions: number[],
): {
  items: ExtractedYItem[];
  doubleBarCols: number[];
  arrowHintsByInterval: Array<'up' | 'down' | null>;
} {
  const m = xPositions.length;
  const items: ExtractedYItem[] = [];
  const doubleBarCols: number[] = [];
  const arrowHintsByInterval = Array<'up' | 'down' | null>(Math.max(0, m - 1)).fill(null);

  // Filter out pure arrow-only rows when computing top/bottom row indices for values
  const valueRowIndices = yBandRows
    .map((r, idx) => ({
      idx,
      hasValue: r
        .slice(1)
        .some((c) => {
          const clean = stripDollars(normalizeMathFragment(c.text))
            .replace(ANY_ARROW_GLOBAL_RX, '')
            .replace(DOUBLE_BAR_RX, '')
            .trim();
          return clean.length > 0;
        }),
    }))
    .filter((x) => x.hasValue)
    .map((x) => x.idx);

  yBandRows.forEach((row, rIdx) => {
    const valRowOrder = valueRowIndices.indexOf(rIdx);
    const valRowTotal = valueRowIndices.length;

    const dataCells = row.slice(1);
    for (const cell of dataCells) {
      if (cell.hasDoubleLeftBorder) doubleBarCols.push(cell.startCol - 0.5);
      if (cell.hasDoubleRightBorder) doubleBarCols.push(cell.endCol + 0.5);

      const norm = normalizeMathFragment(cell.text);
      if (!norm) continue;

      // Record arrow directions for nearest interval
      if (ARROW_UP_RX.test(norm) || ARROW_DOWN_RX.test(norm)) {
        const dir = ARROW_UP_RX.test(norm) ? 'up' : 'down';
        let bestIv = -1;
        let bestDist = Infinity;
        for (let i = 0; i < m - 1; i++) {
          const mid = (xPositions[i] + xPositions[i + 1]) / 2;
          const d = Math.abs(cell.centerCol - mid);
          if (d < bestDist) {
            bestDist = d;
            bestIv = i;
          }
        }
        if (bestIv >= 0 && !arrowHintsByInterval[bestIv]) {
          arrowHintsByInterval[bestIv] = dir;
        }
      }

      if (isPureArrowText(norm)) continue;

      // Check for double bar inside the cell (e.g. `-\infty || +\infty` or `||`)
      if (DOUBLE_BAR_RX.test(norm)) {
        doubleBarCols.push(cell.centerCol);
        const parts = norm.split(DOUBLE_BAR_RX).map((p) => p.replace(ANY_ARROW_GLOBAL_RX, '').trim());
        if (parts[0]) {
          items.push({
            val: parts[0],
            col: cell.centerCol - 0.15,
            sideHint: 'left',
            vHint: inferVHintFromCell(cell, valRowOrder, valRowTotal),
          });
        }
        if (parts[1]) {
          items.push({
            val: parts[1],
            col: cell.centerCol + 0.15,
            sideHint: 'right',
            vHint: inferVHintFromCell(cell, valRowOrder, valRowTotal),
          });
        }
        continue;
      }

      // Strip embedded arrows while keeping math values
      const cleaned = norm.replace(ANY_ARROW_GLOBAL_RX, ' ').replace(/\s+/g, ' ').trim();
      if (!cleaned) continue;

      // If this is a 2-column table (single wide cell holding all y values separated by spaces/arrows), split into tokens!
      if (dataCells.length === 1 && m >= 2) {
        const inlineToks = splitInlineMathTokens(cleaned);
        if (inlineToks.length >= 2) {
          inlineToks.forEach((tok, idx) => {
            if (DOUBLE_BAR_RX.test(tok)) {
              doubleBarCols.push(idx);
              return;
            }
            const virtualCol =
              inlineToks.length === m
                ? xPositions[idx]
                : xPositions[0] +
                  ((xPositions[m - 1] - xPositions[0]) * idx) / Math.max(1, inlineToks.length - 1);
            items.push({ val: tok, col: virtualCol });
          });
          continue;
        }
      }

      // Check if cell contains two stacked lines representing two limits at a double bar (e.g. `-\infty\n+\infty`)
      const nonEmptyLines = cell.rawLines
        .map((l) => normalizeMathFragment(l).replace(ANY_ARROW_GLOBAL_RX, '').trim())
        .filter((l) => l.length > 0 && !DOUBLE_BAR_RX.test(l));

      if (
        nonEmptyLines.length === 2 &&
        (cell.hasDoubleLeftBorder || cell.hasDoubleRightBorder || /\\infty/.test(nonEmptyLines.join(' ')))
      ) {
        items.push({ val: nonEmptyLines[0], col: cell.centerCol - 0.1, sideHint: 'left', vHint: '+' });
        items.push({ val: nonEmptyLines[1], col: cell.centerCol + 0.1, sideHint: 'right', vHint: '-' });
        continue;
      }

      items.push({
        val: cleaned,
        col: cell.centerCol,
        vHint: inferVHintFromCell(cell, valRowOrder, valRowTotal),
      });
    }
  });

  return { items, doubleBarCols, arrowHintsByInterval };
}

function inferPosForValue(
  val: string,
  leftSign: string,
  rightSign: string,
  side: 'single' | 'left' | 'right',
  vHint?: '+' | '-',
): '+' | '-' {
  const s = stripDollars(normalizeMathFragment(val)).replace(/\s+/g, '');
  // Mathematical certainties first: +\infty is ALWAYS top, -\infty is ALWAYS bottom
  if (/^\+?\\infty$/.test(s)) return '+';
  if (/^-\\infty$/.test(s)) return '-';

  // Calculus monotonicity from derivative sign (infallible for BBT!)
  if (side === 'left') {
    if (leftSign === '+') return '+';
    if (leftSign === '-') return '-';
  } else if (side === 'right') {
    if (rightSign === '+') return '-';
    if (rightSign === '-') return '+';
  } else {
    // Single point: check left & right signs
    if (leftSign === '+' && rightSign === '-') return '+';
    if (leftSign === '-' && rightSign === '+') return '-';
    if (!leftSign && rightSign === '+') return '-';
    if (!leftSign && rightSign === '-') return '+';
    if (!rightSign && leftSign === '+') return '+';
    if (!rightSign && leftSign === '-') return '-';
  }

  // Fallback to geometric hint (row position / vAlign / blank lines)
  if (vHint) return vHint;
  return '+';
}

function buildTkzTabVarEntries(
  yBandRows: ExpandedCell[][],
  xPositions: number[],
  signSlots: string[],
): string[] {
  const m = xPositions.length;
  const { items, doubleBarCols, arrowHintsByInterval } = extractYItemsFromBand(yBandRows, xPositions);

  // Effective sign per interval: prefer y' sign, fall back to arrow direction in y band
  const intervalSign = (iv: number): string => {
    if (iv < 0 || iv >= m - 1) return '';
    const fromDeriv = signSlots[2 * iv + 1];
    if (fromDeriv === '+' || fromDeriv === '-') return fromDeriv;
    const arrow = arrowHintsByInterval[iv];
    if (arrow === 'up') return '+';
    if (arrow === 'down') return '-';
    return '';
  };

  // Mark which x_i indices have a double bar ('D')
  const isDoubleBarAt = Array<boolean>(m).fill(false);
  for (let i = 0; i < m; i++) {
    if (signSlots[2 * i] === 'd') isDoubleBarAt[i] = true;
  }
  for (const dCol of doubleBarCols) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < m; i++) {
      const dist = Math.abs(dCol - xPositions[i]);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestDist <= 1.2) {
      isDoubleBarAt[bestIdx] = true;
    }
  }

  // Group extracted y items to nearest x_i
  const buckets: ExtractedYItem[][] = Array.from({ length: m }, () => []);
  const sortedItems = [...items].sort((a, b) => a.col - b.col);

  // Count how many expected slots we have (each normal x_i has 1, each interior double-bar x_i has 2)
  const expectedSlots: Array<{ xIdx: number; side: 'single' | 'left' | 'right' }> = [];
  for (let i = 0; i < m; i++) {
    if (isDoubleBarAt[i]) {
      if (i > 0) expectedSlots.push({ xIdx: i, side: 'left' });
      if (i < m - 1) expectedSlots.push({ xIdx: i, side: 'right' });
    } else {
      expectedSlots.push({ xIdx: i, side: 'single' });
    }
  }

  if (sortedItems.length === expectedSlots.length) {
    // Exact 1-to-1 sequential match! (Immune to merged/uneven Word column widths!)
    sortedItems.forEach((item, idx) => {
      const slot = expectedSlots[idx];
      buckets[slot.xIdx].push({
        ...item,
        sideHint: slot.side === 'single' ? item.sideHint : slot.side,
      });
    });
  } else {
    // Geometric nearest-column matching
    for (const item of sortedItems) {
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < m; i++) {
        const d = Math.abs(item.col - xPositions[i]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      buckets[bestIdx].push(item);
    }
  }

  const entries: string[] = [];
  for (let i = 0; i < m; i++) {
    const leftSign = intervalSign(i - 1);
    const rightSign = intervalSign(i);
    const bucket = buckets[i];

    if (isDoubleBarAt[i]) {
      const leftItem =
        bucket.find((b) => b.sideHint === 'left') ??
        (bucket.length >= 2 ? bucket[0] : i > 0 && i === m - 1 ? bucket[0] : undefined);
      const rightItem =
        bucket.find((b) => b.sideHint === 'right') ??
        (bucket.length >= 2 ? bucket[1] : i === 0 ? bucket[0] : undefined);

      // If only 1 item at an interior double bar, assign based on column offset relative to xPositions[i]
      let lItem = leftItem;
      let rItem = rightItem;
      if (bucket.length === 1 && i > 0 && i < m - 1 && !lItem && !rItem) {
        if (bucket[0].col <= xPositions[i]) lItem = bucket[0];
        else rItem = bucket[0];
      }

      const hasLeft = i > 0 && Boolean(lItem);
      const hasRight = i < m - 1 && Boolean(rItem);

      if (hasLeft && hasRight && lItem && rItem) {
        const lPos = inferPosForValue(lItem.val, leftSign, rightSign, 'left', lItem.vHint);
        const rPos = inferPosForValue(rItem.val, leftSign, rightSign, 'right', rItem.vHint);
        entries.push(
          `${lPos}D${rPos}/${protectSlashesAndCommasForTkzTab(lItem.val)}/${protectSlashesAndCommasForTkzTab(rItem.val)}`,
        );
      } else if (hasLeft && lItem) {
        const lPos = inferPosForValue(lItem.val, leftSign, rightSign, 'left', lItem.vHint);
        entries.push(`${lPos}D/${protectSlashesAndCommasForTkzTab(lItem.val)}`);
      } else if (hasRight && rItem) {
        const rPos = inferPosForValue(rItem.val, leftSign, rightSign, 'right', rItem.vHint);
        entries.push(`D${rPos}/${protectSlashesAndCommasForTkzTab(rItem.val)}`);
      } else {
        // Fallback when double bar has no explicit limits in table
        const lPos = leftSign === '-' ? '-' : '+';
        const rPos = rightSign === '+' ? '-' : '+';
        if (i === 0) entries.push(`D${rPos}/`);
        else if (i === m - 1) entries.push(`${lPos}D/`);
        else entries.push(`${lPos}D${rPos}/ / `);
      }
      continue;
    }

    if (bucket.length === 0) {
      // Interior point with no explicit y value (e.g. inflection point where arrow passes straight through)
      if (i > 0 && i < m - 1) {
        entries.push('R/');
      } else {
        const pos = inferPosForValue('', leftSign, rightSign, 'single');
        entries.push(`${pos}/`);
      }
      continue;
    }

    const item = bucket[0];
    // Interior point where derivative does NOT change sign and value is missing or arrow goes through
    if (i > 0 && i < m - 1 && leftSign && rightSign && leftSign === rightSign && !item.val.trim()) {
      entries.push('R/');
      continue;
    }

    const pos = inferPosForValue(item.val, leftSign, rightSign, 'single', item.vHint);
    entries.push(`${pos}/${protectSlashesAndCommasForTkzTab(item.val)}`);
  }

  return entries;
}

/**
 * Deterministically detects whether a Word/HTML/LaTeX table is a Vietnamese Mathematics
 * Bảng biến thiên (BBT) or Bảng xét dấu (BXD), and converts it directly into a standard
 * `tkz-tab` TikZ environment (`\begin{tikzpicture}\tkzTabInit...\end{tikzpicture}`).
 *
 * Returns `null` for non-BBT tables (statistics tables, frequency tables, answer keys, etc.)
 * so genuine data tables remain untouched.
 */
export function tryConvertTableToTkzTab(rows: BbtTableCell[][]): string | null {
  if (!rows || rows.length < 2) return null;

  const expanded = rows
    .map((r) => expandRow(r))
    .filter((r) => r.some((c) => c.text.trim().length > 0 || c.hasDoubleLeftBorder || c.hasDoubleRightBorder));

  if (expanded.length < 2) return null;

  // Check Row 0 header label (must be independent variable x / t / u / n)
  const row0Header = expanded[0][0]?.text ?? '';
  if (classifyHeaderLabel(row0Header) !== 'x') return null;

  // Reject immediately if any header cell contains Vietnamese prose words (statistics table!)
  for (const r of expanded) {
    const h = r[0]?.text ?? '';
    if (h.trim() && looksLikeProseHeader(h)) return null;
  }

  // Extract x values from Row 0 (excluding col 0)
  const row0Data = expanded[0].slice(1);
  const xVals: string[] = [];
  const xPositions: number[] = [];

  if (row0Data.length === 1) {
    // 2-column BBT: all x values space-separated in column 1
    const toks = splitInlineMathTokens(row0Data[0].text);
    toks.forEach((tok, idx) => {
      xVals.push(tok);
      xPositions.push(idx + 1);
    });
  } else {
    for (const cell of row0Data) {
      const cleaned = normalizeMathFragment(cell.text);
      if (!cleaned) continue;
      // Reject statistical class intervals like `[0;5)` or `[10;20)`
      if (looksLikeStatInterval(cleaned)) return null;
      // If a single cell holds multiple space-separated x values (e.g. `-\infty   -1`)
      const subToks = splitInlineMathTokens(cleaned);
      if (subToks.length > 1 && row0Data.filter((c) => c.text.trim()).length <= 2) {
        subToks.forEach((tok, idx) => {
          xVals.push(tok);
          xPositions.push(cell.startCol + idx);
        });
      } else {
        xVals.push(cleaned);
        xPositions.push(cell.centerCol);
      }
    }
  }

  if (xVals.length < 2 || xVals.length > 10) return null;
  // Reject if x values contain Vietnamese prose
  if (xVals.some((v) => looksLikeProseHeader(v))) return null;

  // Classify subsequent rows into Sign rows (`Line`) vs Variation band (`Var`)
  const signRows: Array<{ label: string; tokens: PositionedSignToken[] }> = [];
  let yBandStart = -1;
  let yLabel = '$y$';

  for (let r = 1; r < expanded.length; r++) {
    const row = expanded[r];
    const header = row[0]?.text ?? '';
    const headerKind = classifyHeaderLabel(header);
    const dataCells = row.slice(1);
    const signCheck = isSignRow(dataCells);

    if (yBandStart >= 0) {
      // Once inside the y variation band, continuation rows must have empty/merged col 0 or arrow content
      if (headerKind === 'empty' || row[0]?.vMerge === 'continue') {
        continue;
      }
      // Unexpected labeled row after y band -> probably not a standard BBT
      return null;
    }

    if (headerKind === 'deriv') {
      if (!signCheck.valid) return null;
      signRows.push({ label: formatRowHeaderForTkzTab(header), tokens: signCheck.tokens });
      continue;
    }

    if (headerKind === 'expr') {
      if (!signCheck.valid) return null;
      signRows.push({ label: formatRowHeaderForTkzTab(header), tokens: signCheck.tokens });
      continue;
    }

    if (headerKind === 'func') {
      // Could be either a 2-row Bảng xét dấu (signs +/-/0 only) OR the `y`/`f(x)` variation row!
      const hasArrowsOrInfty = dataCells.some(
        (c) =>
          ARROW_UP_RX.test(normalizeMathFragment(c.text)) ||
          ARROW_DOWN_RX.test(normalizeMathFragment(c.text)) ||
          /\\infty/.test(normalizeMathFragment(c.text)),
      );
      if (signCheck.valid && !hasArrowsOrInfty && r === expanded.length - 1) {
        signRows.push({ label: formatRowHeaderForTkzTab(header), tokens: signCheck.tokens });
      } else {
        yBandStart = r;
        yLabel = formatRowHeaderForTkzTab(header);
      }
      continue;
    }

    // Empty col 0 right after a sign row -> treat as continuation of y band if arrows/values exist
    if (headerKind === 'empty' && signRows.length > 0) {
      yBandStart = r;
      yLabel = '$y$';
      continue;
    }

    return null;
  }

  // Must have at least 1 valid sign row (with +/- signs) OR a variation band with arrows/infinity
  if (signRows.length === 0) {
    if (yBandStart < 0) return null;
    const yHasVariationCue = expanded
      .slice(yBandStart)
      .some((r) =>
        r.slice(1).some((c) => {
          const n = normalizeMathFragment(c.text);
          return ARROW_UP_RX.test(n) || ARROW_DOWN_RX.test(n) || /\\infty/.test(n);
        }),
      );
    if (!yHasVariationCue) return null;
  }

  // Build \tkzTabInit row specs and x list
  const initRows: string[] = [`${formatRowHeaderForTkzTab(row0Header)}/1`];
  const tabCommands: string[] = [];
  let lastSignSlots: string[] = Array<string>(2 * xVals.length - 1).fill('');

  for (const sr of signRows) {
    initRows.push(`${sr.label}/1`);
    const slots = buildTkzTabLineSlots(sr.tokens, xPositions);
    lastSignSlots = slots;
    tabCommands.push(`\\tkzTabLine{${slots.join(',')}}`);
  }

  if (yBandStart >= 0) {
    initRows.push(`${yLabel}/2`);
    const yBandRows = expanded.slice(yBandStart);
    const varEntries = buildTkzTabVarEntries(yBandRows, xPositions, lastSignSlots);
    tabCommands.push(`\\tkzTabVar{${varEntries.join(',')}}`);
  }

  const formattedXs = xVals.map((x) => protectSlashesAndCommasForTkzTab(x));

  return [
    '\\begin{tikzpicture}',
    `\\tkzTabInit{${initRows.join(',')}}{${formattedXs.join(',')}}`,
    ...tabCommands,
    '\\end{tikzpicture}',
  ].join('\n');
}

export function tryConvertPlainRowsToTkzTab(rows: string[][]): string | null {
  return tryConvertTableToTkzTab(
    rows.map((r) => r.map((text) => ({ text }))),
  );
}

/** Parses a LaTeX `\begin{tabular}{...}...\end{tabular}` block into `BbtTableCell[][]` (handling `\multicolumn` & `\multirow`). */
function parseTabularToCells(tabularBlock: string): BbtTableCell[][] {
  const start = tabularBlock.indexOf('\\begin{tabular}');
  const end = tabularBlock.lastIndexOf('\\end{tabular}');
  if (start < 0 || end < 0) return [];

  let cursor = start + '\\begin{tabular}'.length;
  const colSpec = readGroup(tabularBlock, cursor);
  if (!colSpec) return [];
  cursor = colSpec[1];

  const body = tabularBlock
    .slice(cursor, end)
    .replace(/\\(hline|toprule|midrule|bottomrule)(?![a-zA-Z])/g, '')
    .replace(/\\cline\{[^{}]*\}/g, '');

  const rawRows = body
    .split(/\\\\(?:\s*\[[^\]]*\])?/)
    .map((r) => r.trim())
    .filter(Boolean);

  const matrix: BbtTableCell[][] = [];
  for (const rawRow of rawRows) {
    // Split on unescaped '&'
    const rawCells: string[] = [];
    let cur = '';
    let depth = 0;
    for (let i = 0; i < rawRow.length; i++) {
      const ch = rawRow[i];
      if (ch === '\\' && i + 1 < rawRow.length) {
        cur += ch + rawRow[i + 1];
        i++;
        continue;
      }
      if (ch === '{') depth++;
      if (ch === '}') depth = Math.max(0, depth - 1);
      if (ch === '&' && depth === 0) {
        rawCells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    rawCells.push(cur.trim());

    const cells: BbtTableCell[] = rawCells.map((rawCell) => {
      let text = rawCell;
      let colSpan = 1;
      let hasDoubleLeftBorder = false;
      let hasDoubleRightBorder = false;

      const mc = /^\\multicolumn(?![a-zA-Z])/.exec(text);
      if (mc) {
        const g1 = readGroup(text, mc[0].length);
        const g2 = g1 && readGroup(text, g1[1]);
        const g3 = g2 && readGroup(text, g2[1]);
        if (g1 && g2 && g3) {
          colSpan = Math.max(1, Number(g1[0].trim()) || 1);
          hasDoubleLeftBorder = /^\s*\|\|/.test(g2[0]);
          hasDoubleRightBorder = /\|\|\s*$/.test(g2[0]);
          text = g3[0].trim();
        }
      }

      const mr = /^\\multirow(?:\s*\[[^\]]*\])?(?![a-zA-Z])/.exec(text);
      if (mr) {
        const g1 = readGroup(text, mr[0].length);
        const g2 = g1 && readGroup(text, g1[1]);
        const g3 = g2 && readGroup(text, g2[1]);
        if (g1 && g2 && g3) {
          text = g3[0].trim();
        }
      }

      return { text, colSpan, hasDoubleLeftBorder, hasDoubleRightBorder };
    });

    if (cells.length > 0) matrix.push(cells);
  }

  return matrix;
}

/**
 * Scans a LaTeX exam source and converts any `\begin{tabular}...\end{tabular}` block
 * that represents a Bảng biến thiên (BBT) or Bảng xét dấu (BXD) directly into
 * a `tkz-tab` TikZ environment (`\begin{tikzpicture}\tkzTabInit...\end{tikzpicture}`).
 * Statistical / frequency data tables are preserved as `\begin{tabular}` untouched.
 */
export function convertBbtTabularsToTkzTab(latex: string): string {
  return latex.replace(/\\begin\{tabular\}[\s\S]*?\\end\{tabular\}/g, (match) => {
    const cells = parseTabularToCells(match);
    const converted = tryConvertTableToTkzTab(cells);
    return converted ?? match;
  });
}
