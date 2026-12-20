"use strict";

/**
 * 100% Browser-Native Paint-by-Numbers Engine (Zero Node dependencies).
 *
 * Accepts raw RGB Uint8Array (W x H x 3) from a browser <canvas> and executes:
 *  1. Portrait lighting refinement + dark shadow recovery
 *  2. Automatic Skin/Portrait, Micro-Texture Suppression & High-Contrast Detail masks
 *  3. Zone-adaptive edge-preserving bilateral smoothing
 *  4. Importance-weighted CIELAB K-Means++ with ΔE deduplication & family sorting
 *  5. Convergence-guaranteed region & narrow-ribbon merging via exact O(N) Distance Transform
 *  6. Topological shared-edge dual-graph vectorization + Douglas-Peucker + Chaikin smoothing
 *  7. Pole-of-Inaccessibility label placement with large-area repetition
 *  8. Pure-JS compressed PNG encoding (via pako) for painted preview & optional pastel canvas
 */

const pako = require("pako");
const {
  rgb255ToLab,
  labToRgb255,
  rgbToHex,
  namePalettePt,
} = require("./pigmentMixer");
const { computeTilingLayout } = require("./tiling");
const { applyColorStyleToLab } = require("./colorStyles");

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// Pure-JS Compressed RGB PNG Encoder (Universal across all browsers/Workers)
// ============================================================================
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes, start, len) {
  let c = 0xffffffff;
  const end = start + len;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(typeStr, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = typeStr.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 4 + data.length), false);
  return out;
}

function encodeRgbPng(rgb, W, H) {
  // Use Sub filter (type 1) for much better compression on flat painted areas!
  const rowBytes = W * 3;
  const raw = new Uint8Array((rowBytes + 1) * H);
  for (let y = 0; y < H; y++) {
    const dstRow = y * (rowBytes + 1);
    const srcRow = y * rowBytes;
    raw[dstRow] = 1; // Filter type 1: Sub
    raw[dstRow + 1] = rgb[srcRow];
    raw[dstRow + 2] = rgb[srcRow + 1];
    raw[dstRow + 3] = rgb[srcRow + 2];
    for (let x = 3; x < rowBytes; x++) {
      raw[dstRow + 1 + x] = (rgb[srcRow + x] - rgb[srcRow + x - 3]) & 0xff;
    }
  }
  const compressed = pako.deflate(raw, { level: 6 });

  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, W, false);
  dv.setUint32(4, H, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type 2 = RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const cIHDR = makeChunk("IHDR", ihdr);
  const cIDAT = makeChunk("IDAT", compressed);
  const cIEND = makeChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(sig.length + cIHDR.length + cIDAT.length + cIEND.length);
  let off = 0;
  out.set(sig, off); off += sig.length;
  out.set(cIHDR, off); off += cIHDR.length;
  out.set(cIDAT, off); off += cIDAT.length;
  out.set(cIEND, off);
  return out;
}

// ============================================================================
// Image Processing & Adaptive Masks
// ============================================================================
function boxBlurFloat(src, W, H, radius) {
  if (radius <= 0) return Float32Array.from(src);
  const tmp = new Float32Array(W * H);
  const dst = new Float32Array(W * H);
  const inv = 1 / (2 * radius + 1);

  for (let y = 0; y < H; y++) {
    const row = y * W;
    let sum = src[row] * (radius + 1);
    for (let x = 1; x <= radius; x++) sum += src[row + Math.min(W - 1, x)];
    for (let x = 0; x < W; x++) {
      tmp[row + x] = sum * inv;
      const xOut = Math.max(0, x - radius);
      const xIn = Math.min(W - 1, x + radius + 1);
      sum += src[row + xIn] - src[row + xOut];
    }
  }
  for (let x = 0; x < W; x++) {
    let sum = tmp[x] * (radius + 1);
    for (let y = 1; y <= radius; y++) sum += tmp[Math.min(H - 1, y) * W + x];
    for (let y = 0; y < H; y++) {
      dst[y * W + x] = sum * inv;
      const yOut = Math.max(0, y - radius);
      const yIn = Math.min(H - 1, y + radius + 1);
      sum += tmp[yIn * W + x] - tmp[yOut * W + x];
    }
  }
  return dst;
}

function bilateralRgb(rgb, W, H, radius, sigmaColor) {
  const N = W * H;
  const tmp = new Float32Array(N * 3);
  const dst = new Uint8Array(N * 3);
  const inv2SigS2 = 1 / (2 * (radius * 0.65) * (radius * 0.65));
  const inv2SigC2 = 1 / (2 * sigmaColor * sigmaColor);

  const spW = new Float32Array(radius * 2 + 1);
  for (let d = -radius; d <= radius; d++) {
    spW[d + radius] = Math.exp(-d * d * inv2SigS2);
  }

  // Precomputed exp(-x) lookup table for x in [0, 12] -> ~2.5x faster with <0.0005 error
  const LUT_SIZE = 2048;
  const LUT_MAX = 12.0;
  const LUT_SCALE = (LUT_SIZE - 1) / LUT_MAX;
  const expLut = new Float32Array(LUT_SIZE);
  for (let i = 0; i < LUT_SIZE; i++) {
    expLut[i] = Math.exp(-i / LUT_SCALE);
  }
  const colorScale = inv2SigC2 * LUT_SCALE;

  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const idx = (row + x) * 3;
      const r0 = rgb[idx], g0 = rgb[idx + 1], b0 = rgb[idx + 2];
      let sr = 0, sg = 0, sb = 0, sw = 0;
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(W - 1, x + radius);
      for (let xx = x0; xx <= x1; xx++) {
        const j = (row + xx) * 3;
        const dr = rgb[j] - r0;
        const dg = rgb[j + 1] - g0;
        const db = rgb[j + 2] - b0;
        const li = ((dr * dr + dg * dg + db * db) * colorScale) | 0;
        const cw = li < LUT_SIZE ? expLut[li] : 0;
        const w = spW[xx - x + radius] * cw;
        sr += rgb[j] * w;
        sg += rgb[j + 1] * w;
        sb += rgb[j + 2] * w;
        sw += w;
      }
      const invSw = 1 / sw;
      tmp[idx] = sr * invSw;
      tmp[idx + 1] = sg * invSw;
      tmp[idx + 2] = sb * invSw;
    }
  }

  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(H - 1, y + radius);
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 3;
      const r0 = tmp[idx], g0 = tmp[idx + 1], b0 = tmp[idx + 2];
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const j = (yy * W + x) * 3;
        const dr = tmp[j] - r0;
        const dg = tmp[j + 1] - g0;
        const db = tmp[j + 2] - b0;
        const li = ((dr * dr + dg * dg + db * db) * colorScale) | 0;
        const cw = li < LUT_SIZE ? expLut[li] : 0;
        const w = spW[yy - y + radius] * cw;
        sr += tmp[j] * w;
        sg += tmp[j + 1] * w;
        sb += tmp[j + 2] * w;
        sw += w;
      }
      const invSw = 1 / sw;
      dst[idx] = clamp(Math.round(sr * invSw), 0, 255);
      dst[idx + 1] = clamp(Math.round(sg * invSw), 0, 255);
      dst[idx + 2] = clamp(Math.round(sb * invSw), 0, 255);
    }
  }
  return dst;
}

