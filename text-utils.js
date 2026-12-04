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

// Group lines into parts of at most `limit` characters without splitting a line, unless one line alone is too long.
export function packLines(lines, limit = 2200) {
  const parts = [];
  let current = '';
  for (const line of lines) {
    for (const piece of line.match(new RegExp(`[\\s\\S]{1,${limit}}`, 'g')) ?? []) {
      if (current && current.length + 1 + piece.length > limit) {
        parts.push(current);
        current = '';
      }
      current = current ? current + '\n' + piece : piece;
    }
  }
  if (current) parts.push(current);
  return parts;
}
