import type {
  AuditIssue,
  ExamAuditReport,
  ExamDraft,
  ParsedQuestion,
  StudentQuestion,
  UnparsedSegment,
} from '../types/exam';

export const CHOICE_LETTERS = 'ABCD';

export const DEFAULT_EXAM_SRC = `\\begin{ex}
Đạo hàm của hàm số $y=x^3$ là
\\choice{$x^2$}{\\True $3x^2$}{$3x$}{$\\dfrac{x^4}{4}$}
\\end{ex}
\\begin{ex}
Cho $f(x)=x^2-2x$. Xét tính đúng sai.
\\choiceTF{\\True $f(0)=0$}{$f(1)=1$}{\\True $f'(1)=0$}{$f(x)>0,\\ \\forall x$}
\\end{ex}
\\begin{ex}
Giải phương trình $2x-5=0$.
\\shortans{2,5}
\\end{ex}
\\begin{ex}
Cho hàm số có bảng biến thiên và đồ thị sau. Giá trị cực đại bằng
\\begin{tikzpicture}
\\tkzTabInit{$x$/1,$y'$/1,$y$/2}{$-\\infty$,$-1$,$1$,$+\\infty$}
\\tkzTabLine{,+,z,-,z,+,}
\\tkzTabVar{-/$-\\infty$,+/$2$,-/$-2$,+/$+\\infty$}
\\end{tikzpicture}
\\dothi{x^3-3x}{-2.2}{2.2}
\\choice{\\True $2$}{$-2$}{$1$}{$-1$}
\\end{ex}`;

const QUESTION_ENV_NAMES = 'ex|bt|vd';
const QUESTION_ENV_REGEX = new RegExp(
  `\\\\begin\\{\\s*(${QUESTION_ENV_NAMES})\\s*\\}([\\s\\S]*?)\\\\end\\{\\s*\\1\\s*\\}`,
  'gi',
);
const QUESTION_ENV_OPEN_REGEX = new RegExp(`\\\\begin\\{\\s*(${QUESTION_ENV_NAMES})\\s*\\}`, 'gi');
const QUESTION_ENV_CLOSE_REGEX = new RegExp(`\\\\end\\{\\s*(${QUESTION_ENV_NAMES})\\s*\\}`, 'gi');

export function escapeHtml(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function lineNumberAt(src: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < src.length; i++) {
    if (src.charCodeAt(i) === 10) line++;
  }
  return line;
}

/** Reads a balanced `{ ... }` group starting at or after startIndex (skipping whitespace). */
export function readGroup(s: string, startIndex: number): [string, number] | null {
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
      return [s.slice(i + 1, j), j + 1];
    }
  }
  return null;
}

/** Reads an optional `[ ... ]` bracket argument starting at or after startIndex. */
function readBracketArg(s: string, startIndex: number): [string, number] | null {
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
      return [s.slice(i + 1, j), j + 1];
    }
  }
  return null;
}

/** Unwraps formatting commands like \textbf{...}, \textit{...}, \emph{...}, \underline{...} with full nested brace support. */
function unwrapBalancedCommands(s: string, commands: string[]): string {
  const regex = new RegExp(`\\\\(${commands.join('|')})(?![a-zA-Z])`, 'g');
  let out = s;
  let guard = 0;
  while (guard++ < 60) {
    regex.lastIndex = 0;
    const m = regex.exec(out);
    if (!m) break;
    const g = readGroup(out, m.index + m[0].length);
    if (!g) break;
    out = out.slice(0, m.index) + g[0] + out.slice(g[1]);
  }
  return out;
}

/** Extracts and removes \loigiai{...} cleanly using balanced braces without deleting content after it. */
function extractAndStripLoigiai(body: string): { body: string; rawSolution: string } {
  let out = body;
  const extracted: string[] = [];
  let guard = 0;
  while (guard++ < 20) {
    const m = /\\loigiai(?![a-zA-Z])/.exec(out);
    if (!m) break;
    let cursor = m.index + m[0].length;
    const opt = readBracketArg(out, cursor);
    if (opt) cursor = opt[1];
    const g = readGroup(out, cursor);
    if (g) {
      const solPart = g[0].trim();
      if (solPart) extracted.push(solPart);
      out = out.slice(0, m.index) + out.slice(g[1]);
    } else {
      const tail = out.slice(cursor).trim();
      if (tail) extracted.push(tail);
      out = out.slice(0, m.index);
      break;
    }
  }
  return {
    body: out,
    rawSolution: extracted.join('\n\n'),
  };
}

/** Strips unescaped LaTeX line comments (% ...) while preserving exact character offsets and line numbers 1-to-1. */
function stripCommentsPreservingLines(src: string): string {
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

/**
 * Joins soft single line-breaks inside continuous prose paragraphs into spaces
 * while preserving figures (tikzpicture/tabular/\hinh/\dothi/\bieudo), explicit paragraph breaks (\n\n),
 * bullet lists, and removing awkward spaces before punctuation (e.g. "$Oxyz$ ," -> "$Oxyz$,").
 */
function flowContinuousProse(text: string): string {
  const parts = text.split(FIG_REGEX);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        return `\n${part.trim()}\n`;
      }
      // Protect math spans ($...$, $$...$$) so \\ inside \heva / \begin{aligned} is NEVER altered
      const mathSpans: string[] = [];
      const masked = part.replace(/(\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\\])+\$)/g, (m) => {
        mathSpans.push(m);
        return `@@MATH_${mathSpans.length - 1}@@`;
      });

      const paragraphs = masked.split(/\n{2,}/);
      const flowed = paragraphs
        .map((para) => {
          const subLines = para
            .replace(/\\\\(?![a-zA-Z])/g, '\n')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);

          let joined = '';
          for (const line of subLines) {
            if (!joined) {
              joined = line;
            } else if (/^[•\-–]\s/.test(line)) {
              joined += `\n${line}`;
            } else {
              joined += ` ${line}`;
            }
          }

          // Clean stray spaces before punctuation (e.g. "@@MATH_0@@ , cho" -> "@@MATH_0@@, cho")
          return joined
            .replace(/[ \t]{2,}/g, ' ')
            .replace(/([^\s.])\s+([,.;:?!])(?=\s|$)/g, '$1$2')
            .trim();
        })
        .filter(Boolean)
        .join('\n\n');

      return flowed.replace(/@@MATH_(\d+)@@/g, (_, i: string) => mathSpans[Number(i)] ?? '');
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Removes redundant trailing punctuation (".", ";", ",") from exam options
 * (e.g. "$(2; 3; 5)$." -> "$(2; 3; 5)$", "$(2; 3; 5).$" -> "$(2; 3; 5)$"),
 * while safely preserving ellipses ("...") and question marks ("?").
 */
export function stripTrailingOptionPunctuation(opt: string): string {
  let s = opt.trim();
  // Remove trailing punctuation outside $ ... $ (preserve "..." ellipsis)
  s = s.replace(/(?<!\.\.)\s*[.,;]+\s*$/, '').trim();
  // Remove trailing single dot/comma/semicolon accidentally placed right before closing $ (e.g. "$(2;3;5).$")
  s = s.replace(/([^.\s])[.,;]+\$$/, '$1$').trim();
  return s;
}

/**
 * Unwraps common LaTeX box/scaling/alignment wrappers around figures or text inside \immini{}{}
 * (e.g. \scalebox{0.8}{...}, \resizebox{5cm}{!}{...}, \adjustbox{...}{...}, \fbox{...},
 * \begin{minipage}[...]{...}...\end{minipage}, \begin{center}...\end{center}, \centering).
 */
function unwrapFigureWrappers(s: string): string {
  let out = s
    .replace(/\\(begin|end)\{(center|flushleft|flushright)\}/g, '')
    .replace(/\\begin\{minipage\}(?:\s*\[[^\]]*\])*\s*\{[^{}]*\}/g, '')
    .replace(/\\end\{minipage\}/g, '')
    .replace(/\\(centering|hfill|vfill|raggedright|raggedleft)(?![a-zA-Z])/g, '')
    .replace(/\\(vspace|hspace)\*?\s*\{[^{}]*\}/g, '');

  let guard = 0;
  while (guard++ < 30) {
    let changed = false;

    // \scalebox{h}[v]{body} or \scalebox{h}{body}
    const sb = /\\scalebox(?![a-zA-Z])/.exec(out);
    if (sb) {
      let c = sb.index + sb[0].length;
      const g1 = readGroup(out, c);
      if (g1) {
        c = g1[1];
        const opt = readBracketArg(out, c);
        if (opt) c = opt[1];
        const body = readGroup(out, c);
        if (body) {
          out = out.slice(0, sb.index) + body[0] + out.slice(body[1]);
          changed = true;
          continue;
        }
      }
    }

    // \resizebox*{w}{h}{body} or \resizebox{w}{h}{body}
    const rb = /\\resizebox\*?(?![a-zA-Z])/.exec(out);
    if (rb) {
      let c = rb.index + rb[0].length;
      const g1 = readGroup(out, c);
      const g2 = g1 && readGroup(out, g1[1]);
      const body = g2 && readGroup(out, g2[1]);
      if (body) {
        out = out.slice(0, rb.index) + body[0] + out.slice(body[1]);
        changed = true;
        continue;
      }
    }

    // \adjustbox{opts}{body} or \rotatebox[opts]{angle}{body}
    const ab = /\\(adjustbox|rotatebox)(?![a-zA-Z])/.exec(out);
    if (ab) {
      let c = ab.index + ab[0].length;
      const opt = readBracketArg(out, c);
      if (opt) c = opt[1];
      const g1 = readGroup(out, c);
      const body = g1 && readGroup(out, g1[1]);
      if (body) {
        out = out.slice(0, ab.index) + body[0] + out.slice(body[1]);
        changed = true;
        continue;
      }
    }

    // \fbox{body}, \mbox{body}, \framebox[...][...]{body}
    const fb = /\\(fbox|mbox|framebox|makebox)(?![a-zA-Z])/.exec(out);
    if (fb) {
      let c = fb.index + fb[0].length;
      let opt = readBracketArg(out, c);
      while (opt) {
        c = opt[1];
        opt = readBracketArg(out, c);
      }
      const body = readGroup(out, c);
      if (body) {
        out = out.slice(0, fb.index) + body[0] + out.slice(body[1]);
        changed = true;
        continue;
      }
    }

    if (!changed) break;
  }

  return out;
}

function stripBalancedCommandCalls(s: string, commands: string[]): string {
  const rx = new RegExp(`\\\\(?:${commands.join('|')})(?![a-zA-Z])`, 'g');
  let out = s;
  let guard = 0;
  while (guard++ < 40) {
    rx.lastIndex = 0;
    const m = rx.exec(out);
    if (!m) break;
    const g = readGroup(out, m.index + m[0].length);
    if (!g) break;
    out = out.slice(0, m.index) + out.slice(g[1]);
  }
  return out;
}

function cleanLatexText(s: string): string {
  const unwrapped = unwrapFigureWrappers(s);
  const parts = unwrapped.split(FIG_REGEX);
  const cleaned = parts
    .map((part, idx) => {
      // Preserve figure blocks (tikzpicture, tabular, \dothi, \bieudo, \hinh, \includegraphics) untouched
      if (idx % 2 === 1) return `\n${part.trim()}\n`;
      let out = stripBalancedCommandCalls(part, ['usetikzlibrary', 'tikzset'])
        .replace(/\\(begin|end)\{(center|itemize|enumerate|flushleft|flushright)\}/g, '')
        .replace(/\\item\b\s*/g, '\n• ')
        .replace(/\\(noindent|newline|par)\b/g, '\n\n')
        .replace(/\\(medskip|smallskip|bigskip)\b/g, '\n\n');
      out = unwrapBalancedCommands(out, ['textbf', 'textit', 'emph', 'underline', 'textsc']);
      return out;
    })
    .join('');
  return flowContinuousProse(cleaned);
}

const svgLine = (a: number, b: number, c: number, d: number, extra = '') =>
  `<path d="M${a} ${b}L${c} ${d}" ${extra}/>`;

const svgArrow = (a: number, b: number, c: number, d: number) => {
  const t = Math.atan2(d - b, c - a);
  const head = (k: number) => `${c - 10 * Math.cos(t + k)} ${d - 10 * Math.sin(t + k)}`;
  return svgLine(a, b, c, d) + `<path d="M${head(0.4)}L${c} ${d}L${head(-0.4)}"/>`;
};

const svgWrap = (w: number, h: number, body: string) =>
  `<svg class="math-fig" viewBox="0 0 ${w} ${h}" width="${w}">${body}</svg>`;

const svgText = (x: number, y: number, t: string | number) =>
  `<text x="${x}" y="${y}" text-anchor="middle">${escapeHtml(t)}</text>`;

function splitTopLevel(s: string): string[] {
  const result = [''];
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      result[result.length - 1] += c + s[i + 1];
      i++;
      continue;
    }
    depth += c === '{' ? 1 : c === '}' ? -1 : 0;
    if (c === ',' && depth === 0) {
      result.push('');
    } else {
      result[result.length - 1] += c;
    }
  }
  return result.map((x) => x.trim());
}

/** Splits a tkz-tab entry on top-level `/` outside `{...}` and `$...$` math spans. */
function splitTopLevelBySlash(s: string): string[] {
  const result = [''];
  let depth = 0;
  let inMath = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      result[result.length - 1] += c + s[i + 1];
      i++;
      continue;
    }
    if (c === '$') {
      inMath = !inMath;
      result[result.length - 1] += c;
      continue;
    }
    if (!inMath) {
      if (c === '{') depth++;
      else if (c === '}') depth = Math.max(0, depth - 1);
    }
    if (c === '/' && depth === 0 && !inMath) {
      result.push('');
    } else {
      result[result.length - 1] += c;
    }
  }
  return result.map((x) => x.trim());
}

/** Extracts `count` braced `{...}` arguments after `\name[*][optional...]` with balanced brackets and braces. */
function extractCommandArgs(s: string, name: string, count: number): string[] {
  const m = new RegExp(`\\\\${name}\\*?(?![a-zA-Z])`).exec(s);
  if (!m) return [];
  let i = m.index + m[0].length;
  let opt = readBracketArg(s, i);
  while (opt) {
    i = opt[1];
    opt = readBracketArg(s, i);
  }
  const res: string[] = [];
  let g: [string, number] | null;
  while (res.length < count && (g = readGroup(s, i))) {
    res.push(g[0]);
    i = g[1];
  }
  return res;
}

/** Extracts all occurrences of a tkz-tab command `\name[*][opt]{arg1}...{argN}` in order. */
function extractAllCommandCalls(
  s: string,
  names: string[],
): Array<{ name: string; opt: string; args: string[]; index: number }> {
  const rx = new RegExp(`\\\\(${names.join('|')})\\*?(?![a-zA-Z])`, 'g');
  const calls: Array<{ name: string; opt: string; args: string[]; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = rx.exec(s))) {
    const name = m[1];
    let cursor = m.index + m[0].length;
    let optStr = '';
    let opt = readBracketArg(s, cursor);
    while (opt) {
      optStr = optStr ? `${optStr},${opt[0]}` : opt[0];
      cursor = opt[1];
      opt = readBracketArg(s, cursor);
    }
    const maxArgs =
      name === 'tkzTabVal' ? 5 : name === 'tkzTabIma' ? 4 : name === 'tkzTab' ? 4 : 1;
    const args: string[] = [];
    let g: [string, number] | null;
    while (args.length < maxArgs && (g = readGroup(s, cursor))) {
      args.push(g[0]);
      cursor = g[1];
    }
    if (args.length > 0) {
      calls.push({ name, opt: optStr, args, index: m.index });
    }
  }
  return calls;
}

function renderVariationTable(rawInput: string): string {
  // Strip LaTeX % comments first so `\tkzTabInit[...]%` or `{$x$/1,...}%` never break argument parsing
  const s = stripCommentsPreservingLines(rawInput);

  let rows: string[] | undefined;
  let xs: string[] | undefined;
  const lines: Array<[string, string[]]> = [];
  const imaCalls: Array<{ c1: number; c2: number; c3: number; val: string }> = [];
  const valCalls: Array<{ c1: number; c2: number; pos: number; xVal: string; yVal: string }> = [];

  const initArgs = extractCommandArgs(s, 'tkzTabInit', 2);
  if (initArgs.length >= 2) {
    rows = splitTopLevel(initArgs[0]);
    xs = splitTopLevel(initArgs[1]);
    const bodyCalls = extractAllCommandCalls(s, [
      'tkzTabLine',
      'tkzTabVar',
      'tkzTabIma',
      'tkzTabVal',
    ]);
    for (const call of bodyCalls) {
      if (call.name === 'tkzTabLine') {
        lines.push(['Line', splitTopLevel(call.args[0] || '')]);
      } else if (call.name === 'tkzTabVar') {
        lines.push(['Var', splitTopLevel(call.args[0] || '')]);
      } else if (call.name === 'tkzTabIma' && call.args.length >= 4) {
        imaCalls.push({
          c1: Number(call.args[0].trim()),
          c2: Number(call.args[1].trim()),
          c3: Number(call.args[2].trim()),
          val: call.args[3].trim(),
        });
      } else if (call.name === 'tkzTabVal' && call.args.length >= 5) {
        valCalls.push({
          c1: Number(call.args[0].trim()),
          c2: Number(call.args[1].trim()),
          pos: Number(call.args[2].trim()),
          xVal: call.args[3].trim(),
          yVal: call.args[4].trim(),
        });
      }
    }
  } else {
    // Support 1-command shorthand `\tkzTab[opts]{rows}{xs}{line}{var}` (or 3-arg without var)
    const tabArgs = extractCommandArgs(s, 'tkzTab', 4);
    if (tabArgs.length >= 3) {
      rows = splitTopLevel(tabArgs[0]);
      xs = splitTopLevel(tabArgs[1]);
      if (tabArgs[2]?.trim()) lines.push(['Line', splitTopLevel(tabArgs[2])]);
      if (tabArgs[3]?.trim()) lines.push(['Var', splitTopLevel(tabArgs[3])]);
    }
  }

  if (!rows || !xs || xs.length === 0) return '';

  const leftColW = 76;
  const colStep = xs.length >= 6 ? 104 : 118;
  const firstColX = leftColW + 38;
  const X = (i: number) => firstColX + i * colStep;
  const W = Math.round(X(xs.length - 1) + 54);
  let y = 46;
  let g = '';
  let htmlOverlay = '';
  let needsHatchPattern = false;

  const formatCellHtml = (rawVal: string): string => {
    const trimmed = rawVal.trim();
    if (!trimmed) return '';
    // Keep pure Vietnamese text (no LaTeX backslash or $) as plain crisp text
    const hasMathCue = /[\$\\^_{}]/.test(trimmed);
    const hasViet =
      /[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/i.test(trimmed);
    if (!hasMathCue && hasViet) {
      return escapeHtml(trimmed);
    }
    const inner = trimmed.replace(/\$/g, '').trim();
    if (!inner) return '';
    return `\\(${escapeHtml(inner)}\\)`;
  };

  const cell = (cx: number, cy: number, val?: string, withBgHalo = false) => {
    if (!val) return;
    const content = formatCellHtml(val);
    if (!content) return;
    const haloStyle = withBgHalo
      ? ';background:var(--bbt-halo,rgba(255,255,255,0.92));padding:1px 4px;border-radius:4px'
      : '';
    htmlOverlay += `<span style="left:${cx.toFixed(1)}px;top:${cy.toFixed(1)}px${haloStyle}">${content}</span>`;
  };
  const doubleBars = (x: number, a: number, b: number) => {
    g += svgLine(x - 3, a, x - 3, b) + svgLine(x + 3, a, x + 3, b);
  };
  const hatchedRect = (x1: number, y1: number, x2: number, y2: number) => {
    if (x2 <= x1 || y2 <= y1) return;
    needsHatchPattern = true;
    g += `<rect x="${x1.toFixed(1)}" y="${y1.toFixed(1)}" width="${(x2 - x1).toFixed(1)}" height="${(y2 - y1).toFixed(1)}" fill="url(#bbt-hatch)" stroke="none"/>`;
  };

  cell(leftColW / 2, 23, splitTopLevelBySlash(rows[0] || '')[0]);
  xs.forEach((v, i) => cell(X(i), 23, v));

  // Track last Var row node geometry for \tkzTabIma / \tkzTabVal overlays
  const lastVarNodes: Array<{
    x: number;
    leftY: number | null;
    rightY: number | null;
    D: boolean;
  }> = [];

  lines.forEach(([type, vals], r) => {
    const H = type === 'Var' ? 106 : 46;
    g += svgLine(1, y, W - 1, y);
    cell(leftColW / 2, y + H / 2, splitTopLevelBySlash(rows?.[r + 1] || '')[0]);

    if (type === 'Line') {
      vals.forEach((entry, k) => {
        const x = X(k / 2);
        const norm = entry.replace(/^\$|\$$/g, '').trim();
        if (!norm) return;

        if (norm === 'd' || norm === '||' || norm === '\\parallel') {
          doubleBars(x, y, y + H);
        } else if (norm === 'dh' || norm === 'dH') {
          doubleBars(x, y, y + H);
          const xEnd = k / 2 + 1 <= xs!.length - 1 ? X(k / 2 + 1) : W - 2;
          hatchedRect(x + 3, y + 1, xEnd, y + H - 1);
        } else if (norm === 'hd' || norm === 'Hd') {
          doubleBars(x, y, y + H);
          const xStart = k / 2 - 1 >= 0 ? X(k / 2 - 1) : leftColW + 1;
          hatchedRect(xStart, y + 1, x - 3, y + H - 1);
        } else if (norm === 'h' || norm === 'H') {
          if (k % 2 === 1) {
            const x1 = Math.max(leftColW + 1, X((k - 1) / 2));
            const x2 = Math.min(W - 2, X((k + 1) / 2));
            hatchedRect(x1, y + 1, x2, y + H - 1);
          } else {
            hatchedRect(Math.max(leftColW + 1, x - 14), y + 1, Math.min(W - 2, x + 14), y + H - 1);
          }
        } else if (norm === 'z' || norm === '0') {
          g += svgLine(x, y, x, y + H / 2 - 11, 'stroke-dasharray="4"');
          g += svgLine(x, y + H / 2 + 11, x, y + H, 'stroke-dasharray="4"');
          cell(x, y + H / 2, '0');
        } else if (norm === 't') {
          g += svgLine(x, y, x, y + H, 'stroke-dasharray="4"');
        } else {
          cell(x, y + H / 2, entry);
        }
      });
    } else {
      lastVarNodes.length = 0;
      let prev: { x: number; y: number; D: boolean } | null = null;
      vals.forEach((entry, i) => {
        const parts = splitTopLevelBySlash(entry);
        const pos = (parts[0] || '').trim();
        const a = parts[1] ?? '';
        const b = parts[2] ?? '';
        const x = X(i);

        if (!pos || /^R$/i.test(pos)) {
          lastVarNodes[i] = { x, leftY: null, rightY: null, D: false };
          return;
        }

        const hasHatch = /H/i.test(pos);
        const hasD = /D/i.test(pos);
        const dParts = hasD ? pos.split(/D/i) : [pos, pos];
        const leftToken = dParts[0] || '';
        const rightToken = hasD ? dParts[1] || '' : leftToken;
        const leftSign = leftToken.includes('+') ? '+' : leftToken.includes('-') ? '-' : '';
        const rightSign = rightToken.includes('+') ? '+' : rightToken.includes('-') ? '-' : '';

        const Y = (sign: string) => (sign === '+' ? y + 22 : y + H - 22);
        const leftY = leftSign ? Y(leftSign) : null;
        const rightY = rightSign ? Y(rightSign) : null;

        lastVarNodes[i] = { x, leftY, rightY, D: hasD };

        if (hasD) {
          doubleBars(x, y, y + H);
          if (leftSign && leftY !== null) cell(x - 26, leftY, a);
          if (rightSign && rightY !== null) cell(x + 26, rightY, leftSign ? b : a);
        } else if (leftSign && leftY !== null) {
          cell(x, leftY, a);
        }

        if (prev && leftSign && leftY !== null) {
          const sx = prev.x + (prev.D ? 44 : 24);
          const ex = x - (hasD ? 44 : 24);
          if (ex > sx + 8) {
            g += svgArrow(sx, prev.y, ex, leftY);
          } else {
            g += svgArrow(prev.x + 14, prev.y, x - 14, leftY);
          }
        }

        if (hasHatch && i + 1 < xs!.length) {
          const hx1 = hasD ? x + 3 : x;
          const hx2 = X(i + 1);
          hatchedRect(hx1, y + 1, hx2, y + H - 1);
          prev = null;
        } else {
          prev = rightSign && rightY !== null ? { x, y: rightY, D: hasD } : null;
        }
      });

      // Render \tkzTabIma{c1}{c2}{c3}{val} intermediate value labels on arrows
      for (const ima of imaCalls) {
        const n1 = lastVarNodes[ima.c1 - 1];
        const n2 = lastVarNodes[ima.c2 - 1];
        if (!n1 || !n2 || n1.rightY === null || n2.leftY === null) continue;
        const ix = X(ima.c3 - 1);
        const denom = n2.x - n1.x;
        const t = denom !== 0 ? Math.max(0.12, Math.min(0.88, (ix - n1.x) / denom)) : 0.5;
        const iy = n1.rightY + t * (n2.leftY - n1.rightY);
        cell(ix, iy, ima.val, true);
      }

      // Render \tkzTabVal{c1}{c2}{pos}{xVal}{yVal} interpolated points
      for (const tv of valCalls) {
        const n1 = lastVarNodes[tv.c1 - 1];
        const n2 = lastVarNodes[tv.c2 - 1];
        if (!n1 || !n2 || n1.rightY === null || n2.leftY === null) continue;
        const t = Number.isFinite(tv.pos) ? Math.max(0.12, Math.min(0.88, tv.pos)) : 0.5;
        const ix = n1.x + t * (n2.x - n1.x);
        const iy = n1.rightY + t * (n2.leftY - n1.rightY);
        if (tv.xVal) cell(ix, 23, tv.xVal);
        if (tv.yVal) cell(ix, iy, tv.yVal, true);
      }
    }
    y += H;
  });

  const defs = needsHatchPattern
    ? `<defs><pattern id="bbt-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="currentColor" stroke-opacity="0.28" stroke-width="2"/></pattern></defs>`
    : '';
  g = defs + g + `<rect x="1" y="1" width="${W - 2}" height="${y - 2}"/>` + svgLine(leftColW, 1, leftColW, y - 1);
  return `<div class="overflow-x-auto"><div class="math-bbt" style="width:${W}px;height:${y}px">${svgWrap(W, y, g)}${htmlOverlay}</div></div>`;
}

function renderFunctionGraph(expr: string, aRaw: string, bRaw: string): string {
  const a = Number(aRaw);
  const b = Number(bRaw);
  if (
    !(b > a) ||
    b - a > 100 ||
    !/^([0-9x+\-*/^(). ]|sin|cos|tan|sqrt|abs|ln|log|exp|pi|e)+$/.test(expr)
  ) {
    throw new Error('Invalid graph expression');
  }

  const jsExpr = expr
    .replace(/ /g, '')
    .replace(/(\d)(?=[x(sctalep])/g, '$1*')
    .replace(/([x)])(?=[x(])/g, '$1*')
    .replace(/sin|cos|tan|sqrt|abs|exp|ln|log|pi|e/g, (n) => {
      const map: Record<string, string> = { ln: 'log', log: 'log10', pi: 'PI', e: 'E' };
      return `Math.${map[n] || n}`;
    })
    .replace(/(x|\d+(?:\.\d+)?|\([^()]*\))\^(-?\d+)/g, 'Math.pow($1,$2)');

  const fn = Function('x', `return ${jsExpr}`) as (x: number) => number;
  const pts: Array<[number, number]> = Array.from({ length: 601 }, (_, i) => {
    const x = a + ((b - a) * i) / 600;
    return [x, fn(x)];
  });
  const finiteYs = pts.map((p) => p[1]).filter(Number.isFinite);

  const lo = Math.max(-10, Math.min(0, ...finiteYs)) - 0.5;
  const hi = Math.min(10, Math.max(0, ...finiteYs)) + 0.5;
  const left = Math.min(a, 0) - 0.5;
  const right = Math.max(b, 0) + 0.5;
  const W = 420;
  const H = 320;
  const X = (x: number) => ((x - left) / (right - left)) * W;
  const Y = (y: number) => H - ((y - lo) / (hi - lo)) * H;

  let g =
    svgArrow(0, Y(0), W - 2, Y(0)) +
    svgArrow(X(0), H, X(0), 2) +
    svgText(W - 10, Y(0) - 8, 'x') +
    svgText(X(0) + 12, 14, 'y') +
    svgText(X(0) - 10, Y(0) + 16, 'O');

  const step = (span: number) => Math.max(1, Math.ceil(span / 12));
  for (const [axis, minVal, maxVal] of [
    [0, left, right],
    [1, lo, hi],
  ] as Array<[number, number, number]>) {
    for (let k = Math.ceil(minVal + 0.3); k < maxVal - 0.3; k += step(maxVal - minVal)) {
      if (!k) continue;
      g += axis
        ? svgLine(X(0) - 4, Y(k), X(0) + 4, Y(k)) + svgText(X(0) - 14, Y(k) + 4, k)
        : svgLine(X(k), Y(0) - 4, X(k), Y(0) + 4) + svgText(X(k), Y(0) + 18, k);
    }
  }

  let pathD = '';
  let drawing = false;
  let prevY = 0;
  const maxJump = (hi - lo) * 0.45;
  for (const [x, y] of pts) {
    if (Number.isFinite(y) && y >= lo && y <= hi) {
      if (drawing && Math.abs(y - prevY) > maxJump) {
        drawing = false;
      }
      pathD += `${drawing ? 'L' : 'M'}${X(x).toFixed(1)} ${Y(y).toFixed(1)}`;
      drawing = true;
      prevY = y;
    } else {
      drawing = false;
    }
  }

  return svgWrap(W, H, g + `<path d="${pathD}" style="stroke-width:3;stroke-linejoin:round"/>`);
}

function renderBarChart(spec: string): string {
  const entries = spec.split(',').map((x) => x.split(':'));
  const max = Math.max(...entries.map((x) => Number(x[1]) || 0), 1);
  const W = entries.length * 70 + 20;

  const bars = entries
    .map(([label, val], i) => {
      const h = ((Number(val) || 0) / max) * 180;
      const x = 20 + i * 70;
      return (
        `<rect x="${x}" y="${210 - h}" width="46" height="${h}" style="fill:var(--accent);fill-opacity:0.45"/>` +
        svgText(x + 23, 202 - h, val ?? '') +
        svgText(x + 23, 230, (label ?? '').trim())
      );
    })
    .join('');

  return svgWrap(W, 240, bars + svgLine(8, 210, W - 4, 210));
}

function parseTableCells(s: string): string[][] {
  const rows: string[][] = [['']];
  let depth = 0;
  let inMath = false;
  for (let i = 0; i < s.length; i++) {
    let c = s[i];
    const row = rows[rows.length - 1];
    if (c === '\\') {
      const next = s[++i] || '';
      if (next === '\\' && depth === 0 && !inMath) {
        rows.push(['']);
        const opt = /^\s*\[[^\]]*\]/.exec(s.slice(i + 1));
        if (opt) i += opt[0].length;
        continue;
      }
      c += next;
    } else if (c === '$') {
      inMath = !inMath;
    } else if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
    } else if (c === '&' && depth === 0 && !inMath) {
      row.push('');
      continue;
    }
    row[row.length - 1] += c;
  }
  return rows.map((r) => r.map((x) => x.trim()));
}

