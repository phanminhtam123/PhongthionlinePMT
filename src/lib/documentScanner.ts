function isInAppBrowserUA(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Zalo|FBAN|FBAV|Messenger|Line\/|Instagram/i.test(navigator.userAgent || '');
}

export interface ScannerPoint {
  x: number; // normalized 0..1 relative to rotated base image
  y: number; // normalized 0..1 relative to rotated base image
}

export type ScannerQuad = [ScannerPoint, ScannerPoint, ScannerPoint, ScannerPoint]; // TL, TR, BR, BL

export interface ScannerRect {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

export type ScannerCropMode = 'quad' | 'rect';
export type ScannerAspectPreset =
  | 'free'
  | 'a4_portrait'
  | 'a4_landscape'
  | '3:4'
  | '4:3'
  | '1:1'
  | '16:9';
export type ScannerFilterMode = 'bw_crisp' | 'magic_color' | 'grayscale_sharp' | 'original';
export type ScannerPdfCompression = 'compact' | 'standard' | 'hd';

export interface ScannerTextAnnotation {
  id: string;
  text: string;
  xPct: number; // 0..100 on cropped/warped page
  yPct: number; // 0..100 on cropped/warped page
  fontSize: 'sm' | 'md' | 'lg';
  color: '#111827' | '#1d4ed8' | '#b91c1c' | '#ffffff';
  boxBg: 'white' | 'dark' | 'none';
  bold: boolean;
}

export interface ScannerPageDraft {
  id: string;
  name: string;
  sourceUrl: string;
  sourceWidth: number;
  sourceHeight: number;
  rotation: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV?: boolean;
  cropMode: ScannerCropMode;
  aspectPreset: ScannerAspectPreset;
  quad: ScannerQuad;
  rect: ScannerRect;
  filter: ScannerFilterMode;
  brightness: number; // -40 .. +40
  contrast: number; // -40 .. +50
  saturation?: number; // -100 .. +100
  warmth?: number; // -50 .. +50
  sharpen: number; // 0 .. 100
  annotations: ScannerTextAnnotation[];
}

export const DEFAULT_SCANNER_QUAD: ScannerQuad = [
  { x: 0.04, y: 0.04 },
  { x: 0.96, y: 0.04 },
  { x: 0.96, y: 0.96 },
  { x: 0.04, y: 0.96 },
];

export const FULL_SCANNER_QUAD: ScannerQuad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

export const DEFAULT_SCANNER_RECT: ScannerRect = {
  x: 0.02,
  y: 0.02,
  w: 0.96,
  h: 0.96,
};

export function createScannerId(prefix = 'sc'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function getAspectRatioNumeric(preset: ScannerAspectPreset): number | null {
  switch (preset) {
    case 'a4_portrait':
      return 210 / 297;
    case 'a4_landscape':
      return 297 / 210;
    case '3:4':
      return 3 / 4;
    case '4:3':
      return 4 / 3;
    case '1:1':
      return 1;
    case '16:9':
      return 16 / 9;
    default:
      return null;
  }
}

export function getEffectiveRotatedDimensions(
  sourceWidth: number,
  sourceHeight: number,
  rotation: 0 | 90 | 180 | 270,
): { width: number; height: number } {
  if (rotation === 90 || rotation === 270) {
    return { width: Math.max(1, sourceHeight), height: Math.max(1, sourceWidth) };
  }
  return { width: Math.max(1, sourceWidth), height: Math.max(1, sourceHeight) };
}

export function clampRectWithAspect(
  rect: ScannerRect,
  aspectPreset: ScannerAspectPreset,
  baseW: number,
  baseH: number,
): ScannerRect {
  const minFrac = 0.12;
  let x = Math.max(0, Math.min(1 - minFrac, rect.x));
  let y = Math.max(0, Math.min(1 - minFrac, rect.y));
  let w = Math.max(minFrac, Math.min(1 - x, rect.w));
  let h = Math.max(minFrac, Math.min(1 - y, rect.h));

  const targetRatio = getAspectRatioNumeric(aspectPreset);
  if (targetRatio && baseW > 0 && baseH > 0) {
    const pxW = w * baseW;
    const pxH = h * baseH;
    const desiredPxW = pxH * targetRatio;
    if (desiredPxW <= baseW - x * baseW) {
      w = Math.max(minFrac, desiredPxW / baseW);
    } else {
      const clampedPxW = baseW * (1 - x);
      const desiredPxH = clampedPxW / targetRatio;
      if (desiredPxH <= baseH - y * baseH) {
        w = 1 - x;
        h = Math.max(minFrac, desiredPxH / baseH);
      } else {
        h = 1 - y;
        const maxPxH = h * baseH;
        w = Math.max(minFrac, Math.min(1 - x, (maxPxH * targetRatio) / baseW));
      }
    }
  }

  return { x, y, w, h };
}

/**
 * Loads an image element from an object URL or data URL.
 */
export function loadScannerHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không tải được dữ liệu ảnh để quét.'));
    img.src = src;
  });
}

