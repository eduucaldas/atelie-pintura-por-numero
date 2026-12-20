"use strict";

/**
 * 100% Client-Side 3-Page ISO A3 Vector PDF Builder using pdf-lib + fontkit.
 * Runs directly inside a browser Web Worker — zero servers, infinite-DPI vector paths,
 * subsetted DejaVu Sans Portuguese TTF typography, and full-scale colored reference!
 */

const {
  PDFDocument,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  moveTo,
  lineTo,
  appendBezierCurve,
  closePath,
  stroke,
  fill,
  fillAndStroke,
  setLineWidth,
  setLineCap,
  setLineJoin,
  setStrokingColor,
  setFillingColor,
  LineCapStyle,
  LineJoinStyle,
} = require("pdf-lib");
const fontkit = require("@pdf-lib/fontkit");
const { PIGMENTS } = require("./pigmentMixer");

const MM = 72 / 25.4;

function hexToPdfRgb(hex) {
  const h = hex.replace("#", "");
  return rgb(
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255
  );
}

function arrToPdfRgb(arr) {
  return rgb(arr[0] / 255, arr[1] / 255, arr[2] / 255);
}

function isDarkRgb(arr) {
  return (0.2126 * arr[0] + 0.7152 * arr[1] + 0.0722 * arr[2]) / 255 < 0.44;
}

function volumeHintPt(areaPct) {
  if (areaPct >= 10.0) return "Bastante tinta";
  if (areaPct >= 4.5) return "Quantidade média";
  if (areaPct >= 1.8) return "Pequena porção";
  return "Apenas detalhes";
}

/**
 * Draw crisp rounded rectangle in bottom-left PDF coordinates using cubic Bezier corners.
 */
function drawRoundedRect(page, x, y, w, h, r, opts = {}) {
  const rad = Math.min(r, w / 2, h / 2);
  const k = rad * 0.55228475; // circular arc approximation constant
  const ops = [pushGraphicsState()];
  if (opts.fill) ops.push(setFillingColor(opts.fill));
  if (opts.stroke) {
    ops.push(setStrokingColor(opts.stroke));
    ops.push(setLineWidth(opts.lineWidth || 0.5));
  }
  ops.push(
    moveTo(x + rad, y),
    lineTo(x + w - rad, y),
    appendBezierCurve(x + w - rad + k, y, x + w, y + rad - k, x + w, y + rad),
    lineTo(x + w, y + h - rad),
    appendBezierCurve(x + w, y + h - rad + k, x + w - rad + k, y + h, x + w - rad, y + h),
    lineTo(x + rad, y + h),
    appendBezierCurve(x + rad - k, y + h, x, y + h - rad + k, x, y + h - rad),
    lineTo(x, y + rad),
    appendBezierCurve(x, y + rad - k, x + rad - k, y, x + rad, y),
    closePath()
  );
  if (opts.fill && opts.stroke) ops.push(fillAndStroke());
  else if (opts.fill) ops.push(fill());
  else if (opts.stroke) ops.push(stroke());
  ops.push(popGraphicsState());
  page.pushOperators(...ops);
}

function drawCropMarks(page, x0, y0, w, h) {
  const off = 2.2 * MM;
  const ln = 4.5 * MM;
  const c = rgb(0.69, 0.69, 0.69);
  const corners = [
    [x0, y0, -1, -1],
    [x0 + w, y0, 1, -1],
    [x0, y0 + h, -1, 1],
    [x0 + w, y0 + h, 1, 1],
  ];
  const ops = [pushGraphicsState(), setStrokingColor(c), setLineWidth(0.38)];
  for (const [cx, cy, dx, dy] of corners) {
    ops.push(moveTo(cx + dx * off, cy), lineTo(cx + dx * (off + ln), cy));
    ops.push(moveTo(cx, cy + dy * off), lineTo(cx, cy + dy * (off + ln)));
  }
  ops.push(stroke(), popGraphicsState());
  page.pushOperators(...ops);
}

/**
 * Draw all shared-edge smoothed vector arcs (native PDF operators!) + Pole-of-Inaccessibility numbers.
 * x0, y0 are bottom-left origin of the canvas box on the PDF page.
 */
