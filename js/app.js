/* 定时转账 · 控制器
 * 流程：本地签名一笔 type0 转账 → 提交中继 → 到点轮询结果 → 通知。
 * 私钥只在内存里；计划存 localStorage。
 */
(function () {
  'use strict';

  const C = window.SGCore;
  const $ = (id) => document.getElementById(id);
  const NET = window.Chain.NET;


  const S = {
    wallets: [],               // {address, pk, label, balance, nonce, busy}
    selected: '',              // 选中的付款地址
    plans: window.PlanStore.load(),
    chain: { ok: false, ts: 0, at: 0, gasPriceWei: 12000000000n, err: '' },
    relay: { ok: false, busy: false, err: '' },
    relayOn: window.Relay.enabled(),
    targetMs: null,
    gasGwei: 12,
    preset: '10',
    submitting: false,
    pollBusy: false,
    demo: false,
    keepKeys: false,           // 测试环境：允许把私钥写入本机 localStorage
    currentPlanId: '',
    resTx: '',
  };

  /* ═════════ 基础 ═════════ */
  function chainNow() {
    return S.chain.ok ? S.chain.ts + (Date.now() - S.chain.at) / 1000 : Date.now() / 1000;
  }
  /** 本机墙钟秒。中继的 targetTs 就是按墙钟触发，所以预约时间用它，不做链上平移 */
  function wallNow() { return Date.now() / 1000; }
  function fmt(wei) { return C.formatAmount(wei, 18, 18); }
  function fmt6(wei) { return C.formatAmount(wei, 18, 6); }
  function persist() { try { window.PlanStore.save(S.plans); } catch (e) { /* ignore */ } }

  /* 钱包私钥临时保存在本机浏览器，7 天后自动失效；可随时手动清空 */
  const WALLET_KEY = 'sgxfer.' + 'wallets.v1';
  function loadWallets() {
    if (S.demo) return;
    try {
      const raw = JSON.parse(window.localStorage.getItem(WALLET_KEY) || 'null');
      if (!raw || !Array.isArray(raw.list)) return;
      const list = raw.list.filter((w) => w && w.address && (w.pk || w.kind === 'tp')).map((w) => ({
        address: w.address, pk: w.pk || '', kind: w.kind || '', label: w.label || '',
        balance: null, tokenBalance: null, nonce: null, busy: true,
      }));
      S.wallets = list;
      S.selected = list.some((w) => w.address === raw.selected) ? raw.selected : (list[0] ? list[0].address : '');
      S.keepKeys = true;
    } catch (e) { /* ignore */ }
  }
  function saveWallets() {
    if (S.demo) return;
    if (!S.keepKeys) { try { window.localStorage.removeItem(WALLET_KEY); } catch (e) { /* ignore */ } return; }
    try {
      window.localStorage.setItem(WALLET_KEY, JSON.stringify({
        v: 1, savedAt: Date.now(), selected: S.selected,
        list: S.wallets.map((w) => ({ address: w.address, pk: w.pk || '', kind: w.kind || '', label: w.label || '' })),
      }));
    } catch (e) { /* ignore */ }
  }
  function clearWallets() {
    if (S.wallets.length && !window.confirm('清空本机私钥？未勾选“测试环境保留”的私钥将无法恢复。')) return;
    S.wallets = [];
    S.selected = '';
    S.keepKeys = false;
    const kb = $('keepKeys'); if (kb) kb.checked = false;
    try { window.localStorage.removeItem(WALLET_KEY); } catch (e) { /* ignore */ }
    afterWalletChange();
    toast('本机私钥已清空');
  }
  function selectedWallet() { return S.wallets.find((w) => w.address === S.selected) || null; }
  function planById(id) { return S.plans.find((p) => p.id === id) || null; }

  function toast(msg, ms) {
    const el = $('toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.hidden = true; }, ms || 2400);
  }

  /* ═════════ 通栏结果 ═════════ */
  function resShow(kind, title, sub, opts) {
    const o = opts || {};
    const el = $('res');
    el.hidden = false;
    el.classList.add('on');
    el.dataset.k = kind;
    $('resIc').textContent = { ok: '✓', bad: '✕', warn: '!', pending: '↑', info: 'i' }[kind] || 'i';
    $('resT').textContent = title;
    $('resS').textContent = sub || '';
    S.resTx = o.tx || '';
    $('resS').style.textDecoration = o.tx ? 'underline' : 'none';
    document.body.classList.add('hasres');
    document.body.style.setProperty('--resh', (el.offsetHeight || 56) + 'px');
    clearTimeout(resShow._t);
    resShow._t = setTimeout(hideRes, o.stay ? 600000 : 8000);
  }
  function hideRes() {
    const el = $('res');
    el.classList.remove('on');
    el.hidden = true;
    document.body.classList.remove('hasres');
    document.body.style.removeProperty('--resh');
  }

  /* ═════════ 通知 ═════════ */
  let swReg = null;
  function ensureNotify() {
    try {
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
    } catch (e) { /* ignore */ }
  }
  async function notify(title, body, tag) {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      const opts = { body: body, tag: tag || 'sgxfer', icon: 'icon-192.png', badge: 'icon-192.png' };
      if (swReg && swReg.showNotification) await swReg.showNotification(title, opts);
      else new Notification(title, opts); // eslint-disable-line no-new
    } catch (e) { /* ignore */ }
  }
  function chime(ok) {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const t0 = ctx.currentTime;
      const notes = ok ? [523.25, 659.25, 783.99] : [392.0, 311.13];
      notes.forEach((f, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = f;
        gain.gain.setValueAtTime(0.0001, t0 + i * 0.13);
        gain.gain.exponentialRampToValueAtTime(0.18, t0 + i * 0.13 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.13 + 0.28);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0 + i * 0.13);
        osc.stop(t0 + i * 0.13 + 0.32);
      });
      setTimeout(() => ctx.close().catch(() => {}), 1800);
    } catch (e) { /* ignore */ }
  }
  function buzz(pattern) {
    try { if (navigator.vibrate) navigator.vibrate(pattern || [30, 60, 30]); } catch (e) { /* ignore */ }
  }

  /* ═════════ 弹层 ═════════ */
  function closeSheets() {
    document.querySelectorAll('.sheet').forEach((s) => {
      s.classList.remove('on');
      s.hidden = true;
    });
    document.body.classList.remove('has-sheet');
  }
  function closeSheet(id) {
    const el = $(id);
    if (el) { el.classList.remove('on'); el.hidden = true; }
    if (!document.querySelector('.sheet.on')) document.body.classList.remove('has-sheet');
  }
  function openSheet(id, stack) {
    if (!stack) closeSheets();
    const el = $(id);
    if (!el) return;
    el.hidden = false;
    el.classList.add('on');
    document.body.classList.add('has-sheet');
  }
  /** 钱包变化后只刷新各页面，不自动跳转 */
  function afterWalletChange() {
    renderWallets();
    renderCompose();
    renderFirstRun();
    if (window.Batch && window.Batch.refresh) window.Batch.refresh();
  }

  /* ═════════ 链数据 ═════════ */
  async function refreshChain() {
    if (S.demo) return;
    try {
      const [clock, gas] = await Promise.all([window.Chain.getClock(), window.Chain.getGasPrice()]);
      S.chain = { ok: true, ts: clock.ts, at: clock.at, gasPriceWei: gas, err: '' };
      if (selectedWallet()) refreshWallet(selectedWallet());
    } catch (e) {
      S.chain.ok = false;
      S.chain.err = e.message;
    }
    renderRing();
    renderCompose();
  }

  async function refreshWallet(w) {
    if (!w || S.demo) return;
    try {
      const [balance, nonce, dai] = await Promise.all([
        window.Chain.getBalance(w.address),
        window.Chain.getNonce(w.address, 'pending'),
        window.Chain.tokenBalance(w.address).catch(() => null),
      ]);
      w.balance = balance;
      w.tokenBalance = dai;
      w.nonce = nonce;
      w.busy = false;
      renderCompose();
      renderWallets();
      if (window.Batch && window.Batch.refresh) window.Batch.refresh();
    } catch (e) {
      w.busy = false;
      w.err = e.message;
      renderWallets();
      if (window.Batch && window.Batch.refresh) window.Batch.refresh();
    }
  }

  /* ═════════ 钱包 ═════════ */
  function normalizeKey(pk) {
    const k = String(pk || '').trim();
    return /^[0-9a-fA-F]{64}$/.test(k) ? '0x' + k : k;
  }

  function deriveAddress(pk) {
    const eth = window.ethers;
    if (!eth) throw new Error('ethers 未加载');
    try { return new eth.Wallet(normalizeKey(pk)).address; }
    catch (e) { throw new Error('私钥格式不对'); }
  }

  function addWallet(pk, label) {
    const key = normalizeKey(pk);
    const addr = deriveAddress(key);
    if (S.wallets.some((w) => w.address.toLowerCase() === addr.toLowerCase())) throw new Error('这个钱包已经加过了');
    const w = { address: addr, pk: key, label: String(label || '').trim(), balance: null, tokenBalance: null, nonce: null, busy: true };
    S.wallets.push(w);
    S.selected = addr;
    saveWallets();
    $('pk').value = '';
    $('pkName').value = '';
    $('pkErr').textContent = '';
    renderWallets();
    renderCompose();
    renderFirstRun();
    if (window.Batch && window.Batch.refresh) window.Batch.refresh();
    refreshWallet(w);
    return w;
  }

  function addWatchWallet(address, label) {
    if (!window.Chain.isAddress(address)) throw new Error('地址格式不对');
    const addr = window.Chain.toChecksum(address);
    if (S.wallets.some((w) => w.address.toLowerCase() === addr.toLowerCase())) throw new Error('这个地址已经加过了');
    const w = { address: addr, pk: '', kind: 'tp', label: String(label || '').trim(), balance: null, tokenBalance: null, nonce: null, busy: true };
    S.wallets.push(w);
    S.selected = addr;
    saveWallets();
    const inp = $('tpAddr'); if (inp) inp.value = '';
    const err = $('tpErr'); if (err) err.textContent = '';
    renderWallets();
    renderCompose();
    renderFirstRun();
    if (window.Batch && window.Batch.refresh) window.Batch.refresh();
    refreshWallet(w);
    return w;
  }

  function removeWallet(addr) {
    const i = S.wallets.findIndex((w) => w.address === addr);
    if (i < 0) return;
    if (!window.confirm('移除这个钱包？未勾选“测试环境保留”的私钥将无法恢复。')) return;
    S.wallets.splice(i, 1);
    if (S.selected === addr) S.selected = S.wallets[0] ? S.wallets[0].address : '';
    saveWallets();
    renderWallets();
    renderCompose();
    if (window.Batch && window.Batch.refresh) window.Batch.refresh();
  }

  function renderWallets() {
    const kb = $('keepKeys');
    if (kb) kb.checked = !!S.keepKeys;
    const box = $('walletList');
    box.innerHTML = '';
    if (!S.wallets.length) {
      const d = document.createElement('div');
      d.className = 'wrow empty';
      d.textContent = '还没有钱包 · 在下面粘贴私钥';
      box.appendChild(d);
      return;
    }
    S.wallets.forEach((w) => {
      const row = document.createElement('div');
      row.className = 'wrow';
      const top = document.createElement('div');
      top.className = 'wl-top';
      const b = document.createElement('b');
      b.textContent = (w.kind === 'tp' ? '🔑 ' : '') + (w.label || C.shortAddr(w.address));
      const del = document.createElement('button');
      del.className = 'wdel';
      del.type = 'button';
      del.textContent = '移除';
      del.addEventListener('click', (e) => { e.stopPropagation(); removeWallet(w.address); });
      top.appendChild(b);
      top.appendChild(del);
      row.appendChild(top);
      const code = document.createElement('code');
      code.textContent = C.shortAddr(w.address);
      row.appendChild(code);
      const bal = document.createElement('i');
      bal.className = w.balance != null ? 'ok' : '';
      bal.textContent = w.tokenBalance != null ? fmt6(w.tokenBalance) + ' DAI' + (w.nonce != null ? ' · nonce ' + w.nonce : '') : (w.err || '读取中…');
      row.appendChild(bal);
      if (w.address === S.selected) row.style.outline = '2px solid rgba(18,185,129,.3)';
      row.addEventListener('click', () => {
        S.selected = w.address;
        saveWallets();
        afterWalletChange();
        closeSheet('walletSheet');
        toast('已选 ' + (w.label || C.shortAddr(w.address)));
      });
      box.appendChild(row);
    });
  }

  /* ═════════ 新建表单 ═════════ */
  const MAX_DELAY_MIN = 1440;
  const TOKEN_GAS = (window.Chain && window.Chain.TOKEN_GAS) || 65000;

  /** 滑块位置 → 分钟（对数刻度：1 分 … 24 小时） */
  function delayFromSlider(v) {
    const t = Math.max(0, Math.min(1000, Number(v) || 0)) / 1000;
    return Math.max(1, Math.min(MAX_DELAY_MIN, Math.round(Math.pow(MAX_DELAY_MIN, t))));
  }
  function sliderFromDelay(min) {
    const m = Math.max(1, Math.min(MAX_DELAY_MIN, Number(min) || 1));
    return Math.round(Math.log(m) / Math.log(MAX_DELAY_MIN) * 1000);
  }
  function delayText(min) {
    const m = Math.max(1, Math.round(min));
    if (m < 60) return m + ' 分钟后';
    const h = Math.floor(m / 60);
    const r = m % 60;
    return h + ' 小时' + (r ? ' ' + r + ' 分钟' : '') + '后';
  }
  function whenClock(ms) {
    const d = new Date(ms);
    return C.dayWord(ms / 1000) + ' ' + C.pad2(d.getHours()) + ':' + C.pad2(d.getMinutes()) + ':' + C.pad2(d.getSeconds());
  }
  function updateTimeText() {
    if (!S.targetMs) return;
    const left = Math.max(0, S.targetMs - Date.now());
    const mins = Math.max(1, Math.round(left / 60000));
    if ($('whenBig')) $('whenBig').textContent = delayText(mins);
    if ($('whenAt')) $('whenAt').textContent = whenClock(S.targetMs) + ' · ' + C.fmtClock(left).text;
    if ($('whenHint')) $('whenHint').textContent = '上下滑动选择';
  }
  /* ───── 闹钟式滚轮（时 / 分 / 秒） ───── */
  const WHEEL_H = 38;
  let wheelTimer = 0;
  function wheelCols() { return document.querySelectorAll('#whenWheel .wcol'); }
  function paintWheel() {
    wheelCols().forEach((col) => {
      const idx = Math.round(col.scrollTop / WHEEL_H);
      col.querySelectorAll('.it').forEach((it, i) => it.classList.toggle('on', i === idx));
    });
  }
  function buildWheel() {
    wheelCols().forEach((col) => {
      const max = col.dataset.u === 'h' ? 23 : 59;
      col.innerHTML = '';
      const top = document.createElement('div'); top.className = 'wpad'; col.appendChild(top);
      for (let i = 0; i <= max; i++) {
        const it = document.createElement('div');
        it.className = 'it'; it.textContent = C.pad2(i); it.dataset.v = String(i);
        it.addEventListener('click', () => col.scrollTo({ top: i * WHEEL_H, behavior: 'smooth' }));
        col.appendChild(it);
      }
      const bot = document.createElement('div'); bot.className = 'wpad'; col.appendChild(bot);
      col.addEventListener('scroll', () => {
        paintWheel();
        clearTimeout(wheelTimer);
        wheelTimer = setTimeout(commitWheel, 110);
      }, { passive: true });
    });
  }
  function setWheelScroll(h, m, s) {
    const vals = [h, m, s];
    wheelCols().forEach((col, i) => { col.scrollTop = vals[i] * WHEEL_H; });
    paintWheel();
  }
  function readWheel() {
    return Array.from(wheelCols()).map((col) => {
      const n = col.querySelectorAll('.it').length - 1;
      return Math.max(0, Math.min(n, Math.round(col.scrollTop / WHEEL_H)));
    });
  }
  function commitWheel() {
    if (!wheelCols().length || !$('whenWheel')) return;
    const [h, m, sec] = readWheel();
    const now = new Date();
    let t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, sec, 0).getTime();
    let rolled = false;
    if (t <= Date.now() + 45000) { t += 86400000; rolled = true; }
    S.targetMs = t;
    S.preset = '';
    if ($('whenErr')) $('whenErr').textContent = '';
    if ($('pvWhen')) $('pvWhen').textContent = whenClock(t);
    updateTimeText();
    if (rolled && $('whenHint')) $('whenHint').textContent = '该时刻今天已过，已排到明天';
  }
  function syncTimeUI() {
    if (!S.targetMs) return;
    const d = new Date(S.targetMs);
    setWheelScroll(d.getHours(), d.getMinutes(), d.getSeconds());
    updateTimeText();
  }

  function setTarget(ms, presetKey) {
    const floor = Date.now() + 60000;
    const ceil = Date.now() + MAX_DELAY_MIN * 60000;
    S.targetMs = Math.max(floor, Math.min(ceil, Number(ms) || floor));
    S.preset = presetKey || '';
    syncTimeUI();
    markPreset();
    renderCompose();
  }

  function markPreset() {
    document.querySelectorAll('#presetRow button').forEach((b) => {
      b.classList.toggle('sel', !!S.preset && b.dataset.preset === S.preset);
    });
  }

  function applyPreset(key) {
    setTarget(Date.now() + Number(key) * 60000, key);
  }

  function defaultTargetFor(w) {
    const base = Date.now() + 10 * 60000;
    if (!w) return base;
    const o = C.laterThanActive(S.plans, w.address, 0);
    return o.lastTarget ? Math.max(base, o.lastTarget * 1000 + 10 * 60000) : base;
  }

  function openCompose() {
    ensureNotify();
    if (!S.selected && S.wallets.length) S.selected = S.wallets[0].address;
    if (!S.targetMs) {
      S.targetMs = defaultTargetFor(selectedWallet());
      S.preset = '';
    }
    const floor = Date.now() + 60000, ceil = Date.now() + MAX_DELAY_MIN * 60000;
    S.targetMs = Math.max(floor, Math.min(ceil, S.targetMs));
    syncTimeUI();
    $('toErr').textContent = '';
    $('amtErr').textContent = '';
    $('whenErr').textContent = '';
    renderCompose();
    openSheet('composeSheet');
    setTimeout(() => { if (!$('composeSheet').hidden) syncTimeUI(); }, 40);
  }

  function renderCompose(opts) {
    const w = selectedWallet();
    const pick = $('walletPick');
    pick.classList.toggle('empty', !w);
    pick.innerHTML = '';
    const wi = document.createElement('span'); wi.className = 'wi';
    const tx = document.createElement('span'); tx.className = 'wtx';
    const b = document.createElement('b');
    const sm = document.createElement('small');
    const wa = document.createElement('span'); wa.className = 'wa'; wa.textContent = '›';
    if (w) {
      wi.textContent = '✓';
      b.textContent = w.label || C.shortAddr(w.address);
      sm.textContent = C.shortAddr(w.address) + (w.tokenBalance != null ? ' · ' + fmt6(w.tokenBalance) + ' DAI' : '');
    } else {
      wi.textContent = '＋';
      b.textContent = '添加付款钱包';
      sm.textContent = '默认只存内存 · 可勾选保留';
    }
    tx.appendChild(b); tx.appendChild(sm);
    pick.appendChild(wi); pick.appendChild(tx); pick.appendChild(wa);

    const reservedTok = w ? C.reservedTokenWei(S.plans, w.address) : 0n;
    const bh = $('balHint');
    if (!w) {
      bh.textContent = '还没选付款钱包';
      bh.classList.remove('warn');
    } else if (w.tokenBalance == null) {
      bh.textContent = w.err ? '余额读取失败，可继续填写；签名前会再查一次' : '余额读取中…';
      bh.classList.toggle('warn', !!w.err);
    } else {
      const avail = w.tokenBalance - reservedTok;
      bh.innerHTML = 'DAI <b>' + fmt6(w.tokenBalance) + '</b> · 可用 <b>' + fmt6(avail > 0n ? avail : 0n) + '</b> · 已预约 <b>' + fmt6(reservedTok) + '</b> · gas <b>' + fmt6(w.balance) + ' gasDAI</b>';
      bh.classList.toggle('warn', avail <= 0n);
    }

    const netGwei = Number(S.chain.gasPriceWei) / 1e9;
    const effGwei = Math.max(Number(S.gasGwei), Math.ceil(netGwei || 0));
    const fee = C.feeWei(TOKEN_GAS, C.weiFromGwei(effGwei));
    $('feeHint').innerHTML = '65,000 gas × <b>' + effGwei + ' gwei</b> ≈ <b>' + fmt6(fee) + '</b> gasDAI' +
      (effGwei > Number(S.gasGwei) ? ' · 网络当前 ' + Math.ceil(netGwei) + ' gwei，自动取高' : '');

    // 预览
    const tMs = S.targetMs;
    $('pvWhen').textContent = tMs ? whenClock(tMs) : '—';
    const baseNonce = w && w.nonce != null ? w.nonce : 0;
    const nonce = w ? C.nextNonce(baseNonce, S.plans, w.address) : '—';
    $('pvNonce').textContent = w ? '#' + nonce : '—';
    $('pvFee').textContent = fmt6(fee) + ' gasDAI';
    $('pvRelay').textContent = S.demo ? '演示' : (!S.relayOn ? '本地直发' : (S.relay.ok ? '中继已连' : (window.Relay.cfg().key ? '中继未验证' : '中继未设置')));
    $('pvRelay').classList.toggle('warn', S.relayOn && !S.relay.ok);
    $('pvRelay').classList.toggle('local', !S.relayOn);
    $('localWarn').classList.toggle('on', !S.relayOn && !S.demo);
    if (!S.submitting) $('submitBtn').innerHTML = submitLabel();

    // 实时校验时间
    if (w && tMs && S.chain.ok) {
      const target = Math.round(tMs / 1000);
      const e = C.validateTarget(target, wallNow());
      if (e) $('whenErr').textContent = e;
      else {
        const order = C.laterThanActive(S.plans, w.address, target);
        $('whenErr').textContent = order.ok ? '' : '该钱包已有一笔 ' + C.fmtWhen(order.lastTarget) + ' 的预约，新的一笔必须更晚';
      }
    } else if (!S.chain.ok) {
      $('whenErr').textContent = '';
    }

    if (!(opts && opts.keepSlider)) syncTimeUI(); else updateTimeText();
    markPreset();
  }

  function maxAmount() {
    const w = selectedWallet();
    if (!w || w.tokenBalance == null) { toast('DAI 余额还没读到'); return; }
    const reserved = C.reservedTokenWei(S.plans, w.address);
    const avail = w.tokenBalance - reserved;
    if (avail <= 0n) { toast('没有可用的 DAI'); return; }
    $('amount').value = fmt(avail);
    $('amtErr').textContent = '';
    renderCompose();
  }

  /* ═════════ 提交：签名 → 中继 ═════════ */
  function buildPayload(plan) {
    return {
      idempotencyKey: C.idempotencyKey(plan),
      chain: { name: 'anubis', chainId: NET.chainId },
      targetTs: plan.targetTs,
      notBefore: plan.targetTs - 1,
      expiresAt: plan.targetTs + 300,
      items: [{ ref: plan.id, raw: plan.raw, maxAttempts: 2 }],
      meta: {
        title: '定时转账 (sgxfer)',
        app: 'sgxfer/1',
        from: plan.from,
        to: plan.to,
        amount: fmt6(plan.amountWei),
        amountWei: plan.amountWei,
        token: 'DAI',
        tokenAddr: plan.tokenAddr || window.Chain.DAI,
      },
    };
  }

  function submitLabel() {
    return S.relayOn
      ? '签名并交给中继<small>本地签名 · 不上传私钥</small>'
      : '签名并排入本地队列<small>到点由本页广播 · 保持页面打开</small>';
  }

  async function submitNew() {
    if (S.submitting) return;
    if (S.demo) { toast('演示模式：不会真的签名或提交'); return; }
    if (S.relayOn && !window.Relay.cfg().key) { toast('先设置中继地址和 key'); openRelaySheet(); return; }
    let plan = null;

    const w = selectedWallet();
    const to = $('toAddr').value.trim();
    const amtText = $('amount').value.trim();
    $('toErr').textContent = '';
    $('amtErr').textContent = '';
    $('whenErr').textContent = '';

    if (!w) { renderWallets(); openSheet('walletSheet', true); toast('先添加付款钱包'); return; }
    if (!window.Chain.isAddress(to)) { $('toErr').textContent = '收款地址格式不对'; return; }
    let amountWei;
    try { amountWei = C.parseAmount(amtText); }
    catch (e) { $('amtErr').textContent = e.message; return; }
    if (!S.targetMs) { $('whenErr').textContent = '选一个到点时间'; return; }

    ensureNotify();
    S.submitting = true;
    const btn = $('submitBtn');
    btn.disabled = true;
    btn.textContent = '读取链上状态…';

    try {
      let clock, balance, daiBalance, baseNonce, gasPrice;
      try {
        [clock, balance, daiBalance, baseNonce, gasPrice] = await Promise.all([
          window.Chain.getClock(),
          window.Chain.getBalance(w.address),
          window.Chain.tokenBalance(w.address),
          window.Chain.getNonce(w.address, 'pending'),
          window.Chain.getGasPrice(),
        ]);
      } catch (e) {
        throw new Error('链上数据读不到：' + e.message + '（先别签，避免到点不发）');
      }

      const nowMs = Date.now();
      // 中继按墙钟 targetTs 触发（FIRE_LEAD_MS=0）；用本机绝对时间，绝不能拿链上时间平移
      const target = Math.round(S.targetMs / 1000);
      const vErr = C.validateTarget(target, wallNow());
      if (vErr) { $('whenErr').textContent = vErr; throw new Error('时间没通过：' + vErr); }

      const order = C.laterThanActive(S.plans, w.address, target);
      if (!order.ok) throw new Error('这笔必须晚于 ' + C.fmtWhen(order.lastTarget) + '（同一钱包 nonce 要按顺序用）');

      const netGwei = Number(gasPrice) / 1e9;
      const effGwei = Math.max(Number(S.gasGwei), Math.ceil(netGwei || 0));
      const gasPriceWei = C.weiFromGwei(effGwei);
      const fee = C.feeWei(TOKEN_GAS, gasPriceWei);
      const reservedTok = C.reservedTokenWei(S.plans, w.address);
      const reservedFee = C.reservedFeeWei(S.plans, w.address);
      const daiAvail = daiBalance - reservedTok;
      if (BigInt(amountWei) > daiAvail) {
        throw new Error('DAI 余额不够：可用 ' + fmt(daiAvail > 0n ? daiAvail : 0n) + ' DAI（已预约 ' + fmt(reservedTok) + '），本次 ' + fmt(amountWei));
      }
      const gasNeed = fee + reservedFee;
      if (balance < gasNeed) {
        throw new Error('gasDAI 不够付手续费：需要 ' + fmt(gasNeed) + '（含已占 ' + fmt(reservedFee) + '），当前 ' + fmt(balance));
      }

      const nonce = C.nextNonce(baseNonce, S.plans, w.address);
      let signed;
      if (w.kind === 'tp') {
        if (!window.TPQR) throw new Error('扫码模块未加载，刷新页面重试');
        btn.textContent = '等待冷钱包扫码…';
        try {
          signed = await window.TPQR.sign({
            from: w.address,
            to: window.Chain.DAI,
            valueWei: 0n,
            data: window.Chain.tokenTransferData(window.Chain.toChecksum(to), amountWei),
            nonce: nonce, gasLimit: TOKEN_GAS, gasPriceWei: gasPriceWei,
            meta: { token: 'DAI', amountWei: amountWei, recipient: window.Chain.toChecksum(to) },
          });
        } catch (e) {
          if (e && e.cancelled) throw new Error('已取消扫码签名');
          throw new Error('扫码签名失败：' + ((e && e.message) || e));
        }
      } else {
        btn.textContent = '本地签名…';
        try {
          signed = await window.Chain.signTokenTransfer({
            privateKey: w.pk, to: to, amountWei: amountWei, nonce: nonce, gasLimit: TOKEN_GAS, gasPriceWei: gasPriceWei,
          });
        } catch (e) {
          throw new Error('签名失败：' + e.message);
        }
      }

      plan = {
        id: window.PlanStore.newId(),
        created: nowMs,
        from: signed.from,
        to: window.Chain.toChecksum(to),
        amountWei: amountWei,
        token: 'DAI',
        tokenAddr: window.Chain.DAI,
        nonce: nonce,
        gasLimit: TOKEN_GAS,
        gasPriceWei: gasPriceWei,
        targetTs: target,
        via: S.relayOn ? 'relay' : 'local',
        raw: signed.raw,
        rawHash: signed.hash,
        status: 'submitting',
        itemStatus: 'pending',
        taskId: '',
        notified: false,
      };
      S.plans.push(plan);
      persist();
      renderPlans();

      if (!S.relayOn) {
        plan.status = 'pending';
        plan.itemStatus = 'pending';
        persist();
        S.targetMs = null;
        $('amount').value = '';
        $('toAddr').value = '';
        closeSheets();
        resShow('local', '已排入本地队列', C.fmtWhen(plan.targetTs) + ' · ' + fmt6(plan.amountWei) + ' DAI → ' +
          C.shortAddr(plan.to) + ' · 到点由本页广播，页面要保持打开');
        chime(true);
        buzz([20, 40, 20]);
        return;
      }

      btn.textContent = '提交中继…';
      const r = await window.Relay.submit(buildPayload(plan));
      onSubmitted(plan, r);
      S.targetMs = null;
      $('amount').value = '';
      $('toAddr').value = '';
      closeSheets();
    } catch (e) {
      if (plan && plan.status === 'submitting') {
        plan.status = 'error';
        plan.error = e.message;
        persist();
      }
      resShow('bad', '还没交出去', e.message);
      renderAll();
    } finally {
      S.submitting = false;
      btn.disabled = false;
      btn.innerHTML = submitLabel();
      renderAll();
    }
  }

  function onSubmitted(plan, r) {
    plan.taskId = r.taskId || plan.taskId;
    plan.status = 'pending';
    plan.itemStatus = 'pending';
    plan.accepted = !!r.accepted;
    plan.dup = !!r.dup;
    plan.scheduledAt = r.scheduledAt || plan.targetTs;
    plan.expiresAt = r.expiresAt || plan.targetTs + 300;
    plan.error = '';
    persist();
    renderAll();
    const sub = C.fmtWhen(plan.targetTs) + ' · ' + fmt6(plan.amountWei) + ' DAI → ' + C.shortAddr(plan.to) +
      ' · 任务 ' + String(plan.taskId).slice(0, 10) + '…';
    resShow('pending', r.dup ? '这笔已经在排队（重复提交已合并）' : '已交给中继', sub);
    chime(true);
    buzz([20, 40, 20]);
  }

  async function retryPlan(plan) {
    if (!plan.raw) { toast('原始签名已清理，无法重推；请新建一笔'); return; }
    if (plan.via === 'local' || !plan.taskId) {
      plan.status = 'pending';
      plan.error = '';
      persist();
      closeSheets();
      renderAll();
      await sendLocal(plan);
      return;
    }
    if (!window.Relay.cfg().key) { openSheet('relaySheet'); toast('先填中继 key'); return; }
    try {
      const r = await window.Relay.submit(buildPayload(plan));
      onSubmitted(plan, r);
      closeSheets();
    } catch (e) {
      plan.error = e.message;
      persist();
      resShow('bad', '重推失败', e.message);
    }
  }

  /* ═════════ 本地直发（不经过中继） ═════════ */
  const LOCAL_GRACE_SEC = 3600;

  function localFinish(plan, receipt) {
    const ok = Number.parseInt(receipt.status, 16) === 1;
    plan.status = ok ? 'done' : 'failed';
    plan.itemStatus = ok ? 'success' : 'reverted';
    plan.finishedAt = Date.now();
    delete plan.raw;
    if (!ok) plan.error = plan.error || '交易回滚（gas 已扣）';
    else plan.error = '';
    persist();
    if (!plan.notified) {
      plan.notified = true;
      persist();
      announce(plan);
    }
    renderAll();
  }

  async function localWatch(plan, quiet) {
    if (!plan.txHash || plan.watching) return;
    plan.watching = true;
    try {
      const r = await window.Chain.getReceipt(plan.txHash).catch(() => null);
      if (r) localFinish(plan, r);
      else if (!quiet) { plan.lastPollErr = '还没上链，下个周期再查'; persist(); }
    } finally { plan.watching = false; }
  }

  async function sendLocal(plan) {
    if (!plan || plan.sending || !plan.raw) return;
    plan.sending = true;
    plan.status = 'running';
    plan.itemStatus = 'sent';
    plan.sentAt = plan.sentAt || Date.now();
    plan.error = '';
    persist();
    renderAll();
    resShow('local', '本页广播中', '正在直接发到 ANUBIS，等链上回执…');
    try {
      const hash = await window.Chain.sendRaw(plan.raw);
      plan.txHash = hash;
      persist();
      renderAll();
      // 不在这里等回执：localTick 每秒轮询，避免阻塞后面同样到点的预约
      await localWatch(plan, true);
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (/already known|known transaction|already exists|already imported/i.test(msg)) {
        plan.lastPollErr = '节点说这笔已在池子里';
        persist();
        await localWatch(plan, true);
      } else {
        plan.status = 'error';
        plan.itemStatus = 'pending';
        plan.error = '本地广播失败：' + msg;
        persist();
        renderAll();
        resShow('bad', '本地广播失败', msg + ' · 原始签名还在，可重推');
        chime(false);
      }
    } finally {
      plan.sending = false;
      persist();
      renderAll();
    }
  }

  async function localTick() {
    if (S.demo) return;
    const now = wallNow();
    const due = S.plans.filter((p) => p.via === 'local' && p.status === 'pending' && p.raw && Number(p.targetTs) <= now)
      .sort((a, b) => Number(a.nonce) - Number(b.nonce));
    for (const p of due) await sendLocal(p);
    const watching = S.plans.filter((p) => p.via === 'local' && p.status === 'running' && p.txHash && !p.sending);
    for (const p of watching) await localWatch(p, true);
  }

  /** 打开页面时处理本地预约：过点 1 小时内补发，更久算错过 */
  function reconcileLocal() {
    const now = wallNow();
    let changed = false;
    let missed = 0;
    for (const p of S.plans) {
      if (p.via !== 'local' || p.status !== 'pending' || !p.raw) continue;
      if (Number(p.targetTs) > now) continue;
      if (now - Number(p.targetTs) > LOCAL_GRACE_SEC) {
        p.status = 'missed';
        p.itemStatus = 'missed';
        p.finishedAt = Date.now();
        p.error = '页面没开，超过 1 小时补发窗口';
        delete p.raw;
        changed = true;
        missed += 1;
      }
    }
    if (changed) {
      persist();
      renderAll();
      resShow('warn', missed + ' 笔本地预约错过了补发窗口', '页面没开超过 1 小时，这几笔没有发出；金额没动');
    }
  }

  /* ═════════ 结果轮询 ═════════ */
  function applyTask(plan, d, quiet) {
    plan.status = d.status || plan.status;
    const it = (d.items && d.items[0]) || {};
    if (it.status) plan.itemStatus = it.status;
    if (it.txHash) plan.txHash = it.txHash;
    if (it.error) plan.error = String(it.error); else if (plan.status !== 'error') plan.error = '';
    if (it.attempts != null) plan.attempts = it.attempts;
    const done = C.isTerminal(plan.status);
    if (done) {
      plan.finishedAt = plan.finishedAt || Date.now();
      delete plan.raw;
    }
    persist();
    if (done && !plan.notified) {
      plan.notified = true;
      persist();
      announce(plan);
    }
    if (!quiet) renderAll();
  }

  function announce(plan) {
    const st = C.planState(plan);
    const amt = fmt6(plan.amountWei) + ' DAI';
    const to = C.shortAddr(plan.to);
    const when = C.fmtWhen(plan.targetTs);
    let kind = 'ok';
    let title = '定时转账已完成';
    if (plan.itemStatus === 'success' || plan.status === 'done') {
      title = '定时转账已上链';
    } else if (plan.itemStatus === 'reverted') {
      kind = 'bad'; title = '转账被回滚（gas 已扣）';
    } else if (plan.itemStatus === 'dropped' || plan.itemStatus === 'missed') {
      kind = 'bad'; title = '转账没发出去';
    } else if (plan.status === 'expired') {
      kind = 'warn'; title = '已过期 · 没在窗口内发出';
    } else if (plan.status === 'cancelled') {
      kind = 'info'; title = '已撤销';
    } else if (plan.status === 'partial') {
      kind = 'warn'; title = '部分成功';
    } else if (plan.status === 'failed' || plan.status === 'unknown') {
      kind = 'bad'; title = '转账失败';
    }
    const sub = when + ' · ' + amt + ' → ' + to +
      (plan.error ? ' · ' + plan.error : '') +
      (plan.txHash ? ' · 交易 ' + String(plan.txHash).slice(0, 10) + '…' : '');
    const tx = plan.txHash ? window.Chain.explorerTx(plan.txHash) : '';
    resShow(kind, title, sub, { tx: tx, stay: true });
    chime(kind === 'ok');
    buzz(kind === 'ok' ? [30, 60, 30] : [120, 80, 120]);
    notify(title, sub, 'sgxfer-' + plan.id);
  }

  async function pollPlan(plan, opts) {
    if (!plan || !plan.taskId) return;
    const o = opts || {};
    try {
      const d = await window.Relay.getTask(plan.taskId);
      applyTask(plan, d, o.quiet);
      return d;
    } catch (e) {
      plan.lastPollErr = e.message;
      if (!o.quiet) throw e;
    }
  }

  async function pollActive() {
    if (S.demo || S.pollBusy) return;
    if (!window.Relay.cfg().key) return;
    const list = S.plans.filter((p) => p.taskId && !C.isTerminal(p.status) && p.status !== 'error');
    if (!list.length) return;
    S.pollBusy = true;
    try {
      for (const p of list.slice(0, 6)) await pollPlan(p, { quiet: true });
    } finally { S.pollBusy = false; }
    renderAll();
  }

  /* ═════════ 渲染 ═════════ */
  function renderRing() {
    const rc = $('ringCard');
    const sum = C.summarize(S.plans);
    const next = sum.next;
    const ring = $('ring');

    if (!next) {
      rc.className = 'ringcard load';
      $('clockTxt').innerHTML = '--:--:--';
      $('capTxt').textContent = '下一笔 · 定时转账';
      $('pillTxt').className = 'pill';
      $('pillTxt').textContent = '还没有预约 · 先签一笔';
      ring.style.setProperty('--p', '0%');
      const off = S.chain.ok ? (chainNow() - Date.now() / 1000) : 0;
      const ways = S.demo ? '演示' : (!S.relayOn ? '本地直发' : (S.relay.ok ? '中继 已连接' : (S.chain.ok ? '中继 未连接' : '中继 离线')));
      $('glineTxt').innerHTML = '链上时间校正 <b>' + (off >= 0 ? '+' : '') + off.toFixed(1) + 's</b> · ' + ways;
      return;
    }

    const remain = next.targetTs - wallNow();
    rc.className = 'ringcard on';
    $('capTxt').textContent = '下一笔 · ' + C.fmtWhen(next.targetTs);
    $('pillTxt').className = 'pill on';
    $('pillTxt').textContent = fmt6(next.amountWei) + ' DAI → ' + C.shortAddr(next.to);
    const st = C.planState(next);
    if (next.via === 'local') {
      $('glineTxt').innerHTML = st.text + ' · 本地直发 · <b>页面保持打开</b>' + (S.relayOn ? ' · 已关闭中继' : '');
    } else {
      $('glineTxt').innerHTML = st.text + ' · 任务 <b>' + String(next.taskId || '').slice(0, 10) + '…</b> · 中继 ' +
        (S.demo ? '演示' : (S.relay.ok ? '已连接' : '连接不稳'));
    }
    if (remain > 0) {
      const total = Math.max(1, next.targetTs - (next.created || Date.now()) / 1000);
      const pct = Math.max(0, Math.min(100, ((wallNow() - (next.created || Date.now()) / 1000) / total) * 100));
      ring.style.setProperty('--p', pct.toFixed(1) + '%');
    } else {
      ring.style.setProperty('--p', '100%');
    }
  }

  function updateClock() {
    if (window.Batch) window.Batch.tick();
    const next = C.summarize(S.plans).next;
    const el = $('clockTxt');
    if (!next) {
      el.innerHTML = '--:--:--';
      el.classList.remove('soon', 'hot');
      return;
    }
    const remain = next.targetTs - wallNow();
    const cl = C.fmtClock(remain * 1000);
    el.innerHTML = cl.text + (cl.frac ? '<span class="frac">' + cl.frac + '</span>' : '');
    el.classList.toggle('soon', remain > 0 && remain <= 120);
    el.classList.toggle('hot', remain > 0 && remain <= 15);
    if (remain <= 0) {
      if (next.via === 'local') {
        $('capTxt').textContent = '到点 · 本页广播中';
        $('pillTxt').textContent = '到点，本页广播中';
        $('glineTxt').innerHTML = '正在直接发往 ANUBIS';
      } else {
        $('capTxt').textContent = '到点 · 等中继广播';
        $('pillTxt').textContent = '到点，等中继广播';
        $('glineTxt').innerHTML = '中继 ' + (S.demo ? '演示' : (S.relay.ok ? '已连接' : '连接不稳')) + ' · 收到回执会自动通知';
      }
    } else {
      renderCap(next, remain);
    }
    // 接近到点时加快查询
    if (remain <= 90 && Date.now() - updateClock._lastPoll > 2500) {
      updateClock._lastPoll = Date.now();
      pollActive();
    }
  }

  function renderCap(next, remain) {
    $('capTxt').textContent = '下一笔 · ' + C.fmtWhen(next.targetTs);
    $('pillTxt').className = 'pill on';
    $('pillTxt').textContent = fmt6(next.amountWei) + ' DAI → ' + C.shortAddr(next.to);
    if (!updateClock._capAt || Math.abs(updateClock._capAt - next.targetTs) > 0.1) {
      updateClock._capAt = next.targetTs;
      renderRing();
    }
  }

  function renderPlans() {
    const box = $('planList');
    box.innerHTML = '';
    const active = S.plans.filter((p) => !p.batchId && !C.isTerminal(p.status) && p.status !== 'error')
      .sort((a, b) => a.targetTs - b.targetTs);
    const past = S.plans.filter((p) => !p.batchId && (C.isTerminal(p.status) || p.status === 'error'))
      .sort((a, b) => b.targetTs - a.targetTs);
    const list = active.concat(past);
    const groupsAll = C.groupBatches(S.plans);
    const bgroups = groupsAll.filter((g) => !g.stats.allDone);
    $('plansCount').textContent = '单笔 ' + list.length + ' 笔' +
      (groupsAll.length ? ' · 批量 ' + groupsAll.length + ' 批' : '');

    if (!list.length && !groupsAll.length) {
      const d = document.createElement('div');
      d.className = 'pempty';
      d.textContent = '还没有预约。点下面按钮，选收款地址和到点时间，签一笔。';
      box.appendChild(d);
      return;
    }
    if (!list.length) {
      const d = document.createElement('div');
      d.className = 'pempty';
      d.textContent = '单笔记录为空 · 批量记录见上方卡片。';
      box.appendChild(d);
      return;
    }

    list.slice(0, 80).forEach((p) => {
      const st = C.planState(p);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'plan';
      btn.dataset.id = p.id;
      const dot = document.createElement('span');
      dot.className = 'pdot ' + st.cls;
      const pb = document.createElement('span');
      pb.className = 'pb';
      const b = document.createElement('b');
      b.textContent = fmt6(p.amountWei) + ' DAI → ' + C.shortAddr(p.to);
      const sm = document.createElement('small');
      sm.innerHTML = '<i class="via ' + (p.via === 'local' ? 'local' : 'relay') + '">' +
        (p.via === 'local' ? '本地' : '中继') + '</i>' + C.fmtWhen(p.targetTs) + ' · ' + st.text +
        (p.nonce != null ? ' · nonce ' + p.nonce : '');
      pb.appendChild(b); pb.appendChild(sm);
      const pc = document.createElement('span');
      pc.className = 'pc ' + st.cls;
      if (!C.isTerminal(p.status) && p.status !== 'error') {
        pc.dataset.ts = String(p.targetTs);
        const cl = C.fmtClock((p.targetTs - wallNow()) * 1000);
        pc.textContent = cl.text;
        const sub = document.createElement('small');
        sub.textContent = p.targetTs > wallNow() ? '剩余' : '到点';
        pc.appendChild(sub);
        dot.dataset.live = '1';
      } else {
        pc.textContent = st.text;
        const sub = document.createElement('small');
        sub.textContent = p.txHash ? '查看' : (p.status === 'error' ? '可重推' : '');
        pc.appendChild(sub);
      }
      btn.appendChild(dot); btn.appendChild(pb); btn.appendChild(pc);
      if (C.isTerminal(p.status) || p.status === 'error') {
        const clr = document.createElement('span');
        clr.className = 'pclr'; clr.textContent = '清除'; clr.title = '清除这条记录';
        clr.addEventListener('click', (e) => { e.stopPropagation(); clearPlan(p.id); });
        btn.appendChild(clr);
      }
      btn.addEventListener('click', () => openPlanSheet(p.id));
      box.appendChild(btn);
    });
  }

  function renderRelay() {
    const btn = $('relayBtn');
    const txt = $('relayTxt');
    const on = S.relayOn;
    btn.classList.remove('off', 'busy', 'on', 'local');
    btn.classList.toggle('on', on && (S.relay.ok || S.demo));
    btn.classList.toggle('off', on && !S.relay.ok && !S.demo);
    btn.classList.toggle('local', !on);
    btn.classList.toggle('busy', S.relay.busy);
    btn.title = on ? '中继连接设置' : '本地直发：到点由本页广播上链';
    txt.textContent = S.demo
      ? (on ? '中继 · 演示' : '本地 · 演示')
      : (!on ? '本地 · 直发'
        : (S.relay.busy ? '中继 · 测试中' : (S.relay.ok ? '中继 · 已连' : '中继 · 设置')));

    const link = $('relayLink');
    if (S.demo) {
      link.textContent = '演示模式 · 不真实发送';
      link.disabled = true;
    } else if (!on) {
      link.textContent = '本地直发 · 点此启用中继';
      link.disabled = false;
    } else if (S.relay.ok) {
      link.textContent = '中继已连接 · ' + window.Relay.cfg().url.replace(/^https?:\/\//, '');
      link.disabled = false;
    } else {
      link.textContent = '中继' + (window.Relay.cfg().key ? '未验证' : '未连接') + ' · 点此设置';
      link.disabled = false;
    }

    $('relaySrvUrl').textContent = window.Relay.cfg().url;
    const dot = $('relaySrvDot');
    dot.className = 'dot ' + (!on ? 'local' : (S.relay.ok ? 'ok' : (S.relay.err ? 'bad' : '')));
    if (S.demo) $('relaySrvSt').textContent = '演示模式 · 未接真实中继';
    else if (!on) $('relaySrvSt').textContent = '已关闭 · 到点由本页广播';
    else if (S.relay.busy) $('relaySrvSt').textContent = '正在测试…';
    else if (S.relay.ok) $('relaySrvSt').textContent = 'key 可用';
    else $('relaySrvSt').textContent = S.relay.err || '未测试';
  }

  function renderAll() {
    renderRing();
    renderPlans();
    if (window.Batch) window.Batch.renderHome();
    renderRelay();
    renderCompose();
    renderFirstRun();
  }

  function renderFirstRun() {
    // 三个入口各自独立：钱包只负责导入/管理，两个转账入口不因缺钱包而改名
    $('cta').innerHTML = '＋ 新建定时转账';
    $('capNew').innerHTML = '＋ 新建 <b>定时转账</b>';
  }

  /* ═════════ 计划详情 ═════════ */
  function openPlanSheet(id) {
    const p = planById(id);
    if (!p) return;
    S.currentPlanId = id;
    const st = C.planState(p);
    $('psTitle').textContent = '预约 · ' + C.fmtWhen(p.targetTs);
    const rows = $('psRows');
    rows.innerHTML = '';
    const add = (k, v, html) => {
      const row = document.createElement('div');
      row.className = 'planrow';
      const a = document.createElement('span'); a.textContent = k;
      const b = document.createElement('span'); if (html) b.innerHTML = html; else b.textContent = v;
      row.appendChild(a); row.appendChild(b);
      rows.appendChild(row);
    };
    add('状态', '', '<span class="chipst ' + st.cls + '">' + st.text + '</span>');
    add('金额', fmt6(p.amountWei) + ' DAI');
    add('收款', p.to);
    add('付款', p.from);
    add('到点（本机）', whenClock(p.targetTs * 1000));
    add('方式', p.via === 'local' ? '本地直发 · 本页广播' : '中继托管');
    add('Nonce', p.nonce != null ? '#' + p.nonce : '—');
    add('手续费上限', fmt6(C.feeWei(p.gasLimit || TOKEN_GAS, p.gasPriceWei || '0')) + ' gasDAI');
    if (p.taskId) add('中继任务', p.taskId);
    if (p.txHash) add('交易哈希', p.txHash);
    if (p.error) add('原因', p.error);
    if (p.lastPollErr) add('最近查询', p.lastPollErr);

    const tx = $('psTx');
    if (p.txHash) { tx.href = window.Chain.explorerTx(p.txHash); tx.style.display = ''; }
    else tx.style.display = 'none';
    $('psRefresh').style.display = p.taskId ? '' : 'none';
    const live = !C.isTerminal(p.status) && p.status !== 'error';
    const canCancel = live && !(p.via === 'local' && p.txHash);
    $('psCancel').style.display = canCancel ? '' : 'none';
    $('psRetry').style.display = p.status === 'error' ? '' : 'none';
    $('psDelete').style.display = (C.isTerminal(p.status) || p.status === 'error') ? '' : 'none';
    $('psFine').textContent = p.via === 'local'
      ? (p.txHash ? '已经广播，等链上回执；到回执后自动通知。'
        : (p.status === 'error' ? '本地广播失败，原始签名还在，可以重推；页面要保持打开。'
          : '本地直发：到点这一刻页面要开着，由本页直接广播；到点前可撤销。'))
      : (live
        ? '到点前可以撤销；如果中继已经开始广播，撤销会跳过并告诉你原因。'
        : (p.status === 'error' ? '这笔还没交给中继；原始签名还在，可以重推。' : '已完成，浏览器可查交易。'));
    openSheet('planSheet');
  }

  async function cancelCurrentPlan() {
    const p = planById(S.currentPlanId);
    if (!p) return;
    if (p.via === 'local' || !p.taskId) {
      if (p.txHash) { toast('已经广播，撤不了'); return; }
      if (!window.confirm('撤销这笔本地预约？')) return;
      p.status = 'cancelled';
      p.itemStatus = 'cancelled';
      p.finishedAt = Date.now();
      delete p.raw;
      persist();
      closeSheets();
      resShow('info', '已撤销', '这笔不会再从本页发出');
      chime(false);
      renderAll();
      return;
    }
    if (!window.confirm('撤销这笔预约？已经广播出去的话无法撤回。')) return;
    const btn = $('psCancel');
    btn.disabled = true;
    try {
      const r = await window.Relay.cancel(p.taskId, [p.id]);
      const n = Number(r.cancelled || 0);
      const skipped = (r.skipped || [])[0];
      const why = { already_sent: '已经广播了', in_flight: '正在广播', already_cancelled: '已经撤过', expired: '已过期', missed: '已错过' };
      if (n > 0) {
        p.status = 'cancelled';
        p.itemStatus = 'cancelled';
        delete p.raw;
        persist();
        resShow('info', '已撤销', '中继不会再发这笔');
      } else {
        resShow('warn', '撤不了', skipped ? (why[skipped.reason] || skipped.reason) : '中继返回未撤销');
      }
      await pollPlan(p, { quiet: true });
      renderAll();
      openPlanSheet(p.id);
    } catch (e) {
      resShow('bad', '撤销失败', e.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function refreshCurrentPlan() {
    const p = planById(S.currentPlanId);
    if (!p) return;
    const btn = $('psRefresh');
    btn.disabled = true;
    btn.textContent = '查询中…';
    try {
      await pollPlan(p);
      openPlanSheet(p.id);
      renderAll();
      toast('已刷新：' + C.planState(p).text);
    } catch (e) {
      toast('查询失败：' + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '立即刷新';
    }
  }

  function clearPlan(id) {
    const p = planById(id);
    if (!p) return;
    if (!window.confirm('清除这条记录？只删本机记录，不影响链上已经发生的事。')) return;
    S.plans = S.plans.filter((x) => x.id !== id);
    persist();
    renderAll();
    toast('记录已清除');
  }

  function deleteCurrentPlan() {
    const p = planById(S.currentPlanId);
    if (!p) return;
    if (!window.confirm('只删本机记录，不影响链上已经发生的事。')) return;
    S.plans = S.plans.filter((x) => x.id !== p.id);
    persist();
    closeSheets();
    renderAll();
    toast('记录已删除');
  }

  /* ═════════ 中继设置 ═════════ */
  function openRelaySheet() {
    const c = window.Relay.cfg();
    $('relayUrl').value = c.url;
    $('relayKey').value = c.key;
    $('relayErr').textContent = '';
    $('relayEnable').checked = S.relayOn;
    $('relaySave').textContent = S.relayOn ? '保存并测试' : '保存配置（中继仍关闭）';
    renderRelay();
    openSheet('relaySheet');
  }

  async function saveRelay() {
    if (S.demo) { toast('演示模式不连接真实中继'); return; }
    const url = $('relayUrl').value.trim();
    const key = $('relayKey').value.trim();
    $('relayErr').textContent = '';
    if (!/^https?:\/\//i.test(url)) { $('relayErr').textContent = '地址要 http(s) 开头'; return; }
    if (!key && S.relayOn) { $('relayErr').textContent = 'key 不能为空'; return; }
    window.Relay.saveCfg(url, key);
    if (!S.relayOn) {
      S.relay = { ok: false, busy: false, err: '' };
      closeSheets();
      renderAll();
      toast('已保存；中继仍是关闭状态，到点由本页直发');
      return;
    }
    S.relay.busy = true;
    renderRelay();
    try {
      await window.Relay.verify();
      S.relay = { ok: true, busy: false, err: '' };
      renderRelay();
      closeSheets();
      resShow('ok', '中继已连接', url.replace(/^https?:\/\//, '') + ' · key 可用');
      pollActive();
    } catch (e) {
      S.relay = { ok: false, busy: false, err: e.message };
      $('relayErr').textContent = e.message;
      renderRelay();
    }
  }

  /* ═════════ 演示模式 ═════════ */
  function seedDemo() {
    const nowSec = Math.floor(Date.now() / 1000);
    const from = '0x7a3f4c2e9b8d1a5c6f0e3b7d2a9c4e1f8b5d6a3c';
    const to = '0x9c2b1d4e7f0a3b6c9d2e5f8a1b4c7d0e3f6a9b2c';
    S.chain = { ok: true, ts: nowSec, at: Date.now(), gasPriceWei: 12000000000n, err: '' };
    S.relay = { ok: true, busy: false, err: '' };
    S.wallets = [{ address: from, pk: '', label: '主钱包', balance: 2400000000000000000n, tokenBalance: 240000000000000000000n, nonce: 13, busy: false }];
    S.selected = from;
    S.plans = [
      {
        id: 'p_demo_1', created: (nowSec - 300) * 1000, from: from, to: to,
        amountWei: '50000000000000000', nonce: 13, gasLimit: 21000, gasPriceWei: '12000000000',
        targetTs: nowSec + 42 * 60, via: 'relay', status: 'pending', itemStatus: 'pending',
        taskId: 't_demo_9f3a2c7e1b', notified: false,
      },
      {
        id: 'p_demo_2', created: (nowSec - 86400) * 1000, from: from, to: '0x4d1a8b2c5e9f0a3b6c7d8e1f2a4b5c6d7e8f9a0b',
        amountWei: '120000000000000000', nonce: 12, gasLimit: 21000, gasPriceWei: '12000000000',
        targetTs: nowSec - 22 * 3600, via: 'relay', status: 'done', itemStatus: 'success',
        taskId: 't_demo_83ba10cc2f', txHash: '0x' + 'ab'.repeat(32), notified: true,
      },
      {
        id: 'p_demo_4', created: (nowSec - 120) * 1000, from: from, to: to,
        amountWei: '20000000000000000', nonce: 15, gasLimit: 21000, gasPriceWei: '12000000000',
        targetTs: nowSec + 66 * 60, via: 'local', status: 'pending', itemStatus: 'pending',
        raw: '0x02f8', rawHash: '0x' + 'cd'.repeat(32), notified: false,
      },
      {
        id: 'p_demo_3', created: (nowSec - 600) * 1000, from: from, to: to,
        amountWei: '30000000000000000', nonce: 14, gasLimit: 21000, gasPriceWei: '12000000000',
        targetTs: nowSec + 3600, status: 'error', itemStatus: 'pending', taskId: '',
        error: '连不上中继：网络或浏览器跨域被拦', notified: false,
      },
    ];
    document.body.classList.add('demo');
    const hs = document.querySelector('.hsub');
    if (hs) hs.textContent = '演示数据 · 提前签名 · 中继到点发';
  }

  /* ═════════ 事件 ═════════ */
  function bind() {
    $('cta').addEventListener('click', openCompose);
    $('capNew').addEventListener('click', openCompose);
    $('relayBtn').addEventListener('click', openRelaySheet);
    $('relayLink').addEventListener('click', openRelaySheet);
    $('relayEnable').addEventListener('change', (e) => {
      S.relayOn = !!e.target.checked;
      window.Relay.setEnabled(S.relayOn);
      if (!S.relayOn) S.relay = { ok: false, busy: false, err: '' };
      $('relaySave').textContent = S.relayOn ? '保存并测试' : '保存配置（中继仍关闭）';
      renderRelay();
      renderCompose();
      if (window.Batch && window.Batch.refresh) window.Batch.refresh();
      if (S.relayOn) {
        toast(window.Relay.cfg().key ? '已启用中继，正在验证…' : '已启用中继 · 还需要填 key');
        if (window.Relay.cfg().key && !S.demo) {
          window.Relay.verify().then(() => {
            S.relay = { ok: true, busy: false, err: '' };
            renderRelay();
            pollActive();
          }).catch((err) => {
            S.relay = { ok: false, busy: false, err: err.message };
            $('relayErr').textContent = err.message;
            renderRelay();
          });
        }
      } else {
        toast('已关闭中继 · 改为本地直发');
      }
    });
    $('resX').addEventListener('click', hideRes);
    $('resS').addEventListener('click', () => { if (S.resTx) window.open(S.resTx, '_blank', 'noopener'); });

    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => closeSheet(b.dataset.close));
    });
    document.querySelectorAll('.sheet').forEach((s) => {
      s.addEventListener('click', (e) => {
        if (e.target === s) closeSheet(s.id);
      });
    });

    $('walletPick').addEventListener('click', () => {
      renderWallets();
      openSheet('walletSheet', true);
      setTimeout(() => $('pk').focus(), 260);
    });
    $('walletBtn').addEventListener('click', () => { renderWallets(); openSheet('walletSheet', false); });
    $('addKey').addEventListener('click', () => {
      try {
        addWallet($('pk').value, $('pkName').value);
        closeSheet('walletSheet');
        toast('钱包已添加');
      } catch (e) { $('pkErr').textContent = e.message; }
    });
    $('tpAdd').addEventListener('click', () => {
      try {
        addWatchWallet($('tpAddr').value, '');
        closeSheet('walletSheet');
        toast('TP 冷钱包地址已添加，提交时扫码签名');
      } catch (e) { $('tpErr').textContent = e.message; }
    });
    $('tpAddr').addEventListener('input', () => { $('tpErr').textContent = ''; });
    $('pk').addEventListener('input', () => { $('pkErr').textContent = ''; });

    // 扫码导入：全屏相机自动识别 / 从相册选图；只回填，不自动添加
    const qrFill = (r) => {
      if (!r) return;
      if (!r.ok) {
        if (r.reason !== 'cancelled') $('pkErr').textContent = r.message || '扫码失败';
        return;
      }
      $('pk').value = r.privateKey;
      $('pk').dispatchEvent(new Event('input', { bubbles: true }));
      $('pkErr').textContent = '';
      toast(r.address ? ('已识别 ' + C.shortAddr(r.address) + '，核对后点添加') : '已识别私钥，核对后点添加');
    };
    const openQr = (album) => {
      if (!window.PrivateKeyQr) { $('pkErr').textContent = '扫码模块未加载，请刷新页面'; return; }
      $('pkErr').textContent = '';
      const p = album
        ? window.PrivateKeyQr.openAlbum({ deriveAddress: deriveAddress })
        : window.PrivateKeyQr.openCamera({ deriveAddress: deriveAddress, albumFallback: true });
      p.then(qrFill).catch((e) => { $('pkErr').textContent = '扫码失败：' + (e && e.message || e); });
    };
    $('pkScan').addEventListener('click', () => openQr(false));
    $('pkAlbum').addEventListener('click', () => openQr(true));
    $('keepKeys').addEventListener('change', (e) => {
      S.keepKeys = !!e.target.checked;
      if (S.keepKeys) {
        saveWallets();
        toast(S.wallets.length ? '已开启测试环境：私钥会保留到刷新后' : '已开启：下次导入的钱包会在刷新后保留');
      } else {
        try { window.localStorage.removeItem(WALLET_KEY); } catch (err) { /* ignore */ }
        toast('已关闭：私钥只留在内存，刷新即清空');
      }
    });
    $('clearWallets').addEventListener('click', () => {
      if (!S.wallets.length) { toast('本机没有保存的钱包'); return; }
      if (!window.confirm('清空本机保存的私钥？清空后需要重新粘贴私钥。')) return;
      clearWallets();
    });

    $('pasteTo').addEventListener('click', async () => {
      try {
        const t = await navigator.clipboard.readText();
        if (t) { $('toAddr').value = t.trim(); renderCompose(); }
      } catch (e) { $('toAddr').focus(); toast('浏览器不给读剪贴板，手动粘贴一下'); }
    });
    $('toAddr').addEventListener('input', () => { $('toErr').textContent = ''; });
    $('amount').addEventListener('input', () => { $('amtErr').textContent = ''; renderCompose(); });
    $('maxBtn').addEventListener('click', maxAmount);

    document.querySelectorAll('#gasRow button').forEach((b) => {
      b.addEventListener('click', () => {
        S.gasGwei = Number(b.dataset.gwei);
        document.querySelectorAll('#gasRow button').forEach((x) => x.classList.toggle('sel', x === b));
        renderCompose();
      });
    });

    $('submitBtn').addEventListener('click', submitNew);
    $('relaySave').addEventListener('click', saveRelay);

    $('psRefresh').addEventListener('click', refreshCurrentPlan);
    $('psCancel').addEventListener('click', cancelCurrentPlan);
    $('psRetry').addEventListener('click', () => {
      const p = planById(S.currentPlanId);
      if (p) retryPlan(p).then(() => { if (planById(p.id) && planById(p.id).taskId) openPlanSheet(p.id); });
    });
    $('psDelete').addEventListener('click', deleteCurrentPlan);

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) { refreshChain(); pollActive(); }
    });
  }

  /* ═════════ 批量转账桥 ═════════ */
  window.__APP = {
    S: S,
    persist: persist,
    renderAll: renderAll,
    toast: toast,
    resShow: resShow,
    chime: chime,
    wallNow: wallNow,
    fmt6: fmt6,
    selectedWallet: selectedWallet,
    planById: planById,
    openPlan: openPlanSheet,
    openRelay: openRelaySheet,
    openWallets: function (stack) {
      renderWallets();
      openSheet('walletSheet', !!stack);
    },
  };

  /* ═════════ 启动 ═════════ */
  async function boot() {
    const params = new URLSearchParams(location.search);
    if (params.has('demo')) S.demo = true;
    const stale = S.plans.filter((x) => x.status === 'submitting');
    if (stale.length) {
      stale.forEach((x) => { x.status = 'error'; x.error = '上次提交中断，请重推'; });
      persist();
    }
    if (S.demo) seedDemo();
    else { loadWallets(); reconcileLocal(); }
    if (window.Batch) window.Batch.init(window.__APP);

    buildWheel();
    bind();
    if (!S.demo) {
      document.querySelectorAll('#gasRow button').forEach((x) => x.classList.toggle('sel', Number(x.dataset.gwei) === S.gasGwei));
      applyPreset('10');
      try {
        swReg = await navigator.serviceWorker.register('sw.js').catch(() => null);
      } catch (e) { swReg = null; }
      renderAll();
      refreshChain();
      S.wallets.forEach((w) => { refreshWallet(w); });
      if (S.relayOn && window.Relay.cfg().key) {
        window.Relay.verify().then(() => {
          S.relay = { ok: true, busy: false, err: '' };
          renderRelay();
          pollActive();
        }).catch((e) => {
          S.relay = { ok: false, busy: false, err: e.message };
          renderRelay();
        });
      }
      pollActive();
    } else {
      renderAll();
    }
    setInterval(updateClock, 200);
    setInterval(() => { if (!S.demo) { refreshChain(); pollActive(); } }, 60000);
    setInterval(() => { if (!S.demo) pollActive(); }, 6000);
    setInterval(() => { if (!S.demo) localTick(); }, 1000);
    if (!S.demo) setTimeout(() => { pollActive(); localTick(); }, 1500);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
