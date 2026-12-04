// Pure helpers that turn model output into verified meeting minutes (no browser APIs, so they can run under Node).

const TIMESTAMP = /^\[(\d{1,3}:\d{2}(?::\d{2})?)\]\s*/;
const SENTENCE_END = /(?<=[。！？；!?;])/;
const MARKS = /[\s，。！？、；：,.!?;:…「」『』（）()《》〈〉【】[\]"'“”‘’\-—*#|｜/／]/g;
const ITEM = /^[-*•\d.、\s]*(摘要|決議|待辦)\s*[｜|:：]\s*\[?\s*L?\s*(\d+)\s*\]?\s*[｜|:：]\s*(.+)$/;
const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS = { 十: 10, 百: 100, 千: 1000 };
const UNKNOWN = '待確認';
// Words that appear in almost any transcript but do not name who owns a task.
const VAGUE_OWNERS = new Set(['我', '你', '他', '她', '我們', '你們', '他們', '大家', '負責人', '對方', '有人']);
// When the same point shows up under several kinds, keep the most actionable one.
const PRIORITY = { 待辦: 3, 決議: 2, 摘要: 1 };
const SECTIONS = [
  ['摘要', '討論摘要'],
  ['決議', '會議決議'],
  ['待辦', '待辦事項（事項／負責人／期限）'],
];

// Split a transcript into numbered sentences, each keeping the timestamp of the line it came from.
export function parseTranscript(text) {
  const entries = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(TIMESTAMP);
    const time = match ? match[1] : null;
    for (const sentence of line.slice(match ? match[0].length : 0).split(SENTENCE_END)) {
      const value = sentence.trim();
      if (value) entries.push({ id: entries.length + 1, time, text: value });
    }
  }
  return entries;
}

// Group consecutive entries into parts of roughly `limit` characters; an entry is never split.
export function packEntries(entries, limit = 400) {
  const parts = [];
  let current = [];
  let size = 0;
  for (const entry of entries) {
    const cost = entry.text.length + String(entry.id).length + 3;
    if (current.length && size + cost > limit) {
      parts.push(current);
      current = [];
      size = 0;
    }
    current.push(entry);
    size += cost;
  }
  if (current.length) parts.push(current);
  return parts;
}

// Render a part with line labels the model cites, e.g. "L12 原本下週上線".
export function formatPrompt(part) {
  return part.map(entry => 'L' + entry.id + ' ' + entry.text).join('\n');
}

// Read "類型｜行號｜內容" lines from the model output, ignoring anything else it wrote.
export function parseItems(output) {
  const items = [];
  for (const raw of output.replace(/<think>[\s\S]*?<\/think>/g, '').split(/\r?\n/)) {
    const match = raw.replace(/\*\*/g, '').trim().match(ITEM);
    if (!match) continue;
    const [, kind, id, rest] = match;
    const fields = rest.split(/\s*[｜|]\s*/).map(field => field.trim());
    if (!fields[0]) continue;
    const item = { kind, id: Number(id), content: fields[0] };
    if (kind === '待辦') {
      item.owner = fields[1] || UNKNOWN;
      item.deadline = fields[2] || UNKNOWN;
    }
    items.push(item);
  }
  return items;
}

// Convert a run of Chinese numerals such as 二十五 or 二〇二六 to its value.
export function chineseToNumber(run) {
  if (![...run].some(character => character in UNITS)) {
    return Number([...run].map(character => DIGITS[character]).join(''));
  }
  let total = 0;
  let digit = null;
  for (const character of run) {
    if (character in DIGITS) digit = DIGITS[character];
    else {
      total += (digit ?? 1) * UNITS[character];
      digit = null;
    }
  }
  return total + (digit ?? 0);
}

// Write Chinese numerals as Arabic digits so 十二月 and 12月 compare equal.
export function normalizeNumbers(text) {
  return text.replace(/[零〇一二兩三四五六七八九十百千]+/g, run => String(chineseToNumber(run)));
}

function normalize(text) {
  return normalizeNumbers(text).toLowerCase().replace(MARKS, '');
}

