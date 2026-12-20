"use strict";

(() => {
  const MAX_WORK_DIM = 1060;

  const state = {
    sourceImg: null,
    sourceUrl: null,
    rotatedPreviewUrl: null,
    framedPreviewUrl: null,
    resultUrls: { painted: null, outline: null, pdf: null },
    preset: "classico",
    nColors: 20,
    rotate: 0,
    framing: "full",
    tintedCanvas: false,
    outlineZoom: 100,
    basePigments: [],
    worker: null,
    busy: false,
  };

  // Elements
  const photoInput = document.getElementById("photoInput");
  const dropzone = document.getElementById("dropzone");
  const photoPreviewWrap = document.getElementById("photoPreviewWrap");
  const photoPreviewImg = document.getElementById("photoPreviewImg");
  const zoomFrameOverlay = document.getElementById("zoomFrameOverlay");
  const rotateLeftBtn = document.getElementById("rotateLeftBtn");
  const rotateRightBtn = document.getElementById("rotateRightBtn");

  const presetBtns = document.querySelectorAll(".preset-btn");
  const colorsSlider = document.getElementById("colorsSlider");
  const colorsValue = document.getElementById("colorsValue");
  const framingBtns = document.querySelectorAll("[data-framing]");
  const tintedBtns = document.querySelectorAll("[data-tinted]");
  const generateBtn = document.getElementById("generateBtn");
  const errorBanner = document.getElementById("errorBanner");

  const studioSection = document.getElementById("studioSection");
  const progressSection = document.getElementById("progressSection");
  const progressMessage = document.getElementById("progressMessage");
  const progressBar = document.getElementById("progressBar");
  const progressPct = document.getElementById("progressPct");

  const resultsSection = document.getElementById("resultsSection");
  const resultHeading = document.getElementById("resultHeading");
  const resultStats = document.getElementById("resultStats");
  const downloadPdfBtn = document.getElementById("downloadPdfBtn");
  const viewPdfBtn = document.getElementById("viewPdfBtn");
  const tryAnotherBtn = document.getElementById("tryAnotherBtn");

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
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  function revokeUrl(url) {
    if (url && url.startsWith("blob:")) {
      try { URL.revokeObjectURL(url); } catch (_) {}
    }
  }

  function revokeResultUrls() {
    revokeUrl(state.resultUrls.painted);
    revokeUrl(state.resultUrls.outline);
    revokeUrl(state.resultUrls.pdf);
    state.resultUrls = { painted: null, outline: null, pdf: null };
  }

  function ensureWorker() {
    if (state.worker) return state.worker;
    const worker = new Worker("./worker.bundle.js");
    worker.onmessage = handleWorkerMessage;
    worker.onerror = (ev) => {
      state.busy = false;
      progressSection.classList.add("hidden");
      studioSection.classList.remove("hidden");
      generateBtn.disabled = !state.sourceImg;
      showError(
        (ev && ev.message) ||
          "Ocorreu um erro ao processar a imagem no navegador. Tente novamente."
      );
      try { worker.terminate(); } catch (_) {}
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

    if (msg.type === "progress") {
      setProgress(msg.progress || 10, msg.message);
      return;
    }

    if (msg.type === "error") {
      state.busy = false;
      progressSection.classList.add("hidden");
      studioSection.classList.remove("hidden");
      generateBtn.disabled = !state.sourceImg;
      showError(msg.error || "Não foi possível gerar a pintura. Tente novamente.");
      return;
    }

    if (msg.type === "done") {
      state.busy = false;
      setProgress(100, "Pronto!");
      renderResults(msg);
    }
  }

  // Warm up worker immediately to load base pigment strip
  try {
    ensureWorker();
  } catch (_) {}

  function renderBaseTubes() {
    baseTubesStrip.innerHTML = "";
    state.basePigments.forEach((p) => {
      const pill = document.createElement("span");
      pill.className = "tube-pill";
      pill.innerHTML = `<span class="tube-dot" style="background:${p.swatch_hex}"></span>${p.name_pt}`;
      baseTubesStrip.appendChild(pill);
    });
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

  function setProgress(pct, msg) {
    const p = Math.max(4, Math.min(100, Math.round(pct)));
    progressBar.style.width = `${p}%`;
    progressPct.textContent = `${p}%`;
    if (msg) progressMessage.textContent = msg;
  }

  // Render rotated image to canvas (modern browsers auto-apply EXIF orientation on HTMLImageElement)
  function drawRotatedCanvas(img, deg, maxDim) {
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
    return canvas;
  }

  function renderRotatedPreview() {
    if (!state.sourceImg) return;
    const canvas = drawRotatedCanvas(state.sourceImg, state.rotate, 900);
    state.rotatedPreviewUrl = canvas.toDataURL("image/jpeg", 0.88);
    photoPreviewImg.src = state.rotatedPreviewUrl;
  }

  /**
   * Prepare tightly-packed RGB bytes + matching framed preview URL for the Web Worker.
   */
  function extractWorkingRgb(img, deg, framing, maxDim) {
    const normDeg = ((deg % 360) + 360) % 360;
    const swap = normDeg === 90 || normDeg === 270;
    const nw = img.naturalWidth || img.width;
    const nh = img.naturalHeight || img.height;

    // First orient onto an intermediate canvas (capped at 2200px so mobile Safari never runs out of canvas RAM)
    const orientCap = framing === "zoom" ? Math.min(2200, Math.round(maxDim / 0.86) + 4) : maxDim;
    const rotCanvas = drawRotatedCanvas(img, normDeg, orientCap);
    const rw = rotCanvas.width;
    const rh = rotCanvas.height;

    let workCanvas = rotCanvas;
    if (framing === "zoom") {
      const cw = Math.max(64, Math.round(rw * 0.86));
      const ch = Math.max(64, Math.round(rh * 0.86));
      const left = Math.max(0, Math.round((rw - cw) * 0.45));
      const top = Math.max(0, Math.round((rh - ch) * 0.35));

      const outScale = Math.min(1, maxDim / Math.max(cw, ch));
      const ow = Math.max(64, Math.round(cw * outScale));
      const oh = Math.max(64, Math.round(ch * outScale));

      workCanvas = document.createElement("canvas");
      workCanvas.width = ow;
      workCanvas.height = oh;
      const wctx = workCanvas.getContext("2d", { willReadFrequently: true });
      wctx.imageSmoothingEnabled = true;
      wctx.imageSmoothingQuality = "high";
      wctx.drawImage(rotCanvas, left, top, cw, ch, 0, 0, ow, oh);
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

    const framedPreviewUrl = workCanvas.toDataURL("image/jpeg", 0.90);
    // Hint GC on large intermediate canvases for iOS Safari
    if (workCanvas !== rotCanvas) {
      rotCanvas.width = 0;
      rotCanvas.height = 0;
    }

    return { rgb, width: W, height: H, framedPreviewUrl, swap };
  }

  function handleSelectedFile(file) {
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) {
      showError("Por favor, escolha um arquivo de imagem (JPG, PNG ou WebP).");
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
      renderRotatedPreview();
      dropzone.classList.add("hidden");
      photoPreviewWrap.classList.remove("hidden");
      generateBtn.disabled = false;
    };
    img.onerror = () => {
      revokeUrl(objUrl);
      state.sourceUrl = null;
      state.sourceImg = null;
      showError("Não foi possível abrir essa imagem. Tente JPG, PNG ou WebP.");
    };
    img.src = objUrl;
  }

  photoInput.addEventListener("change", (e) => {
    if (e.target.files && e.target.files[0]) {
      handleSelectedFile(e.target.files[0]);
      // Reset input value so re-selecting the same photo works
      e.target.value = "";
    }
  });

  // Keyboard activation for dropzone label
  dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      photoInput.click();
    }
  });

  // Drag-and-drop support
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
    renderRotatedPreview();
  });

  rotateLeftBtn.addEventListener("click", () => {
    state.rotate = (state.rotate + 270) % 360;
    renderRotatedPreview();
  });

  // Preset buttons
  presetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      presetBtns.forEach((b) => {
        b.classList.remove("active");
        b.setAttribute("aria-pressed", "false");
      });
      btn.classList.add("active");
      btn.setAttribute("aria-pressed", "true");
      state.preset = btn.dataset.preset;
      state.nColors = parseInt(btn.dataset.colors, 10);
      colorsSlider.value = String(state.nColors);
      colorsValue.textContent = `${state.nColors} cores`;
    });
  });

  colorsSlider.addEventListener("input", () => {
    state.nColors = parseInt(colorsSlider.value, 10);
    colorsValue.textContent = `${state.nColors} cores`;
  });

  framingBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      framingBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.framing = btn.dataset.framing;
      zoomFrameOverlay.classList.toggle("hidden", state.framing !== "zoom");
    });
  });

  tintedBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      tintedBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.tintedCanvas = btn.dataset.tinted === "true";
    });
  });

  // Run 100% client-side Web Worker generation
  generateBtn.addEventListener("click", () => {
    if (!state.sourceImg || state.busy) {
      if (!state.sourceImg) showError("Escolha uma foto antes de gerar a pintura.");
      return;
    }

    showError("");
    state.busy = true;
    generateBtn.disabled = true;

    studioSection.classList.add("hidden");
    resultsSection.classList.add("hidden");
    progressSection.classList.remove("hidden");
    setProgress(5, "Preparando a imagem no seu aparelho...");
    progressSection.scrollIntoView({ behavior: "smooth", block: "center" });

    // Defer 40ms so browser paints the progress card smoothly before canvas extraction
    setTimeout(() => {
      try {
        const { rgb, width, height, framedPreviewUrl } = extractWorkingRgb(
          state.sourceImg,
          state.rotate,
          state.framing,
          MAX_WORK_DIM
        );
        state.framedPreviewUrl = framedPreviewUrl;

        const fontRegularUrl = new URL("./fonts/DejaVuSans.ttf", window.location.href).href;
        const fontBoldUrl = new URL("./fonts/DejaVuSans-Bold.ttf", window.location.href).href;

        const worker = ensureWorker();
        worker.postMessage(
          {
            type: "generate",
            rgbBuffer: rgb.buffer,
            width,
            height,
            preset: state.preset,
            nColors: state.nColors,
            tintedCanvas: state.tintedCanvas,
            fontRegularUrl,
            fontBoldUrl,
          },
          [rgb.buffer]
        );
      } catch (err) {
        state.busy = false;
        progressSection.classList.add("hidden");
        studioSection.classList.remove("hidden");
        generateBtn.disabled = false;
        showError((err && err.message) || "Erro ao preparar a foto. Tente outra imagem.");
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
    return "Apenas detalhes";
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
    const orient = m.isLandscape ? "A3 Paisagem" : "A3 Retrato";
    const wCm = (m.canvasWMm / 10).toFixed(1).replace(".", ",");
    const hCm = (m.canvasHMm / 10).toFixed(1).replace(".", ",");
    resultHeading.textContent = `${m.titlePt} · ${m.nColors} cores`;
    resultStats.textContent = `${m.nRegions} áreas numeradas · ${orient} (${wCm} × ${hCm} cm) · PDF ${m.pdfSizeKb} KB`;

    downloadPdfBtn.href = pdfUrl;
    downloadPdfBtn.download = m.filename;
    viewPdfBtn.href = pdfUrl;

    resultPaintedImg.src = paintedUrl;
    resultOutlineImg.src = outlineUrl;
    compareAfterImg.src = paintedUrl;
    compareBeforeImg.src = state.framedPreviewUrl || state.rotatedPreviewUrl;

    // Reset tabs & zoom
    activateTab("painted");
    setOutlineZoom(100);
    setCompareSplit(50);

    // Render interactive mixing recipes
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

    progressSection.classList.add("hidden");
    resultsSection.classList.remove("hidden");
    generateBtn.disabled = false;
    resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // Viewer Tabs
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
  compareRange.addEventListener("input", () => setCompareSplit(parseInt(compareRange.value, 10)));

  tryAnotherBtn.addEventListener("click", () => {
    resultsSection.classList.add("hidden");
    studioSection.classList.remove("hidden");
    studioSection.scrollIntoView({ behavior: "smooth", block: "start" });
  });
})();
