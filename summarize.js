import { AutoConfig, env, pipeline, TextStreamer } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
import * as OpenCC from 'https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/+esm';
import { createDownloadTracker, formatDownload } from './download-progress.js?v=1';
import { spaceMixedText } from './text-utils.js?v=2';
import {
  dedupeItems, formatMinutes, formatPrompt, packEntries, parseItems, parseTranscript, verifyItems,
} from './minutes.js?v=4';

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;
const traditional = OpenCC.Converter({ from: 'cn', to: 'twp' });
const MODELS = {
  accurate: {
    // Community q4f16 export that keeps the weights in a separate .onnx_data file. The official
    // onnx-community/Qwen3-1.7B-ONNX q4f16 file is a single 1.4 GB graph that runs out of WASM memory.
    id: 'huggingworld/Qwen3-1.7B',
    revision: '31783cf7ee3d8a300ff8a0acfdea223fe2341383',
    // Its config.json has no transformers.js_config, so the KV cache type and external-data flag are supplied here.
    jsConfig: { kv_cache_dtype: { q4f16: 'float16' }, use_external_data_format: { 'model_q4f16.onnx': true } },
    name: 'Qwen3 1.7B',
  },
  light: { id: 'onnx-community/Qwen3-0.6B-ONNX', revision: 'main', name: 'Qwen3 0.6B' },
};
const DEVICE_NAMES = { webgpu: 'WebGPU', wasm: 'CPU' };
const INSTRUCTIONS = `你是會議紀錄助理。閱讀逐字稿後，只輸出下列格式的條目，每行一條，不要輸出標題、說明或其他文字：
摘要｜行號｜討論重點，寫出原因與結果
決議｜行號｜會中明確定案的事項
待辦｜行號｜要做的事｜負責人｜期限
規則：
1. 行號是逐字稿每行開頭的 L 編號，填最能佐證該條目的一行。
2. 只寫逐字稿明確提到的內容，不可加入沒出現的人名、日期或數字。英文單字、術語與專有名詞照逐字稿原文保留，不要翻譯成中文。
3. 待辦一定要用「｜」分成要做的事、負責人、期限三欄；負責人或期限沒提到時寫「待確認」。
4. 同一件事只寫一次：已經寫成待辦或決議的，就不要再寫成摘要。
5. 決議只寫最後定案的版本，後來被改掉或還在討論的提議不算決議。
6. 沒有決議或待辦時不要輸出該類。寒暄與離題內容不用寫。摘要最多三條。
範例
逐字稿：
L1 原本下週五要上線，可是 regression test 還沒做完。
L2 那就延到月底，小王負責補 regression test，二十五號前完成。
L3 另外印表機壞了，先送修。
輸出：
摘要｜L1｜原訂下週五上線，因 regression test 未完成而延到月底。
決議｜L2｜上線延到月底。
待辦｜L2｜補完 regression test｜小王｜二十五號前
摘要｜L3｜印表機故障，先送修。`;
const MESSAGES = {
  load: '無法載入摘要模型，請確認網路後重試。',
  empty: '摘要模型沒有產生可用的條目，請再試一次或手動整理。',
  ungrounded: '模型產生的條目都無法對應到逐字稿，已全部略過。請再試一次或手動整理。',
  failed: '整理時發生錯誤，請重新整理頁面後重試。',
};

class SummaryError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function gpuFeatures() {
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    return adapter ? { f16: adapter.features.has('shader-f16') } : null;
  } catch {
    return null;
  }
}

// Ordered from the requested setup down to the most widely supported one.
// q4f16 needs the shader-f16 WebGPU feature; the 1.7B export only ships q4f16 weights.
function setups(choice, gpu) {
  const list = [];
  if (gpu?.f16 && choice === 'accurate') list.push({ model: 'accurate', device: 'webgpu', dtype: 'q4f16' });
  if (gpu?.f16) list.push({ model: 'light', device: 'webgpu', dtype: 'q4f16' });
  if (gpu) list.push({ model: 'light', device: 'webgpu', dtype: 'q4' });
  list.push({ model: 'light', device: 'wasm', dtype: 'q8' });
  return list;
}

