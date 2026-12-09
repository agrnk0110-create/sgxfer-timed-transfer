/* 纯逻辑单测：node tests/core.test.js */
'use strict';
const assert = require('assert');
const C = require('../js/core.js');

let pass = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + e.message); process.exitCode = 1; }
}

t('金额解析：整数/小数/去逗号', () => {
  assert.strictEqual(C.parseAmount('1'), '1000000000000000000');
  assert.strictEqual(C.parseAmount('0.5'), '500000000000000000');
  assert.strictEqual(C.parseAmount('1,000.25'), '1000250000000000000000');
  assert.strictEqual(C.parseAmount('.5'), '500000000000000000');
  assert.strictEqual(C.parseAmount('0.000000000000000001'), '1');
});

t('金额解析：拒绝 0、负数、超精度、乱字符', () => {
  assert.throws(() => C.parseAmount('0'));
  assert.throws(() => C.parseAmount('-1'));
  assert.throws(() => C.parseAmount('1.1234567890123456789'));
  assert.throws(() => C.parseAmount('abc'));
  assert.throws(() => C.parseAmount(''));
});

t('金额展示：去尾零、截 6 位', () => {
  assert.strictEqual(C.formatAmount('1000000000000000000'), '1');
  assert.strictEqual(C.formatAmount('1234567890000000000'), '1.234567');
  assert.strictEqual(C.formatAmount('500000000000000'), '0.0005');
  assert.strictEqual(C.formatAmount('0'), '0');
});

t('gwei 换算', () => {
  assert.strictEqual(C.weiFromGwei(12), '12000000000');
  assert.strictEqual(C.gweiFromWei('12000000000'), 12);
});

t('链目标时间 = 链上 now + 本地剩余', () => {
  const now = Date.now();
  assert.strictEqual(C.chainTarget(now + 60000, 1000000, now), 1000060);
});

t('目标时间校验：太近/太远/非整数', () => {
  const now = 1000000;
  assert.ok(C.validateTarget(now + 29, now));           // 太近（<30 秒）
  assert.strictEqual(C.validateTarget(now + 30, now), null); // 30 秒是允许的最快值
  assert.strictEqual(C.validateTarget(now + 3600, now), null);
  assert.ok(C.validateTarget(now + 31 * 86400, now));    // 太远
  assert.ok(C.validateTarget(now + 3600.5, now));
});

t('laterThanActive：新的一笔必须晚于未完成的预约', () => {
  const plans = [
    { from: '0xAA', targetTs: 2000, status: 'pending' },
    { from: '0xaa', targetTs: 1000, status: 'done' },
    { from: '0xbb', targetTs: 9000, status: 'pending' },
  ];
  assert.deepStrictEqual(C.laterThanActive(plans, '0xAa', 1500), { ok: false, lastTarget: 2000 });
  assert.deepStrictEqual(C.laterThanActive(plans, '0xAa', 2500), { ok: true, lastTarget: 2000 });
  assert.deepStrictEqual(C.laterThanActive(plans, '0xcc', 1000), { ok: true, lastTarget: 0 });
});

t('nextNonce：max(链上, 已预约+1)', () => {
  const plans = [{ from: '0xAA', nonce: 7, status: 'pending' }, { from: '0xAA', nonce: 3, status: 'done' }];
  assert.strictEqual(C.nextNonce(4, plans, '0xaa'), 8);
  assert.strictEqual(C.nextNonce(9, plans, '0xaa'), 9);
  assert.strictEqual(C.nextNonce(0, plans, '0xbb'), 0);
});

t('预留余额 = 金额 + gas', () => {
  const plans = [{ from: '0xAA', amountWei: '100', gasLimit: 21000, gasPriceWei: '12000000000', status: 'pending' },
                 { from: '0xAA', amountWei: '50', gasLimit: 21000, gasPriceWei: '12000000000', status: 'done' }];
  // 只有未完成的那笔算预留：100 + 21000*12e9
  assert.strictEqual(C.reservedWei(plans, '0xaa').toString(), '252000000000100');
});

t('DAI 预留按本金/手续费拆开', () => {
  const plans = [{ from: '0xAA', amountWei: '100', gasLimit: 65000, gasPriceWei: '12000000000', status: 'pending' },
                 { from: '0xAA', amountWei: '50', gasLimit: 65000, gasPriceWei: '12000000000', status: 'done' }];
  assert.strictEqual(C.reservedTokenWei(plans, '0xaa').toString(), '100');
  assert.strictEqual(C.reservedFeeWei(plans, '0xaa').toString(), '780000000000000');
});

t('计划状态映射', () => {
  assert.strictEqual(C.planState({ status: 'pending' }).text, '排队中');
  assert.strictEqual(C.planState({ status: 'running', itemStatus: 'sent' }).text, '发送中');
  assert.strictEqual(C.planState({ status: 'done', itemStatus: 'success' }).text, '已上链');
  assert.strictEqual(C.planState({ status: 'failed', itemStatus: 'reverted' }).text, '已回滚');
  assert.strictEqual(C.planState({ status: 'expired', itemStatus: 'expired' }).text, '已过期');
  assert.strictEqual(C.planState(null).text, '—');
});

t('倒计时格式', () => {
  assert.strictEqual(C.fmtClock(90061000).text, '1 天 01:01');
  assert.strictEqual(C.fmtClock(3661000).text, '01:01:01');
  assert.strictEqual(C.fmtClock(61000).text, '00:01:01');
  const s = C.fmtClock(1234);
  assert.strictEqual(s.text, '00:00:01');
  assert.strictEqual(s.frac, '.234');
});

t('shortAddr', () => {
  assert.strictEqual(C.shortAddr('0x1234567890abcdef1234567890abcdef12345678'), '0x1234…5678');
});

t('本地时间文字：今天/明天', () => {
  const d = new Date(); d.setHours(23, 59, 0, 0);
  const ts = Math.floor(d.getTime() / 1000);
  assert.strictEqual(C.dayWord(ts), '今天');
});

t('idempotencyKey 稳定且区分计划', () => {
  const a = C.idempotencyKey({ id: 'p1', rawHash: '0xabcdef0123456789' });
  assert.strictEqual(a, 'sgxfer:p1:abcdef0123');
  assert.notStrictEqual(a, C.idempotencyKey({ id: 'p2', rawHash: '0xabcdef0123456789' }));
});

console.log('\n' + pass + ' passed');
