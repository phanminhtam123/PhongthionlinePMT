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

/** Removes \loigiai{...} cleanly using balanced braces without deleting content after it. */
function stripLoigiai(body: string): string {
  let out = body;
  let guard = 0;
  while (guard++ < 20) {
    const m = /\\loigiai(?![a-zA-Z])/.exec(out);
    if (!m) break;
    let cursor = m.index + m[0].length;
    const opt = readBracketArg(out, cursor);
    if (opt) cursor = opt[1];
    const g = readGroup(out, cursor);
    if (g) {
      out = out.slice(0, m.index) + out.slice(g[1]);
    } else {
      out = out.slice(0, m.index);
      break;
    }
  }
  return out;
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

function cleanLatexText(s: string): string {
  let out = s
    .replace(/\\(begin|end)\{(center|itemize|enumerate|flushleft|flushright)\}/g, '')
    .replace(/\\item\b\s*/g, '\n• ')
    .replace(/\\(noindent|newline|par)\b/g, '\n\n')
    .replace(/\\(medskip|smallskip|bigskip)\b/g, '\n\n');
  out = unwrapBalancedCommands(out, ['textbf', 'textit', 'emph', 'underline', 'textsc']);
  return flowContinuousProse(out);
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
  for (const c of s) {
    depth += c === '{' ? 1 : c === '}' ? -1 : 0;
    if (c === ',' && depth === 0) {
      result.push('');
    } else {
      result[result.length - 1] += c;
    }
  }
  return result.map((x) => x.trim());
}

function extractCommandArgs(s: string, name: string, count: number): string[] {
  const m = new RegExp(`\\\\${name}\\s*(\\[[^\\]]*\\])?`).exec(s);
  if (!m) return [];
  const res: string[] = [];
  let i = m.index + m[0].length;
  let g: [string, number] | null;
  while (res.length < count && (g = readGroup(s, i))) {
    res.push(g[0]);
    i = g[1];
  }
  return res;
}

function renderVariationTable(s: string): string {
  const parsedArgs = extractCommandArgs(s, 'tkzTabInit', 2).map(splitTopLevel);
  const [rows, xs] = parsedArgs;
  if (!rows || !xs || xs.length === 0) return '';

  const lines: Array<[string, string[]]> = [...s.matchAll(/\\tkzTab(Line|Var)\s*(?=\{)/g)].map((m) => {
    const g = readGroup(s, (m.index ?? 0) + m[0].length);
    return [m[1], g ? splitTopLevel(g[0]) : []];
  });

  const X = (i: number) => 110 + i * 120;
  const W = X(xs.length - 1) + 40;
  let y = 44;
  let g = '';
  let htmlOverlay = '';

  const cell = (cx: number, cy: number, val?: string) => {
    if (val) {
      htmlOverlay += `<span style="left:${cx}px;top:${cy}px">\\(${escapeHtml(val.replace(/\$/g, ''))}\\)</span>`;
    }
  };
  const doubleBars = (x: number, a: number, b: number) => {
    g += svgLine(x - 3, a, x - 3, b) + svgLine(x + 3, a, x + 3, b);
  };

  cell(35, 22, rows[0]?.split('/')[0]);
  xs.forEach((v, i) => cell(X(i), 22, v));

  lines.forEach(([type, vals], r) => {
    const H = type === 'Var' ? 100 : 44;
    g += svgLine(1, y, W - 1, y);
    cell(35, y + H / 2, (rows[r + 1] || '').split('/')[0]);

    if (type === 'Line') {
      vals.forEach((entry, k) => {
        const x = X(k / 2);
        if (entry === 'd') {
          doubleBars(x, y, y + H);
        } else if (entry === 'z' || entry === 't' || entry === '0') {
          g += svgLine(x, y, x, y + H, 'stroke-dasharray="4"');
          if (entry === 'z' || entry === '0') cell(x, y + H / 2, '0');
        } else {
          cell(x, y + H / 2, entry);
        }
      });
    } else {
      let prev: { x: number; y: number; D: boolean } | null = null;
      vals.forEach((entry, i) => {
        const [pos, a, b] = entry.split('/').map((t) => t.trim());
        if (!pos || pos === 'R') return;
        const D = pos.includes('D');
        const parts = pos.split('D');
        const left = parts[0];
        const right = D ? parts[1] : left;
        const Y = (p: string) => (p === '+' ? y + 20 : y + H - 20);
        const x = X(i);
        if (D) {
          doubleBars(x, y, y + H);
          if (left) cell(x - 24, Y(left), a);
          if (right) cell(x + 24, Y(right), left ? b : a);
        } else {
          cell(x, Y(left), a);
        }
        if (prev && left) {
          g += svgArrow(prev.x + (prev.D ? 44 : 24), prev.y, x - (D ? 44 : 24), Y(left));
        }
        prev = right ? { x, y: Y(right), D } : null;
      });
    }
    y += H;
  });

  g += `<rect x="1" y="1" width="${W - 2}" height="${y - 2}"/>` + svgLine(70, 1, 70, y - 1);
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

function evalSafeTikzExpr(rawExpr: string, xVal: number): number {
  const expr = rawExpr
    .replace(/\\x\b/g, 'x')
    .replace(/\\pi\b/g, 'pi')
    .replace(/\s+/g, '');
  if (!/^([0-9x+\-*/^().]|sin|cos|tan|sqrt|abs|ln|log|exp|pi|e)+$/.test(expr)) {
    return NaN;
  }
  const jsExpr = expr
    .replace(/(\d)(?=[x(sctalep])/g, '$1*')
    .replace(/([x)])(?=[x(])/g, '$1*')
    .replace(/sin|cos|tan|sqrt|abs|exp|ln|log|pi|e/g, (n) => {
      const map: Record<string, string> = { ln: 'log', log: 'log10', pi: 'PI', e: 'E' };
      return `Math.${map[n] || n}`;
    })
    .replace(/(x|\d+(?:\.\d+)?|\([^()]*\))\^(-?\d+(?:\.\d+)?)/g, 'Math.pow($1,$2)');
  try {
    const fn = Function('x', `return ${jsExpr}`) as (x: number) => number;
    return fn(xVal);
  } catch {
    return NaN;
  }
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

function resolveTikzCoord(
  raw: string,
  coords: Map<string, [number, number]>,
): [number, number] | null {
  const s = raw.trim();
  if (!s) return null;

  // Calc expression: $(A)+(C)$, $(A)+(0,2.2)$, $(O')!0.5!(B')$
  if (s.startsWith('$') && s.endsWith('$')) {
    const inner = s.slice(1, -1).trim();
    const interp = inner.match(/^\(([^)]+)\)!([0-9.+-]+)!\(([^)]+)\)$/);
    if (interp) {
      const p1 = resolveTikzCoord(interp[1], coords);
      const p2 = resolveTikzCoord(interp[3], coords);
      const t = Number(interp[2]);
      if (p1 && p2 && Number.isFinite(t)) {
        return [p1[0] + t * (p2[0] - p1[0]), p1[1] + t * (p2[1] - p1[1])];
      }
    }
    const sumDiff = inner.match(/^\(([^)]+)\)\s*([+-])\s*\(([^)]+)\)$/);
    if (sumDiff) {
      const p1 = resolveTikzCoord(sumDiff[1], coords);
      const p2 = resolveTikzCoord(sumDiff[3], coords);
      if (p1 && p2) {
        const sign = sumDiff[2] === '-' ? -1 : 1;
        return [p1[0] + sign * p2[0], p1[1] + sign * p2[1]];
      }
    }
    return null;
  }

  // Named coordinate
  if (coords.has(s)) {
    return coords.get(s)!;
  }

  // Numeric pair (x, y)
  const pair = s.match(/^([+-]?\d*\.?\d+)\s*,\s*([+-]?\d*\.?\d+)$/);
  if (pair) {
    const x = Number(pair[1]);
    const y = Number(pair[2]);
    if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
  }
  return null;
}

function parseTikzColor(opts: string, fallback = 'currentColor'): string {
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

/**
 * Vector SVG renderer for standard 2D/3D-projected TikZ math figures:
 * coordinates (including calc + / - / !t!), axes & arrows, dashed/solid polylines & cycles,
 * smooth `plot coordinates {...}`, function plots `plot (\x, {expr})` with `domain=a:b`,
 * filled dots `\fill ... circle (...)`, and MathJax-rendered `\node` labels.
 */
function renderTikzPicture(raw: string): string {
  const startIdx = raw.indexOf('\\begin{tikzpicture}');
  const endIdx = raw.lastIndexOf('\\end{tikzpicture}');
  if (startIdx < 0 || endIdx < 0) return '';

  let bodyStart = startIdx + '\\begin{tikzpicture}'.length;
  const envOpt = readBracketArg(raw, bodyStart);
  if (envOpt) bodyStart = envOpt[1];
  const body = raw.slice(bodyStart, endIdx);

  const coords = new Map<string, [number, number]>();
  const paths: Array<{
    pts: Array<[number, number]>;
    closed: boolean;
    arrowEnd: boolean;
    arrowStart: boolean;
    dashed: boolean;
    smooth: boolean;
    color: string;
    width: number;
  }> = [];
  const dots: Array<{ x: number; y: number; r: number; color: string }> = [];
  const labels: Array<{ x: number; y: number; text: string; pos: string; color: string }> = [];

  const statements = splitTikzStatements(body);

  for (const stmt of statements) {
    // 1. \coordinate (Name) at (expr)
    if (stmt.startsWith('\\coordinate')) {
      let c = '\\coordinate'.length;
      const opt = readBracketArg(stmt, c);
      if (opt) c = opt[1];
      const nameGrp = readParenGroup(stmt, c);
      if (!nameGrp) continue;
      const atIdx = stmt.indexOf('at', nameGrp[1]);
      if (atIdx < 0) continue;
      const valGrp = readParenGroup(stmt, atIdx + 2);
      if (!valGrp) continue;
      const resolved = resolveTikzCoord(valGrp[0], coords);
      if (resolved) coords.set(nameGrp[0].trim(), resolved);
      continue;
    }

    // 2. \node[pos] at (coord) {label}
    if (stmt.startsWith('\\node')) {
      let c = '\\node'.length;
      const opt = readBracketArg(stmt, c);
      const optStr = opt ? opt[0] : '';
      if (opt) c = opt[1];
      const atIdx = stmt.indexOf('at', c);
      if (atIdx < 0) continue;
      const coordGrp = readParenGroup(stmt, atIdx + 2);
      if (!coordGrp) continue;
      const textGrp = readGroup(stmt, coordGrp[1]);
      const pt = resolveTikzCoord(coordGrp[0], coords);
      if (pt && textGrp) {
        labels.push({
          x: pt[0],
          y: pt[1],
          text: textGrp[0].trim(),
          pos: optStr,
          color: parseTikzColor(optStr),
        });
      }
      continue;
    }

    // 3. \fill[opts] (pt) circle (2pt) [node[pos]{text}] ...
    if (stmt.startsWith('\\fill')) {
      let c = stmt.startsWith('\\filldraw') ? '\\filldraw'.length : '\\fill'.length;
      const opt = readBracketArg(stmt, c);
      const optStr = opt ? opt[0] : '';
      if (opt) c = opt[1];
      const color = parseTikzColor(optStr);

      let lastPt: [number, number] | null = null;
      while (c < stmt.length) {
        while (c < stmt.length && /\s/.test(stmt[c])) c++;
        if (c >= stmt.length) break;
        if (stmt[c] === '(') {
          const pGrp = readParenGroup(stmt, c);
          if (!pGrp) break;
          c = pGrp[1];
          const pt = resolveTikzCoord(pGrp[0], coords);
          if (pt) lastPt = pt;
          continue;
        }
        const circleMatch = /^circle\s*\(([^)]+)\)/i.exec(stmt.slice(c));
        if (circleMatch && lastPt) {
          const rNum = parseFloat(circleMatch[1]) || 2;
          dots.push({ x: lastPt[0], y: lastPt[1], r: Math.max(2.6, Math.min(5, rNum * 1.6)), color });
          c += circleMatch[0].length;
          continue;
        }
        if (stmt.slice(c).startsWith('node') && lastPt) {
          c += 4;
          const nOpt = readBracketArg(stmt, c);
          if (nOpt) c = nOpt[1];
          const nGrp = readGroup(stmt, c);
          if (nGrp) {
            c = nGrp[1];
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
        c++;
      }
      continue;
    }

    // 4. \draw[opts] ...
    if (stmt.startsWith('\\draw')) {
      let c = '\\draw'.length;
      const opt = readBracketArg(stmt, c);
      const optStr = opt ? opt[0] : '';
      if (opt) c = opt[1];
      const rest = stmt.slice(c).trim();
      const color = parseTikzColor(optStr);
      const dashed = /\bdashed\b|\bdotted\b/i.test(optStr);
      const smooth = /\bsmooth\b/i.test(optStr);
      const arrowEnd = /->|<->/.test(optStr);
      const arrowStart = /<-|<->/.test(optStr);
      const width = /\bvery\s+thick\b/i.test(optStr)
        ? 2.8
        : /\bthick\b/i.test(optStr)
          ? 2.3
          : dashed
            ? 1.4
            : 1.8;

      // 4a. plot coordinates { (x,y) (x,y) ... }
      const plotCoordMatch = /\bplot\s+coordinates\s*\{([\s\S]*)\}/i.exec(rest);
      if (plotCoordMatch) {
        const pts: Array<[number, number]> = [];
        let k = 0;
        const inner = plotCoordMatch[1];
        while (k < inner.length) {
          const pGrp = readParenGroup(inner, k);
          if (!pGrp) {
            k++;
            continue;
          }
          const pt = resolveTikzCoord(pGrp[0], coords);
          if (pt) pts.push(pt);
          k = pGrp[1];
        }
        if (pts.length >= 2) {
          paths.push({ pts, closed: false, arrowEnd: false, arrowStart: false, dashed, smooth, color, width });
        }
        continue;
      }

      // 4b. plot (\x, {expr}) with domain=a:b, samples=N
      const plotFnMatch = /\bplot\s*\(\s*\\x\s*,\s*\{([\s\S]*?)\}\s*\)/i.exec(rest);
      if (plotFnMatch) {
        const expr = plotFnMatch[1];
        const domMatch = /domain\s*=\s*([+-]?\d*\.?\d+)\s*:\s*([+-]?\d*\.?\d+)/i.exec(optStr);
        const samplesMatch = /samples\s*=\s*(\d+)/i.exec(optStr);
        const dMin = domMatch ? Number(domMatch[1]) : -3;
        const dMax = domMatch ? Number(domMatch[2]) : 3;
        const samples = Math.min(200, Math.max(20, samplesMatch ? Number(samplesMatch[1]) : 60));
        const pts: Array<[number, number]> = [];
        for (let i = 0; i <= samples; i++) {
          const x = dMin + ((dMax - dMin) * i) / samples;
          const y = evalSafeTikzExpr(expr, x);
          if (Number.isFinite(y) && Math.abs(y) < 50) {
            pts.push([x, y]);
          }
        }
        if (pts.length >= 2) {
          paths.push({ pts, closed: false, arrowEnd: false, arrowStart: false, dashed, smooth: false, color, width });
        }
        continue;
      }

      // 4c. General polylines & multiple disconnected subpaths + inline nodes
      let curSubpath: Array<[number, number]> = [];
      let expectLineTo = false;
      let lastPt: [number, number] | null = null;
      let k = 0;

      const flushSubpath = (closed = false) => {
        if (curSubpath.length >= 2) {
          paths.push({
            pts: curSubpath,
            closed,
            arrowEnd,
            arrowStart,
            dashed,
            smooth,
            color,
            width,
          });
        }
        curSubpath = [];
      };

      while (k < rest.length) {
        while (k < rest.length && /\s/.test(rest[k])) k++;
        if (k >= rest.length) break;

        if (rest.startsWith('--', k)) {
          expectLineTo = true;
          k += 2;
          continue;
        }
        if (/^cycle\b/.test(rest.slice(k))) {
          flushSubpath(true);
          expectLineTo = false;
          k += 5;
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
        if (rest[k] === '(') {
          const pGrp = readParenGroup(rest, k);
          if (!pGrp) {
            k++;
            continue;
          }
          k = pGrp[1];
          const pt = resolveTikzCoord(pGrp[0], coords);
          if (pt) {
            if (!expectLineTo && curSubpath.length > 0) {
              flushSubpath(false);
            }
            curSubpath.push(pt);
            lastPt = pt;
            expectLineTo = false;
          }
          continue;
        }
        k++;
      }
      flushSubpath(false);
    }
  }

  if (paths.length === 0 && dots.length === 0) return '';

  // Compute bounding box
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
  paths.forEach((p) => p.pts.forEach(([x, y]) => includePt(x, y)));
  dots.forEach((d) => includePt(d.x, d.y));
  labels.forEach((l) => includePt(l.x, l.y));

  if (!Number.isFinite(minX)) return '';
  const spanX = Math.max(0.5, maxX - minX);
  const spanY = Math.max(0.5, maxY - minY);
  const pad = 38;
  const targetInnerW = 340;
  const targetInnerH = 260;
  const scale = Math.min(targetInnerW / spanX, targetInnerH / spanY, 64);
  const W = Math.round(spanX * scale + pad * 2);
  const H = Math.round(spanY * scale + pad * 2);
  const sx = (x: number) => pad + (x - minX) * scale;
  const sy = (y: number) => pad + (maxY - y) * scale;

  let svgBody = '';
  for (const p of paths) {
    const screenPts: Array<[number, number]> = p.pts.map(([x, y]) => [sx(x), sy(y)]);
    const dashAttr = p.dashed ? ' stroke-dasharray="5 4"' : '';
    const styleAttr = `stroke="${p.color}" stroke-width="${p.width}" stroke-linejoin="round" stroke-linecap="round"${dashAttr}`;

    if (p.smooth && screenPts.length >= 3) {
      svgBody += `<path d="${buildSmoothSvgPath(screenPts)}" ${styleAttr}/>`;
    } else {
      let d = screenPts
        .map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
        .join('');
      if (p.closed) d += 'Z';
      svgBody += `<path d="${d}" ${styleAttr}/>`;
    }

    if (p.arrowEnd && screenPts.length >= 2) {
      const [x1, y1] = screenPts[screenPts.length - 2];
      const [x2, y2] = screenPts[screenPts.length - 1];
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const head = (k: number) => `${(x2 - 9 * Math.cos(ang + k)).toFixed(1)} ${(y2 - 9 * Math.sin(ang + k)).toFixed(1)}`;
      svgBody += `<path d="M${head(0.38)}L${x2.toFixed(1)} ${y2.toFixed(1)}L${head(-0.38)}" stroke="${p.color}" stroke-width="${p.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    if (p.arrowStart && screenPts.length >= 2) {
      const [x1, y1] = screenPts[1];
      const [x2, y2] = screenPts[0];
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const head = (k: number) => `${(x2 - 9 * Math.cos(ang + k)).toFixed(1)} ${(y2 - 9 * Math.sin(ang + k)).toFixed(1)}`;
      svgBody += `<path d="M${head(0.38)}L${x2.toFixed(1)} ${y2.toFixed(1)}L${head(-0.38)}" stroke="${p.color}" stroke-width="${p.width}" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
  }

  for (const d of dots) {
    svgBody += `<circle cx="${sx(d.x).toFixed(1)}" cy="${sy(d.y).toFixed(1)}" r="${d.r.toFixed(1)}" fill="${d.color}" stroke="none"/>`;
  }

  const labelOverlay = labels
    .map((l) => {
      const x = sx(l.x).toFixed(1);
      const y = sy(l.y).toFixed(1);
      const tf = tikzAnchorTransform(l.pos);
      const colorStyle = l.color !== 'currentColor' ? `color:${l.color};` : '';
      const content = l.text.includes('$') ? escapeHtml(l.text) : escapeHtml(l.text);
      return `<span class="math-tikz-lbl" style="left:${x}px;top:${y}px;transform:${tf};${colorStyle}">${content}</span>`;
    })
    .join('');

  return `<div class="overflow-x-auto"><div class="math-tikz" style="width:${W}px;height:${H}px">${svgWrap(W, H, svgBody)}${labelOverlay}</div></div>`;
}

export const FIG_REGEX =
  /(\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}|\\begin\{tabular\}[\s\S]*?\\end\{tabular\}|\\dothi\{[^{}]*\}\{[^{}]*\}\{[^{}]*\}|\\bieudo\{[^{}]*\}|\\hinh\{[^{}]*\})/;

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

export function renderRichMathHtml(source: string): string {
  return source
    .split(FIG_REGEX)
    .map((part, idx) => (idx % 2 === 1 ? renderFigureStrict(part).html : escapeHtml(part)))
    .join('');
}

function expandImmini(body: string): string {
  let b = body;
  let guard = 0;
  let m: RegExpExecArray | null;
  while (guard++ < 20 && (m = /\\immini(?![a-zA-Z])/.exec(b))) {
    let cursor = m.index + m[0].length;
    const opt = readBracketArg(b, cursor);
    if (opt) cursor = opt[1];
    const x = readGroup(b, cursor);
    const y = x && readGroup(b, x[1]);
    if (!x || !y) break;
    const choiceIdx = x[0].search(/\\(choiceTFt?|choice|motcot|haicot|boncot|shortans)(?![a-zA-Z])/);
    const replacement =
      choiceIdx < 0
        ? `${x[0]}\n${y[0]}`
        : `${x[0].slice(0, choiceIdx)}${y[0]}\n${x[0].slice(choiceIdx)}`;
    b = b.slice(0, m.index) + replacement + b.slice(y[1]);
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

    body = stripLoigiai(body);
    body = expandImmini(body);

    const cmd = /\\(choiceTFt?|choice|motcot|haicot|boncot|shortans)(?![a-zA-Z])[*!]?/.exec(body);
    if (!cmd) {
      results.push({
        type: 'tl',
        t: cleanLatexText(body),
        o: [],
        a: '',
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
    const optBracket = readBracketArg(body, cursor);
    if (optBracket) cursor = optBracket[1];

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
function checkSyntaxBalance(text: string): { braceError?: string; mathError?: string } {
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

export function typesetMathJax(container?: HTMLElement | null): void {
  const mj = (
    window as unknown as { MathJax?: { typesetPromise?: (els?: HTMLElement[]) => Promise<void> } }
  ).MathJax;
  if (!mj?.typesetPromise) return;
  try {
    if (container) {
      mj.typesetPromise([container]).catch(() => {});
    } else {
      mj.typesetPromise().catch(() => {});
    }
  } catch {
    // Ignore MathJax readiness race
  }
}
