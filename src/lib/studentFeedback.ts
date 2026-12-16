import type { QuestionType, SubmissionAttempt } from '../types/exam';
import { calculateExamScore, gradeQuestionPart } from './mathParser';

export interface FeedbackQuestionInput {
  type: QuestionType;
  t: string;
  o: string[];
}

export interface SectionFeedbackStat {
  type: 'mc' | 'tf' | 'sa';
  label: string;
  shortLabel: string;
  total: number;
  fullCorrect: number;
  partial: number;
  wrong: number;
  blank: number;
  earned: number;
  max: number;
  percent: number;
  wrongDisplayNumbers: number[];
}

export interface TopicFeedbackStat {
  id: string;
  name: string;
  advice: string;
  total: number;
  fullCorrect: number;
  earned: number;
  max: number;
  percent: number;
  wrongDisplayNumbers: number[];
}

export interface AttemptProgressPoint {
  attemptNumber: number;
  score: number;
  submittedAtMs: number;
}

export interface StudentPerformanceFeedback {
  hasFeedback: boolean;
  canShowDetailedBreakdown: boolean;
  score: number;
  tier: 'excellent' | 'good' | 'fair' | 'average' | 'needs_work';
  tierLabel: string;
  headline: string;
  summaryText: string;
  totalGraded: number;
  fullCorrectCount: number;
  partialCount: number;
  wrongCount: number;
  blankCount: number;
  sections: SectionFeedbackStat[];
  strongTopics: TopicFeedbackStat[];
  weakTopics: TopicFeedbackStat[];
  allTopics: TopicFeedbackStat[];
  repeatedWrongNumbers: number[];
  fixedQuestionNumbers: number[];
  attemptSeries: AttemptProgressPoint[];
  selectedAttemptNumber: number;
  bestScore: number;
  scoreDeltaPrev: number | null;
  scoreDeltaFirst: number | null;
  recommendations: string[];
}

interface TopicRule {
  id: string;
  name: string;
  advice: string;
  patterns: RegExp[];
}