function drawVectorPbnLayer(page, pbn, fontRegular, x0, y0, boxW, boxH, opts = {}) {
  const [W, H] = pbn.workSize;
  const sx = boxW / W;
  const sy = boxH / H;
  const lineGray = opts.lineGray ?? 0.55;
  const lineWidth = opts.lineWidth ?? 0.38;
  const textGray = opts.textGray ?? 0.39;
  const autoContrast = Boolean(opts.autoContrast);
  const fontScale = opts.fontScale ?? 1.0;

  // 1. Batched native PDF vector path operators (ultra-fast & crisp at any zoom!)
  let ops = [
    pushGraphicsState(),
    setStrokingColor(rgb(lineGray, lineGray, lineGray)),
    setLineWidth(lineWidth),
    setLineCap(LineCapStyle.Round),
    setLineJoin(LineJoinStyle.Round),
  ];
  let count = 0;
  for (const arc of pbn.borderArcs) {
    const pts = arc.pts;
    if (pts.length < 2) continue;
    ops.push(moveTo(x0 + pts[0][0] * sx, y0 + (H - pts[0][1]) * sy));
    for (let i = 1; i < pts.length; i++) {
      ops.push(lineTo(x0 + pts[i][0] * sx, y0 + (H - pts[i][1]) * sy));
    }
    if (arc.closed) ops.push(closePath());
    count++;
    if (count >= 180) {
      ops.push(stroke());
      page.pushOperators(...ops);
      ops = [];
      count = 0;
    }
  }
  if (count > 0) ops.push(stroke());
  ops.push(popGraphicsState());
  page.pushOperators(...ops);

  // Outer frame rectangle
  page.drawRectangle({
    x: x0,
    y: y0,
    width: boxW,
    height: boxH,
    borderColor: rgb(lineGray * 0.9, lineGray * 0.9, lineGray * 0.9),
    borderWidth: Math.max(0.45, lineWidth * 1.15),
  });

  // 2. Centered numbers
  const lightTxt = rgb(0.95, 0.95, 0.95);
  const darkTxt = rgb(0.14, 0.14, 0.14);
  const stdTxt = rgb(textGray, textGray, textGray);

  for (const pl of pbn.placements) {
    const lx = x0 + pl.x * sx;
    const ly = y0 + (H - pl.y) * sy;
    const fs = pl.font_pt * fontScale;
    const numStr = String(pl.number);
    const tw = fontRegular.widthOfTextAtSize(numStr, fs);

    let col = stdTxt;
    if (autoContrast) {
      col = isDarkRgb(pbn.paletteRgb[pl.number - 1]) ? lightTxt : darkTxt;
    }

    page.drawText(numStr, {
      x: lx - tw / 2,
      y: ly - fs * 0.34,
      size: fs,
      font: fontRegular,
      color: col,
    });
  }
}