// Fast 3x3 edge-preserving majority smooth on painted label image for silky anti-aliased preview
function smoothPaintedRgb(labelMap, paletteRgb, W, H) {
  const N = W * H;
  const out = new Uint8Array(N * 3);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(H - 1, y + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(W - 1, x + 1);
      let sr = 0, sg = 0, sb = 0, sw = 0;
      const cCenter = labelMap[y * W + x];
      for (let yy = y0; yy <= y1; yy++) {
        const rOff = yy * W;
        for (let xx = x0; xx <= x1; xx++) {
          const c = labelMap[rOff + xx];
          const w = xx === x && yy === y ? 4 : c === cCenter ? 2 : 1;
          const col = paletteRgb[c];
          sr += col[0] * w;
          sg += col[1] * w;
          sb += col[2] * w;
          sw += w;
        }
      }
      const j = (y * W + x) * 3;
      out[j] = Math.round(sr / sw);
      out[j + 1] = Math.round(sg / sw);
      out[j + 2] = Math.round(sb / sw);
    }
  }
  return out;
}

function buildAdaptiveMasks(rgb, W, H, scale = 1.0) {
  const N = W * H;
  const lum = new Float32Array(N);
  const skinRaw = new Float32Array(N);

  for (let i = 0; i < N; i++) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    if (lum[i] > 38 && cb >= 74 && cb <= 129 && cr >= 133 && cr <= 178 && r > b + 10) {
      skinRaw[i] = 1.0;
    }
  }

  const rSkin1 = Math.max(3, Math.round(10 * scale));
  const rSkin2 = Math.max(5, Math.round(18 * scale));
  const skinBlur = boxBlurFloat(boxBlurFloat(skinRaw, W, H, rSkin1), W, H, rSkin2);
  const skinMask = new Uint8Array(N);
  const faceSoft = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const v = clamp((skinBlur[i] - 0.16) / 0.28, 0, 1);
    faceSoft[i] = v;
    skinMask[i] = v > 0.35 ? 1 : 0;
  }

  const grad = new Float32Array(N);
  for (let y = 1; y < H - 1; y++) {
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const gx =
        -lum[row - W + x - 1] + lum[row - W + x + 1] -
        2 * lum[row + x - 1] + 2 * lum[row + x + 1] -
        lum[row + W + x - 1] + lum[row + W + x + 1];
      const gy =
        -lum[row - W + x - 1] - 2 * lum[row - W + x] - lum[row - W + x + 1] +
        lum[row + W + x - 1] + 2 * lum[row + W + x] + lum[row + W + x + 1];
      grad[row + x] = Math.hypot(gx, gy) * 0.25;
    }
  }

  const rMacro = Math.max(4, Math.round(16 * scale));
  const rLocal = Math.max(1, Math.round(3 * scale));
  const gradMacro = boxBlurFloat(grad, W, H, rMacro);
  const gradLocal = boxBlurFloat(grad, W, H, rLocal);
  const textureSoft = new Float32Array(N);
  const detailMask = new Uint8Array(N);
  const detailSoft = new Float32Array(N);

  for (let i = 0; i < N; i++) {
    const isTex = !skinMask[i] && gradMacro[i] > 10.5 ? clamp((gradMacro[i] - 10.5) / 14, 0, 1) : 0;
    textureSoft[i] = isTex;
    const isEyeMouth = skinMask[i] && gradLocal[i] > 14;
    const isSharpFocal = isTex < 0.15 && gradMacro[i] < 13 && gradLocal[i] > 36;
    if (isEyeMouth || isSharpFocal) {
      detailMask[i] = 1;
      detailSoft[i] = 1.0;
    }
  }
  const rDet = Math.max(2, Math.round(4 * scale));
  const detailSoftBlur = boxBlurFloat(detailSoft, W, H, rDet);

  return { skinMask, faceSoft, detailMask, detailSoft: detailSoftBlur, textureSoft };
}

function exactDistanceTransform(mask, bw, bh) {
  const INF = 1e12;
  const f = new Float64Array(bw * bh);
  for (let i = 0; i < bw * bh; i++) f[i] = mask[i] ? INF : 0;

  const maxDim = Math.max(bw, bh);
  const v = new Int32Array(maxDim);
  const z = new Float64Array(maxDim + 1);
  const d1 = new Float64Array(maxDim);
  const src1 = new Float64Array(maxDim);

  function dt1d(n) {
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s;
      while (true) {
        const r = v[k];
        s = (src1[q] + q * q - (src1[r] + r * r)) / (2 * (q - r));
        if (s <= z[k]) {
          k--;
          if (k < 0) { k = 0; break; }
        } else {
          break;
        }
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const dx = q - v[k];
      d1[q] = dx * dx + src1[v[k]];
    }
  }

  const tmp = new Float64Array(bw * bh);
  for (let x = 0; x < bw; x++) {
    for (let y = 0; y < bh; y++) src1[y] = f[y * bw + x];
    dt1d(bh);
    for (let y = 0; y < bh; y++) {
      const edgeY = Math.min(y + 1, bh - y);
      tmp[y * bw + x] = Math.min(d1[y], edgeY * edgeY);
    }
  }
  const out = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    const row = y * bw;
    for (let x = 0; x < bw; x++) src1[x] = tmp[row + x];
    dt1d(bw);
    for (let x = 0; x < bw; x++) {
      const edgeX = Math.min(x + 1, bw - x);
      const d2 = Math.min(d1[x], edgeX * edgeX);
      out[row + x] = mask[row + x] ? Math.sqrt(d2) : 0;
    }
  }
  return out;
}

function sortPaletteByFamily(paletteRgb) {
  const items = paletteRgb.map((rgb, idx) => {
    const [L, a, b] = rgb255ToLab(rgb[0], rgb[1], rgb[2]);
    const chroma = Math.hypot(a, b);
    const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
    let family;
    if (L >= 72 && a < 14) family = 0;
    else if (L < 26) family = 5;
    else if (chroma >= 9 && hue >= 102 && hue <= 175) family = 3;
    else if (b < -1.5 || (chroma < 7.5 && b < 3.5)) family = 4;
    else if ((hue >= 330 || hue < 27) && chroma >= 7.5) family = 2;
    else if (hue >= 27 && hue <= 66 && L >= 36 && a >= 6.5) family = 1;
    else family = 5;
    return { rgb, family, L, idx };
  });
  items.sort((x, y) => x.family - y.family || y.L - x.L || x.idx - y.idx);
  return items.map((x) => x.rgb);
}

function computeLabImage(rgb, W, H) {
  const N = W * H;
  const labImg = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const lab = rgb255ToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
    labImg[i * 3] = lab[0];
    labImg[i * 3 + 1] = lab[1];
    labImg[i * 3 + 2] = lab[2];
  }
  return labImg;
}

