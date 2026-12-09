/* 中继客户端：https://anubis-sg.tail345791.ts.net
 * 浏览器直连，key 只存 localStorage，不上传别处。
 */
(function (root) {
  'use strict';

  const DEF_URL = 'https://anubis-sg.tail345791.ts.net';
  const LS = { url: 'sgxfer.relay.url', key: 'sgxfer.relay.key' };

  function lsGet(k) { try { return window.localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* 隐私模式 */ } }

  function cfg() {
    return {
      url: (lsGet(LS.url) || DEF_URL).replace(/\/+$/, ''),
      key: lsGet(LS.key) || '',
    };
  }
  function enabled() {
    try { const v = localStorage.getItem('sgxfer.relay.on'); return v === null ? true : v === '1'; }
    catch (e) { return true; }
  }
  function setEnabled(on) {
    try { localStorage.setItem('sgxfer.relay.on', on ? '1' : '0'); } catch (e) { /* ignore */ }
  }

  function saveCfg(url, key) {
    lsSet(LS.url, String(url || '').trim() || DEF_URL);
    lsSet(LS.key, String(key || '').trim());
  }

  class RelayError extends Error {
    constructor(message, status) { super(message); this.name = 'RelayError'; this.status = status; }
  }

  async function call(path, opts) {
    const o = opts || {};
    const c = cfg();
    if (!c.key) throw new RelayError('还没填中继 key', 0);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), o.timeout || 16000);
    let res;
    try {
      res = await fetch(c.url + path, {
        method: o.method || 'GET',
        headers: {
          authorization: 'Bearer ' + c.key,
          'content-type': 'application/json',
        },
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        signal: ctrl.signal,
      });
    } catch (e) {
      const aborted = e && e.name === 'AbortError';
      throw new RelayError(aborted ? '中继超时（16 秒）' : '连不上中继：网络或跨域被拦（key 的 origin 白名单要含本页域名）', 0);
    } finally { clearTimeout(timer); }

    let data = null;
    try { data = await res.json(); } catch (e) { /* 非 JSON */ }
    if (!res.ok) {
      let msg = (data && (data.error || data.message)) || ('HTTP ' + res.status);
      if (res.status === 401) msg = '中继 key 不对（401）';
      if (res.status === 403) msg = '中继拒绝浏览器来源（403，域名没进白名单）';
      if (res.status === 409) msg = '这笔已经提交过（409）';
      throw new RelayError(msg, res.status);
    }
    return data || {};
  }

  /** 验证 key：拉一条任务列表即可 */
  async function verify() {
    const d = await call('/v1/tasks?limit=1', { timeout: 9000 });
    return { ok: true, count: Array.isArray(d.tasks) ? d.tasks.length : 0 };
  }

  async function submit(payload) {
    return call('/v1/tasks', { method: 'POST', body: payload });
  }

  async function getTask(taskId) {
    return call('/v1/tasks/' + encodeURIComponent(taskId));
  }

  async function cancel(taskId, refs) {
    return call('/v1/tasks/' + encodeURIComponent(taskId) + '/cancel', { method: 'POST', body: { refs: refs || [] } });
  }

  root.Relay = { defUrl: DEF_URL, cfg, saveCfg, enabled, setEnabled, verify, submit, getTask, cancel, RelayError };
})(window);
