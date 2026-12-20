"use strict";

/**
 * Spectral Kubelka-Munk (380-730 nm, 36 bands) acrylic pigment mixing model
 * & sparse recipe solver for 8 universal artist tubes.
 */

const N_BANDS = 36;
const WAVELENGTHS = new Float64Array(N_BANDS);
for (let i = 0; i < N_BANDS; i++) WAVELENGTHS[i] = 380 + i * 10;

const CIE_X = new Float64Array([
  0.0014, 0.0042, 0.0143, 0.0435, 0.1344, 0.2839, 0.3483, 0.3362,
  0.2908, 0.1954, 0.0956, 0.0320, 0.0049, 0.0093, 0.0633, 0.1655,
  0.2904, 0.4334, 0.5945, 0.7621, 0.9163, 1.0263, 1.0622, 1.0026,
  0.8544, 0.6424, 0.4479, 0.2835, 0.1649, 0.0874, 0.0468, 0.0227,
  0.0114, 0.0058, 0.0029, 0.0014,
]);
const CIE_Y = new Float64Array([
  0.0000, 0.0001, 0.0004, 0.0012, 0.0040, 0.0116, 0.0230, 0.0380,
  0.0600, 0.0910, 0.1390, 0.2080, 0.3230, 0.5030, 0.7100, 0.8620,
  0.9540, 0.9950, 0.9950, 0.9520, 0.8700, 0.7570, 0.6310, 0.5030,
  0.3810, 0.2650, 0.1750, 0.1070, 0.0610, 0.0320, 0.0170, 0.0082,
  0.0041, 0.0021, 0.0010, 0.0005,
]);
const CIE_Z = new Float64Array([
  0.0065, 0.0201, 0.0679, 0.2074, 0.6456, 1.3856, 1.7471, 1.7721,
  1.6692, 1.2876, 0.8130, 0.4652, 0.2720, 0.1582, 0.0782, 0.0422,
  0.0203, 0.0087, 0.0039, 0.0021, 0.0017, 0.0011, 0.0008, 0.0003,
  0.0002, 0.0000, 0.0000, 0.0000, 0.0000, 0.0000, 0.0000, 0.0000,
  0.0000, 0.0000, 0.0000, 0.0000,
]);
const D65 = new Float64Array([
  49.98, 54.65, 82.75, 91.49, 93.43, 86.68, 104.86, 117.01,
  117.81, 114.86, 115.92, 108.81, 109.35, 107.80, 104.79, 107.69,
  104.41, 104.05, 100.00, 96.33, 95.79, 88.69, 90.01, 89.60,
  87.70, 83.29, 83.70, 80.03, 80.21, 82.28, 78.28, 69.72,
  71.61, 74.35, 61.60, 69.89,
]);

let Y_NORM = 0;
for (let i = 0; i < N_BANDS; i++) Y_NORM += CIE_Y[i] * D65[i];