function quantizeWeightedLab(rgb, skinMask, detailMask, W, H, nColors, minDe, opts = {}) {
  const N = W * H;
  const labImg = opts.labImg || computeLabImage(rgb, W, H);

  const rng = mulberry32(42);
  const maxSamples = opts.maxSamples || 26000;
  const maxIters = opts.maxIters || 26;
  const step = Math.max(1, Math.floor(Math.sqrt(N / maxSamples)));
  const sampleLab = [];
  const sampleW = [];
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      const i = y * W + x;
      let w = 1.0;
      if (detailMask[i]) w = 5.5;
      else if (skinMask[i]) w = 3.6;
      sampleLab.push([labImg[i * 3], labImg[i * 3 + 1], labImg[i * 3 + 2]]);
      sampleW.push(w);
    }
  }
  const M = sampleLab.length;

  const centers = [[...sampleLab[Math.floor(rng() * M)]]];
  const minDist2 = new Float64Array(M).fill(1e18);
  for (let c = 1; c < nColors; c++) {
    const last = centers[c - 1];
    let sumD = 0;
    for (let i = 0; i < M; i++) {
      const p = sampleLab[i];
      const d2 = (p[0] - last[0]) ** 2 + (p[1] - last[1]) ** 2 + (p[2] - last[2]) ** 2;
      if (d2 < minDist2[i]) minDist2[i] = d2;
      sumD += minDist2[i] * sampleW[i];
    }
    let r = rng() * sumD;
    let pick = M - 1;
    for (let i = 0; i < M; i++) {
      r -= minDist2[i] * sampleW[i];
      if (r <= 0) { pick = i; break; }
    }
    centers.push([...sampleLab[pick]]);
  }

  const assign = new Int32Array(M);
  for (let iter = 0; iter < maxIters; iter++) {
    let changed = 0;
    const sumL = new Float64Array(nColors);
    const sumA = new Float64Array(nColors);
    const sumB = new Float64Array(nColors);
    const sumW = new Float64Array(nColors);

    for (let i = 0; i < M; i++) {
      const p = sampleLab[i];
      let bestK = 0, bestD = 1e18;
      for (let k = 0; k < nColors; k++) {
        const ck = centers[k];
        const d2 = 1.15 * (p[0] - ck[0]) ** 2 + (p[1] - ck[1]) ** 2 + (p[2] - ck[2]) ** 2;
        if (d2 < bestD) { bestD = d2; bestK = k; }
      }
      if (assign[i] !== bestK) { assign[i] = bestK; changed++; }
      const w = sampleW[i];
      sumL[bestK] += p[0] * w;
      sumA[bestK] += p[1] * w;
      sumB[bestK] += p[2] * w;
      sumW[bestK] += w;
    }

    for (let k = 0; k < nColors; k++) {
      if (sumW[k] > 0) {
        centers[k][0] = sumL[k] / sumW[k];
        centers[k][1] = sumA[k] / sumW[k];
        centers[k][2] = sumB[k] / sumW[k];
      }
    }
    if (changed < M * 0.002) break;
  }

  for (let r = 0; r < 5; r++) {
    let bestI = -1, bestJ = -1, bestD = 1e9;
    for (let i = 0; i < nColors; i++) {
      for (let j = i + 1; j < nColors; j++) {
        const d = Math.hypot(
          centers[i][0] - centers[j][0],
          centers[i][1] - centers[j][1],
          centers[i][2] - centers[j][2]
        );
        if (d < bestD) { bestD = d; bestI = i; bestJ = j; }
      }
    }
    if (bestD >= minDe || bestI < 0) break;
    centers[bestI] = [
      0.5 * (centers[bestI][0] + centers[bestJ][0]),
      0.5 * (centers[bestI][1] + centers[bestJ][1]),
      0.5 * (centers[bestI][2] + centers[bestJ][2]),
    ];
    const sse = new Float64Array(nColors);
    for (let i = 0; i < M; i++) {
      const k = assign[i];
      if (k === bestI || k === bestJ) continue;
      const p = sampleLab[i], ck = centers[k];
      sse[k] += sampleW[i] * ((p[0] - ck[0]) ** 2 + (p[1] - ck[1]) ** 2 + (p[2] - ck[2]) ** 2);
    }
    let splitK = 0;
    for (let k = 1; k < nColors; k++) if (sse[k] > sse[splitK]) splitK = k;
    centers[bestJ] = [
      clamp(centers[splitK][0] + 6, 4, 96),
      centers[splitK][1] + 2,
      centers[splitK][2] + 2,
    ];
    centers[splitK][0] = clamp(centers[splitK][0] - 6, 4, 96);
  }

  let paletteRgb = sortPaletteByFamily(centers.map((c) => labToRgb255(c[0], c[1], c[2])));
  const paletteLab = paletteRgb.map((c) => rgb255ToLab(c[0], c[1], c[2]));

  const labelMap = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const L = labImg[i * 3], a = labImg[i * 3 + 1], b = labImg[i * 3 + 2];
    let bestK = 0, bestD = 1e18;
    for (let k = 0; k < nColors; k++) {
      const ck = paletteLab[k];
      const d2 = 1.2 * (L - ck[0]) ** 2 + (a - ck[1]) ** 2 + (b - ck[2]) ** 2;
      if (d2 < bestD) { bestD = d2; bestK = k; }
    }
    labelMap[i] = bestK;
  }

  return { labelMap, paletteRgb, paletteLab };
}

function spatialMajorityClean(labelMap, W, H, K, skinMask, detailMask, radius) {
  const out = Int32Array.from(labelMap);
  const counts = new Int32Array(K);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = y * W + x;
      if (detailMask[idx]) continue;
      const rad = skinMask[idx] ? 1 : radius;
      const y0 = Math.max(0, y - rad), y1 = Math.min(H - 1, y + rad);
      const x0 = Math.max(0, x - rad), x1 = Math.min(W - 1, x + rad);
      counts.fill(0);
      let bestC = labelMap[idx], bestCnt = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const rOff = yy * W;
        for (let xx = x0; xx <= x1; xx++) {
          const c = labelMap[rOff + xx];
          const v = ++counts[c];
          if (v > bestCnt) { bestCnt = v; bestC = c; }
        }
      }
      out[idx] = bestC;
    }
  }
  return out;
}

function cleanupNarrowStrips(labelMap, detailMask, W, H, passes) {
  const out = Int32Array.from(labelMap);
  for (let p = 0; p < passes; p++) {
    let changed = 0;
    for (let y = 1; y < H - 1; y++) {
      const row = y * W;
      for (let x = 1; x < W - 1; x++) {
        const i = row + x;
        if (detailMask[i]) continue;
        const c = out[i];
        const u = out[i - W], d = out[i + W], l = out[i - 1], r = out[i + 1];
        const same = (u === c ? 1 : 0) + (d === c ? 1 : 0) + (l === c ? 1 : 0) + (r === c ? 1 : 0);
        if (same <= 1) {
          const nbs = [u, d, l, r].filter((v) => v !== c);
          if (nbs.length) {
            let best = nbs[0], bestCnt = 0;
            for (const cand of nbs) {
              let cnt = 0;
              for (const q of nbs) if (q === cand) cnt++;
              if (cnt > bestCnt) { bestCnt = cnt; best = cand; }
            }
            out[i] = best;
            changed++;
          }
        }
      }
    }
    if (changed === 0) break;
  }
  return out;
}

