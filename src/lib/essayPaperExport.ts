import type {
  EssayExamRecord,
  EssayGradeStamp,
  EssaySubmissionRecord,
} from '../types/essay';
import type { DecryptedEssayImage } from './essayCrypto';
import { slugifyFilename } from './webExport';

export interface ComponentScoreRow {
  key: string;
  label: string;
  score: number;
  count: number;
  pages: number[];
  stamps: EssayGradeStamp[];
}

export function formatVnScore(value: number, alwaysDecimal = false): string {
  const rounded = Math.round((Number(value) || 0) * 100) / 100;
  if (alwaysDecimal && Number.isInteger(rounded)) {
    return `${rounded},0`;
  }
  return String(rounded).replace('.', ',');
}

export function computeStampsTotalScore(stamps: EssayGradeStamp[]): number {
  const sum = stamps.reduce((acc, s) => {
    if (s.kind === 'correct' || s.kind === 'wrong' || s.kind === 'note') {
      return acc + (Number(s.score) || 0);
    }
    return acc + (Number(s.score) || 0);
  }, 0);
  return Math.max(0, Math.round(sum * 100) / 100);
}

export function summarizeComponentScores(stamps: EssayGradeStamp[]): ComponentScoreRow[] {
  const map = new Map<string, ComponentScoreRow>();
  let unlabelledIdx = 0;

  for (const s of stamps) {
    if ((s.kind === 'correct' || s.kind === 'wrong' || s.kind === 'note') && !s.score && !s.label) {
      continue;
    }
    const cleanLabel = (s.label || '').trim();
    const key = cleanLabel ? `lbl:${cleanLabel.toLowerCase()}` : `item:${++unlabelledIdx}`;
    const displayLabel = cleanLabel || `Điểm chấm #${unlabelledIdx} (Trang ${s.pageIndex + 1})`;
    const existing = map.get(key);
    if (existing) {
      existing.score = Math.round((existing.score + (Number(s.score) || 0)) * 100) / 100;
      existing.count += 1;
      if (!existing.pages.includes(s.pageIndex + 1)) {
        existing.pages.push(s.pageIndex + 1);
      }
      existing.stamps.push(s);
    } else {
      map.set(key, {
        key,
        label: displayLabel,
        score: Math.round((Number(s.score) || 0) * 100) / 100,
        count: 1,
        pages: [s.pageIndex + 1],
        stamps: [s],
      });
    }
  }

  return Array.from(map.values());
}

export function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không tải được ảnh bài làm.'));
    img.src = src;
  });
}

export async function rotateImageToDataUrl(
  dataUrl: string,
  deg: number,
): Promise<{ dataUrl: string; width: number; height: number }> {
  const norm = ((Math.round(deg) % 360) + 360) % 360;
  const img = await loadHtmlImage(dataUrl);
  if (norm === 0) {
    return { dataUrl, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height };
  }
  const canvas = document.createElement('canvas');
  const swap = norm === 90 || norm === 270;
  canvas.width = swap ? img.naturalHeight : img.naturalWidth;
  canvas.height = swap ? img.naturalWidth : img.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl, width: img.naturalWidth, height: img.naturalHeight };
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((norm * Math.PI) / 180);
  ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.92),
    width: canvas.width,
    height: canvas.height,
  };
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const paragraphs = String(text || '').split(/\r?\n/);
  const lines: string[] = [];
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export interface GradedExportPayload {
  exam: EssayExamRecord;
  submission: EssaySubmissionRecord;
  decryptedPages: DecryptedEssayImage[];
  stamps: EssayGradeStamp[];
  totalScore: number;
  maxScore: number;
  teacherNote: string;
  pageRotations: Record<number, number>;
  gradedAtMs: number;
}

