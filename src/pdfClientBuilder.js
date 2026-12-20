"use strict";

/**
 * 100% Client-Side Multi-Page 1:1 Physical-Scale Vector PDF Builder (A4 & A3).
 *
 * Generates:
 *  - Page 1 (when tiled): Assembly Map with A1..Cn grid + exact 10.0 cm calibration ruler
 *  - Tiled 1:1 Vector Sheets (A1..Cn): exact physical mm scale, clipped PDF vector paths,
 *    tile-aware centered numbers, 12 mm overlap dashed seam lines, '+' registration marks,
 *    neighbor arrows, and mini position map
 *  - Mixing Recipe Guide Pages: natively paginated for A4 Landscape (12 cards/page) or
 *    single-page A3 Landscape
 *  - Final Page: Full Colored Reference Guide ("Gabarito Colorido") on chosen paper atom
 */

const {
  PDFDocument,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  rectangle,
  clip,
  endPath,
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
  setDashPattern,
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

function fmtCm(mm) {
  const cm = mm / 10;
  const rounded = Math.round(cm * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(".", ",");
}

function volumeHintPt(areaPct) {
  if (areaPct >= 10.0) return "Bastante tinta";
  if (areaPct >= 4.5) return "Quantidade média";
  if (areaPct >= 1.8) return "Pequena porção";
  return "Detalhes";
}

function drawRoundedRect(page, x, y, w, h, r, opts = {}) {
  const rad = Math.min(r, w / 2, h / 2);
  const k = rad * 0.55228475;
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
  const off = 2.0 * MM;
  const ln = 4.2 * MM;
  const c = rgb(0.65, 0.65, 0.65);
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
 * Draw an exact 10.0 cm physical calibration ruler so Mom can verify 100% print scale!
 */
function drawCalibrationRuler(page, x, y, fontReg, fontBold) {
  const totalW = 100 * MM; // exact 10.0 cm
  const barH = 4.8 * MM;
  const ops = [
    pushGraphicsState(),
    setStrokingColor(rgb(0.18, 0.18, 0.20)),
    setLineWidth(0.55),
    moveTo(x, y),
    lineTo(x + totalW, y),
  ];
  for (let cm = 0; cm <= 10; cm++) {
    const tx = x + cm * 10 * MM;
    const tickH = cm % 5 === 0 ? barH : barH * 0.62;
    ops.push(moveTo(tx, y), lineTo(tx, y + tickH));
  }
  ops.push(stroke(), popGraphicsState());
  page.pushOperators(...ops);

  for (let cm = 0; cm <= 10; cm += 2) {
    const lbl = cm === 10 ? "10 cm" : String(cm);
    const tx = x + cm * 10 * MM;
    const tw = fontReg.widthOfTextAtSize(lbl, 6.2);
    page.drawText(lbl, {
      x: cm === 0 ? tx : cm === 10 ? tx - tw : tx - tw / 2,
      y: y + barH + 1.0 * MM,
      size: 6.2,
      font: cm % 10 === 0 ? fontBold : fontReg,
      color: rgb(0.22, 0.22, 0.24),
    });
  }
}

/**
 * Draw mini tile-grid locator in top-right of each tiled sheet so Mom instantly knows which tile she holds.
 */
function drawMiniGridLocator(page, rightX, topY, cols, rows, activeCol, activeRow) {
  const cell = Math.min(3.2 * MM, 14 * MM / Math.max(cols, rows));
  const gap = 0.6 * MM;
  const totalW = cols * cell + (cols - 1) * gap;
  const totalH = rows * cell + (rows - 1) * gap;
  const startX = rightX - totalW;
  const startY = topY - totalH;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cx = startX + c * (cell + gap);
      const cy = topY - (r + 1) * cell - r * gap;
      const isAct = c === activeCol && r === activeRow;
      page.drawRectangle({
        x: cx,
        y: cy,
        width: cell,
        height: cell,
        color: isAct ? rgb(0.72, 0.32, 0.20) : rgb(0.92, 0.90, 0.87),
        borderColor: isAct ? rgb(0.55, 0.22, 0.13) : rgb(0.72, 0.70, 0.67),
        borderWidth: 0.35,
      });
    }
  }
  return startX;
}

/**
 * Draw registration crosshair '+' at (cx, cy).
 */
function pushCrosshairOps(ops, cx, cy, armPt) {
  ops.push(
    moveTo(cx - armPt, cy),
    lineTo(cx + armPt, cy),
    moveTo(cx, cy - armPt),
    lineTo(cx, cy + armPt)
  );
}

/**
 * Draw vector arcs & labels for either a full fitted sheet OR a clipped 1:1 physical tile.
 */
function drawVectorPbnLayer(page, pbn, fontRegular, x0, y0, boxW, boxH, opts = {}) {
  const [W, H] = pbn.workSize;
  const tile = opts.tile || null;
  const placements = opts.placements || pbn.placements;

  // Compute mapping from work pixels (0..W, 0..H top-down) -> PDF points
  let originX, originY, sx, sy, pxMin, pxMax, pyMin, pyMax;
  if (tile) {
    // Exact 1:1 physical scale!
    sx = (pbn.canvasWMm * MM) / W;
    sy = (pbn.canvasHMm * MM) / H;
    // Tile top-left is (tile.xMm, tile.yMm) in canvas top-down mm
    // Full canvas bottom-left in PDF coords:
    originX = x0 - tile.xMm * MM;
    // Tile top in PDF coords is y0 + boxH, which corresponds to canvas top-down y = tile.yMm
    // So canvas top (y=0) is at y0 + boxH + tile.yMm * MM, and canvas bottom (y=H) is at:
    originY = y0 + boxH + tile.yMm * MM - pbn.canvasHMm * MM;

    const padPx = 6;
    pxMin = (tile.xMm / pbn.canvasWMm) * W - padPx;
    pxMax = ((tile.xMm + tile.wMm) / pbn.canvasWMm) * W + padPx;
    pyMin = (tile.yMm / pbn.canvasHMm) * H - padPx;
    pyMax = ((tile.yMm + tile.hMm) / pbn.canvasHMm) * H + padPx;
  } else {
    sx = boxW / W;
    sy = boxH / H;
    originX = x0;
    originY = y0;
    pxMin = -1;
    pxMax = W + 1;
    pyMin = -1;
    pyMax = H + 1;
  }

  const lineGray = opts.lineGray ?? 0.48;
  const lineWidth = opts.lineWidth ?? 0.42;
  const textGray = opts.textGray ?? 0.30;
  const autoContrast = Boolean(opts.autoContrast);
  const fontScale = opts.fontScale ?? 1.0;

  // Clip strictly to the tile/canvas rectangle
  page.pushOperators(
    pushGraphicsState(),
    rectangle(x0, y0, boxW, boxH),
    clip(),
    endPath()
  );

  // Optional Pastel background image (clipped to tile automatically!)
  if (opts.tintedImg) {
    page.drawImage(opts.tintedImg, {
      x: originX,
      y: originY,
      width: W * sx,
      height: H * sy,
    });
  }

  // 1. Batched native PDF vector path operators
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

    // Fast bbox culling for tiles
    if (tile) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < pts.length; i++) {
        const px = pts[i][0], py = pts[i][1];
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      if (maxX < pxMin || minX > pxMax || maxY < pyMin || minY > pyMax) continue;
    }

    ops.push(moveTo(originX + pts[0][0] * sx, originY + (H - pts[0][1]) * sy));
    for (let i = 1; i < pts.length; i++) {
      ops.push(lineTo(originX + pts[i][0] * sx, originY + (H - pts[i][1]) * sy));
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

  // 2. Centered numbers
  const lightTxt = rgb(0.95, 0.95, 0.95);
  const darkTxt = rgb(0.14, 0.14, 0.14);
  const stdTxt = rgb(textGray, textGray, textGray);

  for (const pl of placements) {
    if (tile && (pl.x < pxMin || pl.x > pxMax || pl.y < pyMin || pl.y > pyMax)) continue;
    const lx = originX + pl.x * sx;
    const ly = originY + (H - pl.y) * sy;
    if (lx < x0 + 1.5 || lx > x0 + boxW - 1.5 || ly < y0 + 1.5 || ly > y0 + boxH - 1.5) continue;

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

  // End clip
  page.pushOperators(popGraphicsState());

  // Crisp outer rectangle of this tile/canvas
  page.drawRectangle({
    x: x0,
    y: y0,
    width: boxW,
    height: boxH,
    borderColor: rgb(lineGray * 0.85, lineGray * 0.85, lineGray * 0.85),
    borderWidth: Math.max(0.45, lineWidth * 1.1),
  });
}

/**
 * Draw overlap dashed seam lines (6 mm inside each shared edge), '+' registration marks,
 * and neighbor sheet badges (→ A2, ↓ B1, etc.) around a tiled sheet.
 */
function drawTileSeamGuides(page, tile, tiling, x0, y0, boxW, boxH, fontReg, fontBold) {
  const halfOv = (tiling.overlapMm / 2) * MM; // exact 6.0 mm seam line
  const dashOps = [
    pushGraphicsState(),
    setStrokingColor(rgb(0.72, 0.32, 0.20)),
    setLineWidth(0.55),
    setDashPattern([4, 3], 0),
  ];
  const crossOps = [
    pushGraphicsState(),
    setStrokingColor(rgb(0.20, 0.20, 0.22)),
    setLineWidth(0.65),
  ];

  const seamLeftX = tile.hasLeft ? x0 + halfOv : x0;
  const seamRightX = tile.hasRight ? x0 + boxW - halfOv : x0 + boxW;
  const seamBotY = tile.hasBottom ? y0 + halfOv : y0;
  const seamTopY = tile.hasTop ? y0 + boxH - halfOv : y0 + boxH;

  if (tile.hasLeft) {
    dashOps.push(moveTo(seamLeftX, y0), lineTo(seamLeftX, y0 + boxH));
    pushCrosshairOps(crossOps, seamLeftX, seamTopY, 3.0 * MM);
    pushCrosshairOps(crossOps, seamLeftX, seamBotY, 3.0 * MM);
  }
  if (tile.hasRight) {
    dashOps.push(moveTo(seamRightX, y0), lineTo(seamRightX, y0 + boxH));
    pushCrosshairOps(crossOps, seamRightX, seamTopY, 3.0 * MM);
    pushCrosshairOps(crossOps, seamRightX, seamBotY, 3.0 * MM);
  }
  if (tile.hasTop) {
    dashOps.push(moveTo(x0, seamTopY), lineTo(x0 + boxW, seamTopY));
    pushCrosshairOps(crossOps, seamLeftX, seamTopY, 3.0 * MM);
    pushCrosshairOps(crossOps, seamRightX, seamTopY, 3.0 * MM);
  }
  if (tile.hasBottom) {
    dashOps.push(moveTo(x0, seamBotY), lineTo(x0 + boxW, seamBotY));
    pushCrosshairOps(crossOps, seamLeftX, seamBotY, 3.0 * MM);
    pushCrosshairOps(crossOps, seamRightX, seamBotY, 3.0 * MM);
  }

  dashOps.push(stroke(), popGraphicsState());
  crossOps.push(stroke(), popGraphicsState());
  page.pushOperators(...dashOps, ...crossOps);

  // Neighbor direction tags cleanly placed in the margins
  const tagCol = rgb(0.42, 0.28, 0.22);
  const tagFs = 6.8;
  if (tile.topCode) {
    const lbl = `↑ Encaixe: ${tile.topCode}`;
    page.drawText(lbl, {
      x: x0 + (boxW - fontBold.widthOfTextAtSize(lbl, tagFs)) / 2,
      y: y0 + boxH + 1.8 * MM,
      size: tagFs,
      font: fontBold,
      color: tagCol,
    });
  }
  if (tile.bottomCode) {
    const lbl = `↓ Encaixe: ${tile.bottomCode}`;
    page.drawText(lbl, {
      x: x0 + (boxW - fontBold.widthOfTextAtSize(lbl, tagFs)) / 2,
      y: y0 - 3.6 * MM,
      size: tagFs,
      font: fontBold,
      color: tagCol,
    });
  }
  if (tile.leftCode) {
    const lbl = `← ${tile.leftCode}`;
    const w = fontBold.widthOfTextAtSize(lbl, tagFs);
    page.drawText(lbl, {
      x: Math.max(2 * MM, x0 - w - 1.5 * MM),
      y: y0 + boxH / 2 - 2,
      size: tagFs,
      font: fontBold,
      color: tagCol,
    });
  }
  if (tile.rightCode) {
    const lbl = `${tile.rightCode} →`;
    page.drawText(lbl, {
      x: x0 + boxW + 1.5 * MM,
      y: y0 + boxH / 2 - 2,
      size: tagFs,
      font: fontBold,
      color: tagCol,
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

/**
 * Page 1 (multi-tile only): Assembly Map showing how sheets A1..Cn join + 10.0 cm calibration ruler.
 */
function buildAssemblyMapPage(pdfDoc, pbn, recipes, paintedImg, fontReg, fontBold) {
  const t = pbn.tiling;
  const pageW = t.paperW * MM;
  const pageH = t.paperH * MM;
  const page = pdfDoc.addPage([pageW, pageH]);
  page.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: rgb(0.985, 0.981, 0.975) });

  const mx = 14 * MM;
  const topY = pageH - 13 * MM;
  const wCm = fmtCm(pbn.canvasWMm);
  const hCm = fmtCm(pbn.canvasHMm);
  const orientPt = t.paperLandscape ? "Paisagem" : "Retrato";

  page.drawText(`Mapa de Montagem — Tela ${wCm} × ${hCm} cm`, {
    x: mx,
    y: topY - 4 * MM,
    size: 14.5,
    font: fontBold,
    color: rgb(0.13, 0.14, 0.16),
  });
  page.drawText(
    `${t.totalTiles} folhas ${t.paperId} ${orientPt} (${t.cols} colunas × ${t.rows} linhas) · Sobreposição de 1,2 cm · ${recipes.length} cores`,
    {
      x: mx,
      y: topY - 9.5 * MM,
      size: 8.2,
      font: fontReg,
      color: rgb(0.36, 0.36, 0.40),
    }
  );

  // Reserve bottom band for 10 cm calibration ruler + 3-step instructions
  const bottomBandH = 38 * MM;
  const mapMaxW = pageW - 2 * mx;
  const mapMaxH = topY - 15 * MM - (12 * MM + bottomBandH);
  const ratio = pbn.canvasWMm / pbn.canvasHMm;
  let mw = mapMaxW;
  let mh = mw / ratio;
  if (mh > mapMaxH) {
    mh = mapMaxH;
    mw = mh * ratio;
  }
  const mapX = (pageW - mw) / 2;
  const mapY = 12 * MM + bottomBandH + (mapMaxH - mh) / 2;

  // Draw preview image + crisp tile division overlay
  page.drawImage(paintedImg, { x: mapX, y: mapY, width: mw, height: mh });
  page.drawRectangle({
    x: mapX,
    y: mapY,
    width: mw,
    height: mh,
    borderColor: rgb(0.25, 0.25, 0.28),
    borderWidth: 1.0,
  });

  // Draw tile boxes & labels (using midpoints of seams for crisp visual grid)
  const sx = mw / pbn.canvasWMm;
  const sy = mh / pbn.canvasHMm;
  const halfOv = t.overlapMm / 2;

  for (const tile of t.tiles) {
    const xL = tile.hasLeft ? tile.xMm + halfOv : tile.xMm;
    const xR = tile.hasRight ? tile.xMm + tile.wMm - halfOv : tile.xMm + tile.wMm;
    const yT = tile.hasTop ? tile.yMm + halfOv : tile.yMm;
    const yB = tile.hasBottom ? tile.yMm + tile.hMm - halfOv : tile.yMm + tile.hMm;

    const rx = mapX + xL * sx;
    const rw = (xR - xL) * sx;
    const ry = mapY + (pbn.canvasHMm - yB) * sy;
    const rh = (yB - yT) * sy;

    page.drawRectangle({
      x: rx,
      y: ry,
      width: rw,
      height: rh,
      borderColor: rgb(1, 1, 1),
      borderWidth: 1.4,
    });
    page.drawRectangle({
      x: rx,
      y: ry,
      width: rw,
      height: rh,
      borderColor: rgb(0.72, 0.32, 0.20),
      borderWidth: 0.65,
    });

    // Centered white pill badge with tile code (A1, A2...)
    const bw = 11 * MM;
    const bh = 6.2 * MM;
    const bx = rx + (rw - bw) / 2;
    const by = ry + (rh - bh) / 2;
    drawRoundedRect(page, bx, by, bw, bh, 1.5 * MM, {
      fill: rgb(1, 1, 1),
      stroke: rgb(0.72, 0.32, 0.20),
      lineWidth: 0.7,
    });
    const tw = fontBold.widthOfTextAtSize(tile.code, 8.8);
    page.drawText(tile.code, {
      x: bx + (bw - tw) / 2,
      y: by + 1.9 * MM,
      size: 8.8,
      font: fontBold,
      color: rgb(0.14, 0.14, 0.16),
    });
  }

  // Bottom Card: 10 cm calibration ruler + short assembly steps
  const boxY = 10 * MM;
  const boxH = bottomBandH - 2 * MM;
  drawRoundedRect(page, mx, boxY, mapMaxW, boxH, 2.5 * MM, {
    fill: rgb(1, 1, 1),
    stroke: rgb(0.84, 0.82, 0.78),
    lineWidth: 0.55,
  });

  const rulerX = mx + 5 * MM;
  const rulerY = boxY + 6.5 * MM;
  page.drawText("Régua de conferência (10,0 cm exatos)", {
    x: rulerX,
    y: boxY + boxH - 6.5 * MM,
    size: 8.2,
    font: fontBold,
    color: rgb(0.16, 0.16, 0.18),
  });
  page.drawText("Meça abaixo com uma régua comum para confirmar impressão em 100%:", {
    x: rulerX,
    y: boxY + boxH - 11.2 * MM,
    size: 7.0,
    font: fontReg,
    color: rgb(0.42, 0.42, 0.46),
  });
  drawCalibrationRuler(page, rulerX, rulerY, fontReg, fontBold);

  // Instructions beside the ruler (if wide enough) or compact
  const instrX = rulerX + 108 * MM;
  if (mx + mapMaxW - instrX >= 58 * MM) {
    const instrW = mx + mapMaxW - instrX - 4 * MM;
    page.drawText("Como montar o molde 1:1", {
      x: instrX,
      y: boxY + boxH - 6.5 * MM,
      size: 8.2,
      font: fontBold,
      color: rgb(0.16, 0.22, 0.30),
    });
    const steps = [
      "1. Imprima todas as folhas em escala 100% (Tamanho Real).",
      "2. Alinhe as linhas tracejadas e cruzes (+) nas folhas vizinhas.",
      "3. Transfira para a tela com papel carbono ou use lado a lado.",
    ];
    let syTxt = boxY + boxH - 12 * MM;
    for (const st of steps) {
      const lns = wrapLines(st, fontReg, 6.8, instrW);
      for (const ln of lns) {
        if (syTxt < boxY + 3 * MM) break;
        page.drawText(ln, { x: instrX, y: syTxt, size: 6.8, font: fontReg, color: rgb(0.32, 0.33, 0.36) });
        syTxt -= 3.1 * MM;
      }
      syTxt -= 1.0 * MM;
    }
  }
}

/**
 * Draw one recipe card inside (cx, cy, colW, rowH).
 */
function drawRecipeCard(page, rec, cx, cy, colW, rowH, fontReg, fontBold, compact) {
  drawRoundedRect(page, cx, cy, colW, rowH, 1.8 * MM, {
    fill: rgb(1, 1, 1),
    stroke: rgb(0.86, 0.84, 0.80),
    lineWidth: 0.5,
  });

  const pad = compact ? 1.8 * MM : 2.1 * MM;
  const swS = Math.min(rowH - 2 * pad, compact ? 14 * MM : 17 * MM);
  const swX = cx + pad;
  const swY = cy + (rowH - swS) / 2;

  drawRoundedRect(page, swX, swY, swS, swS, 1.6 * MM, {
    fill: arrToPdfRgb(rec.target_rgb),
    stroke: rgb(0.70, 0.68, 0.65),
    lineWidth: 0.45,
  });

  const numFs = Math.min(compact ? 11.5 : 13, swS * 0.48);
  const numStr = String(rec.number);
  page.drawText(numStr, {
    x: swX + (swS - fontBold.widthOfTextAtSize(numStr, numFs)) / 2,
    y: swY + swS / 2 - numFs * 0.35,
    size: numFs,
    font: fontBold,
    color: isDarkRgb(rec.target_rgb) ? rgb(1, 1, 1) : rgb(0.12, 0.12, 0.14),
  });

  const tx = swX + swS + 2.5 * MM;
  const tw = cx + colW - tx - pad;
  const topLineY = cy + rowH - pad - (compact ? 2.8 * MM : 3.0 * MM);

  const nameFs = compact ? 7.6 : rowH >= 21 * MM ? 8.3 : 7.5;
  page.drawText(rec.name_pt, {
    x: tx,
    y: topLineY,
    size: nameFs,
    font: fontBold,
    color: rgb(0.12, 0.12, 0.15),
  });

  const metaFs = compact ? 5.9 : rowH >= 21 * MM ? 6.4 : 5.9;
  const metaStr = `${rec.area_pct.toFixed(1).replace(".", ",")}% · ${volumeHintPt(rec.area_pct)}`;
  page.drawText(metaStr, {
    x: cx + colW - pad - fontReg.widthOfTextAtSize(metaStr, metaFs),
    y: topLineY + 0.15 * MM,
    size: metaFs,
    font: fontReg,
    color: rgb(0.46, 0.46, 0.50),
  });

  const recFs = compact ? 6.8 : rowH >= 21 * MM ? 7.4 : 6.7;
  const lines = wrapLines(rec.recipe_text, fontReg, recFs, tw).slice(0, 2);
  const lineY = topLineY - (compact ? 3.5 * MM : rowH >= 21 * MM ? 4.0 * MM : 3.4 * MM);
  const lineStep = compact ? 2.8 * MM : rowH >= 21 * MM ? 3.2 * MM : 2.7 * MM;
  lines.forEach((ln, li) => {
    page.drawText(ln, {
      x: tx,
      y: lineY - li * lineStep,
      size: recFs,
      font: fontReg,
      color: rgb(0.18, 0.20, 0.24),
    });
  });

  const barH = compact ? 2.1 * MM : rowH >= 21 * MM ? 2.7 * MM : 2.2 * MM;
  const barY = cy + pad + (rowH >= 23 * MM ? 3.0 * MM : 0.4 * MM);
  let bx = tx;
  for (const ing of rec.ingredients) {
    let segW = Math.max(0.8 * MM, tw * (ing.pct / 100));
    segW = Math.min(segW, tx + tw - bx);
    if (segW <= 0) break;
    page.drawRectangle({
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

  if (rowH >= 23 * MM) {
    let tip = rec.tip_pt;
    while (fontReg.widthOfTextAtSize(tip, 5.7) > tw && tip.length > 10) tip = tip.slice(0, -4) + "...";
    page.drawText(tip, {
      x: tx,
      y: cy + pad + 0.2 * MM,
      size: 5.7,
      font: fontReg,
      color: rgb(0.45, 0.45, 0.48),
    });
  }
}

/**
 * Draw the 8 Base Tubes reference bar across full available width.
 */
function drawBaseTubesStrip(page, mx, stripY, availW, stripH, fontReg, fontBold, compact) {
  drawRoundedRect(page, mx, stripY, availW, stripH, 2.0 * MM, {
    fill: rgb(1, 1, 1),
    stroke: rgb(0.86, 0.84, 0.80),
    lineWidth: 0.5,
  });
  const labelW = compact ? 18 * MM : 24 * MM;
  page.drawText("TUBOS:", {
    x: mx + 2.5 * MM,
    y: stripY + stripH * 0.38,
    size: compact ? 6.2 : 7.0,
    font: fontBold,
    color: rgb(0.28, 0.28, 0.30),
  });

  const tubeStartX = mx + labelW;
  const tubeSlotW = (availW - labelW - 2 * MM) / PIGMENTS.length;
  const dotR = compact ? 2.0 * MM : 2.5 * MM;
  PIGMENTS.forEach((p, i) => {
    const tx = tubeStartX + i * tubeSlotW;
    page.drawCircle({
      x: tx + dotR + 0.6 * MM,
      y: stripY + stripH / 2,
      size: dotR,
      color: hexToPdfRgb(p.swatch_hex),
      borderColor: rgb(0.65, 0.65, 0.65),
      borderWidth: 0.4,
    });
    page.drawText(p.name_pt, {
      x: tx + dotR * 2 + 1.8 * MM,
      y: stripY + stripH * 0.52,
      size: compact ? 5.7 : 6.8,
      font: fontBold,
      color: rgb(0.15, 0.15, 0.17),
    });
    page.drawText(p.code, {
      x: tx + dotR * 2 + 1.8 * MM,
      y: stripY + stripH * 0.19,
      size: compact ? 5.2 : 5.9,
      font: fontReg,
      color: rgb(0.45, 0.45, 0.48),
    });
  });
}

/**
 * Build Recipe Guide page(s) sized natively for A4 Landscape (paginated, 12 cards/page)
 * or A3 Landscape (single spacious page).
 */
function buildRecipePages(pdfDoc, pbn, recipes, paintedImg, fontReg, fontBold) {
  const isA4 = pbn.tiling.paperId === "A4";
  const pageW = (isA4 ? 297 : 420) * MM;
  const pageH = (isA4 ? 210 : 297) * MM;
  const mx = (isA4 ? 11 : 13) * MM;
  const availW = pageW - 2 * mx;
  const topY = pageH - (isA4 ? 10 : 12) * MM;

  if (isA4) {
    // Paginated A4 Landscape: 2 columns × 6 rows = 12 spacious, legible cards per sheet!
    const perPage = 12;
    const totalRecipePages = Math.ceil(recipes.length / perPage);

    for (let rp = 0; rp < totalRecipePages; rp++) {
      const page = pdfDoc.addPage([pageW, pageH]);
      page.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: rgb(0.985, 0.981, 0.975) });

      const titleSuffix = totalRecipePages > 1 ? ` (${rp + 1}/${totalRecipePages})` : "";
      page.drawText(`Guia de Cores & Receitas de Mistura${titleSuffix}`, {
        x: mx,
        y: topY - 3.8 * MM,
        size: 13.0,
        font: fontBold,
        color: rgb(0.13, 0.14, 0.16),
      });
      page.drawText(
        "'1 parte' = qualquer medida igual (espátula ou gota); comece sempre pela tinta mais clara.",
        {
          x: mx,
          y: topY - 8.4 * MM,
          size: 7.4,
          font: fontReg,
          color: rgb(0.36, 0.36, 0.40),
        }
      );

      const badgeW = 48 * MM;
      drawRoundedRect(page, pageW - mx - badgeW, topY - 8.8 * MM, badgeW, 8.6 * MM, 2.0 * MM, {
        fill: rgb(0.18, 0.23, 0.31),
      });
      const badgeTxt = `${recipes.length} CORES · 8 TUBOS`;
      page.drawText(badgeTxt, {
        x: pageW - mx - badgeW + (badgeW - fontBold.widthOfTextAtSize(badgeTxt, 7.2)) / 2,
        y: topY - 5.4 * MM,
        size: 7.2,
        font: fontBold,
        color: rgb(1, 1, 1),
      });

      let gridTop = topY - 12 * MM;
      if (rp === 0) {
        const stripH = 9.0 * MM;
        const stripY = topY - 20.5 * MM;
        drawBaseTubesStrip(page, mx, stripY, availW, stripH, fontReg, fontBold, true);
        gridTop = stripY - 3.2 * MM;
      }

      const slice = recipes.slice(rp * perPage, (rp + 1) * perPage);
      const nCols = 2;
      const nRows = 6;
      const gapX = 3.5 * MM;
      const gapY = 2.2 * MM;
      const gridBot = 9.5 * MM;
      const availH = gridTop - gridBot;
      const colW = (availW - gapX) / nCols;
      const rowH = (availH - (nRows - 1) * gapY) / nRows;

      slice.forEach((rec, idx) => {
        const col = Math.floor(idx / nRows);
        const row = idx % nRows;
        const cx = mx + col * (colW + gapX);
        const cy = gridTop - (row + 1) * rowH - row * gapY;
        drawRecipeCard(page, rec, cx, cy, colW, rowH, fontReg, fontBold, true);
      });

      page.drawText(
        `Receitas de mistura (${rp + 1}/${totalRecipePages}) · Tela ${fmtCm(pbn.canvasWMm)} × ${fmtCm(pbn.canvasHMm)} cm`,
        { x: mx, y: 4.2 * MM, size: 6.4, font: fontReg, color: rgb(0.48, 0.48, 0.50) }
      );
    }
    return;
  }

  // Spacious single-page A3 Landscape layout
  const page2 = pdfDoc.addPage([pageW, pageH]);
  page2.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: rgb(0.985, 0.981, 0.975) });

  const badgeW = 62 * MM;
  page2.drawText("Guia de Cores & Receitas de Mistura", {
    x: mx,
    y: topY - 4.2 * MM,
    size: 15.5,
    font: fontBold,
    color: rgb(0.13, 0.14, 0.16),
  });
  page2.drawText(
    "'1 parte' = qualquer medida igual (ponta de espátula, gota ou pincelada); comece sempre pela tinta mais clara.",
    {
      x: mx,
      y: topY - 9.6 * MM,
      size: 8.1,
      font: fontReg,
      color: rgb(0.36, 0.36, 0.40),
    }
  );

  drawRoundedRect(page2, pageW - mx - badgeW, topY - 10.2 * MM, badgeW, 10.2 * MM, 2.5 * MM, {
    fill: rgb(0.18, 0.23, 0.31),
  });
  const badgeTxt = `${recipes.length} CORES · 8 TUBOS BASE`;
  page2.drawText(badgeTxt, {
    x: pageW - mx - badgeW + (badgeW - fontBold.widthOfTextAtSize(badgeTxt, 8.4)) / 2,
    y: topY - 6.2 * MM,
    size: 8.4,
    font: fontBold,
    color: rgb(1, 1, 1),
  });

  const stripY = topY - 23.5 * MM;
  const stripH = 10.5 * MM;
  drawBaseTubesStrip(page2, mx, stripY, availW, stripH, fontReg, fontBold, false);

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
    drawRecipeCard(page2, rec, cx, cy, colW, rowH, fontReg, fontBold, false);
  });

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
      ["1. Como medir 'partes'", "Use uma espátula ou tampa como medida padrão. '½ parte' é metade; '1 toque' ou 'gotinha' é só a ponta do pincel."],
      ["2. Comece sempre pelo claro", "Comece pelo Branco e junte os tons escuros aos poucos — é bem mais fácil escurecer do que clarear."],
      ["3. Cores por família", "As cores estão em sequência (Cremes → Pele → Rosados → Azuis/Cinzas → Escuros). Aproveite a base para o tom vizinho."],
      ["4. Ordem na tela", "Pinte fundo e peças maiores primeiro, depois roupas/cabelos e, por último, rostos, olhos e sorrisos."],
    ];
    const maxTW = sidebarW - 8 * MM;
    for (const [h, b] of tips) {
      if (ty < gridBot + 11 * MM) break;
      page2.drawText(h, { x: sbX + 4 * MM, y: ty, size: 7.4, font: fontBold, color: rgb(0.15, 0.16, 0.18) });
      ty -= 3.5 * MM;
      for (const ln of wrapLines(b, fontReg, 6.8, maxTW)) {
        if (ty < gridBot + 4 * MM) break;
        page2.drawText(ln, { x: sbX + 4 * MM, y: ty, size: 6.8, font: fontReg, color: rgb(0.32, 0.33, 0.36) });
        ty -= 3.0 * MM;
      }
      ty -= 1.5 * MM;
    }
  }

  page2.drawText(
    `Guia de Receitas · Tela ${fmtCm(pbn.canvasWMm)} × ${fmtCm(pbn.canvasHMm)} cm · Ajuste sutil a olho conforme a marca da tinta.`,
    { x: mx, y: 4.8 * MM, size: 6.9, font: fontReg, color: rgb(0.48, 0.48, 0.50) }
  );
}