function findConnectedRegions(labelMap, W, H) {
  const N = W * H;
  const ridMap = new Int32Array(N);
  const queue = new Int32Array(N);
  const regions = [];
  let nextRid = 1;

  for (let start = 0; start < N; start++) {
    if (ridMap[start] !== 0) continue;
    const c = labelMap[start];
    const rid = nextRid++;
    ridMap[start] = rid;
    let qHead = 0, qTail = 0;
    queue[qTail++] = start;

    let minX = start % W, maxX = minX;
    let minY = (start / W) | 0, maxY = minY;
    let area = 0;

    while (qHead < qTail) {
      const cur = queue[qHead++];
      area++;
      const cx = cur % W;
      const cy = (cur / W) | 0;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      if (cx > 0) { const nb = cur - 1; if (ridMap[nb] === 0 && labelMap[nb] === c) { ridMap[nb] = rid; queue[qTail++] = nb; } }
      if (cx < W - 1) { const nb = cur + 1; if (ridMap[nb] === 0 && labelMap[nb] === c) { ridMap[nb] = rid; queue[qTail++] = nb; } }
      if (cy > 0) { const nb = cur - W; if (ridMap[nb] === 0 && labelMap[nb] === c) { ridMap[nb] = rid; queue[qTail++] = nb; } }
      if (cy < H - 1) { const nb = cur + W; if (ridMap[nb] === 0 && labelMap[nb] === c) { ridMap[nb] = rid; queue[qTail++] = nb; } }
    }

    regions.push({
      rid,
      color_idx: c,
      number: c + 1,
      area_px: area,
      bbox: [minX, minY, maxX - minX + 1, maxY - minY + 1],
    });
  }
  return { ridMap, regions };
}

function mergeSmallRegions(labelMap, paletteLab, skinMask, detailMask, W, H, opts) {
  let cur = cleanupNarrowStrips(labelMap, detailMask, W, H, 2);
  const K = paletteLab.length;

  const deMat = Array.from({ length: K }, (_, i) =>
    Float64Array.from({ length: K }, (_, j) =>
      Math.hypot(
        paletteLab[i][0] - paletteLab[j][0],
        paletteLab[i][1] - paletteLab[j][1],
        paletteLab[i][2] - paletteLab[j][2]
      )
    )
  );

  const maxPasses = opts.maxPasses || 24;
  const maxDtArea = opts.maxDtArea || 34000;
  for (let pass = 0; pass < maxPasses; pass++) {
    const { ridMap, regions } = findConnectedRegions(cur, W, H);
    const toMerge = [];

    for (const reg of regions) {
      const [bx, by, bw, bh] = reg.bbox;
      let detPx = 0, facePx = 0;
      const subMask = new Uint8Array(bw * bh);
      for (let yy = 0; yy < bh; yy++) {
        const rOff = (by + yy) * W + bx;
        const sOff = yy * bw;
        for (let xx = 0; xx < bw; xx++) {
          if (ridMap[rOff + xx] === reg.rid) {
            subMask[sOff + xx] = 1;
            if (detailMask[rOff + xx]) detPx++;
            if (skinMask[rOff + xx]) facePx++;
          }
        }
      }

      const area = reg.area_px;
      const inDetail = detPx > 0 && (detPx >= 0.32 * area || area < 150);
      const inFace = facePx > 0 && (facePx >= 0.35 * area || area < 320);

      let minA, minR;
      if (inDetail) { minA = opts.minAreaDetail; minR = opts.minRadiusDetail; }
      else if (inFace) { minA = opts.minAreaFace; minR = opts.minRadiusFace; }
      else { minA = opts.minAreaBg; minR = opts.minRadiusBg; }

      if (area < minA) {
        toMerge.push({ reg, inDetail, rmax: 0 });
        continue;
      }

      if (area < maxDtArea) {
        const dt = exactDistanceTransform(subMask, bw, bh);
        let rmax = 0;
        for (let i = 0; i < dt.length; i++) if (dt[i] > rmax) rmax = dt[i];
        if (rmax < minR) toMerge.push({ reg, inDetail, rmax });
      }
    }

    if (toMerge.length === 0) break;

    const mergeSet = new Set(toMerge.map((t) => t.reg.rid));
    const adj = new Map();
    const addAdj = (a, b) => {
      let m = adj.get(a);
      if (!m) { m = new Map(); adj.set(a, m); }
      m.set(b, (m.get(b) || 0) + 1);
    };

    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const a = ridMap[row + x];
        if (x + 1 < W) {
          const b = ridMap[row + x + 1];
          if (a !== b) {
            if (mergeSet.has(a)) addAdj(a, b);
            if (mergeSet.has(b)) addAdj(b, a);
          }
        }
        if (y + 1 < H) {
          const b = ridMap[row + W + x];
          if (a !== b) {
            if (mergeSet.has(a)) addAdj(a, b);
            if (mergeSet.has(b)) addAdj(b, a);
          }
        }
      }
    }

    toMerge.sort((a, b) => a.reg.area_px - b.reg.area_px);
    const deleted = new Set();
    let mergedCount = 0;

    for (const item of toMerge) {
      const reg = item.reg;
      if (deleted.has(reg.rid)) continue;
      const nbs = adj.get(reg.rid);
      if (!nbs || nbs.size === 0) continue;

      let bestNb = null, bestScore = 1e18;
      for (const [nbRid, borderLen] of nbs.entries()) {
        if (deleted.has(nbRid)) continue;
        const nbReg = regions[nbRid - 1];
        const de = deMat[reg.color_idx][nbReg.color_idx];
        const survivingBonus = mergeSet.has(nbRid) ? 1.25 : 0.72;
        const sizeBonus = nbReg.area_px > reg.area_px ? 0.88 : 1.15;
        const score = ((de + 1.5) * survivingBonus * sizeBonus) / (1 + 0.22 * Math.log1p(borderLen));
        if (score < bestScore) { bestScore = score; bestNb = nbReg; }
      }
      if (!bestNb) continue;

      if (item.inDetail && reg.area_px >= Math.max(14, opts.minAreaDetail * 0.45) && item.rmax >= 1.75) {
        if (deMat[reg.color_idx][bestNb.color_idx] > 24.0) continue;
      }

      const [bx, by, bw, bh] = reg.bbox;
      for (let yy = 0; yy < bh; yy++) {
        const rOff = (by + yy) * W + bx;
        for (let xx = 0; xx < bw; xx++) {
          if (ridMap[rOff + xx] === reg.rid) cur[rOff + xx] = bestNb.color_idx;
        }
      }
      deleted.add(reg.rid);
      mergedCount++;
    }

    if (mergedCount === 0) break;
    if (pass === 2 || pass === 6) cur = cleanupNarrowStrips(cur, detailMask, W, H, 1);
  }
  return cur;
}

function rdpSimplify(pts, eps) {
  if (pts.length <= 2) return pts;
  const p0 = pts[0], p1 = pts[pts.length - 1];
  const vx = p1[0] - p0[0], vy = p1[1] - p0[1];
  const vlen = Math.hypot(vx, vy);
  let maxD = -1, idx = 1;
  for (let i = 1; i < pts.length - 1; i++) {
    const dx = pts[i][0] - p0[0], dy = pts[i][1] - p0[1];
    const d = vlen < 1e-9 ? Math.hypot(dx, dy) : Math.abs(dx * vy - dy * vx) / vlen;
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > eps) {
    const left = rdpSimplify(pts.slice(0, idx + 1), eps);
    const right = rdpSimplify(pts.slice(idx), eps);
    return left.slice(0, -1).concat(right);
  }
  return [p0, p1];
}

function chaikinSmooth(pts, closed, iterations) {
  let cur = pts;
  if (cur.length < 3) return cur;
  for (let it = 0; it < iterations; it++) {
    const nxt = [];
    if (closed) {
      const n = cur.length;
      for (let i = 0; i < n; i++) {
        const a = cur[i], b = cur[(i + 1) % n];
        nxt.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
        nxt.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
      }
    } else {
      nxt.push(cur[0]);
      for (let i = 0; i < cur.length - 1; i++) {
        const a = cur[i], b = cur[i + 1];
        nxt.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
        nxt.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
      }
      nxt.push(cur[cur.length - 1]);
    }
    cur = nxt;
  }
  return cur;
}

