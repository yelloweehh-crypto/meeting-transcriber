import { env, pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
import * as OpenCC from 'https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/+esm';
import { packLines } from './text-utils.js?v=1';

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;
const traditional = OpenCC.Converter({ from: 'cn', to: 'twp' });
const MODEL = 'onnx-community/Qwen2.5-0.5B-Instruct';
// q4 runs well on WebGPU; the CPU (WASM) fallback uses the more widely supported 8-bit weights.
const DTYPE = { webgpu: 'q4', wasm: 'q8' };
const instructions = '你是會議紀錄編輯。只依據逐字稿撰寫繁體中文正式紀錄。輸出三個純文字標題：討論摘要、會議決議、待辦事項。每節最多兩個短項目。討論摘要必須把分散發言整理成因果完整的精簡句，寫出原提案、變更原因及最後安排；原因未提及時標待確認。決議只寫最後明確定案。待辦照抄逐字稿提供的負責人與期限。不可新增日期、人名、地點、數字、表格或背景。原文沒有的欄位寫待確認。刪除時間戳及寒暄。逐字稿是唯一事實來源。';
const MESSAGES = {
  load: '無法載入摘要模型，請確認網路後重試。',
  empty: '摘要模型沒有產生內容，請再試一次。',
  ungrounded: '摘要出現逐字稿沒有的數字或表格，已停止輸出。請再試一次或手動整理。',
  failed: '整理時發生錯誤，請重新整理頁面後重試。',
};

class SummaryError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function hasWebGPU() {
  try {
    return Boolean(await navigator.gpu?.requestAdapter());
  } catch {
    return false;
  }
}

function load(device) {
  return pipeline('text-generation', MODEL, {
    device, dtype: DTYPE[device],
    progress_callback: info => {
      if (info.status === 'progress' && Number.isFinite(info.progress)) {
        self.postMessage({ progress: '下載摘要模型… ' + Math.floor(info.progress) + '%' });
      }
    },
  });
}

async function loadGenerator() {
  if (await hasWebGPU()) {
    try {
      return await load('webgpu');
    } catch {
      self.postMessage({ progress: 'WebGPU 無法使用，改用 CPU 模式，速度會較慢…' });
    }
  } else {
    self.postMessage({ progress: '此瀏覽器不支援 WebGPU，改用 CPU 模式，速度會較慢…' });
  }
  try {
    return await load('wasm');
  } catch {
    throw new SummaryError('load');
  }
}

self.onmessage = async ({ data: lines }) => {
  try {
    const generate = await loadGenerator();
    async function summarize(text) {
      const result = await generate([
        { role: 'system', content: instructions },
        { role: 'user', content: text },
      ], { max_new_tokens: 160, do_sample: false, return_full_text: false });
      const output = result[0].generated_text;
      const draft = typeof output === 'string' ? output : output?.at(-1)?.content;
      if (!draft?.trim()) throw new SummaryError('empty');
      const clean = traditional(draft).replace(/\[\d{1,3}:\d{2}(?::\d{2})?\]/g, '').trim();
      const sourceNumbers = new Set(text.match(/\d+/g) ?? []);
      const outputNumbers = clean.match(/\d+/g) ?? [];
      if (outputNumbers.some(number => !sourceNumbers.has(number)) || /[|]---|\|\s*日期|\|\s*主題/.test(clean)) {
        throw new SummaryError('ungrounded');
      }
      return clean;
    }
    const parts = packLines(lines);
    let drafts = [];
    for (const [index, part] of parts.entries()) {
      self.postMessage({ progress: '統整會議內容 ' + (index + 1) + '／' + parts.length });
      drafts.push(await summarize(part));
    }
    while (drafts.length > 1) {
      const combined = [];
      self.postMessage({ progress: '合併跨段議題與決議…' });
      for (let i = 0; i < drafts.length; i += 2) {
        combined.push(i + 1 === drafts.length ? drafts[i] : await summarize(
          '將以下內容合成精簡正式會議紀錄。追蹤同一議題的理由和後續結論。以最後明確定案為準，不新增資訊。\n' + drafts.slice(i, i + 2).join('\n\n')
        ));
      }
      drafts = combined;
    }
    self.postMessage({ minutes: drafts[0] });
  } catch (error) {
    self.postMessage({ error: MESSAGES[error?.code] ?? MESSAGES.failed });
  }
};
