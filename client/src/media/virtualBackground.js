import { FilesetResolver, ImageSegmenter } from "@mediapipe/tasks-vision";

const LOCAL_WASM_DIR = "/mediapipe/wasm";
const LOCAL_MODEL_URL = "/mediapipe/selfie_segmenter.tflite";
const FALLBACK_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite";

let segmenterPromise = null;

async function getImageSegmenter() {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const vision = await FilesetResolver.forVisionTasks(LOCAL_WASM_DIR);
      const modelAssetPath = await (async () => {
        try {
          const head = await fetch(LOCAL_MODEL_URL, { method: "HEAD" });
          if (head.ok) return LOCAL_MODEL_URL;
        } catch {
          // Fall back to official CDN model URL if local file isn't present
        }
        return FALLBACK_MODEL_URL;
      })();

      try {
        return await ImageSegmenter.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath,
            delegate: "GPU"
          },
          runningMode: "VIDEO",
          outputCategoryMask: false,
          outputConfidenceMasks: true
        });
      } catch {
        return await ImageSegmenter.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath,
            delegate: "CPU"
          },
          runningMode: "VIDEO",
          outputCategoryMask: false,
          outputConfidenceMasks: true
        });
      }
    })().catch((err) => {
      segmenterPromise = null;
      throw err;
    });
  }
  return segmenterPromise;
}

function createWorkerTicker(intervalMs, onTick) {
  try {
    const code = `let t = null; self.onmessage = (e) => { if (e.data === "start") { if (!t) t = setInterval(() => self.postMessage(1), ${intervalMs}); } else if (e.data === "stop") { clearInterval(t); t = null; } };`;
    const blobUrl = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
    const worker = new Worker(blobUrl);
    worker.onmessage = onTick;
    return {
      start: () => worker.postMessage("start"),
      stop: () => worker.postMessage("stop"),
      terminate: () => {
        worker.terminate();
        URL.revokeObjectURL(blobUrl);
      }
    };
  } catch {
    let timer = null;
    return {
      start: () => {
        if (!timer) timer = setInterval(onTick, intervalMs);
      },
      stop: () => {
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
      },
      terminate: () => {
        if (timer) clearInterval(timer);
      }
    };
  }
}

function drawImageCover(ctx, image, width, height) {
  const imgW = image.naturalWidth || image.width;
  const imgH = image.naturalHeight || image.height;
  if (!imgW || !imgH) return;

  const scale = Math.max(width / imgW, height / imgH);
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  const offsetX = (width - drawW) / 2;
  const offsetY = (height - drawH) / 2;
  ctx.drawImage(image, offsetX, offsetY, drawW, drawH);
}

export function isVirtualBackgroundSupported() {
  return (
    typeof document !== "undefined" &&
    typeof HTMLCanvasElement !== "undefined" &&
    typeof HTMLCanvasElement.prototype.captureStream === "function"
  );
}