function vectorizeSharedBorders(ridMap, W, H, rdpEps, chaikinIters) {
  const stride = W + 1;
  const nodeKey = (x, y) => y * stride + x;
  const adj = new Map();
  const addEdge = (u, v) => {
    let lu = adj.get(u); if (!lu) { lu = []; adj.set(u, lu); } lu.push(v);
    let lv = adj.get(v); if (!lv) { lv = []; adj.set(v, lv); } lv.push(u);
  };

  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W - 1; x++) {
      if (ridMap[row + x] !== ridMap[row + x + 1]) {
        addEdge(nodeKey(x + 1, y), nodeKey(x + 1, y + 1));
      }
    }
  }
  for (let y = 0; y < H - 1; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      if (ridMap[row + x] !== ridMap[row + W + x]) {
        addEdge(nodeKey(x, y + 1), nodeKey(x + 1, y + 1));
      }
    }
  }

  const isBorder = (k) => {
    const x = k % stride, y = (k / stride) | 0;
    return x === 0 || x === W || y === 0 || y === H;
  };
  const toXY = (k) => [k % stride, (k / stride) | 0];
  const edgeKey = (u, v) => (u < v ? `${u}_${v}` : `${v}_${u}`);

  const junctions = new Set();
  for (const [k, nbs] of adj.entries()) {
    if (nbs.length !== 2 || isBorder(k)) junctions.add(k);
  }

  const visited = new Set();
  const rawArcs = [];

  for (const start of junctions) {
    for (const nb of adj.get(start)) {
      const ek = edgeKey(start, nb);
      if (visited.has(ek)) continue;
      visited.add(ek);
      const chain = [toXY(start), toXY(nb)];
      let prev = start, curr = nb;
      while (!junctions.has(curr)) {
        const nbs = adj.get(curr);
        const nxt = nbs[1] === prev ? nbs[0] : nbs[1];
        const ek2 = edgeKey(curr, nxt);
        if (visited.has(ek2)) break;
        visited.add(ek2);
        chain.push(toXY(nxt));
        prev = curr;
        curr = nxt;
      }
      rawArcs.push({ pts: chain, closed: false });
    }
  }

  for (const [start, nbs] of adj.entries()) {
    if (junctions.has(start)) continue;
    for (const nb of nbs) {
      const ek = edgeKey(start, nb);
      if (visited.has(ek)) continue;
      visited.add(ek);
      const loop = [toXY(start), toXY(nb)];
      let prev = start, curr = nb;
      while (curr !== start) {
        const cnbs = adj.get(curr);
        const nxt = cnbs[1] === prev ? cnbs[0] : cnbs[1];
        const ek2 = edgeKey(curr, nxt);
        if (visited.has(ek2)) break;
        visited.add(ek2);
        if (nxt !== start) loop.push(toXY(nxt));
        prev = curr;
        curr = nxt;
      }
      rawArcs.push({ pts: loop, closed: true });
    }
  }

  return rawArcs.map(({ pts, closed }) => {
    let simp;
    if (closed && pts.length >= 4) {
      const mid = (pts.length / 2) | 0;
      const s1 = rdpSimplify(pts.slice(0, mid + 1), rdpEps);
      const s2 = rdpSimplify(pts.slice(mid).concat([pts[0]]), rdpEps);
      simp = s1.slice(0, -1).concat(s2.slice(0, -1));
      if (simp.length < 3) simp = pts;
    } else {
      simp = rdpSimplify(pts, rdpEps);
    }
    return { pts: chaikinSmooth(simp, closed, chaikinIters), closed };
  });
}

function computeLabelPlacements(ridMap, regions, W, H, canvasWMm) {
  const mmPerPx = canvasWMm / W;
  const pxPerMm = 1 / mmPerPx;
  const ptToMm = 25.4 / 72;
  const maxFontPt = 8.4;
  const minFontPt = 3.6;
  const repeatAreaMm2 = 2400;
  const repeatSpacingPx = 52 * pxPerMm;
  const placements = [];

  for (const reg of regions) {
    const [bx, by, bw, bh] = reg.bbox;
    const sub = new Uint8Array(bw * bh);
    for (let yy = 0; yy < bh; yy++) {
      const rOff = (by + yy) * W + bx;
      const sOff = yy * bw;
      for (let xx = 0; xx < bw; xx++) {
        if (ridMap[rOff + xx] === reg.rid) sub[sOff + xx] = 1;
      }
    }
    const dt = exactDistanceTransform(sub, bw, bh);
    const numStr = String(reg.number);
    const rFactor = numStr.length === 1 ? 0.48 : 0.72;
    const areaMm2 = reg.area_px * mmPerPx * mmPerPx;
    const maxLabels = areaMm2 > repeatAreaMm2 * 2.5 ? 3 : areaMm2 > repeatAreaMm2 ? 2 : 1;

    for (let k = 0; k < maxLabels; k++) {
      let bestVal = 0, bestIdx = 0;
      for (let i = 0; i < dt.length; i++) {
        if (dt[i] > bestVal) { bestVal = dt[i]; bestIdx = i; }
      }
      if (k > 0 && bestVal * mmPerPx < 5.2) break;
      const mx = bestIdx % bw;
      const my = (bestIdx / bw) | 0;
      const rMm = bestVal * mmPerPx;
      const fitFs = (rMm * 0.86) / (rFactor * ptToMm);
      const fs = Math.min(maxFontPt, Math.max(fitFs < minFontPt ? Math.max(3.1, fitFs) : minFontPt, fitFs));

      placements.push({
        rid: reg.rid,
        number: reg.number,
        x: bx + mx + 0.5,
        y: by + my + 0.5,
        r_mm: Math.round(rMm * 100) / 100,
        font_pt: Math.round(fs * 100) / 100,
      });

      if (maxLabels > 1) {
        const rad2 = repeatSpacingPx * repeatSpacingPx;
        for (let yy = 0; yy < bh; yy++) {
          const dy = yy - my;
          const dy2 = dy * dy;
          if (dy2 > rad2) continue;
          const sOff = yy * bw;
          for (let xx = 0; xx < bw; xx++) {
            const dx = xx - mx;
            if (dx * dx + dy2 <= rad2) dt[sOff + xx] = 0;
          }
        }
      }
    }
  }
  return placements;
}

