import { formatExamToExTestLatex } from './exTestConverter';
import { hasLatexQuestionEnvironments, parsePlainTextExam } from './mathParser';

export type NewQuestionKind = 'mc' | 'tf' | 'sa' | 'tl';

export const NEW_QUESTION_TEMPLATES: Record<
  NewQuestionKind,
  { label: string; shortLabel: string; latex: string }
> = {
  mc: {
    label: 'Trắc nghiệm 4 lựa chọn',
    shortLabel: 'Trắc nghiệm',
    latex: `\\begin{ex}
Nội dung câu hỏi trắc nghiệm mới...
\\choice
{\\True Đáp án A}
{Đáp án B}
{Đáp án C}
{Đáp án D}
\\loigiai{
Hướng dẫn giải ngắn gọn...
}
\\end{ex}`,
  },
  tf: {
    label: 'Đúng / Sai (4 mệnh đề)',
    shortLabel: 'Đúng / Sai',
    latex: `\\begin{ex}
Cho các mệnh đề sau về ...
\\choiceTF
{\\True Mệnh đề a)}
{Mệnh đề b)}
{\\True Mệnh đề c)}
{Mệnh đề d)}
\\loigiai{
\\itemch Đúng. ...
\\itemch Sai. ...
}
\\end{ex}`,
  },
  sa: {
    label: 'Trả lời ngắn',
    shortLabel: 'Trả lời ngắn',
    latex: `\\begin{ex}
Tính giá trị của biểu thức ...
\\shortans{0}
\\loigiai{
Hướng dẫn giải ngắn gọn...
}
\\end{ex}`,
  },
  tl: {
    label: 'Tự luận',
    shortLabel: 'Tự luận',
    latex: `\\begin{ex}
Giải bài toán sau: ...
\\loigiai{
Lời giải chi tiết...
}
\\end{ex}`,
  },
};

export interface QuestionBlockSpan {
  index: number;
  start: number;
  end: number;
  envName: string;
  rawBlock: string;
}

