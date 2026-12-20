"use strict";

/**
 * Luminance-Preserving Artistic & Surreal Color Styles Engine (CIELAB).
 *
 * Core painting principle: "Value does all the work; Color gets all the credit."
 * By preserving or sculpting perceptual lightness (L*) while transforming chromatic
 * channels (a*, b*), portraits keep 100% facial likeness and expression even under
 * bold Golden, Fauvist, Pop Art, Blue Period, or Tropical palettes.
 */

const { rgb255ToLab, labToRgb255 } = require("./pigmentMixer");

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hexToLab(hex) {
  const h = hex.replace("#", "");
  return rgb255ToLab(
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16)
  );
}

function buildLabRamp(stops) {
  return stops.map(([pos, hex]) => ({ pos, lab: hexToLab(hex) }));
}

function sampleLabRamp(ramp, t) {
  const x = clamp(t, 0, 1);
  if (x <= ramp[0].pos) return ramp[0].lab;
  const last = ramp[ramp.length - 1];
  if (x >= last.pos) return last.lab;
  for (let i = 0; i < ramp.length - 1; i++) {
    const s0 = ramp[i];
    const s1 = ramp[i + 1];
    if (x >= s0.pos && x <= s1.pos) {
      const f = (x - s0.pos) / Math.max(1e-6, s1.pos - s0.pos);
      return [
        lerp(s0.lab[0], s1.lab[0], f),
        lerp(s0.lab[1], s1.lab[1], f),
        lerp(s0.lab[2], s1.lab[2], f),
      ];
    }
  }
  return last.lab;
}

// Curated Fine-Art Ramps (ordered strictly by perceptual luminance)
const RAMP_DOURADO = buildLabRamp([
  [0.0, "#241912"],
  [0.24, "#7A4312"],
  [0.52, "#C98B14"],
  [0.78, "#F0C42E"],
  [1.0, "#FBF2BA"],
]);

const RAMP_AZUL = buildLabRamp([
  [0.0, "#121A33"],
  [0.25, "#1E3E7A"],
  [0.52, "#457AB2"],
  [0.78, "#93BEDD"],
  [1.0, "#EDF2F7"],
]);

const RAMP_FAUV_WARM = buildLabRamp([
  [0.0, "#23174E"],
  [0.28, "#8F226A"],
  [0.54, "#E24D3B"],
  [0.78, "#F5A832"],
  [1.0, "#FCF0A8"],
]);

const RAMP_FAUV_COOL = buildLabRamp([
  [0.0, "#191C4A"],
  [0.30, "#1E5296"],
  [0.56, "#24999A"],
  [0.80, "#8AD17B"],
  [1.0, "#F6F0B8"],
]);

const RAMP_POP_WARM = buildLabRamp([
  [0.0, "#191233"],
  [0.28, "#A61A70"],
  [0.54, "#F03E7E"],
  [0.78, "#F7B32B"],
  [1.0, "#FFF4B3"],
]);

const RAMP_POP_COOL = buildLabRamp([
  [0.0, "#161438"],
  [0.28, "#2545B8"],
  [0.55, "#17A5B8"],
  [0.80, "#5CD48C"],
  [1.0, "#F7F3B5"],
]);

const RAMP_TROPICAL_WARM = buildLabRamp([
  [0.0, "#261B1A"],
  [0.28, "#8D3528"],
  [0.54, "#DF6B3B"],
  [0.78, "#F4B44C"],
  [1.0, "#FBF0C4"],
]);

const RAMP_TROPICAL_COOL = buildLabRamp([
  [0.0, "#132926"],
  [0.28, "#1A5F52"],
  [0.55, "#269984"],
  [0.80, "#8AC97C"],
  [1.0, "#F5EFC4"],
]);

const COLOR_STYLES = [
  { id: "natural", label_pt: "Natural", swatch: "#D4A383", defaultIntensity: 0 },
  { id: "vivo", label_pt: "Mais vivo", swatch: "#E87A3E", defaultIntensity: 80 },
  { id: "dourado", label_pt: "Dourado", swatch: "#EAB424", defaultIntensity: 80 },
  { id: "fauvista", label_pt: "Fauvista", swatch: "#DA3D68", defaultIntensity: 80 },
  { id: "popart", label_pt: "Pop Art", swatch: "#E82D86", defaultIntensity: 85 },
  { id: "azul", label_pt: "Azul noturno", swatch: "#3568A6", defaultIntensity: 80 },
  { id: "tropical", label_pt: "Tropical", swatch: "#22977F", defaultIntensity: 80 },
];

/**
 * Transform a CIELAB Float32Array (N * 3) according to styleId and intensity (0..100).
 * Returns a new Float32Array (or the original reference for "natural" / intensity <= 0).
 */
