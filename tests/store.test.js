/* 计划存储保留策略：node tests/store.test.js */
'use strict';
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

function newStore(opts) {
  const mem = {};
  const ls = {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => {
      if (opts && opts.quota && opts.quota.calls-- > 0) { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; }
      mem[k] = String(v);
    },
    removeItem: (k) => { delete mem[k]; },
  };
  const ctx = { window: { localStorage: ls }, JSON, console, Date, Math, Number, String, Object, Array };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'store.js'), 'utf8'), ctx);
  return { P: ctx.window.PlanStore, mem };
}

let pass = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('ok   ' + name); }
  catch (e) { console.log('FAIL ' + name + '\n     ' + e.message); process.exitCode = 1; }
}

const A = '0x' + 'a'.repeat(40);
function mk(i, status, targetTs) {
  return { id: 'p' + i, from: A, targetTs: targetTs, created: i, status: status, raw: '0xraw' };
}

t('未完成的单永远保留，历史只留最近 300 条', () => {
  const { P } = newStore();
  const plans = [];
  for (let i = 0; i < 200; i++) plans.push(mk(i, 'pending', 1000 + i));       // 未完成
  for (let i = 0; i < 500; i++) plans.push(mk(1000 + i, 'done', 500 + i));    // 历史
  const out = P.save(plans);
  const active = out.filter((p) => p.status === 'pending');
  const done = out.filter((p) => p.status === 'done');
  assert.strictEqual(active.length, 200);
  assert.ok(done.length <= P.MAX_HISTORY, '历史超过上限');
  assert.ok(out.length <= P.MAX_TOTAL);
});

t('新下的近单不会被远单挤掉', () => {
  const { P } = newStore();
  const plans = [];
  for (let i = 0; i < P.MAX_TOTAL; i++) plans.push(mk(i, 'pending', 100000 + i));
  plans.push(mk(9999, 'pending', 100));   // 最新、最近的一单
  const out = P.save(plans);
  assert.ok(out.some((p) => p.id === 'p9999'), '最近的单被丢掉了');
  assert.ok(out.length <= P.MAX_TOTAL);
});

t('未完成优先于历史占用总数', () => {
  const { P } = newStore();
  const plans = [];
  for (let i = 0; i < P.MAX_TOTAL; i++) plans.push(mk(i, 'pending', 1000 + i));
  for (let i = 0; i < 100; i++) plans.push(mk(5000 + i, 'done', 500 + i));
  const out = P.save(plans);
  assert.strictEqual(out.filter((p) => p.status === 'pending').length, P.MAX_TOTAL);
  assert.strictEqual(out.filter((p) => p.status === 'done').length, 0);
});

t('终态记录不保存原始签名', () => {
  const { P, mem } = newStore();
  P.save([{ id: 'x', from: A, targetTs: 1, created: 1, status: 'done', raw: '0xsecret' }]);
  const stored = JSON.parse(mem['sgxfer.plans.v1']);
  assert.strictEqual(stored[0].raw, undefined, '落盘时仍带 raw');
});

t('配额满时先压历史再只留未完成', () => {
  const { P, mem } = newStore({ quota: { calls: 1 } });
  const plans = [];
  for (let i = 0; i < 50; i++) plans.push(mk(i, 'pending', 1000 + i));
  for (let i = 0; i < 200; i++) plans.push(mk(1000 + i, 'done', i));
  const out = P.save(plans);
  assert.ok(out.filter((p) => p.status === 'pending').length === 50);
  assert.ok(JSON.parse(mem['sgxfer.plans.v1']).length <= 400);
});

console.log(pass + ' passed');
