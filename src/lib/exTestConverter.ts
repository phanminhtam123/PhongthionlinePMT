import { formatExamMinutes, type ExamDraft } from '../types/exam';
import {
  parseLatexExam,
  stripTrailingOptionPunctuation,
  wrapBareLatexMathCommands,
} from './mathParser';
import { convertBbtTabularsToTkzTab } from './bbtTableConverter';

const UNICODE_TO_LATEX: Array<[RegExp, string]> = [
  [/≤/g, '$\\le$'],
  [/≥/g, '$\\ge$'],
  [/≠/g, '$\\ne$'],
  [/≈/g, '$\\approx$'],
  [/±/g, '$\\pm$'],
  [/∞/g, '$\\infty$'],
  [/×/g, '$\\times$'],
  [/⇒/g, '$\\Rightarrow$'],
  [/⇔/g, '$\\Leftrightarrow$'],
  [/→/g, '$\\to$'],
  [/∈/g, '$\\in$'],
  [/∉/g, '$\\notin$'],
  [/⊂/g, '$\\subset$'],
  [/∪/g, '$\\cup$'],
  [/∩/g, '$\\cap$'],
  [/∅/g, '$\\varnothing$'],
  [/∀/g, '$\\forall$'],
  [/∃/g, '$\\exists$'],
  [/⊥/g, '$\\perp$'],
  [/∥/g, '$\\parallel$'],
  [/ℝ/g, '$\\mathbb{R}$'],
  [/ℤ/g, '$\\mathbb{Z}$'],
  [/ℕ/g, '$\\mathbb{N}$'],
  [/Δ/g, '$\\Delta$'],
  [/π/g, '$\\pi$'],
  [/α/g, '$\\alpha$'],
  [/β/g, '$\\beta$'],
  [/γ/g, '$\\gamma$'],
  [/θ/g, '$\\theta$'],
  [/λ/g, '$\\lambda$'],
  [/ω/g, '$\\omega$'],
  [/°/g, '$^\\circ$'],
];

const SUPERSCRIPT_CHAR_MAP: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
  '⁺': '+',
  'ⁿ': 'n',
};

const SUBSCRIPT_CHAR_MAP: Record<string, string> = {
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
  'ₙ': 'n',
};

function convertPlainSegmentToLatex(segment: string): string {
  let out = segment;

  // 1. Convert raw Word superscript/subscript tokens produced outside $...$: x^{2} -> $x^{2}$
  //    (Run BEFORE Unicode superscripts so already-wrapped $x^{2}$ is never matched twice!)
  out = out.replace(
    /([A-Za-z0-9)\]])(\^\{[^}]+\}|_\{[^}]+\})/g,
    (_, base: string, script: string) => `$${base}${script}$`,
  );

  // 2. Convert Unicode superscripts attached to a token: x² -> $x^{2}$
  out = out.replace(
    /([A-Za-z0-9)\]])([⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺ⁿ]+)/g,
    (_, base: string, sups: string) => {
      const mapped = Array.from(sups)
        .map((c) => SUPERSCRIPT_CHAR_MAP[c] ?? c)
        .join('');
      return `$${base}^{${mapped}}$`;
    },
  );

  // 3. Convert Unicode subscripts attached to a token: x₁ -> $x_{1}$
  out = out.replace(
    /([A-Za-z)\]])([₀₁₂₃₄₅₆₇₈₉ₙ]+)/g,
    (_, base: string, subs: string) => {
      const mapped = Array.from(subs)
        .map((c) => SUBSCRIPT_CHAR_MAP[c] ?? c)
        .join('');
      return `$${base}_{${mapped}}$`;
    },
  );

  // 4. Convert √(...) or √number outside $...$ -> $\sqrt{...}$
  out = out.replace(/√\(([^)]+)\)/g, '$\\sqrt{$1}$');
  out = out.replace(/√([0-9A-Za-z]+)/g, '$\\sqrt{$1}$');

  // 5. Convert standalone Unicode math operators/symbols outside $...$
  for (const [rx, repl] of UNICODE_TO_LATEX) {
    out = out.replace(rx, repl);
  }

  return out;
}

/**
 * Safely converts plain-text math symbols from Word/PDF into valid LaTeX `$ ... $`
 * WITHOUT modifying existing `$ ... $`, `$$ ... $$`, `\hinh{...}`, `\begin{tabular}...\end{tabular}`,
 * or `\begin{tikzpicture}...\end{tikzpicture}` segments.
 */
export function normalizeMathTextForExTest(text: string): string {
  const preWrapped = wrapBareLatexMathCommands(text);

  // Tokenize protected spans: display math, inline math, \hinh{...}, tabular/tikzpicture environments
  const protectedRx =
    /(\$\$[\s\S]*?\$\$|\$(?:\\.|[^$\\])+\$|\\hinh\{[^}]*\}|\\begin\{(?:tabular|tikzpicture)\}[\s\S]*?\\end\{(?:tabular|tikzpicture)\})/g;

  let result = '';
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = protectedRx.exec(preWrapped))) {
    if (m.index > lastIndex) {
      result += convertPlainSegmentToLatex(preWrapped.slice(lastIndex, m.index));
    }
    result += m[0];
    lastIndex = m.index + m[0].length;
  }

  if (lastIndex < preWrapped.length) {
    result += convertPlainSegmentToLatex(preWrapped.slice(lastIndex));
  }

  return result;
}

/**
 * Formats parsed questions into clean, idiomatic Vietnamese `ex_test` LaTeX source:
 *  - Grouped by Phần I (\choice), Phần II (\choiceTF), Phần III (\shortans), and Tự luận
 *  - Each option on its own line for clear visual auditing and `\True` editing
 *  - Strict `\begin{ex}...\end{ex}` blocks with `%` section & question comments
 */
