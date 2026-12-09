/* 批量转账：B 三步（名单 → 节奏 → 签名）+ 方案 1 粘贴识别 + 首页批次卡
 *
 * 一次本地签名 N 笔（20–50），把 N 笔压进一个几秒的随机窗口交给中继；
 * 每笔仍是独立任务、各自 targetTs，中继侧不需要改接口。
 */
(function () {
  'use strict';
  const C = window.SGCore;
  const $ = (id) => document.getElementById(id);
  const MAX = C.BATCH_MAX;
  const dai2 = (wei) => {
    try {
      const f = Number(C.formatAmount(wei, 18, 18));
      return isFinite(f) ? f.toFixed(2) : C.formatAmount(wei, 18, 2);
    } catch (e) { return A.fmt6(wei); }
  };
  const TOKEN_GAS = window.Chain.TOKEN_GAS;
  const PRESETS = [5, 15, 30, 60];

  let A = null;        // app.js 桥
  let B = null;        // 草稿
  let built = false;
  let batchSheetId = '';
  let lastParse = 0;

  /* ═════════ 桥 ═════════ */
  function init(bridge) {
    A = bridge;
    if (!built) { build(); bind(); built = true; }
    if (A.S.demo && !A.S.plans.some((p) => p.batchId === 'b_demo')) seedDemo();
    renderHome();
  }

  function open() {
    const w = A.selectedWallet();
    B = {
      step: 1, mode: 'pair', text: '', rows: [], stats: { total: 0, ok: 0, dup: 0, bad: 0 },
      uni: '1.5', win: 3, seed: (Math.random() * 1e9) | 0, startTs: defaultStart(), signing: false, prog: null, ignoreBad: false,
    };
    const pg = $('bPage');
    pg.hidden = false;
    void pg.offsetWidth;
    pg.classList.add('on');
    document.body.classList.add('has-batch');
    render();
    setTimeout(() => { const t = $('bText'); if (t && !t.value) t.focus(); }, 240);
  }

  function close() {
    if (B && B.signing) { A.toast('正在签名，稍等一下'); return; }
    if (B && (B.step > 1 || B.rows.length) && !window.confirm('退出会丢弃这次的名单，确定？')) return;
    const pg = $('bPage');
    pg.classList.remove('on');
    pg.hidden = true;
    document.body.classList.remove('has-batch');
  }

  function defaultStart() {
    const w = A.selectedWallet();
    let t = Math.ceil(A.wallNow() + 60);
    if (w) {
      const o = C.laterThanActive(A.S.plans, w.address, 0);
      if (o.lastTarget) t = Math.max(t, Number(o.lastTarget) + 2);
    }
    return t;
  }

  /* ═════════ 名单解析 ═════════ */
  function recalc() {
    const parsed = C.parseRecipients(B.text, { mode: B.mode });
    const w = A.selectedWallet();
    const me = w ? String(w.address).toLowerCase() : '';
    parsed.rows.forEach((r) => {
      if (r.status === 'bad') return;
      const mixed = /[a-f]/.test(r.addr) && /[A-F]/.test(r.addr);
      if (mixed) {
        try { r.addr = window.Chain.toChecksum(r.addr); }
        catch (e) { r.status = 'bad'; r.reason = '校验和不匹配，改成全小写也能通过'; return; }
      }
      if (me && r.addrLower === me) { r.status = 'self'; r.reason = '这是付款钱包自己'; }
    });
    const stats = { total: parsed.rows.length, ok: 0, warn: 0, bad: 0 };
    parsed.rows.forEach((r) => {
      if (r.status === 'ok') stats.ok++;
      else if (r.status === 'dup' || r.status === 'self') stats.warn++;
      else stats.bad++;
    });
    B.rows = parsed.rows;
    B.stats = stats;
  }

  function validRows() {
    return B.rows.filter((r) => r.status === 'ok');
  }

  function rowAmountWei(r) {
    if (B.mode === 'addr') {
      try { return C.parseAmount(B.uni); } catch (e) { return ''; }
    }
    return r.amountWei;
  }

  function totalWei() {
    let t = 0n;
    validRows().forEach((r) => {
      const a = rowAmountWei(r);
      if (a) t += BigInt(a);
    });
    return t;
  }

  function minGwei() {
    const net = A.S.chain && A.S.chain.ok ? Number(C.gweiFromWei(A.S.chain.gasPriceWei || 0)) : 0;
    return Math.max(Number(A.S.gasGwei) || 12, Math.ceil(net));
  }

  function feeEach() {
    return BigInt(C.feeWei(TOKEN_GAS, C.weiFromGwei(minGwei())));
  }

  /* ═════════ 渲染 ═════════ */
  function render() {
    if (!B) return;
    $('bNo').textContent = B.step + ' / 3';
    $('bTtl').textContent = B.step === 3 ? '确认并签名' : '新建批量转账';
    $('bBack').hidden = B.step === 1;
    document.querySelectorAll('#bSteps .bs').forEach((el, i) => {
      el.classList.toggle('on', i + 1 === B.step);
      el.classList.toggle('done', i + 1 < B.step);
    });
    document.querySelectorAll('.bp').forEach((el, i) => el.classList.toggle('on', i + 1 === B.step));
    $('bBody').scrollTop = 0;
    if (B.step === 1) renderP1();
    else if (B.step === 2) renderP2();
    else renderP3();
    renderCta();
  }

  /** 钱包切换后：清掉按旧钱包算好的缓存，再整体刷新 */
  function refresh() {
    if (!B) return;
    B._offs = null; B._end = null; B._total = null; B._fee = null; B._nonce0 = null;
    if (B.step >= 2) renderP2();
    render();
  }

  function renderP1() {
    const ta = $('bText');
    if (document.activeElement !== ta && ta.value !== B.text) ta.value = B.text;
    $('bMode').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.m === B.mode));
    $('bUniWrap').hidden = B.mode !== 'addr';
    const s = B.stats;
    $('bOkN').textContent = s.ok;
    $('bWarnN').textContent = s.warn;
    $('bBadN').textContent = s.bad;
    $('bLines').textContent = s.total ? s.total + ' 行' : '粘贴后自动识别';

    const prob = $('bProb');
    prob.innerHTML = '';
    const bads = B.rows.filter((r) => r.status === 'bad' || r.status === 'dup' || r.status === 'self');
    if (!B.rows.length) {
      const p = document.createElement('div'); p.className = 'bempty';
      p.textContent = '还没有识别到地址。从 Excel 复制「地址, 金额」两列，直接粘到上面。';
      prob.appendChild(p);
    } else if (!bads.length) {
      const p = document.createElement('div'); p.className = 'bokline';
      p.innerHTML = '✓ 全部 ' + s.ok + ' 笔格式正确';
      prob.appendChild(p);
    } else {
      const head = document.createElement('div');
      head.className = 'bphd';
      head.innerHTML = '<span>需要处理 ' + bads.length + ' 行</span><em>其余 ' + s.ok + ' 笔已就绪</em>';
      prob.appendChild(head);
      bads.slice(0, 3).forEach((r) => {
        const row = document.createElement('div');
        row.className = 'bpr ' + (r.status === 'bad' ? 'bad' : 'warn');
        const a = rowAmountWei(r);
        row.innerHTML = '<i class="bpd"></i><b>' + C.shortAddr(r.addr) + '</b><em>' +
          (a ? A.fmt6(a) : '—') + '</em><span>' + r.reason + '</span>';
        const x = document.createElement('button');
        x.type = 'button'; x.className = 'bpx'; x.textContent = '×';
        x.title = '删掉这一行';
        x.addEventListener('click', () => {
          const lines = B.text.split(/\r?\n/);
          lines.splice(r.line - 1, 1);
          B.text = lines.join('\n');
          recalc(); renderP1(); renderCta();
        });
        row.appendChild(x);
        prob.appendChild(row);
      });
      if (bads.length > 3) {
        const more = document.createElement('div'); more.className = 'bmore';
        more.textContent = '… 还有 ' + (bads.length - 3) + ' 行';
        prob.appendChild(more);
      }
    }
    const total = totalWei();
    $('bTotal').innerHTML = s.ok
      ? '<b>' + s.ok + '</b> 笔 · 合计 <b>' + dai2(total) + '</b> DAI'
      : '—';
    const last = lastBatch();
    $('bReuse').hidden = !last;
  }

  function rhythmText(g) {
    if (g.gap) return '每 ' + (g.gap >= 60 ? Math.round(g.gap / 60) + ' 分钟' : g.gap + ' 秒') + '一笔';
    return g.win ? '随机 ' + g.win + ' 秒内发完' : '同时发出';
  }

  function hhmmss(ts) {
    const d = new Date(Number(ts) * 1000);
    return C.pad2(d.getHours()) + ':' + C.pad2(d.getMinutes()) + ':' + C.pad2(d.getSeconds());
  }

  function spanText(sec) {
    if (sec < 60) return sec + ' 秒';
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ' 分' + (s ? ' ' + s + ' 秒' : '');
  }

  function mulberry32(a) {
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* 把 n 笔压进 win 秒：秒级时间戳上做随机落点，按 nonce 顺序递增 */
  function batchOffsets(n) {
    if (!B._offs || B._offN !== n || B._offW !== B.win) {
      const rnd = mulberry32(B.seed || 1);
      const arr = [];
      for (let i = 0; i < n; i++) arr.push(Math.floor(rnd() * (B.win + 1)));
      arr.sort((a, b) => a - b);
      if (arr.length) arr[0] = 0;
      B._offs = arr; B._offN = n; B._offW = B.win;
    }
    return B._offs;
  }

  function renderP2() {
    const rows = validRows();
    const n = rows.length;
    let start = Math.round(B.startTs);
    const offs = batchOffsets(n);
    const last = start + (n ? offs[n - 1] : 0);
    const w = A.selectedWallet();
    const o = w ? C.laterThanActive(A.S.plans, w.address, start) : { ok: true, lastTarget: 0 };
    if (!o.ok) {
      start = Math.round(Number(o.lastTarget) + 1);
      B.startTs = start;
    }
    const end = start + (n ? offs[n - 1] : 0);

    $('bWinBig').textContent = B.win ? B.win : '同时';
    $('bWinEm').textContent = B.win ? '秒内发完' : '发出';
    $('bStart').textContent = hhmmss(start);
    $('bEnd').textContent = hhmmss(end);
    $('bSpan').textContent = B.win ? spanText(Math.max(0, end - start)) : '同一秒';
    $('bDensity').textContent = n + ' 笔 · ' + (B.win ? '密度随机' : '同一秒发出');

    const ruler = $('bRuler');
    ruler.innerHTML = '';
    if (!B.win) {
      const one = document.createElement('i');
      one.className = 'p2';
      one.style.width = '100%';
      one.style.height = '26px';
      ruler.appendChild(one);
    } else {
      const cols = 16;
      const bucket = new Array(cols).fill(0);
      offs.forEach((off) => {
        const k = Math.min(cols - 1, Math.floor((off / (B.win + 1)) * cols));
        bucket[k]++;
      });
      const peak = Math.max(1, ...bucket);
      bucket.forEach((c) => {
        const i2 = document.createElement('i');
        i2.style.height = (9 + Math.round((c / peak) * 26)) + 'px';
        if (c === peak && c > 0) i2.className = 'p2';
        ruler.appendChild(i2);
      });
    }
    $('bWinChips').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.w) === B.win));

    const ww = A.selectedWallet();
    const nonce0 = ww ? C.nextNonce(Number(ww.nonce || 0), A.S.plans, ww.address) : 0;

    const order = $('bOrder');
    order.innerHTML = '';
    rows.slice(0, 5).forEach((r, i) => {
      const row = document.createElement('div');
      row.className = 'borow';
      const dot = i === 0 ? 'ok' : '';
      row.innerHTML = '<i class="bod ' + dot + '"></i><span class="bon">#' + (nonce0 + i) + '</span>' +
        '<span class="boa">' + C.shortAddr(r.addr) + '</span>' +
        '<span class="bom">' + A.fmt6(rowAmountWei(r)) + '</span>' +
        '<span class="bot">' + hhmmss(start + offs[i]) + '</span>';
      order.appendChild(row);
    });
    $('bPre').textContent = '前 ' + Math.min(5, n) + ' 笔';
    $('bMore').textContent = n > 5 ? '… 还有 ' + (n - 5) + ' 笔' : '';

    // 校验
    const total = totalWei();
    const fee = feeEach() * BigInt(n);
    const tok = w && w.tokenBalance != null ? BigInt(w.tokenBalance) : null;
    const bal = w && w.balance != null ? BigInt(w.balance) : null;
    const checks = [
      ['本金够', tok == null ? '读取中…' : (tok >= total ? '✓' : '不够'),
        tok == null ? dai2(total) + ' DAI' : dai2(total) + ' / ' + dai2(tok) + ' DAI', tok == null || tok >= total],
      ['手续费够', bal == null ? '读取中…' : '≈' + A.fmt6(fee) + ' gasDAI',
        bal == null ? '' : A.fmt6(bal) + ' 可用', bal == null || bal >= fee],
      ['nonce 连续', '#' + nonce0 + ' – #' + (nonce0 + Math.max(0, n - 1)), '', true],
    ];
    const box = $('bCheck');
    box.innerHTML = '';
    checks.forEach((c) => {
      const row = document.createElement('div');
      row.className = 'bchk' + (c[3] ? '' : ' no');
      row.innerHTML = '<i>' + (c[3] ? '✓' : '!') + '</i><span>' + c[0] + '</span><b>' + c[1] + '</b>' +
        (c[2] ? '<em>' + c[2] + '</em>' : '');
      box.appendChild(row);
    });

    B._end = end;
    B._total = total;
    B._fee = fee;
    B._nonce0 = nonce0;
  }

  function renderP3() {
    const rows = validRows();
    const n = rows.length;
    const w = A.selectedWallet();
    const total = B._total != null ? B._total : totalWei();
    const fee = B._fee != null ? B._fee : feeEach() * BigInt(n);
    const nonce0 = B._nonce0 != null ? B._nonce0 : 0;

    const wb = $('b3Wallet');
    wb.className = 'bwallet' + (w ? '' : ' empty');
    wb.innerHTML = w
      ? '<span class="bwi">◈</span><span class="bwt"><b>' + (w.label || C.shortAddr(w.address)) + '</b><small>' +
        C.shortAddr(w.address) + ' · ' + (w.tokenBalance != null ? A.fmt6(w.tokenBalance) : '—') + ' DAI</small></span><em>更换 ›</em>'
      : '<span class="bwi">＋</span><span class="bwt"><b>添加付款钱包</b><small>默认只存内存 · 可勾选保留</small></span><em>›</em>';

    $('b3Count').textContent = n + ' 笔 · ' + (B.win ? B.win + ' 秒内随机发完' : '同时发出');
    const list = $('b3Rows');
    list.innerHTML = '';
    const cfg = [
      ['首笔', C.dayWord(Math.round(B.startTs)) + ' ' + hhmmss(B.startTs)],
      ['末笔', C.dayWord(B._end || B.startTs) + ' ' + hhmmss(B._end || B.startTs)],
      ['合计', dai2(total) + ' DAI'],
      ['手续费上限', '≈' + A.fmt6(fee) + ' gasDAI'],
      ['nonce', '#' + nonce0 + ' – #' + (nonce0 + Math.max(0, n - 1))],
      ['方式', '中继托管 · 关掉页面也会继续'],
    ];
    cfg.forEach((c) => {
      const row = document.createElement('div');
      row.className = 'b3r';
      row.innerHTML = '<span>' + c[0] + '</span><b>' + c[1] + '</b>';
      list.appendChild(row);
    });

    const tok = w && w.tokenBalance != null ? BigInt(w.tokenBalance) : null;
    const bal = w && w.balance != null ? BigInt(w.balance) : null;
    const cks = [
      ['本金够', tok == null ? dai2(total) + ' DAI' : dai2(total) + ' / ' + dai2(tok) + ' DAI', tok == null || tok >= total],
      ['手续费上限', '≈' + A.fmt6(fee) + ' gasDAI', bal == null || bal >= fee],
      ['nonce 连续', '#' + nonce0 + ' – #' + (nonce0 + Math.max(0, n - 1)), true],
    ];
    const cb = $('b3Check');
    cb.innerHTML = '';
    cks.forEach((c) => {
      const row = document.createElement('div');
      row.className = 'bchk' + (c[2] ? '' : ' no');
      row.innerHTML = '<i>' + (c[2] ? '✓' : '!') + '</i><span>' + c[0] + '</span><b>' + c[1] + '</b>';
      cb.appendChild(row);
    });

    const ob = $('b3Order');
    ob.innerHTML = '';
    rows.slice(0, 3).forEach((r, i) => {
      const row = document.createElement('div');
      row.className = 'borow';
      row.innerHTML = '<i class="bod' + (i === 0 ? ' ok' : '') + '"></i><span class="bon">#' + (nonce0 + i) + '</span>' +
        '<span class="boa">' + C.shortAddr(r.addr) + '</span>' +
        '<span class="bom">' + A.fmt6(rowAmountWei(r)) + '</span>' +
        '<span class="bot">' + hhmmss(Math.round(B.startTs) + batchOffsets(n)[i]) + '</span>';
      ob.appendChild(row);
    });
    $('b3More').textContent = n > 3 ? '… 还有 ' + (n - 3) + ' 笔' : '';

    const relayOk = !!(window.Relay.enabled() && window.Relay.cfg().key);
    const $sum = $('b3Sum');
    $sum.className = 'b3sum' + (relayOk ? '' : ' warn');
    $sum.innerHTML = relayOk
      ? '✓ 中继已配置 · 签名后立刻交接'
      : '！批量转账需要中继，先在首页启用并填 key';
  }

  function renderCta() {
    const btn = $('bCta');
    const n = validRows().length;
    btn.classList.toggle('wait', false);
    if (B.signing && B.prog) {
      btn.disabled = true;
      btn.textContent = B.prog.phase === 'sign'
        ? '本地签名中 ' + B.prog.i + ' / ' + B.prog.n
        : '交给中继 ' + B.prog.i + ' / ' + B.prog.n;
      return;
    }
    btn.disabled = false;
    if (B.step === 1) {
      if (n > MAX) { btn.disabled = true; btn.textContent = '最多 ' + MAX + ' 笔，先删到 50 笔以内'; }
      else if (n === 0) { btn.disabled = true; btn.textContent = '先粘贴收款名单'; }
      else if (B.stats.bad > 0 && !B.ignoreBad) btn.textContent = '跳过 ' + B.stats.bad + ' 行错误 · 继续';
      else btn.textContent = '下一步 · 设定节奏';
    } else if (B.step === 2) {
      const last = Math.round(B.startTs) + (n ? batchOffsets(n)[n - 1] : 0);
      const err = C.validateTarget(last, A.wallNow());
      const w = A.selectedWallet();
      const ord = w ? C.laterThanActive(A.S.plans, w.address, Math.round(B.startTs)) : { ok: true };
      btn.disabled = !!err || !ord.ok;
      btn.textContent = err ? err : (!ord.ok ? '该钱包已有 ' + C.fmtWhen(ord.lastTarget) + ' 的预约，起始要更晚' : '下一步 · 确认并签名');
      $('bFine').textContent = '中继按 nonce 顺序逐笔发；某一笔卡住会重试，后面的等它';
    } else {
      const relayOk = !!(window.Relay.enabled() && window.Relay.cfg().key);
      const hasWallet = !!A.selectedWallet();
      btn.disabled = false;
      btn.textContent = !hasWallet ? '先添加付款钱包' : (relayOk ? '一次签名 · 交给中继' : '先启用中继并填 key');
      $('bFine').textContent = !hasWallet
        ? '付款钱包是批量转账的签名账户，点上方钱包行添加'
        : (relayOk
          ? '签名后即可关页面；每笔都是独立中继任务，互不阻塞'
          : '批量必须走中继：点上面按钮，启用中继并粘贴 key');
    }
    if (B.step === 1) $('bFine').textContent = '自动校验 EIP-55、去重、识别自己地址；支持从 Excel 直接粘贴';
    if (B.step === 2) $('bFine').textContent = '中继按 nonce 顺序逐笔发；某一笔卡住会重试，后面的等它';
    if (B.step === 3) $('bFine').textContent = '签名后即可关页面；每笔都是独立中继任务，互不阻塞';
  }

  /* ═════════ 签名 + 提交 ═════════ */
  async function submit() {
    if (B.signing) return;
    const rows = validRows();
    const n = rows.length;
    const w = A.selectedWallet();
    if (!w || !w.pk) { A.toast('先添加付款钱包（点上方钱包行）'); return; }
    if (!window.Relay.enabled() || !window.Relay.cfg().key) {
      A.toast('批量转账需要中继，先启用中继并填 key');
      A.openRelay();
      return;
    }
    const start = Math.round(B.startTs);
    const offs = batchOffsets(n);
    const last = start + offs[n - 1];
    const err = C.validateTarget(last, A.wallNow());
    if (err) { A.toast(err); return; }

    B.signing = true;
    let batchId = '';
    B.prog = { phase: 'sign', i: 0, n };
    renderCta();
    $('b3Prog').hidden = false;
    $('b3ProgT').textContent = '本地签名中';
    try {
      const [chainNonce, gasWei, bal, tok] = await Promise.all([
        window.Chain.getNonce(w.address, 'latest'),
        window.Chain.getGasPrice().catch(() => (A.S.chain.ok ? A.S.chain.gasPriceWei : C.weiFromGwei(12))),
        window.Chain.getBalance(w.address).catch(() => w.balance || 0n),
        window.Chain.tokenBalance(w.address).catch(() => w.tokenBalance || 0n),
      ]);
      const gwei = Math.max(Number(A.S.gasGwei) || 12, Math.ceil(Number(C.gweiFromWei(gasWei))));
      const price = C.weiFromGwei(gwei);
      const fee = BigInt(C.feeWei(TOKEN_GAS, price));
      const total = totalWei();
      const totalFee = fee * BigInt(n);
      if (BigInt(tok) < total) throw new Error('DAI 不够：需要 ' + A.fmt6(total) + '，只有 ' + A.fmt6(tok));
      if (BigInt(bal) < totalFee) throw new Error('gasDAI 不够付 ' + n + ' 笔手续费（≈' + A.fmt6(totalFee) + '）');
      const base = C.nextNonce(Number(chainNonce), A.S.plans, w.address);
      const o = C.laterThanActive(A.S.plans, w.address, start);
      if (!o.ok) throw new Error('开始时间早于已有预约，请回到上一步调整');

      batchId = 'b_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const plans = [];
      for (let i = 0; i < n; i++) {
        const r = rows[i];
        const signed = await window.Chain.signTokenTransfer({
          privateKey: w.pk, to: r.addr, amountWei: rowAmountWei(r),
          nonce: base + i, gasLimit: TOKEN_GAS, gasPriceWei: price,
        });
        const plan = {
          id: window.PlanStore.newId(), created: Date.now(), from: signed.from, to: r.addr,
          amountWei: rowAmountWei(r), token: 'DAI', tokenAddr: window.Chain.DAI,
          nonce: base + i, gasLimit: TOKEN_GAS, gasPriceWei: price,
          targetTs: start + offs[i], via: 'relay', status: 'submitting', itemStatus: 'pending',
          taskId: '', notified: false, raw: signed.raw, rawHash: signed.hash,
          batchId: batchId, batchIdx: i, batchCount: n, batchGap: 0, batchWin: B.win, batchStart: start,
        };
        plans.push(plan);
        A.S.plans.push(plan);
        B.prog.i = i + 1;
        setProg('sign', i + 1, n, '本地签名中');
        renderCta();
      }
      A.persist();

      B.prog = { phase: 'send', i: 0, n };
      setProg('send', 0, n, '交给中继');
      renderCta();
      await pool(plans, 3, async (plan, i) => {
        try {
          const r = await window.Relay.submit(payload(plan));
          plan.taskId = r.taskId || r.id || '';
          plan.status = 'pending';
          plan.itemStatus = 'pending';
          plan.accepted = r.accepted !== false;
          plan.dup = !!r.duplicate;
          plan.scheduledAt = r.scheduledAt || plan.targetTs;
          plan.error = '';
        } catch (e) {
          plan.status = 'error';
          plan.itemStatus = 'pending';
          plan.error = e.message;
        }
        A.persist();
        B.prog.i = i + 1;
        setProg('send', i + 1, n, '交给中继');
        renderCta();
      });

      const ok = plans.filter((p) => !p.error).length;
      const bad = plans.length - ok;
      A.renderAll();
      B.rows = []; B.text = ''; B.step = 1;
      close();
      if (bad === 0) {
        A.resShow('ok', '批量已交给中继', n + ' 笔 · 首笔 ' + C.fmtWhen(start) + ' · ' + (B.win ? B.win + ' 秒内随机发完' : '同一秒全部交给中继'), { stay: true });
        A.chime(true);
      } else {
        A.resShow('warn', '部分已提交', ok + ' 笔已交给中继 · ' + bad + ' 笔失败，可在批次清单里重推', { stay: true });
      }
    } catch (e) {
      if (batchId) {
        for (let i = A.S.plans.length - 1; i >= 0; i--) {
          if (A.S.plans[i].batchId === batchId) A.S.plans.splice(i, 1);
        }
        A.persist();
        A.renderAll();
      }
      A.toast(e.message);
    } finally {
      B.signing = false;
      B.prog = null;
      if (!$('bPage').hidden) { $('b3Prog').hidden = true; renderCta(); renderP3(); }
    }
  }

  function setProg(phase, i, n, label) {
    $('b3ProgT').textContent = label;
    $('b3ProgN').textContent = i + ' / ' + n;
    $('b3Bar').style.width = Math.round((i / Math.max(1, n)) * 100) + '%';
  }

  function payload(plan) {
    return {
      idempotencyKey: C.idempotencyKey(plan),
      chain: { name: 'anubis', chainId: window.Chain.NET.chainId },
      targetTs: plan.targetTs, notBefore: plan.targetTs - 1, expiresAt: plan.targetTs + 300,
      items: [{ ref: plan.id, raw: plan.raw, maxAttempts: 2 }],
      meta: {
        title: '定时转账 (sgxfer)', app: 'sgxfer/1', from: plan.from, to: plan.to,
        amount: A.fmt6(plan.amountWei), amountWei: plan.amountWei,
        token: 'DAI', tokenAddr: plan.tokenAddr,
      },
    };
  }

  async function pool(items, size, fn) {
    let idx = 0;
    const run = async () => {
      while (idx < items.length) {
        const i = idx++;
        await fn(items[i], i);
      }
    };
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
  }

  /* ═════════ 首页批次卡 ═════════ */
  function renderHome() {
    const wrap = $('batchList');
    if (!wrap || !A) return;
    const groups = C.groupBatches(A.S.plans);
    wrap.innerHTML = '';
    wrap.hidden = groups.length === 0;
    groups.forEach((g) => wrap.appendChild(batchCard(g)));
  }

  function batchCard(g) {
    const st = g.stats;
    const total = st.total;
    const pct = total ? Math.round((st.done / total) * 100) : 0;
    const status = st.allDone ? (st.fail === total ? '失败' : st.fail ? '部分失败' : '已完成') : (st.done ? '发放中' : '待发');
    const cls = st.allDone ? (st.fail ? 'warn' : 'ok') : 'on';
    const card = document.createElement('section');
    card.className = 'bcard ' + cls;
    card.dataset.batch = g.id;
    const nextTxt = st.next ? hhmmss(st.next) : '—';
    const ring = '<svg viewBox="0 0 44 44" class="bring"><circle cx="22" cy="22" r="18"/><circle class="arc" cx="22" cy="22" r="18" ' +
      'stroke-dasharray="' + (2 * Math.PI * 18).toFixed(1) + '" stroke-dashoffset="' +
      (2 * Math.PI * 18 * (1 - pct / 100)).toFixed(1) + '"/></svg>';
    card.innerHTML =
      '<div class="bchd"><span class="btag">批量</span><b>' + status + '</b><em>' + total + ' 笔</em>' +
        '<button class="bab" type="button" data-more="' + g.id + '">⋯</button></div>' +
      '<div class="bcbody">' +
        '<div class="bringw">' + ring + '<div class="bn"><b>' + st.done + '</b><em>/ ' + total + '</em></div></div>' +
        '<div class="bctx">' +
          '<div class="bcm">' + (g.sameAmount ? A.fmt6(g.amountWei) + ' DAI → 名单发放' : '多金额 · 名单发放') + '</div>' +
          '<div class="bcs">' + rhythmText(g) + ' · ' +
            hhmmss(st.start) + ' → ' + hhmmss(st.end) + '</div>' +
          (st.next ? '<div class="bcnext">下一笔 <b data-ts="' + st.next + '">' + nextTxt + '</b> · 还剩 ' + (st.pending + st.run) + ' 笔</div>'
            : '<div class="bcnext done">' + (st.fail ? '有 ' + st.fail + ' 笔失败' : '全部完成') + '</div>') +
        '</div>' +
      '</div>' +
      '<div class="bstrip">' + strip(total, st) + '</div>' +
      '<div class="bcstats' + (st.fail ? ' five' : '') + '">' +
        '<div><b>' + st.done + '</b><em>已发出</em></div>' +
        '<div><b>' + st.run + '</b><em>发送中</em></div>' +
        '<div><b>' + st.pending + '</b><em>待发</em></div>' +
        (st.fail ? '<div><b>' + st.fail + '</b><em>失败</em></div>' : '') +
        '<div><b>' + A.fmt6(g.plans.reduce((s, p) => s + BigInt(p.amountWei || 0), 0n)) + '</b><em>总额 DAI</em></div>' +
      '</div>' +
      '<div class="bcacts"><button class="blite" type="button" data-view="' + g.id + '">查看 ' + total + ' 笔清单</button>' +
        (st.allDone ? '<button class="blite danger" type="button" data-clear="' + g.id + '">清除整批</button>'
                    : '<button class="blite" type="button" data-cancel="' + g.id + '">取消剩余</button>') + '</div>';
    card.querySelector('[data-more]').addEventListener('click', () => openBatchSheet(g.id));
    const v = card.querySelector('[data-view]');
    if (v) v.addEventListener('click', () => openBatchSheet(g.id));
    const c = card.querySelector('[data-cancel]');
    if (c) c.addEventListener('click', () => cancelLeft(g.id));
    const cl = card.querySelector('[data-clear]');
    if (cl) cl.addEventListener('click', () => clearBatch(g.id));
    return card;
  }

  function strip(total, st) {
    const max = 40;
    const cells = Math.min(total, max);
    let html = '';
    for (let i = 0; i < cells; i++) {
      const frac = total > max ? (i * total) / max : i;
      const cls = frac < st.done ? 'd' : (frac < st.done + st.run ? 'r' : (st.fail && frac >= total - st.fail ? 'f' : ''));
      html += '<i class="' + cls + '"></i>';
    }
    return html;
  }

  /* ═════════ 批次清单 ═════════ */
  function openBatchSheet(id) {
    const g = C.groupBatches(A.S.plans).find((x) => x.id === id);
    if (!g) return;
    batchSheetId = id;
    $('bsTtl').textContent = '批次 · ' + g.stats.total + ' 笔';
    $('bsMeta').innerHTML = rhythmText(g) +
      ' · ' + hhmmss(g.stats.start) + ' → ' + hhmmss(g.stats.end) +
      '<br><span>' + C.shortAddr(g.from) + ' · 已发 ' + g.stats.done + ' / ' + g.stats.total + '</span>';
    const list = $('bsList');
    list.innerHTML = '';
    g.plans.forEach((p, i) => {
      const st = C.planState(p);
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'bsrow';
      row.innerHTML = '<i class="bpd ' + st.cls + '"></i><b>' + (i + 1) + '</b>' +
        '<span class="bsa">' + C.shortAddr(p.to) + '</span>' +
        '<span class="bsm">' + A.fmt6(p.amountWei) + '</span>' +
        '<span class="bst">' + hhmmss(p.targetTs) + '</span>' +
        '<em class="' + st.cls + '">' + st.text + '</em>';
      if (C.isTerminal(p.status) || p.status === 'error') {
        const clr = document.createElement('span');
        clr.className = 'bclr'; clr.textContent = '清除'; clr.title = '清除这条记录';
        clr.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!window.confirm('清除这条记录？只删本机记录，不影响链上已经发生的事。')) return;
          A.S.plans = A.S.plans.filter((x) => x.id !== p.id);
          A.persist(); A.renderAll(); A.toast('记录已清除');
          openBatchSheet(id);
        });
        row.appendChild(clr);
      }
      row.addEventListener('click', () => { $('bSheet').hidden = true; A.openPlan(p.id); });
      list.appendChild(row);
    });
    const left = g.plans.filter((p) => !C.isTerminal(p.status) && p.status !== 'error' && p.itemStatus !== 'success').length;
    $('bsCancel').hidden = false;
    $('bsCancel').textContent = left ? '取消剩余 ' + left + ' 笔' : '没有可取消的';
    $('bsCancel').disabled = !left;
    const doneAll = g.stats.allDone;
    $('bsCancel').hidden = doneAll;
    $('bsClear').hidden = !doneAll;
    $('bsClear').textContent = '清除整批 · ' + g.stats.total + ' 笔';
    $('bSheet').hidden = false;
    $('bSheet').classList.add('on');
    document.body.classList.add('has-sheet');
  }

  /** 整批记录一次清掉（只删本机记录，链上已发生的不受影响） */
  function clearBatch(id) {
    const g = C.groupBatches(A.S.plans).find((x) => x.id === id);
    if (!g) return;
    if (!g.stats.allDone) { A.toast('这一批还有没发完的笔，先取消剩余'); return; }
    if (!window.confirm('清除这一批 ' + g.stats.total + ' 条记录？只删本机记录，不影响链上已经发生的事。')) return;
    A.S.plans = A.S.plans.filter((p) => p.batchId !== id);
    A.persist();
    A.renderAll();
    A.toast('批次记录已清除');
    $('bSheet').hidden = true;
    $('bSheet').classList.remove('on');
    document.body.classList.remove('has-sheet');
  }

  async function cancelLeft(id) {
    const g = C.groupBatches(A.S.plans).find((x) => x.id === id);
    if (!g) return;
    if (!window.confirm('取消这个批次里还没发出的笔？已经发出的不受影响。')) return;
    const left = g.plans.filter((p) => !C.isTerminal(p.status) && p.status !== 'error' && p.itemStatus !== 'success');
    if (!left.length) { A.toast('没有可取消的'); return; }
    if (A.S.demo) {
      left.forEach((p) => { p.status = 'cancelled'; p.itemStatus = 'cancelled'; });
      A.persist(); A.renderAll(); A.toast('演示：已取消剩余 ' + left.length + ' 笔');
      return;
    }
    if (!window.confirm('取消这个批次剩下的 ' + left.length + ' 笔？已经发出去的撤不回。')) return;
    for (const p of left) {
      try {
        if (p.taskId) await window.Relay.cancel(p.taskId, [p.id]);
        p.status = 'cancelled';
        p.itemStatus = 'cancelled';
        delete p.raw;
      } catch (e) {
        p.error = e.message;
        p.status = 'error';
      }
    }
    A.persist();
    A.renderAll();
    if (!$('bSheet').hidden) openBatchSheet(id);
    A.toast('已取消剩余 ' + left.length + ' 笔');
  }

  /* ═════════ 复用上次批次 ═════════ */
  function lastBatch() {
    const groups = C.groupBatches(A.S.plans);
    return groups[0] || null;
  }

  function reuse() {
    const g = lastBatch();
    if (!g) return;
    B.text = g.plans.map((p) => p.to + ', ' + A.fmt6(p.amountWei)).join('\n');
    B.mode = 'pair';
    B.win = 3;
    B.startTs = defaultStart();
    recalc(); renderP1(); renderCta();
    A.toast('已填入上次批次的 ' + g.plans.length + ' 个地址');
  }

  /* ═════════ 页面骨架 ═════════ */
  function build() {
    const page = document.createElement('section');
    page.className = 'bpage';
    page.id = 'bPage';
    page.hidden = true;
    page.innerHTML = [
      '<div class="bbox">',
      '<div class="bgrab"></div>',
      '<div class="bnav">',
        '<button class="bbk" id="bBack" type="button" aria-label="上一步">‹</button>',
        '<b id="bTtl">新建批量转账</b>',
        '<span class="bno" id="bNo">1 / 3</span>',
        '<button class="bx" id="bClose" type="button" aria-label="关闭">✕</button>',
      '</div>',
      '<div class="bsteps" id="bSteps">',
        '<div class="bs on" data-s="1"><i>1</i><em>名单</em></div>',
        '<div class="bs" data-s="2"><i>2</i><em>节奏</em></div>',
        '<div class="bs" data-s="3"><i>3</i><em>签名</em></div>',
      '</div>',
      '<div class="bbody" id="bBody">',
        '<div class="bp on" id="bp1">',
          '<section class="bsec">',
            '<div class="bhd"><b>收款名单</b><button class="blk" id="bClip" type="button">读剪贴板</button></div>',
            '<div class="bseg" id="bMode">',
              '<button type="button" data-m="pair" class="on">地址 + 金额</button>',
              '<button type="button" data-m="addr">只填地址</button>',
            '</div>',
            '<div class="buni" id="bUniWrap" hidden><span>每人</span><input id="bUni" inputmode="decimal" value="1.5" autocomplete="off"><span>DAI</span></div>',
            '<textarea id="bText" spellcheck="false" autocomplete="off" placeholder="每行一笔：0x… 或 0x…, 1.5&#10;直接从 Excel 复制两列粘进来；逗号、制表符都行"></textarea>',
            '<button class="bghost" id="bReuse" type="button" hidden>↻ 复用上次批次</button>',
          '</section>',
          '<section class="bsec">',
            '<div class="bhd"><b>识别结果</b><span id="bLines">0 行</span></div>',
            '<div class="bstats">',
              '<div class="bstat ok"><b id="bOkN">0</b><em>有效</em></div>',
              '<div class="bstat warn"><b id="bWarnN">0</b><em>重复/自己</em></div>',
              '<div class="bstat bad"><b id="bBadN">0</b><em>格式错</em></div>',
            '</div>',
            '<div class="bprob" id="bProb"></div>',
            '<div class="bfootline"><span id="bTotal">—</span><button class="blk" id="bView" type="button">查看全部 ›</button></div>',
          '</section>',
        '</div>',
        '<div class="bp" id="bp2">',
          '<section class="bsec">',
            '<div class="bhl">发送窗口</div>',
            '<div class="bhn"><b id="bWinBig">3</b><em id="bWinEm">秒内发完</em></div>',
            '<div class="bhr">',
              '<div><span>起始</span><b id="bStart">—</b></div>',
              '<div><span>收尾</span><b id="bEnd">—</b></div>',
              '<div><span>全程</span><b id="bSpan">—</b></div>',
            '</div>',
            '<div class="bchips" id="bStartChips">',
              '<button type="button" data-k="15">15 秒后</button>',
              '<button type="button" data-k="30">30 秒后</button>',
              '<button type="button" data-k="60">1 分钟后</button>',
              '<button type="button" data-k="300">5 分钟后</button>',
              '<button type="button" data-k="1800">30 分钟后</button>',
              '<button type="button" data-k="tomorrow9">明天 9:00</button>',
            '</div>',
          '</section>',
          '<section class="bsec">',
            '<div class="bhd"><b>发送密度</b><span id="bDensity"></span></div>',
            '<div class="bruler" id="bRuler"></div>',
            '<div class="bchips" id="bWinChips">',
              '<button type="button" data-w="0">同时</button>',
              '<button type="button" data-w="2">2 秒</button>',
              '<button type="button" data-w="3">3 秒</button>',
              '<button type="button" data-w="5">5 秒</button>',
            '</div>',
          '</section>',
          '<section class="bsec">',
            '<div class="bhd"><b>发送顺序</b><span id="bPre">前 4 笔</span></div>',
            '<div class="border" id="bOrder"></div>',
            '<div class="bmore" id="bMore"></div>',
          '</section>',
          '<section class="bsec bcheck" id="bCheck"></section>',
        '</div>',
        '<div class="bp" id="bp3">',
          '<section class="bsec">',
            '<div class="bhd"><b>批次摘要</b><span id="b3Count"></span></div>',
            '<button class="bwallet empty" id="b3Wallet" type="button"></button>',
            '<div class="brows" id="b3Rows"></div>',
            '<div class="b3sum" id="b3Sum"></div>',
          '</section>',
          '<section class="bsec">',
            '<div class="bhd"><b>签名前检查</b><span>本地校验，不联网</span></div>',
            '<div id="b3Check"></div>',
          '</section>',
          '<section class="bsec">',
            '<div class="bhd"><b>发送顺序</b><span>前 3 笔</span></div>',
            '<div class="border" id="b3Order"></div>',
            '<div class="bmore" id="b3More"></div>',
          '</section>',
          '<section class="bsec bprog" id="b3Prog" hidden>',
            '<div class="bhd"><b id="b3ProgT">签名中</b><span id="b3ProgN"></span></div>',
            '<div class="bbar"><i id="b3Bar"></i></div>',
          '</section>',
        '</div>',
      '</div>',
      '<div class="bfoot">',
        '<button class="bcta" id="bCta" type="button">下一步 · 设定节奏</button>',
        '<div class="bfine" id="bFine"></div>',
      '</div>',
      '</div>',
    ].join('');
    document.body.appendChild(page);

    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    sheet.id = 'bSheet';
    sheet.hidden = true;
    sheet.innerHTML = [
      '<div class="box">',
        '<div class="sheetbar"><b id="bsTtl">批次</b><button class="x" data-close="bSheet" type="button" aria-label="关闭">✕</button></div>',
        '<div class="bsmeta" id="bsMeta"></div>',
        '<div class="bslist" id="bsList"></div>',
        '<div class="bsbtns">',
          '<button class="ghostbtn" id="bsCancel" type="button">取消剩余</button>',
          '<button class="ghostbtn danger" id="bsClear" type="button" hidden>清除整批</button>',
          '<button class="ghostbtn" data-close="bSheet" type="button">关闭</button>',
        '</div>',
      '</div>',
    ].join('');
    document.body.appendChild(sheet);
  }

  /* ═════════ 事件 ═════════ */
  function bind() {
    const link = $('batchLink');
    if (link) link.addEventListener('click', (e) => { e.preventDefault(); open(); });

    $('bClose').addEventListener('click', close);
    $('bPage').addEventListener('click', (e) => { if (e.target === $('bPage')) close(); });
    $('bBack').addEventListener('click', () => {
      if (B.step > 1) { B.step--; render(); } else close();
    });
    $('bText').addEventListener('input', () => {
      B.text = $('bText').value;
      B.ignoreBad = false;
      recalc(); renderP1(); renderCta();
    });
    $('bClip').addEventListener('click', async () => {
      try {
        const t = await navigator.clipboard.readText();
        if (!t) { A.toast('剪贴板是空的'); return; }
        B.text = t;
        $('bText').value = t;
        recalc(); renderP1(); renderCta();
      } catch (e) { A.toast('浏览器不给读剪贴板，长按输入框粘贴'); }
    });
    $('bMode').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-m]');
      if (!b) return;
      B.mode = b.dataset.m;
      recalc(); renderP1(); renderCta();
    });
    $('bUni').addEventListener('input', () => {
      B.uni = $('bUni').value;
      renderP1(); renderCta();
    });
    $('bReuse').addEventListener('click', reuse);
    $('bView').addEventListener('click', () => {
      if (!B.rows.length) { A.toast('还没有粘贴名单'); return; }
      const rows = B.rows.map((r) => '<div class="bsrow"><i class="bpd ' +
        (r.status === 'ok' ? 'ok' : r.status === 'bad' ? 'bad' : 'warn') + '"></i><b>' + r.line + '</b><span class="bsa">' +
        C.shortAddr(r.addr) + '</span><span class="bsm">' + (rowAmountWei(r) ? A.fmt6(rowAmountWei(r)) : '—') +
        '</span><em>' + (r.status === 'ok' ? '有效' : r.reason) + '</em></div>');
      $('bsTtl').textContent = '识别结果 · ' + B.rows.length + ' 行';
      $('bsMeta').innerHTML = '有效 ' + B.stats.ok + ' · 重复/自己 ' + B.stats.warn + ' · 格式错 ' + B.stats.bad;
      $('bsList').innerHTML = rows.join('');
      $('bsCancel').hidden = true;
      $('bSheet').hidden = false; $('bSheet').classList.add('on');
      document.body.classList.add('has-sheet');
    });

    $('bWinChips').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-w]');
      if (!b) return;
      B.win = Number(b.dataset.w);
      B._offs = null;
      B._end = Math.round(B.startTs) + (B.win || 0);
      renderP2(); renderCta();
    });
    $('bStartChips').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-k]');
      if (!b) return;
      if (b.dataset.k === 'tomorrow9') {
        const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0);
        B.startTs = Math.floor(d.getTime() / 1000);
      } else {
        B.startTs = Math.ceil(A.wallNow() + Number(b.dataset.k));
      }
      const w = A.selectedWallet();
      if (w) {
        const o = C.laterThanActive(A.S.plans, w.address, Math.round(B.startTs));
        if (!o.ok) { B.startTs = Math.ceil(o.lastTarget) + 1; A.toast('该钱包还有更晚的预约，起始已自动顺延'); }
      }
      renderP2(); renderCta();
    });

    $('b3Wallet').addEventListener('click', () => A.openWallets(true));

    $('bCta').addEventListener('click', () => {
      if (B.signing) return;
      if (B.step === 1) {
        const n = validRows().length;
        if (n > MAX) { A.toast('最多 ' + MAX + ' 笔'); return; }
        if (!n) { A.toast('先把地址粘进来'); return; }
        if (B.stats.bad > 0 && !B.ignoreBad) { B.ignoreBad = true; }
        if (B.mode === 'addr') {
          try { C.parseAmount(B.uni); } catch (e) { A.toast('每人金额：' + e.message); return; }
        }
        B.startTs = defaultStart();
        B.step = 2; render();
      } else if (B.step === 2) {
        B.step = 3; render();
      } else {
        if (!A.selectedWallet()) { A.openWallets(true); return; }
        if (!(window.Relay.enabled() && window.Relay.cfg().key)) {
          A.toast('批量必须走中继：先启用并填写 key');
          A.openRelay();
          return;
        }
        submit();
      }
    });

    $('bsClear').addEventListener('click', () => {
      if (batchSheetId) clearBatch(batchSheetId);
    });
    $('bsCancel').addEventListener('click', () => {
      if (batchSheetId) cancelLeft(batchSheetId);
    });
  }

  /* ═════════ 演示数据 ═════════ */
  function seedDemo() {
    const w = A.S.wallets[0];
    if (!w) return;
    const now = Math.floor(Date.now() / 1000);
    const tos = ['0x9c2b7d1e4f8a3b6c0d5e2f7a1b4c8d3e6f9a0b2c', '0x4d1a8c3e7b2f9a5d0c6e1f8a3b7c2d9e4f6a1b3c',
      '0x7e3f9a1b5c8d2e6f0a4b7c1d5e9f3a6b2c8d0e4f', '0x2b6c8e0f4a7d1c5e9b3f6a2d8c4e0b7f1a5d9c3e',
      '0x8f1a3c5e7b9d2f4a6c8e0b1d3f5a7c9e2b4d6f8a', '0x1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b'];
    const gap = 30;
    const start = now - 11 * gap;
    for (let i = 0; i < 40; i++) {
      const done = i < 12;
      A.S.plans.push({
        id: 'p_bd_' + i, created: (now - 3600) * 1000, from: w.address, to: tos[i % tos.length],
        amountWei: '1500000000000000000', token: 'DAI', tokenAddr: window.Chain.DAI,
        nonce: 16 + i, gasLimit: TOKEN_GAS, gasPriceWei: '12000000000',
        targetTs: start + i * gap, via: 'relay',
        status: done ? 'done' : 'pending',
        itemStatus: done ? 'success' : 'pending',
        taskId: 't_bd_' + String(i).padStart(2, '0'),
        txHash: done ? '0x' + String(i).padStart(2, '0').repeat(32) : '',
        notified: done, raw: '', rawHash: '0x' + String(i).padStart(2, '0').repeat(32),
        batchId: 'b_demo', batchIdx: i, batchCount: 40, batchGap: gap, batchStart: start,
      });
    }
  }

  /* ═════════ 时钟 ═════════ */
  function tick() {
    if (!A) return;
    document.querySelectorAll('#batchList [data-ts]').forEach((el) => {
      const t = Number(el.dataset.ts);
      const remain = t - A.wallNow();
      if (remain <= 0) { el.textContent = '到点'; return; }
      const s = Math.floor(remain % 60), m = Math.floor(remain / 60) % 60, h = Math.floor(remain / 3600);
      el.textContent = (h ? h + ':' : '') + C.pad2(m) + ':' + C.pad2(s);
    });
  }

  window.Batch = {
    init, open, close, renderHome, refresh, tick, seedDemo, submit,
    _state: () => B,
  };
})();
