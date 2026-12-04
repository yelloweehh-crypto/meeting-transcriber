import { applyGlossary, parseGlossary, spaceMixedText, trimOverlap } from './text-utils.js?v=2';

const $ = id => document.getElementById(id);
const [audio, start, stop, status, progress, transcript, minutes, clear, model, glossary, asrModel] =
  ['audio', 'start', 'stop', 'status', 'progress', 'transcript', 'minutes', 'clear', 'model', 'glossary', 'asr-model'].map($);
const RATE = 16000;
const MAX_SECONDS = 7200;
// Each window owns 24 s of audio and sees 3 s more on both sides: 24 + 3 * 2 = 30 s, Whisper's input length.
const OWN_SECONDS = 24;
const OVERLAP_SECONDS = 3;
const STORAGE_PREFIX = 'meeting-transcriber:';
let worker;

class UserFacingError extends Error {}

// Autosave the text areas in this browser so a reload does not lose them.
function save(field) {
  try {
    localStorage.setItem(STORAGE_PREFIX + field.id, field.value);
  } catch {
    // Storage may be full or disabled; the page still works without it.
  }
}

for (const field of [transcript, minutes, glossary]) {
  try {
    const stored = localStorage.getItem(STORAGE_PREFIX + field.id);
    if (stored !== null) field.value = stored;
  } catch {
    // Ignore unavailable storage.
  }
  field.addEventListener('input', () => save(field));
}

// Remember the chosen transcription and summary models in this browser.
function remember(select, key) {
  try {
    const stored = localStorage.getItem(STORAGE_PREFIX + key);
    if ([...select.options].some(option => option.value === stored)) select.value = stored;
  } catch {
    // Ignore unavailable storage.
  }
  select.onchange = () => {
    try {
      localStorage.setItem(STORAGE_PREFIX + key, select.value);
    } catch {
      // Ignore unavailable storage.
    }
  };
}
remember(model, 'model');
remember(asrModel, 'asr-model');

clear.onclick = () => {
  if (!confirm('要清除逐字稿、會議紀錄、專有名詞對照及這個瀏覽器中的暫存嗎？')) return;
  transcript.value = '';
  minutes.value = minutes.defaultValue;
  glossary.value = '';
  for (const field of [transcript, minutes, glossary]) {
    try {
      localStorage.removeItem(STORAGE_PREFIX + field.id);
    } catch {
      // Ignore unavailable storage.
    }
  }
};

audio.onchange = () => {
  start.disabled = !audio.files.length;
  status.textContent = audio.files.length ? '可以開始轉錄。' : '請先選取錄音。';
};

function finish(message) {
  worker?.terminate?.();
  worker = undefined;
  audio.disabled = clear.disabled = asrModel.disabled = false;
  start.disabled = !audio.files.length;
  stop.disabled = true;
  status.textContent = message;
}

function time(seconds) {
  const value = Math.floor(seconds);
  return [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

// Read the duration from the file header so an overlong recording is rejected before the costly decode.
function readDuration(file) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(file);
    const probe = new Audio();
    const done = value => {
      URL.revokeObjectURL(url);
      probe.removeAttribute('src');
      resolve(value);
    };
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => done(probe.duration);
    probe.onerror = () => done(NaN);
    probe.src = url;
  });
}

// Mix down into channel 0 in place and keep only that array, so the other channels can be freed.
function toMono(decoded) {
  const mono = decoded.getChannelData(0);
  const channels = decoded.numberOfChannels;
  for (let channel = 1; channel < channels; channel++) {
    const source = decoded.getChannelData(channel);
    for (let i = 0; i < mono.length; i++) mono[i] += source[i];
  }
  if (channels > 1) for (let i = 0; i < mono.length; i++) mono[i] /= channels;
  return mono;
}

function readError(error) {
  if (error instanceof UserFacingError) return error.message;
  if (error instanceof RangeError) return '錄音太大，瀏覽器記憶體不足。請分割成較短的錄音後重試。';
  if (error?.name === 'EncodingError') return '無法解碼這個錄音，請改用 M4A、MP3 或 WAV。';
  return '無法讀取錄音。';
}