const WX = new Float64Array(N_BANDS);
const WY = new Float64Array(N_BANDS);
const WZ = new Float64Array(N_BANDS);
let D65_WX = 0, D65_WY = 0, D65_WZ = 0;
for (let i = 0; i < N_BANDS; i++) {
  WX[i] = (CIE_X[i] * D65[i]) / Y_NORM;
  WY[i] = (CIE_Y[i] * D65[i]) / Y_NORM;
  WZ[i] = (CIE_Z[i] * D65[i]) / Y_NORM;
  D65_WX += WX[i];
  D65_WY += WY[i];
  D65_WZ += WZ[i];
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothStep(x, e0, e1) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function gauss(x, mu, sigma) {
  const d = (x - mu) / sigma;
  return Math.exp(-0.5 * d * d);
}

function srgbChToLinear(c) {
  const v = clamp(c, 0, 1);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearChToSrgb(l) {
  const v = clamp(l, 0, 1);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

function xyzToLab(x, y, z) {
  const tx = x / D65_WX;
  const ty = y / D65_WY;
  const tz = z / D65_WZ;
  const d3 = Math.pow(6 / 29, 3);
  const k = 1 / (3 * (6 / 29) * (6 / 29));
  const fx = tx > d3 ? Math.cbrt(tx) : k * tx + 4 / 29;
  const fy = ty > d3 ? Math.cbrt(ty) : k * ty + 4 / 29;
  const fz = tz > d3 ? Math.cbrt(tz) : k * tz + 4 / 29;
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function rgb255ToLab(r, g, b) {
  const lr = srgbChToLinear(r / 255);
  const lg = srgbChToLinear(g / 255);
  const lb = srgbChToLinear(b / 255);
  const x = 0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb;
  const y = 0.2126729 * lr + 0.7151522 * lg + 0.0721750 * lb;
  const z = 0.0193339 * lr + 0.1191920 * lg + 0.9503041 * lb;
  return xyzToLab(x, y, z);
}

function labToRgb255(L, a, b) {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const d = 6 / 29;
  const d2 = 3 * d * d;
  const xr = fx > d ? fx * fx * fx : (fx - 4 / 29) * d2;
  const yr = fy > d ? fy * fy * fy : (fy - 4 / 29) * d2;
  const zr = fz > d ? fz * fz * fz : (fz - 4 / 29) * d2;
  const x = xr * D65_WX;
  const y = yr * D65_WY;
  const z = zr * D65_WZ;
  const lr =  3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const lg = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
  const lb =  0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  return [
    Math.round(linearChToSrgb(lr) * 255),
    Math.round(linearChToSrgb(lg) * 255),
    Math.round(linearChToSrgb(lb) * 255),
  ];
}

function rgbToHex(rgb) {
  return (
    "#" +
    rgb
      .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function spectrumToXyz(R) {
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < N_BANDS; i++) {
    const r = clamp(R[i], 0.0005, 1.0);
    x += WX[i] * r;
    y += WY[i] * r;
    z += WZ[i] * r;
  }
  return [x, y, z];
}

function xyzToSrgb255(x, y, z) {
  const lr =  3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const lg = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
  const lb =  0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
  return [
    Math.round(linearChToSrgb(lr) * 255),
    Math.round(linearChToSrgb(lg) * 255),
    Math.round(linearChToSrgb(lb) * 255),
  ];
}

function buildPigments() {
  const defs = [
    {
      id: "white", name_pt: "Branco Titânio", short_pt: "Branco",
      name_en: "Titanium White", code: "PW6", swatch_hex: "#F4F3EE",
      S: 2.2, strength: 1.0,
      rFn: (w) => clamp(0.05 + 0.87 * smoothStep(w, 380, 420), 0.02, 0.93),
    },
    {
      id: "black", name_pt: "Preto", short_pt: "Preto",
      name_en: "Ivory/Mars Black", code: "PBk9", swatch_hex: "#161618",
      S: 0.42, strength: 1.7,
      rFn: () => 0.0055,
    },
    {
      id: "yellow", name_pt: "Amarelo Primário", short_pt: "Amarelo",
      name_en: "Primary Yellow", code: "PY74", swatch_hex: "#F2CA19",
      S: 1.15, strength: 0.9,
      rFn: (w) => clamp(0.025 + 0.86 * smoothStep(w, 485, 545), 0.02, 0.90),
    },
    {
      id: "red", name_pt: "Vermelho Primário", short_pt: "Vermelho",
      name_en: "Primary Red", code: "PR112", swatch_hex: "#C82324",
      S: 0.85, strength: 1.2,
      rFn: (w) => clamp(0.02 + 0.72 * smoothStep(w, 578, 625), 0.015, 0.78),
    },
    {
      id: "magenta", name_pt: "Magenta / Carmim", short_pt: "Magenta",
      name_en: "Quin. Magenta", code: "PR122", swatch_hex: "#A81D52",
      S: 0.65, strength: 1.35,
      rFn: (w) => clamp(0.018 + 0.13 * gauss(w, 438, 36) + 0.62 * smoothStep(w, 595, 655), 0.015, 0.74),
    },
    {
      id: "blue", name_pt: "Azul Ultramar", short_pt: "Azul Ultramar",
      name_en: "Ultramarine Blue", code: "PB29", swatch_hex: "#1B449C",
      S: 0.72, strength: 1.35,
      rFn: (w) => clamp(0.014 + 0.42 * gauss(w, 448, 42) + 0.10 * smoothStep(w, 685, 730), 0.012, 0.58),
    },
    {
      id: "ochre", name_pt: "Ocre Amarelo", short_pt: "Ocre",
      name_en: "Yellow Ochre", code: "PY43", swatch_hex: "#C88928",
      S: 1.10, strength: 0.9,
      rFn: (w) => clamp(0.032 + 0.47 * smoothStep(w, 495, 595) + 0.08 * smoothStep(w, 595, 700), 0.02, 0.62),
    },
    {
      id: "umber", name_pt: "Sombra Queimada", short_pt: "Marrom (Sombra Q.)",
      name_en: "Burnt Umber", code: "PBr7", swatch_hex: "#423022",
      S: 0.72, strength: 1.15,
      rFn: (w) => clamp(0.011 + 0.042 * smoothStep(w, 495, 600) + 0.032 * smoothStep(w, 600, 690), 0.01, 0.12),
    },
  ];

  return defs.map((d) => {
    const R = new Float64Array(N_BANDS);
    const K = new Float64Array(N_BANDS);
    const S = new Float64Array(N_BANDS);
    const sEff = d.S * d.strength;
    for (let i = 0; i < N_BANDS; i++) {
      const r = d.rFn(WAVELENGTHS[i]);
      R[i] = r;
      S[i] = sEff;
      K[i] = (((1 - r) * (1 - r)) / (2 * r)) * sEff;
    }
    const xyz = spectrumToXyz(R);
    const simRgb = xyzToSrgb255(xyz[0], xyz[1], xyz[2]);
    return {
      id: d.id,
      name_pt: d.name_pt,
      short_pt: d.short_pt,
      name_en: d.name_en,
      code: d.code,
      swatch_hex: d.swatch_hex,
      R, K, S,
      sim_rgb: simRgb,
      sim_hex: rgbToHex(simRgb),
    };
  });
}

const PIGMENTS = buildPigments();
const N_PIGS = PIGMENTS.length;
const ID_TO_IDX = Object.fromEntries(PIGMENTS.map((p, i) => [p.id, i]));
const ID_TO_PIG = Object.fromEntries(PIGMENTS.map((p) => [p.id, p]));

const _tmpR = new Float64Array(N_BANDS);

function mixSubsetLabRgb(indices, weights) {
  let wSum = 0;
  for (let j = 0; j < weights.length; j++) wSum += weights[j];
  if (wSum <= 1e-12) return { lab: [95, 0, 0], rgb: [244, 243, 238] };
  const invSum = 1 / wSum;
  let x = 0, y = 0, z = 0;
  for (let b = 0; b < N_BANDS; b++) {
    let kb = 0, sb = 0;
    for (let j = 0; j < indices.length; j++) {
      const w = weights[j] * invSum;
      const p = PIGMENTS[indices[j]];
      kb += w * p.K[b];
      sb += w * p.S[b];
    }
    const ks = kb / (sb > 1e-9 ? sb : 1e-9);
    const rRaw = 1 + ks - Math.sqrt(ks * ks + 2 * ks);
    const r = clamp(0.0025 + 0.9975 * rRaw, 0.002, 0.96);
    _tmpR[b] = r;
    x += WX[b] * r;
    y += WY[b] * r;
    z += WZ[b] * r;
  }
  return { lab: xyzToLab(x, y, z), rgb: xyzToSrgb255(x, y, z) };
}

function mixFullLabRgb(wAll) {
  const idxs = [];
  const ws = [];
  for (let i = 0; i < N_PIGS; i++) {
    if (wAll[i] > 1e-9) {
      idxs.push(i);
      ws.push(wAll[i]);
    }
  }
  return mixSubsetLabRgb(idxs, ws);
}

/**
 * Fast Nelder-Mead simplex optimization in log-weight space for k pigments (k = 2..4).
 */
function fitSubset(indices, targetLab) {
  const k = indices.length;
  if (k === 1) {
    const w = new Float64Array(N_PIGS);
    w[indices[0]] = 1.0;
    const { lab, rgb } = mixSubsetLabRgb(indices, [1.0]);
    const de = Math.hypot(lab[0] - targetLab[0], lab[1] - targetLab[1], lab[2] - targetLab[2]);
    return { de, w, rgb };
  }

  const dim = k - 1; // fix u[0] = 0 so softmax is uniquely parameterized
  const cBuf = new Float64Array(k);

  function evalLoss(u) {
    let maxU = 0;
    for (let i = 0; i < dim; i++) if (u[i] > maxU) maxU = u[i];
    cBuf[0] = Math.exp(-maxU);
    let sum = cBuf[0];
    for (let i = 0; i < dim; i++) {
      cBuf[i + 1] = Math.exp(u[i] - maxU);
      sum += cBuf[i + 1];
    }
    for (let i = 0; i < k; i++) cBuf[i] /= sum;
    const { lab } = mixSubsetLabRgb(indices, cBuf);
    const dL = lab[0] - targetLab[0];
    const da = lab[1] - targetLab[1];
    const db = lab[2] - targetLab[2];
    return 1.35 * dL * dL + da * da + db * db;
  }

  // Initial simplex
  const simplex = [];
  const v0 = new Float64Array(dim);
  simplex.push({ x: v0, f: evalLoss(v0) });
  for (let i = 0; i < dim; i++) {
    const vi = new Float64Array(dim);
    vi[i] = 1.4;
    simplex.push({ x: vi, f: evalLoss(vi) });
  }

  const maxIter = k <= 3 ? 65 : 95;
  const centroid = new Float64Array(dim);
  const xr = new Float64Array(dim);
  const xe = new Float64Array(dim);
  const xc = new Float64Array(dim);

  for (let iter = 0; iter < maxIter; iter++) {
    simplex.sort((a, b) => a.f - b.f);
    if (simplex[dim].f - simplex[0].f < 1e-4) break;

    centroid.fill(0);
    for (let i = 0; i < dim; i++) {
      for (let d = 0; d < dim; d++) centroid[d] += simplex[i].x[d];
    }
    for (let d = 0; d < dim; d++) centroid[d] /= dim;

    const worst = simplex[dim];
    for (let d = 0; d < dim; d++) xr[d] = centroid[d] + (centroid[d] - worst.x[d]);
    const fr = evalLoss(xr);

    if (fr < simplex[0].f) {
      for (let d = 0; d < dim; d++) xe[d] = centroid[d] + 2 * (xr[d] - centroid[d]);
      const fe = evalLoss(xe);
      if (fe < fr) {
        worst.x = Float64Array.from(xe);
        worst.f = fe;
      } else {
        worst.x = Float64Array.from(xr);
        worst.f = fr;
      }
    } else if (fr < simplex[dim - 1].f) {
      worst.x = Float64Array.from(xr);
      worst.f = fr;
    } else {
      for (let d = 0; d < dim; d++) xc[d] = centroid[d] + 0.5 * (worst.x[d] - centroid[d]);
      const fc = evalLoss(xc);
      if (fc < worst.f) {
        worst.x = Float64Array.from(xc);
        worst.f = fc;
      } else {
        // Shrink toward best
        const best = simplex[0].x;
        for (let i = 1; i <= dim; i++) {
          for (let d = 0; d < dim; d++) {
            simplex[i].x[d] = best[d] + 0.5 * (simplex[i].x[d] - best[d]);
          }
          simplex[i].f = evalLoss(simplex[i].x);
        }
      }
    }
  }

  simplex.sort((a, b) => a.f - b.f);
  const bestU = simplex[0].x;
  let maxU = 0;
  for (let i = 0; i < dim; i++) if (bestU[i] > maxU) maxU = bestU[i];
  cBuf[0] = Math.exp(-maxU);
  let sum = cBuf[0];
  for (let i = 0; i < dim; i++) {
    cBuf[i + 1] = Math.exp(bestU[i] - maxU);
    sum += cBuf[i + 1];
  }
  const w = new Float64Array(N_PIGS);
  for (let i = 0; i < k; i++) w[indices[i]] = cBuf[i] / sum;
  const { lab, rgb } = mixSubsetLabRgb(indices, cBuf);
  const de = Math.hypot(lab[0] - targetLab[0], lab[1] - targetLab[1], lab[2] - targetLab[2]);
  return { de, w, rgb };
}

function gcd(a, b) {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) { const t = b; b = a % b; a = t; }
  return a || 1;
}

function partLabelPt(part) {
  if (part <= 0.08) return "1 gotinha";
  if (part <= 0.15) return "1 ponta de pincel";
  if (part <= 0.30) return "1 toque";
  if (Math.abs(part - 0.5) < 0.06) return "½ parte";
  const n = Math.round(part);
  return n === 1 ? "1 parte" : `${n} partes`;
}

function formatPartsRatio(weightsArr, targetLab) {
  const items = [];
  let tot = 0;
  for (let i = 0; i < N_PIGS; i++) {
    if (weightsArr[i] >= 0.003) {
      items.push({ id: PIGMENTS[i].id, idx: i, frac: weightsArr[i] });
      tot += weightsArr[i];
    }
  }
  items.sort((a, b) => b.frac - a.frac);
  if (!items.length) return [{ id: "white", part: 1, pct: 100 }];
  for (const it of items) it.frac /= tot;

  if (items.length === 1 || items[0].frac >= 0.994) {
    return [{ id: items[0].id, part: 1.0, pct: 100 }];
  }

  let bestScore = 1e9;
  let bestParts = null;
  const scales = [4, 5, 6, 8, 10, 12, 15, 18, 24];
  const wTest = new Float64Array(N_PIGS);

  for (const scale of scales) {
    const rounded = items.map((it) => {
      const val = it.frac * scale;
      if (val < 0.08) return 0.06;
      if (val < 0.19) return 0.12;
      if (val < 0.38) return 0.25;
      if (val < 0.75) return 0.5;
      return Math.round(val);
    });
    wTest.fill(0);
    for (let i = 0; i < items.length; i++) wTest[items[i].idx] = rounded[i];
    const { lab } = mixFullLabRgb(wTest);
    const de = Math.hypot(lab[0] - targetLab[0], lab[1] - targetLab[1], lab[2] - targetLab[2]);
    const score = de + 0.015 * scale;
    if (score < bestScore) {
      bestScore = score;
      bestParts = rounded;
    }
  }

  if (bestParts.every((p) => Math.abs(p - Math.round(p)) < 1e-6 && p >= 1)) {
    const ints = bestParts.map((p) => Math.round(p));
    let g = ints[0];
    for (let i = 1; i < ints.length; i++) g = gcd(g, ints[i]);
    if (g > 1) bestParts = ints.map((v) => v / g);
  }

  const rSum = bestParts.reduce((a, b) => a + b, 0);
  const pcts = bestParts.map((p) => Math.max(1, Math.round((100 * p) / rSum)));
  const diff = 100 - pcts.reduce((a, b) => a + b, 0);
  if (diff !== 0) pcts[0] = Math.max(1, pcts[0] + diff);

  return items.map((it, i) => ({ id: it.id, part: bestParts[i], pct: pcts[i] }));
}

// Prebuild practical artist candidate pigment subsets (1, 2, 3, and key 4-pigment sets)
const BASE_CANDIDATES = (() => {
  const seen = new Set();
  const list = [];
  const add = (arr) => {
    const s = [...new Set(arr)].sort((a, b) => a - b);
    const key = s.join(",");
    if (!seen.has(key)) {
      seen.add(key);
      list.push(s);
    }
  };
  for (let i = 0; i < N_PIGS; i++) add([i]);
  for (let i = 0; i < N_PIGS; i++) {
    for (let j = i + 1; j < N_PIGS; j++) add([i, j]);
  }
  const triples = [
    [0, 1, 6], [0, 1, 7], [0, 1, 5], [0, 5, 7], [0, 6, 7],
    [0, 3, 6], [0, 4, 6], [0, 3, 7], [0, 4, 7], [0, 3, 5],
    [0, 4, 5], [0, 2, 3], [0, 2, 5], [0, 2, 7], [0, 2, 4],
    [1, 6, 7], [1, 3, 7], [1, 5, 7], [1, 2, 5], [3, 6, 7],
    [4, 6, 7], [3, 5, 6], [4, 5, 6], [2, 3, 5], [2, 4, 5],
    [2, 5, 7], [0, 1, 3], [0, 1, 4], [0, 1, 2], [2, 3, 7],
  ];
  for (const t of triples) add(t);
  const quads = [
    [0, 1, 3, 6], [0, 1, 4, 6], [0, 3, 6, 7], [0, 4, 6, 7],
    [0, 3, 5, 6], [0, 4, 5, 6], [0, 1, 5, 7], [0, 2, 4, 5],
    [0, 2, 3, 5], [0, 1, 2, 5], [0, 2, 5, 7], [1, 3, 5, 7],
  ];
  for (const q of quads) add(q);
  return list;
})();

const COMPLEXITY_PENALTY = { 1: 0.0, 2: 0.3, 3: 0.75, 4: 1.85 };

function solvePaintRecipe(targetRgb, forbiddenFormulas) {
  const forbidden = forbiddenFormulas || new Set();
  const targetLab = rgb255ToLab(targetRgb[0], targetRgb[1], targetRgb[2]);

  const scored = [];
  for (const subset of BASE_CANDIDATES) {
    const { de, w } = fitSubset(subset, targetLab);
    let active = 0;
    for (let i = 0; i < N_PIGS; i++) if (w[i] >= 0.004) active++;
    const obj = de + (COMPLEXITY_PENALTY[active] ?? 3.0);
    scored.push({ obj, de, w });
  }
  scored.sort((a, b) => a.obj - b.obj);

  let chosen = null;
  const limit = Math.min(24, scored.length);
  const wRound = new Float64Array(N_PIGS);

  for (let idx = 0; idx < limit; idx++) {
    const { w } = scored[idx];
    const partsList = formatPartsRatio(w, targetLab);
    const recipeText =
      partsList.length === 1
        ? `${ID_TO_PIG[partsList[0].id].name_pt} puro`
        : partsList
            .map((it) => `${partLabelPt(it.part)} ${ID_TO_PIG[it.id].short_pt}`)
            .join(" + ");

    if (!forbidden.has(recipeText) || !chosen) {
      wRound.fill(0);
      for (const it of partsList) wRound[ID_TO_IDX[it.id]] = it.part;
      const { lab, rgb } = mixFullLabRgb(wRound);
      const deFinal = Math.hypot(
        lab[0] - targetLab[0],
        lab[1] - targetLab[1],
        lab[2] - targetLab[2]
      );
      const pack = { partsList, recipeText, rgbSim: rgb, deFinal };
      if (!forbidden.has(recipeText)) {
        chosen = pack;
        break;
      }
      if (!chosen) chosen = pack;
    }
  }

  const ingredients = chosen.partsList.map((it) => {
    const p = ID_TO_PIG[it.id];
    return {
      id: it.id,
      name_pt: p.name_pt,
      short_pt: p.short_pt,
      code: p.code,
      swatch_hex: p.swatch_hex,
      parts: it.part,
      parts_label: partLabelPt(it.part),
      pct: it.pct,
    };
  });

  const baseIng = ingredients[0];
  let tipPt;
  if (ingredients.length === 1) {
    tipPt = `Use ${baseIng.name_pt} direto do tubo.`;
  } else if (baseIng.id === "white") {
    tipPt = "Comece pelo Branco e incorpore os demais tons aos poucos.";
  } else if (ingredients.slice(1).some((x) => x.id === "black")) {
    tipPt = "Adicione o Preto por último, em gotinhas (escurece rápido!).";
  } else if (ingredients.slice(1).some((x) => x.id === "blue")) {
    tipPt = "Misture a base quente primeiro e esfrie com o Azul aos poucos.";
  } else {
    tipPt = `Comece pelo ${baseIng.short_pt} e ajuste gradualmente.`;
  }

  return {
    target_rgb: targetRgb.map((v) => Math.round(v)),
    target_hex: rgbToHex(targetRgb),
    simulated_rgb: chosen.rgbSim,
    simulated_hex: rgbToHex(chosen.rgbSim),
    delta_e: Math.round(chosen.deFinal * 100) / 100,
    ingredients,
    recipe_text: chosen.recipeText,
    tip_pt: tipPt,
  };
}

function solvePaletteRecipes(colorStats) {
  const used = new Set();
  return colorStats.map((cs) => {
    const rec = solvePaintRecipe(cs.rgb, used);
    used.add(rec.recipe_text);
    return {
      ...rec,
      number: cs.number,
      name_pt: cs.name_pt,
      area_pct: cs.area_pct,
      region_count: cs.region_count,
    };
  });
}

function nameColorPt(rgb) {
  const [L, a, b] = rgb255ToLab(rgb[0], rgb[1], rgb[2]);
  const chroma = Math.hypot(a, b);
  const hue = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;

  if (L < 10.5) return "Preto Profundo";
  if (L < 18.0) return a > 2.2 || b > 3.2 ? "Café Espresso" : "Carvão Profundo";
  if (L < 26.5) {
    if (chroma < 7) return "Cinza Chumbo";
    if (hue >= 100 && hue <= 185) return "Verde Musgo Escuro";
    if (hue > 185 && hue <= 290) return "Azul Marinho";
    return a > 4 || b > 6 ? "Marrom Café" : "Castanho Sombra";
  }
  if (L < 32.0) {
    if (chroma < 7) return "Cinza Chumbo";
    if (hue >= 95 && hue <= 185) return "Verde Floresta";
    if (hue > 185 && hue <= 290) return "Azul Petróleo";
    return hue < 75 ? "Marrom Escuro" : "Castanho Sombra";
  }

  if (L >= 82) {
    if (chroma < 6) return "Branco Suave";
    if (hue >= 55 && hue <= 105) return "Creme Marfim";
    if (hue >= 170 && hue <= 265) return "Azul Gelo";
    return "Pêssego Claríssimo";
  }
  if (L >= 72) {
    if (chroma < 7) return "Cinza Claro";
    if (a >= 9 && hue < 65) return "Pele Iluminada";
    if (hue >= 100 && hue <= 175) return "Verde Menta Suave";
    if (hue > 175 && hue <= 275) return "Azul Céu Claro";
    return b >= 11 ? "Creme Baunilha" : "Bege Claro";
  }

  // Greens (for landscapes/plants!)
  if (chroma >= 9 && hue >= 102 && hue <= 175) {
    if (L >= 55) return hue < 135 ? "Verde Oliva Claro" : "Verde Sálvia";
    return hue < 135 ? "Verde Oliva" : "Verde Folha";
  }
  // Blues & Teals
  if (b < -1.5 || (chroma >= 9 && hue > 175 && hue <= 285)) {
    if (chroma < 12) return L >= 54 ? "Azul Névoa" : "Azul Ardósia";
    if (hue < 220) return L >= 55 ? "Turquesa Suave" : "Azul Petróleo";
    return L >= 55 ? "Azul Celeste" : "Azul Cobalto";
  }
  // Violet / Purple
  if (chroma >= 10 && hue > 285 && hue < 330) {
    return L >= 55 ? "Lavanda Suave" : "Violeta Profundo";
  }
  // Neutrals
  if (chroma < 8.5) {
    if (L >= 56) return "Cinza Pérola";
    if (L >= 44) return b < 2.5 ? "Cinza Ardósia" : "Cinza Quente";
    return b < 3 ? "Grafite Suave" : "Taupe Escuro";
  }
  // Rose / Mauve / Coral
  if (hue >= 330 || hue < 32) {
    if (L >= 60) return "Rosa Pêssego";
    if (L >= 48) return a > 17 ? "Pele Rosada" : "Rosa Antigo";
    if (L >= 36) return a < 18 ? "Malva Suave" : "Coral Terracota";
    return "Vinho Castanho";
  }
  // Warm skin / peach / terracotta
  if (hue >= 32 && hue < 56) {
    if (L >= 64) return "Pele Pêssego";
    if (L >= 56) return hue >= 45 ? "Pele Dourada" : "Pele Natural";
    if (L >= 47) return a >= 13 ? "Pele Quente" : "Camurça Rosada";
    if (L >= 38) return a >= 13 ? "Terracota Suave" : "Castanho Avelã";
    return a >= 11 ? "Sombra de Pele" : "Marrom Chocolate";
  }
  // Yellow / Ochre / Beige / Caramel
  if (hue >= 56 && hue <= 105) {
    if (chroma >= 36 && L >= 65) return "Amarelo Solar";
    if (L >= 63) return "Bege Areia";
    if (L >= 52) return chroma >= 22 ? "Ocre Claro" : "Camurça Quente";
    if (L >= 40) return chroma >= 25 ? "Ocre Dourado" : "Taupe Acolhedor";
    return chroma >= 18 ? "Marrom Caramelo" : "Castanho Terra";
  }
  return "Tom Neutro";
}

function namePalettePt(paletteRgb) {
  const raw = paletteRgb.map((rgb) => nameColorPt(rgb));
  const labs = paletteRgb.map((rgb) => rgb255ToLab(rgb[0], rgb[1], rgb[2]));
  const femPrefixes = ["Pele", "Sombra", "Terracota", "Camurça", "Areia", "Malva", "Lavanda"];

  const groups = new Map();
  raw.forEach((nm, idx) => {
    if (!groups.has(nm)) groups.set(nm, []);
    groups.get(nm).push(idx);
  });

  const out = [...raw];
  for (const [nm, idxs] of groups.entries()) {
    if (idxs.length <= 1) continue;
    const sorted = [...idxs].sort((a, b) => labs[b][0] - labs[a][0]);
    const isFem = femPrefixes.some((p) => nm.startsWith(p));

    let quals;
    if (sorted.length === 2) {
      if (labs[sorted[0]][0] - labs[sorted[1]][0] > 5) {
        quals = isFem ? ["Clara", "Escura"] : ["Claro", "Escuro"];
      } else {
        quals = isFem ? ["Suave", "Intensa"] : ["Suave", "Intenso"];
      }
    } else if (sorted.length === 3) {
      quals = isFem ? ["Clara", "Média", "Escura"] : ["Claro", "Médio", "Escuro"];
    } else {
      quals = isFem
        ? ["Claríssima", "Clara", "Média", "Escura", "Profunda", "Intensa"]
        : ["Claríssimo", "Claro", "Médio", "Escuro", "Profundo", "Intenso"];
    }

    let base = nm;
    for (const suf of [
      " Claro", " Clara", " Escuro", " Escura", " Médio", " Média",
      " Suave", " Quente", " Profundo", " Profunda",
    ]) {
      if (base.endsWith(suf)) {
        base = base.slice(0, -suf.length);
        break;
      }
    }

    sorted.forEach((idx, k) => {
      const q = quals[Math.min(k, quals.length - 1)];
      let cand = `${base} ${q}`;
      if (out.includes(cand) && out[idx] !== cand) cand = `${base} ${q} ${k + 1}`;
      out[idx] = cand;
    });
  }
  return out;
}

module.exports = {
  PIGMENTS,
  rgb255ToLab,
  labToRgb255,
  rgbToHex,
  solvePaintRecipe,
  solvePaletteRecipes,
  namePalettePt,
};
