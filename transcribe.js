import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
import * as OpenCC from 'https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/+esm';
import { cleanChunkText } from './text-utils.js?v=1';

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;
const traditional = OpenCC.Converter({ from: 'cn', to: 'twp' });
let recognizer;
self.onmessage = async ({ data: { samples } }) => {
  try {
    recognizer ??= await pipeline('automatic-speech-recognition', 'onnx-community/whisper-small', {
      device: 'wasm',
      dtype: 'q8',
    });
  } catch {
    self.postMessage({ error: '無法下載轉錄模型，請確認網路後重試。' });
    return;
  }
  try {
    self.postMessage({ status: '轉錄中…' });
    const result = await recognizer(samples, { language: 'chinese', task: 'transcribe', return_timestamps: true });
    self.postMessage({ chunks: (result.chunks ?? [{ text: result.text }])
      .map(chunk => ({ ...chunk, text: cleanChunkText(traditional(chunk.text)) }))
      .filter(chunk => chunk.text) });
  } catch {
    self.postMessage({ error: '轉錄失敗，請重新整理頁面，或改用較短的錄音。' });
  }
};