function renderLatexTable(raw: string): string {
  const sp = readGroup(raw, raw.indexOf('}') + 1);
  if (!sp) throw new Error('Thiếu định dạng cột cho bảng tabular');
  const alignList = sp[0].replace(/[pmb]\{[^{}]*\}/g, 'l').match(/[lcr]/g) || [];
  const alignMap: Record<string, string> = { l: 'left', c: 'center', r: 'right' };
  const hasBorder = sp[0].includes('|') || raw.includes('\\hline');
  const rowSpans: Record<number, number> = {};

  const body = raw
    .slice(sp[1], raw.lastIndexOf('\\end'))
    .replace(/\\hline|\\cline\s*\{[^{}]*\}/g, '');

  const trList = parseTableCells(body)
    .filter((r) => r.length > 1 || r[0])
    .map((r) => {
      let col = 0;
      const tds = r
        .map((val) => {
          const k = col;
          let cs = 1;
          let rs = 1;
          let a = alignList[k] || 'c';
          let cellText = val;

          const mc = /^\\multicolumn/.exec(cellText);
          if (mc) {
            const n = readGroup(cellText, mc[0].length);
            const s = n && readGroup(cellText, n[1]);
            const t = s && readGroup(cellText, s[1]);
            if (n && s && t) {
              cs = Number(n[0]) || 1;
              a = (s[0].match(/[lcr]/) || ['c'])[0];
              cellText = t[0];
            }
          }
          col += cs;
          if (rowSpans[k] > 0) {
            rowSpans[k]--;
            return '';
          }
          const mr = /^\\multirow(\[[^\]]*\])?/.exec(cellText);
          if (mr) {
            const n = readGroup(cellText, mr[0].length);
            const w = n && readGroup(cellText, n[1]);
            const t = w && readGroup(cellText, w[1]);
            if (n && w && t) {
              rs = Math.abs(Number(n[0])) || 1;
              rowSpans[k] = rs - 1;
              cellText = t[0];
            }
          }
          return `<td colspan="${cs}" rowspan="${rs}" style="text-align:${alignMap[a]}">${renderRichMathHtml(cellText)}</td>`;
        })
        .join('');
      return `<tr>${tds}</tr>`;
    });

  return `<div class="overflow-x-auto"><table class="math-tb ${hasBorder ? 'bd' : ''}">${trList.join('')}</table></div>`;
}

function evalSafeTikzExpr(rawExpr: string, xVal: number, tikzDegrees = false): number {
  let expr = rawExpr
    .replace(/\\x\b/g, 'x')
    .replace(/\\pi\b/g, 'pi')
    .replace(/\s+/g, '');
  if (tikzDegrees) {
    // Support explicit radian suffix like sin(pi/3 r) or cos(0.5r) before degree conversion
    expr = expr.replace(/\b(sin|cos|tan)\(([^()]+)r\)/gi, (_, fn: string, arg: string) => {
      return `r${fn.toLowerCase()}(${arg})`;
    });
  }
  if (!/^([0-9x+\-*/^().]|r?sin|r?cos|r?tan|sqrt|abs|ln|log|exp|pi|e)+$/i.test(expr)) {
    return NaN;
  }
  const radFn = (fn: string) =>
    tikzDegrees ? `((a)=>Math.${fn}((a)*Math.PI/180))` : `Math.${fn}`;
  let jsExpr = expr
    .replace(/(\d)(?=[x(sctaler])/gi, '$1*')
    .replace(/([x)])(?=[x(])/g, '$1*')
    .replace(/rsin|rcos|rtan|sin|cos|tan|sqrt|abs|exp|ln|log|pi|e/gi, (rawTok) => {
      const n = rawTok.toLowerCase();
      if (n === 'rsin') return 'Math.sin';
      if (n === 'rcos') return 'Math.cos';
      if (n === 'rtan') return 'Math.tan';
      if (n === 'sin' || n === 'cos' || n === 'tan') return radFn(n);
      const map: Record<string, string> = { ln: 'log', log: 'log10', pi: 'PI', e: 'E' };
      return `Math.${map[n] || n}`;
    });
  // Support chained/nested powers like (\x)^3, x^2, (x-1)^2
  for (let i = 0; i < 4; i++) {
    const next = jsExpr.replace(
      /(x|\d+(?:\.\d+)?|\([^()]*\))\^(-?\d+(?:\.\d+)?|\([^()]*\))/g,
      'Math.pow($1,$2)',
    );
    if (next === jsExpr) break;
    jsExpr = next;
  }
  try {
    const fn = Function('x', `return ${jsExpr}`) as (x: number) => number;
    return fn(xVal);
  } catch {
    return NaN;
  }
}

/** Expands simple TikZ \foreach loops (e.g. \foreach \x in {-1,1,2}{...} or \foreach \x/\g in {-1/below,2/above} \draw ...;) */
function expandTikzForeach(body: string): string {
  let out = body;
  let guard = 0;
  while (guard++ < 20) {
    const m = /\\foreach\s+((?:\\[a-zA-Z]+\s*\/\s*)*\\[a-zA-Z]+)\s+in\s*\{/.exec(out);
    if (!m) break;
    const vars = m[1]
      .split('/')
      .map((v) => v.trim())
      .filter(Boolean);
    const listStart = m.index + m[0].length - 1;
    const listGrp = readGroup(out, listStart);
    if (!listGrp) break;

    let cursor = listGrp[1];
    while (cursor < out.length && /\s/.test(out[cursor])) cursor++;

    let loopBody = '';
    let endCursor = cursor;
    if (out[cursor] === '{') {
      const bGrp = readGroup(out, cursor);
      if (!bGrp) break;
      loopBody = bGrp[0];
      endCursor = bGrp[1];
    } else {
      // Single unbraced statement ending at top-level ';'
      let depth = 0;
      let j = cursor;
      for (; j < out.length; j++) {
        if (out[j] === '\\') {
          j++;
          continue;
        }
        if (out[j] === '{') depth++;
        if (out[j] === '}') depth = Math.max(0, depth - 1);
        if (out[j] === ';' && depth === 0) {
          j++;
          break;
        }
      }
      loopBody = out.slice(cursor, j);
      endCursor = j;
    }

    // Parse item list including arithmetic ranges like {-2,...,3} or {-2,-1,...,3}
    const rawItems = splitTopLevel(listGrp[0]).filter(Boolean);
    const items: string[] = [];
    for (let i = 0; i < rawItems.length && items.length < 40; i++) {
      if (rawItems[i] === '...' && i > 0 && i + 1 < rawItems.length) {
        const endVal = Number(rawItems[i + 1]);
        const prevVal = Number(items[items.length - 1]);
        const step =
          items.length >= 2 && Number.isFinite(Number(items[items.length - 2]))
            ? prevVal - Number(items[items.length - 2])
            : endVal >= prevVal
              ? 1
              : -1;
        if (Number.isFinite(endVal) && Number.isFinite(prevVal) && step !== 0) {
          let cur = prevVal + step;
          let steps = 0;
          while (
            steps++ < 40 &&
            items.length < 40 &&
            ((step > 0 && cur <= endVal + 1e-6) || (step < 0 && cur >= endVal - 1e-6))
          ) {
            items.push(String(Number(cur.toFixed(4))));
            cur += step;
          }
          i++; // skip endVal already emitted
          continue;
        }
      }
      items.push(rawItems[i]);
    }

    const expanded = items
      .map((item) => {
        const vals = vars.length > 1 ? item.split('/').map((x) => x.trim()) : [item.trim()];
        let inst = loopBody;
        vars.forEach((v, idx) => {
          const val = vals[idx] ?? '';
          const escapedVar = v.replace(/\\/g, '\\\\');
          inst = inst.replace(new RegExp(`${escapedVar}(?![a-zA-Z])`, 'g'), val);
        });
        return inst;
      })
      .join('\n');

    out = out.slice(0, m.index) + expanded + out.slice(endCursor);
  }
  return out;
}

function splitTikzStatements(body: string): string[] {
  const stmts: string[] = [];
  let cur = '';
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\') {
      cur += ch + (body[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === '{') depth++;
    if (ch === '}') depth = Math.max(0, depth - 1);
    if (ch === ';' && depth === 0) {
      if (cur.trim()) stmts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) stmts.push(cur.trim());
  return stmts;
}

function readParenGroup(s: string, startIndex: number): [string, number] | null {
  let i = startIndex;
  while (i < s.length && /\s/.test(s[i])) i++;
  if (s[i] !== '(') return null;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '(') depth++;
    if (s[j] === ')' && --depth === 0) {
      return [s.slice(i + 1, j), j + 1];
    }
  }
  return null;
}

const TIKZ_UNIT_FACTORS: Record<string, number> = {
  cm: 1,
  mm: 0.1,
  pt: 0.03527,
  em: 0.35,
  ex: 0.16,
  in: 2.54,
};

function stripOuterBraces(raw: string): string {
  let s = raw.trim();
  while (s.startsWith('{') && s.endsWith('}')) {
    const grp = readGroup(s, 0);
    if (!grp || grp[1] !== s.length) break;
    s = grp[0].trim();
  }
  return s;
}

function evalSimpleNumber(raw: string): number {
  let s = stripOuterBraces(raw);
  if (!s) return NaN;
  // Convert TikZ length units (cm, mm, pt, em, ex, in) into standard TikZ cm units
  s = s.replace(
    /([+-]?\d*\.?\d+)\s*(cm|mm|pt|em|ex|in)\b/gi,
    (_, num: string, unit: string) => {
      const f = TIKZ_UNIT_FACTORS[unit.toLowerCase()] ?? 1;
      return String(Number(num) * f);
    },
  );
  const direct = Number(s);
  if (Number.isFinite(direct)) return direct;
  return evalSafeTikzExpr(s, 0, true);
}

function parseShiftOption(
  opts: string,
  coords?: Map<string, [number, number]>,
  nodeBoxes?: Map<string, { hw: number; hh: number }>,
): [number, number] {
  let dx = 0;
  let dy = 0;
  const xM = /\bxshift\s*=\s*([^,\]]+)/i.exec(opts);
  if (xM) {
    const v = evalSimpleNumber(xM[1]);
    if (Number.isFinite(v)) dx += v;
  }
  const yM = /\byshift\s*=\s*([^,\]]+)/i.exec(opts);
  if (yM) {
    const v = evalSimpleNumber(yM[1]);
    if (Number.isFinite(v)) dy += v;
  }
  const shiftM = /(?<![xy])\bshift\s*=\s*\{/i.exec(opts);
  if (shiftM) {
    const grp = readGroup(opts, shiftM.index + shiftM[0].length - 1);
    if (grp) {
      const pGrp = readParenGroup(grp[0], 0);
      if (pGrp) {
        const pt = resolveTikzCoord(pGrp[0], coords ?? new Map(), null, nodeBoxes);
        if (pt) {
          dx += pt[0];
          dy += pt[1];
        }
      }
    }
  }
  return [dx, dy];
}

/**
 * Full recursive-descent parser for TikZ `\usetikzlibrary{calc}` expressions inside `($ ... $)`:
 * - Vector sums & differences: `$(A) + (B) - (C)$`, unary `$-(A)$`
 * - Scalar multipliers & divisors: `$0.5*(A) + 0.5*(B)$`, `$(1/3)*(A)$`, `$(A)*2$`, `$(A)/2$`
 * - Partway ratio modifiers: `$(A)!0.5!(B)$`, `$(A)!1/3!(B)$`, `$(A)!-0.25!(B)$`
 * - Distance length modifiers: `$(A)!2cm!(B)$`, `$(A)!-15mm!(B)$`, `$(A)!20pt!(B)$`
 * - Orthogonal projection modifiers: `$(A)!(P)!(B)$`
 * - Angle rotation modifiers: `$(A)!1!90:(B)$`, `$(A)!2cm!-90:(B)$`, `$(A)!(P)!45:(B)$`
 * - Chained & nested modifiers: `$(A)!0.5!(B)!1!90:(B)$`, `$2*($(A)!0.5!(B)$) - (C)$`
 */
