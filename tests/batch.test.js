/* 批量转账纯逻辑单测：node tests/batch.test.js */
'use strict';
const assert = require('assert');
const C = require('../js/core.js');

let pass = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + e.message); process.exitCode = 1; }
}

const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);

t('粘贴解析：地址+金额、注释、空行', () => {
  const r = C.parseRecipients(A + ', 1.5\n# 这是注释\n\n' + B + '\t2\n');
  assert.strictEqual(r.stats.total, 2);
  assert.strictEqual(r.stats.ok, 2);
  assert.strictEqual(r.stats.dup, 0);
  assert.strictEqual(r.stats.bad, 0);
  assert.strictEqual(r.rows[0].amountWei, C.parseAmount('1.5'));
  assert.strictEqual(r.rows[1].amountWei, C.parseAmount('2'));
  assert.strictEqual(r.rows[1].line, 4);
});

t('粘贴解析：重复、坏地址、缺金额', () => {
  const r = C.parseRecipients([A + ',1', A + ',2', '0xZZ,1', B].join('\n'));
  assert.strictEqual(r.stats.total, 4);
  assert.strictEqual(r.stats.ok, 1);
  assert.strictEqual(r.stats.dup, 1);
  assert.strictEqual(r.stats.bad, 2);
  assert.strictEqual(r.rows[1].dupOf, 1);
  assert.ok(r.rows[1].reason.indexOf('第 1 行') >= 0);
  assert.strictEqual(r.rows[3].reason, '缺金额');
});

t('粘贴解析：只填地址模式不校验金额', () => {
  const r = C.parseRecipients(A + '\n' + B, { mode: 'addr' });
  assert.strictEqual(r.stats.ok, 2);
  assert.strictEqual(r.rows[0].amountWei, '');
});

t('粘贴解析：中文逗号 / 分号 / 空格都能分行', () => {
  const r = C.parseRecipients(A + '，1.5\n' + B + '；2');
  assert.strictEqual(r.stats.ok, 2);
  assert.strictEqual(r.rows[1].amountWei, C.parseAmount('2'));
});

t('批次统计：各状态计数与下一笔', () => {
  const st = C.batchStats([
    { itemStatus: 'success', status: 'done', targetTs: 100 },
    { itemStatus: 'sent', status: 'running', targetTs: 130 },
    { itemStatus: 'pending', status: 'pending', targetTs: 160 },
    { itemStatus: 'failed', status: 'failed', targetTs: 190 },
  ]);
  assert.strictEqual(st.total, 4);
  assert.strictEqual(st.done, 1);
  assert.strictEqual(st.fail, 1);
  assert.strictEqual(st.run, 1);
  assert.strictEqual(st.pending, 1);
  assert.strictEqual(st.next, 130);
  assert.strictEqual(st.start, 100);
  assert.strictEqual(st.end, 190);
  assert.strictEqual(st.allDone, false);
});

t('批次聚合：按 batchId 分组、金额一致性、排序', () => {
  const mk = (id, idx, n, amt, ts) => ({
    id, batchId: 'b_' + id, batchIdx: idx, batchCount: n, batchGap: 30,
    from: A, amountWei: amt, targetTs: ts, created: 1000 + id,
    status: 'pending', itemStatus: 'pending',
  });
  const list = [
    mk(1, 0, 2, '1000', 200), mk(1, 1, 2, '1000', 230),
    mk(2, 0, 1, '2000', 400),
    { id: 'p_single', targetTs: 300, status: 'pending' },
  ];
  const g = C.groupBatches(list);
  assert.strictEqual(g.length, 2);
  assert.strictEqual(g[0].id, 'b_2');
  assert.strictEqual(g[1].id, 'b_1');
  assert.strictEqual(g[1].plans.length, 2);
  assert.strictEqual(g[1].sameAmount, true);
  assert.strictEqual(g[1].gap, 30);
  assert.strictEqual(g[1].stats.end, 230);
});

t('nextNonce：批量预约顺序递增，终态不占位', () => {
  const plans = [
    { from: A, nonce: 7, status: 'pending' },
    { from: A, nonce: 8, status: 'running' },
    { from: A, nonce: 11, status: 'done' },
    { from: B, nonce: 20, status: 'pending' },
  ];
  assert.strictEqual(C.nextNonce(7, plans, A), 9);
  assert.strictEqual(C.nextNonce(7, plans, B), 21);
});

t('上限常量：20–50 笔', () => {
  assert.strictEqual(C.BATCH_MIN, 20);
  assert.strictEqual(C.BATCH_MAX, 50);
});

console.log('\n' + pass + ' passed');
