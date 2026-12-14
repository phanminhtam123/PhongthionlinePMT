import { Check, X } from 'lucide-react';
import { CHOICE_LETTERS, gradeQuestionPart } from '../lib/mathParser';
import type { StudentQuestion } from '../types/exam';
import { MathContent } from './MathContent';

interface QuestionCardProps {
  question: StudentQuestion;
  index: number;
  mode: 'preview' | 'take' | 'review';
  answerKey?: string;
  studentAnswer?: string;
  onChange?: (value: string) => void;
}

export function QuestionCard({
  question,
  index,
  mode,
  answerKey = '',
  studentAnswer = '',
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

        {mode === 'review' && maxPts > 0 && (
          <div
            className={`inline-flex items-center gap-1.5 text-xs font-semibold tabular-nums ${
              isFullCredit
                ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                : 'text-[#b42318] dark:text-[#fda29b]'
            }`}
          >
            {isFullCredit ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />}
            <span>
              {isFullCredit ? 'Đạt trọn điểm' : 'Chưa trọn điểm'} ({earned}/{maxPts})
            </span>
          </div>
        )}
      </div>

      <MathContent source={question.t} className="text-[15px] text-[#17231e] dark:text-[#e6eee9]" />

      {question.type === 'mc' && (
        <div className="space-y-2 pt-1">
          {question.o.map((opt, k) => {
            const letter = CHOICE_LETTERS[k];
            const isKey = (mode === 'preview' || mode === 'review') && answerKey === letter;
            const isPicked = (mode === 'take' || mode === 'review') && studentAnswer === letter;

            return (
              <label
                key={letter}
                className={`flex items-start gap-3 p-3 rounded-lg border transition-colors ${
                  mode === 'take' ? 'cursor-pointer' : 'cursor-default'
                } ${
                  isKey
                    ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#edf6f1] dark:bg-[#163026]'
                    : isPicked
                      ? 'border-[#14503c] dark:border-[#8fd3b6] bg-[#f4f8f6] dark:bg-[#1d2c26]'
                      : 'border-[#dde6e1] dark:border-[#2a3a33] hover:border-[#9eb7aa] dark:hover:border-[#4b6659]'
                }`}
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
                  className={`flex-none w-7 h-7 rounded-full border-2 flex items-center justify-center text-xs font-bold transition-colors ${
                    isKey || isPicked
                      ? 'bg-[#14503c] dark:bg-[#8fd3b6] border-[#14503c] dark:border-[#8fd3b6] text-white dark:text-[#101714]'
                      : 'border-[#14503c] dark:border-[#8fd3b6] text-[#14503c] dark:text-[#8fd3b6]'
                  }`}
                >
                  {letter}
                </span>
                <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-start justify-between gap-1 sm:gap-3 pt-0.5">
                  <div className="min-w-0 overflow-x-auto break-words">
                    <MathContent source={opt} className="text-[15px]" />
                  </div>
                  {mode === 'preview' && isKey && (
                    <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-[#14503c] dark:text-[#8fd3b6] sm:pt-0.5">
                      Đáp án đúng
                    </span>
                  )}
                  {mode === 'review' && (isKey || isPicked) && (
                    <span
                      className={`shrink-0 whitespace-nowrap text-xs font-semibold sm:pt-0.5 ${
                        isKey
                          ? 'text-[#0f6b4b] dark:text-[#7ee0b8]'
                          : 'text-[#b42318] dark:text-[#fda29b]'
                      }`}
                    >
                      {isKey && isPicked
                        ? 'Em chọn đúng'
                        : isKey
                          ? 'Đáp án đúng'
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
                    const isKey = (mode === 'preview' || mode === 'review') && keyVal === v;
                    const isSelected = (mode === 'take' || mode === 'review') && picked === v;

                    return (
                      <button
                        key={v}
                        type="button"
                        disabled={mode !== 'take'}
                        onClick={() => mode === 'take' && setTfAt(k, v)}
                        className={`min-w-[68px] px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
                          isKey
                            ? 'bg-[#14503c] dark:bg-[#8fd3b6] text-white dark:text-[#101714] border-[#14503c] dark:border-[#8fd3b6]'
                            : isSelected
                              ? 'bg-[#14503c]/15 dark:bg-[#8fd3b6]/20 text-[#14503c] dark:text-[#8fd3b6] border-[#14503c] dark:border-[#8fd3b6]'
                              : 'border-[#cdd9d2] dark:border-[#34463d] text-[#4a5d54] dark:text-[#a2b5ab] hover:border-[#14503c] dark:hover:border-[#8fd3b6]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {question.type === 'sa' && (
        <div className="pt-1">
          {mode === 'preview' ? (
            <div className="text-sm text-[#4a5d54] dark:text-[#a2b5ab]">
              Đáp án trả lời ngắn:{' '}
              <span className="font-mono font-semibold text-[#14503c] dark:text-[#8fd3b6]">
                {answerKey || '(chưa nhập)'}
              </span>
            </div>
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
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <span>
                Bài làm:{' '}
                <strong className="font-mono">{studentAnswer || '(bỏ trống)'}</strong>
              </span>
              <span>
                Đáp án đúng:{' '}
                <strong className="font-mono text-[#14503c] dark:text-[#8fd3b6]">
                  {answerKey}
                </strong>
              </span>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