export function renderSummarySlipCanvas(payload: GradedExportPayload): HTMLCanvasElement {
  const width = 1240;
  const paddingX = 76;
  const contentW = width - paddingX * 2;
  const componentRows = summarizeComponentScores(payload.stamps);

  // Measure height dynamically so all rows & comments fit cleanly
  const probe = document.createElement('canvas');
  const pCtx = probe.getContext('2d')!;
  pCtx.font = '400 22px system-ui, -apple-system, sans-serif';
  const noteLines = payload.teacherNote.trim()
    ? wrapCanvasText(pCtx, payload.teacherNote.trim(), contentW - 48)
    : ['(Không có nhận xét thêm)'];

  const rowH = 54;
  const tableHeaderH = 52;
  const tableRowsCount = Math.max(1, componentRows.length);
  const tableHeight = tableHeaderH + tableRowsCount * rowH + 56; // + total row
  const noteBoxHeight = Math.max(130, 62 + noteLines.length * 32 + 28);
  const computedHeight = Math.max(1580, 560 + tableHeight + noteBoxHeight + 220);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = computedHeight;
  const ctx = canvas.getContext('2d')!;

  // Paper background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, computedHeight);

  // Top forest green band
  ctx.fillStyle = '#14503c';
  ctx.fillRect(0, 0, width, 16);

  // School & header
  let y = 68;
  ctx.fillStyle = '#546960';
  ctx.font = '600 20px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    (payload.exam.school || 'PHIẾU CHẤM BÀI TỰ LUẬN TRỰC TUYẾN').toUpperCase(),
    paddingX,
    y,
  );

  y += 44;
  ctx.fillStyle = '#17231e';
  ctx.font = '700 36px system-ui, -apple-system, sans-serif';
  ctx.fillText('PHIẾU KẾT QUẢ CHẤM BÀI TỰ LUẬN', paddingX, y);

  y += 38;
  ctx.fillStyle = '#14503c';
  ctx.font = '600 24px system-ui, -apple-system, sans-serif';
  const titleLines = wrapCanvasText(ctx, payload.exam.title, contentW - 280);
  for (const line of titleLines) {
    ctx.fillText(line, paddingX, y);
    y += 32;
  }

  // Red Ink Score Stamp Box on Top Right
  const scoreBoxW = 240;
  const scoreBoxH = 148;
  const scoreBoxX = width - paddingX - scoreBoxW;
  const scoreBoxY = 58;

  ctx.save();
  drawRoundedRectPath(ctx, scoreBoxX, scoreBoxY, scoreBoxW, scoreBoxH, 16);
  ctx.fillStyle = '#fff5f5';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#c81e1e';
  ctx.stroke();

  ctx.fillStyle = '#c81e1e';
  ctx.font = '700 18px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('TỔNG ĐIỂM', scoreBoxX + scoreBoxW / 2, scoreBoxY + 34);

  ctx.font = '800 54px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    formatVnScore(payload.totalScore, true),
    scoreBoxX + scoreBoxW / 2,
    scoreBoxY + 98,
  );

  ctx.font = '600 19px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#9b1c1c';
  ctx.fillText(
    `trên thang ${formatVnScore(payload.maxScore)} điểm`,
    scoreBoxX + scoreBoxW / 2,
    scoreBoxY + 130,
  );
  ctx.restore();

  y = Math.max(y + 18, scoreBoxY + scoreBoxH + 28);

  // Student info card
  drawRoundedRectPath(ctx, paddingX, y, contentW, 144, 12);
  ctx.fillStyle = '#f6f9f7';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#cdd9d2';
  ctx.stroke();

  const col2X = paddingX + contentW / 2 + 12;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#546960';
  ctx.font = '600 18px system-ui, -apple-system, sans-serif';
  ctx.fillText('Họ và tên học sinh', paddingX + 26, y + 36);
  ctx.fillText('Lớp / Môn', col2X, y + 36);
  ctx.fillText('Thời gian nộp bài', paddingX + 26, y + 96);
  ctx.fillText('Giáo viên chấm bài', col2X, y + 96);

  ctx.fillStyle = '#17231e';
  ctx.font = '700 22px system-ui, -apple-system, sans-serif';
  ctx.fillText(payload.submission.studentName, paddingX + 26, y + 64);
  ctx.fillText(
    `${payload.submission.studentClass} · ${payload.exam.subject || 'Toán học'}`,
    col2X,
    y + 64,
  );
  ctx.font = '600 20px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    payload.submission.submittedAtMs
      ? new Date(payload.submission.submittedAtMs).toLocaleString('vi-VN')
      : '—',
    paddingX + 26,
    y + 124,
  );
  ctx.fillText(
    `${payload.exam.teacherName || 'Giáo viên'} (${new Date(payload.gradedAtMs || Date.now()).toLocaleDateString('vi-VN')})`,
    col2X,
    y + 124,
  );

  y += 182;

  // Component scores heading
  ctx.fillStyle = '#17231e';
  ctx.font = '700 24px system-ui, -apple-system, sans-serif';
  ctx.fillText('BẢNG ĐIỂM THÀNH PHẦN CHI TIẾT', paddingX, y);
  y += 22;

  // Table border
  drawRoundedRectPath(ctx, paddingX, y, contentW, tableHeight, 12);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#cdd9d2';
  ctx.stroke();

  // Table Header
  ctx.save();
  drawRoundedRectPath(ctx, paddingX, y, contentW, tableHeaderH, 12);
  ctx.clip();
  ctx.fillStyle = '#14503c';
  ctx.fillRect(paddingX, y, contentW, tableHeaderH);
  ctx.restore();

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 19px system-ui, -apple-system, sans-serif';
  ctx.fillText('Câu / Phần bài làm', paddingX + 24, y + 33);
  ctx.fillText('Vị trí trang', paddingX + contentW - 360, y + 33);
  ctx.textAlign = 'right';
  ctx.fillText('Điểm thành phần', paddingX + contentW - 24, y + 33);
  ctx.textAlign = 'left';

  let rowY = y + tableHeaderH;
  if (componentRows.length === 0) {
    ctx.fillStyle = '#546960';
    ctx.font = '400 20px system-ui, -apple-system, sans-serif';
    ctx.fillText('Chấm trực tiếp tổng điểm toàn bài', paddingX + 24, rowY + 35);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#c81e1e';
    ctx.font = '700 22px system-ui, -apple-system, sans-serif';
    ctx.fillText(`${formatVnScore(payload.totalScore)} đ`, paddingX + contentW - 24, rowY + 35);
    ctx.textAlign = 'left';
    rowY += rowH;
  } else {
    componentRows.forEach((row, idx) => {
      if (idx % 2 === 1) {
        ctx.fillStyle = '#f8fbf9';
        ctx.fillRect(paddingX + 1, rowY, contentW - 2, rowH);
      }
      ctx.strokeStyle = '#e5ede8';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(paddingX, rowY + rowH);
      ctx.lineTo(paddingX + contentW, rowY + rowH);
      ctx.stroke();

      ctx.fillStyle = '#17231e';
      ctx.font = '600 20px system-ui, -apple-system, sans-serif';
      ctx.fillText(row.label, paddingX + 24, rowY + 34);

      ctx.fillStyle = '#546960';
      ctx.font = '400 19px system-ui, -apple-system, sans-serif';
      ctx.fillText(
        `Trang ${row.pages.join(', ')}${row.count > 1 ? ` (${row.count} ý)` : ''}`,
        paddingX + contentW - 360,
        rowY + 34,
      );

      ctx.textAlign = 'right';
      ctx.fillStyle = '#c81e1e';
      ctx.font = '700 22px system-ui, -apple-system, sans-serif';
      ctx.fillText(`+${formatVnScore(row.score)}`, paddingX + contentW - 24, rowY + 34);
      ctx.textAlign = 'left';

      rowY += rowH;
    });
  }

  // Table Total Footer
  ctx.fillStyle = '#fff5f5';
  ctx.fillRect(paddingX + 1, rowY, contentW - 2, 54);
  ctx.fillStyle = '#17231e';
  ctx.font = '700 21px system-ui, -apple-system, sans-serif';
  ctx.fillText('TỔNG ĐIỂM TOÀN BÀI', paddingX + 24, rowY + 35);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#c81e1e';
  ctx.font = '800 26px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    `${formatVnScore(payload.totalScore, true)} / ${formatVnScore(payload.maxScore)} điểm`,
    paddingX + contentW - 24,
    rowY + 36,
  );
  ctx.textAlign = 'left';

  y += tableHeight + 36;

  // Teacher Note Box
  drawRoundedRectPath(ctx, paddingX, y, contentW, noteBoxHeight, 12);
  ctx.fillStyle = '#fafcfb';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#cdd9d2';
  ctx.stroke();

  ctx.fillStyle = '#14503c';
  ctx.font = '700 20px system-ui, -apple-system, sans-serif';
  ctx.fillText('NHẬN XÉT CỦA GIÁO VIÊN:', paddingX + 24, y + 36);

  ctx.fillStyle = '#17231e';
  ctx.font = '400 21px system-ui, -apple-system, sans-serif';
  let ny = y + 72;
  for (const line of noteLines) {
    ctx.fillText(line, paddingX + 24, ny);
    ny += 32;
  }

  y += noteBoxHeight + 44;

  // Bottom notice
  ctx.fillStyle = '#546960';
  ctx.font = '400 18px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    `Bài làm gồm ${payload.decryptedPages.length} trang ảnh đính kèm các dấu chấm điểm chi tiết của giáo viên ở các trang sau.`,
    paddingX,
    y,
  );

  return canvas;
}