function describe(setup) {
  return MODELS[setup.model].name + '（' + DEVICE_NAMES[setup.device] + '）';
}

// A failed load can leave the worker's WASM memory too large to shrink, so each fallback runs in a fresh worker.
class RetryError extends Error {
  constructor(next, notice) {
    super('retry');
    this.next = next;
    this.notice = notice;
  }
}

async function loadGenerator(choice, from) {
  const list = setups(choice, await gpuFeatures());
  const index = Math.min(from, list.length - 1);
  const setup = list[index];
  if (index === 0 && setup.model !== choice) {
    self.postMessage({ progress: '此瀏覽器不支援所選模型需要的 WebGPU 功能，改用 ' + describe(setup) + '…' });
  }
  const spec = MODELS[setup.model];
  const track = createDownloadTracker();
  try {
    const options = {
      revision: spec.revision, device: setup.device, dtype: setup.dtype,
      progress_callback: info => {
        const download = track(info);
        if (download) {
          self.postMessage({
            progress: download.percent < 100 ? '下載 ' + spec.name + '… ' + formatDownload(download) : '載入 ' + spec.name + ' 中…',
          });
        }
      },
    };
    if (spec.jsConfig) {
      options.config = await AutoConfig.from_pretrained(spec.id, { revision: spec.revision });
      options.config['transformers.js_config'] = spec.jsConfig;
    }
    const generate = await pipeline('text-generation', spec.id, options);
    return { generate, setup };
  } catch (error) {
    console.warn('Summary model setup failed', setup, error);
    if (index + 1 < list.length) {
      throw new RetryError(index + 1, describe(setup) + ' 無法使用，改用 ' + describe(list[index + 1]) + '…');
    }
    throw new SummaryError('load');
  }
}

self.onmessage = async ({ data: { text, model, from = 0 } }) => {
  try {
    const { generate, setup } = await loadGenerator(model in MODELS ? model : 'accurate', from);
    const parts = packEntries(parseTranscript(text));
    let items = [];
    let parsed = 0;
    let dropped = 0;
    for (const [index, part] of parts.entries()) {
      const label = '整理第 ' + (index + 1) + '／' + parts.length + ' 段';
      self.postMessage({ progress: label + '…' });
      // Render the prompt here: the pipeline cannot pass enable_thinking, and Qwen3 should answer without a thinking block.
      const prompt = generate.tokenizer.apply_chat_template([
        { role: 'system', content: INSTRUCTIONS },
        { role: 'user', content: formatPrompt(part) },
      ], { tokenize: false, add_generation_prompt: true, enable_thinking: false });
      let written = 0;
      let lastReport = 0;
      const streamer = new TextStreamer(generate.tokenizer, {
        skip_prompt: true,
        callback_function: piece => {
          written += piece.length;
          if (Date.now() - lastReport > 1000) {
            lastReport = Date.now();
            self.postMessage({ progress: label + '，已產生 ' + written + ' 字…' });
          }
        },
      });
      const [result] = await generate(prompt, {
        max_new_tokens: 400, do_sample: false, repetition_penalty: 1.05, return_full_text: false, streamer,
      });
      const found = parseItems(traditional(result.generated_text));
      const checked = verifyItems(found, part);
      parsed += found.length;
      dropped += checked.dropped;
      items = items.concat(checked.kept);
    }
    if (!items.length) throw new SummaryError(parsed ? 'ungrounded' : 'empty');
    self.postMessage({ minutes: spaceMixedText(formatMinutes(dedupeItems(items))), dropped, model: describe(setup) });
  } catch (error) {
    if (error instanceof RetryError) self.postMessage({ retry: error.next, progress: error.notice });
    else self.postMessage({ error: MESSAGES[error?.code] ?? MESSAGES.failed });
  }
};