function wrapLines(text, font, size, maxW) {
  const words = text.split(" ");
  const lines = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(test, size) <= maxW) {
      cur = test;
    } else {
      if (cur) lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

async function buildClientA3Pdf(pbn, recipes, fontRegularBytes, fontBoldBytes) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);
  pdfDoc.setTitle(`Pintura por Número A3 — ${pbn.titlePt}`);
  pdfDoc.setAuthor("Ateliê Pintura por Número");

  const fontReg = await pdfDoc.embedFont(fontRegularBytes, { subset: true });
  const fontBold = await pdfDoc.embedFont(fontBoldBytes, { subset: true });

  const paintedImg = await pdfDoc.embedPng(pbn.paintedPng);
  const tintedImg = pbn.tintedCanvas && pbn.tintedPng ? await pdfDoc.embedPng(pbn.tintedPng) : null;

  const p1W = pbn.a3W * MM;
  const p1H = pbn.a3H * MM;
  const boxW = pbn.canvasWMm * MM;
  const boxH = pbn.canvasHMm * MM;
  const x0 = (p1W - boxW) / 2;
  const y0 = (p1H - boxH) / 2 + 1.5 * MM;

  // ===========================================================================
  // PAGE 1: FULL-SCALE PRINTABLE A3 VECTOR NUMBERED CANVAS
  // ===========================================================================
  const page1 = pdfDoc.addPage([p1W, p1H]);
  page1.drawRectangle({ x: 0, y: 0, width: p1W, height: p1H, color: rgb(1, 1, 1) });

  if (tintedImg) {
    page1.drawImage(tintedImg, { x: x0, y: y0, width: boxW, height: boxH });
  }

  drawCropMarks(page1, x0, y0, boxW, boxH);
  drawVectorPbnLayer(page1, pbn, fontReg, x0, y0, boxW, boxH, {
    lineGray: 0.55,
    lineWidth: 0.38,
    textGray: 0.39,
    fontScale: 1.0,
  });

  const orientLabel = pbn.isLandscape ? "A3 Paisagem" : "A3 Retrato";
  const footerCol = rgb(0.45, 0.45, 0.45);
  const p1FootLeft = Math.min(x0, 14 * MM);
  const p1FootRight = Math.max(x0 + boxW, p1W - 14 * MM);
  const p1LeftTxt = `Pintura por Número · ${pbn.titlePt} (${recipes.length} cores · ${pbn.regions.length} áreas)`;
  const fRight = `Formato ${orientLabel} · Área útil ${(pbn.canvasWMm / 10).toFixed(1)} × ${(pbn.canvasHMm / 10).toFixed(1)} cm · Imprimir em 100%`;
  const p1FootFs =
    fontReg.widthOfTextAtSize(p1LeftTxt, 7.5) + fontReg.widthOfTextAtSize(fRight, 7.5) + 14 >
    p1FootRight - p1FootLeft
      ? 6.6
      : 7.5;
  page1.drawText(p1LeftTxt, {
    x: p1FootLeft,
    y: 5.5 * MM,
    size: p1FootFs,
    font: fontReg,
    color: footerCol,
  });
  page1.drawText(fRight, {
    x: p1FootRight - fontReg.widthOfTextAtSize(fRight, p1FootFs),
    y: 5.5 * MM,
    size: p1FootFs,
    font: fontReg,
    color: footerCol,
  });

  // ===========================================================================
  // PAGE 2: EDITORIAL COLOR PALETTE & KUBELKA-MUNK MIXING RECIPES (A3 LANDSCAPE)
  // ===========================================================================
  const p2W = 420 * MM;
  const p2H = 297 * MM;
  const page2 = pdfDoc.addPage([p2W, p2H]);
  page2.drawRectangle({ x: 0, y: 0, width: p2W, height: p2H, color: rgb(0.985, 0.981, 0.975) });

  const mx = 13 * MM;
  const topY = p2H - 12 * MM;
  const badgeW = 62 * MM;
  const availW = p2W - 2 * mx;

  page2.drawText(`Guia de Cores & Receitas de Mistura — ${pbn.titlePt}`, {
    x: mx,
    y: topY - 4.2 * MM,
    size: 15.5,
    font: fontBold,
    color: rgb(0.13, 0.14, 0.16),
  });

  let subLine = `${pbn.subtitlePt}  ·  '1 parte' = mesma medida (espátula ou gota); comece sempre pelo claro.`;
  if (fontReg.widthOfTextAtSize(subLine, 8.1) > availW - badgeW - 8 * MM) {
    subLine = `${pbn.subtitlePt}  ·  '1 parte' = qualquer medida igual.`;
  }
  page2.drawText(subLine, {
    x: mx,
    y: topY - 9.6 * MM,
    size: 8.1,
    font: fontReg,
    color: rgb(0.36, 0.36, 0.40),
  });

  // Badge top right
  drawRoundedRect(page2, p2W - mx - badgeW, topY - 10.2 * MM, badgeW, 10.2 * MM, 2.5 * MM, {
    fill: rgb(0.18, 0.23, 0.31),
  });
  const badgeTxt = `${recipes.length} CORES · 8 TUBOS BASE`;
  page2.drawText(badgeTxt, {
    x: p2W - mx - badgeW + (badgeW - fontBold.widthOfTextAtSize(badgeTxt, 8.4)) / 2,
    y: topY - 6.2 * MM,
    size: 8.4,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  // 8 Base Tubes Strip
  const stripY = topY - 23.5 * MM;
  const stripH = 10.5 * MM;
  drawRoundedRect(page2, mx, stripY, availW, stripH, 2.2 * MM, {
    fill: rgb(1, 1, 1),
    stroke: rgb(0.86, 0.84, 0.80),
    lineWidth: 0.5,
  });
  page2.drawText("TUBOS BASE:", {
    x: mx + 3 * MM,
    y: stripY + 4.1 * MM,
    size: 7.2,
    font: fontBold,
    color: rgb(0.28, 0.28, 0.30),
  });

  const tubeStartX = mx + 25 * MM;
  const tubeSlotW = (availW - 27 * MM) / PIGMENTS.length;
  PIGMENTS.forEach((p, i) => {
    const tx = tubeStartX + i * tubeSlotW;
    page2.drawCircle({
      x: tx + 3.2 * MM,
      y: stripY + stripH / 2,
      size: 2.6 * MM,
      color: hexToPdfRgb(p.swatch_hex),
      borderColor: rgb(0.65, 0.65, 0.65),
      borderWidth: 0.4,
    });
    page2.drawText(p.name_pt, {
      x: tx + 7.2 * MM,
      y: stripY + 5.5 * MM,
      size: 6.9,
      font: fontBold,
      color: rgb(0.15, 0.15, 0.17),
    });
    page2.drawText(`${p.name_en} (${p.code})`, {
      x: tx + 7.2 * MM,
      y: stripY + 2.3 * MM,
      size: 6.0,
      font: fontReg,
      color: rgb(0.45, 0.45, 0.48),
    });
  });

  // Responsive card grid
  const gridTop = stripY - 4 * MM;
  const gridBot = 11 * MM;
  const availH = gridTop - gridBot;
  const nColors = recipes.length;

  let nCols, nRows, colW, gapX, showSidebar, sidebarW = 0, recipeAreaW = availW;
  if (nColors <= 20) {
    sidebarW = 102 * MM;
    gapX = 4.5 * MM;
    recipeAreaW = availW - sidebarW - gapX;
    nCols = 2;
    nRows = Math.ceil(nColors / nCols);
    colW = (recipeAreaW - gapX) / nCols;
    showSidebar = true;
  } else {
    gapX = 4.0 * MM;
    nCols = 3;
    nRows = Math.ceil(nColors / nCols);
    colW = (availW - 2 * gapX) / nCols;
    showSidebar = false;
  }

  const gapY = 2.5 * MM;
  const rowH = (availH - (nRows - 1) * gapY) / nRows;

  recipes.forEach((rec, idx) => {
    const col = Math.floor(idx / nRows);
    const row = idx % nRows;
    const cx = mx + col * (colW + gapX);
    const cy = gridTop - (row + 1) * rowH - row * gapY;

    drawRoundedRect(page2, cx, cy, colW, rowH, 2.0 * MM, {
      fill: rgb(1, 1, 1),
      stroke: rgb(0.86, 0.84, 0.80),
      lineWidth: 0.5,
    });

    const pad = 2.1 * MM;
    const swS = Math.min(rowH - 2 * pad, 17 * MM);
    const swX = cx + pad;
    const swY = cy + (rowH - swS) / 2;

    drawRoundedRect(page2, swX, swY, swS, swS, 1.8 * MM, {
      fill: arrToPdfRgb(rec.target_rgb),
      stroke: rgb(0.70, 0.68, 0.65),
      lineWidth: 0.45,
    });

    const numFs = Math.min(13, swS * 0.48);
    const numStr = String(rec.number);
    page2.drawText(numStr, {
      x: swX + (swS - fontBold.widthOfTextAtSize(numStr, numFs)) / 2,
      y: swY + swS / 2 - numFs * 0.35,
      size: numFs,
      font: fontBold,
      color: isDarkRgb(rec.target_rgb) ? rgb(1, 1, 1) : rgb(0.12, 0.12, 0.14),
    });

    const tx = swX + swS + 2.8 * MM;
    const tw = cx + colW - tx - pad;
    const topLineY = cy + rowH - pad - 3.0 * MM;

    const nameFs = rowH >= 21 * MM ? 8.3 : 7.5;
    page2.drawText(rec.name_pt, {
      x: tx,
      y: topLineY,
      size: nameFs,
      font: fontBold,
      color: rgb(0.12, 0.12, 0.15),
    });

    const metaFs = rowH >= 21 * MM ? 6.4 : 5.9;
    const metaStr = `${rec.area_pct.toFixed(1)}% · ${volumeHintPt(rec.area_pct)} · ${rec.target_hex}`;
    page2.drawText(metaStr, {
      x: cx + colW - pad - fontReg.widthOfTextAtSize(metaStr, metaFs),
      y: topLineY + 0.2 * MM,
      size: metaFs,
      font: fontReg,
      color: rgb(0.46, 0.46, 0.50),
    });

    const recFs = rowH >= 21 * MM ? 7.4 : 6.7;
    const lines = wrapLines(rec.recipe_text, fontReg, recFs, tw).slice(0, 2);
    const lineY = topLineY - (rowH >= 21 * MM ? 4.0 * MM : 3.4 * MM);
    const lineStep = rowH >= 21 * MM ? 3.2 * MM : 2.7 * MM;
    lines.forEach((ln, li) => {
      page2.drawText(ln, {
        x: tx,
        y: lineY - li * lineStep,
        size: recFs,
        font: fontReg,
        color: rgb(0.18, 0.20, 0.24),
      });
    });

    // Stacked pigment ratio bar
    const barH = rowH >= 21 * MM ? 2.7 * MM : 2.2 * MM;
    const barY = cy + pad + (rowH >= 24 * MM ? 3.2 * MM : 0.4 * MM);
    let bx = tx;
    for (const ing of rec.ingredients) {
      let segW = Math.max(0.8 * MM, tw * (ing.pct / 100));
      segW = Math.min(segW, tx + tw - bx);
      if (segW <= 0) break;
      page2.drawRectangle({
        x: bx,
        y: barY,
        width: segW,
        height: barH,
        color: hexToPdfRgb(ing.swatch_hex),
        borderColor: rgb(0.75, 0.75, 0.75),
        borderWidth: 0.3,
      });
      bx += segW;
    }

    if (rowH >= 24 * MM) {
      let tip = rec.tip_pt;
      while (fontReg.widthOfTextAtSize(tip, 5.8) > tw && tip.length > 10) tip = tip.slice(0, -4) + "...";
      page2.drawText(tip, {
        x: tx,
        y: cy + pad + 0.3 * MM,
        size: 5.8,
        font: fontReg,
        color: rgb(0.45, 0.45, 0.48),
      });
    }
  });

  // Right Sidebar (<= 20 colors) OR Bottom-Right Free Slots (> 20 colors)
  if (showSidebar) {
    const sbX = mx + recipeAreaW + gapX;
    const ratio = pbn.canvasHMm / pbn.canvasWMm;
    const prevMaxW = sidebarW - 4 * MM;
    const prevMaxH = 78 * MM;
    let pw = prevMaxW;
    let ph = pw * ratio;
    if (ph > prevMaxH) { ph = prevMaxH; pw = ph / ratio; }
    const cardH = ph + 10 * MM;
    const cardY = gridTop - cardH;

    drawRoundedRect(page2, sbX, cardY, sidebarW, cardH, 2.5 * MM, {
      fill: rgb(1, 1, 1),
      stroke: rgb(0.84, 0.82, 0.78),
      lineWidth: 0.55,
    });
    page2.drawImage(paintedImg, {
      x: sbX + (sidebarW - pw) / 2,
      y: cardY + 7.4 * MM,
      width: pw,
      height: ph,
    });
    const cap = "Prévia do Resultado Pintado";
    page2.drawText(cap, {
      x: sbX + (sidebarW - fontBold.widthOfTextAtSize(cap, 7.5)) / 2,
      y: cardY + 2.6 * MM,
      size: 7.5,
      font: fontBold,
      color: rgb(0.25, 0.25, 0.28),
    });

    const tipsTop = cardY - 3.8 * MM;
    const tipsH = tipsTop - gridBot;
    drawRoundedRect(page2, sbX, gridBot, sidebarW, tipsH, 2.5 * MM, {
      fill: rgb(1, 1, 1),
      stroke: rgb(0.84, 0.82, 0.78),
      lineWidth: 0.55,
    });

    let ty = tipsTop - 6.2 * MM;
    page2.drawText("Como Misturar & Pintar Bem", {
      x: sbX + 4 * MM,
      y: ty,
      size: 8.8,
      font: fontBold,
      color: rgb(0.15, 0.21, 0.28),
    });
    ty -= 5.4 * MM;

    const tips = [
      ["1. Como medir 'partes'", "Use uma espátula ou tampa como medida padrão. '½ parte' é metade; '1 toque' ou 'gotinha' é só a ponta do pincel!"],
      ["2. Comece sempre pelo claro", "Quando houver Branco na receita, comece pelo Branco e junte os tons escuros aos poucos — é bem mais fácil escurecer do que clarear."],
      ["3. Cores por família", "As cores estão em sequência (Cremes → Pele → Rosados → Azuis/Cinzas → Escuros). Aproveite a base para o tom vizinho!"],
      ["4. Ordem na tela", "Pinte fundo e objetos maiores primeiro, depois roupas/cabelos e, por último, rostos, olhos e sorrisos com pincel fino."],
      ["5. Brilho nos olhos", "Não pule o pontinho claro nos olhos — é ele que dá vida ao retrato! Espere cada área de pele secar antes da vizinha."],
      ["6. Tons claros", "Em áreas bem claras, passe 2 demãos finas ou suavize o número com lápis branco antes de pintar."],
    ];
    const maxTW = sidebarW - 8 * MM;
    for (const [h, b] of tips) {
      if (ty < gridBot + 11 * MM) break;
      page2.drawText(h, { x: sbX + 4 * MM, y: ty, size: 7.4, font: fontBold, color: rgb(0.15, 0.16, 0.18) });
      ty -= 3.5 * MM;
      const bLines = wrapLines(b, fontReg, 6.8, maxTW);
      for (const ln of bLines) {
        if (ty < gridBot + 4 * MM) break;
        page2.drawText(ln, { x: sbX + 4 * MM, y: ty, size: 6.8, font: fontReg, color: rgb(0.32, 0.33, 0.36) });
        ty -= 3.0 * MM;
      }
      ty -= 1.5 * MM;
    }
  } else {
    const freeSlots = nCols * nRows - nColors;
    if (freeSlots >= 1) {
      const slotX = mx + (nCols - 1) * (colW + gapX);
      const slotH = freeSlots * rowH + (freeSlots - 1) * gapY;
      const slotY = gridBot;
      drawRoundedRect(page2, slotX, slotY, colW, slotH, 2.0 * MM, {
        fill: rgb(1, 1, 1),
        stroke: rgb(0.84, 0.82, 0.78),
        lineWidth: 0.55,
      });

      const ratio = pbn.canvasHMm / pbn.canvasWMm;
      let pw = colW * 0.40;
      let ph = pw * ratio;
      if (ph > slotH - 4 * MM) { ph = slotH - 4 * MM; pw = ph / ratio; }
      page2.drawImage(paintedImg, {
        x: slotX + 2.5 * MM,
        y: slotY + (slotH - ph) / 2,
        width: pw,
        height: ph,
      });

      const tx = slotX + pw + 5 * MM;
      let ty = slotY + slotH - 5.2 * MM;
      page2.drawText("Dicas Rápidas de Mistura", {
        x: tx,
        y: ty,
        size: 7.5,
        font: fontBold,
        color: rgb(0.15, 0.21, 0.28),
      });
      ty -= 3.9 * MM;
      const quick = [
        "• 1 parte = medida igual (espátula/gota).",
        "• Comece pelo Branco; escuro aos poucos.",
        "• Tons agrupados por família de cor.",
        "• Fundo primeiro; rostos e olhos por último.",
        "• 2 demãos finas nos tons claros.",
      ];
      for (const q of quick) {
        if (ty < slotY + 2.5 * MM) break;
        page2.drawText(q, { x: tx, y: ty, size: 6.4, font: fontReg, color: rgb(0.32, 0.33, 0.36) });
        ty -= 3.3 * MM;
      }
    }
  }

  page2.drawText(
    "Página 2/3 · Receitas calculadas por modelo físico subtrativo de pigmentos (Kubelka-Munk) · Ajuste sutil a olho conforme a marca da tinta.",
    { x: mx, y: 4.8 * MM, size: 6.9, font: fontReg, color: rgb(0.48, 0.48, 0.50) }
  );
  page2.drawText(pbn.titlePt, {
    x: p2W - mx - fontReg.widthOfTextAtSize(pbn.titlePt, 6.9),
    y: 4.8 * MM,
    size: 6.9,
    font: fontReg,
    color: rgb(0.48, 0.48, 0.50),
  });

  // ===========================================================================
  // PAGE 3: FULL-SCALE COLORED REFERENCE GUIDE ("GABARITO COLORIDO")
  // ===========================================================================
  const page3 = pdfDoc.addPage([p1W, p1H]);
  page3.drawRectangle({ x: 0, y: 0, width: p1W, height: p1H, color: rgb(0.985, 0.981, 0.975) });

  const refW = boxW * 0.95;
  const refH = boxH * 0.95;
  const rx0 = (p1W - refW) / 2;
  const ry0 = (p1H - refH) / 2 - 1.5 * MM;

  const p3Left = Math.min(rx0, 14 * MM);
  const p3RightEdge = Math.max(rx0 + refW, p1W - 14 * MM);
  const p3Title = `Gabarito Colorido de Referência — ${pbn.titlePt}`;
  const rHint = "Consulte aqui caso pinte por cima de algum número na Página 1";
  const p3TitleFs =
    fontBold.widthOfTextAtSize(p3Title, 12) + fontReg.widthOfTextAtSize(rHint, 7.8) + 14 >
    p3RightEdge - p3Left
      ? 10.2
      : 12;
  const p3HintFs = p3TitleFs < 12 ? 7.0 : 7.8;

  page3.drawText(p3Title, {
    x: p3Left,
    y: ry0 + refH + 4.0 * MM,
    size: p3TitleFs,
    font: fontBold,
    color: rgb(0.14, 0.14, 0.16),
  });
  page3.drawText(rHint, {
    x: p3RightEdge - fontReg.widthOfTextAtSize(rHint, p3HintFs),
    y: ry0 + refH + 4.4 * MM,
    size: p3HintFs,
    font: fontReg,
    color: rgb(0.42, 0.42, 0.46),
  });

  page3.drawImage(paintedImg, { x: rx0, y: ry0, width: refW, height: refH });
  drawVectorPbnLayer(page3, pbn, fontReg, rx0, ry0, refW, refH, {
    lineGray: 0.50,
    lineWidth: 0.22,
    autoContrast: true,
    fontScale: 0.88,
  });

  const p3FootLeft =
    "Dica: pinte fundo e peças maiores → roupas/cabelos → rostos, lábios e olhos (guarde o pontinho claro de brilho!).";
  const p3Right = `Página 3/3 · Gabarito Colorido (${orientLabel})`;
  const p3FootFs =
    fontReg.widthOfTextAtSize(p3FootLeft, 7.2) + fontReg.widthOfTextAtSize(p3Right, 7.2) + 14 >
    p3RightEdge - p3Left
      ? 6.4
      : 7.2;
  page3.drawText(p3FootLeft, {
    x: p3Left,
    y: 5.2 * MM,
    size: p3FootFs,
    font: fontReg,
    color: rgb(0.46, 0.46, 0.50),
  });
  page3.drawText(p3Right, {
    x: p3RightEdge - fontReg.widthOfTextAtSize(p3Right, p3FootFs),
    y: 5.2 * MM,
    size: p3FootFs,
    font: fontReg,
    color: rgb(0.46, 0.46, 0.50),
  });

  return pdfDoc.save();
}

module.exports = { buildClientA3Pdf };