export async function renderAnnotatedPageCanvas(
  page: DecryptedEssayImage,
  rotationDeg: number,
  stamps: EssayGradeStamp[],
  pageNumber: number,
  totalPages: number,
  studentName: string,
  totalScore: number,
  maxScore: number,
): Promise<HTMLCanvasElement> {
  const rotated = await rotateImageToDataUrl(page.dataUrl, rotationDeg);
  const img = await loadHtmlImage(rotated.dataUrl);

  const targetWidth = Math.max(1120, Math.min(1680, img.naturalWidth || 1200));
  const scale = targetWidth / Math.max(1, img.naturalWidth);
  const imgW = targetWidth;
  const imgH = Math.round(img.naturalHeight * scale);
  const headerH = 58;

  const canvas = document.createElement('canvas');
  canvas.width = imgW;
  canvas.height = headerH + imgH;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Clean header bar
  ctx.fillStyle = '#f4f7f5';
  ctx.fillRect(0, 0, canvas.width, headerH);
  ctx.strokeStyle = '#d5dfd9';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, headerH);
  ctx.lineTo(canvas.width, headerH);
  ctx.stroke();

  ctx.fillStyle = '#17231e';
  ctx.font = '700 22px system-ui, -apple-system, sans-serif';
  ctx.fillText(`${studentName} — Trang ${pageNumber}/${totalPages}`, 28, 37);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#c81e1e';
  ctx.font = '800 22px system-ui, -apple-system, sans-serif';
  ctx.fillText(
    `Tổng điểm: ${formatVnScore(totalScore, true)}/${formatVnScore(maxScore)}`,
    canvas.width - 28,
    37,
  );
  ctx.textAlign = 'left';

  // Student work image
  ctx.drawImage(img, 0, headerH, imgW, imgH);

  // Red-ink score stamps on paper
  const pageStamps = stamps.filter((s) => s.pageIndex === page.pageIndex);
  for (const st of pageStamps) {
    const cx = Math.max(36, Math.min(imgW - 36, (st.xPct / 100) * imgW));
    const cy = headerH + Math.max(36, Math.min(imgH - 36, (st.yPct / 100) * imgH));

    ctx.save();
    let mainText = '';
    if (st.kind === 'correct') {
      mainText = st.score > 0 ? `✓ +${formatVnScore(st.score)}` : '✓';
    } else if (st.kind === 'wrong') {
      mainText = st.score > 0 ? `✗ +${formatVnScore(st.score)}` : '✗';
    } else if (st.kind === 'note') {
      mainText = st.score > 0 ? `+${formatVnScore(st.score)}` : 'Ghi chú';
    } else {
      mainText = `+${formatVnScore(st.score)}`;
    }

    ctx.font = '800 26px system-ui, -apple-system, sans-serif';
    const textW = ctx.measureText(mainText).width;
    const badgeW = Math.max(66, textW + 28);
    const badgeH = 44;

    // Subtle paper-white halo so red ink reads clearly over handwriting
    drawRoundedRectPath(ctx, cx - badgeW / 2, cy - badgeH / 2, badgeW, badgeH, 22);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fill();
    ctx.lineWidth = 3.2;
    ctx.strokeStyle = '#c81e1e';
    ctx.stroke();

    ctx.fillStyle = '#c81e1e';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(mainText, cx, cy + 1);

    // Optional label above badge + comment below badge
    if (st.label) {
      ctx.font = '700 17px system-ui, -apple-system, sans-serif';
      const lw = ctx.measureText(st.label).width + 16;
      drawRoundedRectPath(ctx, cx - lw / 2, cy - badgeH / 2 - 26, lw, 22, 6);
      ctx.fillStyle = 'rgba(255, 245, 245, 0.95)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#c81e1e';
      ctx.stroke();
      ctx.fillStyle = '#9b1c1c';
      ctx.fillText(st.label, cx, cy - badgeH / 2 - 14);
    }

    if (st.comment) {
      ctx.font = '600 17px system-ui, -apple-system, sans-serif';
      const cw = Math.min(340, ctx.measureText(st.comment).width + 18);
      drawRoundedRectPath(ctx, cx - cw / 2, cy + badgeH / 2 + 5, cw, 24, 6);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = '#e05252';
      ctx.stroke();
      ctx.fillStyle = '#b91c1c';
      ctx.fillText(st.comment, cx, cy + badgeH / 2 + 17, cw - 12);
    }

    ctx.restore();
  }

  return canvas;
}