const PRESETS = {
  classico: {
    id: "classico",
    title_pt: "Clássico Equilibrado",
    subtitle_pt: "Equilíbrio ideal entre realismo nos rostos e áreas confortáveis de pintar",
    nColors: 20,
    bilateralPassesBg: 4,
    bilateralPassesFace: 2,
    sigmaColorBg: 34,
    sigmaColorFace: 22,
    minAreaBg: 300,
    minAreaFace: 90,
    minAreaDetail: 22,
    minRadiusBg: 5.5,
    minRadiusFace: 3.6,
    minRadiusDetail: 2.2,
    minDe: 6.0,
    vibrance: 0.04,
    rdpEps: 0.78,
  },
  detalhado: {
    id: "detalhado",
    title_pt: "Retrato Detalhado",
    subtitle_pt: "Mais nuances de pele, volume nas roupas e máximo realismo facial",
    nColors: 28,
    bilateralPassesBg: 3,
    bilateralPassesFace: 1,
    sigmaColorBg: 26,
    sigmaColorFace: 17,
    minAreaBg: 200,
    minAreaFace: 65,
    minAreaDetail: 17,
    minRadiusBg: 4.5,
    minRadiusFace: 3.0,
    minRadiusDetail: 1.9,
    minDe: 4.8,
    vibrance: 0.03,
    rdpEps: 0.70,
  },
  artistico: {
    id: "artistico",
    title_pt: "Artístico & Relaxante",
    subtitle_pt: "Cores harmonizadas e quentes, formas mais amplas e super gostoso de pintar",
    nColors: 16,
    bilateralPassesBg: 5,
    bilateralPassesFace: 3,
    sigmaColorBg: 42,
    sigmaColorFace: 28,
    minAreaBg: 430,
    minAreaFace: 125,
    minAreaDetail: 26,
    minRadiusBg: 6.6,
    minRadiusFace: 4.4,
    minRadiusDetail: 2.4,
    minDe: 7.2,
    vibrance: 0.18,
    rdpEps: 0.90,
  },
};

function computeMinDeForColors(nColors, baseMinDe) {
  return Math.min(baseMinDe, Math.max(4.4, 7.6 - nColors * 0.09));
}

function computeTiledPlacements(ridMap, regions, globalPlacements, W, H, tiling) {
  const mmPerPxX = tiling.canvasWMm / W;
  const mmPerPxY = tiling.canvasHMm / H;
  const mmPerPx = (mmPerPxX + mmPerPxY) * 0.5;
  const ptToMm = 25.4 / 72;
  const maxFontPt = 9.0;
  const minFontPt = 3.6;

  // Group global placements by region id for O(1) lookup
  const byRid = new Map();
  for (const pl of globalPlacements) {
    let arr = byRid.get(pl.rid);
    if (!arr) {
      arr = [];
      byRid.set(pl.rid, arr);
    }
    arr.push(pl);
  }

  const edgePadPx = Math.max(4, Math.round(2.5 / mmPerPx));

  return tiling.tiles.map((tile) => {
    const px0 = Math.max(0, Math.floor(tile.xMm / mmPerPxX));
    const py0 = Math.max(0, Math.floor(tile.yMm / mmPerPxY));
    const px1 = Math.min(W, Math.ceil((tile.xMm + tile.wMm) / mmPerPxX));
    const py1 = Math.min(H, Math.ceil((tile.yMm + tile.hMm) / mmPerPxY));
    const tilePl = [];

    for (const reg of regions) {
      const [bx, by, bw, bh] = reg.bbox;
      if (bx + bw <= px0 || bx >= px1 || by + bh <= py0 || by >= py1) continue;

      // 1. Reuse global placements that land comfortably inside this tile
      const globals = byRid.get(reg.rid) || [];
      let hasInside = false;
      for (const pl of globals) {
        if (
          pl.x >= px0 + edgePadPx &&
          pl.x <= px1 - edgePadPx &&
          pl.y >= py0 + edgePadPx &&
          pl.y <= py1 - edgePadPx
        ) {
          tilePl.push(pl);
          hasInside = true;
        }
      }
      if (hasInside) continue;

      // 2. Region was split across a tile seam — compute Pole of Inaccessibility on clipped piece!
      const cx0 = Math.max(bx, px0);
      const cy0 = Math.max(by, py0);
      const cx1 = Math.min(bx + bw, px1);
      const cy1 = Math.min(by + bh, py1);
      const cw = cx1 - cx0;
      const ch = cy1 - cy0;
      if (cw < 4 || ch < 4) continue;

      const sub = new Uint8Array(cw * ch);
      let countPx = 0;
      for (let yy = 0; yy < ch; yy++) {
        const rOff = (cy0 + yy) * W + cx0;
        const sOff = yy * cw;
        for (let xx = 0; xx < cw; xx++) {
          if (ridMap[rOff + xx] === reg.rid) {
            sub[sOff + xx] = 1;
            countPx++;
          }
        }
      }
      if (countPx < 16) continue;

      const dt = exactDistanceTransform(sub, cw, ch);
      let bestVal = 0;
      let bestIdx = 0;
      for (let i = 0; i < dt.length; i++) {
        if (dt[i] > bestVal) {
          bestVal = dt[i];
          bestIdx = i;
        }
      }
      const rMm = bestVal * mmPerPx;
      if (rMm < 1.55) continue; // Ignore sliver scraps at very edge

      const mx = bestIdx % cw;
      const my = (bestIdx / cw) | 0;
      const numStr = String(reg.number);
      const rFactor = numStr.length === 1 ? 0.48 : 0.72;
      const fitFs = (rMm * 0.86) / (rFactor * ptToMm);
      const fs = Math.min(
        maxFontPt,
        Math.max(fitFs < minFontPt ? Math.max(3.1, fitFs) : minFontPt, fitFs)
      );

      tilePl.push({
        rid: reg.rid,
        number: reg.number,
        x: cx0 + mx + 0.5,
        y: cy0 + my + 0.5,
        r_mm: Math.round(rMm * 100) / 100,
        font_pt: Math.round(fs * 100) / 100,
      });
    }

    return tilePl;
  });
}

