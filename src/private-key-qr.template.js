/*!
 * private-key-qr v1.0.0
 * 私钥二维码扫码：全屏相机自动识别 + 从相册选图。
 * 单文件、无外部依赖；内置 jsQR（MIT，见文件内 vendor 段）。
 * 只做本地解码，不上传、不存储。
 * 内置 jsQR（MIT License）
 * Copyright (c) 2016 Cosmo Wolfe
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * ── 调用方式（最快 3 行）────────────────────────────────────────
 * <script src="private-key-qr.js"></script>
 * const r = await PrivateKeyQr.openCamera({ deriveAddress: k => new ethers.Wallet(k).address });
 * if (r.ok) input.value = r.privateKey;
 * 相册：const a = await PrivateKeyQr.openAlbum({ deriveAddress });
 * 返回：{ ok, privateKey, address, kind, source }；取消 { ok:false, reason:'cancelled' }
 * 详细参数与错误码见同包 README.md。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof define === 'function' && define.amd) define([], factory);
  else root.PrivateKeyQr = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ── 内置 jsQR（MIT）────────────────────────────────────────────
     用局部 root 包住，避免污染全局 jsQR；同时遮蔽 module/exports/define，
     让 vendor 的 UMD 走 root["jsQR"] = factory() 分支。 */
  var __pkqrRoot = {};
  (function (module, exports, define, self) {
/*__JSQR_SOURCE__*/
  }).call(__pkqrRoot, undefined, undefined, undefined, __pkqrRoot);
  var jsQR = __pkqrRoot.jsQR;
  if (typeof jsQR !== 'function') throw new Error('PrivateKeyQr: jsQR 未能加载');

  var VERSION = '1.0.0';
  var STYLE_ID = 'pkqr-style';
  var active = null;

  var TEXT = {
    title: '扫码导入私钥',
    hint: '对准二维码，自动识别',
    close: '关闭',
    tip: '私钥只在浏览器内解码，不上传、不保存',
    album: '从相册选图',
    opening: '正在打开相机…',
    scanning: '对准二维码，自动识别',
    albumOpen: '正在打开相册…',
    albumDecode: '正在解码图片…',
    busy: '已有扫码窗口打开，请先关闭。',
    insecure: '当前地址不是 HTTPS，浏览器不允许网页打开相机。请改用相册选图。',
    unsupported: '当前浏览器不支持网页相机。请改用相册选图。',
    permission: '相机权限被拒绝。请在浏览器设置里允许相机，或改用相册选图。',
    noCamera: '没有找到可用摄像头。',
    cameraBusy: '摄像头被其它应用占用，关掉其它相机应用后重试。',
    cameraFail: '相机打开失败',
    decode: '这张图里没识别到二维码。请确认截图完整、二维码没有模糊或被裁掉。',
    imageFail: '图片打不开，换一张 PNG / JPG 截图试试。',
    cancelled: '已取消'
  };

  var CSS = [
    'html.pkqr-lock,html.pkqr-lock body{overflow:hidden!important}',
    '.pkqr-overlay{position:fixed;inset:0;z-index:2147483000;background:#000;overflow:hidden;',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;',
      '-webkit-tap-highlight-color:transparent}',
    '.pkqr-video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#000}',
    '.pkqr-frame{position:absolute;left:9%;right:9%;top:24%;bottom:24%;border:2px solid #7ef0b2;border-radius:20px;',
      'box-shadow:0 0 0 100vmax rgba(0,0,0,.42);pointer-events:none}',
    '.pkqr-frame::after{content:"对准二维码";position:absolute;left:50%;bottom:-34px;transform:translateX(-50%);',
      'color:#d9ffe9;font-size:12px;white-space:nowrap;text-shadow:0 1px 2px #000}',
    '.pkqr-top{position:absolute;top:0;left:0;right:0;padding:calc(env(safe-area-inset-top,0px) + 12px) 14px 30px;',
      'display:flex;align-items:center;justify-content:space-between;gap:12px;',
      'background:linear-gradient(rgba(0,0,0,.65),rgba(0,0,0,0));color:#fff;font-size:13px}',
    '.pkqr-title{font-weight:700;font-size:14px;text-shadow:0 1px 2px #000}',
    '.pkqr-close{border:0;border-radius:999px;padding:10px 14px;background:rgba(255,255,255,.18);',
      'color:#fff;font:inherit;font-size:13px;font-weight:700;backdrop-filter:blur(4px);cursor:pointer}',
    '.pkqr-msg{position:absolute;left:16px;right:16px;bottom:calc(env(safe-area-inset-bottom,0px) + 76px);',
      'color:#ffe9a8;font-size:12px;line-height:1.5;text-align:center;white-space:pre-wrap;text-shadow:0 1px 3px #000}',
    '.pkqr-tip{position:absolute;left:16px;right:16px;bottom:calc(env(safe-area-inset-bottom,0px) + 28px);',
      'color:#d9ffe9;font-size:12px;text-align:center;text-shadow:0 1px 3px #000}',
    '.pkqr-error{position:absolute;left:22px;right:22px;top:50%;transform:translateY(-50%);z-index:5;',
      'max-width:340px;margin:0 auto;background:rgba(20,16,50,.94);border-radius:18px;padding:20px 18px;',
      'color:#fff;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,.45)}',
    '.pkqr-error[hidden]{display:none!important}',
    '.pkqr-error p{margin:0 0 14px;color:#ffe9a8;font-size:13px;line-height:1.65;white-space:pre-wrap;word-break:break-word}',
    '.pkqr-btn{display:block;width:100%;height:44px;border:0;border-radius:12px;font:inherit;font-size:14px;',
      'font-weight:700;cursor:pointer;-webkit-tap-highlight-color:transparent}',
    '.pkqr-btn[hidden]{display:none!important}',
    '.pkqr-btn.primary{background:linear-gradient(135deg,#5b4bff,#b02bff);color:#fff}',
    '.pkqr-btn.ghost{background:rgba(255,255,255,.14);color:#fff;margin-top:8px}',
    '.pkqr-error-mode .pkqr-frame,.pkqr-error-mode .pkqr-tip,.pkqr-error-mode .pkqr-msg{display:none}',
    '@media (min-width:640px){.pkqr-frame{left:18%;right:18%;top:18%;bottom:18%}}'
  ].join('');

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function textFor(options) {
    var t = {};
    for (var k in TEXT) if (Object.prototype.hasOwnProperty.call(TEXT, k)) t[k] = TEXT[k];
    options = options || {};
    var direct = { title: 'title', hint: 'hint', close: 'closeText', tip: 'tip', album: 'albumText' };
    for (var d in direct) {
      if (Object.prototype.hasOwnProperty.call(direct, d) && typeof options[direct[d]] === 'string' && options[direct[d]]) t[d] = options[direct[d]];
    }
    if (options.messages && typeof options.messages === 'object') {
      for (var m in options.messages) if (Object.prototype.hasOwnProperty.call(options.messages, m) && typeof options.messages[m] === 'string') t[m] = options.messages[m];
    }
    return t;
  }

  function fail(reason, message) { return { ok: false, reason: reason, message: message || '' }; }

  function isSecure() {
    if (window.isSecureContext) return true;
    return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  }

  function hasCamera() {
    return !!(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
  }

  function clamp(n, lo, hi) {
    n = Number(n);
    if (!isFinite(n)) n = lo;
    return Math.max(lo, Math.min(hi, n));
  }

  /* ── 解析：二维码文本 → 0x + 64 hex ───────────────────────────── */
  function normHex(v) {
    var t = String(v == null ? '' : v).replace(/\s+/g, '');
    var m = t.match(/^(?:0x)?([0-9a-fA-F]{64})$/);
    return m ? '0x' + m[1].toLowerCase() : null;
  }

  function parsePrivateKey(raw) {
    var s = String(raw == null ? '' : raw).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if (!s) return { error: '内容是空的' };

    var json = null;
    try { json = JSON.parse(s); } catch (e) { /* not JSON */ }
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      if (json.crypto || json.Crypto || json.Ciphertext || json.ciphertext || json.cipher || json.kdf) {
        return { error: '这是 keystore（加密 JSON），不是私钥二维码' };
      }
      var fields = ['privateKey', 'private_key', 'privKey', 'privkey', 'secretKey', 'secret_key', 'secret', 'pk', 'key'];
      for (var i = 0; i < fields.length; i++) {
        var f = fields[i];
        if (typeof json[f] === 'string') {
          var k = normHex(json[f]);
          if (k) return { key: k, kind: 'JSON 字段 ' + f };
        }
      }
      if (json.data && typeof json.data === 'object') {
        for (var j = 0; j < fields.length; j++) {
          var f2 = fields[j];
          if (typeof json.data[f2] === 'string') {
            var k2 = normHex(json.data[f2]);
            if (k2) return { key: k2, kind: 'JSON 字段 data.' + f2 };
          }
        }
      }
      return { error: 'JSON 里没有找到私钥字段' };
    }

    if (/%[0-9A-Fa-f]{2}/.test(s)) {
      try {
        var d = decodeURIComponent(s);
        if (d !== s) return parsePrivateKey(d);
      } catch (e) { /* ignore */ }
    }

    var direct = normHex(s);
    if (direct) return { key: direct, kind: '64 位十六进制' };
    if (/^(0x)?[0-9a-fA-F]{40}$/.test(s)) return { error: '这是钱包地址，不是私钥' };
    if (/^[a-z]+(?:\s+[a-z]+){11,23}$/i.test(s.replace(/\s+/g, ' '))) return { error: '这是助记词，不是私钥' };

    var runs = s.match(/(?:0x)?[0-9a-fA-F]{64}/g);
    if (runs && runs.length === 1) return { key: normHex(runs[0]), kind: '文本内嵌私钥' };
    if (runs && runs.length > 1) return { error: '找到多段 64 位十六进制，无法判断哪个是私钥' };
    return { error: '没识别出私钥（需要 64 位十六进制）' };
  }

  function publicParse(text) {
    var r = parsePrivateKey(text);
    if (r.key) return { ok: true, privateKey: r.key, kind: r.kind };
    return fail('invalid', r.error);
  }

  function maskKey(k) { return k.slice(0, 6) + '…' + k.slice(-4); }

  function deriveAddress(key, options) {
    if (options && typeof options.deriveAddress === 'function') return options.deriveAddress(key);
    var eth = (options && options.ethers) || (typeof window !== 'undefined' ? window.ethers : null);
    if (eth && typeof eth.Wallet === 'function') return new eth.Wallet(key).address;
    return null;
  }

  function finish(session, result) {
    if (session.done) return;
    session.done = true;
    session.scanning = false;
    try { if (session.cleanup) session.cleanup(); } catch (e) { /* ignore */ }
    if (active === session) active = null;
    session.resolve(result);
  }

  function finishWithKey(session, parsed, source, options) {
    var t = textFor(options);
    if (session.ui && session.ui.msg) session.ui.msg.textContent = '识别成功，正在填入…';
    if (typeof options.onStatus === 'function') {
      try { options.onStatus('识别成功，正在填入…'); } catch (e) { /* ignore */ }
    }
    var key = parsed.key;
    var p;
    try { p = Promise.resolve(deriveAddress(key, options)); }
    catch (e) { p = Promise.resolve(null); }
    p.then(function (addr) {
      finish(session, { ok: true, privateKey: key, address: addr || null, kind: parsed.kind, source: source });
    }).catch(function () {
      finish(session, { ok: true, privateKey: key, address: null, kind: parsed.kind, source: source });
    });
  }

  /* ── 相机界面 ─────────────────────────────────────────────────── */
  function createOverlay(options) {
    injectStyle();
    var t = textFor(options);
    var overlay = document.createElement('div');
    overlay.className = 'pkqr-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');

    var video = document.createElement('video');
    video.className = 'pkqr-video';
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('autoplay', '');
    video.muted = true;
    video.autoplay = true;

    var frame = document.createElement('div');
    frame.className = 'pkqr-frame';

    var top = document.createElement('div');
    top.className = 'pkqr-top';
    var title = document.createElement('span');
    title.className = 'pkqr-title';
    title.textContent = t.title;
    var close = document.createElement('button');
    close.className = 'pkqr-close';
    close.type = 'button';
    close.textContent = t.close;
    top.appendChild(title);
    top.appendChild(close);

    var msg = document.createElement('div');
    msg.className = 'pkqr-msg';
    msg.textContent = t.opening;

    var tip = document.createElement('div');
    tip.className = 'pkqr-tip';
    tip.textContent = t.tip;

    var errorBox = document.createElement('div');
    errorBox.className = 'pkqr-error';
    errorBox.hidden = true;
    var errorText = document.createElement('p');
    var albumBtn = document.createElement('button');
    albumBtn.className = 'pkqr-btn primary';
    albumBtn.type = 'button';
    albumBtn.textContent = t.album;
    var errorClose = document.createElement('button');
    errorClose.className = 'pkqr-btn ghost';
    errorClose.type = 'button';
    errorClose.textContent = t.close;
    errorBox.appendChild(errorText);
    errorBox.appendChild(albumBtn);
    errorBox.appendChild(errorClose);

    overlay.appendChild(video);
    overlay.appendChild(frame);
    overlay.appendChild(top);
    overlay.appendChild(msg);
    overlay.appendChild(tip);
    overlay.appendChild(errorBox);
    document.body.appendChild(overlay);
    document.documentElement.classList.add('pkqr-lock');

    return {
      overlay: overlay, video: video, msg: msg, tip: tip,
      close: close, errorBox: errorBox, errorText: errorText,
      albumBtn: albumBtn, errorClose: errorClose
    };
  }

  function stopStream(session) {
    if (session.stream) {
      try { session.stream.getTracks().forEach(function (track) { track.stop(); }); } catch (e) { /* ignore */ }
      session.stream = null;
    }
    if (session.ui && session.ui.video) session.ui.video.srcObject = null;
  }

  function waitForVideo(video) {
    return new Promise(function (resolve) {
      if (video.readyState >= 2) return resolve();
      var done = false;
      function go() {
        if (done) return;
        done = true;
        try { video.removeEventListener('loadedmetadata', go); } catch (e) { /* ignore */ }
        resolve();
      }
      video.addEventListener('loadedmetadata', go);
      setTimeout(go, 1600);
    });
  }

  function scanTick(session, options) {
    if (!session.scanning || session.done) return;
    session.timer = setTimeout(function () {
      if (!session.scanning || session.done) return;
      var video = session.ui.video;
      if (video.readyState >= 2 && video.videoWidth) {
        var w = clamp(options.frameWidth || 720, 480, 1280);
        var h = Math.max(1, Math.round(video.videoHeight / video.videoWidth * w));
        var canvas = session.canvas || (session.canvas = document.createElement('canvas'));
        canvas.width = w;
        canvas.height = h;
        var ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, w, h);
          var image = ctx.getImageData(0, 0, w, h);
          var code = jsQR(image.data, w, h, { inversionAttempts: 'attemptBoth' });
          if (code && code.data) {
            var parsed = parsePrivateKey(code.data);
            if (parsed.key) {
              session.scanning = false;
              stopStream(session);
              finishWithKey(session, parsed, 'camera', options);
              return;
            }
            if (code.data !== session.lastWrong) {
              session.lastWrong = code.data;
              session.ui.msg.textContent = parsed.error + ' · 继续对准私钥二维码';
            }
          }
        }
      }
      scanTick(session, options);
    }, clamp(options.scanInterval || 120, 80, 500));
  }

  function showCameraError(session, err, options) {
    if (session.done) return;
    session.scanning = false;
    stopStream(session);
    var t = textFor(options);
    var name = (err && err.name) || '';
    var reason = 'camera';
    var message = t.cameraFail + (err && err.message ? ('：' + err.message) : '');
    if (name === 'NotAllowedError' || name === 'SecurityError') { reason = 'permission'; message = t.permission; }
    else if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') { reason = 'no-camera'; message = t.noCamera; }
    else if (name === 'NotReadableError' || name === 'TrackStartError') { reason = 'camera-busy'; message = t.cameraBusy; }
    session.errorReason = reason;
    session.errorMessage = message;
    session.ui.overlay.classList.add('pkqr-error-mode');
    session.ui.errorBox.hidden = false;
    session.ui.errorText.textContent = message;
    session.ui.albumBtn.hidden = options.albumFallback === false;
    session.ui.msg.textContent = '';
    session.ui.tip.textContent = '';
  }

  function startCamera(session, options) {
    var t = textFor(options);
    session.ui.msg.textContent = t.opening;
    if (typeof options.onStatus === 'function') {
      try { options.onStatus(t.opening); } catch (e) { /* ignore */ }
    }
    var constraints = {
      audio: false,
      video: {
        facingMode: { ideal: options.facingMode || 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      }
    };
    var p;
    try { p = navigator.mediaDevices.getUserMedia(constraints); }
    catch (e) { showCameraError(session, e, options); return; }
    p.then(function (stream) {
      if (session.done) {
        try { stream.getTracks().forEach(function (track) { track.stop(); }); } catch (e) { /* ignore */ }
        return null;
      }
      session.stream = stream;
      session.ui.video.srcObject = stream;
      var play = session.ui.video.play();
      if (play && play.catch) play.catch(function () { /* iOS 会拒绝未muted的自动播放，我们已 muted */ });
      return waitForVideo(session.ui.video);
    }).then(function () {
      if (session.done) return;
      if (!session.ui.video.videoWidth) {
        showCameraError(session, { name: 'Error', message: '画面未就绪' }, options);
        return;
      }
      session.scanning = true;
      session.ui.msg.textContent = t.scanning;
      if (typeof options.onStatus === 'function') {
        try { options.onStatus(t.scanning); } catch (e) { /* ignore */ }
      }
      scanTick(session, options);
    }).catch(function (err) {
      showCameraError(session, err, options);
    });
  }

  function switchToAlbum(session, options) {
    if (session.done) return;
    session.done = true;
    session.scanning = false;
    try { if (session.cleanup) session.cleanup(); } catch (e) { /* ignore */ }
    if (active === session) active = null;
    openAlbum(options).then(session.resolve);
  }

  function openCamera(options) {
    options = options || {};
    var t = textFor(options);
    if (active) return Promise.resolve(fail('busy', t.busy));
    if (!isSecure()) return Promise.resolve(fail('insecure', t.insecure));
    if (!hasCamera()) return Promise.resolve(fail('unsupported', t.unsupported));
    return new Promise(function (resolve) {
      var ui = createOverlay(options);
      var session = {
        type: 'camera', resolve: resolve, options: options, ui: ui,
        done: false, scanning: false, stream: null, timer: null,
        canvas: null, lastWrong: '', errorReason: '', errorMessage: ''
      };
      session.cleanup = function () {
        if (session.timer) { clearTimeout(session.timer); session.timer = null; }
        stopStream(session);
        if (session.onPageHide) window.removeEventListener('pagehide', session.onPageHide);
        if (ui.overlay && ui.overlay.parentNode) ui.overlay.parentNode.removeChild(ui.overlay);
        document.documentElement.classList.remove('pkqr-lock');
      };
      session.onPageHide = function () {
        finish(session, fail('cancelled', t.cancelled));
      };
      window.addEventListener('pagehide', session.onPageHide);
      ui.close.addEventListener('click', function () {
        if (session.errorReason) finish(session, fail(session.errorReason, session.errorMessage));
        else finish(session, fail('cancelled', t.cancelled));
      });
      ui.errorClose.addEventListener('click', function () {
        finish(session, fail(session.errorReason || 'cancelled', session.errorMessage || t.cancelled));
      });
      ui.albumBtn.addEventListener('click', function () { switchToAlbum(session, options); });
      active = session;
      startCamera(session, options);
    });
  }

  /* ── 相册 ─────────────────────────────────────────────────────── */
  function decodeImage(img) {
    var max = 1400;
    var scale = Math.min(1, max / Math.max(img.width, img.height));
    function attempt(s) {
      var w = Math.max(1, Math.round(img.width * s));
      var h = Math.max(1, Math.round(img.height * s));
      var canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      var ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, w, h);
      var d = ctx.getImageData(0, 0, w, h);
      return jsQR(d.data, w, h, { inversionAttempts: 'attemptBoth' });
    }
    var code = attempt(scale);
    if (!code && scale < 1) code = attempt(1);
    return code;
  }

  function decodeFile(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var settled = false;
      function ok(code) {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        resolve(code);
      }
      function bad(err) {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        reject(err || new Error('decode failed'));
      }
      function withImage() {
        var img = new Image();
        img.onload = function () {
          var code = null;
          try { code = decodeImage(img); } catch (e) { bad(e); return; }
          ok(code);
        };
        img.onerror = function () { bad(new Error('image load failed')); };
        img.src = url;
      }
      if (window.createImageBitmap) {
        createImageBitmap(file).then(function (bmp) {
          var code = null;
          try { code = decodeImage(bmp); }
          catch (e) { if (bmp.close) bmp.close(); bad(e); return; }
          if (bmp.close) bmp.close();
          ok(code);
        }).catch(withImage);
      } else {
        withImage();
      }
    });
  }

  function openAlbum(options) {
    options = options || {};
    var t = textFor(options);
    if (active) return Promise.resolve(fail('busy', t.busy));
    return new Promise(function (resolve) {
      var session = { type: 'album', resolve: resolve, options: options, done: false, cleanup: null };
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
      document.body.appendChild(input);
      var settled = false;
      var focusTimer = null;
      var cancelTimer = null;
      var focusHandler = null;
      var cancelHandler = null;
      function cleanup() {
        if (focusTimer) { clearTimeout(focusTimer); focusTimer = null; }
        if (cancelTimer) { clearTimeout(cancelTimer); cancelTimer = null; }
        if (focusHandler) { window.removeEventListener('focus', focusHandler); focusHandler = null; }
        if (cancelHandler) { input.removeEventListener('cancel', cancelHandler); cancelHandler = null; }
        if (input.parentNode) input.parentNode.removeChild(input);
      }
      session.cleanup = cleanup;
      function done(result) {
        if (settled) return;
        settled = true;
        cleanup();
        if (active === session) active = null;
        resolve(result);
      }
      function decodeAndDone(file) {
        if (typeof options.onStatus === 'function') {
          try { options.onStatus(t.albumDecode); } catch (e) { /* ignore */ }
        }
        decodeFile(file).then(function (code) {
          if (!code) { done(fail('decode', t.decode)); return; }
          var parsed = parsePrivateKey(code.data);
          if (!parsed.key) { done(fail('invalid', parsed.error)); return; }
          finishWithKey(session, parsed, 'album', options);
        }).catch(function () {
          done(fail('decode', t.imageFail));
        });
      }
      input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        if (!file) { done(fail('cancelled', t.cancelled)); return; }
        cleanup();
        decodeAndDone(file);
      });
      cancelHandler = function () { done(fail('cancelled', t.cancelled)); };
      input.addEventListener('cancel', cancelHandler);
      // 桌面/部分浏览器：文件选择器关闭后 window 会重新获得焦点
      focusHandler = function () {
        focusTimer = setTimeout(function () {
          if (!input.files || !input.files.length) done(fail('cancelled', t.cancelled));
        }, 800);
      };
      window.addEventListener('focus', focusHandler);
      // 极端情况下防止 active 永远占住
      cancelTimer = setTimeout(function () { done(fail('cancelled', t.cancelled)); }, 180000);
      active = session;
      if (typeof options.onStatus === 'function') {
        try { options.onStatus(t.albumOpen); } catch (e) { /* ignore */ }
      }
      try { input.click(); }
      catch (e) { done(fail('unsupported', '浏览器不允许打开相册。')); }
    });
  }

  function close() {
    var session = active;
    if (!session) return false;
    if (session.type === 'camera') {
      var t = textFor(session.options);
      finish(session, fail(session.errorReason || 'cancelled', session.errorMessage || t.cancelled));
    } else {
      finish(session, fail('cancelled', textFor(session.options).cancelled));
    }
    return true;
  }

  return {
    version: VERSION,
    openCamera: openCamera,
    openAlbum: openAlbum,
    parse: publicParse,
    close: close,
    maskKey: maskKey
  };
});
