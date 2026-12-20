"use strict";

(() => {
  const PREVIEW_MAX_DIM = 440;
  const FINAL_MAX_DIM = 1060;

  const state = {
    step: 1,
    photoId: 0,
    sourceImg: null,
    sourceUrl: null,
    framedPreviewUrl: null,
    approvedThumbUrl: null,
    resultUrls: { painted: null, outline: null, pdf: null },
    nColors: 20,
    rotate: 0,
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
  const colorsSlider = document.getElementById("colorsSlider");
  const colorsValue = document.getElementById("colorsValue");
  const goToStep3Btn = document.getElementById("goToStep3Btn");

  // Step 3 Print & PDF controls
  const backToStep2Btn = document.getElementById("backToStep2Btn");
  const approvedThumbImg = document.getElementById("approvedThumbImg");
  const approvedSummaryText = document.getElementById("approvedSummaryText");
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

  function showError(msg) {
    if (!msg) {
      errorBanner.classList.add("hidden");
      errorBanner.textContent = "";
      return;
    }
    errorBanner.textContent = msg;
    errorBanner.classList.remove("hidden");
  }

  // Show floating status pill ONLY while computing — disappear cleanly when ready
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
    const colCount = state.hasPaintedPreview ? state.lastPreviewPaletteCount : state.nColors;
    approvedSummaryText.textContent = `${colCount} cores`;
    if (state.hasPaintedPreview && livePaintedCanvas.width > 0) {
      state.approvedThumbUrl = livePaintedCanvas.toDataURL("image/jpeg", 0.9);
      approvedThumbImg.src = state.approvedThumbUrl;
    } else if (state.framedPreviewUrl) {
      approvedThumbImg.src = state.framedPreviewUrl;
    }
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

  // Warm up worker immediately to load base pigment strip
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

  function extractWorkingRgb(img, deg, maxDim, includeDataUrl = true) {
    const normDeg = ((deg % 360) + 360) % 360;
    const swap = normDeg === 90 || normDeg === 270;
    const nw = img.naturalWidth || img.width;
    const nh = img.naturalHeight || img.height;
    const scale = Math.min(1, maxDim / Math.max(nw, nh));
    const sw = Math.max(1, Math.round(nw * scale));
    const sh = Math.max(1, Math.round(nh * scale));

    const canvas = document.createElement("canvas");
    canvas.width = swap ? sh : sw;
    canvas.height = swap ? sw : sh;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((normDeg * Math.PI) / 180);
    ctx.drawImage(img, -sw / 2, -sh / 2, sw, sh);

    const W = canvas.width;
    const H = canvas.height;
    const rgba = ctx.getImageData(0, 0, W, H).data;
    const rgb = new Uint8Array(W * H * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    }

    const dataUrl = includeDataUrl ? canvas.toDataURL("image/jpeg", 0.9) : null;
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
        true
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
        },
        [rgb.buffer]
      );
    } else {
      worker.postMessage({
        type: "preview",
        requestId: reqId,
        photoKey: key,
        nColors: state.nColors,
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
      setLiveCompareSplit(42);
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
    requestLivePreview(true);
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

    showError("");
    state.busyFinal = true;
    state.pendingPreview = null;
    clearTimeout(state.sliderDebounceTimer);
    setLiveUpdating(false);
    generateBtn.disabled = true;

    goToStep(4);
    setProgress(5, "Preparando imagem");

    setTimeout(() => {
      try {
        const { rgb, width, height, dataUrl } = extractWorkingRgb(
          state.sourceImg,
          state.rotate,
          FINAL_MAX_DIM,
          true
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
            tintedCanvas: state.tintedCanvas,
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
    const wCm = (m.canvasWMm / 10).toFixed(1).replace(".", ",");
    const hCm = (m.canvasHMm / 10).toFixed(1).replace(".", ",");
    resultHeading.textContent = "PDF pronto";
    resultStats.textContent = `${m.nColors} cores · 3 páginas · A3 (${wCm} × ${hCm} cm)`;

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