start.onclick = async () => {
  const file = audio.files[0];
  if (!file) return;
  if (transcript.value.trim() && !confirm('開始新轉錄會清除目前的逐字稿。繼續嗎？')) return;
  start.disabled = audio.disabled = clear.disabled = asrModel.disabled = true;
  stop.disabled = false;
  progress.value = 0;
  status.textContent = '讀取錄音中…';
  const run = {};
  let job;
  worker = run;
  let context;
  try {
    const duration = await readDuration(file);
    if (worker !== run) return;
    if (duration > MAX_SECONDS + 0.5) throw new UserFacingError('請選取 120 分鐘以內的錄音。');
    context = new AudioContext({ sampleRate: RATE });
    const samples = toMono(await context.decodeAudioData(await file.arrayBuffer()));
    if (worker !== run) return;
    if (samples.length / RATE > MAX_SECONDS + 0.5) throw new UserFacingError('請選取 120 分鐘以內的錄音。');
    transcript.value = '';
    save(transcript);
    const terms = parseGlossary(glossary.value);
    const own = OWN_SECONDS * RATE;
    const overlap = OVERLAP_SECONDS * RATE;
    let offset = 0;
    let windowStart = 0;
    let tail = '';
    let current = asrModel.value;
    let modelName = '';
    const send = () => {
      windowStart = Math.max(0, offset - overlap);
      const segment = samples.slice(windowStart, Math.min(offset + own + overlap, samples.length));
      job.postMessage({ samples: segment, model: current }, [segment.buffer]);
    };
    const spawn = () => {
      job = new Worker('./transcribe.js?v=9', { type: 'module' });
      worker = job;
      job.onmessage = ({ data }) => {
        if (worker !== job) return;
        if (data.error) return finish(data.error);
        // The chosen model cannot run here: retry the same window with the fallback model in a fresh worker.
        if (data.fallback) {
          status.textContent = data.status;
          job.terminate();
          current = data.fallback;
          spawn();
          send();
          return;
        }
        if (data.status) {
          status.textContent = data.status;
          if (data.model) modelName = data.model;
          return;
        }
        const ownEnd = Math.min(offset + own, samples.length);
        for (const chunk of data.chunks) {
          const [from, to] = chunk.timestamp ?? [];
          const begin = from == null ? offset : windowStart + from * RATE;
          const middle = to == null ? begin : (begin + windowStart + to * RATE) / 2;
          // A chunk centred in the overlap belongs to the neighbouring window, which hears it in full.
          if (chunk.timestamp && (middle < offset || middle >= ownEnd)) continue;
          const text = trimOverlap(tail, spaceMixedText(applyGlossary(chunk.text.trim(), terms)));
          if (!text) continue;
          transcript.value += '[' + time(begin / RATE) + '] ' + text + '\n';
          tail = (tail + text).slice(-60);
        }
        save(transcript);
        offset = ownEnd;
        progress.value = offset / samples.length;
        if (offset >= samples.length) {
          return finish((transcript.value.trim() ? '轉錄完成' : '轉錄完成，未辨識到文字') + (modelName ? '（' + modelName + '）。' : '。'));
        }
        status.textContent = '轉錄中… ' + Math.floor(progress.value * 100) + '%';
        send();
      };
      job.onerror = () => finish('無法載入轉錄工具，請確認網路並重試。');
    };
    spawn();
    status.textContent = '載入模型中…';
    send();
  } catch (error) {
    if (worker === job || worker === run) finish(readError(error));
  } finally {
    if (context) await context.close();
  }
};
stop.onclick = () => finish('已停止，可保留目前的逐字稿。');

// Re-apply the glossary and spacing to a transcript that already exists, leaving the timestamps untouched.
$('apply-glossary').onclick = () => {
  const notice = $('glossary-status');
  const terms = parseGlossary(glossary.value);
  if (!transcript.value.trim()) {
    notice.textContent = '目前沒有逐字稿。';
    return;
  }
  const before = transcript.value;
  transcript.value = before.split('\n').map(line => {
    const [, stamp = '', text] = line.match(/^(\[\d{1,3}:\d{2}(?::\d{2})?\]\s*)?(.*)$/);
    return stamp + spaceMixedText(applyGlossary(text, terms));
  }).join('\n');
  save(transcript);
  notice.textContent = transcript.value === before
    ? '逐字稿沒有需要替換的內容。'
    : '已套用 ' + terms.length + ' 組對照及中英文空格。';
};

for (const button of document.querySelectorAll('[data-export]')) {
  button.onclick = () => {
    const field = $(button.dataset.export);
    if (!field.value.trim()) return;
    const url = URL.createObjectURL(new Blob([field.value], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = (field.id === 'minutes' ? '會議紀錄' : '逐字稿') + '.txt';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
}


$('summarize').onclick = () => {
  const notice = $('minutes-status');
  const text = transcript.value;
  if (!text.replace(/\[\d{1,3}:\d{2}(?::\d{2})?\]/g, '').trim()) {
    notice.textContent = '請先完成轉錄或貼上逐字稿。';
    return;
  }
  if (minutes.value !== minutes.defaultValue && !confirm('要以新初稿取代目前的會議紀錄嗎？')) return;

  const button = $('summarize');
  button.disabled = true;
  notice.textContent = '載入摘要模型，首次使用需下載…';
  let job;
  let timer;
  const finish = message => {
    clearTimeout(timer);
    job?.terminate();
    button.disabled = false;
    notice.textContent = message;
  };
  // The timeout restarts on every progress update, so slow CPU mode only fails when it stops advancing.
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => finish('整理逾時：超過 4 分鐘沒有進度，請縮短逐字稿後重試。'), 240000);
  };
  // `from` is the index of the model setup to try; the worker asks for a fresh worker when a setup fails to load.
  const launch = from => {
    job?.terminate();
    job = new Worker('./summarize.js?v=27', { type: 'module' });
    arm();
    job.onerror = () => finish('無法載入摘要工具，請重新整理後重試。');
    job.onmessage = ({ data }) => {
      if (data.retry !== undefined) {
        notice.textContent = data.progress;
        launch(data.retry);
      } else if (data.progress) {
        notice.textContent = data.progress;
        arm();
      } else if (data.error) finish(data.error);
      else if (data.minutes) {
        minutes.value = data.minutes;
        save(minutes);
        finish('已用 ' + data.model + ' 整理會議紀錄'
          + (data.dropped ? '，略過 ' + data.dropped + ' 個無法對應逐字稿的條目' : '')
          + '。每條後面的時間可回逐字稿核對。');
      }
    };
    job.postMessage({ text, model: model.value, from });
  };
  try {
    launch(0);
  } catch {
    finish('無法啟動摘要工具。');
  }
};