function resolveTikzCalcExpr(
  expr: string,
  coords: Map<string, [number, number]>,
  nodeBoxes?: Map<string, { hw: number; hh: number }>,
  depth = 0,
): [number, number] | null {
  if (depth > 16) return null;
  const s = expr.trim();
  if (!s) return null;
  let pos = 0;

  const skipWs = () => {
    while (pos < s.length && /\s/.test(s[pos])) pos++;
  };

  const readScalarBeforeStar = (): number | null => {
    const start = pos;
    let pDepth = 0;
    let bDepth = 0;
    let i = pos;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '(') pDepth++;
      else if (ch === ')') {
        if (pDepth === 0) break;
        pDepth--;
      } else if (ch === '{') bDepth++;
      else if (ch === '}') {
        if (bDepth === 0) break;
        bDepth--;
      } else if (pDepth === 0 && bDepth === 0) {
        if (ch === '*') {
          const scalarStr = s.slice(start, i).trim();
          const unwrapped = scalarStr.startsWith('(') && scalarStr.endsWith(')')
            ? scalarStr.slice(1, -1).trim()
            : scalarStr;
          // Do not misinterpret a named coordinate like `(x)` or `(A)` as scalar `x=0`
          if (!unwrapped || coords.has(unwrapped) || /^x$/i.test(unwrapped)) {
            return null;
          }
          const val = evalSimpleNumber(scalarStr);
          if (Number.isFinite(val)) {
            pos = i + 1;
            return val;
          }
          return null;
        }
        if (ch === '!' || ch === '+' || ch === '-' || ch === '$') {
          if (ch === '+' || ch === '-') {
            // Allow leading sign or scientific notation inside scalar
            const prev = s.slice(start, i).trimEnd();
            if (!prev || /[*\/eE(]$/.test(prev)) {
              i++;
              continue;
            }
          }
          break;
        }
      }
      i++;
    }
    return null;
  };

  const readTrailingScalar = (): { op: '*' | '/'; val: number } | null => {
    skipWs();
    const op = s[pos];
    if (op !== '*' && op !== '/') return null;
    const saved = pos;
    pos++;
    skipWs();
    const start = pos;
    let pDepth = 0;
    let bDepth = 0;
    while (pos < s.length) {
      const ch = s[pos];
      if (ch === '(') pDepth++;
      else if (ch === ')') {
        if (pDepth === 0) break;
        pDepth--;
      } else if (ch === '{') bDepth++;
      else if (ch === '}') {
        if (bDepth === 0) break;
        bDepth--;
      } else if (pDepth === 0 && bDepth === 0) {
        if (ch === '+' || ch === '-') {
          const prev = s.slice(start, pos).trimEnd();
          if (prev && !/[*\/eE(]$/.test(prev)) break;
        } else if (ch === '*' || ch === '/' || ch === '!') {
          // Allow chaining scalar*scalar like (A)*2*3? Break so loop handles each factor
          break;
        }
      }
      pos++;
    }
    const rawVal = s.slice(start, pos).trim();
    const val = evalSimpleNumber(rawVal);
    if (!Number.isFinite(val) || (op === '/' && Math.abs(val) < 1e-12)) {
      pos = saved;
      return null;
    }
    return { op, val };
  };

  const parseSingleCoord = (): [number, number] | null => {
    skipWs();
    if (s[pos] === '$') {
      const closeDollar = s.indexOf('$', pos + 1);
      if (closeDollar > pos) {
        const sub = s.slice(pos + 1, closeDollar);
        pos = closeDollar + 1;
        return resolveTikzCalcExpr(sub, coords, nodeBoxes, depth + 1);
      }
    }
    if (s[pos] === '(') {
      const grp = readParenGroup(s, pos);
      if (!grp) return null;
      pos = grp[1];
      const inner = grp[0].trim();
      if (inner.startsWith('$') && inner.endsWith('$')) {
        return resolveTikzCalcExpr(inner.slice(1, -1), coords, nodeBoxes, depth + 1);
      }
      // If inner itself has top-level calc operators like ((A)!0.5!(B)) or ((A)+(B)), recurse
      const direct = resolveTikzCoord(inner, coords, null, nodeBoxes);
      if (direct) return direct;
      if (inner.includes('!') || /\)\s*[+\-*\/]/.test(inner) || /\*\s*\(/.test(inner)) {
        return resolveTikzCalcExpr(inner, coords, nodeBoxes, depth + 1);
      }
      return null;
    }
    return null;
  };

  const applyModifier = (
    p1: [number, number],
    specRaw: string,
    angleDeg: number | null,
    p2: [number, number],
  ): [number, number] | null => {
    const spec = specRaw.trim();
    let q: [number, number] | null = null;

    // Projection modifier: !(P)! or !($(A)+(B)$)! (fallback to scalar if e.g. !(1/2)!)
    if ((spec.startsWith('(') && spec.endsWith(')')) || (spec.startsWith('$') && spec.endsWith('$'))) {
      const innerSpec = spec.startsWith('(') ? spec.slice(1, -1) : spec;
      const projTarget = resolveTikzCoord(innerSpec, coords, null, nodeBoxes);
      if (projTarget) {
        const ux = p2[0] - p1[0];
        const uy = p2[1] - p1[1];
        const len2 = ux * ux + uy * uy;
        if (len2 > 1e-12) {
          const t = ((projTarget[0] - p1[0]) * ux + (projTarget[1] - p1[1]) * uy) / len2;
          q = [p1[0] + t * ux, p1[1] + t * uy];
        } else {
          q = [p1[0], p1[1]];
        }
      } else if (spec.startsWith('(')) {
        const scalarRatio = evalSimpleNumber(innerSpec);
        if (!Number.isFinite(scalarRatio)) return null;
        q = [p1[0] + scalarRatio * (p2[0] - p1[0]), p1[1] + scalarRatio * (p2[1] - p1[1])];
      } else {
        return null;
      }
    } else if (/(cm|mm|pt|em|ex|in)\b/i.test(spec)) {
      // Explicit length modifier: !2cm!, !-15mm!, !20pt!
      const dist = evalSimpleNumber(spec);
      if (!Number.isFinite(dist)) return null;
      const ux = p2[0] - p1[0];
      const uy = p2[1] - p1[1];
      const len = Math.hypot(ux, uy);
      q =
        len > 1e-12
          ? [p1[0] + (dist / len) * ux, p1[1] + (dist / len) * uy]
          : [p1[0] + dist, p1[1]];
    } else {
      // Dimensionless ratio modifier: !0.5!, !1/3!, !-0.25!, !{sqrt(2)/2}!
      const t = evalSimpleNumber(spec);
      if (!Number.isFinite(t)) return null;
      q = [p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])];
    }

    if (angleDeg !== null && Number.isFinite(angleDeg) && angleDeg !== 0) {
      const dx = q[0] - p1[0];
      const dy = q[1] - p1[1];
      const rad = (angleDeg * Math.PI) / 180;
      const cosA = Math.cos(rad);
      const sinA = Math.sin(rad);
      return [p1[0] + dx * cosA - dy * sinA, p1[1] + dx * sinA + dy * cosA];
    }
    return q;
  };

  const parseCoordChain = (): [number, number] | null => {
    let cur = parseSingleCoord();
    if (!cur) return null;

    while (true) {
      skipWs();
      if (s[pos] !== '!') break;
      pos++; // consume opening '!'

      // Read modifier spec up to matching closing '!' at depth 0
      const specStart = pos;
      let pD = 0;
      let bD = 0;
      let foundEndBang = false;
      while (pos < s.length) {
        const ch = s[pos];
        if (ch === '(') pD++;
        else if (ch === ')') pD = Math.max(0, pD - 1);
        else if (ch === '{') bD++;
        else if (ch === '}') bD = Math.max(0, bD - 1);
        else if (ch === '!' && pD === 0 && bD === 0) {
          foundEndBang = true;
          break;
        }
        pos++;
      }
      if (!foundEndBang) return null;
      const specRaw = s.slice(specStart, pos);
      pos++; // consume closing '!'

      skipWs();
      // Check optional `<angle>:` before target coordinate `(...)`
      let angleDeg: number | null = null;
      if (s[pos] !== '(' && s[pos] !== '$') {
        const angStart = pos;
        let aPD = 0;
        let aBD = 0;
        let colonIdx = -1;
        for (let k = pos; k < s.length; k++) {
          const ch = s[k];
          if (ch === '(') aPD++;
          else if (ch === ')') aPD = Math.max(0, aPD - 1);
          else if (ch === '{') aBD++;
          else if (ch === '}') aBD = Math.max(0, aBD - 1);
          else if (ch === ':' && aPD === 0 && aBD === 0) {
            colonIdx = k;
            break;
          }
        }
        if (colonIdx > angStart) {
          const angVal = evalSimpleNumber(s.slice(angStart, colonIdx));
          if (Number.isFinite(angVal)) {
            angleDeg = angVal;
            pos = colonIdx + 1;
          }
        }
      }

      const p2 = parseSingleCoord();
      if (!p2) return null;
      const nextPt = applyModifier(cur, specRaw, angleDeg, p2);
      if (!nextPt) return null;
      cur = nextPt;
    }
    return cur;
  };

  const parseTerm = (): [number, number] | null => {
    skipWs();
    let sign = 1;
    while (s[pos] === '+' || s[pos] === '-') {
      if (s[pos] === '-') sign = -sign;
      pos++;
      skipWs();
    }

    let scale = sign;
    // Read one or more leading scalar multipliers like `0.5*(A)` or `(1/3)*(A)`
    for (let guard = 0; guard < 4; guard++) {
      const saved = pos;
      const k = readScalarBeforeStar();
      if (k !== null) {
        scale *= k;
        skipWs();
      } else {
        pos = saved;
        break;
      }
    }

    let pt = parseCoordChain();
    if (!pt) return null;

    // Read any trailing `* scalar` or `/ scalar`
    for (let guard = 0; guard < 4; guard++) {
      const tr = readTrailingScalar();
      if (!tr) break;
      if (tr.op === '*') scale *= tr.val;
      else scale /= tr.val;
    }

    return [pt[0] * scale, pt[1] * scale];
  };

  const first = parseTerm();
  if (!first) return null;
  let accX = first[0];
  let accY = first[1];

  while (true) {
    skipWs();
    if (pos >= s.length) break;
    const op = s[pos];
    if (op !== '+' && op !== '-') break;
    pos++;
    const rhs = parseTerm();
    if (!rhs) return null;
    if (op === '+') {
      accX += rhs[0];
      accY += rhs[1];
    } else {
      accX -= rhs[0];
      accY -= rhs[1];
    }
  }

  return Number.isFinite(accX) && Number.isFinite(accY) ? [accX, accY] : null;
}

function findTopLevelChar(s: string, target: string): number {
  let pD = 0;
  let bD = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') pD++;
    else if (ch === ')') pD = Math.max(0, pD - 1);
    else if (ch === '{') bD++;
    else if (ch === '}') bD = Math.max(0, bD - 1);
    else if (ch === target && pD === 0 && bD === 0) return i;
  }
  return -1;
}

function resolveTikzCoord(
  raw: string,
  coords: Map<string, [number, number]>,
  relativeBase?: [number, number] | null,
  nodeBoxes?: Map<string, { hw: number; hh: number }>,
): [number, number] | null {
  const s = raw.trim();
  if (!s) return null;

  // Calc expression: $(A)+(C)$, $(A)+(0,2.2)$, $(A)!0.5!(B)$, $(A)!2cm!90:(B)$, $(A)!(P)!(B)$
  if (s.startsWith('$') && s.endsWith('$') && s.length >= 2) {
    const inner = s.slice(1, -1).trim();
    const calcPt = resolveTikzCalcExpr(inner, coords, nodeBoxes);
    if (!calcPt) return null;
    return relativeBase ? [relativeBase[0] + calcPt[0], relativeBase[1] + calcPt[1]] : calcPt;
  }

  // Perpendicular intersection coordinates: (A |- B) -> [Ax, By], (A -| B) -> [Bx, Ay]
  const perpVH = /^(.+?)\s*\|-\s*(.+)$/.exec(s);
  if (perpVH) {
    const p1 = resolveTikzCoord(perpVH[1], coords, null, nodeBoxes);
    const p2 = resolveTikzCoord(perpVH[2], coords, null, nodeBoxes);
    if (p1 && p2) {
      return relativeBase ? [relativeBase[0] + p1[0], relativeBase[1] + p2[1]] : [p1[0], p2[1]];
    }
  }
  const perpHV = /^(.+?)\s*-\|\s*(.+)$/.exec(s);
  if (perpHV) {
    const p1 = resolveTikzCoord(perpHV[1], coords, null, nodeBoxes);
    const p2 = resolveTikzCoord(perpHV[2], coords, null, nodeBoxes);
    if (p1 && p2) {
      return relativeBase ? [relativeBase[0] + p2[0], relativeBase[1] + p1[1]] : [p2[0], p1[1]];
    }
  }

  // Named coordinate
  if (coords.has(s)) {
    const pt = coords.get(s)!;
    return relativeBase ? [relativeBase[0] + pt[0], relativeBase[1] + pt[1]] : pt;
  }

  // Named coordinate with anchor suffix: (A.south west), (m-1-1.east), (P.center), (A.45)
  const dotIdx = s.lastIndexOf('.');
  if (dotIdx > 0) {
    const baseName = s.slice(0, dotIdx).trim();
    const anchor = s.slice(dotIdx + 1).trim().toLowerCase();
    if (coords.has(baseName)) {
      const basePt = coords.get(baseName)!;
      const box = nodeBoxes?.get(baseName) ?? { hw: 0.28, hh: 0.22 };
      let ox = 0;
      let oy = 0;
      if (/^[+-]?\d+(?:\.\d+)?$/.test(anchor)) {
        const rad = (Number(anchor) * Math.PI) / 180;
        ox = box.hw * Math.cos(rad);
        oy = box.hh * Math.sin(rad);
      } else {
        if (anchor.includes('east')) ox += box.hw;
        if (anchor.includes('west')) ox -= box.hw;
        if (anchor.includes('north')) oy += box.hh;
        if (anchor.includes('south')) oy -= box.hh;
      }
      const pt: [number, number] = [basePt[0] + ox, basePt[1] + oy];
      return relativeBase ? [relativeBase[0] + pt[0], relativeBase[1] + pt[1]] : pt;
    }
  }

  // Polar coordinate (angle:radius), e.g. (60:2)
  const colonIdx = findTopLevelChar(s, ':');
  if (colonIdx > 0 && findTopLevelChar(s.slice(colonIdx + 1), ':') < 0) {
    const deg = evalSimpleNumber(s.slice(0, colonIdx));
    const rad = evalSimpleNumber(s.slice(colonIdx + 1));
    if (Number.isFinite(deg) && Number.isFinite(rad)) {
      const dx = rad * Math.cos((deg * Math.PI) / 180);
      const dy = rad * Math.sin((deg * Math.PI) / 180);
      return relativeBase ? [relativeBase[0] + dx, relativeBase[1] + dy] : [dx, dy];
    }
  }

  // Numeric or arithmetic pair (x, y)
  const commaIdx = findTopLevelChar(s, ',');
  if (commaIdx > 0 && findTopLevelChar(s.slice(commaIdx + 1), ',') < 0) {
    const x = evalSimpleNumber(s.slice(0, commaIdx));
    const y = evalSimpleNumber(s.slice(commaIdx + 1));
    if (Number.isFinite(x) && Number.isFinite(y)) {
      return relativeBase ? [relativeBase[0] + x, relativeBase[1] + y] : [x, y];
    }
  }
  return null;
}

function parseTikzColor(opts: string, fallback = 'currentColor'): string {
  // Handle low-tint grays/blacks like gray!25, gray!20, black!15
  const grayTint = /\b(?:gray|black)\s*!\s*(\d{1,3})\b/i.exec(opts);
  if (grayTint) {
    const pct = Math.max(5, Math.min(100, Number(grayTint[1])));
    if (pct <= 40) return `rgba(148,163,184,${(0.22 + (pct / 40) * 0.36).toFixed(2)})`;
    if (pct <= 70) return '#64748b';
  }
  // Handle darkened mixes like green!50!black, red!80!black, blue!70!black
  if (/\bgreen\s*!\s*\d+\s*!\s*black\b/i.test(opts)) return '#15803d';
  if (/\bred\s*!\s*\d+\s*!\s*black\b/i.test(opts)) return '#b91c1c';
  if (/\bblue\s*!\s*\d+\s*!\s*black\b/i.test(opts)) return '#1d4ed8';

  const map: Record<string, string> = {
    blue: '#2563eb',
    red: '#dc2626',
    green: '#16a34a',
    teal: '#0d9488',
    orange: '#ea580c',
    purple: '#7c3aed',
    gray: '#64748b',
    black: 'currentColor',
  };
  for (const [name, hex] of Object.entries(map)) {
    if (new RegExp(`\\b${name}\\b`, 'i').test(opts)) return hex;
  }
  return fallback;
}

/**
 * Safely renders LaTeX inline text-formatting commands (\textbf, \textit, \emph, \underline, \textcolor,
 * font-size switches like \tiny/\small/\large, \bfseries/\itshape) outside math spans into clean HTML.
 * Math spans ($...$, $$...$$, \(...\), \[...\]) are preserved verbatim for MathJax.
 */
function renderFormattedLatexTextToHtml(raw: string): string {
  if (!raw) return '';
  const mathRx = /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$(?:\\.|[^$\\])+\$)/g;
  const parts = raw.split(mathRx);

  const renderPlainChunk = (chunk: string): string => {
    // Strip standalone LaTeX size/font/alignment/library declarations outside math
    const s = stripBalancedCommandCalls(chunk, ['usetikzlibrary', 'tikzset'])
      .replace(
        /\\(?:tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|bfseries|mdseries|itshape|upshape|slshape|scshape|rmfamily|sffamily|ttfamily|centering|raggedright|raggedleft|bf|it|rm|sf|tt)(?![a-zA-Z])\s*/g,
        '',
      )
      .replace(/\\color\s*\{[^{}]*\}\s*/g, '');

    let out = '';
    let i = 0;
    while (i < s.length) {
      if (s[i] === '\\') {
        const rest = s.slice(i);
        const cmdMatch =
          /^\\(textbf|textit|emph|underline|textsc|textrm|textsf|texttt|text|textcolor)(?![a-zA-Z])/.exec(
            rest,
          );
        if (cmdMatch) {
          const cmd = cmdMatch[1];
          const afterCmd = i + cmdMatch[0].length;
          if (cmd === 'textcolor') {
            const cGrp = readGroup(s, afterCmd);
            const tGrp = cGrp && readGroup(s, cGrp[1]);
            if (cGrp && tGrp) {
              const col = parseTikzColor(cGrp[0], 'currentColor');
              const innerHtml = renderFormattedLatexTextToHtml(tGrp[0]);
              out +=
                col !== 'currentColor'
                  ? `<span style="color:${col}">${innerHtml}</span>`
                  : innerHtml;
              i = tGrp[1];
              continue;
            }
          } else {
            const grp = readGroup(s, afterCmd);
            if (grp) {
              const innerHtml = renderFormattedLatexTextToHtml(grp[0]);
              if (cmd === 'textbf') out += `<strong>${innerHtml}</strong>`;
              else if (cmd === 'textit' || cmd === 'emph') out += `<em>${innerHtml}</em>`;
              else if (cmd === 'underline') out += `<u>${innerHtml}</u>`;
              else out += innerHtml;
              i = grp[1];
              continue;
            }
          }
        }
      }
      // Escape one character safely
      const ch = s[i];
      if (ch === '&') out += '&amp;';
      else if (ch === '<') out += '&lt;';
      else if (ch === '>') out += '&gt;';
      else if (ch === '"') out += '&quot;';
      else out += ch;
      i++;
    }
    return out;
  };

  return parts
    .map((part, idx) => (idx % 2 === 1 ? escapeHtml(part) : renderPlainChunk(part)))
    .join('');
}

/** Extracts TikZ font-size / weight / style switches from a node label and renders clean HTML. */
function formatTikzLabel(rawText: string, posOpts: string): {
  html: string;
  fontSizePx?: number;
  fontWeight?: string;
  fontStyle?: string;
} {
  const combined = `${posOpts} ${rawText}`;
  let fontSizePx: number | undefined;
  if (/\\tiny(?![a-zA-Z])/.test(combined)) fontSizePx = 10;
  else if (/\\scriptsize(?![a-zA-Z])/.test(combined)) fontSizePx = 10.5;
  else if (/\\footnotesize(?![a-zA-Z])/.test(combined)) fontSizePx = 11;
  else if (/\\small(?![a-zA-Z])/.test(combined)) fontSizePx = 12;
  else if (/\\normalsize(?![a-zA-Z])/.test(combined)) fontSizePx = 13;
  else if (/\\large(?![a-zA-Z])/.test(combined)) fontSizePx = 14.5;
  else if (/\\Large(?![a-zA-Z])/.test(combined)) fontSizePx = 16;
  else if (/\\LARGE(?![a-zA-Z])/.test(combined)) fontSizePx = 17.5;
  else if (/\\huge(?![a-zA-Z])/i.test(combined)) fontSizePx = 19;

  const fontWeight = /\\(?:bfseries|bf)(?![a-zA-Z])/.test(combined) ? '700' : undefined;
  const fontStyle = /\\(?:itshape|it)(?![a-zA-Z])/.test(combined) ? 'italic' : undefined;
  const html = renderFormattedLatexTextToHtml(rawText).trim();
  return { html, fontSizePx, fontWeight, fontStyle };
}

