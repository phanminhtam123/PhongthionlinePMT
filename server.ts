import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Chưa có khóa GEMINI_API_KEY trên máy chủ. Hãy kiểm tra lại trong Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const EXTEST_CONVERSION_SYSTEM_INSTRUCTION = `Bạn là chuyên gia số hóa đề thi Toán THPT Việt Nam sang mã LaTeX chuẩn gói ex_test với độ chính xác TUYỆT ĐỐI 100%.

NHIỆM VỤ:
Chuyển toàn bộ đề thi đầu vào (PDF, hình ảnh hoặc nội dung trích từ Word) sang mã LaTeX chuẩn gói ex_test và trích xuất thông tin đầu đề (tên kỳ thi, trường, lớp, thời gian).

QUY TẮC BẮT BUỘC (KHÔNG ĐƯỢC VI PHẠM):
1. TRUNG THỰC TUYỆT ĐỐI 100%:
   - Phải nhận diện ĐẦY ĐỦ tất cả các câu hỏi từ Câu 1 đến câu cuối cùng, không bỏ sót bất kỳ câu nào, không gộp câu, không tự giải thích, không thêm lời giải \\loigiai{}.
   - Giữ nguyên từng từ tiếng Việt, từng số, dấu âm/dương, hệ số, dữ kiện của đề gốc.
   - Bỏ sạch phần tiêu đề trường/kỳ thi, SBD, PHÒNG, lời dặn thí sinh, số trang ("Trang 1/4"), dòng "--- HẾT ---" khỏi nội dung câu hỏi.

2. ĐỊNH DẠNG CHUẨN GÓI ex_test:
   - Chia rõ các phần bằng dòng chú thích %:
     % ===== PHẦN I. CÂU TRẮC NGHIỆM NHIỀU PHƯƠNG ÁN LỰA CHỌN =====
     % ===== PHẦN II. CÂU TRẮC NGHIỆM ĐÚNG SAI =====
     % ===== PHẦN III. CÂU TRẮC NGHIỆM TRẢ LỜI NGẮN =====
   - Ngay trước mỗi câu ghi: % Câu <số thứ tự trong phần>
   - MỖI câu hỏi bọc trong môi trường \\begin{ex} ... \\end{ex}.
   - PHẦN I (Trắc nghiệm 4 lựa chọn A, B, C, D):
     \\begin{ex}
     <Nội dung câu hỏi viết liền mạch thành đoạn văn, KHÔNG xuống dòng giữa câu trước/sau công thức toán>
     \\choice
     {<Phương án A - bỏ chữ A. ở đầu và bỏ dấu chấm/phẩy thừa ở cuối phương án>}
     {<Phương án B - bỏ chữ B. ở đầu và bỏ dấu chấm/phẩy thừa ở cuối phương án>}
     {<Phương án C - bỏ chữ C. ở đầu và bỏ dấu chấm/phẩy thừa ở cuối phương án>}
     {<Phương án D - bỏ chữ D. ở đầu và bỏ dấu chấm/phẩy thừa ở cuối phương án>}
     \\end{ex}
     * CHỈ đặt \\True ở đầu phương án đúng nếu đề gốc có đánh dấu sẵn đáp án (như [[TRUE]], gạch chân, tô đỏ, hoặc có bảng đáp án kèm trong chính tệp này). Nếu đề gốc KHÔNG có đáp án thì KHÔNG tự đoán \\True.
   - PHẦN II (Trắc nghiệm Đúng / Sai gồm 4 ý a), b), c), d)):
     \\begin{ex}
     <Nội dung câu hỏi viết liền mạch>
     \\choiceTF
     {<Mệnh đề a - bỏ chữ a) ở đầu và bỏ dấu chấm/phẩy thừa ở cuối>}
     {<Mệnh đề b - bỏ chữ b) ở đầu và bỏ dấu chấm/phẩy thừa ở cuối>}
     {<Mệnh đề c - bỏ chữ c) ở đầu và bỏ dấu chấm/phẩy thừa ở cuối>}
     {<Mệnh đề d - bỏ chữ d) ở đầu và bỏ dấu chấm/phẩy thừa ở cuối>}
     \\end{ex}
     * CHỈ đặt \\True ở đầu mệnh đề đúng nếu đề gốc có đánh dấu sẵn đáp án.
   - PHẦN III (Trả lời ngắn):
     \\begin{ex}
     <Nội dung câu hỏi>
     \\shortans{<đáp án nếu đề có sẵn, nếu không thì để rỗng>}
     \\end{ex}

3. CÔNG THỨC TOÁN LATEX CHÍNH XÁC 100%:
   - Mọi biểu thức toán học, số trong công thức, tọa độ, biến số ($x$, $y$, $Oxyz$, $A(1;2;3)$, $f(x)$, $f'(x)$), khoảng ($[-1;+\infty)$, $(0;2)$) đặt gọn trong cặp $ ... $ cân bằng tuyệt đối.
   - Phân số dùng \\dfrac{tử}{mẫu}; căn thức dùng \\sqrt{...} hoặc \\sqrt[n]{...}; lũy thừa dùng x^3, (x-2)^2; vectơ dùng \\overrightarrow{AB}, \\vec{u}; góc dùng \\widehat{BAC}=30^\\circ; tập số thực dùng \\mathbb{R}; hệ phương trình dùng \\heva{...} hoặc \\left\\{\\begin{aligned}...\\end{aligned}\\right..
   - Tuyệt đối không để sót ký tự lỗi font PDF/MathType (như , , , , , , , , , ).
   - Kiểm tra kỹ mọi cặp ngoặc nhọn { } và cặp $ $ đều đóng mở đầy đủ, cân bằng 100%.

4. BẢNG BIẾN THIÊN, BẢNG XÉT DẤU, BẢNG SỐ LIỆU, ĐỒ THỊ & HÌNH VẼ:
   - Bảng xét dấu / Bảng biến thiên (BBT): TUYỆT ĐỐI KHÔNG dùng \\begin{tabular}. Kể cả khi đầu vào từ Word đang là bảng thường (table) hay \\begin{tabular}, BẮT BUỘC chuyển sang môi trường TikZ tkz-tab:
     \\begin{tikzpicture}
     \\tkzTabInit{$x$/1,$y'$/1,$y$/2}{$-\\infty$,$0$,$1$,$+\\infty$}
     \\tkzTabLine{,+,0,-,d,+,}
     \\tkzTabVar{-/$0$,+/$2$,-D-/$-\infty$/$3$,+/$5$}
     \\end{tikzpicture}
     (Lưu ý: nếu chỉ có 2 dòng x và y' như bảng xét dấu đạo hàm thì chỉ dùng \\tkzTabInit{$x$/1,$y'$/1}{...} và \\tkzTabLine{...}, không thêm \\tkzTabVar. Dùng d cho 2 gạch đứng không xác định tại 1 giá trị. Nếu đầu vào từ Word đã có sẵn khối \\begin{tikzpicture}\\tkzTabInit...\\end{tikzpicture} thì giữ nguyên môi trường tkz-tab đó và chỉ hoàn thiện nếu thiếu dấu/giá trị.)
   - Bảng số liệu thống kê (như Quãng đường / Số ngày, Năng suất / Số thửa ruộng): dùng \\begin{tabular}{|c|c|...}\\hline ... \\\\ \\hline ... \\\\ \\hline\\end{tabular}.
   - Biểu đồ cột thống kê có nhiều cột / nhóm (như thời gian tập thể dục của 2 người): chuyển ĐẦY ĐỦ số liệu thành bảng \\begin{tabular} rõ ràng ghi đầy đủ từng nhóm khoảng và giá trị từng cột để học sinh đọc chính xác 100%.
   - Đồ thị hàm số (nếu nhìn rõ hàm số vẽ trên đồ thị): dùng \\dothi{<biểu thức JavaScript-safe dùng +,-,*,/,^>}{<xmin>}{<xmax>} (ví dụ: \\dothi{(x+1)/(x-1)}{-3}{5}).
   - Hình vẽ hình học phẳng/không gian đơn giản (như tam giác cân, đường trung trực): có thể vẽ bằng \\begin{tikzpicture} đơn giản (dùng \\draw và \\node) HOẶC nếu đầu vào có sẵn mã placeholder [[IMG_1]], [[IMG_2]], ... từ Word thì PHẢI GIỮ NGUYÊN CHÍNH XÁC chuỗi [[IMG_1]], [[IMG_2]], ... tại đúng vị trí đó, tuyệt đối không xóa hoặc sửa tên placeholder!`;

