// Pure helpers that turn model output into verified meeting minutes (no browser APIs, so they can run under Node).

const TIMESTAMP = /^\[(\d{1,3}:\d{2}(?::\d{2})?)\]\s*/;
const SENTENCE_END = /(?<=[。！？；!?;])/;
const MARKS = /[\s，。！？、；：,.!?;:…「」『』（）()《》〈〉【】[\]"'“”‘’\-—*#|｜/／]/g;
const ITEM = /^[-*•\d.、\s]*(重點|摘要|決議|待辦)\s*[｜|:：]\s*\[?\s*L?\s*(\d+)\s*\]?\s*[｜|:：]\s*(.+)$/;
const GROUP = /^[-*•#\s]*主題\s*[｜|:：]\s*(.+?)\s*[｜|:：]\s*([N\d\s,，、]+)$/i;
// A decision needs one of these words near the cited line; otherwise it is explanation and becomes a note.
const DECISION_CUES = /決定|決議|定案|拍板|同意|確定|就這樣|改為|改成|改在|延到|延後|通過|採用|不加|維持/;
const ENGLISH = /[a-z][a-z0-9+#.\-]*[a-z0-9+#]/g;
const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS = { 十: 10, 百: 100, 千: 1000 };
const UNKNOWN = '待確認';
// Words that appear in almost any transcript but do not name who owns a task.
const VAGUE_OWNERS = new Set(['我', '你', '他', '她', '我們', '你們', '他們', '大家', '負責人', '對方', '有人']);
// When the same point shows up under several kinds, keep the most actionable one.
const PRIORITY = { 待辦: 3, 決議: 2, 重點: 1 };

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

// Drop sentences too short to carry information, such as 好、對對對 or 嗯.
export function filterInformative(entries, minimum = 5) {
  return entries.filter(entry => normalize(entry.text).length >= minimum);
}

// Join short consecutive fragments into paragraphs of at least `minimum` characters and renumber them.
// Whisper emits a line every few seconds; with dozens of tiny numbered lines a small model copies them one by one
// instead of summarising. Each paragraph keeps the timestamp of its first fragment.
export function mergeFragments(entries, minimum = 100) {
  const merged = [];
  let current = null;
  for (const entry of entries) {
    if (!current) current = { time: entry.time, text: entry.text };
    else current.text += (/[。！？；!?;，,]$/.test(current.text) ? '' : '，') + entry.text;
    if (current.text.length >= minimum) {
      merged.push(current);
      current = null;
    }
  }
  if (current) merged.push(current);
  return merged.map((entry, index) => ({ id: index + 1, time: entry.time, text: entry.text }));
}

// Group consecutive entries into parts of roughly `limit` characters; an entry is never split.
export function packEntries(entries, limit = 1500) {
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
    const item = { kind: kind === '摘要' ? '重點' : kind, id: Number(id), content: fields[0] };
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

// English words and terms such as rerank, cross-encoder or bge-m3, lower-cased.
export function englishTermsOf(text) {
  return text.toLowerCase().match(ENGLISH) ?? [];
}

// A rewritten sentence may use its own words, but every number and English term it states must occur in the source.
export function factsSupported(text, source) {
  const sourceNumbers = new Set(numbersOf(source));
  const lower = source.toLowerCase();
  return numbersOf(text).every(number => sourceNumbers.has(number))
    && englishTermsOf(text).every(term => lower.includes(term));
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

// Check model items against the part they came from.
// - 重點 (notes) are written in the model's own words, so they only need a cited line in this part, some overlap with
//   the part as a whole, and every number and English term found in the part.
// - 決議 and 待辦 must also overlap the lines around the cited one (two before to three after, since small models
//   often cite a neighbouring line). Owners and deadlines not found in the part become 待確認.
// - A 決議 without a decision word such as 決定 or 同意 near the cited line is explanation, so it becomes a 重點.
export function verifyItems(items, part, threshold = 0.3, noteThreshold = 0.2) {
  const byId = new Map(part.map(entry => [entry.id, entry]));
  const source = part.map(entry => entry.text).join('\n');
  const sourceNumbers = new Set(numbersOf(source));
  const kept = [];
  let dropped = 0;
  for (const item of items) {
    const cited = byId.get(item.id);
    const evidence = [-2, -1, 0, 1, 2, 3].map(offset => byId.get(item.id + offset)?.text ?? '').join('\n');
    const grounded = cited && factsSupported(item.content, source) && (item.kind === '重點'
      ? normalize(item.content).length >= 6 && support(item.content, source) >= noteThreshold
      : normalize(item.content).length >= 4 && support(item.content, evidence) >= threshold);
    if (!grounded) {
      dropped++;
      continue;
    }
    const result = { ...item, time: cited.time };
    if (item.kind === '決議' && !DECISION_CUES.test(evidence)) result.kind = '重點';
    if (item.kind === '待辦') {
      result.owner = mentioned(item.owner, source) ? item.owner : UNKNOWN;
      result.deadline = mentioned(item.deadline, source)
        && numbersOf(item.deadline).every(number => sourceNumbers.has(number)) ? item.deadline : UNKNOWN;
    }
    kept.push(result);
  }
  return { kept, dropped };
}

// Drop items that borrow words from the prompt's example (e.g. 印表機) when the transcript never says them.
// Small models sometimes copy the example into the answer, and such text has no numbers or English to catch.
export function dropExampleLeaks(items, terms, source) {
  const leaked = item => terms.some(term => !source.includes(term)
    && [item.content, item.owner, item.deadline].some(field => field?.includes(term)));
  const kept = items.filter(item => !leaked(item));
  return { kept, dropped: items.length - kept.length };
}

// Two to-dos with the same known owner and deadline are the same task said twice, so they merge at a lower similarity.
function sameTask(a, b) {
  return a.kind === '待辦' && b.kind === '待辦' && a.owner !== UNKNOWN && a.owner === b.owner && a.deadline === b.deadline;
}

// Merge near-identical items of the same kind; a later decision replaces an earlier similar one.
// Then drop an item that repeats an item of a more actionable kind (note < decision < to-do).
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

// Group notes into batches of roughly `limit` characters for the grouping step.
export function packNotes(notes, limit = 2500) {
  const groups = [];
  let current = [];
  let size = 0;
  for (const note of notes) {
    if (current.length && size + note.content.length + 5 > limit) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(note);
    size += note.content.length + 5;
  }
  if (current.length) groups.push(current);
  return groups;
}

// Number the notes of one batch for the grouping prompt, e.g. "N3 介紹 rerank 的計算成本".
export function formatNotes(notes) {
  return notes.map((note, index) => 'N' + (index + 1) + ' ' + note.content).join('\n');
}

// Read "主題｜名稱｜N1,N3" lines from the grouping step.
export function parseGroups(output) {
  const groups = [];
  for (const raw of output.replace(/<think>[\s\S]*?<\/think>/g, '').split(/\r?\n/)) {
    const match = raw.replace(/\*\*/g, '').trim().match(GROUP);
    if (match) groups.push({ title: match[1].trim().replace(/[。：:]+$/, ''), refs: (match[2].match(/\d+/g) ?? []).map(Number) });
  }
  return groups;
}

// Turn the model's grouping into topics of the original notes, so no checked note is lost or reworded.
// Each note goes to the first group that names it; notes no group names go to 其他. A title stating numbers or
// English terms missing from the transcript is cleared. Points within a topic stay in transcript order.
export function buildTopics(groups, notes, source) {
  const used = new Set();
  const topics = [];
  for (const group of groups) {
    const members = group.refs.map(ref => notes[ref - 1]).filter(note => note && !used.has(note));
    members.forEach(note => used.add(note));
    if (members.length) topics.push({ title: factsSupported(group.title, source) ? group.title : '', notes: members });
  }
  const rest = notes.filter(note => !used.has(note));
  if (rest.length) topics.push({ title: topics.length ? '其他' : '', notes: rest });
  return topics.map(topic => ({
    title: topic.title,
    points: topic.notes.sort((a, b) => a.id - b.id).map(note => ({ text: note.content, id: note.id, time: note.time })),
  }));
}

// Merge topics with similar titles (batches of a long meeting may name the same topic twice) and drop repeated points.
export function mergeTopics(topics, threshold = 0.5, pointThreshold = 0.6) {
  const merged = [];
  for (const topic of topics) {
    const same = topic.title && merged.find(other => other.title
      && (other.title === topic.title || similarity(other.title, topic.title) >= threshold));
    if (same) same.points.push(...topic.points);
    else merged.push({ title: topic.title, points: [...topic.points] });
  }
  for (const topic of merged) {
    topic.points = topic.points.filter((point, index) => !topic.points.slice(0, index)
      .some(other => similarity(other.text, point.text) >= pointThreshold));
  }
  return merged;
}

function label(item) {
  return ' [' + (item.time ?? '第 ' + item.id + ' 段') + ']';
}

// Lay out topic highlights, then decisions and to-dos when there are any; every line ends with its source time
// (or paragraph number when the transcript has no timestamps).
export function formatMinutes(topics, items) {
  const sections = [];
  const highlights = topics.flatMap(topic => [
    ...(topic.title ? ['■ ' + topic.title] : []),
    ...topic.points.map(point => '- ' + point.text + label(point)),
  ]);
  sections.push('會議重點\n' + (highlights.length ? highlights.join('\n') : '- 逐字稿中未找到'));
  const decisions = items.filter(item => item.kind === '決議');
  if (decisions.length) sections.push('會議決議\n' + decisions.map(item => '- ' + item.content + label(item)).join('\n'));
  const todos = items.filter(item => item.kind === '待辦');
  if (todos.length) {
    sections.push('待辦事項（事項／負責人／期限）\n' + todos
      .map(item => '- ' + [item.content, item.owner, item.deadline].join('／') + label(item)).join('\n'));
  }
  return sections.join('\n\n');
}
