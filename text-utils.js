// Pure text helpers shared by the page and the workers (no browser APIs, so they can run under Node).

// Phrases Whisper invents on silence or music, learned from subtitle training data.
const HALLUCINATION_ANYWHERE = [
  /amara\.org/i,
  /字幕(由|提供|製作|志願者|志愿者)/,
  /(點贊|點讚|按讚).{0,6}訂閱|訂閱.{0,6}(點贊|點讚|按讚)/,
  /訂閱(我的|本)?頻道/,
  /明鏡與點點/,
];
// Sign-off phrases that are only dropped when they make up the whole chunk.
const HALLUCINATION_WHOLE = /^(謝謝|感謝)(大家|您|你)?的?(觀看|收看|收聽)$/;
const PUNCTUATION = /[\s，。！？、；：,.!?;:…]/g;
const PUNCTUATION_CHARACTER = /[\s，。！？、；：,.!?;:…]/;

// Collapse a 2-12 character unit repeated four or more times in a row (a Whisper decoding loop).
export function collapseRepeats(text) {
  return text.replace(/(.{2,12}?)\1{3,}/g, '$1');
}

// Return the cleaned chunk text, or '' when the chunk is empty or a known hallucination.
export function cleanChunkText(text) {
  const value = collapseRepeats(text.trim());
  const bare = value.replace(PUNCTUATION, '');
  if (!bare) return '';
  if (HALLUCINATION_WHOLE.test(bare) || HALLUCINATION_ANYWHERE.some(pattern => pattern.test(value))) return '';
  return value;
}

// Remove the start of `current` that repeats the end of `previous` (text heard twice in overlapping windows).
// Punctuation is ignored when comparing, because the two windows often punctuate the same words differently.
export function trimOverlap(previous, current, minimum = 3) {
  const isMark = character => PUNCTUATION_CHARACTER.test(character);
  const end = [...previous].filter(character => !isMark(character)).join('');
  const characters = [...current];
  const positions = characters.flatMap((character, index) => isMark(character) ? [] : [index]);
  const words = positions.map(index => characters[index]).join('');
  for (let size = Math.min(end.length, words.length); size >= minimum; size--) {
    if (end.endsWith(words.slice(0, size))) {
      return size === positions.length ? '' : characters.slice(positions[size]).join('');
    }
  }
  return current;
}

const CJK = '\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff';
const CJK_THEN_LATIN = new RegExp(`([${CJK}])([A-Za-z])`, 'g');
const LATIN_THEN_CJK = new RegExp(`([A-Za-z])([${CJK}])`, 'g');
const GLOSSARY_LINE = /^(.+?)\s*(?:→|->|=>|＝|=|\t)\s*(.+)$/;

// Put a half-width space between Chinese characters and English letters, e.g. "用rerank的" -> "用 rerank 的".
export function spaceMixedText(text) {
  return text.replace(CJK_THEN_LATIN, '$1 $2').replace(LATIN_THEN_CJK, '$1 $2');
}

// Read "聽錯的寫法 → 正確寫法" lines (also ->, =>, =, ＝ or a tab); blank lines and lines starting with # are skipped.
export function parseGlossary(text) {
  const entries = [];
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.startsWith('#')) continue;
    const match = value.match(GLOSSARY_LINE);
    const from = match?.[1].trim();
    const to = match?.[2].trim();
    if (from && to && from !== to) entries.push({ from, to });
  }
  return entries;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Replace every glossary term in one pass, longest term first and ignoring English letter case.
// Terms that start or end with a letter or digit only match whole words, so "AI" does not change "PAID".
export function applyGlossary(text, entries) {
  if (!entries.length) return text;
  const sorted = [...entries].sort((a, b) => b.from.length - a.from.length);
  const lookup = new Map(sorted.map(entry => [entry.from.toLowerCase(), entry.to]));
  const pattern = new RegExp(sorted.map(({ from }) => (/^[A-Za-z0-9]/.test(from) ? '(?<![A-Za-z0-9])' : '')
    + escapeRegExp(from) + (/[A-Za-z0-9]$/.test(from) ? '(?![A-Za-z0-9])' : '')).join('|'), 'gi');
  return text.replace(pattern, match => lookup.get(match.toLowerCase()) ?? match);
}