function runPbnFromRgb(rawRgb, W, H, options = {}, onProgress = () => {}) {
  const preset = PRESETS[options.preset] || PRESETS.classico;
  const nColors = clamp(parseInt(options.nColors || preset.nColors, 10) || preset.nColors, 10, 32);
  const minDe = computeMinDeForColors(nColors, preset.minDe);
  const tintedCanvas = Boolean(options.tintedCanvas);
  const paperId = options.paperId === "A3" ? "A3" : "A4";

  const isLandscape = W >= H;
  let canvasWMm = Number(options.canvasWMm);
  let canvasHMm = Number(options.canvasHMm);
  if (!Number.isFinite(canvasWMm) || !Number.isFinite(canvasHMm) || canvasWMm < 100 || canvasHMm < 100) {
    // Fallback single-A3 fit if dimensions not explicitly specified
    const a3W = isLandscape ? 420 : 297;
    const a3H = isLandscape ? 297 : 420;
    const fitScale = Math.min((a3W - 44) / W, (a3H - 26) / H);
    canvasWMm = Math.round(W * fitScale * 10) / 10;
    canvasHMm = Math.round(H * fitScale * 10) / 10;
  }

  const tiling = computeTilingLayout(canvasWMm, canvasHMm, paperId);

  // Physical detail thresholds calibrated in real millimeters on Mom's physical canvas (F1-08)
  const mmPerPx = canvasWMm / W;
  const refMmPerPx = 361 / 1060; // ~0.3406 mm/px reference calibration
  const physRatio = clamp(refMmPerPx / mmPerPx, 0.72, 1.38);
  const physAreaRatio = physRatio * physRatio;
  const mergeOpts = {
    minAreaBg: Math.max(240, Math.round(preset.minAreaBg * physAreaRatio)),
    minAreaFace: Math.max(70, Math.round(preset.minAreaFace * physAreaRatio)),
    minAreaDetail: Math.max(18, Math.round(preset.minAreaDetail * physAreaRatio)),
    minRadiusBg: clamp(2.15 / mmPerPx, 4.8, 9.0),
    minRadiusFace: clamp(1.22 / mmPerPx, 2.6, 6.0),
    minRadiusDetail: clamp(0.74 / mmPerPx, 1.7, 3.8),
  };

  onProgress(10, "Ajustando iluminação…");

  const N = W * H;
  const enhanced = enhanceRgb(rawRgb, W, H, preset.vibrance);

  onProgress(24, "Suavizando texturas e preservando rostos…");

  const { skinMask, faceSoft, detailMask, detailSoft, textureSoft } = buildAdaptiveMasks(enhanced, W, H);

  let bgImg = enhanced;
  for (let p = 0; p < preset.bilateralPassesBg; p++) {
    bgImg = bilateralRgb(bgImg, W, H, 5, preset.sigmaColorBg);
  }
  const texImg = bilateralRgb(
    bilateralRgb(bgImg, W, H, 7, preset.sigmaColorBg + 14),
    W,
    H,
    7,
    preset.sigmaColorBg + 14
  );

  let faceImg = enhanced;
  for (let p = 0; p < preset.bilateralPassesFace; p++) {
    faceImg = bilateralRgb(faceImg, W, H, 4, preset.sigmaColorFace);
  }
  const detImg = bilateralRgb(enhanced, W, H, 2, 14);

  const filtered = new Uint8Array(N * 3);
  for (let i = 0; i < N; i++) {
    const fm = faceSoft[i], dm = detailSoft[i], tm = textureSoft[i];
    const j = i * 3;
    for (let ch = 0; ch < 3; ch++) {
      const bgBlend = bgImg[j + ch] * (1 - tm) + texImg[j + ch] * tm;
      const val = bgBlend * (1 - fm) + faceImg[j + ch] * fm * (1 - dm) + detImg[j + ch] * dm;
      filtered[j + ch] = clamp(Math.round(val), 0, 255);
    }
  }

  const colorStyle = options.colorStyle || "natural";
  const styleIntensity = Number.isFinite(Number(options.styleIntensity))
    ? clamp(Number(options.styleIntensity), 0, 100)
    : 80;

  onProgress(45, `Definindo paleta de ${nColors} cores…`);

  const baseLabImg = computeLabImage(filtered, W, H);
  const styledLabImg = applyColorStyleToLab(baseLabImg, colorStyle, styleIntensity);

  let { labelMap, paletteRgb, paletteLab } = quantizeWeightedLab(
    filtered,
    skinMask,
    detailMask,
    W,
    H,
    nColors,
    minDe,
    { labImg: styledLabImg }
  );

  onProgress(60, "Limpando micro-áreas para facilitar a pintura…");

  labelMap = spatialMajorityClean(labelMap, W, H, paletteRgb.length, skinMask, detailMask, 2);
  labelMap = mergeSmallRegions(labelMap, paletteLab, skinMask, detailMask, W, H, mergeOpts);

  const usedSet = new Set();
  for (let i = 0; i < N; i++) usedSet.add(labelMap[i]);
  const usedSorted = [...usedSet].sort((a, b) => a - b);
  if (usedSorted.length < paletteRgb.length) {
    const remap = new Int32Array(paletteRgb.length);
    usedSorted.forEach((oldIdx, newIdx) => {
      remap[oldIdx] = newIdx;
    });
    for (let i = 0; i < N; i++) labelMap[i] = remap[labelMap[i]];
    paletteRgb = usedSorted.map((i) => paletteRgb[i]);
  }

  onProgress(74, "Desenhando contornos e numerando áreas…");

  const { ridMap, regions } = findConnectedRegions(labelMap, W, H);
  const borderArcs = vectorizeSharedBorders(ridMap, W, H, preset.rdpEps, 2);
  const placements = computeLabelPlacements(ridMap, regions, W, H, canvasWMm);
  const tilePlacements =
    tiling.totalTiles > 1
      ? computeTiledPlacements(ridMap, regions, placements, W, H, tiling)
      : [placements];

  const counts = new Int32Array(paletteRgb.length);
  for (let i = 0; i < N; i++) counts[labelMap[i]]++;
  const regCounts = new Int32Array(paletteRgb.length);
  for (const r of regions) regCounts[r.color_idx]++;
  const uniqueNames = namePalettePt(paletteRgb);

  const colorStats = paletteRgb.map((rgb, c) => ({
    number: c + 1,
    rgb,
    hex: rgbToHex(rgb),
    name_pt: uniqueNames[c],
    area_pct: Math.round((1000 * counts[c]) / N) / 10,
    region_count: regCounts[c],
  }));

  const paintedRgb = smoothPaintedRgb(labelMap, paletteRgb, W, H);
  const paintedPng = encodeRgbPng(paintedRgb, W, H);

  let tintedPng = null;
  if (tintedCanvas) {
    const tintRgb = new Uint8Array(N * 3);
    for (let i = 0; i < N * 3; i++) tintRgb[i] = Math.round(255 * 0.88 + paintedRgb[i] * 0.12);
    tintedPng = encodeRgbPng(tintRgb, W, H);
  }

  const svgLines = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="background:#ffffff">`,
    `<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`,
    `<g fill="none" stroke="#858585" stroke-width="${(W / 1100) * 0.85}" stroke-linecap="round" stroke-linejoin="round">`,
  ];
  for (const arc of borderArcs) {
    if (arc.pts.length < 2) continue;
    let d = `M${arc.pts[0][0].toFixed(1)},${arc.pts[0][1].toFixed(1)}`;
    for (let i = 1; i < arc.pts.length; i++) d += `L${arc.pts[i][0].toFixed(1)},${arc.pts[i][1].toFixed(1)}`;
    if (arc.closed) d += "Z";
    svgLines.push(`<path d="${d}"/>`);
  }
  svgLines.push(`</g><g fill="#595959" font-family="DejaVu Sans, Arial, sans-serif" text-anchor="middle" dominant-baseline="central">`);
  const pxPerPt = (W / canvasWMm) * (25.4 / 72);
  for (const pl of placements) {
    const fsPx = (pl.font_pt * pxPerPt).toFixed(1);
    svgLines.push(`<text x="${pl.x.toFixed(1)}" y="${pl.y.toFixed(1)}" font-size="${fsPx}">${pl.number}</text>`);
  }
  svgLines.push(`</g><rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" fill="none" stroke="#777" stroke-width="1"/></svg>`);

  return {
    presetId: preset.id,
    titlePt: preset.title_pt,
    subtitlePt: preset.subtitle_pt,
    workSize: [W, H],
    isLandscape,
    canvasWMm,
    canvasHMm,
    paperId,
    tiling,
    tintedCanvas,
    paletteRgb,
    colorStats,
    regions,
    borderArcs,
    placements,
    tilePlacements,
    paintedPng,
    tintedPng,
    outlineSvg: svgLines.join(""),
  };
}

