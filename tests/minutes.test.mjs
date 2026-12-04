import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  chineseToNumber, dedupeItems, formatMinutes, formatPrompt, normalizeNumbers, numbersOf, packEntries,
  parseItems, parseTranscript, similarity, support, verifyItems,
} from '../minutes.js';

const TRANSCRIPT = [
  '[00:00:00] 今天的會議討論新版網站上線時間,原本預計12月10日上線,但是測試發現付款流程有錯誤,所以決定延後一週。',
  '[00:00:21] 小明負責在12月15日前修好付款錯誤。小華負責更新測試案例,下週一以前完成。',
  '[00:00:28] 最後決議:新版網站改在12月17日上線。',
].join('\n');

describe('parseTranscript', () => {
  test('splits lines into numbered sentences that keep the line timestamp', () => {
    const entries = parseTranscript(TRANSCRIPT);
    assert.deepEqual(entries.map(entry => entry.id), [1, 2, 3, 4]);
    assert.deepEqual(entries[1], { id: 2, time: '00:00:21', text: '小明負責在12月15日前修好付款錯誤。' });
    assert.equal(entries[2].time, '00:00:21');
    assert.equal(entries[3].text, '最後決議:新版網站改在12月17日上線。');
  });

  test('accepts a pasted transcript without timestamps', () => {
    assert.deepEqual(parseTranscript('第一句。第二句\n\n  第三句  '), [
      { id: 1, time: null, text: '第一句。' },
      { id: 2, time: null, text: '第二句' },
      { id: 3, time: null, text: '第三句' },
    ]);
  });
});

describe('packEntries and formatPrompt', () => {
  test('defaults to about 400 characters per part', () => {
    const entries = parseTranscript(Array.from({ length: 30 }, () => '甲'.repeat(40)).join('\n'));
    assert.ok(packEntries(entries).every(part => part.reduce((sum, entry) => sum + entry.text.length, 0) <= 400));
    assert.ok(packEntries(entries).length > 1);
  });

  test('groups entries without splitting them', () => {
    const entries = parseTranscript('甲'.repeat(10) + '\n' + '乙'.repeat(10) + '\n' + '丙'.repeat(10));
    const parts = packEntries(entries, 30);
    assert.deepEqual(parts.map(part => part.map(entry => entry.id)), [[1, 2], [3]]);
  });

  test('keeps an oversized entry as its own part', () => {
    const parts = packEntries(parseTranscript('長'.repeat(50) + '\n短句'), 20);
    assert.deepEqual(parts.map(part => part.length), [1, 1]);
  });

  test('labels each line with its number', () => {
    assert.equal(formatPrompt(parseTranscript('甲。乙。')), 'L1 甲。\nL2 乙。');
  });
});

describe('parseItems', () => {
  test('reads the three item kinds and ignores other text', () => {
    const output = [
      '<think>\n\n</think>',
      '以下是整理結果：',
      '摘要｜L1｜網站原訂12月10日上線，因付款流程有錯誤而延後一週。',
      '- **決議**｜L4｜新版網站改在12月17日上線。',
      '待辦｜L2｜修好付款錯誤｜小明｜12月15日前',
      '待辦|3|更新測試案例',
    ].join('\n');
    assert.deepEqual(parseItems(output), [
      { kind: '摘要', id: 1, content: '網站原訂12月10日上線，因付款流程有錯誤而延後一週。' },
      { kind: '決議', id: 4, content: '新版網站改在12月17日上線。' },
      { kind: '待辦', id: 2, content: '修好付款錯誤', owner: '小明', deadline: '12月15日前' },
      { kind: '待辦', id: 3, content: '更新測試案例', owner: '待確認', deadline: '待確認' },
    ]);
  });

  test('accepts bracketed or spaced line labels', () => {
    assert.equal(parseItems('決議 ｜ [L12] ｜ 改期')[0].id, 12);
  });

  test('skips lines without content', () => {
    assert.deepEqual(parseItems('摘要｜L1｜'), []);
  });
});

describe('numbers', () => {
  test('converts Chinese numerals', () => {
    assert.equal(chineseToNumber('十'), 10);
    assert.equal(chineseToNumber('二十五'), 25);
    assert.equal(chineseToNumber('一百零五'), 105);
    assert.equal(chineseToNumber('兩千'), 2000);
    assert.equal(chineseToNumber('二〇二六'), 2026);
  });

  test('compares Chinese and Arabic numerals as equal', () => {
    assert.equal(normalizeNumbers('十二月十五日'), '12月15日');
    assert.deepEqual(numbersOf('十二月15日前'), ['12', '15']);
  });
});

describe('support and similarity', () => {
  test('measures how much of a claim appears in the evidence', () => {
    assert.equal(support('付款錯誤', '小明負責修好付款錯誤'), 1);
    assert.equal(support('預算增加', '小明負責修好付款錯誤'), 0);
    assert.equal(support('', '任何內容'), 0);
  });

  test('treats Chinese and Arabic numerals alike', () => {
    assert.equal(support('十二月十七日上線', '改在12月17日上線'), 1);
  });

  test('scores near-identical wording as similar', () => {
    assert.ok(similarity('新版網站改在12月17日上線', '新版網站改在12月17日上線。') > 0.9);
    assert.ok(similarity('新版網站改在12月17日上線', '小華負責更新測試案例') < 0.2);
  });
});

