/* 计划持久化：localStorage。原始签名只在“未完成 / 未推送”时保留，终态自动清掉。 */
(function (root) {
  'use strict';
  const KEY = 'sgxfer.plans.v1';
  const MAX = 400;
  const TERMINAL = ['done', 'partial', 'failed', 'expired', 'cancelled', 'missed'];

  function load() {
    let raw = null;
    try { raw = JSON.parse(window.localStorage.getItem(KEY) || '[]'); } catch (e) { raw = []; }
    if (!Array.isArray(raw)) raw = [];
    return raw.filter((p) => p && p.id && p.from && p.targetTs).slice(0, MAX);
  }

  function save(plans) {
    const out = (plans || [])
      .slice(0, MAX)
      .sort((a, b) => Number(b.targetTs) - Number(a.targetTs))
      .map((p) => {
        const copy = Object.assign({}, p);
        if (TERMINAL.indexOf(copy.status) >= 0) delete copy.raw; // 任务已经终态，不再需要原始签名
        return copy;
      });
    try { window.localStorage.setItem(KEY, JSON.stringify(out)); } catch (e) { /* 满/隐私 */ }
    return out;
  }

  function newId() {
    return 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  root.PlanStore = { load, save, newId, KEY };
})(window);