export function formatExamToExTestLatex(rawLatex: string): string {
  const questions = parseLatexExam(rawLatex);
  if (questions.length === 0) return rawLatex.trim();

  const out: string[] = [];
  let lastType: string | null = null;
  let sectionLocalIndex = 0;

  const sectionHeaderFor = (type: string): string => {
    if (type === 'mc') return '% ===== PHẦN I. CÂU TRẮC NGHIỆM NHIỀU PHƯƠNG ÁN LỰA CHỌN =====';
    if (type === 'tf') return '% ===== PHẦN II. CÂU TRẮC NGHIỆM ĐÚNG SAI =====';
    if (type === 'sa') return '% ===== PHẦN III. CÂU TRẮC NGHIỆM TRẢ LỜI NGẮN =====';
    return '% ===== PHẦN TỰ LUẬN =====';
  };

  questions.forEach((q) => {
    if (q.type !== lastType) {
      if (out.length > 0) out.push('');
      out.push(sectionHeaderFor(q.type));
      lastType = q.type;
      sectionLocalIndex = 0;
    }
    sectionLocalIndex++;

    const prompt = convertBbtTabularsToTkzTab(normalizeMathTextForExTest(q.t)).trim();

    if (q.type === 'mc') {
      const trueIdx = q.trueIndices && q.trueIndices.length > 0 ? q.trueIndices : [];
      const optionLines = [0, 1, 2, 3].map((k) => {
        const optText = stripTrailingOptionPunctuation(normalizeMathTextForExTest(q.o[k] ?? ''));
        const isTrue = trueIdx.includes(k);
        return `{${isTrue ? '\\True ' : ''}${optText}}`;
      });
      out.push(
        `% Câu ${sectionLocalIndex}\n\\begin{ex}\n${prompt}\n\\choice\n${optionLines.join('\n')}\n\\end{ex}`,
      );
      return;
    }

    if (q.type === 'tf') {
      const trueIdx = q.trueIndices && q.trueIndices.length > 0 ? q.trueIndices : [];
      const optionLines = [0, 1, 2, 3].map((k) => {
        const optText = stripTrailingOptionPunctuation(normalizeMathTextForExTest(q.o[k] ?? ''));
        const isTrue = trueIdx.includes(k);
        return `{${isTrue ? '\\True ' : ''}${optText}}`;
      });
      out.push(
        `% Câu ${sectionLocalIndex}\n\\begin{ex}\n${prompt}\n\\choiceTF\n${optionLines.join('\n')}\n\\end{ex}`,
      );
      return;
    }

    if (q.type === 'sa') {
      const ans = (q.a ?? '').trim();
      out.push(
        `% Câu ${sectionLocalIndex}\n\\begin{ex}\n${prompt}\n\\shortans{${ans}}\n\\end{ex}`,
      );
      return;
    }

    out.push(`% Câu ${sectionLocalIndex}\n\\begin{ex}\n${prompt}\n\\end{ex}`);
  });

  return out.join('\n\n').trim();
}

function escapeTexPlain(s: string): string {
  return String(s ?? '')
    .replace(/\\/g, '\\textbackslash ')
    .replace(/([%&#_$^{}])/g, '\\$1')
    .trim();
}

/**
 * Generates a complete, standalone, compilable Vietnamese LaTeX `.tex` document
 * using the `ex_test` package (`\usepackage[dethi]{ex_test}`).
 */
export function buildCompleteExTestDocument(
  draft: Pick<ExamDraft, 'name' | 'school' | 'cls' | 'minutes' | 'src'>,
): string {
  const formattedBody = formatExamToExTestLatex(draft.src);
  // Replace inline base64 images with clean LaTeX placeholders for standalone .tex compilation
  let imgCounter = 0;
  const texSafeBody = formattedBody.replace(/\\hinh\{data:image\/[^}]+\}/g, () => {
    imgCounter++;
    return `% [Hình ảnh nhúng số ${imgCounter} từ tệp gốc — thay bằng \\includegraphics[width=0.5\\linewidth]{hinh${imgCounter}.png} khi biên dịch]`;
  });

  const schoolLine = draft.school.trim()
    ? `\\textbf{${escapeTexPlain(draft.school.toUpperCase())}}\\\\[4pt]\n`
    : '';
  const nameLine = `\\textbf{\\Large ${escapeTexPlain(draft.name || 'ĐỀ KIỂM TRA MÔN TOÁN')}}\\\\[4pt]\n`;
  const subParts = [
    'Môn: Toán',
    draft.cls.trim() ? `Lớp: ${escapeTexPlain(draft.cls)}` : '',
    `Thời gian làm bài: ${formatExamMinutes(draft.minutes, true)}`,
  ].filter(Boolean);

  return `\\documentclass[12pt,a4paper]{article}
\\usepackage[utf8]{vietnam}
\\usepackage{amsmath,amssymb,amsthm,mathrsfs,graphicx}
\\usepackage{tikz,tkz-tab}
\\usetikzlibrary{calc,arrows.meta,angles,quotes,intersections,patterns}
\\usepackage[dethi]{ex_test}
\\usepackage[top=1.5cm, bottom=1.5cm, left=1.8cm, right=1.8cm]{geometry}

\\begin{document}
\\begin{center}
${schoolLine}${nameLine}\\textit{${subParts.join(' -- ')}}
\\end{center}
\\vspace{6pt}

${texSafeBody}

\\end{document}
`;
}