export function numbersOf(text) {
  return normalizeNumbers(text).match(/\d+/g) ?? [];
}

function bigrams(text) {
  const characters = [...normalize(text)];
  const result = new Set();
  for (let i = 0; i + 1 < characters.length; i++) result.add(characters[i] + characters[i + 1]);
  return result;
}

// Share of the claim's character pairs that also occur in the evidence (0 to 1).
export function support(claim, evidence) {
  const wanted = bigrams(claim);
  if (!wanted.size) return 0;
  const found = bigrams(evidence);
  let hits = 0;
  for (const pair of wanted) if (found.has(pair)) hits++;
  return hits / wanted.size;
}

export function similarity(a, b) {
  const left = bigrams(a);
  const right = bigrams(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const pair of left) if (right.has(pair)) shared++;
  return shared / (left.size + right.size - shared);
}

function mentioned(value, source) {
  if (!value || value === UNKNOWN || VAGUE_OWNERS.has(value)) return false;
  return normalize(source).includes(normalize(value)) || support(value, source) >= 0.6;
}

// Keep items whose cited line exists in this part, whose wording overlaps the lines around it
// (two before to three after, since small models often cite a neighbouring line),
// and whose numbers all occur in the part. Owners and deadlines not found become 待確認.
export function verifyItems(items, part, threshold = 0.3) {
  const byId = new Map(part.map(entry => [entry.id, entry]));
  const source = part.map(entry => entry.text).join('\n');
  const sourceNumbers = new Set(numbersOf(source));
  const kept = [];
  let dropped = 0;
  for (const item of items) {
    const cited = byId.get(item.id);
    const evidence = [-2, -1, 0, 1, 2, 3].map(offset => byId.get(item.id + offset)?.text ?? '').join('\n');
    const grounded = cited
      && normalize(item.content).length >= 4
      && support(item.content, evidence) >= threshold
      && numbersOf(item.content).every(number => sourceNumbers.has(number));
    if (!grounded) {
      dropped++;
      continue;
    }
    const result = { ...item, time: cited.time };
    if (item.kind === '待辦') {
      result.owner = mentioned(item.owner, source) ? item.owner : UNKNOWN;
      result.deadline = mentioned(item.deadline, source)
        && numbersOf(item.deadline).every(number => sourceNumbers.has(number)) ? item.deadline : UNKNOWN;
    }
    kept.push(result);
  }
  return { kept, dropped };
}

// Two to-dos with the same known owner and deadline are the same task said twice, so they merge at a lower similarity.
function sameTask(a, b) {
  return a.kind === '待辦' && b.kind === '待辦' && a.owner !== UNKNOWN && a.owner === b.owner && a.deadline === b.deadline;
}

// Merge near-identical items of the same kind; a later decision replaces an earlier similar one.
// Then drop an item that repeats an item of a more actionable kind (summary < decision < to-do).
export function dedupeItems(items, threshold = 0.6, taskThreshold = 0.3, crossThreshold = 0.4) {
  const result = [];
  for (const item of items) {
    const index = result.findIndex(other => other.kind === item.kind
      && similarity(other.content, item.content) >= (sameTask(other, item) ? taskThreshold : threshold));
    if (index === -1) result.push(item);
    else if (item.kind === '決議') result[index] = item;
  }
  return result.filter(item => !result.some(other => PRIORITY[other.kind] > PRIORITY[item.kind]
    && similarity(other.content, item.content) >= crossThreshold));
}

// Lay out the three fixed sections; every item ends with the transcript time (or sentence number) it came from.
export function formatMinutes(items) {
  return SECTIONS.map(([kind, title]) => {
    const rows = items.filter(item => item.kind === kind).map(item => {
      const text = kind === '待辦' ? [item.content, item.owner, item.deadline].join('／') : item.content;
      return '- ' + text + ' [' + (item.time ?? '第 ' + item.id + ' 句') + ']';
    });
    return title + '\n' + (rows.length ? rows.join('\n') : '- 逐字稿中未找到');
  }).join('\n\n');
}