/**
 * Final Page: Full Colored Reference Guide ("Gabarito Colorido") fitted to chosen A4 or A3 sheet.
 */
function buildColoredReferencePage(pdfDoc, pbn, recipes, paintedImg, fontReg, fontBold) {
  const t = pbn.tiling;
  const isLand = pbn.canvasWMm >= pbn.canvasHMm;
  const pW = (isLand ? t.paperLongMm : t.paperShortMm) * MM;
  const pH = (isLand ? t.paperShortMm : t.paperLongMm) * MM;

  const page = pdfDoc.addPage([pW, pH]);
  page.drawRectangle({ x: 0, y: 0, width: pW, height: pH, color: rgb(0.985, 0.981, 0.975) });

  const mx = 12 * MM;
  const topPad = 14 * MM;
  const botPad = 12 * MM;
  const maxW = pW - 2 * mx;
  const maxH = pH - topPad - botPad;
  const ratio = pbn.canvasWMm / pbn.canvasHMm;

  let refW = maxW;
  let refH = refW / ratio;
  if (refH > maxH) {
    refH = maxH;
    refW = refH * ratio;
  }
  const rx0 = (pW - refW) / 2;
  const ry0 = botPad + (maxH - refH) / 2;

  const leftEdge = Math.min(rx0, mx);
  const rightEdge = Math.max(rx0 + refW, pW - mx);
  const title = `Gabarito Colorido (${recipes.length} cores)`;
  const hint = `Tela ${fmtCm(pbn.canvasWMm)} × ${fmtCm(pbn.canvasHMm)} cm`;
  const titleFs = t.paperId === "A4" ? 10.5 : 12;

  page.drawText(title, {
    x: leftEdge,
    y: ry0 + refH + 3.6 * MM,
    size: titleFs,
    font: fontBold,
    color: rgb(0.14, 0.14, 0.16),
  });
  page.drawText(hint, {
    x: rightEdge - fontReg.widthOfTextAtSize(hint, 7.6),
    y: ry0 + refH + 4.0 * MM,
    size: 7.6,
    font: fontReg,
    color: rgb(0.42, 0.42, 0.46),
  });

  // Scale font proportionally so numbers stay readable even when a 70x50 cm canvas fits onto 1 A4 sheet
  const refScale = Math.max(0.55, Math.min(0.92, refW / (pbn.canvasWMm * MM)));
  page.drawImage(paintedImg, { x: rx0, y: ry0, width: refW, height: refH });
  drawVectorPbnLayer(page, pbn, fontReg, rx0, ry0, refW, refH, {
    lineGray: 0.50,
    lineWidth: 0.22,
    autoContrast: true,
    fontScale: refScale,
    placements: pbn.placements,
  });

  const footTxt = "Referência colorida para consultar ao lado da tela enquanto pinta.";
  page.drawText(footTxt, {
    x: leftEdge,
    y: 4.8 * MM,
    size: 6.8,
    font: fontReg,
    color: rgb(0.46, 0.46, 0.50),
  });
}