export async function createVirtualBackgroundProcessor(rawStream, initialOptions = {}) {
  if (!rawStream || rawStream.getVideoTracks().length === 0) {
    throw new Error("No camera video track available.");
  }

  if (!isVirtualBackgroundSupported()) {
    throw new Error("Canvas video stream capture is not supported in this browser.");
  }

  const segmenter = await getImageSegmenter();
  const labels = segmenter.getLabels?.() || [];
  const bgIndex = labels.findIndex((l) => l.toLowerCase().includes("background"));
  const personIndex = labels.findIndex((l) => l.toLowerCase().includes("person") || l.toLowerCase().includes("selfie"));

  const videoEl = document.createElement("video");
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.autoplay = true;
  videoEl.srcObject = rawStream;
  await videoEl.play();

  const rawTrack = rawStream.getVideoTracks()[0];
  const settings = rawTrack.getSettings?.() || {};
  const srcW = videoEl.videoWidth || settings.width || 640;
  const srcH = videoEl.videoHeight || settings.height || 360;
  const scale = Math.min(1, 960 / srcW, 540 / srcH);
  const width = Math.max(320, Math.round(srcW * scale));
  const height = Math.max(180, Math.round(srcH * scale));

  const outputCanvas = document.createElement("canvas");
  outputCanvas.width = width;
  outputCanvas.height = height;
  const outputCtx = outputCanvas.getContext("2d", { alpha: false });

  const personCanvas = document.createElement("canvas");
  personCanvas.width = width;
  personCanvas.height = height;
  const personCtx = personCanvas.getContext("2d");

  const maskCanvas = document.createElement("canvas");
  const maskCtx = maskCanvas.getContext("2d");

  const fallbackBlurCanvas = document.createElement("canvas");
  fallbackBlurCanvas.width = Math.max(24, Math.round(width / 12));
  fallbackBlurCanvas.height = Math.max(14, Math.round(height / 12));
  const fallbackBlurCtx = fallbackBlurCanvas.getContext("2d");

  let mode = initialOptions.mode || "blur";
  let backgroundImage = initialOptions.image || null;
  let paused = false;
  let destroyed = false;
  let rafId = null;
  let lastTimestamp = -1;
  let maskImageData = null;

  const supportsCanvasFilter = typeof outputCtx?.filter === "string";

  const renderFrame = () => {
    if (destroyed || paused || videoEl.readyState < 2) return;

    const now = performance.now();
    if (now <= lastTimestamp) return;
    lastTimestamp = now;

    if (mode === "none") {
      outputCtx.drawImage(videoEl, 0, 0, width, height);
      return;
    }

    let result;
    try {
      result = segmenter.segmentForVideo(videoEl, now);
    } catch (error) {
      console.warn("Segmentation frame skipped:", error);
      outputCtx.drawImage(videoEl, 0, 0, width, height);
      return;
    }

    const masks = result?.confidenceMasks;
    if (!masks || masks.length === 0) {
      result?.close?.();
      outputCtx.drawImage(videoEl, 0, 0, width, height);
      return;
    }

    const chosenIndex =
      personIndex >= 0 && masks[personIndex]
        ? personIndex
        : bgIndex === 0 && masks.length > 1
          ? 1
          : 0;
    const invertMask = personIndex < 0 && bgIndex === 0 && masks.length === 1;

    const mask = masks[chosenIndex];
    const maskW = mask.width;
    const maskH = mask.height;
    const maskValues = mask.getAsFloat32Array();

    if (maskCanvas.width !== maskW || maskCanvas.height !== maskH) {
      maskCanvas.width = maskW;
      maskCanvas.height = maskH;
      maskImageData = maskCtx.createImageData(maskW, maskH);
    }

    const data = maskImageData.data;
    for (let i = 0; i < maskValues.length; i += 1) {
      const confidence = invertMask ? 1 - maskValues[i] : maskValues[i];
      const clamped = Math.max(0, Math.min(1, confidence));
      const offset = i * 4;
      data[offset] = 255;
      data[offset + 1] = 255;
      data[offset + 2] = 255;
      data[offset + 3] = Math.round(clamped * 255);
    }
    maskCtx.putImageData(maskImageData, 0, 0);
    result.close?.();

    // Foreground person extraction
    personCtx.clearRect(0, 0, width, height);
    personCtx.globalCompositeOperation = "source-over";
    personCtx.drawImage(maskCanvas, 0, 0, width, height);
    personCtx.globalCompositeOperation = "source-in";
    personCtx.drawImage(videoEl, 0, 0, width, height);
    personCtx.globalCompositeOperation = "source-over";

    // Background rendering
    if (mode === "image" && backgroundImage) {
      drawImageCover(outputCtx, backgroundImage, width, height);
    } else {
      if (supportsCanvasFilter) {
        outputCtx.save();
        outputCtx.filter = "blur(12px)";
        // Slight scale avoids dark edge bleed around frame borders
        const bleed = 1.05;
        const bw = width * bleed;
        const bh = height * bleed;
        outputCtx.drawImage(videoEl, (width - bw) / 2, (height - bh) / 2, bw, bh);
        outputCtx.restore();
      } else {
        fallbackBlurCtx.drawImage(
          videoEl,
          0,
          0,
          fallbackBlurCanvas.width,
          fallbackBlurCanvas.height
        );
        outputCtx.imageSmoothingEnabled = true;
        outputCtx.drawImage(fallbackBlurCanvas, 0, 0, width, height);
      }
    }

    outputCtx.drawImage(personCanvas, 0, 0, width, height);
  };

  const ticker = createWorkerTicker(Math.round(1000 / 24), () => {
    if (document.hidden) {
      renderFrame();
    }
  });

  const rafLoop = () => {
    if (destroyed) return;
    if (!document.hidden && !paused) {
      renderFrame();
    }
    rafId = requestAnimationFrame(rafLoop);
  };

  const handleVisibility = () => {
    if (document.hidden && !paused && !destroyed) {
      ticker.start();
    } else {
      ticker.stop();
    }
  };

  document.addEventListener("visibilitychange", handleVisibility);
  if (document.hidden) {
    ticker.start();
  }
  rafId = requestAnimationFrame(rafLoop);

  const outputStream = outputCanvas.captureStream(24);
  const processedTrack = outputStream.getVideoTracks()[0];
  if (!processedTrack) {
    throw new Error("Unable to capture virtual background video stream.");
  }

  return {
    track: processedTrack,
    stream: outputStream,
    setOptions: ({ mode: nextMode, image: nextImage }) => {
      if (nextMode) mode = nextMode;
      if (nextImage !== undefined) backgroundImage = nextImage;
    },
    setPaused: (nextPaused) => {
      paused = Boolean(nextPaused);
      if (paused) {
        ticker.stop();
      } else if (document.hidden) {
        ticker.start();
      }
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      if (rafId !== null) cancelAnimationFrame(rafId);
      ticker.stop();
      ticker.terminate();
      processedTrack.stop();
      videoEl.pause();
      videoEl.srcObject = null;
    }
  };
}

export function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")) {
      reject(new Error("Please select a valid image file (PNG, JPG, WebP)."));
      return;
    }

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ image: img, objectUrl });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Unable to load the selected image file."));
    };
    img.src = objectUrl;
  });
}

