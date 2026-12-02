import { loadRnnoise, RnnoiseWorkletNode } from "@sapphi-red/web-noise-suppressor";
import rnnoiseWorkletUrl from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import rnnoiseWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseSimdWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";

let cachedWasmPromise = null;

function getRnnoiseWasm() {
  if (!cachedWasmPromise) {
    cachedWasmPromise = loadRnnoise({
      url: rnnoiseWasmUrl,
      simdUrl: rnnoiseSimdWasmUrl
    }).catch((err) => {
      cachedWasmPromise = null;
      throw err;
    });
  }
  return cachedWasmPromise;
}

export function isNoiseCancellationSupported() {
  return (
    typeof window !== "undefined" &&
    Boolean(window.AudioContext || window.webkitAudioContext) &&
    typeof AudioWorkletNode !== "undefined"
  );
}

/**
 * Wraps a raw microphone MediaStream in an RNNoise AudioWorklet pipeline
 * and returns a denoised MediaStreamTrack plus a cleanup handle.
 */
export async function createNoiseSuppressedAudioTrack(rawStream) {
  if (!rawStream || rawStream.getAudioTracks().length === 0) {
    throw new Error("No microphone audio track available.");
  }

  if (!isNoiseCancellationSupported()) {
    throw new Error("AudioWorklet noise suppression is not supported in this browser.");
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let audioContext;

  try {
    audioContext = new AudioCtx({ sampleRate: 48000 });
  } catch {
    audioContext = new AudioCtx();
  }

  let sourceNode = null;
  let workletNode = null;
  let destinationNode = null;

  try {
    if (audioContext.state === "suspended") {
      await audioContext.resume();
    }

    const [wasmBinary] = await Promise.all([
      getRnnoiseWasm(),
      audioContext.audioWorklet.addModule(rnnoiseWorkletUrl)
    ]);

    sourceNode = audioContext.createMediaStreamSource(rawStream);
    workletNode = new RnnoiseWorkletNode(audioContext, {
      maxChannels: 1,
      wasmBinary
    });
    destinationNode = audioContext.createMediaStreamDestination();

    sourceNode.connect(workletNode);
    workletNode.connect(destinationNode);

    const processedTrack = destinationNode.stream.getAudioTracks()[0];
    if (!processedTrack) {
      throw new Error("Failed to create denoised audio track.");
    }

    return {
      track: processedTrack,
      stream: destinationNode.stream,
      cleanup: () => {
        try {
          sourceNode?.disconnect();
        } catch {
          // ignore disconnect errors during teardown
        }
        try {
          workletNode?.disconnect();
          workletNode?.destroy?.();
        } catch {
          // ignore worklet teardown errors
        }
        try {
          destinationNode?.disconnect();
        } catch {
          // ignore destination teardown errors
        }
        processedTrack.stop();
        audioContext.close().catch(() => {});
      }
    };
  } catch (error) {
    try {
      sourceNode?.disconnect();
      workletNode?.disconnect();
      workletNode?.destroy?.();
    } catch {
      // ignore
    }
    audioContext.close().catch(() => {});
    throw error;
  }
}