function enhanceRgb(rawRgb, W, H, vibrance) {
  const N = W * H;
  const enhanced = new Uint8Array(N * 3);
  let meanR = 0, meanG = 0, meanB = 0;
  for (let i = 0; i < N; i++) {
    meanR += rawRgb[i * 3];
    meanG += rawRgb[i * 3 + 1];
    meanB += rawRgb[i * 3 + 2];
  }
  meanR /= N; meanG /= N; meanB /= N;
  const gray = (meanR + meanG + meanB) / 3;
  const wb = 0.14;
  const sr = 1 + wb * (gray / Math.max(meanR, 1) - 1);
  const sg = 1 + wb * (gray / Math.max(meanG, 1) - 1);
  const sb = 1 + wb * (gray / Math.max(meanB, 1) - 1);

  for (let i = 0; i < N; i++) {
    const r = clamp(rawRgb[i * 3] * sr, 0, 255);
    const g = clamp(rawRgb[i * 3 + 1] * sg, 0, 255);
    const b = clamp(rawRgb[i * 3 + 2] * sb, 0, 255);
    let [L, a, bb] = rgb255ToLab(r, g, b);
    const Ln = L / 100;
    const lift = 0.22 * Math.pow(1 - Ln, 2.6) * clamp(Ln / 0.12, 0.25, 1.0);
    L = clamp((Ln + lift * 0.42) * 100, 0, 100);
    if (vibrance > 0) {
      const ch = Math.hypot(a, bb);
      const fac = 1 + vibrance * Math.exp(-ch / 45);
      a *= fac;
      bb *= fac;
    }
    const outRgb = labToRgb255(L, a, bb);
    enhanced[i * 3] = outRgb[0];
    enhanced[i * 3 + 1] = outRgb[1];
    enhanced[i * 3 + 2] = outRgb[2];
  }
  return enhanced;
}

function buildFilteredForPreset(enhanced, masks, W, H, preset, scale = 1.0) {
  const { faceSoft, detailSoft, textureSoft } = masks;
  const rBg = Math.max(2, Math.round(5 * scale));
  const rTex = Math.max(3, Math.round(7 * scale));
  const rFace = Math.max(2, Math.round(4 * scale));
  const rDet = Math.max(1, Math.round(2 * scale));

  let bgImg = enhanced;
  for (let p = 0; p < preset.bilateralPassesBg; p++) {
    bgImg = bilateralRgb(bgImg, W, H, rBg, preset.sigmaColorBg);
  }
  const texImg = bilateralRgb(
    bilateralRgb(bgImg, W, H, rTex, preset.sigmaColorBg + 14),
    W,
    H,
    rTex,
    preset.sigmaColorBg + 14
  );

  let faceImg = enhanced;
  for (let p = 0; p < preset.bilateralPassesFace; p++) {
    faceImg = bilateralRgb(faceImg, W, H, rFace, preset.sigmaColorFace);
  }
  const detImg = bilateralRgb(enhanced, W, H, rDet, 14);

  const N = W * H;
  const filtered = new Uint8Array(N * 3);
  for (let i = 0; i < N; i++) {
    const fm = faceSoft[i], dm = detailSoft[i], tm = textureSoft[i];
    const j = i * 3;
    for (let ch = 0; ch < 3; ch++) {
      const bgBlend = bgImg[j + ch] * (1 - tm) + texImg[j + ch] * tm;
      const val = bgBlend * (1 - fm) + faceImg[j + ch] * fm * (1 - dm) + detImg[j + ch] * dm;
      filtered[j + ch] = clamp(Math.round(val), 0, 255);
    }
  }
  return filtered;
}

/**
 * Create a cached fast-preview session for a given cropped/rotated photo.
 * Reuses adaptive masks & per-preset smoothed LAB images across rapid slider adjustments.
 */
function createPreviewSession(rawRgb, W, H) {
  const scale = Math.max(W, H) / 1060;
  const baseEnhanced = enhanceRgb(rawRgb, W, H, 0.04);
  const masks = buildAdaptiveMasks(baseEnhanced, W, H, scale);
  return {
    rawRgb,
    W,
    H,
    scale,
    baseEnhanced,
    masks,
    presetCache: Object.create(null),
  };
}

/**
 * Render a fast, visually accurate painted preview directly to RGBA bytes for <canvas>.
 */
function renderPreviewFromSession(session, options = {}) {
  const { W, H, scale, masks } = session;
  const preset = PRESETS[options.preset] || PRESETS.classico;
  const nColors = clamp(parseInt(options.nColors || preset.nColors, 10) || preset.nColors, 10, 32);

  let cached = session.presetCache[preset.id];
  if (!cached) {
    const enhanced =
      Math.abs(preset.vibrance - 0.04) < 0.015
        ? session.baseEnhanced
        : enhanceRgb(session.rawRgb, W, H, preset.vibrance);
    const filtered = buildFilteredForPreset(enhanced, masks, W, H, preset, scale);
    const labImg = computeLabImage(filtered, W, H);
    cached = { filtered, labImg };
    session.presetCache[preset.id] = cached;
  }

  const colorStyle = options.colorStyle || "natural";
  const styleIntensity = Number.isFinite(Number(options.styleIntensity))
    ? clamp(Number(options.styleIntensity), 0, 100)
    : 80;
  const styledLab = applyColorStyleToLab(cached.labImg, colorStyle, styleIntensity);

  const minDe = computeMinDeForColors(nColors, preset.minDe);
  let { labelMap, paletteRgb, paletteLab } = quantizeWeightedLab(
    cached.filtered,
    masks.skinMask,
    masks.detailMask,
    W,
    H,
    nColors,
    minDe,
    { labImg: styledLab, maxSamples: 11000, maxIters: 18 }
  );

  const areaScale = scale * scale;
  const scaledMergeOpts = {
    minAreaBg: Math.max(18, Math.round(preset.minAreaBg * areaScale)),
    minAreaFace: Math.max(8, Math.round(preset.minAreaFace * areaScale)),
    minAreaDetail: Math.max(4, Math.round(preset.minAreaDetail * areaScale)),
    minRadiusBg: Math.max(1.8, preset.minRadiusBg * scale),
    minRadiusFace: Math.max(1.3, preset.minRadiusFace * scale),
    minRadiusDetail: Math.max(1.0, preset.minRadiusDetail * scale),
    maxPasses: 12,
    maxDtArea: Math.max(4000, Math.round(34000 * areaScale)),
  };

  labelMap = spatialMajorityClean(
    labelMap,
    W,
    H,
    paletteRgb.length,
    masks.skinMask,
    masks.detailMask,
    1
  );
  labelMap = mergeSmallRegions(
    labelMap,
    paletteLab,
    masks.skinMask,
    masks.detailMask,
    W,
    H,
    scaledMergeOpts
  );

  const N = W * H;
  const usedSet = new Set();
  for (let i = 0; i < N; i++) usedSet.add(labelMap[i]);
  const usedSorted = [...usedSet].sort((a, b) => a - b);
  if (usedSorted.length < paletteRgb.length) {
    const remap = new Int32Array(paletteRgb.length);
    usedSorted.forEach((oldIdx, newIdx) => { remap[oldIdx] = newIdx; });
    for (let i = 0; i < N; i++) labelMap[i] = remap[labelMap[i]];
    paletteRgb = usedSorted.map((i) => paletteRgb[i]);
  }

  const paintedRgb = smoothPaintedRgb(labelMap, paletteRgb, W, H);
  const rgba = new Uint8ClampedArray(N * 4);
  for (let i = 0, j = 0; i < N; i++, j += 3) {
    const o = i * 4;
    rgba[o] = paintedRgb[j];
    rgba[o + 1] = paintedRgb[j + 1];
    rgba[o + 2] = paintedRgb[j + 2];
    rgba[o + 3] = 255;
  }

  return {
    rgba,
    width: W,
    height: H,
    presetId: preset.id,
    titlePt: preset.title_pt,
    nColors: paletteRgb.length,
    paletteHexes: paletteRgb.map(rgbToHex),
  };
}

module.exports = {
  PRESETS,
  runPbnFromRgb,
  createPreviewSession,
  renderPreviewFromSession,
};