function stripCommentsPreservingOffsets(src: string): string {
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

export function ensureExTestSource(src: string): string {
  if (hasLatexQuestionEnvironments(src)) return src;
  const parsed = parsePlainTextExam(src);
  if (parsed.questionCount > 0 && parsed.latex.trim()) {
    return formatExamToExTestLatex(parsed.latex);
  }
  return src;
}

export function getQuestionSpans(src: string): QuestionBlockSpan[] {
  const normalized = src.replace(/\r\n?/g, '\n');
  const uncommented = stripCommentsPreservingOffsets(normalized);
  const rx = /\\begin\{\s*(ex|bt|vd)\s*\}([\s\S]*?)\\end\{\s*\1\s*\}/gi;
  const spans: QuestionBlockSpan[] = [];
  let m: RegExpExecArray | null;
  let index = 0;

  while ((m = rx.exec(uncommented))) {
    spans.push({
      index: index++,
      start: m.index,
      end: m.index + m[0].length,
      envName: m[1].toLowerCase(),
      rawBlock: normalized.slice(m.index, m.index + m[0].length),
    });
  }

  return spans;
}

export function getQuestionRawBlockAt(src: string, questionIndex: number): string {
  const normalized = ensureExTestSource(src).replace(/\r\n?/g, '\n');
  const spans = getQuestionSpans(normalized);
  return spans[questionIndex]?.rawBlock ?? '';
}

export function replaceQuestionBlockAt(
  src: string,
  questionIndex: number,
  nextBlock: string,
): { latex: string; ok: boolean } {
  const base = ensureExTestSource(src).replace(/\r\n?/g, '\n');
  const spans = getQuestionSpans(base);
  const target = spans[questionIndex];
  if (!target) {
    return { latex: src, ok: false };
  }
  const cleanReplacement = nextBlock.replace(/\r\n?/g, '\n').trim();
  const updated = base.slice(0, target.start) + cleanReplacement + base.slice(target.end);
  return { latex: updated, ok: true };
}

export function deleteQuestionBlockAt(
  src: string,
  questionIndex: number,
): { latex: string; ok: boolean } {
  const base = ensureExTestSource(src).replace(/\r\n?/g, '\n');
  const spans = getQuestionSpans(base);
  const target = spans[questionIndex];
  if (!target) {
    return { latex: src, ok: false };
  }

  const before = base.slice(0, target.start).replace(/[ \t]+$/g, '');
  const after = base.slice(target.end).replace(/^[ \t]+/g, '');

  let combined: string;
  if (!before.trim() && !after.trim()) {
    combined = '';
  } else if (!before.trim()) {
    combined = after.replace(/^\n+/, '');
  } else if (!after.trim()) {
    combined = before.replace(/\n+$/, '') + '\n';
  } else {
    const cleanBefore = before.replace(/\n+$/, '');
    const cleanAfter = after.replace(/^\n+/, '');
    combined = `${cleanBefore}\n\n${cleanAfter}`;
  }

  return { latex: combined, ok: true };
}

export function insertQuestionBlockAfter(
  src: string,
  afterIndex: number | null,
  newBlock: string,
): { latex: string; insertedIndex: number } {
  const base = ensureExTestSource(src).replace(/\r\n?/g, '\n');
  const cleanNew = newBlock.replace(/\r\n?/g, '\n').trim();
  const spans = getQuestionSpans(base);

  if (spans.length === 0 || afterIndex === null || afterIndex < 0 || afterIndex >= spans.length) {
    const trimmedBase = base.trimEnd();
    const latex = trimmedBase ? `${trimmedBase}\n\n${cleanNew}\n` : `${cleanNew}\n`;
    return { latex, insertedIndex: spans.length };
  }

  const anchor = spans[afterIndex];
  const before = base.slice(0, anchor.end).replace(/\n+$/, '');
  const after = base.slice(anchor.end).replace(/^\n+/, '');
  const latex = after ? `${before}\n\n${cleanNew}\n\n${after}` : `${before}\n\n${cleanNew}\n`;

  return { latex, insertedIndex: afterIndex + 1 };
}

export function blockHasTikzOrExternalImage(block: string): boolean {
  return /\\begin\{\s*tikzpicture\s*\}|\\includegraphics(?:\s*\[[^\]]*\])?\s*\{/i.test(block);
}

/**
 * Inserts `\hinh{dataUrl}` cleanly into a single question's LaTeX block.
 * If `replaceTikz` is true and a `tikzpicture` or `\includegraphics` exists in the block,
 * replaces the first figure in-place (and strips any remaining TikZ/includegraphics blocks in that question).
 * Otherwise appends `\hinh{dataUrl}` right before `\choice`, `\choiceTF`, `\motcot`, `\haicot`, `\boncot`,
 * `\shortans`, `\loigiai`, or `\end{ex|bt|vd}`.
 */
export function insertOrReplaceFigureInBlock(
  block: string,
  dataUrl: string,
  replaceTikz: boolean,
): string {
  const hinhCmd = `\\hinh{${dataUrl}}`;
  let updated = block.replace(/\r\n?/g, '\n');

  if (replaceTikz && blockHasTikzOrExternalImage(updated)) {
    let inserted = false;
    const figRx = /\\begin\{\s*tikzpicture\s*\}[\s\S]*?\\end\{\s*tikzpicture\s*\}|\\includegraphics(?:\s*\[[^\]]*\])?\s*\{[^{}]*\}/gi;
    updated = updated.replace(figRx, () => {
      if (!inserted) {
        inserted = true;
        return hinhCmd;
      }
      return '';
    });
    if (inserted) {
      return updated.replace(/\n{3,}/g, '\n\n');
    }
  }

  const anchorRx = /\\(choiceTFt?|choice|motcot|haicot|boncot|shortans|loigiai)(?![a-zA-Z])|\\end\{\s*(ex|bt|vd)\s*\}/i;
  const m = anchorRx.exec(updated);
  if (m) {
    const before = updated.slice(0, m.index).replace(/\n+$/, '');
    const after = updated.slice(m.index).replace(/^\n+/, '');
    return `${before}\n${hinhCmd}\n${after}`;
  }

  return `${updated.trimEnd()}\n${hinhCmd}`;
}