function buildSmoothSvgPath(pts: Array<[number, number]>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  if (pts.length === 2) {
    return `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}L${pts[1][0].toFixed(1)} ${pts[1][1].toFixed(1)}`;
  }
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += `C${c1x.toFixed(1)} ${c1y.toFixed(1)},${c2x.toFixed(1)} ${c2y.toFixed(1)},${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

function tikzAnchorTransform(pos: string): string {
  const p = pos.toLowerCase();
  const hasAbove = p.includes('above');
  const hasBelow = p.includes('below');
  const hasLeft = p.includes('left');
  const hasRight = p.includes('right');
  const tx = hasLeft ? 'calc(-100% - 6px)' : hasRight ? '6px' : '-50%';
  const ty = hasAbove ? 'calc(-100% - 5px)' : hasBelow ? '6px' : '-50%';
  return `translate(${tx}, ${ty})`;
}

type TikzSegment =
  | { kind: 'move'; to: [number, number] }
  | { kind: 'line'; to: [number, number] }
  | { kind: 'cubic'; c1: [number, number]; c2: [number, number]; to: [number, number] }
  | { kind: 'quad'; c1: [number, number]; to: [number, number] }
  | { kind: 'close' };

function evalCubicBezier(
  p0: [number, number],
  c1: [number, number],
  c2: [number, number],
  p1: [number, number],
  t: number,
): [number, number] {
  const u = 1 - t;
  const x =
    u * u * u * p0[0] +
    3 * u * u * t * c1[0] +
    3 * u * t * t * c2[0] +
    t * t * t * p1[0];
  const y =
    u * u * u * p0[1] +
    3 * u * u * t * c1[1] +
    3 * u * t * t * c2[1] +
    t * t * t * p1[1];
  return [x, y];
}

function evalQuadBezier(
  p0: [number, number],
  c1: [number, number],
  p1: [number, number],
  t: number,
): [number, number] {
  const u = 1 - t;
  return [
    u * u * p0[0] + 2 * u * t * c1[0] + t * t * p1[0],
    u * u * p0[1] + 2 * u * t * c1[1] + t * t * p1[1],
  ];
}

function parseTikzFillColor(opts: string): string | null {
  const m = /\bfill\s*=\s*([a-zA-Z]+)/i.exec(opts);
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (name === 'none') return 'none';
  if (name === 'white') return '#ffffff';
  return parseTikzColor(name, 'currentColor');
}

/**
 * Vector SVG renderer for standard 2D/3D-projected TikZ math figures:
 * coordinates (numeric, named, polar, relative +/++, calc + / - / !t!),
 * axes & arrows, dashed/dotted/solid polylines, orthogonal |- / -|,
 * cubic & quadratic Bezier curves (`.. controls (c1) and (c2) .. (p)`),
 * smooth `plot coordinates {...}`, function plots `plot[domain=a:b] (\x, {expr})`,
 * circles, rectangles, grids, `\foreach`, `\begin{scope}`, `\clip`,
 * filled/open dots `\fill`/`\filldraw`, and MathJax-rendered `\node` labels.
 */
function renderTikzPicture(raw: string): string {
  const startIdx = raw.indexOf('\\begin{tikzpicture}');
  const endIdx = raw.lastIndexOf('\\end{tikzpicture}');
  if (startIdx < 0 || endIdx < 0) return '';

  let bodyStart = startIdx + '\\begin{tikzpicture}'.length;
  const envOpt = readBracketArg(raw, bodyStart);
  if (envOpt) bodyStart = envOpt[1];

  const envOptStr = envOpt ? envOpt[0] : '';
  let body = stripCommentsPreservingLines(raw.slice(bodyStart, endIdx));
  // Strip \usetikzlibrary / \tikzset cleanly with balanced braces, and convert scopes into synthetic statements
  body = stripBalancedCommandCalls(body, ['usetikzlibrary', 'tikzset'])
    .replace(/\\begin\{scope\}(\s*\[[^\]]*\])?/g, (_, opt = '') => `\n\\scopeBegin${opt};\n`)
    .replace(/\\end\{scope\}/g, '\n\\scopeEnd;\n');
  body = expandTikzForeach(body);

  // Extract & substitute simple numeric macro definitions (\def\a{3}, \pgfmathsetmacro{\a}{2*sqrt(3)})
  const tikzMacros = new Map<string, string>();
  const applyTikzMacros = (txt: string): string => {
    let out = txt;
    for (const [name, val] of tikzMacros.entries()) {
      out = out.replace(new RegExp(`\\\\${name}(?![a-zA-Z])`, 'g'), val);
    }
    return out;
  };
  body = body.replace(
    /\\pgfmath(?:set|truncate)macro\s*\{?\\([a-zA-Z]+)\}?\s*\{([^{}]*)\}/g,
    (_, varName: string, rawVal: string) => {
      const substituted = applyTikzMacros(rawVal);
      const num = evalSimpleNumber(substituted);
      if (Number.isFinite(num)) {
        const finalNum = _.includes('truncate') ? Math.trunc(num) : Number(num.toFixed(6));
        tikzMacros.set(varName, String(finalNum));
      }
      return '';
    },
  );
  body = body.replace(/\\def\\([a-zA-Z]+)\s*\{([^{}]*)\}/g, (_, varName: string, rawVal: string) => {
    const substituted = applyTikzMacros(rawVal);
    const num = evalSimpleNumber(substituted);
    if (Number.isFinite(num)) {
      tikzMacros.set(varName, String(Number(num.toFixed(6))));
    }
    return '';
  });
  if (tikzMacros.size > 0) {
    body = applyTikzMacros(body);
  }

  const coords = new Map<string, [number, number]>();
  const nodeBoxes = new Map<string, { hw: number; hh: number }>();
  const paths: Array<{
    segments: TikzSegment[];
    arrowEnd: boolean;
    arrowStart: boolean;
    dashStyle: 'none' | 'dashed' | 'dotted';
    smooth: boolean;
    color: string;
    width: number;
    fill?: string;
    isDouble?: boolean;
  }> = [];
  const dots: Array<{ x: number; y: number; r: number; fill: string; stroke: string }> = [];
  const geoCircles: Array<{
    cx: number;
    cy: number;
    r: number;
    color: string;
    width: number;
    dashStyle: 'none' | 'dashed' | 'dotted';
    fill?: string;
  }> = [];
  const labels: Array<{ x: number; y: number; text: string; pos: string; color: string }> = [];

  let clipBounds: { minX: number; maxX: number; minY: number; maxY: number } | null = null;
  const scopeStack: Array<{ opts: string; dx: number; dy: number }> = [];
  if (envOptStr) {
    const [edx, edy] = parseShiftOption(envOptStr, coords, nodeBoxes);
    scopeStack.push({ opts: envOptStr, dx: edx, dy: edy });
  }
  const activeScopeOpts = () => scopeStack.map((s) => s.opts).filter(Boolean).join(',');
  const activeScopeShift = (): [number, number] =>
    scopeStack.reduce<[number, number]>(([ax, ay], s) => [ax + s.dx, ay + s.dy], [0, 0]);

  const statements = splitTikzStatements(body);

  const isExplicitLiteralCoord = (rawToken: string): boolean => {
    const t = rawToken.trim();
    if (!t) return false;
    if (t.startsWith('$') && t.endsWith('$')) return false;
    if (coords.has(t)) return false;
    const dotIdx = t.lastIndexOf('.');
    if (dotIdx > 0 && coords.has(t.slice(0, dotIdx).trim())) return false;
    if (/\|-|-\|/.test(t)) return false;
    return true;
  };

  const readCoordAt = (
    str: string,
    idx: number,
    base?: [number, number] | null,
    stmtShift?: [number, number],
  ): { pt: [number, number]; next: number; isRelative: boolean } | null => {
    let k = idx;
    while (k < str.length && /\s/.test(str[k])) k++;
    let isRelative = false;
    if (str.startsWith('++', k)) {
      isRelative = true;
      k += 2;
    } else if (str[k] === '+' && str.slice(k + 1).trimStart().startsWith('(')) {
      isRelative = true;
      k += 1;
    }
    const pGrp = readParenGroup(str, k);
    if (!pGrp) return null;
    const pt = resolveTikzCoord(pGrp[0], coords, isRelative ? base : null, nodeBoxes);
    if (!pt) return null;
    const shouldShift = !isRelative && stmtShift && isExplicitLiteralCoord(pGrp[0]);
    const [sdx, sdy] = shouldShift ? stmtShift : [0, 0];
    return { pt: [pt[0] + sdx, pt[1] + sdy], next: pGrp[1], isRelative };
  };

  for (const stmt of statements) {
    if (stmt.startsWith('\\scopeBegin')) {
      const sOpt = readBracketArg(stmt, '\\scopeBegin'.length);
      const sOptStr = sOpt ? sOpt[0] : '';
      const [sdx, sdy] = parseShiftOption(sOptStr, coords, nodeBoxes);
      scopeStack.push({ opts: sOptStr, dx: sdx, dy: sdy });
      continue;
    }
    if (stmt.startsWith('\\scopeEnd')) {
      if (scopeStack.length > (envOptStr ? 1 : 0)) scopeStack.pop();
      continue;
    }

    // 0. \clip (x1,y1) rectangle (x2,y2)
    if (stmt.startsWith('\\clip')) {
      const m = /\(([^)]+)\)\s*rectangle\s*\(([^)]+)\)/i.exec(stmt);
      if (m) {
        const p1 = resolveTikzCoord(m[1], coords, null, nodeBoxes);
        const p2 = resolveTikzCoord(m[2], coords, null, nodeBoxes);
        if (p1 && p2) {
          clipBounds = {
            minX: Math.min(p1[0], p2[0]),
            maxX: Math.max(p1[0], p2[0]),
            minY: Math.min(p1[1], p2[1]),
            maxY: Math.max(p1[1], p2[1]),
          };
        }
      }
      continue;
    }

    // 0b. \matrix (name) [matrix of math nodes, ...] { row1 \\ row2 \\ ... };
    if (stmt.startsWith('\\matrix')) {
      let c = '\\matrix'.length;
      let matName = 'm';
      let optStr = '';
      let baseX = 0;
      let baseY = 0;

      // Read optional (name), [opts], and `at (coord)` in any order before `{`
      for (let step = 0; step < 5; step++) {
        while (c < stmt.length && /\s/.test(stmt[c])) c++;
        if (stmt[c] === '[') {
          const opt = readBracketArg(stmt, c);
          if (opt) {
            optStr = optStr ? `${optStr},${opt[0]}` : opt[0];
            c = opt[1];
            continue;
          }
        }
        if (stmt[c] === '(') {
          const nm = readParenGroup(stmt, c);
          if (nm) {
            matName = nm[0].trim() || matName;
            c = nm[1];
            continue;
          }
        }
        if (/^at(?![a-zA-Z])/.test(stmt.slice(c))) {
          const atP = readParenGroup(stmt, c + 2);
          if (atP) {
            const pt = resolveTikzCoord(atP[0], coords, null, nodeBoxes);
            if (pt) {
              baseX = pt[0];
              baseY = pt[1];
            }
            c = atP[1];
            continue;
          }
        }
        break;
      }

      const matGrp = readGroup(stmt, c);
      if (matGrp) {
        const isMathMatrix = /matrix\s+of\s+math\s+nodes/i.test(optStr);
        const rawRows = matGrp[0]
          .split(/\\\\(?:\s*\[[^\]]*\])?/)
          .map((r) => r.trim())
          .filter((r) => r.length > 0);
        const colStep = 1.45;
        const rowStep = 1.05;
        let maxCols = 0;
        rawRows.forEach((rowStr, rIdx) => {
          // Split by unescaped & at depth 0
          const cells: string[] = [''];
          let depth = 0;
          for (let ci = 0; ci < rowStr.length; ci++) {
            const ch = rowStr[ci];
            if (ch === '\\' && ci + 1 < rowStr.length) {
              cells[cells.length - 1] += ch + rowStr[ci + 1];
              ci++;
              continue;
            }
            if (ch === '{') depth++;
            else if (ch === '}') depth = Math.max(0, depth - 1);
            if (ch === '&' && depth === 0) {
              cells.push('');
            } else {
              cells[cells.length - 1] += ch;
            }
          }
          if (cells.length > maxCols) maxCols = cells.length;
          cells.forEach((rawCell, cIdx) => {
            const cx = baseX + cIdx * colStep;
            const cy = baseY - rIdx * rowStep;
            const cellKey = `${matName}-${rIdx + 1}-${cIdx + 1}`;
            coords.set(cellKey, [cx, cy]);
            nodeBoxes.set(cellKey, { hw: colStep / 2, hh: rowStep / 2 });

            let cellTxt = rawCell.trim();
            // Strip leading |[opts]| TikZ matrix cell style overrides
            const pipeStyle = /^\|\[[^\]]*\]\|\s*/.exec(cellTxt);
            if (pipeStyle) cellTxt = cellTxt.slice(pipeStyle[0].length).trim();
            if (!cellTxt) return;
            const textOut =
              isMathMatrix && !cellTxt.includes('$') ? `$${cellTxt}$` : cellTxt;
            labels.push({
              x: cx,
              y: cy,
              text: textOut,
              pos: '',
              color: parseTikzColor(optStr),
            });
          });
        });

        if (rawRows.length > 0 && maxCols > 0) {
          const cx = baseX + ((maxCols - 1) * colStep) / 2;
          const cy = baseY - ((rawRows.length - 1) * rowStep) / 2;
          coords.set(matName, [cx, cy]);
          nodeBoxes.set(matName, {
            hw: (maxCols * colStep) / 2,
            hh: (rawRows.length * rowStep) / 2,
          });
        }
      }
      continue;
    }

    // 1. \coordinate[opts] (Name) at (expr)
    if (stmt.startsWith('\\coordinate')) {
      let c = '\\coordinate'.length;
      const opt = readBracketArg(stmt, c);
      const cOptStr = opt ? opt[0] : '';
      if (opt) c = opt[1];
      const nameGrp = readParenGroup(stmt, c);
      if (!nameGrp) continue;
      const afterName = stmt.slice(nameGrp[1]);
      const atMatch = /\bat(?![a-zA-Z])/.exec(afterName);
      if (!atMatch) continue;
      const valGrp = readParenGroup(stmt, nameGrp[1] + atMatch.index + 2);
      if (!valGrp) continue;
      const resolved = resolveTikzCoord(valGrp[0], coords, null, nodeBoxes);
      if (resolved) {
        const [scDx, scDy] = isExplicitLiteralCoord(valGrp[0]) ? activeScopeShift() : [0, 0];
        const [ox, oy] = parseShiftOption(cOptStr, coords, nodeBoxes);
        const finalPt: [number, number] = [resolved[0] + scDx + ox, resolved[1] + scDy + oy];
        coords.set(nameGrp[0].trim(), finalPt);
        // Optional label=[pos:]text on \coordinate
        const lblMatch = /\blabel\s*=\s*(?:\[[^\]]*\])?\s*(?:\{([^{}]*)\}|([^,\]]+))/i.exec(cOptStr);
        if (lblMatch) {
          const rawLbl = (lblMatch[1] ?? lblMatch[2] ?? '').trim();
          const colonPos = rawLbl.indexOf(':');
          const lblPos = colonPos > 0 ? rawLbl.slice(0, colonPos).trim() : '';
          const lblText = colonPos > 0 ? rawLbl.slice(colonPos + 1).trim() : rawLbl;
          if (lblText) {
            labels.push({
              x: finalPt[0],
              y: finalPt[1],
              text: lblText,
              pos: lblPos,
              color: parseTikzColor(cOptStr),
            });
          }
        }
      }
      continue;
    }

    // 2. \node[pos] (optionalName) at (coord) [optionalPos2] {label}
    //    Supports any order of [opts], (name), and `at (coord)`, plus relative `right=of X`
    if (stmt.startsWith('\\node')) {
      let c = '\\node'.length;
      let optStr = '';
      let nodeName = '';
      let coordRaw: string | null = null;

      for (let step = 0; step < 6; step++) {
        while (c < stmt.length && /\s/.test(stmt[c])) c++;
        if (stmt[c] === '[') {
          const opt = readBracketArg(stmt, c);
          if (opt) {
            optStr = optStr ? `${optStr},${opt[0]}` : opt[0];
            c = opt[1];
            continue;
          }
        }
        if (stmt[c] === '(') {
          const grp = readParenGroup(stmt, c);
          if (grp) {
            nodeName = grp[0].trim();
            c = grp[1];
            continue;
          }
        }
        if (/^at(?![a-zA-Z])/.test(stmt.slice(c))) {
          const grp = readParenGroup(stmt, c + 2);
          if (grp) {
            coordRaw = grp[0];
            c = grp[1];
            continue;
          }
        }
        break;
      }

      const textGrp = readGroup(stmt, c);
      let pt: [number, number] | null = coordRaw
        ? resolveTikzCoord(coordRaw, coords, null, nodeBoxes)
        : null;

      if (!pt) {
        // Support relative TikZ positioning: right=of A, left=of A, above=of A, below=of A
        const relMatch =
          /\b(above|below|left|right)\s*=\s*(?:([^,\]=]*?)\s+)?of\s+([a-zA-Z0-9_'-]+)/i.exec(
            optStr,
          );
        if (relMatch && coords.has(relMatch[3])) {
          const ref = coords.get(relMatch[3])!;
          const dist = relMatch[2] ? evalSimpleNumber(relMatch[2]) : 1.4;
          const stepDist = Number.isFinite(dist) && dist > 0 ? dist : 1.4;
          const dir = relMatch[1].toLowerCase();
          pt = [
            ref[0] + (dir === 'right' ? stepDist : dir === 'left' ? -stepDist : 0),
            ref[1] + (dir === 'above' ? stepDist : dir === 'below' ? -stepDist : 0),
          ];
        } else if (nodeName || (textGrp && textGrp[0].trim())) {
          pt = [0, 0];
        }
      }

      if (pt) {
        const [scDx, scDy] = coordRaw ? [0, 0] : activeScopeShift();
        const [sxOff, syOff] = parseShiftOption(optStr, coords, nodeBoxes);
        const finalPt: [number, number] = [pt[0] + scDx + sxOff, pt[1] + scDy + syOff];
        if (nodeName) {
          coords.set(nodeName, finalPt);
          nodeBoxes.set(nodeName, { hw: 0.35, hh: 0.25 });
        }
        if (textGrp && textGrp[0].trim()) {
          labels.push({
            x: finalPt[0],
            y: finalPt[1],
            text: textGrp[0].trim(),
            pos: optStr,
            color: parseTikzColor(`${activeScopeOpts()},${optStr}`),
          });
        }
      }
      continue;
    }

    // 3. \fill / \filldraw
    if (stmt.startsWith('\\fill')) {
      const isFillDraw = stmt.startsWith('\\filldraw');
      let c = isFillDraw ? '\\filldraw'.length : '\\fill'.length;
      const opt = readBracketArg(stmt, c);
      const localOptStr = opt ? opt[0] : '';
      const optStr = `${activeScopeOpts()},${localOptStr}`;
      if (opt) c = opt[1];
      const [scDx, scDy] = activeScopeShift();
      const [stDx, stDy] = parseShiftOption(localOptStr, coords, nodeBoxes);
      const fillShift: [number, number] = [scDx + stDx, scDy + stDy];
      const strokeColor = parseTikzColor(optStr);
      const explicitFill = parseTikzFillColor(optStr);
      const fillColor = explicitFill ?? strokeColor;
      const rest = stmt.slice(c);

      let lastPt: [number, number] | null = null;
      let k = 0;
      const polyPts: Array<[number, number]> = [];
      let hasLineOp = false;

      while (k < rest.length) {
        while (k < rest.length && /\s/.test(rest[k])) k++;
        if (k >= rest.length) break;

        if (rest.startsWith('--', k)) {
          hasLineOp = true;
          k += 2;
          continue;
        }
        if (/^cycle\b/.test(rest.slice(k))) {
          if (polyPts.length >= 3) {
            const segs: TikzSegment[] = polyPts.map((pt, idx) =>
              idx === 0 ? { kind: 'move', to: pt } : { kind: 'line', to: pt },
            );
            segs.push({ kind: 'close' });
            paths.push({
              segments: segs,
              arrowEnd: false,
              arrowStart: false,
              dashStyle: 'none',
              smooth: false,
              color: isFillDraw ? strokeColor : 'none',
              width: isFillDraw ? 1.6 : 0,
              fill: fillColor === 'currentColor' ? 'rgba(20,80,60,0.14)' : fillColor,
            });
          }
          k += 5;
          continue;
        }
        if (rest[k] === '(' || rest.startsWith('+(', k) || rest.startsWith('++(', k)) {
          const r = readCoordAt(rest, k, lastPt, fillShift);
          if (!r) {
            k++;
            continue;
          }
          k = r.next;
          lastPt = r.pt;
          if (hasLineOp || polyPts.length === 0) {
            polyPts.push(r.pt);
          }
          continue;
        }
        const circleMatch =
          /^circle\s*(?:\(\s*([^)]+)\s*\)|\[\s*radius\s*=\s*([^\]]+)\s*\])/i.exec(rest.slice(k));
        if (circleMatch && lastPt) {
          const rStr = (circleMatch[1] || circleMatch[2] || '2pt').trim();
          const rNum = parseFloat(rStr) || 2;
          if (/pt\b/i.test(rStr)) {
            dots.push({
              x: lastPt[0],
              y: lastPt[1],
              r: Math.max(2.6, Math.min(5.5, rNum * 1.6)),
              fill: fillColor,
              stroke: isFillDraw || fillColor === '#ffffff' ? strokeColor : 'none',
            });
          } else {
            geoCircles.push({
              cx: lastPt[0],
              cy: lastPt[1],
              r: Math.abs(rNum),
              color: isFillDraw ? strokeColor : 'none',
              width: isFillDraw ? 1.8 : 0,
              dashStyle: 'none',
              fill: fillColor,
            });
          }
          k += circleMatch[0].length;
          continue;
        }
        if (/^node\b/.test(rest.slice(k)) && lastPt) {
          k += 4;
          const nOpt = readBracketArg(rest, k);
          if (nOpt) k = nOpt[1];
          const nGrp = readGroup(rest, k);
          if (nGrp) {
            k = nGrp[1];
            labels.push({
              x: lastPt[0],
              y: lastPt[1],
              text: nGrp[0].trim(),
              pos: nOpt ? nOpt[0] : '',
              color: parseTikzColor(nOpt ? nOpt[0] : ''),
            });
            continue;
          }
        }
        k++;
      }
      continue;
    }

    // 4. \draw[opts] ... or \path[opts] ...
    if (stmt.startsWith('\\draw') || stmt.startsWith('\\path')) {
      const isPathOnly = stmt.startsWith('\\path');
      let c = isPathOnly ? '\\path'.length : '\\draw'.length;
      const opt = readBracketArg(stmt, c);
      const localOptStr = opt ? opt[0] : '';
      const optStr = `${activeScopeOpts()},${localOptStr}`;
      if (opt) c = opt[1];
      const [scDx, scDy] = activeScopeShift();
      const [stDx, stDy] = parseShiftOption(localOptStr, coords, nodeBoxes);
      const stmtShift: [number, number] = [scDx + stDx, scDy + stDy];
      const rest = stmt.slice(c).trim();
      const color = parseTikzColor(optStr);
      const dashStyle: 'none' | 'dashed' | 'dotted' = /\bdotted\b/i.test(optStr)
        ? 'dotted'
        : /\bdashed\b/i.test(optStr)
          ? 'dashed'
          : 'none';
      const smooth = /\bsmooth\b/i.test(optStr);
      const isDouble = /\bdouble\b/i.test(optStr);
      const arrowEnd =
        !isPathOnly && /(?:->|<->|-(?:stealth|latex|to|\{?\s*stealth|\{?\s*latex)\b)/i.test(optStr);
      const arrowStart =
        !isPathOnly && /(?:<-|<->|\b(?:stealth|latex|to)-)/i.test(optStr);
      const width = /\bvery\s+thick\b|\bultra\s+thick\b/i.test(optStr)
        ? 2.8
        : /\bthick\b/i.test(optStr)
          ? 2.2
          : dashStyle !== 'none'
            ? 1.4
            : 1.8;

      // 4a. plot coordinates { (x,y) (x,y) ... }
      const plotCoordMatch = /\bplot(?:\s*\[([^\]]*)\])?\s+coordinates\s*\{([\s\S]*)\}/i.exec(rest);
      if (plotCoordMatch && !isPathOnly) {
        const plotOpts = `${optStr},${plotCoordMatch[1] || ''}`;
        const isSmooth = smooth || /\bsmooth\b/i.test(plotOpts);
        const pts: Array<[number, number]> = [];
        let k = 0;
        const inner = plotCoordMatch[2];
        while (k < inner.length) {
          const pGrp = readParenGroup(inner, k);
          if (!pGrp) {
            k++;
            continue;
          }
          const pt = resolveTikzCoord(pGrp[0], coords, null, nodeBoxes);
          if (pt) pts.push(pt);
          k = pGrp[1];
        }
        if (pts.length >= 2) {
          const segments: TikzSegment[] = pts.map((pt, idx) =>
            idx === 0 ? { kind: 'move', to: pt } : { kind: 'line', to: pt },
          );
          paths.push({
            segments,
            arrowEnd: false,
            arrowStart: false,
            dashStyle,
            smooth: isSmooth,
            color,
            width,
          });
        }
        continue;
      }

      // 4b. plot[domain=a:b, samples=N] (\x, {expr}) or plot (\x, expr)
      const plotFnMatch =
        /\bplot(?:\s*\[([^\]]*)\])?\s*\(\s*\\x\s*,\s*(?:\{([\s\S]*?)\}|([^)]+))\s*\)/i.exec(rest);
      if (plotFnMatch && !isPathOnly) {
        const combinedOpts = `${optStr},${plotFnMatch[1] || ''}`;
        const expr = (plotFnMatch[2] ?? plotFnMatch[3] ?? '').trim();
        const domMatch = /domain\s*=\s*([+-]?\d*\.?\d+)\s*:\s*([+-]?\d*\.?\d+)/i.exec(combinedOpts);
        const samplesMatch = /samples\s*=\s*(\d+)/i.exec(combinedOpts);
        const dMin = domMatch ? Number(domMatch[1]) : clipBounds ? clipBounds.minX : -3;
        const dMax = domMatch ? Number(domMatch[2]) : clipBounds ? clipBounds.maxX : 3;
        const samples = Math.min(200, Math.max(40, samplesMatch ? Number(samplesMatch[1]) : 80));
        const yFloor = clipBounds ? clipBounds.minY : -40;
        const yCeil = clipBounds ? clipBounds.maxY : 40;

        let curPts: Array<[number, number]> = [];
        const flushPlotRun = () => {
          if (curPts.length >= 2) {
            const segments: TikzSegment[] = curPts.map((pt, idx) =>
              idx === 0 ? { kind: 'move', to: pt } : { kind: 'line', to: pt },
            );
            paths.push({
              segments,
              arrowEnd: false,
              arrowStart: false,
              dashStyle,
              smooth: false,
              color,
              width,
            });
          }
          curPts = [];
        };

        let prevSampleX = NaN;
        let prevSampleY = NaN;
        for (let i = 0; i <= samples; i++) {
          const x = dMin + ((dMax - dMin) * i) / samples;
          const y = evalSafeTikzExpr(expr, x);
          const inYRange = Number.isFinite(y) && y >= yFloor && y <= yCeil;
          if (inYRange) {
            if (curPts.length > 0 && Math.abs(y - curPts[curPts.length - 1][1]) > 12) {
              flushPlotRun();
            } else if (curPts.length === 0 && Number.isFinite(prevSampleY)) {
              // Interpolate exact clip border entry so curve meets clip rectangle cleanly
              if (Math.abs(y - prevSampleY) <= 12) {
                const boundary = prevSampleY < yFloor ? yFloor : prevSampleY > yCeil ? yCeil : null;
                if (boundary !== null && y !== prevSampleY) {
                  const t = (boundary - prevSampleY) / (y - prevSampleY);
                  if (t >= 0 && t <= 1) curPts.push([prevSampleX + t * (x - prevSampleX), boundary]);
                }
              }
            }
            curPts.push([x, y]);
          } else {
            if (curPts.length > 0 && Number.isFinite(y)) {
              const lastPt = curPts[curPts.length - 1];
              const lx = lastPt[0];
              const ly = lastPt[1];
              if (Math.abs(y - ly) <= 12) {
                const boundary = y < yFloor ? yFloor : y > yCeil ? yCeil : null;
                if (boundary !== null && y !== ly) {
                  const t = (boundary - ly) / (y - ly);
                  if (t >= 0 && t <= 1) curPts.push([lx + t * (x - lx), boundary]);
                }
              }
            }
            flushPlotRun();
          }
          prevSampleX = x;
          prevSampleY = y;
        }
        flushPlotRun();
        continue;
      }

      // 4c. General paths: polylines (--), orthogonal (|- / -|), cubic & quadratic Beziers
      //     (.. controls (c1) [and (c2)] .. (p)), to[bend/out/in], rectangle, circle, grid,
      //     inline coordinate (A), and inline node[opts]{label}.
      let curSegments: TikzSegment[] = [];
      let pendingOp: 'none' | 'line' | 'vh' | 'hv' | 'to' | 'rect' | 'grid' = 'none';
      let pendingToOpts = '';
      let pendingGridOpts = '';
      let prevPt: [number, number] | null = null;
      let lastPt: [number, number] | null = null;
      let k = 0;

      const flushSubpath = (closed = false) => {
        if (!isPathOnly && curSegments.length >= 2) {
          const segs = closed ? [...curSegments, { kind: 'close' as const }] : curSegments;
          paths.push({
            segments: segs,
            arrowEnd,
            arrowStart,
            dashStyle,
            smooth,
            color,
            width,
            isDouble,
          });
        }
        curSegments = [];
      };

      while (k < rest.length) {
        while (k < rest.length && /\s/.test(rest[k])) k++;
        if (k >= rest.length) break;

        // Line / orthogonal operators
        if (rest.startsWith('--', k)) {
          pendingOp = 'line';
          k += 2;
          continue;
        }
        if (rest.startsWith('|-', k)) {
          pendingOp = 'vh';
          k += 2;
          continue;
        }
        if (rest.startsWith('-|', k)) {
          pendingOp = 'hv';
          k += 2;
          continue;
        }

        // Cubic or quadratic Bezier: .. controls (c1) [and (c2)] .. (end)
        if (rest.startsWith('..', k) && lastPt) {
          let cursor = k + 2;
          while (cursor < rest.length && /\s/.test(rest[cursor])) cursor++;
          if (/^controls\b/i.test(rest.slice(cursor))) {
            cursor += 'controls'.length;
            const c1Res = readCoordAt(rest, cursor, lastPt);
            if (c1Res) {
              cursor = c1Res.next;
              while (cursor < rest.length && /\s/.test(rest[cursor])) cursor++;
              let c2Pt: [number, number] | null = null;
              if (/^and\b/i.test(rest.slice(cursor))) {
                cursor += 'and'.length;
                const c2Res = readCoordAt(rest, cursor, lastPt);
                if (c2Res) {
                  c2Pt = c2Res.pt;
                  cursor = c2Res.next;
                }
              }
              while (cursor < rest.length && /\s/.test(rest[cursor])) cursor++;
              if (rest.startsWith('..', cursor)) {
                cursor += 2;
                const endRes = readCoordAt(rest, cursor, lastPt);
                if (endRes) {
                  if (curSegments.length === 0) {
                    curSegments.push({ kind: 'move', to: lastPt });
                  }
                  if (c2Pt) {
                    curSegments.push({
                      kind: 'cubic',
                      c1: c1Res.pt,
                      c2: c2Pt,
                      to: endRes.pt,
                    });
                  } else {
                    curSegments.push({
                      kind: 'quad',
                      c1: c1Res.pt,
                      to: endRes.pt,
                    });
                  }
                  prevPt = lastPt;
                  lastPt = endRes.pt;
                  pendingOp = 'none';
                  k = endRes.next;
                  continue;
                }
              }
            }
          }
        }

        // to[bend left/right/out/in]
        if (/^to(?![a-zA-Z])/.test(rest.slice(k))) {
          k += 2;
          const toOpt = readBracketArg(rest, k);
          pendingToOpts = toOpt ? toOpt[0] : '';
          if (toOpt) k = toOpt[1];
          pendingOp = 'to';
          continue;
        }

        if (/^rectangle(?![a-zA-Z])/i.test(rest.slice(k))) {
          k += 'rectangle'.length;
          pendingOp = 'rect';
          continue;
        }

        if (/^grid(?![a-zA-Z])/i.test(rest.slice(k))) {
          k += 'grid'.length;
          const gOpt = readBracketArg(rest, k);
          pendingGridOpts = gOpt ? gOpt[0] : '';
          if (gOpt) k = gOpt[1];
          pendingOp = 'grid';
          continue;
        }

        // circle (r) or circle [radius=r]
        const circleMatch =
          /^circle\s*(?:\(\s*([^)]+)\s*\)|\[\s*radius\s*=\s*([^\]]+)\s*\])/i.exec(rest.slice(k));
        if (circleMatch && lastPt) {
          const rStr = (circleMatch[1] || circleMatch[2] || '1').trim();
          const rNum = evalSimpleNumber(rStr.replace(/(?:pt|cm|mm)\b/gi, '')) || 1;
          if (!isPathOnly) {
            if (/pt\b/i.test(rStr)) {
              dots.push({
                x: lastPt[0],
                y: lastPt[1],
                r: Math.max(2.6, Math.min(5.5, rNum * 1.6)),
                fill: parseTikzFillColor(optStr) ?? 'none',
                stroke: color,
              });
            } else {
              geoCircles.push({
                cx: lastPt[0],
                cy: lastPt[1],
                r: Math.abs(rNum),
                color,
                width,
                dashStyle,
                fill: parseTikzFillColor(optStr) ?? undefined,
              });
            }
          }
          k += circleMatch[0].length;
          continue;
        }

        // arc (start:end:r) or arc (start:end:rx and ry) or arc[start angle=..., end angle=..., radius=...]
        if (/^arc(?![a-zA-Z])/i.test(rest.slice(k)) && lastPt) {
          let arcCursor = k + 3;
          while (arcCursor < rest.length && /\s/.test(rest[arcCursor])) arcCursor++;
          let aStart = NaN;
          let aEnd = NaN;
          let rx = NaN;
          let ry = NaN;
          if (rest[arcCursor] === '(') {
            const aGrp = readParenGroup(rest, arcCursor);
            if (aGrp) {
              arcCursor = aGrp[1];
              const parts = aGrp[0].split(':').map((x) => x.trim());
              if (parts.length >= 3) {
                aStart = evalSimpleNumber(parts[0]);
                aEnd = evalSimpleNumber(parts[1]);
                const radParts = parts[2].split(/\band\b/i).map((x) => evalSimpleNumber(x));
                rx = Math.abs(radParts[0]);
                ry = radParts.length > 1 && Number.isFinite(radParts[1]) ? Math.abs(radParts[1]) : rx;
              }
            }
          } else if (rest[arcCursor] === '[') {
            const aOpt = readBracketArg(rest, arcCursor);
            if (aOpt) {
              arcCursor = aOpt[1];
              const sM = /\bstart\s+angle\s*=\s*([^,\]]+)/i.exec(aOpt[0]);
              const eM = /\bend\s+angle\s*=\s*([^,\]]+)/i.exec(aOpt[0]);
              const rM = /\bradius\s*=\s*([^,\]]+)/i.exec(aOpt[0]);
              const xrM = /\bx\s*radius\s*=\s*([^,\]]+)/i.exec(aOpt[0]);
              const yrM = /\by\s*radius\s*=\s*([^,\]]+)/i.exec(aOpt[0]);
              if (sM) aStart = evalSimpleNumber(sM[1]);
              if (eM) aEnd = evalSimpleNumber(eM[1]);
              if (rM) {
                rx = Math.abs(evalSimpleNumber(rM[1]));
                ry = rx;
              }
              if (xrM) rx = Math.abs(evalSimpleNumber(xrM[1]));
              if (yrM) ry = Math.abs(evalSimpleNumber(yrM[1]));
              if (!Number.isFinite(ry)) ry = rx;
            }
          }
          if (Number.isFinite(aStart) && Number.isFinite(aEnd) && Number.isFinite(rx) && Number.isFinite(ry) && rx > 0 && ry > 0) {
            if (curSegments.length === 0) curSegments.push({ kind: 'move', to: lastPt });
            const r0 = (aStart * Math.PI) / 180;
            const cx = lastPt[0] - rx * Math.cos(r0);
            const cy = lastPt[1] - ry * Math.sin(r0);
            const steps = Math.max(8, Math.min(48, Math.ceil(Math.abs(aEnd - aStart) / 10)));
            let endPt: [number, number] = lastPt;
            for (let si = 1; si <= steps; si++) {
              const ang = ((aStart + ((aEnd - aStart) * si) / steps) * Math.PI) / 180;
              endPt = [cx + rx * Math.cos(ang), cy + ry * Math.sin(ang)];
              curSegments.push({ kind: 'line', to: endPt });
            }
            prevPt = lastPt;
            lastPt = endPt;
            pendingOp = 'none';
            k = arcCursor;
            continue;
          }
        }

        if (/^cycle(?![a-zA-Z])/.test(rest.slice(k))) {
          flushSubpath(true);
          pendingOp = 'none';
          k += 5;
          continue;
        }

        // Inline coordinate [opts] (Name)
        if (/^coordinate(?![a-zA-Z])/.test(rest.slice(k)) && lastPt) {
          k += 'coordinate'.length;
          const cOpt = readBracketArg(rest, k);
          const cOptStr = cOpt ? cOpt[0] : '';
          if (cOpt) k = cOpt[1];
          const cName = readParenGroup(rest, k);
          if (cName) {
            let anchorPt = lastPt;
            if (prevPt && /\bmidway\b/i.test(cOptStr)) {
              anchorPt = [(prevPt[0] + lastPt[0]) / 2, (prevPt[1] + lastPt[1]) / 2];
            } else if (prevPt) {
              const posMatch = /\bpos\s*=\s*([0-9.]+)/i.exec(cOptStr);
              if (posMatch) {
                const t = Number(posMatch[1]);
                if (Number.isFinite(t)) {
                  anchorPt = [
                    prevPt[0] + t * (lastPt[0] - prevPt[0]),
                    prevPt[1] + t * (lastPt[1] - prevPt[1]),
                  ];
                }
              }
            }
            coords.set(cName[0].trim(), anchorPt);
            k = cName[1];
            continue;
          }
        }

        // Inline node[opts]{label}
        if (/^node(?![a-zA-Z])/.test(rest.slice(k)) && lastPt) {
          k += 4;
          const nOpt = readBracketArg(rest, k);
          const nOptStr = nOpt ? nOpt[0] : '';
          if (nOpt) k = nOpt[1];
          const nGrp = readGroup(rest, k);
          if (nGrp) {
            k = nGrp[1];
            let anchorPt = lastPt;
            if (prevPt && /\bmidway\b/i.test(nOptStr)) {
              anchorPt = [(prevPt[0] + lastPt[0]) / 2, (prevPt[1] + lastPt[1]) / 2];
            } else if (prevPt) {
              const posMatch = /\bpos\s*=\s*([0-9.]+)/i.exec(nOptStr);
              if (posMatch) {
                const t = Number(posMatch[1]);
                if (Number.isFinite(t)) {
                  anchorPt = [
                    prevPt[0] + t * (lastPt[0] - prevPt[0]),
                    prevPt[1] + t * (lastPt[1] - prevPt[1]),
                  ];
                }
              }
            }
            if (nGrp[0].trim()) {
              labels.push({
                x: anchorPt[0],
                y: anchorPt[1],
                text: nGrp[0].trim(),
                pos: nOptStr,
                color: parseTikzColor(`${activeScopeOpts()},${nOptStr}`),
              });
            }
            continue;
          }
        }

        // Coordinate (x, y) / (Name) / +(dx, dy) / ++(dx, dy) / ($(...)$)
        if (rest[k] === '(' || rest.startsWith('+(', k) || rest.startsWith('++(', k)) {
          const r = readCoordAt(rest, k, lastPt, stmtShift);
          if (!r) {
            k++;
            continue;
          }
          k = r.next;
          const pt = r.pt;

          if (pendingOp === 'rect' && lastPt) {
            flushSubpath(false);
            if (!isPathOnly) {
              paths.push({
                segments: [
                  { kind: 'move', to: lastPt },
                  { kind: 'line', to: [pt[0], lastPt[1]] },
                  { kind: 'line', to: pt },
                  { kind: 'line', to: [lastPt[0], pt[1]] },
                  { kind: 'close' },
                ],
                arrowEnd: false,
                arrowStart: false,
                dashStyle,
                smooth: false,
                color,
                width,
                fill: parseTikzFillColor(optStr) ?? undefined,
              });
            }
            prevPt = lastPt;
            lastPt = pt;
            pendingOp = 'none';
            continue;
          }

          if (pendingOp === 'grid' && lastPt) {
            flushSubpath(false);
            if (!isPathOnly) {
              const gridOpts = `${optStr},${pendingGridOpts}`;
              const stepM = /\bstep\s*=\s*([^,\]]+)/i.exec(gridOpts);
              const xStepM = /\bxstep\s*=\s*([^,\]]+)/i.exec(gridOpts);
              const yStepM = /\bystep\s*=\s*([^,\]]+)/i.exec(gridOpts);
              const baseStep = stepM ? evalSimpleNumber(stepM[1]) : 1;
              const xStep = Math.max(
                0.25,
                xStepM ? evalSimpleNumber(xStepM[1]) || baseStep || 1 : baseStep || 1,
              );
              const yStep = Math.max(
                0.25,
                yStepM ? evalSimpleNumber(yStepM[1]) || baseStep || 1 : baseStep || 1,
              );

              const xMin = Math.min(lastPt[0], pt[0]);
              const xMax = Math.max(lastPt[0], pt[0]);
              const yMin = Math.min(lastPt[1], pt[1]);
              const yMax = Math.max(lastPt[1], pt[1]);
              const gColor = parseTikzColor(optStr, '#cbd5e1');
              const gridDash: 'none' | 'dashed' | 'dotted' =
                dashStyle !== 'none'
                  ? dashStyle
                  : /\b(?:gray|black)\s*!\s*\d+/i.test(optStr)
                    ? 'none'
                    : 'dotted';

              const gxStart = Math.ceil(xMin / xStep - 1e-9) * xStep;
              for (let gx = gxStart, count = 0; gx <= xMax + 1e-9 && count < 60; gx += xStep, count++) {
                paths.push({
                  segments: [
                    { kind: 'move', to: [gx, yMin] },
                    { kind: 'line', to: [gx, yMax] },
                  ],
                  arrowEnd: false,
                  arrowStart: false,
                  dashStyle: gridDash,
                  smooth: false,
                  color: gColor,
                  width: 0.9,
                });
              }
              const gyStart = Math.ceil(yMin / yStep - 1e-9) * yStep;
              for (let gy = gyStart, count = 0; gy <= yMax + 1e-9 && count < 60; gy += yStep, count++) {
                paths.push({
                  segments: [
                    { kind: 'move', to: [xMin, gy] },
                    { kind: 'line', to: [xMax, gy] },
                  ],
                  arrowEnd: false,
                  arrowStart: false,
                  dashStyle: gridDash,
                  smooth: false,
                  color: gColor,
                  width: 0.9,
                });
              }
            }
            prevPt = lastPt;
            lastPt = pt;
            pendingOp = 'none';
            pendingGridOpts = '';
            continue;
          }

          if (pendingOp === 'none') {
            if (curSegments.length > 0) flushSubpath(false);
            curSegments.push({ kind: 'move', to: pt });
          } else if (pendingOp === 'line') {
            if (curSegments.length === 0 && lastPt) curSegments.push({ kind: 'move', to: lastPt });
            curSegments.push({ kind: 'line', to: pt });
          } else if (pendingOp === 'vh' && lastPt) {
            if (curSegments.length === 0) curSegments.push({ kind: 'move', to: lastPt });
            curSegments.push({ kind: 'line', to: [lastPt[0], pt[1]] });
            curSegments.push({ kind: 'line', to: pt });
          } else if (pendingOp === 'hv' && lastPt) {
            if (curSegments.length === 0) curSegments.push({ kind: 'move', to: lastPt });
            curSegments.push({ kind: 'line', to: [pt[0], lastPt[1]] });
            curSegments.push({ kind: 'line', to: pt });
          } else if (pendingOp === 'to' && lastPt) {
            if (curSegments.length === 0) curSegments.push({ kind: 'move', to: lastPt });
            const dx = pt[0] - lastPt[0];
            const dy = pt[1] - lastPt[1];
            const dist = Math.hypot(dx, dy) || 1;
            const outMatch = /\bout\s*=\s*([+-]?\d*\.?\d+)/i.exec(pendingToOpts);
            const inMatch = /\bin\s*=\s*([+-]?\d*\.?\d+)/i.exec(pendingToOpts);
            if (outMatch && inMatch) {
              const outRad = (Number(outMatch[1]) * Math.PI) / 180;
              const inRad = (Number(inMatch[1]) * Math.PI) / 180;
              const len = dist * 0.38;
              curSegments.push({
                kind: 'cubic',
                c1: [lastPt[0] + len * Math.cos(outRad), lastPt[1] + len * Math.sin(outRad)],
                c2: [pt[0] + len * Math.cos(inRad), pt[1] + len * Math.sin(inRad)],
                to: pt,
              });
            } else if (/\bbend\s+(left|right)/i.test(pendingToOpts)) {
              const sign = /\bbend\s+left/i.test(pendingToOpts) ? 1 : -1;
              const mx = (lastPt[0] + pt[0]) / 2;
              const my = (lastPt[1] + pt[1]) / 2;
              const nx = (-dy / dist) * dist * 0.25 * sign;
              const ny = (dx / dist) * dist * 0.25 * sign;
              curSegments.push({ kind: 'quad', c1: [mx + nx, my + ny], to: pt });
            } else {
              curSegments.push({ kind: 'line', to: pt });
            }
          }

          prevPt = lastPt;
          lastPt = pt;
          pendingOp = 'none';
          pendingToOpts = '';
          continue;
        }

        k++;
      }
      flushSubpath(false);
    }
  }

  if (paths.length === 0 && dots.length === 0 && geoCircles.length === 0 && labels.length < 2) {
    return '';
  }

  // Compute bounding box (sampling Bezier curves so peaks/valleys are never clipped)
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const includePt = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  for (const p of paths) {
    let cur: [number, number] | null = null;
    for (const seg of p.segments) {
      if (seg.kind === 'move' || seg.kind === 'line') {
        includePt(seg.to[0], seg.to[1]);
        cur = seg.to;
      } else if (seg.kind === 'cubic' && cur) {
        for (let i = 1; i <= 12; i++) {
          const [bx, by] = evalCubicBezier(cur, seg.c1, seg.c2, seg.to, i / 12);
          includePt(bx, by);
        }
        cur = seg.to;
      } else if (seg.kind === 'quad' && cur) {
        for (let i = 1; i <= 12; i++) {
          const [bx, by] = evalQuadBezier(cur, seg.c1, seg.to, i / 12);
          includePt(bx, by);
        }
        cur = seg.to;
      }
    }
  }
  dots.forEach((d) => includePt(d.x, d.y));
  geoCircles.forEach((c) => {
    includePt(c.cx - c.r, c.cy - c.r);
    includePt(c.cx + c.r, c.cy + c.r);
  });
  labels.forEach((l) => includePt(l.x, l.y));

  if (!Number.isFinite(minX)) return '';
  const spanX = Math.max(0.5, maxX - minX);
  const spanY = Math.max(0.5, maxY - minY);
  const pad = 40;
  // Allow wider TikZ variation tables / matrices enough horizontal room so labels never collide
  const targetInnerW = spanX / spanY > 2.0 ? Math.min(640, Math.max(420, spanX * 52)) : 390;
  const targetInnerH = spanX / spanY > 2.0 ? 280 : 295;
  const scale = Math.min(targetInnerW / spanX, targetInnerH / spanY, 64);
  const W = Math.round(spanX * scale + pad * 2);
  const H = Math.round(spanY * scale + pad * 2);
  const sx = (x: number) => pad + (x - minX) * scale;
  const sy = (y: number) => pad + (maxY - y) * scale;

  let svgBody = '';
  for (const p of paths) {
    const dashAttr =
      p.dashStyle === 'dashed'
        ? ' stroke-dasharray="5 4"'
        : p.dashStyle === 'dotted'
          ? ' stroke-dasharray="2 3"'
          : '';
    const fillAttr = p.fill ? ` fill="${p.fill}"` : '';
    const styleAttr = `stroke="${p.color}" stroke-width="${p.width}" stroke-linejoin="round" stroke-linecap="round"${dashAttr}${fillAttr}`;

    const isPurePolyline = p.segments.every((s) => s.kind === 'move' || s.kind === 'line');
    if (p.isDouble && isPurePolyline && p.segments.length === 2) {
      const s0 = p.segments[0];
      const s1 = p.segments[1];
      if ((s0.kind === 'move' || s0.kind === 'line') && (s1.kind === 'move' || s1.kind === 'line')) {
        const x1 = sx(s0.to[0]);
        const y1 = sy(s0.to[1]);
        const x2 = sx(s1.to[0]);
        const y2 = sy(s1.to[1]);
        const len = Math.hypot(x2 - x1, y2 - y1) || 1;
        const nx = (-(y2 - y1) / len) * 2.6;
        const ny = ((x2 - x1) / len) * 2.6;
        svgBody += `<path d="M${(x1 + nx).toFixed(1)} ${(y1 + ny).toFixed(1)}L${(x2 + nx).toFixed(1)} ${(y2 + ny).toFixed(1)}" ${styleAttr}/>`;
        svgBody += `<path d="M${(x1 - nx).toFixed(1)} ${(y1 - ny).toFixed(1)}L${(x2 - nx).toFixed(1)} ${(y2 - ny).toFixed(1)}" ${styleAttr}/>`;
      }
    } else if (p.smooth && isPurePolyline && p.segments.length >= 3) {
      const screenPts = p.segments
        .filter((s): s is { kind: 'move' | 'line'; to: [number, number] } => s.kind === 'move' || s.kind === 'line')
        .map((s): [number, number] => [sx(s.to[0]), sy(s.to[1])]);
      svgBody += `<path d="${buildSmoothSvgPath(screenPts)}" ${styleAttr}/>`;
    } else {
      let d = '';
      for (const seg of p.segments) {
        if (seg.kind === 'move') {
          d += `M${sx(seg.to[0]).toFixed(1)} ${sy(seg.to[1]).toFixed(1)}`;
        } else if (seg.kind === 'line') {
          d += `L${sx(seg.to[0]).toFixed(1)} ${sy(seg.to[1]).toFixed(1)}`;
        } else if (seg.kind === 'cubic') {
          d += `C${sx(seg.c1[0]).toFixed(1)} ${sy(seg.c1[1]).toFixed(1)},${sx(seg.c2[0]).toFixed(1)} ${sy(seg.c2[1]).toFixed(1)},${sx(seg.to[0]).toFixed(1)} ${sy(seg.to[1]).toFixed(1)}`;
        } else if (seg.kind === 'quad') {
          d += `Q${sx(seg.c1[0]).toFixed(1)} ${sy(seg.c1[1]).toFixed(1)},${sx(seg.to[0]).toFixed(1)} ${sy(seg.to[1]).toFixed(1)}`;
        } else if (seg.kind === 'close') {
          d += 'Z';
        }
      }
      svgBody += `<path d="${d}" ${styleAttr}/>`;
    }

    // Arrowheads (works for both straight segments and Bezier curves)
    const nonClose = p.segments.filter((s) => s.kind !== 'close');
    if (p.arrowEnd && nonClose.length >= 2) {
      const last = nonClose[nonClose.length - 1];
      const prev = nonClose[nonClose.length - 2];
      const endPt = last.to;
      const tangentFrom =
        last.kind === 'cubic' ? last.c2 : last.kind === 'quad' ? last.c1 : prev.to;
      const x1 = sx(tangentFrom[0]);
      const y1 = sy(tangentFrom[1]);
      const x2 = sx(endPt[0]);
      const y2 = sy(endPt[1]);
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const head = (a: number) =>
        `${(x2 - 9 * Math.cos(ang + a)).toFixed(1)} ${(y2 - 9 * Math.sin(ang + a)).toFixed(1)}`;
      svgBody += `<path d="M${head(0.38)}L${x2.toFixed(1)} ${y2.toFixed(1)}L${head(-0.38)}" stroke="${p.color}" stroke-width="${p.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    if (p.arrowStart && nonClose.length >= 2) {
      const first = nonClose[0];
      const second = nonClose[1];
      if (first.kind === 'move') {
        const startPt = first.to;
        const tangentTo =
          second.kind === 'cubic' || second.kind === 'quad' ? second.c1 : second.to;
        const x1 = sx(tangentTo[0]);
        const y1 = sy(tangentTo[1]);
        const x2 = sx(startPt[0]);
        const y2 = sy(startPt[1]);
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const head = (a: number) =>
          `${(x2 - 9 * Math.cos(ang + a)).toFixed(1)} ${(y2 - 9 * Math.sin(ang + a)).toFixed(1)}`;
        svgBody += `<path d="M${head(0.38)}L${x2.toFixed(1)} ${y2.toFixed(1)}L${head(-0.38)}" stroke="${p.color}" stroke-width="${p.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    }
  }

  for (const gc of geoCircles) {
    const dashAttr =
      gc.dashStyle === 'dashed'
        ? ' stroke-dasharray="5 4"'
        : gc.dashStyle === 'dotted'
          ? ' stroke-dasharray="2 3"'
          : '';
    const fillAttr = gc.fill ? ` fill="${gc.fill}"` : ' fill="none"';
    svgBody += `<circle cx="${sx(gc.cx).toFixed(1)}" cy="${sy(gc.cy).toFixed(1)}" r="${(gc.r * scale).toFixed(1)}" stroke="${gc.color}" stroke-width="${gc.width}"${dashAttr}${fillAttr}/>`;
  }

  for (const d of dots) {
    const strokeAttr = d.stroke !== 'none' ? ` stroke="${d.stroke}" stroke-width="1.6"` : ' stroke="none"';
    svgBody += `<circle cx="${sx(d.x).toFixed(1)}" cy="${sy(d.y).toFixed(1)}" r="${d.r.toFixed(1)}" fill="${d.fill}"${strokeAttr}/>`;
  }

  const labelOverlay = labels
    .map((l) => {
      const x = sx(l.x).toFixed(1);
      const y = sy(l.y).toFixed(1);
      const tf = tikzAnchorTransform(l.pos);
      const fmt = formatTikzLabel(l.text, l.pos);
      if (!fmt.html) return '';
      const colorStyle = l.color !== 'currentColor' ? `color:${l.color};` : '';
      const sizeStyle = fmt.fontSizePx ? `font-size:${fmt.fontSizePx}px;` : '';
      const weightStyle = fmt.fontWeight ? `font-weight:${fmt.fontWeight};` : '';
      const italicStyle = fmt.fontStyle ? `font-style:${fmt.fontStyle};` : '';
      return `<span class="math-tikz-lbl" style="left:${x}px;top:${y}px;transform:${tf};${colorStyle}${sizeStyle}${weightStyle}${italicStyle}">${fmt.html}</span>`;
    })
    .join('');

  return `<div class="overflow-x-auto"><div class="math-tikz" style="width:${W}px;height:${H}px">${svgWrap(W, H, svgBody)}${labelOverlay}</div></div>`;
}

export const FIG_REGEX =
  /(\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}|\\begin\{tabular\}[\s\S]*?\\end\{tabular\}|\\dothi\{[^{}]*\}\{[^{}]*\}\{[^{}]*\}|\\bieudo\{[^{}]*\}|\\hinh\{[^{}]*\}|\\includegraphics(?:\s*\[[^\]]*\])?\s*\{[^{}]*\})/;

function renderFigureStrict(f: string): { html: string; warning?: string; error?: string } {
  try {
    if (f.startsWith('\\begin{tabular}')) {
      return { html: renderLatexTable(f) };
    }
    const args = [...f.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
    if (f.startsWith('\\dothi')) {
      if (args.length < 3) {
        return {
          html: '<p class="text-sm font-medium text-amber-700 dark:text-amber-400">[Cú pháp \\dothi thiếu tham số]</p>',
          error: 'Lệnh \\dothi cần đủ 3 tham số: \\dothi{biểu_thức}{x_min}{x_max}.',
        };
      }
      return { html: renderFunctionGraph(args[0], args[1], args[2]) };
    }
    if (f.startsWith('\\bieudo')) {
      return { html: renderBarChart(args[0] || '') };
    }
    if (f.startsWith('\\hinh')) {
      const valid = /^(\/_blob\/|data:image\/(png|jpeg|jpg|svg\+xml|webp);base64,|https?:\/\/)/.test(
        args[0] || '',
      );
      if (!valid) {
        return {
          html: '<span class="text-sm font-medium text-amber-700 dark:text-amber-400">[Đường dẫn ảnh không hợp lệ]</span>',
          error: 'Đường dẫn trong lệnh \\hinh{...} không hợp lệ.',
        };
      }
      return {
        html: `<img class="math-fig" alt="Hình minh hoạ" referrerpolicy="no-referrer" src="${escapeHtml(args[0])}" />`,
      };
    }
    if (f.startsWith('\\includegraphics')) {
      const srcPath = (args[0] || '').trim();
      const valid = /^(\/_blob\/|data:image\/(png|jpeg|jpg|svg\+xml|webp);base64,|https?:\/\/)/.test(
        srcPath,
      );
      if (valid) {
        return {
          html: `<img class="math-fig" alt="Hình minh hoạ" referrerpolicy="no-referrer" src="${escapeHtml(srcPath)}" />`,
        };
      }
      return {
        html: `<p class="text-sm font-medium text-amber-700 dark:text-amber-400">[Ảnh cục bộ "${escapeHtml(srcPath)}" — hãy tải ảnh lên bằng nút Chèn hình]</p>`,
        warning: `Lệnh \\includegraphics{${srcPath}} trỏ tới tệp ảnh cục bộ trên máy. Hãy thay bằng nút Chèn hình ở tab Nội dung đề.`,
      };
    }
    const bbtHtml = renderVariationTable(f);
    if (bbtHtml) {
      return { html: bbtHtml };
    }
    const tikzHtml = renderTikzPicture(f);
    if (tikzHtml) {
      return { html: tikzHtml };
    }
    return {
      html: '<p class="text-sm font-medium text-amber-700 dark:text-amber-400">[Hình TikZ chưa hỗ trợ vẽ tự động: hãy chèn ảnh minh hoạ ở tab Nội dung đề]</p>',
      warning: 'Khối TikZ sử dụng lệnh đặc biệt chưa vẽ tự động được — hãy thay bằng ảnh \\hinh{...}.',
    };
  } catch {
    return {
      html: '<p class="text-sm font-medium text-amber-700 dark:text-amber-400">[Không vẽ được hình, hãy kiểm tra lại cú pháp mã]</p>',
      error: `Không thể vẽ hình từ đoạn mã: ${f.slice(0, 60)}...`,
    };
  }
}

/** Extracts optional exam metadata from standard Vietnamese ex_test .tex preamble macros (\def\tdkithi, \def\tdtruong, etc.). */
export function extractLatexMetadata(rawTex: string): {
  name?: string;
  school?: string;
  cls?: string;
  minutes?: number;
} {
  const meta: { name?: string; school?: string; cls?: string; minutes?: number } = {};
  const readDef = (macro: string): string => {
    const m = new RegExp(`\\\\def\\\\${macro}\\s*\\{([^{}]*)\\}`).exec(rawTex);
    return m ? m[1].replace(/\\&/g, '&').trim() : '';
  };
  const name = readDef('tdkithi');
  const school = readDef('tdtruong');
  const cls = readDef('tdlop');
  const timeStr = readDef('tdthoigian');

  if (name) meta.name = name;
  if (school) meta.school = school;
  if (cls) meta.cls = cls;
  if (timeStr) {
    const mins = timeStr.match(/(\d{1,3})\s*(?:phút|p\b|min)/i);
    if (mins) {
      const n = Number(mins[1]);
      if (n >= 1 && n <= 300) meta.minutes = n;
    }
  }
  return meta;
}

const ONE_ARG_MATH_CMDS = new Set([
  'overrightarrow',
  'overleftarrow',
  'overleftrightarrow',
  'vec',
  'vv',
  'widehat',
  'hat',
  'overline',
  'bar',
  'widetilde',
  'tilde',
  'dot',
  'ddot',
  'mathbb',
  'mathcal',
  'mathbf',
  'mathrm',
  'heva',
  'hoac',
]);

const TWO_ARG_MATH_CMDS = new Set([
  'dfrac',
  'frac',
  'tfrac',
  'overset',
  'underset',
  'binom',
]);

const STANDALONE_MATH_CMD_RX =
  /\\(?:infty|le|leq|ge|geq|ne|neq|approx|equiv|pm|mp|times|cdot|div|in|notin|subset|subseteq|supset|supseteq|cup|cap|varnothing|emptyset|forall|exists|perp|parallel|angle|Delta|pi|alpha|beta|gamma|theta|lambda|omega|Rightarrow|Leftrightarrow|rightarrow|leftarrow|to|mapsto)(?![a-zA-Z])/g;

const VIETNAMESE_CHAR_RX =
  /[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵÀÁẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬĐÈÉẺẼẸÊẾỀỂỄỆÌÍỈĨỊÒÓỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÙÚỦŨỤƯỨỪỬỮỰỲÝỶỸỴ]/;

const ALLOWED_MATH_WORDS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'log',
  'ln',
  'lg',
  'lim',
  'max',
  'min',
  'det',
  'exp',
  'mod',
  'dx',
  'dy',
  'dt',
  'dz',
  'du',
  'dv',
  'Oxy',
  'Oxyz',
]);

/**
 * Checks whether a standalone trimmed line/option (without `$` delimiters) is purely
 * a mathematical formula/equation/expression (e.g. "y = x^3 - 3x + 1", "y = -x^4 + 2x^2 + 1",
 * "2x - 3y + z - 5 = 0", "f'(x) = 3x^2 - 6x", "(-1; 2; 3)") with no prose words.
 */
function isPureBareMathExpression(line: string): boolean {
  const t = line.trim();
  if (!t || t.includes('$') || t.length > 220) return false;
  if (VIETNAMESE_CHAR_RX.test(t)) return false;

  // Reject any multi-letter prose word (allow math functions & uppercase geometry labels like AB, ABC, ABCD)
  const words = t.match(/[A-Za-z]+/g) || [];
  for (const w of words) {
    if (w.length === 1) continue;
    if (ALLOWED_MATH_WORDS.has(w)) continue;
    // Allow uppercase vertex/segment labels (e.g. AB, BC, ABC, ABCD, SABCD) up to 6 letters
    if (/^[A-Z]{2,6}$/.test(w)) continue;
    return false;
  }

  // Must contain a clear math signal (power, subscript, equation/inequality, slash/pipe, or variable combined with operator)
  const hasStrongSignal =
    /[\^_=<>|\\]/.test(t) ||
    /[A-Za-z]'?\s*\(/.test(t) ||
    (/[A-Za-z]/.test(t) && /[+\-*/]/.test(t)) ||
    /^\s*[(\[]\s*-?\d+(?:[.,]\d+)?(?:\s*;\s*-?\d+(?:[.,]\d+)?){1,3}\s*[)\]]\s*$/.test(t);

  return hasStrongSignal;
}

/**
 * Wraps inline algebraic equations/polynomials containing `^`, `_`, or `y = ...` / `f(x) = ...`
 * inside Vietnamese prose sentences (e.g. "Cho hàm số y = x^3 - 3x + 1 có..." -> "Cho hàm số $y = x^3 - 3x + 1$ có...").
 */
function wrapInlineAlgebraicFormulas(text: string): string {
  // 1. Equations/functions with explicit LHS like "y = x^3 - 3x + 1", "f(x) = -x^4 + 2x^2 + 1", "y' = 3x^2 - 3"
  let s = text.replace(
    /(^|[\s(:;,])((?:[A-Za-z](?:'|'[A-Za-z0-9]*)?(?:\([A-Za-z0-9,\s]+\))?)\s*=\s*(?:[+\-]?\s*(?:\\?[A-Za-z0-9]+|\([^()]*\))(?:\^(?:\{[^}]+\}|-?[A-Za-z0-9]+)|_(?:\{[^}]+\}|[A-Za-z0-9]+))?(?:\s*[+\-*/]\s*(?:\\?[A-Za-z0-9]+|\([^()]*\))(?:\^(?:\{[^}]+\}|-?[A-Za-z0-9]+)|_(?:\{[^}]+\}|[A-Za-z0-9]+))?)*))(?=$|[\s.,;:?!)])/g,
    (full, prefix: string, expr: string) => {
      const cleaned = expr.trim();
      if (!cleaned || VIETNAMESE_CHAR_RX.test(cleaned)) return full;
      // Ensure no multi-letter prose words slipped in
      const ws = cleaned.match(/[A-Za-z]+/g) || [];
      if (ws.some((w) => w.length > 1 && !ALLOWED_MATH_WORDS.has(w) && !/^[A-Z]{2,6}$/.test(w))) {
        return full;
      }
      return `${prefix}$${cleaned}$`;
    },
  );

  // 2. Standalone inline polynomials/terms containing `^` or single-token `_` outside $...$
  const protectedInline = /(\$(?:\\.|[^$\\])+\$)/g;
  const parts = s.split(protectedInline);
  s = parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      // Match expressions containing at least one power `^` or math subscript `_` (excluding snake_case like foo_bar)
      return part.replace(
        /([+\-]?\s*(?:[A-Za-z0-9]+|\([^()]{1,24}\))(?:\^(?:\{[^}]+\}|-?[A-Za-z0-9]+)|_(?:\{[^}]+\}|[0-9]+|[a-z](?![a-zA-Z])))(?:\s*[+\-*/=<>]\s*(?:[A-Za-z0-9]+|\([^()]{1,24}\))(?:\^(?:\{[^}]+\}|-?[A-Za-z0-9]+)|_(?:\{[^}]+\}|[0-9]+|[a-z](?![a-zA-Z])))?)*)/g,
        (match) => {
          const leadSpace = match.match(/^\s*/)?.[0] ?? '';
          const core = match.trim();
          if (!core || VIETNAMESE_CHAR_RX.test(core)) return match;
          const ws = core.match(/[A-Za-z]+/g) || [];
          if (
            ws.some((w) => w.length > 1 && !ALLOWED_MATH_WORDS.has(w) && !/^[A-Z]{2,6}$/.test(w))
          ) {
            return match;
          }
          return `${leadSpace}$${core}$`;
        },
      );
    })
    .join('');

  return s;
}

function wrapBareMathInPlainGap(gap: string): string {
  // First normalize Unicode combining vector arrow (e.g. "u⃗" or "AB⃗") into $\overrightarrow{...}$
  let s = gap.replace(
    /([A-Za-z][A-Za-z0-9']*)\u20D7/g,
    (_, base: string) => `$\\overrightarrow{${base}}$`,
  );

  // Fast path: if the entire gap (or individual lines in it) is a pure bare math expression without backslashes
  if (!s.includes('\\') && !s.includes('$')) {
    const lines = s.split('\n');
    const convertedLines = lines.map((ln) => {
      if (isPureBareMathExpression(ln)) {
        const leading = ln.match(/^\s*/)?.[0] ?? '';
        const trailing = ln.match(/\s*$/)?.[0] ?? '';
        return `${leading}$${ln.trim()}$${trailing}`;
      }
      return wrapInlineAlgebraicFormulas(ln);
    });
    return convertedLines.join('\n');
  }

  // Scan for bare LaTeX math commands with balanced arguments (e.g. \overrightarrow{B'C'}, \vec{u}, \dfrac{1}{2}, \sqrt[3]{x})
  let out = '';
  let i = 0;
  const len = s.length;

  while (i < len) {
    if (s[i] !== '\\') {
      out += s[i++];
      continue;
    }

    // Read command name
    let nameEnd = i + 1;
    while (nameEnd < len && /[a-zA-Z]/.test(s[nameEnd])) nameEnd++;
    const cmd = s.slice(i + 1, nameEnd);

    if (cmd === 'sqrt') {
      let cursor = nameEnd;
      const opt = readBracketArg(s, cursor);
      if (opt) cursor = opt[1];
      const g1 = readGroup(s, cursor);
      if (g1) {
        let end = g1[1];
        // Absorb trailing scripts/primes like ^2, _1, '
        while (end < len) {
          if (s[end] === "'") {
            end++;
          } else if (s[end] === '^' || s[end] === '_') {
            const sg = readGroup(s, end + 1);
            if (sg) end = sg[1];
            else if (end + 1 < len && /[A-Za-z0-9]/.test(s[end + 1])) end += 2;
            else break;
          } else {
            break;
          }
        }
        out += `$${s.slice(i, end)}$`;
        i = end;
        continue;
      }
    } else if (ONE_ARG_MATH_CMDS.has(cmd)) {
      const g1 = readGroup(s, nameEnd);
      if (g1) {
        let end = g1[1];
        while (end < len) {
          if (s[end] === "'") {
            end++;
          } else if (s[end] === '^' || s[end] === '_') {
            const sg = readGroup(s, end + 1);
            if (sg) end = sg[1];
            else if (end + 1 < len && /[A-Za-z0-9]/.test(s[end + 1])) end += 2;
            else break;
          } else {
            break;
          }
        }
        out += `$${s.slice(i, end)}$`;
        i = end;
        continue;
      } else if (cmd === 'vec' || cmd === 'hat' || cmd === 'bar' || cmd === 'tilde') {
        // Support unbraced single-letter form like "\vec u"
        const mSingle = s.slice(nameEnd).match(/^\s+([A-Za-z])(?![A-Za-z])/);
        if (mSingle) {
          out += `$\\${cmd}{${mSingle[1]}}$`;
          i = nameEnd + mSingle[0].length;
          continue;
        }
      }
    } else if (TWO_ARG_MATH_CMDS.has(cmd)) {
      const g1 = readGroup(s, nameEnd);
      const g2 = g1 ? readGroup(s, g1[1]) : null;
      if (g1 && g2) {
        let end = g2[1];
        while (end < len) {
          if (s[end] === "'") {
            end++;
          } else if (s[end] === '^' || s[end] === '_') {
            const sg = readGroup(s, end + 1);
            if (sg) end = sg[1];
            else if (end + 1 < len && /[A-Za-z0-9]/.test(s[end + 1])) end += 2;
            else break;
          } else {
            break;
          }
        }
        out += `$${s.slice(i, end)}$`;
        i = end;
        continue;
      }
    }

    out += s.slice(i, nameEnd || i + 1);
    i = nameEnd > i ? nameEnd : i + 1;
  }

  // Wrap any remaining standalone math operator commands AND inline algebraic formulas outside $...$
  const protectedInline = /(\$(?:\\.|[^$\\])+\$)/g;
  const parts = out.split(protectedInline);
  out = parts
    .map((p, idx) =>
      idx % 2 === 1
        ? p
        : wrapInlineAlgebraicFormulas(p.replace(STANDALONE_MATH_CMD_RX, (tok) => `$${tok}$`)),
    )
    .join('');

  // Merge adjacent math expressions connected directly by simple math operators (+, -, =, <, >)
  let prev = '';
  let guard = 0;
  while (out !== prev && guard++ < 10) {
    prev = out;
    out = out.replace(
      /\$([^$\n]+)\$(\s*[+\-=<>]\s*)\$([^$\n]+)\$/g,
      (_, left: string, op: string, right: string) => `$${left}${op}${right}$`,
    );
  }

  return out;
}

/**
 * Safely wraps bare LaTeX math commands (like `\overrightarrow{B'C'}`, `\vec{u}`, `\dfrac{1}{2}`, `\sqrt{3}`)
 * AND bare algebraic expressions (like `y = x^3 - 3x + 1`, `y = -x^4 + 2x^2 + 1`, `x^2 + 1`)
 * that accidentally appear outside `$ ... $` delimiters, without touching existing math spans or figure blocks.
 */
export function wrapBareLatexMathCommands(text: string): string {
  if (!text) return text;

  const protectedRx =
    /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$(?:\\.|[^$\\])+\$|\\hinh\{[^}]*\}|\\dothi(?:\[[^\]]*\])?(?:\{[^}]*\}){3}|\\bieudo(?:\[[^\]]*\])?(?:\{[^}]*\}){2}|\\begin\{(?:tabular|tikzpicture)\}[\s\S]*?\\end\{(?:tabular|tikzpicture)\})/g;

  let result = '';
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = protectedRx.exec(text))) {
    if (m.index > lastIndex) {
      result += wrapBareMathInPlainGap(text.slice(lastIndex, m.index));
    }
    result += m[0];
    lastIndex = m.index + m[0].length;
  }

  if (lastIndex < text.length) {
    result += wrapBareMathInPlainGap(text.slice(lastIndex));
  }

  return result;
}

export function renderRichMathHtml(source: string): string {
  return source
    .split(FIG_REGEX)
    .map((part, idx) =>
      idx % 2 === 1
        ? renderFigureStrict(part).html
        : renderFormattedLatexTextToHtml(wrapBareLatexMathCommands(part)),
    )
    .join('');
}

const IMMINI_CHOICE_REGEX = /\\(choiceTFt?|choice|motcot|haicot|boncot|shortans)(?![a-zA-Z])/;
const IMMINI_FIG_HINT_REGEX =
  /\\begin\{(?:tikzpicture|tabular)\}|\\(?:dothi|bieudo|hinh|includegraphics)(?![a-zA-Z])/;

/**
 * Expands Vietnamese ex_test `\immini` (and variants `\immini*`, `\immini[thm]`, `\immini[thm][0.4]`,
 * `\imminiL`, `\imminiR`, `\imminiT`, `\imminiB`) cleanly into linear prompt + figure + choices.
 * Handles:
 * - Multiple optional `[...]` arguments before arg 1 or between arg 1 and arg 2
 * - Standard `{prompt [\choice...]}{figure}` and swapped `{figure}{prompt [\choice...]}` order
 * - Figure wrappers (`\scalebox`, `\resizebox`, `\adjustbox`, `\fbox`, `\centering`, `\begin{center}`)
 */
function expandImmini(body: string): string {
  let b = body;
  let guard = 0;
  let m: RegExpExecArray | null;
  while (guard++ < 25 && (m = /\\immini(?:[LRTB])?\*?(?![a-zA-Z])/.exec(b))) {
    let cursor = m.index + m[0].length;
    // Skip any number of optional [...] arguments before first {...}
    let opt = readBracketArg(b, cursor);
    while (opt) {
      cursor = opt[1];
      opt = readBracketArg(b, cursor);
    }

    const g1 = readGroup(b, cursor);
    if (!g1) break;

    // Also allow optional [...] between arg 1 and arg 2 (e.g. \immini{...}[0.4]{...})
    let cursor2 = g1[1];
    opt = readBracketArg(b, cursor2);
    while (opt) {
      cursor2 = opt[1];
      opt = readBracketArg(b, cursor2);
    }

    const g2 = readGroup(b, cursor2);
    if (!g2) break;

    const a1 = unwrapFigureWrappers(g1[0]).trim();
    const a2 = unwrapFigureWrappers(g2[0]).trim();

    // Detect swapped order: arg 1 is purely a figure while arg 2 has choices or prose
    const a1HasChoice = IMMINI_CHOICE_REGEX.test(a1);
    const a2HasChoice = IMMINI_CHOICE_REGEX.test(a2);
    const a1IsFig = !a1HasChoice && IMMINI_FIG_HINT_REGEX.test(a1);
    const a2IsFig = !a2HasChoice && IMMINI_FIG_HINT_REGEX.test(a2);

    const isSwapped = (a1IsFig && !a2IsFig) || (!a1HasChoice && a2HasChoice);
    const textPart = isSwapped ? a2 : a1;
    const figPart = isSwapped ? a1 : a2;

    let replacement: string;
    if (!figPart) {
      replacement = textPart;
    } else if (!textPart) {
      replacement = figPart;
    } else {
      const choiceIdx = textPart.search(IMMINI_CHOICE_REGEX);
      if (choiceIdx < 0) {
        replacement = `${textPart}\n${figPart}`;
      } else {
        const beforeChoice = textPart.slice(0, choiceIdx).trimEnd();
        const fromChoice = textPart.slice(choiceIdx);
        replacement = beforeChoice
          ? `${beforeChoice}\n${figPart}\n${fromChoice}`
          : `${figPart}\n${fromChoice}`;
      }
    }

    b = b.slice(0, m.index) + replacement + b.slice(g2[1]);
  }
  return b;
}

/** Checks if the source has any LaTeX question environment (\begin{ex}, \begin{bt}, \begin{vd}) */
export function hasLatexQuestionEnvironments(src: string): boolean {
  const uncommented = stripCommentsPreservingLines(src);
  QUESTION_ENV_OPEN_REGEX.lastIndex = 0;
  return QUESTION_ENV_OPEN_REGEX.test(uncommented);
}

/**
 * Extracts STRICTLY \begin{ex}...\end{ex}, \begin{bt}...\end{bt}, and \begin{vd}...\end{vd} blocks
 * from a .tex source and discards 100% of surplus content outside those three environments
 * (preamble, \documentclass, headers, \section, comments outside environments, footers, etc.).
 */
export function extractCleanLatexQuestionBlocks(rawTex: string): {
  cleanedLatex: string;
  count: number;
  hadSurplus: boolean;
} {
  const normalized = rawTex.replace(/\r\n?/g, '\n');
  const uncommented = stripCommentsPreservingLines(normalized);
  const rx = new RegExp(QUESTION_ENV_REGEX.source, 'gi');
  const blocks: string[] = [];
  let lastEnd = 0;
  let hadSurplus = false;
  let m: RegExpExecArray | null;

  while ((m = rx.exec(uncommented))) {
    if (uncommented.slice(lastEnd, m.index).trim().length > 0) {
      hadSurplus = true;
    }
    blocks.push(normalized.slice(m.index, m.index + m[0].length).trim());
    lastEnd = m.index + m[0].length;
  }

  if (blocks.length > 0 && uncommented.slice(lastEnd).trim().length > 0) {
    hadSurplus = true;
  }

  return {
    cleanedLatex: blocks.join('\n\n'),
    count: blocks.length,
    hadSurplus,
  };
}

/**
 * Exact, lossless LaTeX exam parser.
 * - Strictly parses ONLY \begin{ex}...\end{ex}, \begin{bt}...\end{bt}, and \begin{vd}...\end{vd}.
 * - Ignores all surplus .tex content outside those three environments.
 * - Automatically strips optional [metadata] bracket right after \begin{ex}[...].
 * - If source has NO ex/bt/vd environments at all (e.g. user pasted plain text directly into the editor),
 *   seamlessly parses it with parsePlainTextExam so 100% of pasted questions are recognized immediately.
 */
export function parseLatexExam(src: string): ParsedQuestion[] {
  const normalizedSrc = src.replace(/\r\n?/g, '\n');
  const uncommented = stripCommentsPreservingLines(normalizedSrc);

  QUESTION_ENV_REGEX.lastIndex = 0;
  const envMatches: RegExpExecArray[] = [];
  let m: RegExpExecArray | null;
  while ((m = QUESTION_ENV_REGEX.exec(uncommented))) {
    envMatches.push(m);
  }

  // Seamless fallback: if the user pasted plain-text questions ("Câu 1. ... Câu 2. ...") directly into the editor
  if (envMatches.length === 0 && normalizedSrc.trim()) {
    const plainRes = parsePlainTextExam(normalizedSrc);
    if (plainRes.questionCount > 0 && plainRes.latex !== normalizedSrc.trim()) {
      return parseLatexExamFromBlocks(plainRes.latex, plainRes.rawSpans);
    }
    return [];
  }

  return parseLatexExamFromBlocks(normalizedSrc);
}

function parseLatexExamFromBlocks(
  src: string,
  plainSpans?: Array<{ rawBlock: string; startLine: number; endLine: number }>,
): ParsedQuestion[] {
  const uncommented = stripCommentsPreservingLines(src);
  const rx = new RegExp(QUESTION_ENV_REGEX.source, 'gi');
  const results: ParsedQuestion[] = [];
  let m: RegExpExecArray | null;
  let matchIdx = 0;

  while ((m = rx.exec(uncommented))) {
    const envName = m[1];
    const spanOverride = plainSpans?.[matchIdx];
    const rawBlock = spanOverride?.rawBlock ?? src.slice(m.index, m.index + m[0].length);
    const startLine = spanOverride?.startLine ?? lineNumberAt(src, m.index);
    const endLine = spanOverride?.endLine ?? lineNumberAt(src, m.index + m[0].length);
    matchIdx++;

    let body = m[2];
    // Strip optional metadata bracket right after \begin{ex}[Mức độ 1]
    const leadingBracket = /^\s*\[[^\]]*\]/.exec(body);
    if (leadingBracket) {
      body = body.slice(leadingBracket[0].length);
    }

    const { body: bodyWithoutSol, rawSolution } = extractAndStripLoigiai(body);
    body = expandImmini(bodyWithoutSol);
    const cleanedSolution = rawSolution ? cleanLatexText(expandImmini(rawSolution)) : '';

    const cmd = /\\(choiceTFt?|choice|motcot|haicot|boncot|shortans)(?![a-zA-Z])[*!]?/.exec(body);
    if (!cmd) {
      results.push({
        type: 'tl',
        t: cleanLatexText(body),
        o: [],
        a: '',
        ...(cleanedSolution ? { sol: cleanedSolution } : {}),
        rawBlock,
        startLine,
        endLine,
        envName,
        trueIndices: [],
        rawOptionCount: 0,
        trailingText: '',
      });
      continue;
    }

    let cursor = cmd.index + cmd[0].length;
    let optBracket = readBracketArg(body, cursor);
    while (optBracket) {
      cursor = optBracket[1];
      optBracket = readBracketArg(body, cursor);
    }

    const cmdName = cmd[1];
    const isShortAns = cmdName === 'shortans';
    const isTF = cmdName.includes('TF');

    const rawOptions: string[] = [];
    const maxGroups = isShortAns ? 1 : 8;
    let g: [string, number] | null;
    while (rawOptions.length < maxGroups && (g = readGroup(body, cursor))) {
      rawOptions.push(g[0]);
      cursor = g[1];
    }

    const trailingRaw = cleanLatexText(body.slice(cursor));
    const type = isShortAns ? 'sa' : isTF ? 'tf' : 'mc';

    if (type === 'sa') {
      const rawAns = (rawOptions[0] || '')
        .replace(/^\s*['"]|['"]\s*$/g, '')
        .replace(/\$/g, '')
        .trim();
      const prompt = cleanLatexText(body.slice(0, cmd.index));
      results.push({
        type: 'sa',
        t: trailingRaw ? `${prompt}\n${trailingRaw}` : prompt,
        o: [],
        a: rawAns,
        ...(cleanedSolution ? { sol: cleanedSolution } : {}),
        rawBlock,
        startLine,
        endLine,
        envName,
        trueIndices: [],
        rawOptionCount: rawOptions.length,
        trailingText: trailingRaw,
      });
      continue;
    }

    const displayOptions = rawOptions.slice(0, 4);
    const trueIndices: number[] = [];
    displayOptions.forEach((opt, idx) => {
      if (/\\True(?![a-zA-Z])/.test(opt)) {
        trueIndices.push(idx);
      }
    });

    const cleanedOptions = displayOptions.map((opt) =>
      stripTrailingOptionPunctuation(cleanLatexText(opt.replace(/\\True(?![a-zA-Z])\s*/g, ''))),
    );

    const answer =
      type === 'tf'
        ? displayOptions.map((_, idx) => (trueIndices.includes(idx) ? 'D' : 'S')).join('')
        : trueIndices.length === 1
          ? CHOICE_LETTERS[trueIndices[0]] || ''
          : '';

    const prompt = cleanLatexText(body.slice(0, cmd.index));
    results.push({
      type,
      t: trailingRaw ? `${prompt}\n${trailingRaw}` : prompt,
      o: cleanedOptions,
      a: answer,
      ...(cleanedSolution ? { sol: cleanedSolution } : {}),
      rawBlock,
      startLine,
      endLine,
      envName,
      trueIndices,
      rawOptionCount: rawOptions.length,
      trailingText: trailingRaw,
    });
  }

  return results;
}

/** Checks balance of curly braces `{ }` and `$` math delimiters while respecting escaped `\{`, `\}`, `\$`. */
export function checkSyntaxBalance(text: string): { braceError?: string; mathError?: string } {
  let braceDepth = 0;
  let inlineDollarOpen = false;
  let displayDollarOpen = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '$') {
      if (text[i + 1] === '$') {
        displayDollarOpen = !displayDollarOpen;
        i++;
      } else {
        inlineDollarOpen = !inlineDollarOpen;
      }
      continue;
    }
    if (ch === '{') braceDepth++;
    if (ch === '}') {
      braceDepth--;
      if (braceDepth < 0) {
        return { braceError: 'Thừa dấu đóng ngoặc nhọn `}`.' };
      }
    }
  }

  const res: { braceError?: string; mathError?: string } = {};
  if (braceDepth > 0) {
    res.braceError = `Thiếu ${braceDepth} dấu đóng ngoặc nhọn \`}\`.`;
  }
  if (inlineDollarOpen) {
    res.mathError = 'Thiếu dấu đóng công thức `$` (số lượng dấu `$` bị lẻ).';
  } else if (displayDollarOpen) {
    res.mathError = 'Thiếu cặp dấu đóng công thức `$$`.';
  }
  return res;
}

