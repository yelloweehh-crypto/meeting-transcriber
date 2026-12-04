import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildTopics, chineseToNumber, dedupeItems, dropExampleLeaks, isRepeat, isVague, englishTermsOf, factsSupported, filterInformative, formatMinutes,
  formatNotes, formatPrompt, mergeFragments, mergeTopics, normalizeNumbers, numbersOf, packEntries, packNotes,
  parseGroups, parseItems, parseTranscript, similarity, support, verifyItems,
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
  test('defaults to about 600 characters per part', () => {
    const entries = parseTranscript(Array.from({ length: 80 }, () => '甲'.repeat(40)).join('\n'));
    assert.ok(packEntries(entries).every(part => part.reduce((sum, entry) => sum + entry.text.length, 0) <= 600));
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
      { kind: '重點', id: 1, content: '網站原訂12月10日上線，因付款流程有錯誤而延後一週。' },
      { kind: '決議', id: 4, content: '新版網站改在12月17日上線。' },
      { kind: '待辦', id: 2, content: '修好付款錯誤', owner: '小明', deadline: '12月15日前' },
      { kind: '待辦', id: 3, content: '更新測試案例', owner: '待確認', deadline: '待確認' },
    ]);
  });

  test('reads 重點 and treats 摘要 as the same kind', () => {
    assert.deepEqual(parseItems('重點｜L2｜甲乙丙丁戊\n摘要｜L3｜己庚辛壬癸').map(item => item.kind), ['重點', '重點']);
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

  test('turns a decision without a decision word into a note', () => {
    const lines = parseTranscript('PASS 可以是多個欄位，和 query 組合後排序。\n實際上只要排前 10 個就可以。');
    const { kept } = verifyItems([{ kind: '決議', id: 2, content: '只排前 10 個' }], lines);
    assert.equal(kept[0].kind, '重點');
  });

  test('turns a to-do without an assignment word into a note', () => {
    const lines = parseTranscript('Ranker 3 和 Ranker 3 Lite 是 9.0 釋出後推出的模型。');
    const { kept } = verifyItems([{ kind: '待辦', id: 1, content: '開發 Ranker 3', owner: 'Ranker', deadline: '待確認' }], lines);
    assert.deepEqual(kept, [{ kind: '重點', id: 1, content: '開發 Ranker 3', time: null }]);
  });

  test('drops a demoted decision or to-do that only names a topic', () => {
    const lines = parseTranscript('然後就是咱們去使用它，怎麼去啟用這個 reranking，怎麼選模型。');
    assert.equal(verifyItems([{ kind: '決議', id: 1, content: '說明 reranking 的使用方式及模型選擇。' }], lines).dropped, 1);
    assert.equal(verifyItems([{ kind: '待辦', id: 1, content: '說明 reranking 的使用方式', owner: '待確認', deadline: '待確認' }], lines).dropped, 1);
  });

  test('keeps a to-do when someone is given the work', () => {
    const lines = parseTranscript('那這個 benchmark 交給阿明重跑，週五前回覆。');
    const { kept } = verifyItems([{ kind: '待辦', id: 1, content: '重跑 benchmark', owner: '阿明', deadline: '週五前' }], lines);
    assert.equal(kept[0].kind, '待辦');
  });

  test('drops a note that only names a topic', () => {
    const lines = parseTranscript('Reranking 會把 query 跟每份文件一起送進模型打分數，再由高到低排序。');
    assert.equal(verifyItems([{ kind: '重點', id: 1, content: '說明 Reranking 的排序機制。' }], lines).dropped, 1);
    assert.equal(verifyItems([{ kind: '重點', id: 1, content: 'Reranking 把 query 與文件一起送進模型打分數再排序' }], lines).kept.length, 1);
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

describe('isVague and isRepeat', () => {
  test('flags short topic-only notes', () => {
    assert.ok(isVague('說明 Reventing 的使用與基本概念。'));
    assert.ok(isVague('介紹檔案內容與重點標示'));
    assert.ok(isVague('說明 Reventing 的使用方式，包括模型選擇與測試方法。'));
    assert.equal(isVague('說明 Ranker 3 相較 2.5 在長文件與 code 的排序質量更高，且 API 不需變更、不用重建索引。'), false);
    assert.equal(isVague('Ranker 3 提升長檔案與 code 的排序能力。'), false);
  });

  test('treats a reworded or shortened point as a repeat', () => {
    assert.ok(isRepeat('Ranker 3 提升長檔案與 code 排序能力。', 'Ranker 3 相較於 Ranker 2.5，提升了長檔案與 code 的排序能力。'));
    assert.ok(isRepeat('API 不變，外部索引已準備。', '從 2.5 到 3 的 API 不變，外部索引已準備。'));
    assert.ok(isRepeat('API 不變，外部索引已準備好。', 'API 不變，也不需重建索引，外部索引已準備好。'));
  });

  test('never treats sentences with different numbers as repeats', () => {
    assert.equal(isRepeat('新版網站改在12月17日上線', '新版網站改在12月18日上線'), false);
  });

  test('does not treat different points as repeats', () => {
    assert.equal(isRepeat('Ranker 3 提升長檔案排序能力', 'API 不變，外部索引已準備'), false);
  });
});

describe('dropExampleLeaks', () => {
  test('drops items using example-only words the transcript never says', () => {
    const items = [
      { kind: '重點', id: 1, content: '聯絡資訊部處理印表機故障' },
      { kind: '待辦', id: 2, content: '補測試', owner: '小王', deadline: '待確認' },
      { kind: '重點', id: 3, content: '舊會員資料轉移需資訊部確認' },
    ];
    const { kept, dropped } = dropExampleLeaks(items, ['印表機', '小王'], '舊會員資料要轉移，要找資訊部確認');
    assert.deepEqual(kept.map(item => item.id), [3]);
    assert.equal(dropped, 2);
  });

  test('keeps example words that the transcript really uses', () => {
    const items = [{ kind: '重點', id: 1, content: '印表機故障先送修' }];
    assert.equal(dropExampleLeaks(items, ['印表機'], '印表機壞了').kept.length, 1);
  });
});

describe('dedupeItems', () => {
  test('keeps the first of similar summaries and to-dos', () => {
    const items = dedupeItems([
      { kind: '重點', id: 1, content: '付款流程有錯誤，網站延後一週' },
      { kind: '重點', id: 9, content: '付款流程有錯誤，網站延後一週。' },
      { kind: '待辦', id: 2, content: '修好付款錯誤' },
    ]);
    assert.deepEqual(items.map(item => item.id), [1, 2]);
  });

  test('merges a reworded note and keeps the longer wording at the earlier time', () => {
    const items = dedupeItems([
      { kind: '重點', id: 5, time: '00:05:29', content: 'Ranker 3 提升長檔案與 code 排序能力。' },
      { kind: '重點', id: 6, time: '00:05:48', content: 'Ranker 3 相較於 Ranker 2.5，提升了長檔案與 code 的排序能力。' },
    ]);
    assert.deepEqual(items, [{ kind: '重點', id: 5, time: '00:05:29', content: 'Ranker 3 相較於 Ranker 2.5，提升了長檔案與 code 的排序能力。' }]);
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
      { kind: '重點', id: 1, content: '新版網站改在12月17日上線' },
      { kind: '決議', id: 2, content: '新版網站改在12月17日上線。' },
      { kind: '重點', id: 3, content: '常見問題頁面由佩君負責' },
      { kind: '待辦', id: 4, content: '常見問題頁面上線', owner: '佩君', deadline: '1月15號前' },
      { kind: '重點', id: 5, content: '客服電話量增加30%' },
    ]);
    assert.deepEqual(items.map(item => item.id), [2, 4, 5]);
  });
});

describe('mergeFragments', () => {
  test('joins short fragments into paragraphs and keeps the first timestamp', () => {
    const entries = parseTranscript(['[00:00:06] 再去調一個 rerank stage', '[00:00:08] 所以他的語法我也摘錄了一下', '[00:00:13] 然後裡面 query,past。', '[00:00:16] 這是他的屬性'].join('\n'));
    assert.deepEqual(mergeFragments(entries, 25), [
      { id: 1, time: '00:00:06', text: '再去調一個 rerank stage，所以他的語法我也摘錄了一下' },
      { id: 2, time: '00:00:13', text: '然後裡面 query,past。這是他的屬性' },
    ]);
  });

  test('returns nothing for no entries', () => {
    assert.deepEqual(mergeFragments([]), []);
  });
});

describe('filterInformative', () => {
  test('drops sentences too short to carry information but keeps ids', () => {
    const entries = filterInformative(parseTranscript('好。\n對對對\n再去調一個 rerank stage\n嗯'));
    assert.deepEqual(entries.map(entry => entry.id), [3]);
  });
});

describe('facts', () => {
  test('finds English terms in lower case', () => {
    assert.deepEqual(englishTermsOf('用 Cross-Encoder 做 rerank，換成 bge-m3。'), ['cross-encoder', 'rerank', 'bge-m3']);
  });

  test('accepts rewording but not new numbers or English terms', () => {
    const source = '新的 cross-encoder 在 eval set 上 NDCG 從 0.62 提升到 0.71';
    assert.ok(factsSupported('Cross-encoder 讓 NDCG 由 0.62 升到 0.71', source));
    assert.equal(factsSupported('NDCG 升到 0.75', source), false);
    assert.equal(factsSupported('改用 ColBERT 後 NDCG 提升', source), false);
  });
});

describe('verifyItems for notes', () => {
  const part = parseTranscript([
    '[00:00:06] 再去調一個 rerank stage',
    '[00:00:20] rerank 會先把 query 跟 passage 一起丟進模型算分數',
    '[00:01:10] 缺點是計算成本比較高，所以只對前面幾筆做',
  ].join('\n'));

  test('keeps a reworded note whose facts appear in the part', () => {
    const { kept } = verifyItems([{ kind: '重點', id: 2, content: 'rerank 把 query 與 passage 一起送入模型評分，但計算成本較高' }], part);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].time, '00:00:20');
  });

  test('drops a note with an English term the part never mentions', () => {
    assert.equal(verifyItems([{ kind: '重點', id: 2, content: 'rerank 使用 BM25 分數計算成本較高' }], part).dropped, 1);
  });

  test('drops a note unrelated to the part', () => {
    assert.equal(verifyItems([{ kind: '重點', id: 2, content: '下週要辦部門聚餐並訂好餐廳位置' }], part).dropped, 1);
  });
});

