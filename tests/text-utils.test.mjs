import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { cleanChunkText, collapseRepeats, packLines, trimOverlap } from '../text-utils.js';

describe('collapseRepeats', () => {
  test('collapses a unit repeated four or more times', () => {
    assert.equal(collapseRepeats('我們我們我們我們開始'), '我們開始');
    assert.equal(collapseRepeats('好的好的好的好的好的'), '好的');
  });

  test('keeps short or rare repetition', () => {
    assert.equal(collapseRepeats('好好好好'), '好好好好');
    assert.equal(collapseRepeats('對對對'), '對對對');
    assert.equal(collapseRepeats('我們我們我們開始'), '我們我們我們開始');
  });

  test('collapses every loop in the text', () => {
    assert.equal(collapseRepeats('預算預算預算預算，時程時程時程時程'), '預算，時程');
  });
});

describe('cleanChunkText', () => {
  test('drops known subtitle hallucinations anywhere in the chunk', () => {
    for (const text of [
      '字幕由Amara.org社區提供',
      '中文字幕志願者 李宗盛',
      '請不吝點贊 訂閱 轉發 打賞支持明鏡與點點欄目',
      '歡迎訂閱我的頻道',
      '按讚訂閱開啟小鈴鐺',
    ]) {
      assert.equal(cleanChunkText(text), '', text);
    }
  });

  test('drops sign-off phrases only when they are the whole chunk', () => {
    assert.equal(cleanChunkText('謝謝觀看！'), '');
    assert.equal(cleanChunkText('感謝大家的收看。'), '');
    assert.equal(cleanChunkText('謝謝觀看這份報告的大家'), '謝謝觀看這份報告的大家');
  });

  test('drops chunks with only whitespace or punctuation', () => {
    assert.equal(cleanChunkText('  。 ，'), '');
    assert.equal(cleanChunkText(''), '');
  });

  test('keeps meeting content, trimmed and with loops collapsed', () => {
    assert.equal(cleanChunkText('  下週三交報告。 '), '下週三交報告。');
    assert.equal(cleanChunkText('那個那個那個那個預算要調整'), '那個預算要調整');
  });
});

describe('trimOverlap', () => {
  test('removes the start that repeats the end of the previous text', () => {
    assert.equal(trimOverlap('今天討論預算調整', '預算調整的原因是'), '的原因是');
  });

  test('ignores punctuation differences between the two windows', () => {
    assert.equal(
      trimOverlap('小華負責更新測試案例,下週一以前完成。', '前完成,另外行銷活動也跟著延後'),
      '另外行銷活動也跟著延後',
    );
  });

  test('returns empty text when the whole chunk was already heard', () => {
    assert.equal(trimOverlap('今天討論預算調整', '預算調整'), '');
    assert.equal(trimOverlap('延後一週。小明負責', '延後一週,小明負責。'), '');
  });

  test('keeps overlaps shorter than the minimum', () => {
    assert.equal(trimOverlap('我們討論', '討論結果'), '討論結果');
    assert.equal(trimOverlap('好的', '好的'), '好的');
  });

  test('respects a custom minimum', () => {
    assert.equal(trimOverlap('我們討論', '討論結果', 2), '結果');
  });

  test('keeps text without overlap or without previous text', () => {
    assert.equal(trimOverlap('', '開始開會'), '開始開會');
    assert.equal(trimOverlap('上一段內容', '完全不同的句子'), '完全不同的句子');
  });
});

describe('packLines', () => {
  test('joins lines with a newline up to the limit', () => {
    assert.deepEqual(packLines(['aaa', 'bbb', 'cc'], 7), ['aaa\nbbb', 'cc']);
  });

  test('counts the joining newline against the limit', () => {
    assert.deepEqual(packLines(['aaa', 'bbbb'], 7), ['aaa', 'bbbb']);
  });

  test('never splits a line that fits', () => {
    assert.deepEqual(packLines(['abcd', 'ef'], 4), ['abcd', 'ef']);
  });

  test('splits a single line longer than the limit', () => {
    assert.deepEqual(packLines(['abcdefghij'], 4), ['abcd', 'efgh', 'ij']);
  });

  test('keeps every character across parts', () => {
    const lines = Array.from({ length: 50 }, (_, index) => '第' + index + '句發言內容。');
    const parts = packLines(lines, 40);
    assert.ok(parts.every(part => part.length <= 40));
    assert.equal(parts.join('\n'), lines.join('\n'));
  });

  test('returns no parts for no lines', () => {
    assert.deepEqual(packLines([]), []);
  });

  test('defaults to 2200 characters per part', () => {
    const parts = packLines(['字'.repeat(2200), '字'.repeat(10)]);
    assert.deepEqual(parts.map(part => part.length), [2200, 10]);
  });
});