async function buildClientPdf(pbn, recipes, fontRegularBytes, fontBoldBytes) {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);
  const wCm = fmtCm(pbn.canvasWMm);
  const hCm = fmtCm(pbn.canvasHMm);
  pdfDoc.setTitle(`Pintura por Número — Tela ${wCm}×${hCm} cm (${recipes.length} cores)`);
  pdfDoc.setAuthor("Ateliê por Número");

  const fontReg = await pdfDoc.embedFont(fontRegularBytes, { subset: true });
  const fontBold = await pdfDoc.embedFont(fontBoldBytes, { subset: true });

  const paintedImg = await pdfDoc.embedPng(pbn.paintedPng);
  const tintedImg = pbn.tintedCanvas && pbn.tintedPng ? await pdfDoc.embedPng(pbn.tintedPng) : null;

  const t = pbn.tiling;
  const isTiled = t.totalTiles > 1;

  // 1. Assembly Map Page (when tiled across 2+ sheets)
  if (isTiled) {
    buildAssemblyMapPage(pdfDoc, pbn, recipes, paintedImg, fontReg, fontBold);
  }

  // 2. 1:1 Physical-Scale Vector Numbered Canvas Sheets (A1..Cn)
  const pageW = t.paperW * MM;
  const pageH = t.paperH * MM;
  const usableH = (t.paperH - t.marginTopMm - t.marginBotMm) * MM;

  for (let i = 0; i < t.tiles.length; i++) {
    const tile = t.tiles[i];
    const page = pdfDoc.addPage([pageW, pageH]);
    page.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: rgb(1, 1, 1) });

    const boxW = tile.wMm * MM;
    const boxH = tile.hMm * MM;
    const x0 = (pageW - boxW) / 2;
    const y0 = t.marginBotMm * MM + (usableH - boxH) / 2;

    if (isTiled) {
      // Crisp header with sheet code + mini locator grid
      const headY = pageH - 8.2 * MM;
      const badgeW = 19 * MM;
      drawRoundedRect(page, t.marginXMm * MM, headY - 1.4 * MM, badgeW, 6.2 * MM, 1.5 * MM, {
        fill: rgb(0.72, 0.32, 0.20),
      });
      const codeLbl = `Folha ${tile.code}`;
      page.drawText(codeLbl, {
        x: t.marginXMm * MM + (badgeW - fontBold.widthOfTextAtSize(codeLbl, 7.6)) / 2,
        y: headY + 0.5 * MM,
        size: 7.6,
        font: fontBold,
        color: rgb(1, 1, 1),
      });
      page.drawText(
        `Tela ${wCm} × ${hCm} cm · Escala 1:1 (100%) · ${recipes.length} cores · Linha tracejada = encaixe`,
        {
          x: t.marginXMm * MM + badgeW + 3 * MM,
          y: headY + 0.6 * MM,
          size: 7.2,
          font: fontReg,
          color: rgb(0.36, 0.36, 0.40),
        }
      );
      drawMiniGridLocator(page, pageW - t.marginXMm * MM, pageH - 3.5 * MM, t.cols, t.rows, tile.col, tile.row);
    } else {
      drawCropMarks(page, x0, y0, boxW, boxH);
    }

    drawVectorPbnLayer(page, pbn, fontReg, x0, y0, boxW, boxH, {
      tile,
      tintedImg,
      placements: pbn.tilePlacements[i] || pbn.placements,
      // High-contrast decal-friendly ink for canvas reference
      lineGray: isTiled ? 0.40 : 0.48,
      lineWidth: isTiled ? 0.44 : 0.40,
      textGray: isTiled ? 0.24 : 0.32,
      fontScale: 1.0,
    });

    if (isTiled) {
      drawTileSeamGuides(page, tile, t, x0, y0, boxW, boxH, fontReg, fontBold);
    } else {
      const footCol = rgb(0.45, 0.45, 0.45);
      const leftTxt = `Pintura por Número · Tela ${wCm} × ${hCm} cm · ${recipes.length} cores · Imprimir em 100%`;
      page.drawText(leftTxt, {
        x: t.marginXMm * MM,
        y: 4.5 * MM,
        size: 7.0,
        font: fontReg,
        color: footCol,
      });
    }
  }

  // 3. Mixing Recipe Guide Pages (A4 paginated or A3 single page)
  buildRecipePages(pdfDoc, pbn, recipes, paintedImg, fontReg, fontBold);

  // 4. Final Page: Full Colored Reference Guide on chosen paper atom
  buildColoredReferencePage(pdfDoc, pbn, recipes, paintedImg, fontReg, fontBold);

  const bytes = await pdfDoc.save();
  return { bytes, totalPages: pdfDoc.getPageCount() };
}

module.exports = { buildClientPdf };