function applyColorStyleToLab(labImg, styleId, intensityPct = 80) {
  if (!styleId || styleId === "natural" || intensityPct <= 0) {
    return labImg;
  }

  const amt = clamp(intensityPct / 100, 0, 1);
  const N = labImg.length / 3;
  const out = new Float32Array(labImg.length);

  // Measure gentle 5th–95th luminance span so tonal ramps adapt to any photo exposure
  let minL = 100;
  let maxL = 0;
  const stride = Math.max(1, Math.floor(N / 4000));
  const samples = [];
  for (let i = 0; i < N; i += stride) samples.push(labImg[i * 3]);
  samples.sort((x, y) => x - y);
  minL = samples[Math.floor(samples.length * 0.04)] ?? 8;
  maxL = samples[Math.floor(samples.length * 0.96)] ?? 92;
  const spanL = Math.max(25, maxL - minL);

  for (let i = 0; i < N; i++) {
    const j = i * 3;
    const L0 = labImg[j];
    const a0 = labImg[j + 1];
    const b0 = labImg[j + 2];
    const tNorm = clamp((L0 - minL) / spanL, 0, 1);
    // Warmth indicator of original pixel (faces/wood/warm tones > 0; blue/gray/bg < 0)
    const warmth = smoothstep(-4, 14, a0 + 0.45 * b0);

    let L1 = L0;
    let a1 = a0;
    let b1 = b0;

    if (styleId === "vivo") {
      const C0 = Math.hypot(a0, b0);
      const boost = 1.48 + 0.62 * Math.exp(-C0 / 28);
      L1 = clamp(50 + (L0 - 50) * 1.07, 4, 97);
      if (C0 > 0.5) {
        const C1 = Math.min(82, C0 * boost + 4);
        const s = C1 / C0;
        a1 = a0 * s;
        b1 = b0 * s;
      }
      // Impressionist warm-light / cool-shadow split
      const hi = smoothstep(54, 88, L0);
      const sh = 1 - smoothstep(10, 40, L0);
      a1 += hi * 4.5 - sh * 2.5;
      b1 += hi * 9.5 - sh * 10.5;
    } else if (styleId === "dourado") {
      const rLab = sampleLabRamp(RAMP_DOURADO, tNorm);
      L1 = clamp(lerp(L0, rLab[0], 0.22) + 1.5, 5, 97);
      a1 = rLab[1] * 0.84 + a0 * 0.16;
      b1 = rLab[2] * 0.86 + b0 * 0.14;
    } else if (styleId === "azul") {
      const rLab = sampleLabRamp(RAMP_AZUL, tNorm);
      L1 = clamp(lerp(L0, rLab[0], 0.20), 4, 97);
      a1 = rLab[1] * 0.86 + a0 * 0.14;
      b1 = rLab[2] * 0.86 + b0 * 0.14;
    } else if (styleId === "fauvista") {
      const rw = sampleLabRamp(RAMP_FAUV_WARM, tNorm);
      const rc = sampleLabRamp(RAMP_FAUV_COOL, tNorm);
      const rL = lerp(rc[0], rw[0], warmth);
      const ra = lerp(rc[1], rw[1], warmth);
      const rb = lerp(rc[2], rw[2], warmth);
      L1 = clamp(lerp(50 + (L0 - 50) * 1.10, rL, 0.22), 5, 97);
      a1 = ra * 0.85 + a0 * 0.35;
      b1 = rb * 0.85 + b0 * 0.35;
    } else if (styleId === "popart") {
      // Bold silkscreen S-curve contrast + warm/cool complementary separation
      const tPop = smoothstep(0.06, 0.94, tNorm);
      const rw = sampleLabRamp(RAMP_POP_WARM, tPop);
      const rc = sampleLabRamp(RAMP_POP_COOL, tPop);
      const warmPop = smoothstep(-2, 10, a0 + 0.35 * b0);
      const rL = lerp(rc[0], rw[0], warmPop);
      const ra = lerp(rc[1], rw[1], warmPop);
      const rb = lerp(rc[2], rw[2], warmPop);
      L1 = clamp(lerp(L0, rL, 0.42), 5, 97);
      a1 = ra;
      b1 = rb;
    } else if (styleId === "tropical") {
      const rw = sampleLabRamp(RAMP_TROPICAL_WARM, tNorm);
      const rc = sampleLabRamp(RAMP_TROPICAL_COOL, tNorm);
      const rL = lerp(rc[0], rw[0], warmth);
      const ra = lerp(rc[1], rw[1], warmth);
      const rb = lerp(rc[2], rw[2], warmth);
      L1 = clamp(lerp(L0, rL, 0.20), 5, 97);
      a1 = ra * 0.84 + a0 * 0.20;
      b1 = rb * 0.84 + b0 * 0.20;
    }

    // Clamp cleanly into displayable sRGB gamut by round-tripping only when needed
    const finalL = clamp(lerp(L0, L1, amt), 2, 98);
    const finalA = clamp(lerp(a0, a1, amt), -95, 95);
    const finalB = clamp(lerp(b0, b1, amt), -95, 95);
    const rgbCheck = labToRgb255(finalL, finalA, finalB);
    const gamutLab = rgb255ToLab(rgbCheck[0], rgbCheck[1], rgbCheck[2]);

    out[j] = gamutLab[0];
    out[j + 1] = gamutLab[1];
    out[j + 2] = gamutLab[2];
  }

  return out;
}

module.exports = {
  COLOR_STYLES,
  applyColorStyleToLab,
};