const ANSWER_KEY_SYSTEM_INSTRUCTION = `Bạn là công cụ trích xuất BẢNG ĐÁP ÁN đề thi Toán THPT Việt Nam với độ chính xác 100%.

NHIỆM VỤ:
Đọc tệp đáp án (PDF, hình ảnh hoặc nội dung Word) và trích xuất CHÍNH XÁC bảng đáp án cho 3 phần:
- mc (Phần I - Trắc nghiệm nhiều lựa chọn): danh sách { q: số thứ tự câu (1, 2, ...), ans: "A" | "B" | "C" | "D" }.
  * ĐẶC BIỆT CHÚ Ý BẢNG TÔ MÀU / BÔI XÁM: Ở nhiều file đáp án Việt Nam, Phần I là bảng gồm hàng đầu đánh số câu 1..12 (có thể có ô trống chen giữa) và 4 hàng A, B, C, D bên dưới — ô nào ĐƯỢC TÔ MÀU XÁM / ĐẬM (hoặc đánh dấu X/✓) ở cột câu số nào thì chữ cái của hàng đó chính là đáp án đúng của câu đó! Hãy nhìn thật kỹ từng cột một từ câu 1 đến câu cuối để không lệch cột!
- tf (Phần II - Trắc nghiệm Đúng / Sai): danh sách { q: số thứ tự câu (1, 2, ...), ans: chuỗi ĐÚNG 4 ký tự gồm 'D' (Đúng) và 'S' (Sai) theo thứ tự a, b, c, d }. Ví dụ: a) Sai, b) Đúng, c) Sai, d) Đúng => "SDSD".
- sa (Phần III - Trả lời ngắn): danh sách { q: số thứ tự câu (1, 2, ...), ans: chuỗi giá trị số ghép từ các ô ký tự của câu đó }. Ví dụ: các ô [6][,][7][8] => "6,78"; [-][0][,][6] => "-0,6"; [4][0][3] => "403".

QUY TẮC:
- BỎ QUA hoàn toàn trang MA TRẬN ĐỀ (Nhận biết, Thông hiểu, Vận dụng, Tỉ lệ %).
- ĐỐI CHIẾU chéo bảng đáp án với phần Đáp án chi tiết (nếu có trong tệp) để đảm bảo 100% không lệch cột hay nhầm số!`;

function extractGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID') || raw.includes('403')) {
    return {
      status: 403,
      message:
        'Khóa GEMINI_API_KEY không hợp lệ hoặc bị từ chối quyền. Hãy kiểm tra lại trong Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Hệ thống nhận diện AI tạm thời chạm giới hạn hạn mức (429). Hãy thử lại sau ít giây.',
    };
  }
  return {
    status: 500,
    message: `Lỗi nhận diện chuyển sang LaTeX: ${raw.slice(0, 260)}`,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '28mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hasGeminiKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  // 1. Convert PDF / Image / Word extracted content -> exact Vietnamese ex_test LaTeX
  app.post('/api/convert-extest', async (req, res) => {
    try {
      const { mode, mimeType, dataBase64, structuredText, fileName } = req.body as {
        mode?: 'pdf' | 'image' | 'word_text';
        mimeType?: string;
        dataBase64?: string;
        structuredText?: string;
        fileName?: string;
      };

      const ai = createGeminiClient();
      const parts: Array<
        { inlineData: { mimeType: string; data: string } } | { text: string }
      > = [];

      if ((mode === 'pdf' || mode === 'image') && dataBase64 && mimeType) {
        parts.push({
          inlineData: {
            mimeType,
            data: dataBase64,
          },
        });
        parts.push({
          text: `Hãy đọc toàn bộ tệp đề thi "${fileName || 'de-thi'}" ở trên và chuyển đổi CHÍNH XÁC 100% tất cả các câu hỏi (Phần I, Phần II, Phần III) sang mã LaTeX chuẩn gói ex_test. Trích xuất thêm tên kỳ thi, trường, lớp, thời gian làm bài ở đầu đề.`,
        });
      } else if (mode === 'word_text' && structuredText && structuredText.trim()) {
        parts.push({
          text: `Dưới đây là nội dung trích xuất từ tệp Word "${fileName || 'de-thi.docx'}" (các vị trí [[IMG_k]] là ảnh nhúng phải GIỮ NGUYÊN CHÍNH XÁC, [[TRUE]] đánh dấu phương án đúng từ gạch chân/tô đỏ). Hãy chuyển toàn bộ sang mã LaTeX chuẩn gói ex_test sạch đẹp, sửa mọi công thức toán chưa bọc $...$ sang LaTeX chuẩn, TUYỆT ĐỐI chuyển mọi Bảng biến thiên / Bảng xét dấu sang môi trường \\begin{tikzpicture}\\tkzTabInit...\\end{tikzpicture} (không dùng tabular cho BBT), và giữ nguyên 100% số lượng câu hỏi cùng toàn bộ placeholder [[IMG_k]]:\n\n${structuredText}`,
        });
      } else {
        res.status(400).json({ error: 'Thiếu dữ liệu đầu vào hợp lệ để nhận diện.' });
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          systemInstruction: EXTEST_CONVERSION_SYSTEM_INSTRUCTION,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              name: {
                type: Type.STRING,
                description: 'Tên kỳ thi trích từ đầu đề',
              },
              school: {
                type: Type.STRING,
                description: 'Tên trường trích từ đầu đề',
              },
              cls: {
                type: Type.STRING,
                description: 'Lớp / khối (ví dụ 12)',
              },
              minutes: {
                type: Type.INTEGER,
                description: 'Thời gian làm bài tính bằng phút (ví dụ 90), 0 nếu không ghi',
              },
              latex: {
                type: Type.STRING,
                description: 'Toàn bộ nội dung đề thi chuẩn gói ex_test (\\begin{ex}...\\end{ex})',
              },
            },
            required: ['latex'],
          },
        },
      });

      const rawJson = (response.text ?? '').trim();
      const parsed = JSON.parse(rawJson) as {
        name?: string;
        school?: string;
        cls?: string;
        minutes?: number;
        latex?: string;
      };

      if (!parsed.latex || !parsed.latex.trim()) {
        res.status(422).json({ error: 'Không trích xuất được mã LaTeX ex_test từ tệp này.' });
        return;
      }

      res.json({
        latex: parsed.latex.trim(),
        meta: {
          ...(parsed.name?.trim() ? { name: parsed.name.trim() } : {}),
          ...(parsed.school?.trim() ? { school: parsed.school.trim() } : {}),
          ...(parsed.cls?.trim() ? { cls: parsed.cls.trim() } : {}),
          ...(parsed.minutes && parsed.minutes >= 1 && parsed.minutes <= 300
            ? { minutes: parsed.minutes }
            : {}),
        },
      });
    } catch (err) {
      const { status, message } = extractGeminiError(err);
      console.error('[convert-extest]', err);
      res.status(status).json({ error: message });
    }
  });

  // 2. Extract Answer Key from PDF / Image / complex Word file
  app.post('/api/extract-answer-key', async (req, res) => {
    try {
      const { mimeType, dataBase64, structuredText, fileName } = req.body as {
        mimeType?: string;
        dataBase64?: string;
        structuredText?: string;
        fileName?: string;
      };

      const ai = createGeminiClient();
      const parts: Array<
        { inlineData: { mimeType: string; data: string } } | { text: string }
      > = [];

      if (dataBase64 && mimeType) {
        parts.push({ inlineData: { mimeType, data: dataBase64 } });
        parts.push({
          text: `Hãy đọc chính xác BẢNG ĐÁP ÁN trong tệp "${fileName || 'dap-an'}" (bỏ qua trang Ma trận nếu có). Kiểm tra thật kỹ từng cột của bảng tô màu Phần I, từng câu Phần II (Đúng/Sai -> D/S), và từng ô số Phần III.`,
        });
      } else if (structuredText && structuredText.trim()) {
        parts.push({
          text: `Hãy trích xuất chính xác đáp án Phần I (mc), Phần II (tf: 4 ký tự D/S), Phần III (sa) từ nội dung tệp đáp án "${fileName || 'dap-an'}" sau:\n\n${structuredText}`,
        });
      } else {
        res.status(400).json({ error: 'Thiếu dữ liệu tệp đáp án.' });
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          systemInstruction: ANSWER_KEY_SYSTEM_INSTRUCTION,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              mc: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    q: { type: Type.INTEGER },
                    ans: { type: Type.STRING },
                  },
                  required: ['q', 'ans'],
                },
              },
              tf: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    q: { type: Type.INTEGER },
                    ans: { type: Type.STRING },
                  },
                  required: ['q', 'ans'],
                },
              },
              sa: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    q: { type: Type.INTEGER },
                    ans: { type: Type.STRING },
                  },
                  required: ['q', 'ans'],
                },
              },
            },
            required: ['mc', 'tf', 'sa'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        mc?: Array<{ q: number; ans: string }>;
        tf?: Array<{ q: number; ans: string }>;
        sa?: Array<{ q: number; ans: string }>;
      };

      res.json({
        mc: Array.isArray(parsed.mc) ? parsed.mc : [],
        tf: Array.isArray(parsed.tf) ? parsed.tf : [],
        sa: Array.isArray(parsed.sa) ? parsed.sa : [],
      });
    } catch (err) {
      const { status, message } = extractGeminiError(err);
      console.error('[extract-answer-key]', err);
      res.status(status).json({ error: message });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
