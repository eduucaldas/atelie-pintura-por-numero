"use strict";

/**
 * Browser Web Worker entry point — handles both:
 *  1) Sub-second live comparison previews (cached by photoKey + preset)
 *  2) Full high-resolution Paint-by-Numbers + Kubelka-Munk + 3-page A3 Vector PDF generation
 */

import {
  runPbnFromRgb,
  createPreviewSession,
  renderPreviewFromSession,
} from "./pbnCore";
import { PIGMENTS, solvePaletteRecipes } from "./pigmentMixer";
import { COLOR_STYLES } from "./colorStyles";
import { buildClientPdf } from "./pdfClientBuilder";

let cachedFonts = null;
let previewCache = { photoKey: null, session: null };

async function loadFonts(fontRegularUrl, fontBoldUrl) {
  if (cachedFonts) return cachedFonts;
  const [r1, r2] = await Promise.all([fetch(fontRegularUrl), fetch(fontBoldUrl)]);
  if (!r1.ok || !r2.ok) {
    throw new Error("Não foi possível carregar as fontes tipográficas para o PDF.");
  }
  const [regBuf, boldBuf] = await Promise.all([r1.arrayBuffer(), r2.arrayBuffer()]);
  cachedFonts = {
    regular: new Uint8Array(regBuf),
    bold: new Uint8Array(boldBuf),
  };
  return cachedFonts;
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === "getConfig") {
    self.postMessage({
      type: "config",
      colorStyles: COLOR_STYLES,
      basePigments: PIGMENTS.map((p) => ({
        id: p.id,
        name_pt: p.name_pt,
        short_pt: p.short_pt,
        name_en: p.name_en,
        code: p.code,
        swatch_hex: p.swatch_hex,
      })),
    });
    return;
  }

  // Fast live preview for Step 2 comparison slider
  if (msg.type === "preview") {
    const t0 = performance.now();
    try {
      const { requestId, photoKey, preset, nColors, colorStyle, styleIntensity } = msg;
      if (msg.rgbBuffer) {
        const rawRgb = new Uint8Array(msg.rgbBuffer);
        previewCache = {
          photoKey,
          session: createPreviewSession(rawRgb, msg.width, msg.height),
        };
      }
      if (!previewCache.session || previewCache.photoKey !== photoKey) {
        self.postMessage({
          type: "previewNeedImage",
          requestId,
          photoKey,
        });
        return;
      }

      const res = renderPreviewFromSession(previewCache.session, {
        preset,
        nColors,
        colorStyle,
        styleIntensity,
      });
      const rgbaCopy = res.rgba.slice();
      self.postMessage(
        {
          type: "previewDone",
          requestId,
          photoKey,
          width: res.width,
          height: res.height,
          presetId: res.presetId,
          titlePt: res.titlePt,
          nColors: res.nColors,
          paletteHexes: res.paletteHexes,
          durationMs: Math.round(performance.now() - t0),
          rgbaBuffer: rgbaCopy.buffer,
        },
        [rgbaCopy.buffer]
      );
    } catch (err) {
      self.postMessage({
        type: "previewError",
        requestId: msg.requestId,
        error: (err && err.message) || "Erro ao atualizar a prévia.",
      });
    }
    return;
  }

  if (msg.type !== "generate") return;

  const t0 = performance.now();
  const postProgress = (pct, text) => {
    self.postMessage({ type: "progress", progress: pct, message: text });
  };

  try {
    const rawRgb = new Uint8Array(msg.rgbBuffer);
    const {
      width,
      height,
      preset,
      nColors,
      colorStyle,
      styleIntensity,
      tintedCanvas,
      canvasWMm,
      canvasHMm,
      paperId,
      fontRegularUrl,
      fontBoldUrl,
    } = msg;

    const pbn = runPbnFromRgb(
      rawRgb,
      width,
      height,
      { preset, nColors, colorStyle, styleIntensity, tintedCanvas, canvasWMm, canvasHMm, paperId },
      postProgress
    );

    postProgress(84, "Calculando receitas de mistura…");
    const recipes = solvePaletteRecipes(pbn.colorStats);
    const meanDe =
      Math.round(
        (recipes.reduce((s, r) => s + r.delta_e, 0) / Math.max(1, recipes.length)) * 100
      ) / 100;

    postProgress(91, "Montando PDF pronto para imprimir…");
    const fonts = await loadFonts(fontRegularUrl, fontBoldUrl);
    const { bytes: pdfBytes, totalPages } = await buildClientPdf(
      pbn,
      recipes,
      fonts.regular,
      fonts.bold
    );

    const wCmInt = Math.round(pbn.canvasWMm / 10);
    const hCmInt = Math.round(pbn.canvasHMm / 10);
    const styleSlug = colorStyle && colorStyle !== "natural" ? `_${colorStyle}` : "";
    const filename = `Pintura_por_Numero_${wCmInt}x${hCmInt}cm_${pbn.tiling.paperId}${styleSlug}_${recipes.length}_cores.pdf`;
    const paintedCopy = pbn.paintedPng.slice();
    const pdfCopy = pdfBytes.slice();

    self.postMessage(
      {
        type: "done",
        meta: {
          nColors: recipes.length,
          nRegions: pbn.regions.length,
          nLabels: pbn.placements.length,
          isLandscape: pbn.isLandscape,
          canvasWMm: pbn.canvasWMm,
          canvasHMm: pbn.canvasHMm,
          paperId: pbn.tiling.paperId,
          totalTiles: pbn.tiling.totalTiles,
          cols: pbn.tiling.cols,
          rows: pbn.tiling.rows,
          totalPages,
          colorStyle: colorStyle || "natural",
          tintedCanvas: pbn.tintedCanvas,
          meanDeltaE: meanDe,
          pdfSizeKb: Math.round(pdfCopy.byteLength / 1024),
          durationSec: Math.round((performance.now() - t0) / 100) / 10,
          filename,
        },
        recipes,
        outlineSvg: pbn.outlineSvg,
        paintedPngBuffer: paintedCopy.buffer,
        pdfBuffer: pdfCopy.buffer,
      },
      [paintedCopy.buffer, pdfCopy.buffer]
    );
  } catch (err) {
    self.postMessage({
      type: "error",
      error: (err && err.message) || "Erro ao gerar o PDF no navegador.",
    });
  }
};