/**
 * Meticulous pre-export exam auditor.
 * Inspects every question, every figure, syntax balance, duplicate options, answer keys,
 * and unclosed \begin{ex}/\begin{bt}/\begin{vd} environments.
 */
export function auditExam(draft: Pick<ExamDraft, 'name' | 'minutes' | 'src'>): ExamAuditReport {
  const src = (draft.src || '').replace(/\r\n?/g, '\n');
  const uncommented = stripCommentsPreservingLines(src);
  const hasEnvs = hasLatexQuestionEnvironments(src);
  const questions = parseLatexExam(src);
  const issues: AuditIssue[] = [];
  const unparsedSegments: UnparsedSegment[] = [];
  let issueSeq = 0;

  const pushIssue = (
    severity: 'error' | 'warning',
    questionIndex: number | null,
    line: number,
    title: string,
    detail: string,
    endLine?: number,
  ) => {
    issues.push({
      id: `iss-${++issueSeq}`,
      severity,
      questionIndex,
      line,
      endLine,
      title,
      detail,
    });
  };

  if (!draft.name.trim()) {
    pushIssue('error', null, 1, 'Thiếu tên kỳ thi', 'Hãy nhập tên kỳ thi ở tab Thông tin đề.');
  }

  // 1. Check unclosed \begin{ex|bt|vd} or orphan \end{ex|bt|vd} when using LaTeX environments
  if (hasEnvs) {
    const openCount = (uncommented.match(QUESTION_ENV_OPEN_REGEX) || []).length;
    const closeCount = (uncommented.match(QUESTION_ENV_CLOSE_REGEX) || []).length;
    if (openCount !== closeCount) {
      pushIssue(
        'error',
        null,
        1,
        'Khung câu hỏi không khớp \\begin / \\end',
        `Tìm thấy ${openCount} thẻ mở \\begin{ex/bt/vd} nhưng có ${closeCount} thẻ đóng \\end{ex/bt/vd}. Một hoặc nhiều câu hỏi bị bỏ sót do thiếu thẻ đóng/mở.`,
      );
    }
  }

  if (questions.length === 0) {
    pushIssue(
      'error',
      null,
      1,
      'Chưa nhận diện được câu hỏi nào',
      'Mỗi câu hỏi trong file .tex cần nằm trong môi trường \\begin{ex}…\\end{ex}, \\begin{bt}…\\end{bt} hoặc \\begin{vd}…\\end{vd} (hoặc dạng văn bản "Câu 1.", "Câu 2.", ...).',
    );
  }

  // 2. For LaTeX files with ex/bt/vd, all surplus content outside ex/bt/vd is intentionally ignored (discarded).
  //    Only emit a gentle hint when the exam is still in plain-text format.
  if (!hasEnvs && questions.length > 0) {
    pushIssue(
      'warning',
      null,
      1,
      'Đề đang ở dạng văn bản thường (chưa chuẩn hóa sang LaTeX \\begin{ex})',
      'Hệ thống vẫn nhận diện đầy đủ câu hỏi, nhưng nên bấm "Chuẩn hóa sang khung \\begin{ex}" ở tab Nội dung đề để chỉnh sửa đáp án \\True chính xác nhất.',
    );
  }

  // 3. Per-question deep verification
  questions.forEach((q, idx) => {
    const line = q.startLine ?? 1;
    const endLine = q.endLine ?? line;
    const qLabel = `Câu ${idx + 1}`;

    if (!q.t.trim()) {
      pushIssue(
        'error',
        idx,
        line,
        `${qLabel}: Thiếu nội dung đề bài`,
        'Phần thân câu hỏi đang bị trống.',
        endLine,
      );
    }

    const promptBalance = checkSyntaxBalance(q.t);
    if (promptBalance.braceError) {
      pushIssue('error', idx, line, `${qLabel}: Lỗi ngoặc nhọn ở đề bài`, promptBalance.braceError, endLine);
    }
    if (promptBalance.mathError) {
      pushIssue('error', idx, line, `${qLabel}: Lỗi công thức toán ở đề bài`, promptBalance.mathError, endLine);
    }
    if (/\\immini(?:[LRTB])?\*?(?![a-zA-Z])/.test(q.t)) {
      pushIssue(
        'error',
        idx,
        line,
        `${qLabel}: Lỗi cú pháp môi trường \\immini{}{}`,
        'Lệnh \\immini cần đủ 2 cặp ngoặc nhọn {...}{...} đóng mở khớp nhau (phần đề bài và phần hình vẽ).',
        endLine,
      );
    }

    q.o.forEach((opt, k) => {
      const optLabel = q.type === 'tf' ? `${'abcd'[k]})` : `${CHOICE_LETTERS[k]}.`;
      if (!opt.trim()) {
        pushIssue(
          'error',
          idx,
          line,
          `${qLabel}: Phương án ${optLabel} bị trống`,
          `Nội dung lựa chọn ${optLabel} chưa có dữ liệu.`,
          endLine,
        );
      }
      const optBalance = checkSyntaxBalance(opt);
      if (optBalance.braceError) {
        pushIssue(
          'error',
          idx,
          line,
          `${qLabel}: Lỗi ngoặc nhọn ở phương án ${optLabel}`,
          optBalance.braceError,
          endLine,
        );
      }
      if (optBalance.mathError) {
        pushIssue(
          'error',
          idx,
          line,
          `${qLabel}: Lỗi công thức toán ở phương án ${optLabel}`,
          optBalance.mathError,
          endLine,
        );
      }
    });

    if (q.type === 'mc') {
      if ((q.rawOptionCount ?? q.o.length) !== 4) {
        pushIssue(
          'error',
          idx,
          line,
          `${qLabel}: Số phương án chưa đúng (${q.rawOptionCount ?? q.o.length}/4)`,
          'Câu trắc nghiệm \\choice cần có đúng 4 phương án A, B, C, D.',
          endLine,
        );
      }
      const trueCount = q.trueIndices?.length ?? 0;
      if (trueCount === 0) {
        pushIssue(
          'error',
          idx,
          line,
          `${qLabel}: Chưa đánh dấu đáp án đúng (\\True)`,
          'Hãy thêm lệnh \\True vào trước nội dung phương án đúng.',
          endLine,
        );
      } else if (trueCount > 1) {
        const letters = (q.trueIndices || []).map((i) => CHOICE_LETTERS[i]).join(', ');
        pushIssue(
          'error',
          idx,
          line,
          `${qLabel}: Có nhiều hơn 1 đáp án \\True (${letters})`,
          'Câu trắc nghiệm 1 lựa chọn chỉ được phép có duy nhất 1 phương án gắn \\True.',
          endLine,
        );
      }

      const seen = new Map<string, number>();
      q.o.forEach((opt, k) => {
        const key = opt.replace(/\s+/g, '').toLowerCase();
        if (key && seen.has(key)) {
          pushIssue(
            'warning',
            idx,
            line,
            `${qLabel}: Hai phương án ${CHOICE_LETTERS[seen.get(key)!]} và ${CHOICE_LETTERS[k]} trùng nội dung`,
            'Kiểm tra lại xem có gõ nhầm phương án trùng nhau không.',
            endLine,
          );
        } else if (key) {
          seen.set(key, k);
        }
      });
    } else if (q.type === 'tf') {
      if ((q.rawOptionCount ?? q.o.length) !== 4) {
        pushIssue(
          'error',
          idx,
          line,
          `${qLabel}: Số ý Đúng/Sai chưa đúng (${q.rawOptionCount ?? q.o.length}/4)`,
          'Câu \\choiceTF cần có đủ 4 mệnh đề a, b, c, d.',
          endLine,
        );
      }
      if ((q.trueIndices?.length ?? 0) === 0) {
        pushIssue(
          'warning',
          idx,
          line,
          `${qLabel}: Cả 4 mệnh đề đều là Sai (SSSS)`,
          'Xác nhận lại xem câu này thực sự cả 4 ý đều Sai hay bạn quên đánh dấu \\True cho các ý Đúng.',
          endLine,
        );
      }
    } else if (q.type === 'sa') {
      if (!q.a.trim()) {
        pushIssue(
          'error',
          idx,
          line,
          `${qLabel}: Thiếu đáp án trả lời ngắn`,
          'Lệnh \\shortans{...} đang để trống đáp án.',
          endLine,
        );
      } else if (q.a.trim().length > 12) {
        pushIssue(
          'warning',
          idx,
          line,
          `${qLabel}: Đáp án trả lời ngắn hơi dài (${q.a.trim().length} ký tự)`,
          `Đáp án hiện tại là "${q.a.trim()}". Theo chuẩn THPT, trả lời ngắn thường là số gọn (tối đa 4–6 ký tự).`,
          endLine,
        );
      }
    } else if (q.type === 'tl') {
      pushIssue(
        'warning',
        idx,
        line,
        `${qLabel}: Nhận diện là Tự luận (không tự chấm điểm)`,
        'Câu này chưa có \\choice, \\choiceTF hoặc \\shortans nên hệ thống sẽ không cộng vào thang điểm tự động.',
        endLine,
      );
    }

    if (q.trailingText) {
      pushIssue(
        'warning',
        idx,
        line,
        `${qLabel}: Có văn bản nằm sau khối đáp án`,
        `Nội dung "${q.trailingText.slice(0, 70)}${q.trailingText.length > 70 ? '…' : ''}" xuất hiện sau \\choice/\\shortans và đã được gộp lên phần đề bài. Hãy kiểm tra lại bố cục.`,
        endLine,
      );
    }

    const allParts = [q.t, ...q.o];
    const combinedText = allParts.join('\n');

    // Completeness check A: Unresolved Word image placeholder
    if (/\[\[IMG_\d+\]\]/.test(combinedText)) {
      pushIssue(
        'error',
        idx,
        line,
        `${qLabel}: Còn mã ảnh nhúng chưa khôi phục ([[IMG_...]])`,
        'Ảnh nhúng từ file Word chưa được khôi phục hoàn chỉnh. Hãy bấm "Quét lại câu này" hoặc tải lại file Word.',
        endLine,
      );
    }

    // Completeness check B: Garbled MathType/PDF font characters
    if (/[\uF000-\uF8FF\uFFFD]/.test(combinedText)) {
      pushIssue(
        'error',
        idx,
        line,
        `${qLabel}: Phát hiện ký tự lỗi font công thức toán`,
        'Câu hỏi còn sót ký tự lỗi font từ Word/MathType. Hãy bấm "Quét lại câu này" để chuẩn hóa sang LaTeX sạch.',
        endLine,
      );
    }

    // Completeness check C: Explicit reference to figure / graph / BBT / chart / data table without any figure present
    const referencesVisual =
      /(?:như\s+hình(?:\s+vẽ)?(?:\s+(?:bên|dưới|trên|sau))?|hình\s+(?:vẽ\s+)?(?:bên|dưới\s+đây|trên|sau)|đồ\s+thị\s+(?:như\s+hình|hình\s+bên|bên\s+dưới|dưới\s+đây|sau)|bảng\s+(?:biến\s+thiên|xét\s+dấu)\s+(?:như\s+sau|sau|dưới\s+đây|bên\s+dưới|hình\s+bên)|bảng\s+(?:số\s+liệu|thống\s+kê|tần\s+số|giá\s+trị)\s+(?:như\s+sau|sau|dưới\s+đây|bên)|biểu\s+đồ\s+(?:bên|dưới\s+đây|sau|như\s+hình|cột\s+bên|tròn\s+bên))/i.test(
        q.t.normalize('NFC'),
      );
    const hasVisual =
      /\\hinh\{|\\begin\{tikzpicture\}|\\dothi\{|\\bieudo\{|\\begin\{tabular\}/.test(combinedText);
    if (referencesVisual && !hasVisual) {
      pushIssue(
        'error',
        idx,
        line,
        `${qLabel}: Thiếu hình vẽ / bảng biểu được nhắc trong đề bài`,
        'Câu dẫn có nhắc đến hình vẽ, đồ thị, bảng biến thiên hoặc bảng số liệu nhưng nội dung hiện chưa có hình/bảng kèm theo. Hãy bấm "Quét lại câu này" hoặc bổ sung trước khi xuất bản.',
        endLine,
      );
    }

    // Completeness check D: Unsplit options leaked into stem on sa/tl questions
    if (q.type === 'sa' || q.type === 'tl') {
      const leakedMc =
        /(?:^|\s)A\s*[.)]\s+\S+[\s\S]*?(?:^|\s)B\s*[.)]\s+\S+[\s\S]*?(?:^|\s)C\s*[.)]\s+\S+/.test(
          q.t,
        );
      const leakedTf =
        /(?:^|\n)\s*a\)\s+\S+[\s\S]*?(?:^|\n)\s*b\)\s+\S+[\s\S]*?(?:^|\n)\s*c\)\s+\S+/.test(q.t);
      if (leakedMc || leakedTf) {
        pushIssue(
          'error',
          idx,
          line,
          `${qLabel}: Các phương án bị dính vào câu dẫn chưa tách riêng`,
          'Nội dung câu dẫn đang chứa các phương án A/B/C/D hoặc a/b/c/d. Hãy bấm "Quét lại câu này" để tách chuẩn câu dẫn và phương án.',
          endLine,
        );
      }
    }

    allParts.forEach((segment) => {
      const pieces = segment.split(FIG_REGEX);
      for (let i = 1; i < pieces.length; i += 2) {
        const res = renderFigureStrict(pieces[i]);
        if (res.error) {
          pushIssue('error', idx, line, `${qLabel}: Lỗi vẽ hình / đồ thị / bảng`, res.error, endLine);
        } else if (res.warning) {
          pushIssue('warning', idx, line, `${qLabel}: Hình vẽ cần kiểm tra`, res.warning, endLine);
        }
      }
    });
  });

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const issuesByQuestion: Record<number, AuditIssue[]> = {};
  issues.forEach((iss) => {
    if (iss.questionIndex !== null) {
      if (!issuesByQuestion[iss.questionIndex]) {
        issuesByQuestion[iss.questionIndex] = [];
      }
      issuesByQuestion[iss.questionIndex].push(iss);
    }
  });

  return {
    questions,
    issues,
    errors,
    warnings,
    unparsedSegments,
    canExport: errors.length === 0 && questions.length > 0,
    issuesByQuestion,
  };
}

