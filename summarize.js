import { AutoConfig, env, pipeline, TextStreamer } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1';
import * as OpenCC from 'https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/+esm';
import { createDownloadTracker, formatDownload } from './download-progress.js?v=1';
import { spaceMixedText } from './text-utils.js?v=2';
import {
  buildTopics, dedupeItems, dropExampleLeaks, filterInformative, formatMinutes, formatNotes, formatPrompt, mergeFragments, mergeTopics,
  packEntries, packNotes, parseGroups, parseItems, parseTranscript, verifyItems,
} from './minutes.js?v=10';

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
// Stage 1: notes in the model's own words for one part of the transcript, plus decisions and to-dos.
const NOTE_INSTRUCTIONS = `你是會議紀錄助理。閱讀逐字稿片段（每行開頭是 L 編號），用自己的話整理這段的重點筆記。只輸出下列格式，每行一條，不要輸出標題或說明：
重點｜行號｜這段在講什麼，用一句完整的話交代背景、原因或結論
決議｜行號｜會中明確定案的事項
待辦｜行號｜要做的事｜負責人｜期限
規則：
1. 重點要歸納，不要逐句照抄；把講同一件事的多句話合成一條。條數依使用者訊息開頭的建議，從片段開頭到結尾都要涵蓋，不可只寫前半段。
2. 每條重點都要寫出具體內容，例如結論、比較、數字、原因或做法；不要寫「說明 XX 的概念」「介紹 XX」這種只點出主題、沒有內容的句子。同一件事只寫一次。
3. 行號填最能佐證該條的一行。
4. 只寫逐字稿明確提到的內容，不可加入沒出現的人名、日期或數字。英文單字、術語與專有名詞照逐字稿原文保留，不要翻譯成中文。
5. 逐字稿有語音辨識錯誤，看不懂或不通順的片段直接略過，不要照抄。寒暄、口頭禪與離題內容不用寫。
6. 決議只在與會者明確同意或拍板時才寫，待辦只在有人被指派工作時才寫；講解、說明、教學、產品介紹或舉例都只寫成重點。決議只寫最後定案的版本；待辦一定要用「｜」分成要做的事、負責人、期限三欄，沒提到時寫「待確認」。沒有決議或待辦就不要輸出該類。
範例
逐字稿：
L1 原本下週五要上線，可是 regression test 還沒做完。
L2 對啊，上次 bug 也是測試不夠。
L3 那就延到月底，小王負責補 regression test，二十五號前完成。
L4 另外印表機壞了，先送修。
輸出：
重點｜L1｜因 regression test 尚未完成，加上先前曾因測試不足出錯，上線時程延到月底。
決議｜L3｜上線延到月底。
待辦｜L3｜補完 regression test｜小王｜二十五號前
重點｜L4｜印表機故障，先送修。`;
// Stage 2: group the numbered notes of the whole meeting into topics. The notes themselves are kept as written,
// because letting a small model rewrite them again lost most of the information in testing.
const GROUP_INSTRUCTIONS = `你是會議紀錄編輯。下面是依時間排列、已編號的會議筆記（N 編號）。請把筆記依主題分組，只輸出下列格式，每個主題一行：
主題｜主題名稱（15 字以內）｜筆記編號
規則：
1. 講同一件事的筆記放在同一個主題，主題依討論先後排列，通常 2 到 5 個主題。
2. 每則筆記只放進一個主題，所有筆記都要分配。
3. 主題名稱用筆記裡出現的詞，不可加入新的人名、數字或術語；英文術語保留原文。
範例
筆記：
N1 因 regression test 尚未完成，上線時程延到月底。
N2 小王負責補完 regression test。
N3 印表機故障，先送修。
輸出：
主題｜上線時程｜N1,N2
主題｜設備維修｜N3`;
// Words that only appear in the examples above; an item using them when the transcript does not is a copy.
const EXAMPLE_TERMS = ['印表機', '送修', '小王', '月底', '上線時程', '設備維修'];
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

// Run one chat turn with Qwen3's thinking block turned off, reporting progress while it writes.
async function ask(generate, instructions, content, label, maxTokens) {
  // Render the prompt here: the pipeline cannot pass enable_thinking.
  const prompt = generate.tokenizer.apply_chat_template([
    { role: 'system', content: instructions },
    { role: 'user', content },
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
  self.postMessage({ progress: label + '…' });
  const [result] = await generate(prompt, {
    max_new_tokens: maxTokens, do_sample: false, repetition_penalty: 1.05, return_full_text: false, streamer,
  });
  return traditional(result.generated_text);
}

self.onmessage = async ({ data: { text, model, from = 0 } }) => {
  try {
    const { generate, setup } = await loadGenerator(model in MODELS ? model : 'accurate', from);
    const entries = mergeFragments(filterInformative(parseTranscript(text)));
    const source = entries.map(entry => entry.text).join('\n');
    const parts = packEntries(entries);
    let items = [];
    let parsed = 0;
    let dropped = 0;
    for (const [index, part] of parts.entries()) {
      // Parts are short (about two minutes of speech) because the model only summarises the opening of a long part
      // however the prompt is worded; about one note per 250 characters.
      const length = part.reduce((sum, entry) => sum + entry.text.length, 0);
      const count = Math.min(4, Math.max(2, Math.round(length / 250)));
      const output = await ask(generate, NOTE_INSTRUCTIONS,
        '（這段約 ' + length + ' 字，請寫約 ' + count + ' 條重點，涵蓋開頭到結尾）\n' + formatPrompt(part),
        '整理第 ' + (index + 1) + '／' + parts.length + ' 段筆記', 700);
      const found = parseItems(output);
      const checked = verifyItems(found, part);
      const clean = dropExampleLeaks(checked.kept, EXAMPLE_TERMS, source);
      parsed += found.length;
      dropped += checked.dropped + clean.dropped;
      items = items.concat(clean.kept);
    }
    if (!items.length) throw new SummaryError(parsed ? 'ungrounded' : 'empty');
    items = dedupeItems(items);
    const notes = items.filter(item => item.kind === '重點');
    const groups = packNotes(notes);
    let topics = [];
    for (const [index, group] of groups.entries()) {
      const output = await ask(generate, GROUP_INSTRUCTIONS, formatNotes(group),
        '依主題分組 ' + (index + 1) + '／' + groups.length, 250);
      topics = topics.concat(buildTopics(parseGroups(output), group, source));
    }
    topics = mergeTopics(topics);
    self.postMessage({ minutes: spaceMixedText(formatMinutes(topics, items)), dropped, model: describe(setup) });
  } catch (error) {
    if (error instanceof RetryError) self.postMessage({ retry: error.next, progress: error.notice });
    else self.postMessage({ error: MESSAGES[error?.code] ?? MESSAGES.failed });
  }
};
