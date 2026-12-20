"use strict";

/**
 * 1:1 Physical Canvas-to-Paper Tiling Calculator (A4 / A3).
 *
 * Automatically tests Portrait vs Landscape orientations of the chosen paper atom
 * to minimize the number of printed sheets while guaranteeing:
 *  - Exact 1:1 physical scale (1 mm in PDF = 1 mm on physical canvas)
 *  - Balanced tile dimensions across all columns and rows (no awkward tiny slivers)
 *  - Exact 12 mm overlap across every interior seam for effortless alignment
 */

const PAPER_SIZES_MM = {
  A4: { id: "A4", label: "A4", shortMm: 210, longMm: 297 },
  A3: { id: "A3", label: "A3", shortMm: 297, longMm: 420 },
};

const MARGIN_X_MM = 10;
const MARGIN_TOP_MM = 15;
const MARGIN_BOT_MM = 11;
const OVERLAP_MM = 12;

function rowLetter(r) {
  let s = "";
  let n = r;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

function evalOrientation(canvasWMm, canvasHMm, paperW, paperH, overlapMm) {
  const usableW = paperW - 2 * MARGIN_X_MM;
  const usableH = paperH - MARGIN_TOP_MM - MARGIN_BOT_MM;

  const cols =
    canvasWMm <= usableW + 0.05
      ? 1
      : 1 + Math.ceil((canvasWMm - usableW) / (usableW - overlapMm));
  const rows =
    canvasHMm <= usableH + 0.05
      ? 1
      : 1 + Math.ceil((canvasHMm - usableH) / (usableH - overlapMm));

  const tileW = cols === 1 ? canvasWMm : (canvasWMm + (cols - 1) * overlapMm) / cols;
  const tileH = rows === 1 ? canvasHMm : (canvasHMm + (rows - 1) * overlapMm) / rows;

  const count = cols * rows;
  const paperLandscape = paperW >= paperH;
  const canvasLandscape = canvasWMm >= canvasHMm;
  const orientationMatches = paperLandscape === canvasLandscape;
  const waste = count * paperW * paperH - canvasWMm * canvasHMm;

  return {
    paperW,
    paperH,
    paperLandscape,
    usableW,
    usableH,
    cols,
    rows,
    count,
    tileW,
    tileH,
    orientationMatches,
    waste,
  };
}

/**
 * Compute optimal 1:1 tiling layout for canvasWMm x canvasHMm on paperId ("A4" or "A3").
 */
function computeTilingLayout(canvasWMm, canvasHMm, paperId = "A4") {
  const paper = PAPER_SIZES_MM[paperId] || PAPER_SIZES_MM.A4;
  const ov = OVERLAP_MM;

  const candPort = evalOrientation(canvasWMm, canvasHMm, paper.shortMm, paper.longMm, ov);
  const candLand = evalOrientation(canvasWMm, canvasHMm, paper.longMm, paper.shortMm, ov);

  let best = candPort;
  if (
    candLand.count < candPort.count ||
    (candLand.count === candPort.count &&
      candLand.orientationMatches &&
      !candPort.orientationMatches) ||
    (candLand.count === candPort.count &&
      candLand.orientationMatches === candPort.orientationMatches &&
      candLand.waste < candPort.waste)
  ) {
    best = candLand;
  }

  const stepX = best.cols === 1 ? best.tileW : best.tileW - ov;
  const stepY = best.rows === 1 ? best.tileH : best.tileH - ov;

  const tiles = [];
  for (let r = 0; r < best.rows; r++) {
    for (let c = 0; c < best.cols; c++) {
      const xMm = c * stepX;
      const yMm = r * stepY;
      const code = `${rowLetter(r)}${c + 1}`;
      tiles.push({
        row: r,
        col: c,
        code,
        xMm,
        yMm,
        wMm: best.tileW,
        hMm: best.tileH,
        hasLeft: c > 0,
        hasRight: c < best.cols - 1,
        hasTop: r > 0,
        hasBottom: r < best.rows - 1,
        leftCode: c > 0 ? `${rowLetter(r)}${c}` : null,
        rightCode: c < best.cols - 1 ? `${rowLetter(r)}${c + 2}` : null,
        topCode: r > 0 ? `${rowLetter(r - 1)}${c + 1}` : null,
        bottomCode: r < best.rows - 1 ? `${rowLetter(r + 1)}${c + 1}` : null,
      });
    }
  }

  return {
    paperId: paper.id,
    paperShortMm: paper.shortMm,
    paperLongMm: paper.longMm,
    paperW: best.paperW,
    paperH: best.paperH,
    paperLandscape: best.paperLandscape,
    marginXMm: MARGIN_X_MM,
    marginTopMm: MARGIN_TOP_MM,
    marginBotMm: MARGIN_BOT_MM,
    overlapMm: ov,
    canvasWMm,
    canvasHMm,
    cols: best.cols,
    rows: best.rows,
    totalTiles: best.count,
    tileW: best.tileW,
    tileH: best.tileH,
    tiles,
  };
}

module.exports = {
  PAPER_SIZES_MM,
  OVERLAP_MM,
  computeTilingLayout,
};