/**
 * Creates a ScannerPageDraft from a File or Blob.
 */
export async function createScannerDraftFromFile(
  file: Blob,
  name: string,
  defaults?: Partial<Pick<ScannerPageDraft, 'filter' | 'cropMode'>>,
): Promise<ScannerPageDraft> {
  const sourceUrl = URL.createObjectURL(file);
  try {
    const img = await loadScannerHtmlImage(sourceUrl);
    const w = Math.max(1, img.naturalWidth || img.width || 1200);
    const h = Math.max(1, img.naturalHeight || img.height || 1600);
    return {
      id: createScannerId('pg'),
      name: name || 'Trang quét',
      sourceUrl,
      sourceWidth: w,
      sourceHeight: h,
      rotation: 0,
      flipH: false,
      flipV: false,
      cropMode: defaults?.cropMode ?? 'quad',
      aspectPreset: 'free',
      quad: DEFAULT_SCANNER_QUAD.map((p) => ({ ...p })) as ScannerQuad,
      rect: { ...DEFAULT_SCANNER_RECT },
      filter: defaults?.filter ?? 'magic_color',
      brightness: 4,
      contrast: 18,
      saturation: 0,
      warmth: 0,
      sharpen: 40,
      annotations: [],
    };
  } catch (err) {
    URL.revokeObjectURL(sourceUrl);
    throw err;
  }
}

/**
 * Draws a source image with rotation and optional horizontal flip onto an offscreen canvas
 * capped at `maxDim` pixels on its longest side.
 */
export function renderRotatedBaseCanvas(
  img: HTMLImageElement,
  rotation: 0 | 90 | 180 | 270,
  flipH: boolean,
  maxDim = 1800,
  flipV = false,
): HTMLCanvasElement {
  const natW = Math.max(1, img.naturalWidth || img.width || 1200);
  const natH = Math.max(1, img.naturalHeight || img.height || 1600);
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const scaledW = Math.max(1, Math.round(natW * scale));
  const scaledH = Math.max(1, Math.round(natH * scale));

  const outW = rotation === 90 || rotation === 270 ? scaledH : scaledW;
  const outH = rotation === 90 || rotation === 270 ? scaledW : scaledH;

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d')!;

  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  if (flipH || flipV) {
    ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  }
  ctx.drawImage(img, -scaledW / 2, -scaledH / 2, scaledW, scaledH);
  ctx.restore();
  return canvas;
}

/**
 * Solves an 8x8 linear system A * x = b using Gaussian elimination with partial pivoting.
 */
function solveLinearSystem8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, idx) => [...row, b[idx]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-10) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c++) {
      M[col][c] /= pivot;
    }
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Computes 3x3 homography H mapping (x, y) -> (u, v) for 4 point pairs.
 * Returns flattened 9-element row-major matrix [h0..h7, 1].
 */
