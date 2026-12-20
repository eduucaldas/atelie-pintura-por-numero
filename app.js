"use strict";

(() => {
  const PREVIEW_MAX_DIM = 440;
  const PAPER_MM = {
    A4: { shortMm: 210, longMm: 297 },
    A3: { shortMm: 297, longMm: 420 },
  };
  const OVERLAP_MM = 12;

  const state = {
    step: 1,
    photoId: 0,
    sourceImg: null,
    sourceUrl: null,
    framedPreviewUrl: null,
    resultUrls: { painted: null, outline: null, pdf: null },
    nColors: 20,
    colorStyle: "natural",
    styleIntensity: 80,
    rotate: 0,
    canvasWCm: 50,
    canvasHCm: 40,
    cropOffsetX: 0.5,
    cropOffsetY: 0.4,
    paperId: "A4",
    tintedCanvas: false,
    outlineZoom: 100,
    basePigments: [],
    worker: null,
    busyFinal: false,
    // Live preview worker coordination
    workerPhotoKey: null,
    previewInFlight: false,
    pendingPreview: null,
    previewReqSeq: 0,
    latestAppliedReqId: 0,
    sliderDebounceTimer: null,
    hasPaintedPreview: false,
    lastPreviewPaletteCount: 20,
  };

  // Elements
  const stepperNav = document.getElementById("stepperNav");
  const stepperItems = document.querySelectorAll(".stepper-item");
  const errorBanner = document.getElementById("errorBanner");

  const howOpenBtn = document.getElementById("howOpenBtn");
  const howDialog = document.getElementById("howDialog");
  const howCloseBtn = document.getElementById("howCloseBtn");

  const photoInput = document.getElementById("photoInput");
  const dropzone = document.getElementById("dropzone");

  const step1Section = document.getElementById("step1Section");
  const step2Section = document.getElementById("step2Section");
  const step3Section = document.getElementById("step3Section");
  const progressSection = document.getElementById("progressSection");
  const resultsSection = document.getElementById("resultsSection");

  // Step 2 Live Comparison elements
  const liveStatusPill = document.getElementById("liveStatusPill");
  const liveStatusText = document.getElementById("liveStatusText");
  const liveCompareBox = document.getElementById("liveCompareBox");
  const liveOriginalImg = document.getElementById("liveOriginalImg");
  const livePaintedWrap = document.getElementById("livePaintedWrap");
  const livePaintedCanvas = document.getElementById("livePaintedCanvas");
  const liveCompareHandle = document.getElementById("liveCompareHandle");
  const liveCompareRange = document.getElementById("liveCompareRange");
  const livePaletteWrap = document.getElementById("livePaletteWrap");
  const livePaletteStrip = document.getElementById("livePaletteStrip");
  const rotateRightBtn = document.getElementById("rotateRightBtn");

  // Step 2 Painting controls
  const styleChips = document.querySelectorAll("#styleChipsRow .style-chip");
  const intensityGroup = document.getElementById("intensityGroup");
  const intensitySlider = document.getElementById("intensitySlider");
  const intensityValue = document.getElementById("intensityValue");
  const colorsSlider = document.getElementById("colorsSlider");
  const colorsValue = document.getElementById("colorsValue");
  const goToStep3Btn = document.getElementById("goToStep3Btn");

  // Step 3 Print & PDF controls
  const backToStep2Btn = document.getElementById("backToStep2Btn");
  const printPreviewCanvas = document.getElementById("printPreviewCanvas");
  const cropHintText = document.getElementById("cropHintText");
  const approvedSummaryText = document.getElementById("approvedSummaryText");
  const canvasPresetBtns = document.querySelectorAll("#canvasPresetRow .chip-btn");
  const canvasWidthInput = document.getElementById("canvasWidthInput");
  const canvasHeightInput = document.getElementById("canvasHeightInput");
  const paperBtns = document.querySelectorAll("[data-paper]");
  const tilingSummary = document.getElementById("tilingSummary");
  const tintedBtns = document.querySelectorAll("[data-tinted]");
  const generateBtn = document.getElementById("generateBtn");

  // Progress elements
  const progressMessage = document.getElementById("progressMessage");
  const progressBar = document.getElementById("progressBar");
  const progressPct = document.getElementById("progressPct");

  // Results elements
  const resultHeading = document.getElementById("resultHeading");
  const resultStats = document.getElementById("resultStats");
  const downloadPdfBtn = document.getElementById("downloadPdfBtn");
  const viewPdfBtn = document.getElementById("viewPdfBtn");

  const tabBtns = document.querySelectorAll(".tab-btn");
  const panelPainted = document.getElementById("panelPainted");
  const panelOutline = document.getElementById("panelOutline");
  const panelCompare = document.getElementById("panelCompare");
  const resultPaintedImg = document.getElementById("resultPaintedImg");
  const resultOutlineImg = document.getElementById("resultOutlineImg");
  const outlineZoomBox = document.getElementById("outlineZoomBox");
  const zoomControls = document.getElementById("zoomControls");
  const zoomInBtn = document.getElementById("zoomInBtn");
  const zoomOutBtn = document.getElementById("zoomOutBtn");
  const zoomLabel = document.getElementById("zoomLabel");

  const compareBeforeImg = document.getElementById("compareBeforeImg");
  const compareAfterImg = document.getElementById("compareAfterImg");
  const compareBeforeWrap = document.getElementById("compareBeforeWrap");
  const compareHandle = document.getElementById("compareHandle");
  const compareRange = document.getElementById("compareRange");

  const baseTubesStrip = document.getElementById("baseTubesStrip");
  const recipesGrid = document.getElementById("recipesGrid");

  // Register offline Service Worker when hosted over http(s)
  if (
    "serviceWorker" in navigator &&
    (location.protocol === "https:" ||
      location.hostname === "localhost" ||
      location.hostname === "127.0.0.1")
  ) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  // How It Works Modal
  howOpenBtn.addEventListener("click", () => {
    if (typeof howDialog.showModal === "function") {
      howDialog.showModal();
    } else {
      howDialog.setAttribute("open", "");
    }
  });
  howCloseBtn.addEventListener("click", () => howDialog.close());
  howDialog.addEventListener("click", (e) => {
    if (e.target === howDialog) howDialog.close();
  });

  function revokeUrl(url) {
    if (url && url.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }
  }

  function revokeResultUrls() {
    revokeUrl(state.resultUrls.painted);
    revokeUrl(state.resultUrls.outline);
    revokeUrl(state.resultUrls.pdf);
    state.resultUrls = { painted: null, outline: null, pdf: null };
  }

  function currentPhotoKey() {
    return `${state.photoId}:${state.rotate}`;
  }

  function isOrientedPhotoLandscape() {
    if (!state.sourceImg) return true;
    const nw = state.sourceImg.naturalWidth || state.sourceImg.width;
    const nh = state.sourceImg.naturalHeight || state.sourceImg.height;
    const swap = state.rotate % 180 !== 0;
    return (swap ? nh : nw) >= (swap ? nw : nh);
  }

  function clampDimCm(v, fallback) {
    const n = Number(String(v).replace(",", "."));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(15, Math.min(150, Math.round(n * 10) / 10));
  }

  function fmtCm(cm) {
    const r = Math.round(cm * 10) / 10;
    return Number.isInteger(r) ? String(r) : r.toFixed(1).replace(".", ",");
  }

  function rowLetter(r) {
    let s = "";
    let n = r;
    do {
      s = String.fromCharCode(65 + (n % 26)) + s;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return s;
  }

  // Exact mirror of src/tiling.js for instant live Step 3 blueprint & sheet-count feedback
  function estimateTiling(wCm, hCm, paperId, nColors) {
    const paper = PAPER_MM[paperId] || PAPER_MM.A4;
    const wMm = wCm * 10;
    const hMm = hCm * 10;
    const evalCand = (pW, pH) => {
      const uW = pW - 20;
      const uH = pH - 26;
      const cols = wMm <= uW + 0.05 ? 1 : 1 + Math.ceil((wMm - uW) / (uW - OVERLAP_MM));
      const rows = hMm <= uH + 0.05 ? 1 : 1 + Math.ceil((hMm - uH) / (uH - OVERLAP_MM));
      const tileW = cols === 1 ? wMm : (wMm + (cols - 1) * OVERLAP_MM) / cols;
      const tileH = rows === 1 ? hMm : (hMm + (rows - 1) * OVERLAP_MM) / rows;
      const count = cols * rows;
      const match = (pW >= pH) === (wMm >= hMm);
      const waste = count * pW * pH - wMm * hMm;
      return { cols, rows, count, tileW, tileH, match, waste, landscape: pW >= pH };
    };
    const pCand = evalCand(paper.shortMm, paper.longMm);
    const lCand = evalCand(paper.longMm, paper.shortMm);
    let best = pCand;
    if (
      lCand.count < pCand.count ||
      (lCand.count === pCand.count && lCand.match && !pCand.match) ||
      (lCand.count === pCand.count && lCand.match === pCand.match && lCand.waste < pCand.waste)
    ) {
      best = lCand;
    }
    const mapPages = best.count > 1 ? 1 : 0;
    const recipePages = paperId === "A4" ? Math.ceil(nColors / 12) : 1;
    const refPages = 1;
    return {
      ...best,
      wMm,
      hMm,
      totalPages: mapPages + best.count + recipePages + refPages,
    };
  }

  function syncCanvasPresetsOrientation(forceMatchDimensions = false) {
    const land = isOrientedPhotoLandscape();
    canvasPresetBtns.forEach((btn) => {
      const sh = Number(btn.dataset.short);
      const lg = Number(btn.dataset.long);
      const w = land ? lg : sh;
      const h = land ? sh : lg;
      btn.dataset.w = String(w);
      btn.dataset.h = String(h);
      btn.textContent = `${w}×${h}`;
    });

    if (forceMatchDimensions) {
      const curShort = Math.min(state.canvasWCm, state.canvasHCm);
      const curLong = Math.max(state.canvasWCm, state.canvasHCm);
      state.canvasWCm = land ? curLong : curShort;
      state.canvasHCm = land ? curShort : curLong;
      canvasWidthInput.value = String(state.canvasWCm);
      canvasHeightInput.value = String(state.canvasHCm);
    }

    syncPresetActiveChip();
    updateTilingSummary();
  }

  function syncPresetActiveChip() {
    canvasPresetBtns.forEach((btn) => {
      const w = Number(btn.dataset.w);
      const h = Number(btn.dataset.h);
      const match = Math.abs(state.canvasWCm - w) < 0.05 && Math.abs(state.canvasHCm - h) < 0.05;
      btn.classList.toggle("active", match);
    });
  }

  function activeStyleLabel() {
    const btn = Array.from(styleChips).find((b) => b.dataset.style === state.colorStyle);
    return btn ? btn.textContent.trim() : "";
  }

  function updateTilingSummary() {
    const colCount = state.hasPaintedPreview ? state.lastPreviewPaletteCount : state.nColors;
    const est = estimateTiling(state.canvasWCm, state.canvasHCm, state.paperId, colCount);
    const sizeLabel = `${fmtCm(state.canvasWCm)}×${fmtCm(state.canvasHCm)}\u00A0cm`;
    approvedSummaryText.textContent =
      state.colorStyle && state.colorStyle !== "natural"
        ? `${activeStyleLabel()} · ${sizeLabel}`
        : `${colCount} cores · ${sizeLabel}`;
    if (est.count === 1) {
      tilingSummary.innerHTML = `<strong>1 folha ${state.paperId} (sem emendas)</strong> · ${est.totalPages} páginas no total`;
    } else {
      tilingSummary.innerHTML = `<strong>${est.count} folhas ${state.paperId} (${est.cols}×${est.rows})</strong> · ${est.totalPages} páginas no total`;
    }
    drawPrintBlueprint(est);
  }

  function drawRoundedRectCtx(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function computeBlueprintMetrics(srcW, srcH) {
    const targetRatio = state.canvasWCm / Math.max(1, state.canvasHCm);
    const srcRatio = srcW / Math.max(1, srcH);
    let cx = 0, cy = 0, cw = srcW, ch = srcH;
    let panAxis = null;

    if (srcRatio > targetRatio + 0.006) {
      cw = srcH * targetRatio;
      cx = (srcW - cw) * state.cropOffsetX;
      panAxis = "x";
    } else if (srcRatio < targetRatio - 0.006) {
      ch = srcW / targetRatio;
      cy = (srcH - ch) * state.cropOffsetY;
      panAxis = "y";
    }
    return { cx, cy, cw, ch, panAxis };
  }

  /**
   * Draw live Step 3 blueprint showing:
   *  1) Full painted artwork with dimmed crop zones outside the chosen canvas aspect ratio
   *  2) Exact A4/A3 sheet split seams + A1..Cn labels inside the active canvas frame
   */
  function drawPrintBlueprint(estOverride = null) {
    const src =
      state.hasPaintedPreview && livePaintedCanvas.width > 0
        ? livePaintedCanvas
        : liveOriginalImg.complete && liveOriginalImg.naturalWidth > 0
        ? liveOriginalImg
        : null;
    if (!src) return;

    const srcW = src.width || src.naturalWidth;
    const srcH = src.height || src.naturalHeight;
    if (!srcW || !srcH) return;

    const scale = 2; // HiDPI sharp vector overlays
    const W = srcW * scale;
    const H = srcH * scale;
    if (printPreviewCanvas.width !== W || printPreviewCanvas.height !== H) {
      printPreviewCanvas.width = W;
      printPreviewCanvas.height = H;
    }

    const ratio = srcW / Math.max(1, srcH);
    printPreviewCanvas.style.width = `min(100%, calc(var(--bp-max-h) * ${ratio.toFixed(4)}))`;

    const ctx = printPreviewCanvas.getContext("2d");
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(src, 0, 0, W, H);

    const { cx, cy, cw, ch, panAxis } = computeBlueprintMetrics(W, H);
    const hasCrop = panAxis !== null;

    printPreviewCanvas.classList.toggle("is-pannable-x", panAxis === "x");
    printPreviewCanvas.classList.toggle("is-pannable-y", panAxis === "y");
    cropHintText.classList.toggle("hidden", !hasCrop);

    // 1. Dim cropped-out strips so Mom clearly sees what gets cut!
    if (hasCrop) {
      ctx.fillStyle = "rgba(18, 14, 11, 0.64)";
      if (panAxis === "x") {
        if (cx > 0.5) ctx.fillRect(0, 0, cx, H);
        const rx = cx + cw;
        if (rx < W - 0.5) ctx.fillRect(rx, 0, W - rx, H);
      } else {
        if (cy > 0.5) ctx.fillRect(0, 0, W, cy);
        const by = cy + ch;
        if (by < H - 0.5) ctx.fillRect(0, by, W, H - by);
      }
    }

    // 2. Draw exact A4 / A3 tile splits inside the active canvas crop frame
    const colCount = state.hasPaintedPreview ? state.lastPreviewPaletteCount : state.nColors;
    const est = estOverride || estimateTiling(state.canvasWCm, state.canvasHCm, state.paperId, colCount);
    const halfOv = OVERLAP_MM / 2;
    const stepX = est.cols === 1 ? est.tileW : est.tileW - OVERLAP_MM;
    const stepY = est.rows === 1 ? est.tileH : est.tileH - OVERLAP_MM;

    if (est.count > 1) {
      // Interior vertical seam lines
      for (let c = 1; c < est.cols; c++) {
        const seamMm = c * stepX + halfOv;
        const sx = cx + (seamMm / est.wMm) * cw;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(sx, cy);
        ctx.lineTo(sx, cy + ch);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.setLineDash([10, 7]);
        ctx.strokeStyle = "#B85233";
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.restore();
      }

      // Interior horizontal seam lines
      for (let r = 1; r < est.rows; r++) {
        const seamMm = r * stepY + halfOv;
        const sy = cy + (seamMm / est.hMm) * ch;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cx, sy);
        ctx.lineTo(cx + cw, sy);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.setLineDash([10, 7]);
        ctx.strokeStyle = "#B85233";
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.restore();
      }

      // Centered white sheet badges (A1, A2, B1, B2...)
      const minCell = Math.min(cw / est.cols, ch / est.rows);
      const fontSize = Math.max(18, Math.min(28, Math.round(minCell * 0.24)));
      ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", -apple-system, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      for (let r = 0; r < est.rows; r++) {
        const y0Mm = r === 0 ? 0 : r * stepY + halfOv;
        const y1Mm = r === est.rows - 1 ? est.hMm : (r + 1) * stepY + halfOv;
        for (let c = 0; c < est.cols; c++) {
          const x0Mm = c === 0 ? 0 : c * stepX + halfOv;
          const x1Mm = c === est.cols - 1 ? est.wMm : (c + 1) * stepX + halfOv;

          const tx = cx + (((x0Mm + x1Mm) * 0.5) / est.wMm) * cw;
          const ty = cy + (((y0Mm + y1Mm) * 0.5) / est.hMm) * ch;
          const code = `${rowLetter(r)}${c + 1}`;
          const tw = ctx.measureText(code).width;
          const pw = tw + fontSize * 0.95;
          const ph = fontSize * 1.48;

          ctx.save();
          ctx.shadowColor = "rgba(0, 0, 0, 0.26)";
          ctx.shadowBlur = 8;
          ctx.shadowOffsetY = 2;
          drawRoundedRectCtx(ctx, tx - pw / 2, ty - ph / 2, pw, ph, ph * 0.35);
          ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
          ctx.fill();
          ctx.restore();

          drawRoundedRectCtx(ctx, tx - pw / 2, ty - ph / 2, pw, ph, ph * 0.35);
          ctx.strokeStyle = "#B85233";
          ctx.lineWidth = 2;
          ctx.stroke();

          ctx.fillStyle = "#221E1A";
          ctx.fillText(code, tx, ty + 1);
        }
      }
    }

    // 3. Active canvas outer frame (crisp white + terracotta accent)
    ctx.save();
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 4;
    ctx.strokeRect(cx + 2, cy + 2, cw - 4, ch - 4);
    ctx.strokeStyle = "#B85233";
    ctx.lineWidth = 2;
    ctx.strokeRect(cx + 2, cy + 2, cw - 4, ch - 4);
    ctx.restore();
  }

  // Interactive drag-to-reframe on the Step 3 blueprint canvas (touch + mouse)
  let dragState = null;
  printPreviewCanvas.addEventListener("pointerdown", (e) => {
    const W = printPreviewCanvas.width;
    const H = printPreviewCanvas.height;
    if (!W || !H) return;
    const { cw, ch, panAxis } = computeBlueprintMetrics(W, H);
    if (!panAxis) return;

    const rect = printPreviewCanvas.getBoundingClientRect();
    dragState = {
      pointerId: e.pointerId,
      panAxis,
      startX: e.clientX,
      startY: e.clientY,
      startOffsetX: state.cropOffsetX,
      startOffsetY: state.cropOffsetY,
      slackPxX: ((W - cw) / W) * rect.width,
      slackPxY: ((H - ch) / H) * rect.height,
    };
    try {
      printPreviewCanvas.setPointerCapture(e.pointerId);
    } catch (_) {}
  });

  printPreviewCanvas.addEventListener("pointermove", (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    if (dragState.panAxis === "x" && dragState.slackPxX > 1) {
      const dx = e.clientX - dragState.startX;
      state.cropOffsetX = Math.max(0, Math.min(1, dragState.startOffsetX + dx / dragState.slackPxX));
      drawPrintBlueprint();
    } else if (dragState.panAxis === "y" && dragState.slackPxY > 1) {
      const dy = e.clientY - dragState.startY;
      state.cropOffsetY = Math.max(0, Math.min(1, dragState.startOffsetY + dy / dragState.slackPxY));
      drawPrintBlueprint();
    }
  });

  function endBlueprintDrag(e) {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    try {
      printPreviewCanvas.releasePointerCapture(e.pointerId);
    } catch (_) {}
    dragState = null;
  }
  printPreviewCanvas.addEventListener("pointerup", endBlueprintDrag);
  printPreviewCanvas.addEventListener("pointercancel", endBlueprintDrag);

  function showError(msg) {
    if (!msg) {
      errorBanner.classList.add("hidden");
      errorBanner.textContent = "";
      return;
    }
    errorBanner.textContent = msg;
    errorBanner.classList.remove("hidden");
  }

  function setLiveUpdating(isUpdating, text = "Atualizando…") {
    liveStatusText.textContent = text;
    liveStatusPill.classList.toggle("hidden", !isUpdating);
  }

  function setProgress(pct, msg) {
    const p = Math.max(4, Math.min(100, Math.round(pct)));
    progressBar.style.width = `${p}%`;
    progressPct.textContent = `${p}%`;
    if (msg) progressMessage.textContent = msg;
  }

  function updateStepper(activeStep) {
    const hasPhoto = Boolean(state.sourceImg);
    stepperNav.classList.toggle("hidden", !hasPhoto && activeStep === 1);
    stepperItems.forEach((btn) => {
      const s = parseInt(btn.dataset.step, 10);
      const isCurrent = s === activeStep && state.step <= 3;
      const isDone = hasPhoto && (state.step > 3 || s < activeStep);
      btn.classList.toggle("active", isCurrent);
      btn.classList.toggle("done", isDone);
      btn.disabled = s > 1 && !hasPhoto;
      if (isCurrent) btn.setAttribute("aria-current", "step");
      else btn.removeAttribute("aria-current");
    });
  }

  function goToStep(stepNum, scrollTop = true) {
    state.step = stepNum;
    showError("");

    step1Section.classList.toggle("hidden", stepNum !== 1);
    step2Section.classList.toggle("hidden", stepNum !== 2);
    step3Section.classList.toggle("hidden", stepNum !== 3);
    progressSection.classList.toggle("hidden", stepNum !== 4);
    resultsSection.classList.toggle("hidden", stepNum !== 5);

    updateStepper(Math.min(3, stepNum));

    if (stepNum === 3) {
      updateApprovedSummary();
    }

    if (scrollTop) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  stepperItems.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.busyFinal) return;
      const s = parseInt(btn.dataset.step, 10);
      if (s === 1) {
        goToStep(1);
      } else if (state.sourceImg) {
        goToStep(s);
      }
    });
  });

  function updateApprovedSummary() {
    syncCanvasPresetsOrientation(false);
  }

  function renderBaseTubes() {
    baseTubesStrip.innerHTML = "";
    state.basePigments.forEach((p) => {
      const pill = document.createElement("span");
      pill.className = "tube-pill";
      pill.innerHTML = `<span class="tube-dot" style="background:${p.swatch_hex}"></span>${p.name_pt}`;
      baseTubesStrip.appendChild(pill);
    });
  }

  function ensureWorker() {
    if (state.worker) return state.worker;
    const worker = new Worker("./worker.bundle.js");
    worker.onmessage = handleWorkerMessage;
    worker.onerror = (ev) => {
      state.previewInFlight = false;
      state.pendingPreview = null;
      state.workerPhotoKey = null;
      setLiveUpdating(false);
      if (state.busyFinal) {
        state.busyFinal = false;
        generateBtn.disabled = false;
        goToStep(3);
      }
      showError(
        (ev && ev.message) || "Não foi possível processar a foto. Tente novamente."
      );
      try {
        worker.terminate();
      } catch (_) {}
      state.worker = null;
    };
    state.worker = worker;
    worker.postMessage({ type: "getConfig" });
    return worker;
  }

  function handleWorkerMessage(event) {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === "config") {
      state.basePigments = msg.basePigments || [];
      renderBaseTubes();
      return;
    }

    if (msg.type === "previewNeedImage") {
      state.previewInFlight = false;
      state.workerPhotoKey = null;
      requestLivePreview(true);
      return;
    }

    if (msg.type === "previewError") {
      state.previewInFlight = false;
      setLiveUpdating(false);
      flushPendingPreview();
      return;
    }

    if (msg.type === "previewDone") {
      state.previewInFlight = false;
      const expectedKey = currentPhotoKey();
      if (msg.photoKey === expectedKey && msg.requestId >= state.latestAppliedReqId) {
        state.latestAppliedReqId = msg.requestId;
        state.hasPaintedPreview = true;
        state.lastPreviewPaletteCount = msg.nColors;

        livePaintedCanvas.width = msg.width;
        livePaintedCanvas.height = msg.height;
        const ctx = livePaintedCanvas.getContext("2d");
        const imgData = new ImageData(
          new Uint8ClampedArray(msg.rgbaBuffer),
          msg.width,
          msg.height
        );
        ctx.putImageData(imgData, 0, 0);

        livePaintedWrap.classList.remove("hidden");
        liveCompareHandle.classList.remove("hidden");
        renderLivePalette(msg.paletteHexes || []);

        if (!state.pendingPreview) {
          setLiveUpdating(false);
        }

        if (state.step === 3) {
          updateApprovedSummary();
        }
      }
      flushPendingPreview();
      return;
    }

    if (msg.type === "progress") {
      setProgress(msg.progress || 10, msg.message);
      return;
    }

    if (msg.type === "error") {
      state.busyFinal = false;
      generateBtn.disabled = false;
      goToStep(3);
      showError(msg.error || "Não foi possível gerar o PDF. Tente novamente.");
      return;
    }

    if (msg.type === "done") {
      state.busyFinal = false;
      setProgress(100, "Pronto!");
      renderResults(msg);
    }
  }

  try {
    ensureWorker();
  } catch (_) {}

  function renderLivePalette(hexes) {
    livePaletteStrip.innerHTML = "";
    if (!hexes.length) {
      livePaletteWrap.classList.add("hidden");
      return;
    }
    hexes.forEach((hex, idx) => {
      const dot = document.createElement("span");
      dot.className = "live-swatch";
      dot.style.background = hex;
      dot.title = `Cor ${idx + 1}`;
      livePaletteStrip.appendChild(dot);
    });
    livePaletteWrap.classList.remove("hidden");
  }

  /**
   * Rotate photo and optionally center-crop to exact targetAspect (canvasW / canvasH).
   */
  function extractWorkingRgb(
    img,
    deg,
    maxDim,
    includeDataUrl = true,
    targetAspect = null,
    cropOffsetX = 0.5,
    cropOffsetY = 0.4
  ) {
    const normDeg = ((deg % 360) + 360) % 360;
    const swap = normDeg === 90 || normDeg === 270;
    const nw = img.naturalWidth || img.width;
    const nh = img.naturalHeight || img.height;

    // First orient cleanly onto intermediate canvas (capped for mobile Safari RAM safety)
    const cap = targetAspect ? Math.min(2200, Math.round(maxDim * 1.6)) : maxDim;
    const scale = Math.min(1, cap / Math.max(nw, nh));
    const sw = Math.max(1, Math.round(nw * scale));
    const sh = Math.max(1, Math.round(nh * scale));

    const rotCanvas = document.createElement("canvas");
    rotCanvas.width = swap ? sh : sw;
    rotCanvas.height = swap ? sw : sh;
    const rctx = rotCanvas.getContext("2d", { willReadFrequently: true });
    rctx.imageSmoothingEnabled = true;
    rctx.imageSmoothingQuality = "high";
    rctx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
    rctx.rotate((normDeg * Math.PI) / 180);
    rctx.drawImage(img, -sw / 2, -sh / 2, sw, sh);

    let workCanvas = rotCanvas;
    if (targetAspect && Number.isFinite(targetAspect) && targetAspect > 0) {
      const rw = rotCanvas.width;
      const rh = rotCanvas.height;
      const srcRatio = rw / Math.max(1, rh);
      let cx = 0, cy = 0, cw = rw, ch = rh;

      if (srcRatio > targetAspect + 0.006) {
        cw = Math.max(32, Math.round(rh * targetAspect));
        cx = Math.round((rw - cw) * cropOffsetX);
      } else if (srcRatio < targetAspect - 0.006) {
        ch = Math.max(32, Math.round(rw / targetAspect));
        cy = Math.round((rh - ch) * cropOffsetY);
      }

      const outScale = Math.min(1, maxDim / Math.max(cw, ch));
      const ow = Math.max(64, Math.round(cw * outScale));
      const oh = Math.max(64, Math.round(ch * outScale));

      workCanvas = document.createElement("canvas");
      workCanvas.width = ow;
      workCanvas.height = oh;
      const wctx = workCanvas.getContext("2d", { willReadFrequently: true });
      wctx.imageSmoothingEnabled = true;
      wctx.imageSmoothingQuality = "high";
      wctx.drawImage(rotCanvas, cx, cy, cw, ch, 0, 0, ow, oh);
    }

    const W = workCanvas.width;
    const H = workCanvas.height;
    const ctx = workCanvas.getContext("2d", { willReadFrequently: true });
    const rgba = ctx.getImageData(0, 0, W, H).data;
    const rgb = new Uint8Array(W * H * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    }

    const dataUrl = includeDataUrl ? workCanvas.toDataURL("image/jpeg", 0.9) : null;
    if (workCanvas !== rotCanvas) {
      rotCanvas.width = 0;
      rotCanvas.height = 0;
    }
    return { rgb, width: W, height: H, dataUrl };
  }

  function flushPendingPreview() {
    if (!state.pendingPreview || state.previewInFlight || state.busyFinal) return;
    const next = state.pendingPreview;
    state.pendingPreview = null;
    dispatchLivePreview(next.forceImage);
  }

  function requestLivePreview(forceImage = false) {
    if (!state.sourceImg || state.busyFinal) return;
    setLiveUpdating(true, state.hasPaintedPreview ? "Atualizando…" : "Gerando prévia…");

    if (state.previewInFlight) {
      state.pendingPreview = {
        forceImage: Boolean(forceImage || (state.pendingPreview && state.pendingPreview.forceImage)),
      };
      return;
    }
    dispatchLivePreview(forceImage);
  }

  function dispatchLivePreview(forceImage) {
    if (!state.sourceImg || state.busyFinal) return;
    const key = currentPhotoKey();
    const needImage = forceImage || state.workerPhotoKey !== key;
    const reqId = ++state.previewReqSeq;
    state.previewInFlight = true;

    const worker = ensureWorker();

    if (needImage) {
      state.hasPaintedPreview = false;
      livePaintedWrap.classList.add("hidden");
      liveCompareHandle.classList.add("hidden");

      const { rgb, width, height, dataUrl } = extractWorkingRgb(
        state.sourceImg,
        state.rotate,
        PREVIEW_MAX_DIM,
        true,
        null
      );
      const ratio = width / Math.max(1, height);
      liveCompareBox.style.width = `min(100%, calc(var(--preview-max-h) * ${ratio.toFixed(4)}))`;
      liveOriginalImg.src = dataUrl;
      state.framedPreviewUrl = dataUrl;
      state.workerPhotoKey = key;

      worker.postMessage(
        {
          type: "preview",
          requestId: reqId,
          photoKey: key,
          rgbBuffer: rgb.buffer,
          width,
          height,
          nColors: state.nColors,
          colorStyle: state.colorStyle,
          styleIntensity: state.styleIntensity,
        },
        [rgb.buffer]
      );
    } else {
      worker.postMessage({
        type: "preview",
        requestId: reqId,
        photoKey: key,
        nColors: state.nColors,
        colorStyle: state.colorStyle,
        styleIntensity: state.styleIntensity,
      });
    }
  }

  function setLiveCompareSplit(val) {
    const v = Math.max(0, Math.min(100, val));
    liveCompareRange.value = String(v);
    livePaintedWrap.style.clipPath = `inset(0 0 0 ${v}%)`;
    liveCompareHandle.style.left = `${v}%`;
  }
  setLiveCompareSplit(42);
  liveCompareRange.addEventListener("input", () =>
    setLiveCompareSplit(parseInt(liveCompareRange.value, 10))
  );

  function handleSelectedFile(file) {
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) {
      showError("Escolha um arquivo de imagem.");
      return;
    }
    showError("");

    revokeUrl(state.sourceUrl);
    const objUrl = URL.createObjectURL(file);
    state.sourceUrl = objUrl;
    state.rotate = 0;

    const img = new Image();
    img.onload = () => {
      state.sourceImg = img;
      state.photoId += 1;
      state.workerPhotoKey = null;
      state.hasPaintedPreview = false;
      state.cropOffsetX = 0.5;
      state.cropOffsetY = 0.4;
      setLiveCompareSplit(42);
      syncCanvasPresetsOrientation(true);
      goToStep(2);
      requestLivePreview(true);
    };
    img.onerror = () => {
      revokeUrl(objUrl);
      state.sourceUrl = null;
      state.sourceImg = null;
      showError("Não foi possível abrir essa imagem.");
    };
    img.src = objUrl;
  }

  photoInput.addEventListener("change", (e) => {
    if (e.target.files && e.target.files[0]) {
      handleSelectedFile(e.target.files[0]);
      e.target.value = "";
    }
  });

  dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      photoInput.click();
    }
  });

  ["dragenter", "dragover"].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((ev) => {
    dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzone.classList.remove("dragover");
    });
  });
  dropzone.addEventListener("drop", (e) => {
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleSelectedFile(e.dataTransfer.files[0]);
    }
  });

  rotateRightBtn.addEventListener("click", () => {
    state.rotate = (state.rotate + 90) % 360;
    state.cropOffsetX = 0.5;
    state.cropOffsetY = 0.4;
    syncCanvasPresetsOrientation(true);
    requestLivePreview(true);
  });

  styleChips.forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextStyle = btn.dataset.style || "natural";
      if (state.colorStyle === nextStyle) return;
      state.colorStyle = nextStyle;
      styleChips.forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
      const isArtistic = nextStyle !== "natural";
      intensityGroup.classList.toggle("hidden", !isArtistic);
      if (isArtistic && state.styleIntensity < 20) {
        state.styleIntensity = 80;
        intensitySlider.value = "80";
        intensityValue.textContent = "80%";
      }
      requestLivePreview(false);
    });
  });

  intensitySlider.addEventListener("input", () => {
    state.styleIntensity = parseInt(intensitySlider.value, 10);
    intensityValue.textContent = `${state.styleIntensity}%`;
    clearTimeout(state.sliderDebounceTimer);
    setLiveUpdating(true, "Atualizando…");
    state.sliderDebounceTimer = setTimeout(() => {
      requestLivePreview(false);
    }, 130);
  });

  colorsSlider.addEventListener("input", () => {
    state.nColors = parseInt(colorsSlider.value, 10);
    colorsValue.textContent = `${state.nColors} cores`;
    clearTimeout(state.sliderDebounceTimer);
    setLiveUpdating(true, "Atualizando…");
    state.sliderDebounceTimer = setTimeout(() => {
      requestLivePreview(false);
    }, 130);
  });

  goToStep3Btn.addEventListener("click", () => {
    if (!state.sourceImg) return;
    goToStep(3);
  });

  backToStep2Btn.addEventListener("click", () => {
    goToStep(2);
  });

  // Step 3: Canvas presets, custom cm inputs, paper selector, background tint
  canvasPresetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const w = Number(btn.dataset.w || btn.dataset.long);
      const h = Number(btn.dataset.h || btn.dataset.short);
      state.canvasWCm = w;
      state.canvasHCm = h;
      canvasWidthInput.value = String(w);
      canvasHeightInput.value = String(h);
      syncPresetActiveChip();
      updateTilingSummary();
    });
  });

  function onCustomDimInput() {
    const w = clampDimCm(canvasWidthInput.value, state.canvasWCm);
    const h = clampDimCm(canvasHeightInput.value, state.canvasHCm);
    state.canvasWCm = w;
    state.canvasHCm = h;
    syncPresetActiveChip();
    updateTilingSummary();
  }

  canvasWidthInput.addEventListener("input", onCustomDimInput);
  canvasHeightInput.addEventListener("input", onCustomDimInput);
  canvasWidthInput.addEventListener("blur", () => {
    canvasWidthInput.value = String(state.canvasWCm);
  });
  canvasHeightInput.addEventListener("blur", () => {
    canvasHeightInput.value = String(state.canvasHCm);
  });

  paperBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      paperBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.paperId = btn.dataset.paper === "A3" ? "A3" : "A4";
      updateTilingSummary();
    });
  });

  tintedBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      tintedBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.tintedCanvas = btn.dataset.tinted === "true";
    });
  });

  generateBtn.addEventListener("click", () => {
    if (!state.sourceImg || state.busyFinal) {
      if (!state.sourceImg) showError("Escolha uma foto primeiro.");
      return;
    }

    state.canvasWCm = clampDimCm(canvasWidthInput.value, state.canvasWCm);
    state.canvasHCm = clampDimCm(canvasHeightInput.value, state.canvasHCm);
    canvasWidthInput.value = String(state.canvasWCm);
    canvasHeightInput.value = String(state.canvasHCm);

    showError("");
    state.busyFinal = true;
    state.pendingPreview = null;
    clearTimeout(state.sliderDebounceTimer);
    setLiveUpdating(false);
    generateBtn.disabled = true;

    goToStep(4);
    setProgress(5, "Preparando imagem na proporção da tela…");

    setTimeout(() => {
      try {
        const targetAspect = state.canvasWCm / Math.max(1, state.canvasHCm);
        const workLong = Math.max(state.canvasWCm, state.canvasHCm) >= 50 ? 1180 : 1060;
        const { rgb, width, height, dataUrl } = extractWorkingRgb(
          state.sourceImg,
          state.rotate,
          workLong,
          true,
          targetAspect,
          state.cropOffsetX,
          state.cropOffsetY
        );
        state.framedPreviewUrl = dataUrl;

        const fontRegularUrl = new URL("./fonts/DejaVuSans.ttf", window.location.href).href;
        const fontBoldUrl = new URL("./fonts/DejaVuSans-Bold.ttf", window.location.href).href;

        const worker = ensureWorker();
        worker.postMessage(
          {
            type: "generate",
            rgbBuffer: rgb.buffer,
            width,
            height,
            nColors: state.nColors,
            colorStyle: state.colorStyle,
            styleIntensity: state.styleIntensity,
            tintedCanvas: state.tintedCanvas,
            canvasWMm: state.canvasWCm * 10,
            canvasHMm: state.canvasHCm * 10,
            paperId: state.paperId,
            fontRegularUrl,
            fontBoldUrl,
          },
          [rgb.buffer]
        );
      } catch (err) {
        state.busyFinal = false;
        generateBtn.disabled = false;
        goToStep(3);
        showError((err && err.message) || "Erro ao preparar a foto.");
      }
    }, 40);
  });

  function isDarkRgb(rgb) {
    return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 < 0.44;
  }

  function volumeHint(areaPct) {
    if (areaPct >= 10) return "Bastante tinta";
    if (areaPct >= 4.5) return "Quantidade média";
    if (areaPct >= 1.8) return "Pequena porção";
    return "Detalhes";
  }

  function renderResults(data) {
    revokeResultUrls();

    const paintedUrl = URL.createObjectURL(
      new Blob([data.paintedPngBuffer], { type: "image/png" })
    );
    const outlineUrl = URL.createObjectURL(
      new Blob([data.outlineSvg], { type: "image/svg+xml;charset=utf-8" })
    );
    const pdfUrl = URL.createObjectURL(
      new Blob([data.pdfBuffer], { type: "application/pdf" })
    );

    state.resultUrls = { painted: paintedUrl, outline: outlineUrl, pdf: pdfUrl };

    const m = data.meta;
    const wCm = fmtCm(m.canvasWMm / 10);
    const hCm = fmtCm(m.canvasHMm / 10);
    const sheetPart =
      m.totalTiles === 1
        ? `1 folha ${m.paperId}`
        : `${m.totalTiles} folhas ${m.paperId} (${m.cols}×${m.rows})`;

    resultHeading.textContent = "PDF pronto";
    resultStats.textContent = `Tela ${wCm} × ${hCm} cm · ${sheetPart} · ${m.totalPages} páginas`;

    downloadPdfBtn.href = pdfUrl;
    downloadPdfBtn.download = m.filename;
    viewPdfBtn.href = pdfUrl;

    resultPaintedImg.src = paintedUrl;
    resultOutlineImg.src = outlineUrl;
    compareAfterImg.src = paintedUrl;
    compareBeforeImg.src = state.framedPreviewUrl;

    activateTab("painted");
    setOutlineZoom(100);
    setCompareSplit(50);

    recipesGrid.innerHTML = "";
    data.recipes.forEach((rec) => {
      const card = document.createElement("article");
      card.className = "recipe-card";
      const txtCol = isDarkRgb(rec.target_rgb) ? "#FFFFFF" : "#1F2024";
      const barSegs = rec.ingredients
        .map(
          (ing) =>
            `<span class="ratio-seg" style="width:${ing.pct}%;background:${ing.swatch_hex}" title="${ing.name_pt} (${ing.pct}%)"></span>`
        )
        .join("");
      const pctPt = rec.area_pct.toFixed(1).replace(".", ",");

      card.innerHTML = `
        <div class="recipe-swatch" style="background:${rec.target_hex};color:${txtCol}">
          ${rec.number}
        </div>
        <div class="recipe-body">
          <div class="recipe-top">
            <span class="recipe-name">${rec.name_pt}</span>
            <span class="recipe-meta">${pctPt}% · ${volumeHint(rec.area_pct)}</span>
          </div>
          <p class="recipe-formula">${rec.recipe_text}</p>
          <div class="ratio-bar" aria-hidden="true">${barSegs}</div>
          <p class="recipe-tip">${rec.tip_pt}</p>
        </div>
      `;
      recipesGrid.appendChild(card);
    });

    generateBtn.disabled = false;
    goToStep(5);
  }

  function activateTab(name) {
    tabBtns.forEach((b) => {
      const on = b.dataset.tab === name;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    panelPainted.classList.toggle("hidden", name !== "painted");
    panelOutline.classList.toggle("hidden", name !== "outline");
    panelCompare.classList.toggle("hidden", name !== "compare");
    zoomControls.classList.toggle("hidden", name !== "outline");
  }

  tabBtns.forEach((b) => b.addEventListener("click", () => activateTab(b.dataset.tab)));

  function setOutlineZoom(pct) {
    state.outlineZoom = Math.max(100, Math.min(350, pct));
    outlineZoomBox.style.width = `${state.outlineZoom}%`;
    zoomLabel.textContent = `${state.outlineZoom}%`;
  }

  zoomInBtn.addEventListener("click", () => setOutlineZoom(state.outlineZoom + 50));
  zoomOutBtn.addEventListener("click", () => setOutlineZoom(state.outlineZoom - 50));

  function setCompareSplit(val) {
    const v = Math.max(0, Math.min(100, val));
    compareRange.value = String(v);
    compareBeforeWrap.style.clipPath = `inset(0 ${100 - v}% 0 0)`;
    compareHandle.style.left = `${v}%`;
  }
  compareRange.addEventListener("input", () =>
    setCompareSplit(parseInt(compareRange.value, 10))
  );
})();
