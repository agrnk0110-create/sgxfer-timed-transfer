/* TP 冷钱包扫码签名（只签名不上链）
 * 流程：页面生成 ethereum:signTransaction 请求码 → 冷钱包「扫码签名」扫 → 确认
 *       → 冷钱包出动态结果码（tp:multiFragment 多片）→ 本页录屏抽帧/摄像头/粘贴
 *       → 拼片 + crc32 校验 → 解析 rawTransaction → ethers 本地校验 → 交给中继到点广播
 * 不依赖第三方服务，不广播，不上传私钥。
 */
(function () {
  'use strict';

  var CHAIN_ID = 6714;
  var PROTOCOL = 'TokenPocket';
  var NETWORK = 'ethereum';

  var T = {};
  window.TPQR = T;

  /* ---------- 依赖懒加载 ---------- */
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('加载失败：' + src)); };
      document.head.appendChild(s);
    });
  }
  T.ensureLibs = function () {
    if (window.qrcode && window.jsQR) return Promise.resolve();
    return loadScript('vendor/qrcode-generator.js?v=20261210a')
      .then(function () { return loadScript('vendor/jsQR.js?v=20261210a'); });
  };

  /* ---------- 请求码 ---------- */
  T.requestUri = function (tx) {
    var hex = function (v) { return '0x' + BigInt(v).toString(16); };
    var payload = {
      from: tx.from,
      gas: hex(tx.gasLimit),
      chainId: CHAIN_ID,
      to: tx.to,
      value: hex(tx.valueWei || 0),
      type: '0x0',
      gasPrice: hex(tx.gasPriceWei),
      nonce: hex(tx.nonce),
    };
    if (tx.data && String(tx.data) !== '0x') payload.data = String(tx.data);
    var data = JSON.stringify(payload);
    return 'ethereum:signTransaction-version=1.0&protocol=' + PROTOCOL +
      '&network=' + NETWORK + '&chain_id=' + CHAIN_ID + '&data=' + data;
  };

  /* ---------- 结果解析 ---------- */
  T.extractRaw = function (text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return null;
    if (/^0x[0-9a-fA-F]+$/.test(s) && s.length > 2) return s;
    if (s.indexOf('ethereum:signTransactionSignature') === 0) {
      var i = s.indexOf('data=');
      if (i >= 0) {
        try {
          var j = JSON.parse(s.slice(i + 5));
          if (j && (j.rawTransaction || j.raw)) return String(j.rawTransaction || j.raw);
        } catch (e) { /* 继续用正则兜底 */ }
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
  };

  /* ---------- 本地校验（不广播） ---------- */
  T.verify = function (raw, expect) {
    var eth = window.ethers;
    if (!eth) throw new Error('ethers 未加载');
    var tx = eth.Transaction.from(raw);
    var bad = [];
    if (Number(tx.chainId) !== CHAIN_ID) bad.push('chainId=' + tx.chainId + '，应为 6714');
    if (!tx.from || tx.from.toLowerCase() !== String(expect.from).toLowerCase()) bad.push('签名地址不是 ' + expect.from);
    if (tx.to && tx.to.toLowerCase() !== String(expect.to).toLowerCase()) bad.push('收款地址不一致');
    if (Number(tx.nonce) !== Number(expect.nonce)) bad.push('nonce=' + tx.nonce + '，应为 ' + expect.nonce);
    if (expect.data && String(expect.data) !== '0x') {
      var gotData = (tx.data || '0x').toLowerCase();
      if (gotData !== String(expect.data).toLowerCase()) bad.push('data 不一致：代币转账参数没签进去（冷钱包可能不支持 data 字段）');
    }
    if (tx.value !== 0n) bad.push('value 应为 0');
    if (tx.gasPrice != null && BigInt(tx.gasPrice) !== BigInt(expect.gasPriceWei)) bad.push('gasPrice 不一致');
    return {
      ok: bad.length === 0,
      problems: bad,
      hash: tx.hash,
      tx: tx,
    };
  };

  /* ---------- crc32 + 动态分片 ---------- */
  function crc32(str) {
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < str.length; i++) {
      crc ^= str.charCodeAt(i) & 0xFF;
      for (var k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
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

  /* ---------- 界面 ---------- */
  T.sign = function (tx) {
    return T.ensureLibs().then(function () {
      return new Promise(function (resolve, reject) { open(tx, resolve, reject); });
    });
  };

  function open(tx, resolve, reject) {
    var overlay = document.createElement('div');
    overlay.setAttribute('style', 'position:fixed;inset:0;z-index:9999;background:rgba(10,14,24,.62);' +
      'backdrop-filter:blur(4px);display:flex;align-items:flex-end;justify-content:center;padding:0;');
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
      stopCam();
      overlay.remove();
      if (err) reject(err); else resolve(v);
    }
    function cancel() { finish(null, { cancelled: true, message: '已取消' }); }

    // 头部
    var head = document.createElement('div');
    head.setAttribute('style', 'display:flex;align-items:center;justify-content:space-between;margin-bottom:6px');
    var h = document.createElement('b');
    h.textContent = '用 TP 冷钱包签名（只签不上链）';
    h.setAttribute('style', 'font-size:15px');
    var x = document.createElement('button');
    x.type = 'button'; x.textContent = '✕';
    x.setAttribute('style', 'border:0;background:transparent;font-size:18px;color:#6b7280;padding:2px 6px');
    x.onclick = cancel;
    head.appendChild(h); head.appendChild(x);
    card.appendChild(head);

    var sub = document.createElement('p');
    sub.setAttribute('style', 'margin:0 0 10px;color:#667085;font-size:12px;line-height:1.5');
    sub.textContent = '步骤：① 打开 TP 冷钱包 App → 首页「扫码」扫下面的请求码；② 核对交易详情后确认；③ 回来这里把结果动态码扫进来（录屏/摄像头/粘贴）。页面只拿签名结果，不广播。';
    card.appendChild(sub);

    // 摘要
    var sum = document.createElement('div');
    sum.setAttribute('style', 'background:#f6f7fb;border:1px solid #e8eaf1;border-radius:12px;padding:10px 12px;' +
      'font-size:12px;color:#344054;margin-bottom:12px;word-break:break-all;line-height:1.6');
    if (tx.meta && tx.meta.token) {
      var amt = tx.meta.amountWei != null ? (Number(BigInt(tx.meta.amountWei) / 10n ** 12n) / 1e6) : null;
      sum.innerHTML = '转 <b>' + (amt != null ? amt : '?') + ' ' + esc(tx.meta.token) + '</b> 到 <b>' + esc(tx.meta.recipient || '') + '</b>' +
        '<br>调用合约 <b>' + esc(tx.to) + '</b>（代币转账，冷钱包「金额」显示 0 是正常的）' +
        '<br>nonce ' + Number(tx.nonce) + ' · gas ' + Number(tx.gasLimit) + ' · gasPrice ' + (Number(tx.gasPriceWei) / 1e9) + ' Gwei';
    } else {
      sum.innerHTML = '从 <b>' + esc(tx.from) + '</b><br>到 <b>' + esc(tx.to) + '</b>' +
        '<br>nonce ' + Number(tx.nonce) + ' · gas ' + Number(tx.gasLimit) + ' · gasPrice ' +
        (Number(tx.gasPriceWei) / 1e9) + ' Gwei';
    }
    card.appendChild(sum);

    // 请求码
    var qrBox = document.createElement('div');
    qrBox.setAttribute('style', 'text-align:center;padding:8px 0 4px');
    card.appendChild(qrBox);

    var warn = document.createElement('p');
    warn.setAttribute('style', 'margin:4px 0 10px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;' +
      'border-radius:10px;padding:8px 10px;font-size:12px;line-height:1.5');
    warn.textContent = '⚠️ 必须是 TP 冷钱包 App 的「扫码」入口（不是普通扫一扫/付款码）。冷钱包没反应时，先确认它的链列表里已经添加了 ANUBIS（6714）。' +
      (tx.meta && tx.meta.token ? ' DAI 是代币（ERC-20）：冷钱包里「金额 0 DAI」是正常的，金额在 data 里，请核对合约地址和 data 开头为 0xa9059cbb。' : '');
    card.appendChild(warn);

    var uri = T.requestUri(tx);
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

    // 结果采集
    var resTitle = document.createElement('div');
    resTitle.setAttribute('style', 'margin:14px 0 6px;font-weight:600;font-size:13px');
    resTitle.textContent = '② 把签名结果码扫进来';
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

    // 视频预览 + 状态
    var vid = document.createElement('video');
    vid.setAttribute('style', 'display:none;width:100%;max-height:220px;margin-top:8px;border-radius:10px;background:#000');
    vid.muted = true; vid.playsInline = true; vid.controls = false;
    card.appendChild(vid);
    var cam = document.createElement('video');
    cam.setAttribute('style', 'display:none;width:100%;max-height:220px;margin-top:8px;border-radius:10px;background:#000');
    cam.muted = true; cam.playsInline = true;
    card.appendChild(cam);

    var status = document.createElement('div');
    status.setAttribute('style', 'margin-top:10px;font:12px/1.5 monospace;color:#475467;' +
      'background:#0f172a;color:#d0d5dd;border-radius:10px;padding:10px;min-height:52px;max-height:160px;overflow:auto;white-space:pre-wrap');
    status.textContent = '等待采集…';
    card.appendChild(status);

    var foot = document.createElement('div');
    foot.setAttribute('style', 'margin-top:10px;color:#98a2b3;font-size:11px;line-height:1.5');
    foot.textContent = '动态结果码是多帧二维码（tp:multiFragment 分片），录屏/摄像头会逐帧收集，crc32 对上才会通过。';
    card.appendChild(foot);

    /* ---------- 逻辑 ---------- */
    var frag = { parts: new Map(), list: [], total: 0, crc: '', busy: false };
    var camStream = null, camTimer = null, vidTimer = null;

    function log(line) {
      var t = new Date().toTimeString().slice(0, 8);
      status.textContent += (status.textContent ? '\n' : '') + '[' + t + '] ' + line;
      status.scrollTop = status.scrollHeight;
    }

    function stopCam() {
      if (camTimer) { clearInterval(camTimer); camTimer = null; }
      if (camStream) { camStream.getTracks().forEach(function (t) { t.stop(); }); camStream = null; }
      cam.style.display = 'none';
      if (vidTimer) { clearInterval(vidTimer); vidTimer = null; }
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
      log('分片拼装完成（' + frag.total + ' 片，试 ' + tried + ' 组合）· crc32 ' + (ok ? '校验通过 ✔' : '不匹配（标注 ' + frag.crc + '）'));
      frag.parts = new Map(); frag.list = []; frag.total = 0; frag.crc = '';
      frag.busy = false;
      if (joined) handleText(joined);
    }

    function addFrag(f) {
      if (!f) return;
      var cut = f.content.lastIndexOf('_');
      if (cut < 0) return;
      var data = f.content.slice(0, cut), csum = f.content.slice(cut + 1);
      var m = /^(\d+)\/(\d+)$/.exec(f.index);
      if (!m) return;
      var idx = +m[1], tot = +m[2];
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
      if (s.indexOf('tp:multiFragment') === 0) { addFrag(parseFrag(s)); return; }
      if (/^ethereum:signTransaction(?!Signature)/.test(s)) { log('这是请求码，不是签名结果'); return; }
      var raw = T.extractRaw(s);
      if (!raw) { log('没识别出 raw（内容开头：' + s.slice(0, 40) + '）'); return; }
      handleRaw(raw);
    }

    function handleRaw(raw) {
      log('识别到 raw，长度 ' + raw.length + '，本地校验中…');
      var r;
      try { r = T.verify(raw, tx); } catch (e) { log('解析 raw 失败：' + e.message); return; }
      if (!r.ok) { log('✘ 校验不通过：' + r.problems.join('；')); return; }
      log('✔ 校验通过 · hash ' + r.hash);
      log('冷钱包只签不发，raw 交给页面排队到点广播');
      finish({ raw: raw, hash: r.hash, from: r.tx.from, to: r.tx.to, nonce: r.tx.nonce, gasPriceWei: tx.gasPriceWei });
    }

    function handleText(text) { decodeOne(text); }

    // 录屏视频抽帧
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
          var code = window.jsQR(d.data, cv.width, cv.height);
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

    // 摄像头实时扫
    bCam.onclick = function () {
      if (camStream) { stopCam(); bCam.textContent = '打开摄像头'; return; }
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function (st) {
        camStream = st;
        cam.style.display = 'block';
        cam.srcObject = st;
        return cam.play();
      }).then(function () {
        bCam.textContent = '停止摄像头';
        log('摄像头已开，对准冷钱包的结果动态码');
        var cv = document.createElement('canvas'), ctx = cv.getContext('2d', { willReadFrequently: true });
        camTimer = setInterval(function () {
          if (!cam.videoWidth) return;
          cv.width = cam.videoWidth; cv.height = cam.videoHeight;
          ctx.drawImage(cam, 0, 0);
          try {
            var d = ctx.getImageData(0, 0, cv.width, cv.height);
            var code = window.jsQR(d.data, cv.width, cv.height);
            if (code) decodeOne(code.data);
          } catch (e) { /* ignore */ }
        }, 120);
      }).catch(function (e) {
        log('打不开摄像头：' + e.message + '（iOS 需 https 或本机 localhost）');
      });
    };

    function sameCrc(annotated, computed) {
      var a = String(annotated).toLowerCase().replace(/^0x/, '');
      if (/^\d+$/.test(a)) return Number(a) === parseInt(computed, 16);
      return a === computed.toLowerCase();
    }
    function crcHex(s) { return (crc32(s) >>> 0).toString(16); }
  }

  /* ---------- 小工具 ---------- */
  function mkBtn(label) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.setAttribute('style', 'flex:1;min-width:96px;border:1px solid #d0d5dd;background:#fff;color:#344054;' +
      'border-radius:10px;padding:10px 12px;font-size:13px;cursor:pointer');
    return b;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
})();
