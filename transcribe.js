import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
import * as OpenCC from 'https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/+esm';
import { createDownloadTracker, formatDownload } from './download-progress.js?v=1';
import { cleanChunkText } from './text-utils.js?v=2';

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;
const traditional = OpenCC.Converter({ from: 'cn', to: 'twp' });
const MODELS = {
  small: { id: 'onnx-community/whisper-small', device: 'wasm', dtype: 'q8', name: 'Whisper Small' },
  turbo: {
    id: 'onnx-community/whisper-large-v3-turbo',
    revision: '360ebcde2559d60bb474678be3c1de9ef347d01a',
    device: 'webgpu', dtype: 'q4f16', name: 'Whisper large-v3-turbo',
  },
};
let recognizer;

// q4f16 weights need WebGPU with the shader-f16 feature.
async function supportsF16() {
  try {
    return Boolean((await navigator.gpu?.requestAdapter())?.features.has('shader-f16'));
  } catch {
    return false;
  }
}

async function load(spec) {
  const track = createDownloadTracker();
  const options = {
    revision: spec.revision ?? 'main', device: spec.device, dtype: spec.dtype,
    progress_callback: info => {
      const download = track(info);
      if (download) {
        self.postMessage({
          status: download.percent < 100 ? '下載 ' + spec.name + '… ' + formatDownload(download) : '載入 ' + spec.name + ' 中…',
        });
      }
    },
  };
  return pipeline('automatic-speech-recognition', spec.id, options);
}

self.onmessage = async ({ data: { samples, model } }) => {
  if (!recognizer) {
    const spec = MODELS[model] ?? MODELS.small;
    // A model that cannot run here falls back to Whisper Small in a fresh worker, because a failed load can leave
    // this worker's WASM memory too large to shrink.
    if (spec.device === 'webgpu' && !(await supportsF16())) {
      self.postMessage({ fallback: 'small', status: '此瀏覽器不支援 ' + spec.name + ' 需要的 WebGPU 功能，改用 Whisper Small…' });
      return;
    }
    try {
      recognizer = await load(spec);
    } catch (error) {
      console.warn('Transcription model failed to load', spec, error);
      if (spec !== MODELS.small) {
        self.postMessage({ fallback: 'small', status: spec.name + ' 無法使用，改用 Whisper Small…' });
      } else {
        self.postMessage({ error: '無法下載轉錄模型，請確認網路後重試。' });
      }
      return;
    }
    // Only announce once: later windows keep the page's own "轉錄中… N%" message.
    self.postMessage({ status: '轉錄中…', model: spec.name });
  }
  try {
    const result = await recognizer(samples, { language: 'chinese', task: 'transcribe', return_timestamps: true });
    self.postMessage({ chunks: (result.chunks ?? [{ text: result.text }])
      .map(chunk => ({ ...chunk, text: cleanChunkText(traditional(chunk.text)) }))
      .filter(chunk => chunk.text) });
  } catch {
    self.postMessage({ error: '轉錄失敗，請重新整理頁面，或改用較短的錄音。' });
  }
};