/**
 * Safely checks whether a trailing block after "BẢNG ĐÁP ÁN / ĐÁP ÁN" is truly an answer-key table
 * and NOT the middle of an exam containing full questions!
 */
function isGenuineTrailingAnswerKeyBlock(block: string): boolean {
  // If the block contains 4-choice options (A. B. C. D.) or TF statements (a) b) c) d)), it is exam questions, NOT a key table!
  const hasChoices =
    /(?:^|\s)A\s*[.)]\s+/.test(block) &&
    /(?:^|\s)B\s*[.)]\s+/.test(block) &&
    /(?:^|\s)C\s*[.)]\s+/.test(block) &&
    /(?:^|\s)D\s*[.)]\s+/.test(block);
  if (hasChoices) return false;

  const hasTfOptions =
    /(?:^|\n)\s*a\s*[).]\s+/.test(block) &&
    /(?:^|\n)\s*b\s*[).]\s+/.test(block) &&
    /(?:^|\n)\s*c\s*[).]\s+/.test(block) &&
    /(?:^|\n)\s*d\s*[).]\s+/.test(block);
  if (hasTfOptions) return false;

  // If multiple lines are long prose sentences (>140 chars), it is likely full solutions/questions, not a key table
  const longLines = block
    .split('\n')
    .filter((l) => l.trim().length > 140 && !l.includes('|') && !l.includes('\t'));
  if (longLines.length >= 2) return false;

  return true;
}

