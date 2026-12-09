/* 计划持久化：localStorage。原始签名只在“未完成 / 未推送”时保留，终态自动清掉。
   保留策略：未完成的任务永不淘汰；只裁剪已结束的历史（最多 MAX_HISTORY 条）。
   这样新下的单不会因为“记录满了”被挤掉。 */
(function (root) {
  'use strict';
  const KEY = 'sgxfer.plans.v1';
  const MAX_HISTORY = 300;         // 已结束的历史最多留 300 条
  const MAX_TOTAL = 400;           // 总数兜底（未完成优先）
  const TERMINAL = ['done', 'partial', 'failed', 'expired', 'cancelled', 'missed'];

  function isTerminal(status) {
    return TERMINAL.indexOf(status) >= 0;
  }

  function load() {
    let raw = null;
    try { raw = JSON.parse(window.localStorage.getItem(KEY) || '[]'); } catch (e) { raw = []; }
    if (!Array.isArray(raw)) raw = [];
    return raw.filter((p) => p && p.id && p.from && p.targetTs).slice(0, MAX_TOTAL);
  }

  /** 选出要落盘的记录：未完成全部保留，历史按创建时间新→旧补足 */
  function pick(plans) {
    const all = (plans || []).filter((p) => p && p.id && p.from && p.targetTs);
    const active = all.filter((p) => !isTerminal(p.status))
      .sort((a, b) => Number(a.targetTs) - Number(b.targetTs));
    const keptActive = active.slice(0, MAX_TOTAL);
    const history = all.filter((p) => isTerminal(p.status))
      .sort((a, b) => (Number(b.created) || Number(b.targetTs)) - (Number(a.created) || Number(a.targetTs)));
    const room = Math.max(0, Math.min(MAX_HISTORY, MAX_TOTAL - keptActive.length));
    return keptActive.concat(history.slice(0, room));
  }

  function save(plans) {
    let out = pick(plans);
    const write = () => {
      const payload = out.map((p) => {
        const copy = Object.assign({}, p);
        if (isTerminal(copy.status)) delete copy.raw; // 终态不再需要原始签名
        return copy;
      });
      window.localStorage.setItem(KEY, JSON.stringify(payload));
    };
    try {
      write();
    } catch (e) {
      // 配额满：把历史压到 50 条再试一次；仍失败就只保留未完成的任务
      const active = out.filter((p) => !isTerminal(p.status));
      const history = out.filter((p) => isTerminal(p.status)).slice(0, 50);
      out = active.concat(history);
      try { write(); } catch (e2) {
        out = active;
        try { write(); } catch (e3) { /* 浏览器禁用存储，只能留在内存 */ }
      }
    }
    return out.sort((a, b) => Number(b.targetTs) - Number(a.targetTs));
  }

  function newId() {
    return 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  root.PlanStore = { load, save, newId, KEY, MAX_HISTORY, MAX_TOTAL, isTerminal };
})(window);