describe('topics', () => {
  const notes = [
    { kind: '重點', id: 2, time: '00:00:20', content: 'rerank 把 query 與 passage 一起送入模型評分' },
    { kind: '重點', id: 3, time: '00:01:10', content: 'rerank 計算成本較高，只對前面幾筆做' },
    { kind: '重點', id: 9, time: '00:02:30', content: '印表機故障先送修' },
  ];
  const source = 'rerank 會先把 query 跟 passage 一起丟進模型算分數。缺點是計算成本比較高。印表機壞了先送修。';

  test('numbers notes for the prompt', () => {
    assert.equal(formatNotes(notes.slice(0, 2)), 'N1 rerank 把 query 與 passage 一起送入模型評分\nN2 rerank 計算成本較高，只對前面幾筆做');
  });

  test('packs notes into batches', () => {
    assert.deepEqual(packNotes(notes, 40).map(group => group.length), [1, 2]);
  });

  test('parses grouping lines and ignores other text', () => {
    assert.deepEqual(parseGroups('說明文字\n主題｜Rerank 機制：｜N1,N2\n- 主題|設備|3'), [
      { title: 'Rerank 機制', refs: [1, 2] },
      { title: '設備', refs: [3] },
    ]);
  });

  test('builds topics from the original notes in transcript order', () => {
    assert.deepEqual(buildTopics([{ title: 'rerank', refs: [2, 1] }, { title: '設備', refs: [3] }], notes, source), [
      { title: 'rerank', points: [
        { text: 'rerank 把 query 與 passage 一起送入模型評分', id: 2, time: '00:00:20' },
        { text: 'rerank 計算成本較高，只對前面幾筆做', id: 3, time: '00:01:10' },
      ] },
      { title: '設備', points: [{ text: '印表機故障先送修', id: 9, time: '00:02:30' }] },
    ]);
  });

  test('assigns each note once and puts unassigned notes under 其他', () => {
    const topics = buildTopics([{ title: 'rerank', refs: [1, 7] }, { title: '重複', refs: [1] }], notes, source);
    assert.deepEqual(topics.map(topic => [topic.title, topic.points.map(point => point.id)]), [['rerank', [2]], ['其他', [3, 9]]]);
  });

  test('keeps all notes untitled when the model gives no groups', () => {
    assert.deepEqual(buildTopics([], notes, source).map(topic => [topic.title, topic.points.length]), [['', 3]]);
  });

  test('clears a title that states facts not in the transcript', () => {
    assert.equal(buildTopics([{ title: 'ColBERT 評估', refs: [3] }], notes, source)[0].title, '');
  });

  test('merges topics with similar titles and drops repeated points', () => {
    const merged = mergeTopics([
      { title: 'rerank 機制', points: [{ text: 'rerank 精準但成本高', id: 2 }] },
      { title: '設備', points: [{ text: '印表機送修', id: 9 }] },
      { title: 'rerank 機制說明', points: [{ text: 'rerank 精準但成本高。', id: 12 }, { text: '只對前幾筆做 rerank', id: 13 }] },
    ]);
    assert.deepEqual(merged.map(topic => [topic.title, topic.points.map(point => point.id)]), [['rerank 機制', [2, 13]], ['設備', [9]]]);
  });
});

describe('formatMinutes', () => {
  test('lists topic highlights, then decisions and to-dos when present', () => {
    assert.equal(formatMinutes([
      { title: 'Rerank 機制', points: [{ text: 'rerank 精準但成本高', id: 2, time: '00:00:20' }] },
      { title: '', points: [{ text: '印表機送修', id: 9, time: null }] },
    ], [
      { kind: '重點', id: 2, content: '不會出現在決議或待辦' },
      { kind: '決議', id: 4, content: '只對前 50 筆做 rerank', time: '00:00:28' },
      { kind: '待辦', id: 5, content: '改 pipeline', owner: '待確認', deadline: '待確認', time: '00:00:30' },
    ]), [
      '會議重點',
      '■ Rerank 機制',
      '- rerank 精準但成本高 [00:00:20]',
      '- 印表機送修 [第 9 段]',
      '',
      '會議決議',
      '- 只對前 50 筆做 rerank [00:00:28]',
      '',
      '待辦事項（事項／負責人／期限）',
      '- 改 pipeline／待確認／待確認 [00:00:30]',
    ].join('\n'));
  });

  test('omits empty decision and to-do sections', () => {
    assert.equal(formatMinutes([], []), '會議重點\n- 逐字稿中未找到');
  });
});
