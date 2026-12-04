import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  applyGlossary, cleanChunkText, collapseRepeats, parseGlossary, spaceMixedText, trimOverlap,
} from '../text-utils.js';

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

describe('spaceMixedText', () => {
  test('adds a space between Chinese and English letters', () => {
    assert.equal(spaceMixedText('我們用rerank的model'), '我們用 rerank 的 model');
    assert.equal(spaceMixedText('A/B測試'), 'A/B 測試');
  });

  test('leaves digits, existing spaces and pure text alone', () => {
    assert.equal(spaceMixedText('12月10日上線'), '12月10日上線');
    assert.equal(spaceMixedText('用 rerank 的'), '用 rerank 的');
    assert.equal(spaceMixedText('latency too high'), 'latency too high');
  });
});

describe('parseGlossary', () => {
  test('reads each supported separator', () => {
    assert.deepEqual(parseGlossary('瑞蘭克 → rerank\nre rank->rerank\n雷登西 => latency\nAPI＝API\n賴風\tLAI-Fong'), [
      { from: '瑞蘭克', to: 'rerank' },
      { from: 're rank', to: 'rerank' },
      { from: '雷登西', to: 'latency' },
      { from: '賴風', to: 'LAI-Fong' },
    ]);
  });

  test('skips blank lines, comments and lines without a separator', () => {
    assert.deepEqual(parseGlossary('\n# 註解\n只有一個詞\n → 缺少原詞\n'), []);
  });
});

describe('applyGlossary', () => {
  const entries = parseGlossary('瑞蘭克 → rerank\n雷登西 → latency\nAI → AI 模型\nre rank → rerank\nrerank → reranker');

  test('replaces terms and ignores English letter case', () => {
    assert.equal(applyGlossary('這次瑞蘭克的雷登西太高', entries), '這次rerank的latency太高');
    assert.equal(applyGlossary('先做 Re Rank 再說', entries), '先做 rerank 再說');
  });

  test('replaces in one pass so a result is not replaced again', () => {
    assert.equal(applyGlossary('瑞蘭克', entries), 'rerank');
  });

  test('matches English terms only as whole words', () => {
    assert.equal(applyGlossary('PAID 方案用 AI', entries), 'PAID 方案用 AI 模型');
  });

  test('prefers the longest matching term', () => {
    assert.equal(applyGlossary('甲乙丙', parseGlossary('甲乙 → X\n甲乙丙 → Y')), 'Y');
  });

  test('escapes regular-expression characters in terms', () => {
    assert.equal(applyGlossary('用 C++ 寫', parseGlossary('C++ → C plus plus')), '用 C plus plus 寫');
  });

  test('returns the text unchanged without entries', () => {
    assert.equal(applyGlossary('原文', []), '原文');
  });
});
