/* 定时转账 · 纯逻辑（不碰 DOM、不碰网络、不碰私钥）
 *
 * 浏览器里挂 window.SGCore；Node 里 require 出来跑单测（tests/core.test.js）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SGCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DECIMALS = 18;
  const MIN_LEAD_SEC = 15;          // 最快提前 15 秒（中继若要求更晚，提交会被拒，按提示顺延）
  const MAX_LEAD_SEC = 30 * 86400;  // 最远 30 天
  const TERMINAL = ['done', 'partial', 'failed', 'expired', 'cancelled', 'missed'];
  const GAS_LIMIT = 21000;          // 纯转账

  const TASK_CN = {
    pending: '排队中', queued: '排队中', submitting: '提交中', running: '发送中', done: '已上链',
    partial: '部分成功', failed: '失败', expired: '已过期', cancelled: '已撤销',
    missed: '错过窗口', unknown: '待核对', error: '未推送',
  };
  const ITEM_CN = {
    pending: '排队中', sent: '已广播', success: '已上链', reverted: '已回滚',
    dropped: '未进块', unknown: '待核对', missed: '错过', cancelled: '已撤销',
    failed: '失败', expired: '已过期',
  };

  function isTerminal(status) { return TERMINAL.indexOf(status) >= 0; }

  /* ── 金额 ── */
  function parseAmount(text, decimals) {
    const d = decimals == null ? DECIMALS : Number(decimals);
    const s = String(text == null ? '' : text).trim().replace(/,/g, '');
    if (!/^\d*(\.\d*)?$/.test(s) || s === '' || s === '.') throw new Error('金额格式不对');
    const parts = s.split('.');
    const intPart = parts[0] || '0';
    let frac = parts[1] || '';
    if (frac.length > d) throw new Error('最多 ' + d + ' 位小数');
    frac = (frac + '0'.repeat(d)).slice(0, d);
    const wei = BigInt(intPart) * (10n ** BigInt(d)) + BigInt(frac || '0');
    if (wei <= 0n) throw new Error('金额要大于 0');
    return wei.toString();
  }

  function formatAmount(wei, decimals, maxFrac) {
    const d = decimals == null ? DECIMALS : Number(decimals);
    const mf = maxFrac == null ? 6 : Number(maxFrac);
    let v;
    try { v = BigInt(String(wei == null ? 0 : wei)); } catch (e) { v = 0n; }
    const base = 10n ** BigInt(d);
    const i = v / base;
    const f = (v % base).toString().padStart(d, '0');
    const frac = f.slice(0, mf).replace(/0+$/, '');
    return i.toString() + (frac ? '.' + frac : '');
  }

  function gweiFromWei(wei) {
    try { return Number(BigInt(String(wei))) / 1e9; } catch (e) { return 0; }
  }
  function weiFromGwei(g) { return BigInt(Math.round(Number(g) * 1e9)).toString(); }

  /* ── 时间 ── */
  function pad2(n) { return String(n).padStart(2, '0'); }

  /** 本地时间文字：MM-DD HH:mm（跨年才带年） */
  function fmtLocal(tsSec, withSec) {
    const d = new Date(Number(tsSec) * 1000);
    if (!Number.isFinite(d.getTime())) return '—';
    const sameYear = d.getFullYear() === new Date().getFullYear();
    const date = (sameYear ? '' : d.getFullYear() + '-') + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    return date + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + (withSec ? ':' + pad2(d.getSeconds()) : '');
  }

  /** 今天 / 明天 / MM-DD */
  function dayWord(tsSec) {
    const d = new Date(Number(tsSec) * 1000);
    if (!Number.isFinite(d.getTime())) return '';
    const a = new Date(); a.setHours(0, 0, 0, 0);
    const b = new Date(d); b.setHours(0, 0, 0, 0);
    const diff = Math.round((b - a) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    if (diff === -1) return '昨天';
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function fmtWhen(tsSec) { return dayWord(tsSec) + ' ' + fmtLocal(tsSec).split(' ')[1]; }

  /** 倒计时文字；ms 为剩余毫秒 */
  function fmtClock(ms) {
    const t = Math.max(0, Number(ms) || 0);
    if (t >= 86400000) {
      const d = Math.floor(t / 86400000);
      const rem = t - d * 86400000;
      return { text: d + ' 天 ' + pad2(Math.floor(rem / 3600000)) + ':' + pad2(Math.floor((rem % 3600000) / 60000)), frac: '', cls: '' };
    }
    const h = Math.floor(t / 3600000);
    const m = Math.floor((t % 3600000) / 60000);
    const s = Math.floor((t % 60000) / 1000);
    if (t < 60000) {
      return { text: '00:00:' + pad2(s), frac: '.' + String(Math.floor(t % 1000)).padStart(3, '0'), cls: t < 10000 ? 'hot' : 'soon' };
    }
    return { text: pad2(h) + ':' + pad2(m) + ':' + pad2(s), frac: '', cls: t < 120000 ? 'soon' : '' };
  }

  /** 选定的本地时间 → 链上秒（用链头时间校正本机时钟漂移） */
  function chainTarget(pickedLocalMs, chainNowSec, nowMs) {
    return Math.round(Number(chainNowSec) + (Number(pickedLocalMs) - Number(nowMs)) / 1000);
  }

  /** 校验目标时间；返回 null 表示通过，否则返回中文原因 */
  function validateTarget(targetSec, chainNowSec) {
    const lead = Number(targetSec) - Number(chainNowSec);
    if (!Number.isFinite(lead)) return '时间不合法';
    if (lead < MIN_LEAD_SEC) return '至少要提前 ' + MIN_LEAD_SEC + ' 秒（现在 ' + Math.max(0, Math.round(lead)) + ' 秒）';
    if (lead > MAX_LEAD_SEC) return '最多只能预约 30 天内';
    if (!Number.isInteger(Number(targetSec))) return '时间必须精确到秒';
    return null;
  }

  /** 同一钱包：新的一笔必须晚于所有未完成的预约，否则 nonce 会倒序卡住 */
  function laterThanActive(plans, from, targetSec) {
    const key = String(from || '').toLowerCase();
    let maxT = 0;
    for (const p of plans || []) {
      if (String(p.from || '').toLowerCase() !== key) continue;
      if (isTerminal(p.status) || p.status === 'cancelled') continue;
      if (Number(p.targetTs) > maxT) maxT = Number(p.targetTs);
    }
    if (maxT && Number(targetSec) <= maxT) return { ok: false, lastTarget: maxT };
    return { ok: true, lastTarget: maxT };
  }

  /** nonce = max(链上 pending, 已有预约的 nonce+1) */
  function nextNonce(baseNonce, plans, from) {
    const key = String(from || '').toLowerCase();
    let n = Number(baseNonce) || 0;
    for (const p of plans || []) {
      if (String(p.from || '').toLowerCase() !== key) continue;
      if (isTerminal(p.status) || p.status === 'cancelled') continue;
      if (Number.isInteger(Number(p.nonce)) && Number(p.nonce) >= n) n = Number(p.nonce) + 1;
    }
    return n;
  }

  /** 该钱包已占用的余额（未完成预约的金额 + 手续费） */
  function reservedWei(plans, from) {
    const key = String(from || '').toLowerCase();
    let total = 0n;
    for (const p of plans || []) {
      if (String(p.from || '').toLowerCase() !== key) continue;
      if (isTerminal(p.status) || p.status === 'cancelled') continue;
      try {
        total += BigInt(p.amountWei || 0) + BigInt(p.gasLimit || 0) * BigInt(p.gasPriceWei || 0);
      } catch (e) { /* ignore */ }
    }
    return total;
  }

  /** 活跃预约里占用的转账本金（DAI） */
  function reservedTokenWei(plans, from) {
    const key = String(from || '').toLowerCase();
    let total = 0n;
    for (const p of plans || []) {
      if (String(p.from || '').toLowerCase() !== key) continue;
      if (isTerminal(p.status) || p.status === 'cancelled') continue;
      try { total += BigInt(p.amountWei || 0); } catch (e) { /* ignore */ }
    }
    return total;
  }

  /** 活跃预约里占用的手续费（gasDAI） */
  function reservedFeeWei(plans, from) {
    const key = String(from || '').toLowerCase();
    let total = 0n;
    for (const p of plans || []) {
      if (String(p.from || '').toLowerCase() !== key) continue;
      if (isTerminal(p.status) || p.status === 'cancelled') continue;
      try { total += BigInt(p.gasLimit || 0) * BigInt(p.gasPriceWei || 0); } catch (e) { /* ignore */ }
    }
    return total;
  }

  function feeWei(gasLimit, gasPriceWei) {
    return BigInt(gasLimit || 0) * BigInt(gasPriceWei || 0);
  }

  /* ── 展示 ── */
  function shortAddr(a) {
    const s = String(a || '');
    return s.length > 12 ? s.slice(0, 6) + '…' + s.slice(-4) : s;
  }

  /** 计划在界面上的主状态 */
  function planState(p) {
    if (!p) return { key: 'idle', text: '—', cls: '' };
    if (p.status === 'error') return { key: 'error', text: '未推送', cls: 'bad' };
    if (p.via === 'local' && p.status === 'pending') return { key: 'queued', text: '本地待发', cls: 'warn' };
    const it = p.itemStatus;
    if (it === 'success') return { key: 'success', text: '已上链', cls: 'ok' };
    if (it === 'reverted') return { key: 'reverted', text: '已回滚', cls: 'bad' };
    if (it === 'dropped') return { key: 'dropped', text: '未进块', cls: 'bad' };
    if (it === 'missed') return { key: 'missed', text: '错过窗口', cls: 'bad' };
    if (p.status === 'running' || it === 'sent') return { key: 'running', text: '发送中', cls: 'warn' };
    if (p.status === 'cancelled') return { key: 'cancelled', text: '已撤销', cls: '' };
    if (isTerminal(p.status)) return { key: p.status, text: TASK_CN[p.status] || p.status, cls: 'bad' };
    return { key: 'queued', text: '排队中', cls: 'warn' };
  }

  /** 汇总：{ active, next, count } */
  function summarize(plans, nowMs) {
    const list = (plans || []).slice().sort((a, b) => Number(a.targetTs) - Number(b.targetTs));
    const active = list.filter((p) => !isTerminal(p.status) && p.status !== 'error');
    const next = active[0] || null;
    return { active, next, count: active.length };
  }

  function idempotencyKey(plan) {
    return 'sgxfer:' + String(plan.id) + ':' + String(plan.rawHash || '').slice(2, 12);
  }

  /* ── 批量名单 ── */
  const BATCH_MAX = 50;
  const BATCH_MIN = 20;

  /**
   * 解析粘贴的收款名单。
   * opts.mode = 'pair'（地址,金额）| 'addr'（只填地址，金额统一）
   * 返回 { rows, stats, skipped }；row.status = ok | dup | bad
   * 不做校验和（core 不引 ethers），调用方用 Chain.toChecksum 再补。
   */
  function parseRecipients(text, opts) {
    const o = opts || {};
    const mode = o.mode === 'addr' ? 'addr' : 'pair';
    const lines = String(text == null ? '' : text).split(/\r?\n/);
    const rows = [];
    const seen = Object.create(null);

    lines.forEach((rawLine, i) => {
      const line = rawLine.trim();
      if (!line || line.charAt(0) === '#') return;

      const norm = line.replace(/[\t;；，]/g, ',');
      const parts = norm.indexOf(',') >= 0
        ? norm.split(',').map((s) => s.trim()).filter((s) => s !== '')
        : line.split(/\s+/);

      const addrRaw = parts[0] || '';
      const amtRaw = parts[1] || '';
      const row = {
        line: i + 1, raw: line, addr: addrRaw, addrLower: addrRaw.toLowerCase(),
        amountWei: '', status: 'ok', reason: '', dupOf: 0,
      };

      if (!/^0x[0-9a-fA-F]{40}$/.test(addrRaw)) {
        row.status = 'bad';
        row.reason = '地址格式不对';
        rows.push(row);
        return;
      }
      if (mode === 'pair') {
        try {
          row.amountWei = parseAmount(amtRaw);
        } catch (e) {
          row.status = 'bad';
          row.reason = amtRaw ? e.message : '缺金额';
          rows.push(row);
          return;
        }
      }
      if (seen[row.addrLower]) {
        row.status = 'dup';
        row.dupOf = seen[row.addrLower];
        row.reason = '与第 ' + seen[row.addrLower] + ' 行重复';
        rows.push(row);
        return;
      }
      seen[row.addrLower] = row.line;
      rows.push(row);
    });

    const stats = { total: rows.length, ok: 0, dup: 0, bad: 0 };
    rows.forEach((r) => {
      if (r.status === 'ok') stats.ok++;
      else if (r.status === 'dup') stats.dup++;
      else stats.bad++;
    });
    return { rows, stats, skipped: 0 };
  }

  /** 一个批次的进度统计 */
  function batchStats(plans) {
    const list = plans || [];
    const st = { total: list.length, done: 0, fail: 0, run: 0, pending: 0, next: null, start: null, end: null };
    let nextT = null;
    list.forEach((p) => {
      const it = p.itemStatus;
      if (it === 'success' || p.status === 'done' || p.status === 'partial') st.done++;
      else if (['reverted', 'dropped', 'missed', 'failed', 'cancelled'].indexOf(it) >= 0) st.fail++;
      else if (['failed', 'expired', 'cancelled', 'missed'].indexOf(p.status) >= 0) st.fail++;
      else if (p.status === 'running' || it === 'sent') st.run++;
      else st.pending++;
      const t = Number(p.targetTs);
      if (st.start == null || t < st.start) st.start = t;
      if (st.end == null || t > st.end) st.end = t;
      if (it !== 'success' && p.status !== 'done' && !isTerminal(p.status) && p.status !== 'error') {
        if (nextT == null || t < nextT) nextT = t;
      }
    });
    st.next = nextT;
    st.allDone = st.total > 0 && st.done + st.fail === st.total;
    return st;
  }

  /** 按 batchId 聚合 */
  function groupBatches(plans) {
    const map = new Map();
    (plans || []).forEach((p) => {
      if (!p.batchId) return;
      let g = map.get(p.batchId);
      if (!g) { g = { id: p.batchId, plans: [] }; map.set(p.batchId, g); }
      g.plans.push(p);
    });
    const out = [];
    map.forEach((g) => {
      g.plans.sort((a, b) => Number(a.targetTs) - Number(b.targetTs));
      g.stats = batchStats(g.plans);
      g.from = g.plans[0].from;
      g.label = g.plans[0].batchLabel || '';
      g.gap = Number(g.plans[0].batchGap || 0);
      g.win = Number(g.plans[0].batchWin || 0);
      g.createdAt = Number(g.plans[0].created || 0);
      g.amountWei = g.plans[0].amountWei;
      g.sameAmount = g.plans.every((p) => p.amountWei === g.plans[0].amountWei);
      out.push(g);
    });
    out.sort((a, b) => b.stats.start - a.stats.start);
    return out;
  }

  return {
    DECIMALS, GAS_LIMIT, MIN_LEAD_SEC, MAX_LEAD_SEC, TERMINAL, TASK_CN, ITEM_CN,
    isTerminal, parseAmount, formatAmount, gweiFromWei, weiFromGwei,
    pad2, fmtLocal, dayWord, fmtWhen, fmtClock,
    chainTarget, validateTarget, laterThanActive, nextNonce, reservedWei, reservedTokenWei, reservedFeeWei, feeWei,
    shortAddr, planState, summarize, idempotencyKey,
    BATCH_MAX, BATCH_MIN, parseRecipients, batchStats, groupBatches,
  };
});