/**
 * Splits merged PDF/Word lines where the next consecutive question header ("Câu N.") accidentally
 * landed on the end of the previous line (e.g. "D. 5   Câu 2. Cho hàm số...").
 */
function splitInlineMergedQuestionHeaders(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let lastNum = 0;

  for (const line of lines) {
    // Check if the line starts with a question header
    const startMatch = line.match(
      /^\s*(?:Câu|Bài|Question|Problem)\s*(\d{1,3})\b/i,
    );
    if (startMatch) {
      lastNum = Number(startMatch[1]);
    }

    // Look for an inline "Câu N." / "Bài N." inside the line where N === lastNum + 1 (or N === 1 after section)
    let remaining = line;
    let guard = 0;
    while (guard++ < 10) {
      const inlineMatch = remaining.match(
        /(\S[\s\S]*?)(?:[\t ]{1,})((?:Câu|Bài|Question|Problem)\s*(\d{1,3})\s*(?:\([^)]{1,60}\)|\[[^\]]{1,40}\])?\s*[.:)\-–]?\s+[\s\S]+)$/i,
      );
      if (!inlineMatch) break;
      const before = inlineMatch[1];
      const after = inlineMatch[2];
      const nextNum = Number(inlineMatch[3]);
      // Only split if it's strictly consecutive (prev+1) AND not preceded by reference words ("của", "ở", "từ", "theo", "như", "xem", "với", "tại")
      const isReference = /(?:của|ở|từ|theo|như|xem|với|tại|trong|kết quả|giống)\s*$/i.test(before.trim());
      if (!isReference && (nextNum === lastNum + 1 || (lastNum > 0 && nextNum === 1))) {
        out.push(before.trimEnd());
        remaining = after;
        lastNum = nextNum;
      } else {
        break;
      }
    }
    out.push(remaining);
  }
  return out.join('\n');
}

