/*! tp-qr-sdk v1.0.0 — TP（TokenPocket）冷钱包扫码签名工具包（浏览器单文件）
 *
 * 链路：页面给出交易参数 → 生成 ethereum:signTransaction 授权二维码
 *       → 用户用 TP 冷钱包 App「扫码」扫 → 冷钱包本地签名
 *       → 冷钱包出动态结果码（tp:multiFragment 多帧分片）
 *       → 本页面录屏抽帧 / 摄像头 / 粘贴 读回 → 拼片 + crc32 校验
 *       → 解析 rawTransaction → 本地校验 → 返回给调用方
 *
 * 只签名、不广播、不接触私钥：raw 由调用方决定 eth_sendRawTransaction 或交给中继。
 * 依赖（已内嵌，无需再引）：qrcode-generator（MIT，Kazuhiko Arase）、jsQR（MIT）。
 * 校验 raw 需要全局 ethers v6（外部 <script> 引入，见 docs/tp-qr-sdk.md）。
 * 本文件许可：MIT。
 */
(function (root) {
  'use strict';
  if (root.TPQRSDK) return;

  var VERSION = '1.0.0';
  var CFG = {
    chainId: 6714,   // 默认 ANUBIS；其他链调用 TPQRSDK.config({ chainId })
    protocol: 'TokenPocket',
    network: 'ethereum',
  };

  /* ---------- 数值归一 ---------- */
  function toBig(v, dflt) {
    if (v === undefined || v === null || v === '') return dflt === undefined ? 0n : dflt;
    if (typeof v === 'bigint') return v;
    if (typeof v === 'number') return BigInt(v);
    var s = String(v).trim();
    if (/^0x/i.test(s)) return BigInt(s);
    return BigInt(s);
  }
  function hex(v) { return '0x' + toBig(v).toString(16); }

  function normalize(tx) {
    var chainId = tx.chainId == null ? CFG.chainId : Number(tx.chainId);
    return {
      chainId: chainId,
      from: String(tx.from || ''),
      to: String(tx.to || ''),
      valueWei: toBig(tx.valueWei != null ? tx.valueWei : tx.value, 0n),
      nonce: toBig(tx.nonce, 0n),
      gasLimit: toBig(tx.gasLimit != null ? tx.gasLimit : tx.gas, 21000n),
      gasPriceWei: toBig(tx.gasPriceWei != null ? tx.gasPriceWei : tx.gasPrice, 0n),
      data: tx.data && String(tx.data) !== '0x' ? String(tx.data) : null,
      type: tx.type == null ? '0x0' : String(tx.type),
      meta: tx.meta || null,
    };
  }

  /* ---------- 授权请求码 ---------- */
  function buildRequestURI(txIn) {
    var tx = normalize(txIn);
    var payload = {
      from: tx.from,
      gas: hex(tx.gasLimit),
      chainId: tx.chainId,
      to: tx.to,
      value: hex(tx.valueWei),
      type: tx.type,
      gasPrice: hex(tx.gasPriceWei),
      nonce: hex(tx.nonce),
    };
    if (tx.data) payload.data = tx.data;
    return 'ethereum:signTransaction-version=1.0&protocol=' + CFG.protocol +
      '&network=' + CFG.network + '&chain_id=' + tx.chainId + '&data=' + JSON.stringify(payload);
  }

  /* ---------- 结果解析（raw / 结果码 / JSON） ---------- */
  function parseResult(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return null;
    if (/^0x[0-9a-fA-F]+$/.test(s) && s.length > 2) return s;
    if (s.indexOf('ethereum:signTransactionSignature') === 0) {
      var i = s.indexOf('data=');
      if (i >= 0) {
        try {
          var j = JSON.parse(s.slice(i + 5));
          if (j && (j.rawTransaction || j.raw)) return String(j.rawTransaction || j.raw);
        } catch (e) { /* 正则兜底 */ }
      }
      var m = /rawTransaction%3A%22(0x[0-9a-fA-F]+)/.exec(s) || /rawTransaction["':\s]+(0x[0-9a-fA-F]+)/.exec(s);
      if (m) return m[1];
    }
    try {
      var o = JSON.parse(s);
      if (o && (o.rawTransaction || o.raw)) return String(o.rawTransaction || o.raw);
    } catch (e) { /* ignore */ }
    var mm = /0x[0-9a-fA-F]{100,}/.exec(s);
    return mm ? mm[0] : null;
  }

  /* ---------- 本地校验（不广播） ---------- */
  function verify(raw, expect) {
    var eth = root.ethers;
    if (!eth || !eth.Transaction) {
      throw new Error('缺少 ethers v6：请先 <script src="ethers.umd.min.js">，再调用 verify/sign');
    }
    var tx = eth.Transaction.from(raw);
    var bad = [];
    var wantChain = expect.chainId == null ? CFG.chainId : Number(expect.chainId);
    if (Number(tx.chainId) !== wantChain) bad.push('chainId=' + tx.chainId + '，应为 ' + wantChain);
    if (!tx.from || tx.from.toLowerCase() !== String(expect.from).toLowerCase()) {
      bad.push('签名地址不是 ' + expect.from);
    }
    if (tx.to && String(expect.to) && tx.to.toLowerCase() !== String(expect.to).toLowerCase()) {
      bad.push('收款地址不一致');
    }
    if (Number(tx.nonce) !== Number(expect.nonce)) bad.push('nonce=' + tx.nonce + '，应为 ' + expect.nonce);
    if (expect.valueWei != null && tx.value !== BigInt(expect.valueWei)) {
      bad.push('value 不一致');
    }
    if (expect.data && String(expect.data) !== '0x') {
      var got = (tx.data || '0x').toLowerCase();
      if (got !== String(expect.data).toLowerCase()) {
        bad.push('data 不一致：代币转账参数没签进去（冷钱包可能不支持 data 字段）');
      }
    }
    if (expect.gasPriceWei != null && tx.gasPrice != null &&
        BigInt(tx.gasPrice) !== BigInt(expect.gasPriceWei)) {
      bad.push('gasPrice 不一致');
    }
    return { ok: bad.length === 0, problems: bad, hash: tx.hash, tx: tx };
  }

  /* ---------- crc32 + 动态分片 ---------- */
  function crc32(str) {
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < str.length; i++) {
      crc ^= str.charCodeAt(i) & 0xFF;
      for (var k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function crcHex(s) { return (crc32(s) >>> 0).toString(16); }
  function sameCrc(annotated, computed) {
    var a = String(annotated).toLowerCase().replace(/^0x/, '');
    if (/^\d+$/.test(a)) return Number(a) === parseInt(computed, 16);
    return a === computed.toLowerCase();
  }
  function parseFrag(txt) {
    if (txt.indexOf('tp:multiFragment') !== 0) return null;
    var i = txt.indexOf('data=');
    if (i < 0) return null;
    try {
      var j = JSON.parse(txt.slice(i + 5));
      return { content: String(j.content || ''), index: String(j.index || '') };
    } catch (e) { return null; }
  }

  /* ---------- 对外 API ---------- */
  var SDK = {
    version: VERSION,
    config: function (patch) {
      if (patch) for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) CFG[k] = patch[k];
      return { chainId: CFG.chainId, protocol: CFG.protocol, network: CFG.network };
    },
    buildRequestURI: buildRequestURI,
    parseResult: parseResult,
    verify: verify,
    sign: sign,
    close: close,
  };
  root.TPQRSDK = SDK;
  if (typeof module === 'object' && module.exports) module.exports = SDK;

  var ACTIVE = null; // { overlay, cancel }

  function ensureBrowser() {
    if (typeof document === 'undefined') throw new Error('TPQRSDK.sign 只能在浏览器里用（需要 DOM 与摄像头）');
  }

  function sign(txIn, opts) {
    ensureBrowser();
    if (!root.ethers) {
      return Promise.reject(new Error('缺少 ethers v6：请先引入 ethers.umd.min.js 再调用 sign'));
    }
    opts = opts || {};
    var tx = normalize(txIn);
    return new Promise(function (resolve, reject) { open(tx, opts, resolve, reject); });
  }

  function close() {
    if (ACTIVE) { var a = ACTIVE; ACTIVE = null; a.cancel(); }
  }

  /* ---------- 界面 ---------- */
  function open(tx, opts, resolve, reject) {
    var overlay = document.createElement('div');
    overlay.setAttribute('data-tpqr-sdk', '1');
    overlay.setAttribute('style', 'position:fixed;inset:0;z-index:2147483000;background:rgba(10,14,24,.62);' +
      'backdrop-filter:blur(4px);display:flex;align-items:flex-end;justify-content:center;');
    var card = document.createElement('div');
    card.setAttribute('style', 'width:100%;max-width:560px;max-height:94dvh;overflow:auto;' +
      'background:#fff;border-radius:22px 22px 0 0;padding:18px 16px calc(18px + env(safe-area-inset-bottom));' +
      'box-shadow:0 -8px 40px rgba(20,30,60,.25);font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#101828;');
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    var done = false;
    function finish(v, err) {
      if (done) return;
      done = true;
      stopAll();
      overlay.remove();
      ACTIVE = null;
      if (err) reject(err); else resolve(v);
    }
    ACTIVE = { overlay: overlay, cancel: function () { finish(null, { cancelled: true, message: '已取消' }); } };

    /* 头部 */
    var head = document.createElement('div');
    head.setAttribute('style', 'display:flex;align-items:center;justify-content:space-between;margin-bottom:6px');
    var h = document.createElement('b');
    h.textContent = opts.title || '用 TP 冷钱包签名（只签不上链）';
    h.setAttribute('style', 'font-size:15px');
    var x = mkBtnEl('✕', 'border:0;background:transparent;font-size:18px;color:#6b7280;padding:2px 6px;flex:0 0 auto');
    x.onclick = function () { ACTIVE && ACTIVE.cancel(); };
    head.appendChild(h); head.appendChild(x);
    card.appendChild(head);

    var sub = document.createElement('p');
    sub.setAttribute('style', 'margin:0 0 10px;color:#667085;font-size:12px;line-height:1.5');
    sub.textContent = opts.intro || '步骤：① TP 冷钱包 App 首页「扫码」扫请求码；② 核对交易详情后确认；③ 回本页读回结果动态码（录屏/摄像头/粘贴）。页面只拿签名结果，不广播。';
    card.appendChild(sub);

    /* 摘要 */
    var sum = document.createElement('div');
    sum.setAttribute('style', 'background:#f6f7fb;border:1px solid #e8eaf1;border-radius:12px;padding:10px 12px;' +
      'font-size:12px;color:#344054;margin-bottom:12px;word-break:break-all;line-height:1.6');
    var m = tx.meta;
    if (m && m.token) {
      var amt = m.amountWei != null ? (Number(BigInt(m.amountWei) / 10n ** 12n) / 1e6) : null;
      sum.innerHTML = '转 <b>' + (amt != null ? amt : '?') + ' ' + esc(m.token) + '</b> 到 <b>' + esc(m.recipient || '') + '</b>' +
        '<br>调用合约 <b>' + esc(tx.to) + '</b>（代币转账；冷钱包「金额」显示 0 是正常的）' +
        '<br>nonce ' + Number(tx.nonce) + ' · gas ' + Number(tx.gasLimit) + ' · gasPrice ' + (Number(tx.gasPriceWei) / 1e9) + ' Gwei';
    } else {
      sum.innerHTML = '从 <b>' + esc(tx.from) + '</b><br>到 <b>' + esc(tx.to) + '</b>' +
        '<br>nonce ' + Number(tx.nonce) + ' · gas ' + Number(tx.gasLimit) + ' · gasPrice ' +
        (Number(tx.gasPriceWei) / 1e9) + ' Gwei';
    }
    card.appendChild(sum);

    /* 请求码 */
    var qrBox = document.createElement('div');
    qrBox.setAttribute('style', 'text-align:center;padding:8px 0 4px');
    card.appendChild(qrBox);

    var warn = document.createElement('p');
    warn.setAttribute('style', 'margin:4px 0 10px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;' +
      'border-radius:10px;padding:8px 10px;font-size:12px;line-height:1.5');
    warn.textContent = '⚠️ 必须用 TP 冷钱包 App 的「扫码」入口（不是普通扫一扫/付款码）。冷钱包没反应时，先确认它的链列表里已添加链 ' +
      CFG.chainId + '（network=' + CFG.network + '）。' +
      (tx.meta && tx.meta.token ? ' DAI 是 ERC-20：冷钱包「金额 0」正常，金额在 data 里，核对合约地址与 data 开头 0xa9059cbb。' : '');
    card.appendChild(warn);

    var uri = buildRequestURI(tx);
    try {
      var q = qrcode(0, 'M');
      q.addData(uri);
      q.make();
      qrBox.innerHTML = q.createSvgTag({ cellSize: 5, margin: 3 });
    } catch (e) {
      qrBox.textContent = '二维码生成失败：' + e.message;
    }
    var uriText = document.createElement('div');
    uriText.setAttribute('style', 'font:11px/1.4 monospace;color:#98a2b3;word-break:break-all;margin-top:6px');
    uriText.textContent = uri.slice(0, 96) + (uri.length > 96 ? '…' : '');
    qrBox.appendChild(uriText);

    /* 结果采集 */
    var resTitle = document.createElement('div');
    resTitle.setAttribute('style', 'margin:14px 0 6px;font-weight:600;font-size:13px');
    resTitle.textContent = '② 读回签名结果';
    card.appendChild(resTitle);

    var btnRow = document.createElement('div');
    btnRow.setAttribute('style', 'display:flex;gap:8px;flex-wrap:wrap');
    var inFile = document.createElement('input');
    inFile.type = 'file'; inFile.accept = 'video/*'; inFile.style.display = 'none';
    var bFile = mkBtn('上传录屏');
    bFile.onclick = function () { inFile.click(); };
    var bCam = mkBtn('打开摄像头');
    var bPaste = mkBtn('粘贴文本');
    btnRow.appendChild(bFile); btnRow.appendChild(bCam); btnRow.appendChild(bPaste);
    card.appendChild(btnRow);
    card.appendChild(inFile);

    var pasteWrap = document.createElement('div');
    pasteWrap.style.display = 'none';
    pasteWrap.style.marginTop = '8px';
    var paste = document.createElement('textarea');
    paste.placeholder = '粘贴 ethereum:signTransactionSignature-… 或 0x 开头的 raw';
    paste.setAttribute('style', 'width:100%;box-sizing:border-box;min-height:64px;border:1px solid #e4e7ec;' +
      'border-radius:10px;padding:8px;font:12px/1.5 monospace;resize:vertical');
    var bParse = mkBtn('解析并校验');
    bParse.style.marginTop = '6px';
    pasteWrap.appendChild(paste); pasteWrap.appendChild(bParse);
    card.appendChild(pasteWrap);
    bPaste.onclick = function () {
      var showing = pasteWrap.style.display !== 'none';
      pasteWrap.style.display = showing ? 'none' : 'block';
      paste.focus();
    };
    bParse.onclick = function () { decodeOne(paste.value); };

    var vid = document.createElement('video');
    vid.setAttribute('style', 'display:none;width:100%;max-height:220px;margin-top:8px;border-radius:10px;background:#000');
    vid.muted = true; vid.playsInline = true;
    card.appendChild(vid);
    var cam = document.createElement('video');
    cam.setAttribute('style', 'display:none;width:100%;max-height:220px;margin-top:8px;border-radius:10px;background:#000');
    cam.muted = true; cam.playsInline = true;
    card.appendChild(cam);

    var status = document.createElement('div');
    status.setAttribute('style', 'margin-top:10px;font:12px/1.5 monospace;background:#0f172a;color:#d0d5dd;' +
      'border-radius:10px;padding:10px;min-height:52px;max-height:160px;overflow:auto;white-space:pre-wrap');
    status.textContent = '等待采集…';
    card.appendChild(status);

    var foot = document.createElement('div');
    foot.setAttribute('style', 'margin-top:10px;color:#98a2b3;font-size:11px;line-height:1.5');
    foot.textContent = '结果码是动态多帧二维码（tp:multiFragment 分片），录屏/摄像头逐帧收集，crc32 对上才通过；不会广播。';
    card.appendChild(foot);

    /* ---------- 内部逻辑 ---------- */
    var frag = { parts: new Map(), total: 0, crc: '', busy: false };
    var camStream = null, camTimer = null, vidTimer = null;

    function stopAll() {
      if (camTimer) { clearInterval(camTimer); camTimer = null; }
      if (vidTimer) { clearInterval(vidTimer); vidTimer = null; }
      if (camStream) { camStream.getTracks().forEach(function (t) { t.stop(); }); camStream = null; }
      cam.style.display = 'none';
    }

    function log(line) {
      var t = new Date().toTimeString().slice(0, 8);
      status.textContent += (status.textContent ? '\n' : '') + '[' + t + '] ' + line;
      status.scrollTop = status.scrollHeight;
    }

    function solve() {
      if (frag.busy || !frag.total) return;
      frag.busy = true;
      var idxs = [];
      for (var i = 0; i < frag.total; i++) idxs.push(i);
      var cands = idxs.map(function (i) { var s = frag.parts.get(i); return s ? Array.from(s).slice(0, 8) : []; });
      var tried = 0, joined = null, ok = false;
      (function rec(i, acc) {
        if (ok || tried > 3000) return;
        if (i === cands.length) {
          tried++;
          var j = acc.join('');
          if (sameCrc(frag.crc, crcHex(j))) { ok = true; joined = j; } else if (!joined) { joined = j; }
          return;
        }
        for (var k = 0; k < cands[i].length; k++) {
          acc.push(cands[i][k]); rec(i + 1, acc); acc.pop();
          if (ok || tried > 3000) return;
        }
      })(0, []);
      log('拼片完成（' + frag.total + ' 片，试 ' + tried + ' 组合）· crc32 ' + (ok ? '校验通过 ✔' : '不匹配（标注 ' + frag.crc + '）'));
      frag.parts = new Map(); frag.total = 0; frag.crc = '';
      frag.busy = false;
      if (joined) decodeOne(joined);
    }

    function addFrag(f) {
      if (!f) return;
      var cut = f.content.lastIndexOf('_'); // chain_id 含下划线，按最后一个下划线切
      if (cut < 0) return;
      var data = f.content.slice(0, cut), csum = f.content.slice(cut + 1);
      var mm = /^(\d+)\/(\d+)$/.exec(f.index);
      if (!mm) return;
      var idx = +mm[1], tot = +mm[2];
      if (!frag.total) { frag.total = tot; frag.crc = csum; log('动态码共 ' + tot + ' 片，开始收集…'); }
      if (tot !== frag.total) return;
      var set = frag.parts.get(idx);
      if (!set) { set = new Set(); frag.parts.set(idx, set); }
      if (!set.has(data)) { set.add(data); log('分片 ' + idx + '/' + tot + '（候选 ' + set.size + '）'); }
      if (frag.parts.size === frag.total) solve();
    }

    function decodeOne(text) {
      var s = String(text == null ? '' : text).trim();
      if (!s) return;
      var f = parseFrag(s);
      if (f) { addFrag(f); return; }
      if (/^ethereum:signTransaction(?!Signature)/.test(s)) { log('这是请求码，不是签名结果'); return; }
      var raw = parseResult(s);
      if (!raw) { log('没识别出 raw（开头：' + s.slice(0, 40) + '）'); return; }
      log('识别到 raw，长度 ' + raw.length + '，本地校验中…');
      var r;
      try { r = verify(raw, tx); } catch (e) { log('解析 raw 失败：' + e.message); return; }
      if (!r.ok) { log('✘ 校验不通过：' + r.problems.join('；')); return; }
      log('✔ 校验通过 · hash ' + r.hash);
      log('只签不发，raw 交给调用方处理');
      finish({
        raw: raw,
        hash: r.hash,
        from: r.tx.from,
        to: r.tx.to,
        nonce: r.tx.nonce,
        gasPriceWei: tx.gasPriceWei,
        valueWei: r.tx.value,
        data: r.tx.data || '0x',
      });
    }

    /* 录屏抽帧 */
    inFile.onchange = function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      vid.src = URL.createObjectURL(f);
      vid.style.display = 'block';
      var cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
      var frames = 0, hits = 0;
      vidTimer = setInterval(function () {
        if (vid.readyState < 2) return;
        cv.width = vid.videoWidth; cv.height = vid.videoHeight;
        ctx.drawImage(vid, 0, 0);
        frames++;
        try {
          var d = ctx.getImageData(0, 0, cv.width, cv.height);
          var code = root.jsQR(d.data, cv.width, cv.height);
          if (code) { hits++; decodeOne(code.data); }
        } catch (err) { /* ignore */ }
        if (vid.ended || (vid.duration && vid.currentTime >= vid.duration - 0.05)) {
          clearInterval(vidTimer); vidTimer = null;
          log('录屏结束：抽帧 ' + frames + ' · 命中 ' + hits + (hits ? '' : '（没扫到，确认录到了完整动画）'));
          vid.style.display = 'none';
        }
      }, 80);
      vid.onended = function () { if (vidTimer) { clearInterval(vidTimer); vidTimer = null; } };
      vid.play().catch(function () { log('点一下视频播放开始抽帧'); vid.setAttribute('controls', ''); });
    };

    /* 摄像头实时扫 */
    bCam.onclick = function () {
      if (camStream) { stopAll(); bCam.textContent = '打开摄像头'; return; }
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function (st) {
        camStream = st;
        cam.style.display = 'block';
        cam.srcObject = st;
        return cam.play();
      }).then(function () {
        bCam.textContent = '停止摄像头';
        log('摄像头已开，对准结果动态码');
        var cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
        camTimer = setInterval(function () {
          if (!cam.videoWidth) return;
          cv.width = cam.videoWidth; cv.height = cam.videoHeight;
          ctx.drawImage(cam, 0, 0);
          try {
            var d = ctx.getImageData(0, 0, cv.width, cv.height);
            var code = root.jsQR(d.data, cv.width, cv.height);
            if (code) decodeOne(code.data);
          } catch (e) { /* ignore */ }
        }, 120);
      }).catch(function (e) {
        log('打不开摄像头：' + e.message + '（iOS 需 https 或 localhost）');
      });
    };
  }

  /* ---------- 小工具 ---------- */
  function mkBtn(label) {
    return mkBtnEl(label, 'flex:1;min-width:96px;border:1px solid #d0d5dd;background:#fff;color:#344054;' +
      'border-radius:10px;padding:10px 12px;font-size:13px;cursor:pointer');
  }
  function mkBtnEl(label, style) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.setAttribute('style', style);
    return b;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
})(typeof window !== 'undefined' ? window : this);