const MATH_TOPIC_RULES: TopicRule[] = [
  {
    id: 'oxyz',
    name: 'Hình học tọa độ Oxyz',
    advice:
      'Củng cố công thức viết phương trình mặt phẳng, đường thẳng, mặt cầu và công thức tính góc, khoảng cách trong không gian Oxyz.',
    patterns: [
      /\boxyz\b/i,
      /mặt\s*cầu/i,
      /mặt\s*phẳng\s*\(?[pqrαβ]/i,
      /vect[oơ]\s*(?:pháp\s*tuyến|chỉ\s*phương)/i,
      /tích\s*có\s*hướng/i,
      /hình\s*chiếu\s*vuông\s*góc/i,
      /không\s*gian\s*\$?o?xyz/i,
      /\(\s*-?\d+\s*;\s*-?\d+\s*;\s*-?\d+\s*\)/,
    ],
  },
  {
    id: 'hinh_kg',
    name: 'Hình học không gian',
    advice:
      'Rèn kỹ năng xác định chân đường cao, góc giữa đường thẳng và mặt phẳng, khoảng cách và công thức thể tích khối chóp, lăng trụ, nón – trụ – cầu.',
    patterns: [
      /hình\s*chóp/i,
      /khối\s*chóp/i,
      /lăng\s*trụ/i,
      /tứ\s*diện/i,
      /hình\s*lập\s*phương/i,
      /hình\s*hộp/i,
      /(?:hình|khối)\s*(?:nón|trụ|cầu)/i,
      /nhị\s*diện/i,
      /đường\s*sinh/i,
      /thể\s*tích\s*(?:khối|hình)/i,
      /vuông\s*góc\s*với\s*(?:mặt\s*phẳng|đáy)/i,
    ],
  },
  {
    id: 'tich_phan',
    name: 'Nguyên hàm & Tích phân',
    advice:
      'Ôn lại bảng nguyên hàm cơ bản, kỹ thuật đổi biến, nguyên hàm từng phần và công thức tính diện tích hình phẳng, thể tích khối tròn xoay.',
    patterns: [
      /nguyên\s*hàm/i,
      /tích\s*phân/i,
      /\\int\b/i,
      /diện\s*tích\s*hình\s*phẳng/i,
      /khối\s*tròn\s*xoay/i,
      /quãng\s*đường/i,
      /vận\s*tốc/i,
    ],
  },
  {
    id: 'mu_logarit',
    name: 'Hàm số Mũ & Lôgarit',
    advice:
      'Chú ý điều kiện xác định của biểu thức lôgarit, thuộc các công thức đổi cơ số và biến đổi mũ – lôgarit khi giải phương trình, bất phương trình.',
    patterns: [
      /l[ôo]garit/i,
      /\\log\b/i,
      /\\ln\b/i,
      /lũy\s*thừa/i,
      /hàm\s*số\s*mũ/i,
      /lãi\s*(?:suất|kép)/i,
      /tăng\s*trưởng/i,
      /\be\^\{?[a-z0-9]/i,
    ],
  },
  {
    id: 'ham_so',
    name: 'Hàm số, Đạo hàm & Đồ thị',
    advice:
      'Luyện chắc quy tắc tính đạo hàm, lập bảng xét dấu đạo hàm để tìm khoảng đơn điệu, cực trị, giá trị lớn nhất – nhỏ nhất và đường tiệm cận.',
    patterns: [
      /đồng\s*biến/i,
      /nghịch\s*biến/i,
      /đơn\s*điệu/i,
      /cực\s*(?:đại|tiểu|trị)/i,
      /tiệm\s*cận/i,
      /giá\s*trị\s*(?:lớn|nhỏ)\s*nhất/i,
      /\b(?:gtln|gtnn)\b/i,
      /đạo\s*hàm/i,
      /bảng\s*biến\s*thiên/i,
      /đồ\s*thị\s*(?:hàm\s*số|của\s*hàm)/i,
      /tiếp\s*tuyến/i,
      /f'\s*\(/i,
      /y'\s*=/i,
      /tkzTabInit/i,
    ],
  },
  {
    id: 'xac_suat_tk',
    name: 'Tổ hợp, Xác suất & Thống kê',
    advice:
      'Ôn lại quy tắc đếm, xác suất có điều kiện / công thức Bayes và cách tính các số đặc trưng của mẫu số liệu ghép nhóm (trung vị, tứ phân vị, phương sai, độ lệch chuẩn).',
    patterns: [
      /xác\s*suất/i,
      /biến\s*cố/i,
      /mẫu\s*số\s*liệu/i,
      /tứ\s*phân\s*vị/i,
      /phương\s*sai/i,
      /độ\s*lệch\s*chuẩn/i,
      /khoảng\s*biến\s*thiên/i,
      /trung\s*vị/i,
      /tần\s*số/i,
      /bayes/i,
      /tổ\s*hợp/i,
      /chỉnh\s*hợp/i,
      /hoán\s*vị/i,
      /nhị\s*thức/i,
      /rút\s*ngẫu\s*nhiên/i,
      /gieo\s*(?:một|hai|\d+)?\s*(?:con\s*súc\s*xắc|đồng\s*xu)/i,
    ],
  },
  {
    id: 'luong_giac',
    name: 'Lượng giác',
    advice:
      'Hệ thống lại công thức lượng giác cơ bản, giá trị trên đường tròn lượng giác và cách đối chiếu điều kiện nghiệm của phương trình lượng giác.',
    patterns: [
      /lượng\s*giác/i,
      /\\sin\b/i,
      /\\cos\b/i,
      /\\tan\b/i,
      /\\cot\b/i,
      /radian/i,
      /họ\s*nghiệm/i,
    ],
  },
  {
    id: 'day_so',
    name: 'Dãy số, Cấp số & Giới hạn',
    advice:
      'Nắm chắc công thức số hạng tổng quát và tổng n số hạng đầu của cấp số cộng, cấp số nhân cùng các kỹ thuật khử dạng vô định khi tính giới hạn.',
    patterns: [
      /cấp\s*số\s*(?:cộng|nhân)/i,
      /công\s*(?:sai|bội)/i,
      /dãy\s*số/i,
      /giới\s*hạn/i,
      /\\lim\b/i,
      /hàm\s*số\s*liên\s*tục/i,
    ],
  },
  {
    id: 'oxy',
    name: 'Hình học phẳng & Oxy',
    advice:
      'Ôn hệ thức lượng trong tam giác, tọa độ vectơ phẳng, phương trình đường thẳng, đường tròn và các đường conic (elip, hypebol, parabol).',
    patterns: [
      /\boxy\b/i,
      /đường\s*tròn/i,
      /\belip\b/i,
      /hypebol/i,
      /parabol/i,
      /định\s*l[íý]\s*(?:cosin|sin)/i,
      /tam\s*giác/i,
    ],
  },
  {
    id: 'so_phuc',
    name: 'Số phức',
    advice:
      'Ôn tập các phép toán số phức, cách tính môđun và nhận diện tập hợp điểm biểu diễn số phức trên mặt phẳng tọa độ.',
    patterns: [/số\s*phức/i, /môđun|mô-đun/i, /phần\s*(?:thực|ảo)/i, /số\s*phức\s*liên\s*hợp/i],
  },
  {
    id: 'dai_so',
    name: 'Phương trình, Bất phương trình & Đại số',
    advice:
      'Luôn đặt điều kiện xác định trước khi biến đổi, ôn xét dấu tam thức bậc hai và kiểm tra lại nghiệm sau khi giải.',
    patterns: [
      /bất\s*phương\s*trình/i,
      /hệ\s*phương\s*trình/i,
      /tập\s*nghiệm/i,
      /tam\s*thức\s*bậc\s*hai/i,
      /tham\s*số\s*\$?m\$?/i,
      /bất\s*đẳng\s*thức/i,
      /phương\s*trình/i,
      /mệnh\s*đề/i,
      /tập\s*hợp/i,
    ],
  },
];

function detectQuestionTopic(q: FeedbackQuestionInput): { id: string; name: string; advice: string } {
  const combined = `${q.t || ''} ${(q.o || []).join(' ')}`;
  for (const rule of MATH_TOPIC_RULES) {
    if (rule.patterns.some((rx) => rx.test(combined))) {
      return { id: rule.id, name: rule.name, advice: rule.advice };
    }
  }
  return {
    id: 'tong_hop',
    name: 'Kiến thức Toán tổng hợp',
    advice:
      'Đọc kỹ giả thiết từng câu, gạch chân dữ kiện quan trọng và kiểm tra lại các bước tính toán số học trước khi chốt đáp án.',
  };
}

function isAnswerBlank(type: QuestionType, ans: string): boolean {
  const clean = String(ans ?? '').trim();
  if (!clean) return true;
  if (type === 'mc') return clean === '-';
  if (type === 'tf') return clean.replace(/-/g, '') === '';
  return false;
}

function getTierInfo(score: number): {
  tier: StudentPerformanceFeedback['tier'];
  tierLabel: string;
  headline: string;
} {
  if (score >= 9) {
    return {
      tier: 'excellent',
      tierLabel: 'Xuất sắc',
      headline: 'Nắm rất vững kiến thức và tư duy xử lý đề sắc bén',
    };
  }
  if (score >= 8) {
    return {
      tier: 'good',
      tierLabel: 'Giỏi',
      headline: 'Nền tảng kiến thức vững, chỉ cần tối ưu thêm các câu vận dụng',
    };
  }
  if (score >= 6.5) {
    return {
      tier: 'fair',
      tierLabel: 'Khá',
      headline: 'Đạt mức khá tốt, có thể bứt phá lên nhóm 8+ nếu khắc phục các lỗi nhỏ',
    };
  }
  if (score >= 5) {
    return {
      tier: 'average',
      tierLabel: 'Trung bình',
      headline: 'Đạt mức cơ bản, cần củng cố thêm các dạng bài trọng tâm',
    };
  }
  return {
    tier: 'needs_work',
    tierLabel: 'Cần củng cố',
    headline: 'Cần ôn lại kiến thức nền tảng và luyện thêm các câu nhận biết – thông hiểu',
  };
}

function formatQuestionNumberList(nums: number[], limit = 6): string {
  const sorted = [...nums].sort((a, b) => a - b);
  if (sorted.length === 0) return '';
  const shown = sorted.slice(0, limit).map((n) => `Câu ${n}`);
  return sorted.length > limit ? `${shown.join(', ')} và ${sorted.length - limit} câu khác` : shown.join(', ');
}

export function analyzeStudentPerformance(params: {
  questions: FeedbackQuestionInput[];
  answerKey: string[];
  selectedAnswers: string[];
  attemptHistory?: SubmissionAttempt[];
  selectedAttemptNumber?: number;
  canonicalToDisplayNumber?: Map<number, number>;
  showScore: boolean;
  showCorrectWrong: boolean;
}): StudentPerformanceFeedback {
  const {
    questions,
    answerKey,
    selectedAnswers,
    attemptHistory = [],
    selectedAttemptNumber = Math.max(1, attemptHistory.length),
    canonicalToDisplayNumber,
    showScore,
    showCorrectWrong,
  } = params;

  const hasAnswerKey = answerKey.length > 0 && answerKey.some((k) => Boolean(String(k || '').trim()));
  const hasFeedback = (showScore || showCorrectWrong) && hasAnswerKey && questions.length > 0;

  if (!hasFeedback) {
    return {
      hasFeedback: false,
      canShowDetailedBreakdown: false,
      score: 0,
      tier: 'average',
      tierLabel: '',
      headline: '',
      summaryText: '',
      totalGraded: 0,
      fullCorrectCount: 0,
      partialCount: 0,
      wrongCount: 0,
      blankCount: 0,
      sections: [],
      strongTopics: [],
      weakTopics: [],
      allTopics: [],
      repeatedWrongNumbers: [],
      fixedQuestionNumbers: [],
      attemptSeries: [],
      selectedAttemptNumber,
      bestScore: 0,
      scoreDeltaPrev: null,
      scoreDeltaFirst: null,
      recommendations: [],
    };
  }

  const score = calculateExamScore(questions, answerKey, selectedAnswers);
  const { tier, tierLabel, headline } = getTierInfo(score);

  // Build attempt progression series (recomputed deterministically from stored canonical answers)
  const sortedHistory = [...attemptHistory].sort((a, b) => a.attemptNumber - b.attemptNumber);
  const attemptSeries: AttemptProgressPoint[] =
    sortedHistory.length > 0
      ? sortedHistory.map((att) => ({
          attemptNumber: att.attemptNumber,
          score: calculateExamScore(questions, answerKey, att.answers || []),
          submittedAtMs: att.submittedAtMs || 0,
        }))
      : [{ attemptNumber: selectedAttemptNumber || 1, score, submittedAtMs: Date.now() }];

  const bestScore = attemptSeries.reduce((mx, p) => Math.max(mx, p.score), score);
  const currentSeriesIdx = attemptSeries.findIndex((p) => p.attemptNumber === selectedAttemptNumber);
  const prevAttemptRecord =
    currentSeriesIdx > 0
      ? sortedHistory[currentSeriesIdx - 1]
      : sortedHistory.length >= 2 && currentSeriesIdx < 0
        ? sortedHistory[sortedHistory.length - 2]
        : null;
  const firstAttemptPoint = attemptSeries.length > 1 ? attemptSeries[0] : null;
  const prevAttemptPoint =
    currentSeriesIdx > 0
      ? attemptSeries[currentSeriesIdx - 1]
      : attemptSeries.length >= 2 && currentSeriesIdx < 0
        ? attemptSeries[attemptSeries.length - 2]
        : null;

  const scoreDeltaPrev =
    prevAttemptPoint !== null ? Math.round((score - prevAttemptPoint.score) * 100) / 100 : null;
  const scoreDeltaFirst =
    firstAttemptPoint !== null && selectedAttemptNumber !== firstAttemptPoint.attemptNumber
      ? Math.round((score - firstAttemptPoint.score) * 100) / 100
      : null;

  // If teacher restricts question-level correctness (score_only mode), avoid leaking any specific question or topic errors.
  if (!showCorrectWrong) {
    const recs: string[] = [];
    if (scoreDeltaPrev !== null) {
      if (scoreDeltaPrev > 0) {
        recs.push(
          `Em đã tiến bộ +${scoreDeltaPrev.toFixed(2)} điểm so với lần làm trước đó. Hãy tiếp tục duy trì cách ôn tập hiện tại.`,
        );
      } else if (scoreDeltaPrev < 0) {
        recs.push(
          `Điểm lần này giảm ${Math.abs(scoreDeltaPrev).toFixed(2)} điểm so với lần trước. Hãy phân bổ thời gian đều hơn và rà soát kỹ trước khi nộp bài.`,
        );
      } else {
        recs.push(
          `Điểm số giữ ổn định (${score.toFixed(2)} điểm). Để bứt phá thêm, hãy tập trung luyện kỹ dạng câu Đúng/Sai và Trả lời ngắn.`,
        );
      }
    }
    if (score >= 8) {
      recs.push('Hãy thử thách thêm với các câu vận dụng cao và rèn tốc độ xử lý để giữ phong độ ổn định.');
    } else if (score >= 6.5) {
      recs.push('Rà soát lại các câu hay nhầm dấu, điều kiện xác định và phân bổ thời gian hợp lý giữa 3 phần thi.');
    } else {
      recs.push('Ôn lại lý thuyết trọng tâm theo từng chương, làm chắc các câu trắc nghiệm nền tảng trước khi làm lại đề.');
    }

    const summaryText =
      scoreDeltaPrev !== null && scoreDeltaPrev > 0
        ? `Em đạt ${score.toFixed(2)}/10 điểm (tăng ${scoreDeltaPrev.toFixed(2)} điểm so với lần trước).`
        : `Em đạt ${score.toFixed(2)}/10 điểm (${tierLabel}).`;

    return {
      hasFeedback: true,
      canShowDetailedBreakdown: false,
      score,
      tier,
      tierLabel,
      headline,
      summaryText,
      totalGraded: 0,
      fullCorrectCount: 0,
      partialCount: 0,
      wrongCount: 0,
      blankCount: 0,
      sections: [],
      strongTopics: [],
      weakTopics: [],
      allTopics: [],
      repeatedWrongNumbers: [],
      fixedQuestionNumbers: [],
      attemptSeries,
      selectedAttemptNumber,
      bestScore,
      scoreDeltaPrev,
      scoreDeltaFirst,
      recommendations: recs,
    };
  }

  // Full per-section and per-topic breakdown
  const sectionMap = new Map<'mc' | 'tf' | 'sa', SectionFeedbackStat>();
  const ensureSection = (type: 'mc' | 'tf' | 'sa'): SectionFeedbackStat => {
    let entry = sectionMap.get(type);
    if (!entry) {
      entry = {
        type,
        label:
          type === 'mc'
            ? 'Trắc nghiệm nhiều lựa chọn'
            : type === 'tf'
              ? 'Trắc nghiệm Đúng / Sai'
              : 'Trả lời ngắn',
        shortLabel: type === 'mc' ? 'Trắc nghiệm' : type === 'tf' ? 'Đúng / Sai' : 'Trả lời ngắn',
        total: 0,
        fullCorrect: 0,
        partial: 0,
        wrong: 0,
        blank: 0,
        earned: 0,
        max: 0,
        percent: 0,
        wrongDisplayNumbers: [],
      };
      sectionMap.set(type, entry);
    }
    return entry;
  };

  const topicMap = new Map<string, TopicFeedbackStat>();
  let totalGraded = 0;
  let fullCorrectCount = 0;
  let partialCount = 0;
  let wrongCount = 0;
  let blankCount = 0;

  const fixedQuestionNumbers: number[] = [];
  const repeatedWrongNumbers: number[] = [];

  // Count how many attempts up to selectedAttemptNumber missed each canonical question
  const historyUpToSelected = sortedHistory.filter((a) => a.attemptNumber <= selectedAttemptNumber);

  questions.forEach((q, idx) => {
    if (q.type === 'tl') return;
    const key = answerKey[idx] ?? '';
    const ans = selectedAnswers[idx] ?? '';
    const [earned, max] = gradeQuestionPart(q, key, ans);
    if (max <= 0) return;

    totalGraded++;
    const displayNum = canonicalToDisplayNumber?.get(idx) ?? idx + 1;
    const blank = isAnswerBlank(q.type, ans);
    const isFull = earned === max;
    const isPartial = !isFull && earned > 0;

    if (isFull) fullCorrectCount++;
    else if (isPartial) partialCount++;
    else if (blank) blankCount++;
    else wrongCount++;

    const sec = ensureSection(q.type);
    sec.total++;
    sec.earned += earned;
    sec.max += max;
    if (isFull) sec.fullCorrect++;
    else if (isPartial) {
      sec.partial++;
      sec.wrongDisplayNumbers.push(displayNum);
    } else if (blank) {
      sec.blank++;
      sec.wrongDisplayNumbers.push(displayNum);
    } else {
      sec.wrong++;
      sec.wrongDisplayNumbers.push(displayNum);
    }

    const topicInfo = detectQuestionTopic(q);
    let tStat = topicMap.get(topicInfo.id);
    if (!tStat) {
      tStat = {
        id: topicInfo.id,
        name: topicInfo.name,
        advice: topicInfo.advice,
        total: 0,
        fullCorrect: 0,
        earned: 0,
        max: 0,
        percent: 0,
        wrongDisplayNumbers: [],
      };
      topicMap.set(topicInfo.id, tStat);
    }
    tStat.total++;
    tStat.earned += earned;
    tStat.max += max;
    if (isFull) {
      tStat.fullCorrect++;
    } else {
      tStat.wrongDisplayNumbers.push(displayNum);
    }

    // Cross-attempt comparison (fixed vs repeated mistakes)
    if (prevAttemptRecord) {
      const prevAns = prevAttemptRecord.answers?.[idx] ?? '';
      const [prevEarned, prevMax] = gradeQuestionPart(q, key, prevAns);
      if (isFull && prevMax > 0 && prevEarned < prevMax) {
        fixedQuestionNumbers.push(displayNum);
      }
    }
    if (!isFull && historyUpToSelected.length >= 2) {
      let missCount = 0;
      for (const att of historyUpToSelected) {
        const [e, m] = gradeQuestionPart(q, key, att.answers?.[idx] ?? '');
        if (m > 0 && e < m) missCount++;
      }
      if (missCount >= 2) {
        repeatedWrongNumbers.push(displayNum);
      }
    }
  });

  const sectionOrder: Array<'mc' | 'tf' | 'sa'> = ['mc', 'tf', 'sa'];
  const sections: SectionFeedbackStat[] = sectionOrder
    .map((t) => sectionMap.get(t))
    .filter((s): s is SectionFeedbackStat => Boolean(s))
    .map((s) => ({
      ...s,
      percent: s.max > 0 ? Math.round((s.earned / s.max) * 100) : 0,
    }));

  const allTopics = Array.from(topicMap.values())
    .map((t) => ({
      ...t,
      percent: t.max > 0 ? Math.round((t.earned / t.max) * 100) : 0,
    }))
    .sort((a, b) => a.percent - b.percent || b.wrongDisplayNumbers.length - a.wrongDisplayNumbers.length);

  const weakTopics = allTopics.filter((t) => t.percent < 70 && t.wrongDisplayNumbers.length > 0).slice(0, 4);
  const strongTopics = allTopics
    .filter((t) => t.percent >= 80 && t.fullCorrect > 0)
    .sort((a, b) => b.percent - a.percent || b.total - a.total)
    .slice(0, 4);

  // Build actionable study recommendations (3 to 4 prioritized steps)
  const recommendations: string[] = [];

  if (repeatedWrongNumbers.length > 0) {
    recommendations.push(
      `Ưu tiên xem kỹ lại ${formatQuestionNumberList(repeatedWrongNumbers, 5)} vì đây là những câu em đã mất điểm từ 2 lần làm trở lên.`,
    );
  }

  if (weakTopics.length > 0) {
    const topWeak = weakTopics[0];
    recommendations.push(
      `Trọng tâm ôn tập: ${topWeak.name} (đạt ${topWeak.percent}%, cần rà lại ${formatQuestionNumberList(topWeak.wrongDisplayNumbers, 4)}). ${topWeak.advice}`,
    );
    if (weakTopics.length > 1) {
      const secondWeak = weakTopics[1];
      recommendations.push(
        `Chuyên đề cần củng cố tiếp theo: ${secondWeak.name} (${secondWeak.percent}% — ${formatQuestionNumberList(secondWeak.wrongDisplayNumbers, 4)}). ${secondWeak.advice}`,
      );
    }
  } else if (fullCorrectCount < totalGraded) {
    const allMissed = sections.flatMap((s) => s.wrongDisplayNumbers);
    recommendations.push(
      `Kiến thức tổng thể khá đồng đều, em chỉ còn mất điểm ở ${formatQuestionNumberList(allMissed, 5)}. Hãy kiểm tra lại bước biến đổi và dấu số học ở các câu này.`,
    );
  } else {
    recommendations.push(
      'Em đã làm đúng tuyệt đối tất cả các câu hỏi trong đề! Hãy thử luyện thêm các đề có mức độ vận dụng cao hơn để duy trì phong độ.',
    );
  }

  if (blankCount > 0) {
    recommendations.push(
      `Em còn bỏ trống ${blankCount} câu hỏi. Khi làm lại đề, hãy quản lý thời gian để hoàn thiện đủ mọi câu trước khi nộp.`,
    );
  } else {
    const weakestSection = [...sections].sort((a, b) => a.percent - b.percent)[0];
    if (weakestSection && weakestSection.percent < 75 && recommendations.length < 4) {
      if (weakestSection.type === 'tf') {
        recommendations.push(
          `Ở phần Đúng / Sai (${weakestSection.percent}%), mỗi ý sai làm giảm điểm rất nhanh (3 ý đúng chỉ đạt 0,5 điểm). Hãy kiểm tra độc lập từng mệnh đề a, b, c, d.`,
        );
      } else if (weakestSection.type === 'sa') {
        recommendations.push(
          `Ở phần Trả lời ngắn (${weakestSection.percent}%), hãy rà kỹ quy tắc làm tròn số, dấu âm và đơn vị trước khi điền kết quả.`,
        );
      } else if (weakestSection.type === 'mc') {
        recommendations.push(
          `Ở phần Trắc nghiệm (${weakestSection.percent}%), hãy dùng phương pháp loại trừ đáp án nhiễu và thử lại nghiệm nhanh để tránh sai sót đáng tiếc.`,
        );
      }
    }
  }

  if (fixedQuestionNumbers.length > 0 && recommendations.length < 4) {
    recommendations.push(
      `Ghi nhận sự tiến bộ: em đã khắc phục thành công ${fixedQuestionNumbers.length} câu từng sai ở lần trước (${formatQuestionNumberList(fixedQuestionNumbers, 4)}).`,
    );
  }

  // Construct concise summary sentence
  const summaryParts: string[] = [
    `Em hoàn thành đúng trọn vẹn ${fullCorrectCount}/${totalGraded} câu`,
  ];
  if (partialCount > 0) {
    summaryParts.push(`${partialCount} câu đạt điểm một phần`);
  }
  if (blankCount > 0) {
    summaryParts.push(`${blankCount} câu chưa trả lời`);
  }
  let summaryText = `${summaryParts.join(', ')}.`;
  if (scoreDeltaPrev !== null) {
    if (scoreDeltaPrev > 0) {
      summaryText += ` Tăng +${scoreDeltaPrev.toFixed(2)} điểm so với lần làm trước.`;
    } else if (scoreDeltaPrev < 0) {
      summaryText += ` Giảm ${Math.abs(scoreDeltaPrev).toFixed(2)} điểm so với lần làm trước.`;
    } else {
      summaryText += ' Điểm giữ nguyên so với lần làm trước.';
    }
  }

  return {
    hasFeedback: true,
    canShowDetailedBreakdown: true,
    score,
    tier,
    tierLabel,
    headline,
    summaryText,
    totalGraded,
    fullCorrectCount,
    partialCount,
    wrongCount,
    blankCount,
    sections,
    strongTopics,
    weakTopics,
    allTopics,
    repeatedWrongNumbers: repeatedWrongNumbers.sort((a, b) => a - b),
    fixedQuestionNumbers: fixedQuestionNumbers.sort((a, b) => a - b),
    attemptSeries,
    selectedAttemptNumber,
    bestScore,
    scoreDeltaPrev,
    scoreDeltaFirst,
    recommendations: recommendations.slice(0, 4),
  };
}