export async function renderAllGradedCanvases(
  payload: GradedExportPayload,
): Promise<HTMLCanvasElement[]> {
  const summaryCanvas = renderSummarySlipCanvas(payload);
  const pageCanvases = await Promise.all(
    payload.decryptedPages.map((pg, idx) =>
      renderAnnotatedPageCanvas(
        pg,
        payload.pageRotations[pg.pageIndex] || 0,
        payload.stamps,
        idx + 1,
        payload.decryptedPages.length,
        payload.submission.studentName,
        payload.totalScore,
        payload.maxScore,
      ),
    ),
  );
  return [summaryCanvas, ...pageCanvases];
}

function dataUrlToJpegBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || '';
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Pure client-side PDF 1.4 generator embedding high-res JPEG canvas pages with exact xref offsets.
 */
export function buildPdfBlobFromCanvases(canvases: HTMLCanvasElement[]): Blob {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const offsets: number[] = [0]; // obj 0 free entry

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  const pushStr = (str: string) => pushBytes(encoder.encode(str));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const pageCount = canvases.length;
  // Object layout:
  // 1 = Catalog, 2 = Pages
  // For each page i (0..pageCount-1):
  //   pageObjId = 3 + i * 3
  //   contentObjId = 4 + i * 3
  //   imgObjId = 5 + i * 3
  const pageRefs: string[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageRefs.push(`${3 + i * 3} 0 R`);
  }

  // Obj 1: Catalog
  offsets[1] = offset;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Obj 2: Pages
  offsets[2] = offset;
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pageCount} >>\nendobj\n`);

  for (let i = 0; i < pageCount; i++) {
    const canvas = canvases[i];
    const jpegUrl = canvas.toDataURL('image/jpeg', 0.9);
    const jpegBytes = dataUrlToJpegBytes(jpegUrl);

    // Scale to A4 width = 595.28 pt, preserving aspect ratio
    const ptW = 595.28;
    const ptH = Math.round(((canvas.height * ptW) / Math.max(1, canvas.width)) * 100) / 100;

    const pageObjId = 3 + i * 3;
    const contentObjId = 4 + i * 3;
    const imgObjId = 5 + i * 3;
    const imgName = `/Im${i + 1}`;

    offsets[pageObjId] = offset;
    pushStr(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] /Resources << /XObject << ${imgName} ${imgObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );

    const contentStream = `q\n${ptW} 0 0 ${ptH} 0 0 cm\n${imgName} Do\nQ\n`;
    const contentBytes = encoder.encode(contentStream);
    offsets[contentObjId] = offset;
    pushStr(`${contentObjId} 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`);
    pushBytes(contentBytes);
    pushStr('\nendstream\nendobj\n');

    offsets[imgObjId] = offset;
    pushStr(
      `${imgObjId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`,
    );
    pushBytes(jpegBytes);
    pushStr('\nendstream\nendobj\n');
  }

  const xrefOffset = offset;
  const totalObjects = 2 + pageCount * 3 + 1;
  pushStr(`xref\n0 ${totalObjects}\n`);
  pushStr('0000000000 65535 f \n');
  for (let id = 1; id < totalObjects; id++) {
    const offStr = String(offsets[id] || 0).padStart(10, '0');
    pushStr(`${offStr} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const blobParts: ArrayBuffer[] = chunks.map((u8) => {
    const ab = new ArrayBuffer(u8.byteLength);
    new Uint8Array(ab).set(u8);
    return ab;
  });
  return new Blob(blobParts, { type: 'application/pdf' });
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function exportEssayGradedPdf(payload: GradedExportPayload): Promise<string> {
  const canvases = await renderAllGradedCanvases(payload);
  const blob = buildPdfBlobFromCanvases(canvases);
  const filename = `TraBai_${slugifyFilename(payload.submission.studentName)}_${payload.exam.code}.pdf`;
  triggerBlobDownload(blob, filename);
  return filename;
}

export async function exportEssayGradedImage(
  payload: GradedExportPayload,
  mode: 'combined' | 'pages' = 'combined',
): Promise<number> {
  const canvases = await renderAllGradedCanvases(payload);
  const studentSlug = slugifyFilename(payload.submission.studentName);

  if (mode === 'pages') {
    for (let i = 0; i < canvases.length; i++) {
      const c = canvases[i];
      const blob = await new Promise<Blob>((resolve) =>
        c.toBlob((b) => resolve(b || new Blob()), 'image/png'),
      );
      const name =
        i === 0
          ? `TraBai_${studentSlug}_PhieuDiem_${payload.exam.code}.png`
          : `TraBai_${studentSlug}_Trang${i}_${payload.exam.code}.png`;
      triggerBlobDownload(blob, name);
    }
    return canvases.length;
  }

  // Stitch into 1 single crisp PNG sheet (ideal for sending over Zalo/Classroom in 1 file)
  const targetWidth = 1240;
  const gap = 24;
  const scaledHeights = canvases.map((c) => Math.round((c.height * targetWidth) / Math.max(1, c.width)));
  const totalHeight = scaledHeights.reduce((sum, h) => sum + h, 0) + gap * Math.max(0, canvases.length - 1);

  const combined = document.createElement('canvas');
  combined.width = targetWidth;
  combined.height = Math.max(1, totalHeight);
  const ctx = combined.getContext('2d')!;
  ctx.fillStyle = '#e8efeb';
  ctx.fillRect(0, 0, targetWidth, combined.height);

  let y = 0;
  for (let i = 0; i < canvases.length; i++) {
    const h = scaledHeights[i];
    ctx.drawImage(canvases[i], 0, y, targetWidth, h);
    y += h + gap;
  }

  const blob = await new Promise<Blob>((resolve) =>
    combined.toBlob((b) => resolve(b || new Blob()), 'image/png'),
  );
  triggerBlobDownload(blob, `TraBai_${studentSlug}_${payload.exam.code}.png`);
  return 1;
}