/**
 * High-precision Vietnamese plain-text / Word / PDF exam recognizer.
 * - Handles ALL Vietnamese question formats: Câu 1., Câu 1:, Câu 01., Câu 1), Câu 1 -, Câu 1 (0,25đ):, Bài 1., Question 1., or plain 1. 2. 3.
 * - Handles Section I (MC), Section II (TF), Section III (Short Answer) even when numbering resets to Câu 1 in each section!
 * - NEVER truncates questions on false "Đáp án" matches!
 * - Preserves 100% of original text & exact source line ranges.
 */
export function parsePlainTextExam(rawText: string): {
  latex: string;
  questionCount: number;
  detectedAnswerCount: number;
  notes: string[];
  rawSpans: Array<{ rawBlock: string; startLine: number; endLine: number }>;
} {
  // Normalize Unicode NFC (fixes decomposed Vietnamese like "Phần"), NBSP, zero-width chars, Windows newlines
  const normalized = rawText
    .normalize('NFC')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      if (/^(?:Mã\s*đề\s*\w+\s*[-–]?\s*)?(?:Trang|Page)\s*\d+\s*(?:\/|of)\s*\d+\s*$/i.test(t)) {
        return false;
      }
      if (/^[\-–—_=*\s]{2,}(?:HẾT|Hết|END)[\-–—_=*\s]{2,}$/.test(t) || /^[\-–—_=*]{5,}$/.test(t)) {
        return false;
      }
      if (/^[-–—*\s]*HẾT[-–—*\s]*$/i.test(t)) {
        return false;
      }
      if (/^\(?\s*(?:Thí\s+sinh|Học\s+sinh)\s+không\s+được\s+sử\s+dụng\s+tài\s+liệu/i.test(t)) {
        return false;
      }
      return true;
    })
    .join('\n')
    .trim();
  const notes: string[] = [];

  // If source contains LaTeX question environments (ex, bt, vd), strip ALL surplus outside those environments!
  if (hasLatexQuestionEnvironments(normalized)) {
    const { cleanedLatex, hadSurplus } = extractCleanLatexQuestionBlocks(normalized);
    const parsed = parseLatexExamFromBlocks(cleanedLatex);
    const ansCount = parsed.filter((q) => q.a).length;
    return {
      latex: cleanedLatex,
      questionCount: parsed.length,
      detectedAnswerCount: ansCount,
      notes: [
        hadSurplus
          ? `Đã tự động bỏ toàn bộ phần thừa ngoài môi trường ex/bt/vd — giữ lại chính xác ${parsed.length} câu hỏi.`
          : `Nhận diện chính xác ${parsed.length} câu hỏi trong môi trường ex/bt/vd.`,
      ],
      rawSpans: parsed.map((q) => ({
        rawBlock: q.rawBlock || '',
        startLine: q.startLine || 1,
        endLine: q.endLine || 1,
      })),
    };
  }

  // 1. Safely extract ONLY a genuine trailing Answer Key table at the very end of the document
  const answerKeyBySectionAndNum = new Map<string, string>();
  const answerKeyGlobal = new Map<number, string>();
  let mainText = normalized;

  const keyHeadingRegex =
    /\n\s*(?:BẢNG\s+ĐÁP\s+ÁN|ĐÁP\s+ÁN\s*(?:CHI\s+TIẾT|THAM\s+KHẢO|ĐỀ\s+THI|CHÍNH\s+THỨC)?)\s*:?\s*\n/gi;
  let lastHeadingMatch: RegExpExecArray | null = null;
  let hm: RegExpExecArray | null;
  while ((hm = keyHeadingRegex.exec(normalized))) {
    lastHeadingMatch = hm;
  }

  if (lastHeadingMatch && lastHeadingMatch.index !== undefined) {
    const candidateKeyBlock = normalized.slice(lastHeadingMatch.index + lastHeadingMatch[0].length);
    if (isGenuineTrailingAnswerKeyBlock(candidateKeyBlock)) {
      let keySec: 'mc' | 'tf' | 'sa' | 'auto' = 'auto';
      for (const line of candidateKeyBlock.split('\n')) {
        const sm = line.match(/^\s*(?:PHẦN|Phần)\s+(I{1,3}|[1-3])\b(.*)$/);
        if (sm) {
          const tag = sm[1].toUpperCase();
          const desc = sm[2].toLowerCase();
          keySec =
            desc.includes('đúng') || desc.includes('sai') || tag === 'II' || tag === '2'
              ? 'tf'
              : desc.includes('ngắn') || desc.includes('điền') || tag === 'III' || tag === '3'
                ? 'sa'
                : 'mc';
          continue;
        }
        for (const km of line.matchAll(
          /(?:Câu\s*)?(\d{1,3})\s*[.:)\-–]?\s*([A-D]|[ĐDSđds]{4}|-?\d+(?:[.,]\d+)?)(?=\s|$|[;,|])/g,
        )) {
          const qNum = Number(km[1]);
          const val = km[2].toUpperCase().replace(/Đ/g, 'D');
          if (qNum >= 1 && qNum <= 200) {
            if (keySec !== 'auto') {
              answerKeyBySectionAndNum.set(`${keySec}:${qNum}`, val);
            }
            if (!answerKeyGlobal.has(qNum)) {
              answerKeyGlobal.set(qNum, val);
            }
          }
        }
      }
      const totalMatchedKeys = Math.max(answerKeyGlobal.size, answerKeyBySectionAndNum.size);
      if (totalMatchedKeys >= 2) {
        mainText = normalized.slice(0, lastHeadingMatch.index).trim();
        notes.push(`Đã tự động ghép ${totalMatchedKeys} đáp án từ bảng đáp án ở cuối tệp.`);
      }
    }
  }

  // 2. Fix PDF/Word inline merged question headers
  const preparedText = splitInlineMergedQuestionHeaders(mainText);
  const lines = preparedText.split('\n');

  interface RawQuestionChunk {
    num: number;
    sectionHint: 'mc' | 'tf' | 'sa' | 'auto';
    lines: string[];
    startLine: number;
    endLine: number;
    rawLines: string[];
  }

  let currentSection: 'mc' | 'tf' | 'sa' | 'auto' = 'auto';
  const chunks: RawQuestionChunk[] = [];

  // Permissive, high-accuracy Vietnamese question header regex:
  // Matches: "Câu 1.", "Câu 01:", "Câu 1)", "Câu 1 -", "Câu 1 (0,25đ):", "Câu 1 [NB]:", "Câu 1 Cho...", "Bài 1.", "Question 1."
  // Also tolerates optional leading markdown/bullet symbols (*, -, •, **)
  const qHeaderRegex =
    /^\s*(?:[*•\-–]+\s*)?(?:Câu|Bài|Question|Problem)\s*(\d{1,3})\s*(?:(?:\([^)]{1,80}\)|\[[^\]]{1,60}\])\s*)*(?:[.:)\-–/]+\s*|\s+(?=\S)|$)(.*)$/i;
  const sectionRegex = /^\s*(?:[*•\-–#]+\s*)?(?:PHẦN|Phần)\s+(I{1,3}|[1-3])\b(.*)$/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    const secMatch = line.match(sectionRegex);
    if (secMatch) {
      const tag = secMatch[1].toUpperCase();
      const desc = secMatch[2].toLowerCase();
      if (desc.includes('đúng') || desc.includes('sai') || tag === 'II' || tag === '2') {
        currentSection = 'tf';
      } else if (desc.includes('ngắn') || desc.includes('điền') || tag === 'III' || tag === '3') {
        currentSection = 'sa';
      } else if (tag === 'I' || tag === '1') {
        currentSection = 'mc';
      }
      continue;
    }

    const qm = line.match(qHeaderRegex);
    if (qm) {
      const qNum = Number(qm[1]);
      // Strip leading punctuation/spaces left in captured content (e.g. if line had "Câu 1 . Nội dung")
      const firstLineText = (qm[2] || '').replace(/^\s*[.:)\-–]+\s*/, '').trim();
      chunks.push({
        num: qNum,
        sectionHint: currentSection,
        lines: firstLineText ? [firstLineText] : [],
        startLine: lineNo,
        endLine: lineNo,
        rawLines: [line],
      });
    } else if (chunks.length > 0) {
      const cur = chunks[chunks.length - 1];
      cur.lines.push(line);
      cur.rawLines.push(line);
      cur.endLine = lineNo;
    }
  }

  // Fallback: if NO "Câu N / Bài N" headers were found, try plain sequential numbered questions ("1. ...", "2. ...", "3. ...")
  if (chunks.length === 0) {
    let expectedNum = 1;
    let sec: 'mc' | 'tf' | 'sa' | 'auto' = 'auto';
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNo = i + 1;
      const secMatch = line.match(sectionRegex);
      if (secMatch) {
        const tag = secMatch[1].toUpperCase();
        const desc = secMatch[2].toLowerCase();
        sec =
          desc.includes('đúng') || desc.includes('sai') || tag === 'II' || tag === '2'
            ? 'tf'
            : desc.includes('ngắn') || desc.includes('điền') || tag === 'III' || tag === '3'
              ? 'sa'
              : 'mc';
        expectedNum = 1;
        continue;
      }
      const nm = line.match(/^\s*(\d{1,3})\s*[.)]\s+(.+)$/);
      if (nm && (Number(nm[1]) === expectedNum || Number(nm[1]) === expectedNum + 1)) {
        const n = Number(nm[1]);
        chunks.push({
          num: n,
          sectionHint: sec,
          lines: [nm[2].trim()],
          startLine: lineNo,
          endLine: lineNo,
          rawLines: [line],
        });
        expectedNum = n + 1;
      } else if (chunks.length > 0) {
        const cur = chunks[chunks.length - 1];
        cur.lines.push(line);
        cur.rawLines.push(line);
        cur.endLine = lineNo;
      }
    }
    if (chunks.length > 0) {
      notes.push(`Đã nhận diện ${chunks.length} câu hỏi theo định dạng đánh số thứ tự (1., 2., 3., ...).`);
    }
  }

  if (chunks.length === 0) {
    return {
      latex: normalized,
      questionCount: 0,
      detectedAnswerCount: 0,
      notes: ['Không tìm thấy tiêu đề câu hỏi dạng "Câu 1.", "Bài 1.", "1." hoặc "\\begin{ex}".'],
      rawSpans: [],
    };
  }

  let detectedAnswers = 0;
  const rawSpans: Array<{ rawBlock: string; startLine: number; endLine: number }> = [];

  const exBlocks = chunks.map((chunk, idx) => {
    let body = chunk.lines.join('\n').trim();
    const qNumber = chunk.num || idx + 1;

    rawSpans.push({
      rawBlock: chunk.rawLines.join('\n').trim(),
      startLine: chunk.startLine,
      endLine: chunk.endLine,
    });

    // Extract inline explicit answer line inside the question block (e.g. "Đáp án: B", "Chọn A", "Đáp số: 2,5")
    let inlineAns = '';
    const inlineAnsMatch = body.match(
      /(?:^|\n)\s*(?:Đáp\s+án|Đáp\s+số|Chọn|ĐA|KQ|Trả\s+lời)\s*[:.]?\s*([^\n]+)$/i,
    );
    if (inlineAnsMatch && inlineAnsMatch.index !== undefined) {
      inlineAns = inlineAnsMatch[1].trim();
      body = body.slice(0, inlineAnsMatch.index).trim();
    }

    // Lookup answer key preferring section-specific key first (handles reset numbering across Phần I/II/III!)
    const lookedUpKey =
      (chunk.sectionHint !== 'auto'
        ? answerKeyBySectionAndNum.get(`${chunk.sectionHint}:${qNumber}`)
        : undefined) ||
      answerKeyGlobal.get(qNumber) ||
      '';

    // Try extracting 4 multiple-choice options A, B, C, D
    const mcExtracted = extractOrderedOptions(body, ['A', 'B', 'C', 'D'], false);
    if (mcExtracted && chunk.sectionHint !== 'tf') {
      const explicitLetterMatch = (inlineAns || lookedUpKey).match(/\b([A-D])\b/i);
      const explicitIdx = explicitLetterMatch
        ? CHOICE_LETTERS.indexOf(explicitLetterMatch[1].toUpperCase())
        : -1;

      const anyMarked = mcExtracted.options.some((o) => o.markedTrue);
      const finalOptions = mcExtracted.options.map((opt, k) => {
        const isTrue = opt.markedTrue || (explicitIdx === k && !anyMarked);
        return `{${isTrue ? '\\True ' : ''}${opt.text}}`;
      });

      if (anyMarked || explicitIdx >= 0) {
        detectedAnswers++;
      }

      return `\\begin{ex}\n${mcExtracted.prompt}\n\\choice${finalOptions.join('')}\n\\end{ex}`;
    }

    // Try extracting 4 True/False statements a), b), c), d)
    const tfExtracted = extractOrderedOptions(body, ['a', 'b', 'c', 'd'], true);
    if (tfExtracted) {
      const keyStr = (inlineAns || lookedUpKey)
        .toUpperCase()
        .replace(/Đ/g, 'D')
        .replace(/[^DS]/g, '');

      const hasMarkers = tfExtracted.options.some((o) => o.markedTrue || o.markedFalse);
      if (hasMarkers || keyStr.length === 4) {
        detectedAnswers++;
      }

      const finalOptions = tfExtracted.options.map((opt, k) => {
        const isTrue = hasMarkers ? opt.markedTrue : keyStr[k] === 'D';
        return `{${isTrue ? '\\True ' : ''}${opt.text}}`;
      });

      return `\\begin{ex}\n${tfExtracted.prompt}\n\\choiceTF${finalOptions.join('')}\n\\end{ex}`;
    }

    // Try Short Answer (Section III or explicit numeric/short inline answer)
    const shortVal = inlineAns || (chunk.sectionHint === 'sa' ? lookedUpKey : '');
    if (chunk.sectionHint === 'sa' || shortVal) {
      if (shortVal) detectedAnswers++;
      return `\\begin{ex}\n${body}\n\\shortans{${shortVal}}\n\\end{ex}`;
    }

    // Fallback: Essay / uncategorized question (preserved 100% verbatim!)
    return `\\begin{ex}\n${body}\n\\end{ex}`;
  });

  return {
    latex: exBlocks.join('\n\n'),
    questionCount: chunks.length,
    detectedAnswerCount: detectedAnswers,
    notes,
    rawSpans,
  };
}

interface ExtractedOptionItem {
  text: string;
  markedTrue: boolean;
  markedFalse: boolean;
}

/**
 * Accurately locates an ordered sequence of 4 option labels (A/B/C/D or a/b/c/d).
 * Two-pass strategy:
 *   Pass 1: Strict delimiter (start of line, newline, tab, or >=2 spaces)
 *   Pass 2: Single-space fallback for compact PDF/Word rows ("A. 1 B. 2 C. 3 D. 4")
 * Always verifies labels are outside `$ ... $` math expressions.
 */
function extractOrderedOptions(
  body: string,
  labels: [string, string, string, string],
  isLowerTF = false,
): { prompt: string; options: ExtractedOptionItem[] } | null {
  const attempt = (allowSingleSpace: boolean) => {
    const sep = isLowerTF ? '[).]' : '[.)]';
    const prefixBoundary = allowSingleSpace ? '(?:^|\\s)' : '(?:^|\\n|[\\t ]{2,})';

    const findNext = (label: string, fromIdx: number) => {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(
        `${prefixBoundary}((?:\\[\\[TRUE\\]\\]|\\*)?)\\s*${escaped}\\s*${sep}\\s*`,
        'g',
      );
      rx.lastIndex = fromIdx;
      let m: RegExpExecArray | null;
      while ((m = rx.exec(body))) {
        // Ensure we are not inside a $ ... $ math expression
        const prefix = body.slice(0, m.index);
        let dollars = 0;
        for (let i = 0; i < prefix.length; i++) {
          if (prefix[i] === '\\') {
            i++;
            continue;
          }
          if (prefix[i] === '$') dollars++;
        }
        if (dollars % 2 === 0) {
          return {
            matchStart: m.index,
            contentStart: m.index + m[0].length,
            markedTrue: Boolean(m[1]),
          };
        }
      }
      return null;
    };

    const m0 = findNext(labels[0], 0);
    if (!m0) return null;
    const m1 = findNext(labels[1], m0.contentStart);
    if (!m1) return null;
    const m2 = findNext(labels[2], m1.contentStart);
    if (!m2) return null;
    const m3 = findNext(labels[3], m2.contentStart);
    if (!m3) return null;

    const starts = [m0, m1, m2, m3];
    const prompt = body.slice(0, m0.matchStart).replace(/\[\[TRUE\]\]/g, '').trim();
    const options: ExtractedOptionItem[] = starts.map((s, idx) => {
      const end = idx < 3 ? starts[idx + 1].matchStart : body.length;
      let raw = body.slice(s.contentStart, end).trim();
      let markedTrue = s.markedTrue;
      let markedFalse = false;

      if (raw.includes('[[TRUE]]')) {
        markedTrue = true;
        raw = raw.replace(/\[\[TRUE\]\]/g, '').trim();
      }
      if (isLowerTF) {
        if (/\(\s*(?:Đ|Đúng|T|True)\s*\)\s*$/i.test(raw)) {
          markedTrue = true;
          raw = raw.replace(/\(\s*(?:Đ|Đúng|T|True)\s*\)\s*$/i, '').trim();
        } else if (/\(\s*(?:S|Sai|F|False)\s*\)\s*$/i.test(raw)) {
          markedFalse = true;
          raw = raw.replace(/\(\s*(?:S|Sai|F|False)\s*\)\s*$/i, '').trim();
        }
      }
      return { text: raw, markedTrue, markedFalse };
    });

    // Reject false positive if any option ended up completely empty
    if (options.some((o) => !o.text)) return null;
    return { prompt, options };
  };

  return attempt(false) || attempt(true);
}

export function convertPlainTextToEx(text: string): string {
  return parsePlainTextExam(text).latex;
}

export function normalizeShortAnswer(s: string): string {
  return String(s ?? '')
    .replace(/\s/g, '')
    .replace('.', ',')
    .toLowerCase();
}

/** Vietnamese 2025 THPT Math scoring rubric: MC = 0.25, SA = 0.5, TF = 0.1 / 0.25 / 0.5 / 1.0 */
export function gradeQuestionPart(
  q: Pick<StudentQuestion, 'type'>,
  key: string,
  answer = '',
): [number, number] {
  if (q.type === 'mc') return [answer === key && key ? 0.25 : 0, 0.25];
  if (q.type === 'sa') {
    return [normalizeShortAnswer(answer) === normalizeShortAnswer(key) && key ? 0.5 : 0, 0.5];
  }
  if (q.type === 'tf') {
    const matched = [0, 1, 2, 3].filter((k) => answer[k] && answer[k] === key[k]).length;
    return [[0, 0.1, 0.25, 0.5, 1][matched], 1];
  }
  return [0, 0];
}

export function calculateExamScore(
  qs: Array<Pick<StudentQuestion, 'type'>>,
  keys: string[],
  answers: string[],
): number {
  let earned = 0;
  let total = 0;
  qs.forEach((q, i) => {
    const [x, y] = gradeQuestionPart(q, keys[i] ?? '', answers[i] ?? '');
    earned += x;
    total += y;
  });
  return total ? Math.round((earned / total) * 1000) / 100 : 0;
}

const pendingMathJaxContainers = new Set<HTMLElement>();
let mathJaxRetryTimer: ReturnType<typeof setInterval> | null = null;

function flushPendingMathJax(): void {
  const mj = (
    window as unknown as {
      MathJax?: {
        typesetClear?: (els?: HTMLElement[]) => void;
        typesetPromise?: (els?: HTMLElement[]) => Promise<void>;
      };
    }
  ).MathJax;
  if (!mj?.typesetPromise) return;
  const targets = Array.from(pendingMathJaxContainers).filter((el) => el.isConnected);
  pendingMathJaxContainers.clear();
  if (mathJaxRetryTimer) {
    clearInterval(mathJaxRetryTimer);
    mathJaxRetryTimer = null;
  }
  if (targets.length === 0) return;
  try {
    mj.typesetClear?.(targets);
    mj.typesetPromise(targets).catch(() => {});
  } catch {
    // Ignore MathJax readiness race
  }
}

export function typesetMathJax(container?: HTMLElement | null): void {
  if (typeof window === 'undefined') return;
  const mj = (
    window as unknown as {
      MathJax?: {
        typesetClear?: (els?: HTMLElement[]) => void;
        typesetPromise?: (els?: HTMLElement[]) => Promise<void>;
      };
    }
  ).MathJax;

  if (!mj?.typesetPromise) {
    if (container) {
      pendingMathJaxContainers.add(container);
      if (!mathJaxRetryTimer) {
        let attempts = 0;
        mathJaxRetryTimer = setInterval(() => {
          attempts++;
          const readyMj = (
            window as unknown as { MathJax?: { typesetPromise?: unknown } }
          ).MathJax;
          if (readyMj?.typesetPromise) {
            flushPendingMathJax();
          } else if (attempts >= 40) {
            if (mathJaxRetryTimer) {
              clearInterval(mathJaxRetryTimer);
              mathJaxRetryTimer = null;
            }
            pendingMathJaxContainers.clear();
          }
        }, 200);
      }
    }
    return;
  }

  try {
    if (container) {
      mj.typesetClear?.([container]);
      mj.typesetPromise([container]).catch(() => {});
    } else {
      mj.typesetPromise().catch(() => {});
    }
  } catch {
    // Ignore MathJax readiness race
  }
}