function computeHomography(
  srcPts: [ScannerPoint, ScannerPoint, ScannerPoint, ScannerPoint],
  dstPts: [ScannerPoint, ScannerPoint, ScannerPoint, ScannerPoint],
): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const x = srcPts[i].x;
    const y = srcPts[i].y;
    const u = dstPts[i].x;
    const v = dstPts[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinearSystem8(A, b);
  if (!h) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/**
 * Perspective-warps quad or crops rectangle from `baseCanvas` into upright target canvas.
 */
function extractCroppedCanvas(
  baseCanvas: HTMLCanvasElement,
  page: ScannerPageDraft,
  maxOutDim: number,
): HTMLCanvasElement {
  const bw = baseCanvas.width;
  const bh = baseCanvas.height;

  if (page.cropMode === 'rect') {
    const clamped = clampRectWithAspect(page.rect, page.aspectPreset, bw, bh);
    const sx = Math.max(0, Math.round(clamped.x * bw));
    const sy = Math.max(0, Math.round(clamped.y * bh));
    const sw = Math.max(2, Math.min(bw - sx, Math.round(clamped.w * bw)));
    const sh = Math.max(2, Math.min(bh - sy, Math.round(clamped.h * bh)));

    const scale = Math.min(1, maxOutDim / Math.max(sw, sh));
    const dw = Math.max(2, Math.round(sw * scale));
    const dh = Math.max(2, Math.round(sh * scale));

    const out = document.createElement('canvas');
    out.width = dw;
    out.height = dh;
    const ctx = out.getContext('2d')!;
    ctx.drawImage(baseCanvas, sx, sy, sw, sh, 0, 0, dw, dh);
    return out;
  }

  // Quad 4-corner perspective warp
  const [tl, tr, br, bl] = page.quad.map((p) => ({
    x: p.x * bw,
    y: p.y * bh,
  })) as [ScannerPoint, ScannerPoint, ScannerPoint, ScannerPoint];

  const topW = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const botW = Math.hypot(br.x - bl.x, br.y - bl.y);
  const leftH = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const rightH = Math.hypot(br.x - tr.x, br.y - tr.y);

  let estW = Math.max(16, (topW + botW) * 0.5);
  let estH = Math.max(16, (leftH + rightH) * 0.5);

  const forcedRatio = getAspectRatioNumeric(page.aspectPreset);
  if (forcedRatio) {
    estW = estH * forcedRatio;
  }

  const scale = Math.min(1, maxOutDim / Math.max(estW, estH));
  const dw = Math.max(16, Math.round(estW * scale));
  const dh = Math.max(16, Math.round(estH * scale));

  // Inverse homography: destination (dx, dy) -> source (sx, sy)
  const dstPts: [ScannerPoint, ScannerPoint, ScannerPoint, ScannerPoint] = [
    { x: 0, y: 0 },
    { x: dw - 1, y: 0 },
    { x: dw - 1, y: dh - 1 },
    { x: 0, y: dh - 1 },
  ];
  const H = computeHomography(dstPts, [tl, tr, br, bl]);
  if (!H) {
    const fallback = document.createElement('canvas');
    fallback.width = dw;
    fallback.height = dh;
    fallback.getContext('2d')!.drawImage(baseCanvas, 0, 0, dw, dh);
    return fallback;
  }

  const srcCtx = baseCanvas.getContext('2d')!;
  const srcImg = srcCtx.getImageData(0, 0, bw, bh);
  const srcData = srcImg.data;

  const out = document.createElement('canvas');
  out.width = dw;
  out.height = dh;
  const outCtx = out.getContext('2d')!;
  const outImg = outCtx.createImageData(dw, dh);
  const dstData = outImg.data;

  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = H;
  const maxSx = bw - 1;
  const maxSy = bh - 1;

  for (let y = 0; y < dh; y++) {
    const h1y = h1 * y + h2;
    const h4y = h4 * y + h5;
    const h7y = h7 * y + h8;
    let rowOutOffset = y * dw * 4;

    for (let x = 0; x < dw; x++) {
      const denom = h6 * x + h7y;
      const sx = (h0 * x + h1y) / denom;
      const sy = (h3 * x + h4y) / denom;

      const x0 = sx < 0 ? 0 : sx >= maxSx ? maxSx : sx | 0;
      const y0 = sy < 0 ? 0 : sy >= maxSy ? maxSy : sy | 0;
      const x1 = x0 < maxSx ? x0 + 1 : maxSx;
      const y1 = y0 < maxSy ? y0 + 1 : maxSy;

      const fx = sx <= 0 ? 0 : sx >= maxSx ? 0 : sx - x0;
      const fy = sy <= 0 ? 0 : sy >= maxSy ? 0 : sy - y0;
      const ifx = 1 - fx;
      const ify = 1 - fy;

      const w00 = ifx * ify;
      const w10 = fx * ify;
      const w01 = ifx * fy;
      const w11 = fx * fy;

      const i00 = (y0 * bw + x0) * 4;
      const i10 = (y0 * bw + x1) * 4;
      const i01 = (y1 * bw + x0) * 4;
      const i11 = (y1 * bw + x1) * 4;

      dstData[rowOutOffset] =
        srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
      dstData[rowOutOffset + 1] =
        srcData[i00 + 1] * w00 +
        srcData[i10 + 1] * w10 +
        srcData[i01 + 1] * w01 +
        srcData[i11 + 1] * w11;
      dstData[rowOutOffset + 2] =
        srcData[i00 + 2] * w00 +
        srcData[i10 + 2] * w10 +
        srcData[i01 + 2] * w01 +
        srcData[i11 + 2] * w11;
      dstData[rowOutOffset + 3] = 255;
      rowOutOffset += 4;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  return out;
}

/**
 * Builds an integral image of luminance (0..255) for O(1) local window background estimation.
 */
function buildLuminanceIntegral(data: Uint8ClampedArray, w: number, h: number): Float64Array {
  const stride = w + 1;
  const integral = new Float64Array((w + 1) * (h + 1));

  for (let y = 1; y <= h; y++) {
    let rowSum = 0;
    const srcRow = (y - 1) * w * 4;
    const curRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 1; x <= w; x++) {
      const idx = srcRow + (x - 1) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      rowSum += lum;
      integral[curRow + x] = integral[prevRow + x] + rowSum;
    }
  }
  return integral;
}

function getBoxMean(
  integral: Float64Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  radius: number,
): number {
  const stride = w + 1;
  const x0 = Math.max(0, cx - radius);
  const y0 = Math.max(0, cy - radius);
  const x1 = Math.min(w, cx + radius + 1);
  const y1 = Math.min(h, cy + radius + 1);
  const area = Math.max(1, (x1 - x0) * (y1 - y0));
  const sum =
    integral[y1 * stride + x1] -
    integral[y0 * stride + x1] -
    integral[y1 * stride + x0] +
    integral[y0 * stride + x0];
  return sum / area;
}

/**
 * Applies Scanner filter (B&W crisp, Magic Color white-paper leveling, Grayscale sharp, Original)
 * plus Brightness, Contrast, and Unsharp Mask Sharpening directly on the warped canvas.
 */
function applyScannerEnhancement(
  canvas: HTMLCanvasElement,
  filter: ScannerFilterMode,
  brightness: number,
  contrast: number,
  sharpen: number,
  saturation = 0,
  warmth = 0,
): void {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d')!;
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  const brightOffset = brightness * 1.4;
  const contrastFactor = Math.pow((100 + contrast) / 100, 1.35);

  const clampByte = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);

  if (filter === 'original') {
    if (brightness !== 0 || contrast !== 0) {
      for (let i = 0; i < data.length; i += 4) {
        data[i] = clampByte((data[i] - 128) * contrastFactor + 128 + brightOffset);
        data[i + 1] = clampByte((data[i + 1] - 128) * contrastFactor + 128 + brightOffset);
        data[i + 2] = clampByte((data[i + 2] - 128) * contrastFactor + 128 + brightOffset);
      }
    }
  } else {
    const integral = buildLuminanceIntegral(data, w, h);
    const radius = Math.max(12, Math.round(Math.min(w, h) / 26));

    if (filter === 'bw_crisp') {
      // Adaptive local threshold with crisp anti-aliased transition band
      // Brightness adjusts threshold sensitivity so faint pencil can still be captured cleanly
      const sensOffset = 0.085 - brightness * 0.0022;
      const softness = Math.max(8, 22 - contrast * 0.25);

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          const localMean = getBoxMean(integral, w, h, x, y, radius);
          const threshold = localMean * (1 - sensOffset);

          let outVal: number;
          if (lum >= threshold) {
            // Bright white paper background
            const t = Math.min(1, (lum - threshold) / softness);
            outVal = 235 + 20 * t;
          } else {
            // Crisp dark ink
            const depth = Math.min(1, (threshold - lum) / softness);
            outVal = 220 * (1 - depth) + 12 * depth;
          }
          outVal = clampByte((outVal - 128) * (0.95 + contrast * 0.01) + 128);
          data[i] = outVal;
          data[i + 1] = outVal;
          data[i + 2] = outVal;
        }
      }
    } else if (filter === 'grayscale_sharp') {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          const localMean = Math.max(42, getBoxMean(integral, w, h, x, y, radius));
          // Normalize illumination toward bright paper white (~246), keeping strokes darker
          let norm = (lum / localMean) * 242;
          // Push very bright paper gently toward pure white
          if (norm > 218) {
            norm = 218 + (norm - 218) * 1.45;
          }
          norm = clampByte((norm - 128) * contrastFactor + 128 + brightOffset);
          data[i] = norm;
          data[i + 1] = norm;
          data[i + 2] = norm;
        }
      }
    } else {
      // magic_color: Flatten shadows to clean white paper while keeping blue/red/black ink vibrant
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const localMean = Math.max(45, getBoxMean(integral, w, h, x, y, radius));
          const gain = Math.min(2.6, 244 / localMean);

          let nr = r * gain;
          let ng = g * gain;
          let nb = b * gain;

          // Subtle paper whitening when pixel is near-neutral and above local background threshold
          const maxC = Math.max(nr, ng, nb);
          const minC = Math.min(nr, ng, nb);
          const chroma = maxC - minC;
          if (lum > localMean * 0.92 && chroma < 38) {
            const blend = Math.min(1, (lum - localMean * 0.92) / 28);
            nr = nr * (1 - blend * 0.55) + 252 * (blend * 0.55);
            ng = ng * (1 - blend * 0.55) + 252 * (blend * 0.55);
            nb = nb * (1 - blend * 0.55) + 252 * (blend * 0.55);
          }

          nr = clampByte((nr - 128) * contrastFactor + 128 + brightOffset);
          ng = clampByte((ng - 128) * contrastFactor + 128 + brightOffset);
          nb = clampByte((nb - 128) * contrastFactor + 128 + brightOffset);

          data[i] = nr;
          data[i + 1] = ng;
          data[i + 2] = nb;
        }
      }
    }
  }

  // Optional saturation & warmth color toning (skipped for strict monochrome filters)
  if ((saturation !== 0 || warmth !== 0) && (filter === 'original' || filter === 'magic_color')) {
    const satFactor = Math.max(0, 1 + saturation / 100);
    const rShift = warmth * 0.65;
    const bShift = -warmth * 0.65;
    for (let i = 0; i < data.length; i += 4) {
      let r = data[i];
      let g = data[i + 1];
      let b = data[i + 2];
      if (saturation !== 0) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        r = lum + (r - lum) * satFactor;
        g = lum + (g - lum) * satFactor;
        b = lum + (b - lum) * satFactor;
      }
      if (warmth !== 0) {
        r += rShift;
        b += bShift;
      }
      data[i] = clampByte(r);
      data[i + 1] = clampByte(g);
      data[i + 2] = clampByte(b);
    }
  }

  // Apply 3x3 unsharp mask sharpening if enabled
  if (sharpen > 0 && w > 3 && h > 3) {
    const amount = (sharpen / 100) * 0.72;
    const copy = new Uint8ClampedArray(data);
    const rowStride = w * 4;

    for (let y = 1; y < h - 1; y++) {
      const yOff = y * rowStride;
      for (let x = 1; x < w - 1; x++) {
        const idx = yOff + x * 4;
        for (let c = 0; c < 3; c++) {
          const center = copy[idx + c];
          const avgNeighbors =
            (copy[idx - 4 + c] +
              copy[idx + 4 + c] +
              copy[idx - rowStride + c] +
              copy[idx + rowStride + c]) *
            0.25;
          data[idx + c] = clampByte(center + (center - avgNeighbors) * amount);
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
}

/**
 * Draws user text annotations onto the scanned page canvas.
 */
export function drawScannerAnnotations(
  canvas: HTMLCanvasElement,
  annotations: ScannerTextAnnotation[],
): void {
  if (!annotations.length) return;
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width;
  const h = canvas.height;
  const baseScale = Math.max(0.65, w / 960);

  for (const ann of annotations) {
    const text = ann.text.trim();
    if (!text) continue;

    const pxSize = Math.round(
      (ann.fontSize === 'sm' ? 20 : ann.fontSize === 'lg' ? 36 : 27) * baseScale,
    );
    const cx = Math.max(12, Math.min(w - 12, (ann.xPct / 100) * w));
    const cy = Math.max(12, Math.min(h - 12, (ann.yPct / 100) * h));

    ctx.save();
    ctx.font = `${ann.bold ? '700' : '500'} ${pxSize}px system-ui, -apple-system, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';

    const lines = text.split(/\r?\n/);
    const lineHeight = Math.round(pxSize * 1.28);
    const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width), 20);
    const padX = Math.round(14 * baseScale);
    const padY = Math.round(8 * baseScale);
    const boxW = maxLineW + padX * 2;
    const boxH = lines.length * lineHeight + padY * 2;

    if (ann.boxBg !== 'none') {
      const rx = cx - boxW / 2;
      const ry = cy - boxH / 2;
      const r = Math.round(8 * baseScale);
      ctx.beginPath();
      ctx.moveTo(rx + r, ry);
      ctx.lineTo(rx + boxW - r, ry);
      ctx.quadraticCurveTo(rx + boxW, ry, rx + boxW, ry + r);
      ctx.lineTo(rx + boxW, ry + boxH - r);
      ctx.quadraticCurveTo(rx + boxW, ry + boxH, rx + boxW - r, ry + boxH);
      ctx.lineTo(rx + r, ry + boxH);
      ctx.quadraticCurveTo(rx, ry + boxH, rx, ry + boxH - r);
      ctx.lineTo(rx, ry + r);
      ctx.quadraticCurveTo(rx, ry, rx + r, ry);
      ctx.closePath();

      ctx.fillStyle =
        ann.boxBg === 'dark' ? 'rgba(17, 24, 39, 0.86)' : 'rgba(255, 255, 255, 0.92)';
      ctx.fill();
      ctx.lineWidth = Math.max(1.2, 1.8 * baseScale);
      ctx.strokeStyle =
        ann.boxBg === 'dark' ? 'rgba(255, 255, 255, 0.25)' : 'rgba(15, 23, 42, 0.16)';
      ctx.stroke();
    }

    ctx.fillStyle = ann.color;
    const startY = cy - ((lines.length - 1) * lineHeight) / 2;
    for (let li = 0; li < lines.length; li++) {
      ctx.fillText(lines[li], cx, startY + li * lineHeight);
    }
    ctx.restore();
  }
}

/**
 * Full pipeline for one ScannerPageDraft -> crisp output HTMLCanvasElement.
 */
export async function renderScannerPageCanvas(
  page: ScannerPageDraft,
  options?: { maxDim?: number; includeAnnotations?: boolean },
): Promise<HTMLCanvasElement> {
  const maxDim = options?.maxDim ?? 1600;
  const img = await loadScannerHtmlImage(page.sourceUrl);
  const base = renderRotatedBaseCanvas(
    img,
    page.rotation,
    page.flipH,
    Math.min(2200, maxDim + 300),
    Boolean(page.flipV),
  );
  const cropped = extractCroppedCanvas(base, page, maxDim);
  applyScannerEnhancement(
    cropped,
    page.filter,
    page.brightness,
    page.contrast,
    page.sharpen,
    page.saturation ?? 0,
    page.warmth ?? 0,
  );
  if (options?.includeAnnotations !== false) {
    drawScannerAnnotations(cropped, page.annotations);
  }
  return cropped;
}

export async function canvasToTypedBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp',
  quality = 0.88,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (!b) {
          reject(new Error('Không xuất được tệp ảnh từ canvas.'));
          return;
        }
        resolve(b);
      },
      mimeType,
      mimeType === 'image/png' ? undefined : quality,
    );
  });
}

export async function exportScannerPageToImageFile(
  page: ScannerPageDraft,
  format: 'jpeg' | 'png' | 'webp' = 'jpeg',
  options?: { maxDim?: number; quality?: number; fileName?: string },
): Promise<File> {
  const canvas = await renderScannerPageCanvas(page, {
    maxDim: options?.maxDim ?? 1650,
    includeAnnotations: true,
  });
  const mime =
    format === 'png' ? 'image/png' : format === 'webp' ? 'image/webp' : 'image/jpeg';
  const ext = format === 'png' ? 'png' : format === 'webp' ? 'webp' : 'jpg';
  const quality = options?.quality ?? (page.filter === 'bw_crisp' ? 0.78 : 0.86);
  const blob = await canvasToTypedBlob(canvas, mime, quality);
  const safeBase = (options?.fileName || page.name || 'trang-quet')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-');
  return new File([blob], `${safeBase}.${ext}`, { type: mime });
}

interface PdfJpegEntry {
  width: number;
  height: number;
  jpegBytes: Uint8Array;
}

function buildPdfUint8FromJpegEntries(entries: PdfJpegEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const offsets: number[] = [0];

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  const pushStr = (str: string) => pushBytes(encoder.encode(str));

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const pageCount = entries.length;
  const pageRefs: string[] = [];
  for (let i = 0; i < pageCount; i++) {
    pageRefs.push(`${3 + i * 3} 0 R`);
  }

  offsets[1] = offset;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  offsets[2] = offset;
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pageCount} >>\nendobj\n`);

  for (let i = 0; i < pageCount; i++) {
    const entry = entries[i];
    const ptW = 595.28;
    const ptH = Math.round(((entry.height * ptW) / Math.max(1, entry.width)) * 100) / 100;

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
      `${imgObjId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${entry.width} /Height ${entry.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${entry.jpegBytes.length} >>\nstream\n`,
    );
    pushBytes(entry.jpegBytes);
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

  const merged = new Uint8Array(offset);
  let cursor = 0;
  for (const chunk of chunks) {
    merged.set(chunk, cursor);
    cursor += chunk.length;
  }
  return merged;
}

/**
 * Merges 1..N scanned pages into 1 crisp multi-page PDF.
 * Automatically respects byte budget in `compact` mode so multi-page PDFs stay <= 1.85 MB for easy upload.
 */
export async function buildMergedScannerPdf(
  pages: ScannerPageDraft[],
  compression: ScannerPdfCompression = 'standard',
  fileName = 'Bai-scan-bai-lam.pdf',
): Promise<{ file: File; blob: Blob; bytes: Uint8Array }> {
  if (pages.length === 0) {
    throw new Error('Chưa có trang quét nào để ghép thành PDF.');
  }

  const maxDim = compression === 'compact' ? 1240 : compression === 'hd' ? 2050 : 1580;
  const canvases: HTMLCanvasElement[] = [];
  for (const pg of pages) {
    canvases.push(await renderScannerPageCanvas(pg, { maxDim, includeAnnotations: true }));
  }

  let quality = compression === 'compact' ? 0.72 : compression === 'hd' ? 0.92 : 0.83;
  const targetMaxPdfBytes = compression === 'compact' ? 1850 * 1024 : Infinity;

  let entries: PdfJpegEntry[] = [];
  let totalJpegBytes = 0;

  for (let attempt = 0; attempt < 4; attempt++) {
    entries = [];
    totalJpegBytes = 0;
    for (let i = 0; i < canvases.length; i++) {
      const c = canvases[i];
      const pg = pages[i];
      const pageQ = pg.filter === 'bw_crisp' ? Math.max(0.45, quality - 0.08) : quality;
      const blob = await canvasToTypedBlob(c, 'image/jpeg', pageQ);
      const u8 = new Uint8Array(await blob.arrayBuffer());
      entries.push({ width: c.width, height: c.height, jpegBytes: u8 });
      totalJpegBytes += u8.length;
    }
    if (totalJpegBytes + 16 * 1024 <= targetMaxPdfBytes) {
      break;
    }
    quality = Math.max(0.42, quality - 0.12);
    // Downscale canvases slightly if still over budget on compact mode
    if (attempt >= 1) {
      for (let i = 0; i < canvases.length; i++) {
        const src = canvases[i];
        const nw = Math.max(600, Math.round(src.width * 0.82));
        const nh = Math.max(600, Math.round(src.height * 0.82));
        const scaled = document.createElement('canvas');
        scaled.width = nw;
        scaled.height = nh;
        scaled.getContext('2d')!.drawImage(src, 0, 0, nw, nh);
        canvases[i] = scaled;
      }
    }
  }

  const pdfBytes = buildPdfUint8FromJpegEntries(entries);
  const safeName = fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  const ab = new ArrayBuffer(pdfBytes.byteLength);
  new Uint8Array(ab).set(pdfBytes);
  const blob = new Blob([ab], { type: 'application/pdf' });
  const file = new File([blob], safeName, { type: 'application/pdf' });
  return { file, blob, bytes: pdfBytes };
}

/**
 * Mobile & Zalo-friendly image download helper (Web Share File sheet on mobile, <a download> on desktop).
 */
export async function triggerSmartImageDownload(
  file: File,
  onNotify?: (msg: string) => void,
): Promise<void> {
  const isMobile =
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile|Zalo|FBAN|FBAV|Messenger/i.test(navigator.userAgent || '');

  if (isMobile && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: file.name,
        });
        return;
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        return;
      }
    }
  }

  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 8000);

  if (isInAppBrowserUA()) {
    onNotify?.(
      'Nếu trình duyệt trong ứng dụng không tải được ảnh, hãy dùng "Ghép thành PDF" hoặc mở bằng Chrome / Safari.',
    );
  }
}

export function formatScannerBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Lightweight standalone PDF download helper (no pdf.js dependency).
 * Uses Web Share API on mobile when available, with <a download> fallback for desktop & offline use.
 */
export async function triggerStandalonePdfDownload(
  file: File,
  onNotify?: (msg: string) => void,
): Promise<void> {
  const isMobile =
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile|Zalo|FBAN|FBAV|Messenger/i.test(navigator.userAgent || '');

  if (isMobile && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: file.name });
        return;
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        return;
      }
    }
  }

  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);

  if (isInAppBrowserUA()) {
    onNotify?.(
      'Nếu trình duyệt trong ứng dụng không lưu được PDF, hãy mở bằng Chrome hoặc Safari.',
    );
  }
}