describe('verifyItems', () => {
  const part = parseTranscript(TRANSCRIPT);

  test('keeps grounded items with the time of the cited line', () => {
    const { kept, dropped } = verifyItems([
      { kind: '決議', id: 4, content: '新版網站改在12月17日上線' },
    ], part);
    assert.equal(dropped, 0);
    assert.deepEqual(kept, [{ kind: '決議', id: 4, content: '新版網站改在12月17日上線', time: '00:00:28' }]);
  });

  test('accepts wording found in the lines right after the cited one', () => {
    const { kept } = verifyItems([{ kind: '摘要', id: 1, content: '付款流程有錯誤，網站延後一週上線' }], part);
    assert.equal(kept.length, 1);
  });

  test('accepts a citation up to two lines early or three lines late', () => {
    const lines = parseTranscript(['甲甲甲。', '乙乙乙。', '丙丙丙。', '新版網站改期上線。', '丁丁丁。', '戊戊戊。', '己己己。', '庚庚庚。'].join('\n'));
    const claim = { kind: '決議', content: '新版網站改期上線' };
    assert.equal(verifyItems([{ ...claim, id: 1 }], lines).kept.length, 1);
    assert.equal(verifyItems([{ ...claim, id: 6 }], lines).kept.length, 1);
    assert.equal(verifyItems([{ ...claim, id: 7 }], lines).dropped, 1);
  });

  test('drops items citing a line outside the part', () => {
    assert.equal(verifyItems([{ kind: '決議', id: 99, content: '新版網站改在12月17日上線' }], part).dropped, 1);
  });

  test('drops items whose wording is not in the cited lines', () => {
    assert.equal(verifyItems([{ kind: '摘要', id: 4, content: '預算增加兩成並改聘外包團隊' }], part).dropped, 1);
  });

  test('drops items with numbers the part never mentions', () => {
    assert.equal(verifyItems([{ kind: '決議', id: 4, content: '新版網站改在12月20日上線' }], part).dropped, 1);
  });

  test('drops items too short to check', () => {
    assert.equal(verifyItems([{ kind: '決議', id: 4, content: '上線' }], part).dropped, 1);
  });

  test('replaces an owner or deadline not in the part with 待確認', () => {
    const { kept } = verifyItems([
      { kind: '待辦', id: 2, content: '修好付款錯誤', owner: '小明', deadline: '十二月十五日前' },
      { kind: '待辦', id: 3, content: '更新測試案例', owner: '阿德', deadline: '12月30日前' },
    ], part);
    assert.deepEqual(kept.map(item => [item.owner, item.deadline]), [['小明', '十二月十五日前'], ['待確認', '待確認']]);
  });

  test('treats pronouns as an unknown owner', () => {
    const { kept } = verifyItems([{ kind: '待辦', id: 2, content: '修好付款錯誤', owner: '我', deadline: '待確認' }], part);
    assert.equal(kept[0].owner, '待確認');
  });

  test('accepts a slightly reworded deadline', () => {
    const { kept } = verifyItems([{ kind: '待辦', id: 3, content: '更新測試案例', owner: '小華', deadline: '下週一前' }], part);
    assert.equal(kept[0].deadline, '下週一前');
  });
});

describe('dedupeItems', () => {
  test('keeps the first of similar summaries and to-dos', () => {
    const items = dedupeItems([
      { kind: '摘要', id: 1, content: '付款流程有錯誤，網站延後一週' },
      { kind: '摘要', id: 9, content: '付款流程有錯誤，網站延後一週。' },
      { kind: '待辦', id: 2, content: '修好付款錯誤' },
    ]);
    assert.deepEqual(items.map(item => item.id), [1, 2]);
  });

  test('lets a later similar decision replace an earlier one', () => {
    const items = dedupeItems([
      { kind: '決議', id: 4, content: '新版網站改在12月17日上線' },
      { kind: '決議', id: 20, content: '新版網站改在12月18日上線' },
    ]);
    assert.deepEqual(items.map(item => item.id), [20]);
  });

  test('merges to-dos with the same owner and deadline at a lower similarity', () => {
    const items = dedupeItems([
      { kind: '待辦', id: 2, content: '更新測試案例', owner: '小華', deadline: '下週一前' },
      { kind: '待辦', id: 8, content: '完成測試案例', owner: '小華', deadline: '下週一前' },
      { kind: '待辦', id: 9, content: '完成測試案例', owner: '小明', deadline: '下週一前' },
      { kind: '待辦', id: 10, content: '通知客戶', owner: '待確認', deadline: '待確認' },
      { kind: '待辦', id: 11, content: '通知廠商', owner: '待確認', deadline: '待確認' },
    ]);
    assert.deepEqual(items.map(item => item.id), [2, 9, 10, 11]);
  });

  test('drops an item that repeats a more actionable kind', () => {
    const items = dedupeItems([
      { kind: '摘要', id: 1, content: '新版網站改在12月17日上線' },
      { kind: '決議', id: 2, content: '新版網站改在12月17日上線。' },
      { kind: '摘要', id: 3, content: '常見問題頁面由佩君負責' },
      { kind: '待辦', id: 4, content: '常見問題頁面上線', owner: '佩君', deadline: '1月15號前' },
      { kind: '摘要', id: 5, content: '客服電話量增加30%' },
    ]);
    assert.deepEqual(items.map(item => item.id), [2, 4, 5]);
  });
});

describe('formatMinutes', () => {
  test('lays out three sections with a source label on every item', () => {
    assert.equal(formatMinutes([
      { kind: '決議', id: 4, content: '新版網站改在12月17日上線', time: '00:00:28' },
      { kind: '待辦', id: 2, content: '修好付款錯誤', owner: '小明', deadline: '12月15日前', time: null },
    ]), [
      '討論摘要',
      '- 逐字稿中未找到',
      '',
      '會議決議',
      '- 新版網站改在12月17日上線 [00:00:28]',
      '',
      '待辦事項（事項／負責人／期限）',
      '- 修好付款錯誤／小明／12月15日前 [第 2 句]',
    ].join('\n'));
  });
});
