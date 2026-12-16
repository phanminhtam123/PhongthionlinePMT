import { BookOpen, Check, X } from 'lucide-react';
import { CHOICE_LETTERS, gradeQuestionPart } from '../lib/mathParser';
import type { StudentQuestion } from '../types/exam';
import { MathContent } from './MathContent';

interface QuestionCardProps {
  question: StudentQuestion;
  index: number;
  mode: 'preview' | 'take' | 'review';
  answerKey?: string;
  studentAnswer?: string;
  /** In review mode: show right/wrong status for this question and picked options (default true) */
  showCorrectWrong?: boolean;
  /** In review mode: reveal the official answer key (default true) */
  showAnswerKey?: boolean;
  /** Optional detailed solution extracted from \loigiai{...} */
  solution?: string;
  /** In review mode: render detailed solution box when solution is non-empty */
  showSolution?: boolean;
  onChange?: (value: string) => void;
}

export function QuestionCard({
  question,
  index,
  mode,
  answerKey = '',
  studentAnswer = '',
  showCorrectWrong = true,
  showAnswerKey = true,
  solution = '',
  showSolution = false,
  onChange,
}: QuestionCardProps) {
  const typeLabel =
    question.type === 'mc'
      ? 'Trắc nghiệm 4 lựa chọn'
      : question.type === 'tf'
        ? 'Đúng / Sai'
        : question.type === 'sa'
          ? 'Trả lời ngắn'
          : 'Tự luận';

  const [earned, maxPts] =
    mode === 'review' ? gradeQuestionPart(question, answerKey, studentAnswer) : [0, 0];
  const isFullCredit = mode === 'review' && maxPts > 0 && earned === maxPts;
  const trimmedSolution = solution.trim();

  const setTfAt = (k: number, val: 'D' | 'S') => {
    const current = (studentAnswer || '----').padEnd(4, '-').slice(0, 4).split('');
    current[k] = val;
    onChange?.(current.join(''));
  };

  return (
    <article className="bg-white dark:bg-[#18221e] border border-[#cdd9d2] dark:border-[#34463d] rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#e5ede8] dark:border-[#26352e] pb-3">
        <div className="flex items-baseline gap-2.5">
          <h3 className="text-base font-bold text-[#14503c] dark:text-[#8fd3b6] tabular-nums">
            Câu {index + 1}
          </h3>
          <span className="text-xs text-[#546960] dark:text-[#98aea3]">{typeLabel}</span>
        </div>

        {mode === 'review' && showCorrectWrong && maxPts > 0 && (
          <div
            className={`inline-flex items-center gap-1.5 text-xs font-semibold tabular-nums ${
              isFullCredit
                ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                : 'text-[#b42318] dark:text-[#fda29b]'
            }`}
          >
            {isFullCredit ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
            <span>
              {isFullCredit ? 'Đúng (trọn điểm)' : 'Sai / chưa trọn điểm'} ({earned}/{maxPts})
            </span>
          </div>
        )}
      </div>

      <MathContent source={question.t} className="text-[15px] text-[#17231e] dark:text-[#e6eee9]" />

      {question.type === 'mc' && (
        <div className="space-y-2 pt-1">
          {question.o.map((opt, k) => {
            const letter = CHOICE_LETTERS[k];
            const isRealKey = Boolean(answerKey) && answerKey === letter;
            const revealKey = (mode === 'preview' || mode === 'review') && showAnswerKey;
            const isKeyShown = revealKey && isRealKey;
            const isPicked = (mode === 'take' || mode === 'review') && studentAnswer === letter;
            const pickedCorrect = mode === 'review' && isPicked && isRealKey && showCorrectWrong;
            const pickedWrong = mode === 'review' && isPicked && !isRealKey && showCorrectWrong;

            let optionBoxClass =
              'border-[#dde6e1] dark:border-[#2a3a33] hover:border-[#9eb7aa] dark:hover:border-[#4b6659]';
            if (isKeyShown || pickedCorrect) {
              optionBoxClass =
                'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026]';
            } else if (pickedWrong) {
              optionBoxClass =
                'border-[#b42318]/60 dark:border-[#f04438]/60 bg-[#fef3f2] dark:bg-[#2b1414]';
            } else if (isPicked) {
              optionBoxClass =
                'border-[#14503c] dark:border-[#8fd3b6] bg-[#f4f8f6] dark:bg-[#1d2c26]';
            }

            let circleClass =
              'border-[#14503c] dark:border-[#8fd3b6] text-[#14503c] dark:text-[#8fd3b6]';
            if (isKeyShown || pickedCorrect) {
              circleClass =
                'bg-[#14503c] dark:bg-[#8fd3b6] border-[#14503c] dark:border-[#8fd3b6] text-white dark:text-[#101714]';
            } else if (pickedWrong) {
              circleClass =
                'bg-[#b42318] dark:bg-[#f04438] border-[#b42318] dark:border-[#f04438] text-white';
            } else if (isPicked) {
              circleClass =
                'bg-[#14503c] dark:bg-[#8fd3b6] border-[#14503c] dark:border-[#8fd3b6] text-white dark:text-[#101714]';
            }

            return (
              <label
                key={letter}
                className={`flex items-start gap-3 p-3 rounded-lg border transition-colors ${
                  mode === 'take' ? 'cursor-pointer' : 'cursor-default'
                } ${optionBoxClass}`}
              >
                {mode === 'take' && (
                  <input
                    type="radio"
                    name={`q-${index}`}
                    value={letter}
                    checked={isPicked}
                    onChange={() => onChange?.(letter)}
                    className="sr-only"
                  />
                )}
                <span
                  className={`flex-none w-7 h-7 rounded-full border-2 flex items-center justify-center text-xs font-bold transition-colors ${circleClass}`}
                >
                  {letter}
                </span>
                <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start justify-between gap-1 sm:gap-3 pt-0.5">
                  <div className="min-w-0 overflow-x-auto break-words">
                    <MathContent source={opt} className="text-[15px]" />
                  </div>
                  {mode === 'preview' && isKeyShown && (
                    <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] sm:pt-0.5">
                      Đáp án đúng
                    </span>
                  )}
                  {mode === 'review' && (isKeyShown || isPicked) && (
                    <span
                      className={`shrink-0 whitespace-nowrap text-xs font-semibold sm:pt-0.5 ${
                        pickedCorrect || isKeyShown
                          ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                          : pickedWrong
                            ? 'text-[#b42318] dark:text-[#fda29b]'
                            : 'text-[#546960] dark:text-[#98aea3]'
                      }`}
                    >
                      {pickedCorrect
                        ? 'Em chọn đúng'
                        : isKeyShown
                          ? 'Đáp án đúng'
                          : pickedWrong
                            ? 'Em chọn sai'
                            : 'Em đã chọn'}
                    </span>
                  )}
                </div>
              </label>
            );
          })}
        </div>
      )}

      {question.type === 'tf' && (
        <div className="divide-y divide-[#e5ede8] dark:divide-[#26352e] border-t border-[#e5ede8] dark:border-[#26352e]">
          {question.o.map((opt, k) => {
            const subLetter = 'abcd'[k];
            const picked = studentAnswer[k] === 'D' || studentAnswer[k] === 'S' ? studentAnswer[k] : '';
            const keyVal = answerKey[k] === 'D' || answerKey[k] === 'S' ? answerKey[k] : '';
            const revealKey = (mode === 'preview' || mode === 'review') && showAnswerKey;
            const subCorrect = Boolean(picked && keyVal && picked === keyVal);
            const subWrong = Boolean(picked && keyVal && picked !== keyVal);

            return (
              <div
                key={subLetter}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2 min-w-0 flex-1">
                  <span className="font-semibold text-[#14503c] dark:text-[#8fd3b6] shrink-0">
                    {subLetter})
                  </span>
                  <MathContent source={opt} className="text-[15px]" />
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {(['D', 'S'] as const).map((v) => {
                    const label = v === 'D' ? 'Đúng' : 'Sai';
                    const isKeyShown = revealKey && keyVal === v;
                    const isSelected = (mode === 'take' || mode === 'review') && picked === v;
                    const isPickedCorrect = mode === 'review' && isSelected && subCorrect && showCorrectWrong;
                    const isPickedWrong = mode === 'review' && isSelected && subWrong && showCorrectWrong;

                    let btnClass =
                      'border-[#cdd9d2] dark:border-[#34463d] text-[#4a5d54] dark:text-[#a2b5ab] hover:border-[#14503c] dark:hover:border-[#8fd3b6]';
                    if (isKeyShown || isPickedCorrect) {
                      btnClass =
                        'bg-[#14503c] dark:bg-[#8fd3b6] text-white dark:text-[#101714] border-[#14503c] dark:border-[#8fd3b6]';
                    } else if (isPickedWrong) {
                      btnClass =
                        'bg-[#fef3f2] dark:bg-[#2b1414] text-[#b42318] dark:text-[#fda29b] border-[#b42318]/70 dark:border-[#f04438]/70';
                    } else if (isSelected) {
                      btnClass =
                        'bg-[#14503c]/15 dark:bg-[#8fd3b6]/20 text-[#14503c] dark:text-[#8fd3b6] border-[#14503c] dark:border-[#8fd3b6]';
                    }

                    return (
                      <button
                        key={v}
                        type="button"
                        disabled={mode !== 'take'}
                        onClick={() => mode === 'take' && setTfAt(k, v)}
                        className={`min-w-[68px] px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${btnClass}`}
                      >
                        {label}
                      </button>
                    );
                  })}
                  {mode === 'review' && showCorrectWrong && !showAnswerKey && (
                    <span
                      className={`text-xs font-semibold min-w-[54px] text-right ${
                        subCorrect
                          ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                          : 'text-[#b42318] dark:text-[#fda29b]'
                      }`}
                    >
                      {subCorrect ? 'Đúng' : picked ? 'Sai' : 'Bỏ trống'}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {question.type === 'sa' && (
        <div className="pt-1">
          {mode === 'preview' ? (
            showAnswerKey ? (
              <div className="text-sm text-[#4a5d54] dark:text-[#a2b5ab]">
                Đáp án trả lời ngắn:{' '}
                <span className="font-mono font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                  {answerKey || '(chưa nhập)'}
                </span>
              </div>
            ) : null
          ) : mode === 'take' ? (
            <input
              type="text"
              value={studentAnswer}
              onChange={(e) => onChange?.(e.target.value)}
              aria-label={`Đáp án câu ${index + 1}`}
              placeholder="Nhập đáp án (ví dụ: 2,5 hoặc -3)"
              className="w-full sm:max-w-sm px-3.5 py-2.5 rounded-lg border border-[#cdd9d2] dark:border-[#34463d] bg-[#fafcfb] dark:bg-[#121a17] text-[#17231e] dark:text-[#e6eee9] font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#14503c] dark:focus:ring-[#8fd3b6]"
            />
          ) : (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
              <span>
                Bài làm:{' '}
                <strong className="font-mono">{studentAnswer || '(bỏ trống)'}</strong>
              </span>
              {showAnswerKey ? (
                <span>
                  Đáp án đúng:{' '}
                  <strong className="font-mono text-[#14503c] dark:text-[#8fd3b6]">
                    {answerKey}
                  </strong>
                </span>
              ) : (
                showCorrectWrong && (
                  <span
                    className={`font-semibold text-xs ${
                      isFullCredit
                        ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                        : 'text-[#b42318] dark:text-[#fda29b]'
                    }`}
                  >
                    {isFullCredit ? 'Trả lời đúng' : 'Chưa đúng'}
                  </span>
                )
              )}
            </div>
          )}
        </div>
      )}

      {(mode === 'review' || (mode === 'preview' && showSolution)) && showSolution && trimmedSolution && (
        <div className="rounded-lg border border-[#14503c]/30 dark:border-[#8fd3b6]/30 bg-[#edf6f1]/70 dark:bg-[#142b22]/70 px-4 py-3 space-y-1.5">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#14503c] dark:text-[#8fd3b6]">
            <BookOpen className="w-3.5 h-3.5" />
            <span>Lời giải chi tiết</span>
          </div>
          <MathContent
            source={trimmedSolution}
            className="text-sm text-[#17231e] dark:text-[#e6eee9]"
          />
        </div>
      )}

      {mode === 'preview' && !showSolution && trimmedSolution && (
        <details className="rounded-lg border border-[#dde6e1] dark:border-[#2a3a33] bg-[#fafcfb] dark:bg-[#131c18] px-3.5 py-2.5 text-sm">
          <summary className="cursor-pointer select-none text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] flex items-center gap-1.5">
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span>Lời giải chi tiết (trích từ \loigiai)</span>
          </summary>
          <div className="mt-2 pt-2 border-t border-[#e5ede8] dark:border-[#26352e]">
            <MathContent
              source={trimmedSolution}
              className="text-sm text-[#17231e] dark:text-[#e6eee9]"
            />
          </div>
        </details>
      )}
    </article>
  );
}
