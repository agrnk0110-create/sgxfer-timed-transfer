/* 链交互：ANUBIS（6714）。只读 + 本地签名，私钥不离开浏览器、不上网。 */
(function (root) {
  'use strict';
  const NET = {
    name: 'anubis', chainId: 6714, symbol: 'gasDAI',
    explorer: 'https://browser.anubispace.org',
    rpc: ['https://rpc.anubispace.org', 'https://rpc2.anubispace.org'],
  };

  /** ANUBIS 上的 ERC-20 DAI（18 位） */
  const DAI = '0x83fd06F0846d9D90B3016bF670Efe2E0B11cDe14';
  const TOKEN_GAS = 65000;

  let goodRpc = null;
  let callId = 0;

  function E() {
    if (!root.ethers) throw new Error('ethers 未加载');
    return root.ethers;
  }

  async function rpcOnce(url, method, params, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || 9000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++callId, method, params: params || [] }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      if (j.error) throw new Error(j.error.message || 'RPC error');
      return j.result;
    } finally { clearTimeout(timer); }
  }

  async function rpc(method, params, timeoutMs) {
    const urls = goodRpc ? [goodRpc].concat(NET.rpc.filter((u) => u !== goodRpc)) : NET.rpc.slice();
    let lastErr = null;
    for (const u of urls) {
      try {
        const out = await rpcOnce(u, method, params, timeoutMs);
        goodRpc = u;
        return out;
      } catch (e) { lastErr = e; }
    }
    throw new Error('RPC 连不上：' + (lastErr ? lastErr.message : '未知错误'));
  }

  function toChecksum(addr) {
    try { return E().getAddress(String(addr).trim()); } catch (e) { return null; }
  }

  function isAddress(addr) {
    try { return E().isAddress(String(addr).trim()); } catch (e) { return false; }
  }

  /** 链时钟：最近一个块的 timestamp（秒）。中继也是拿链头时间判断到点。 */
  async function getClock() {
    const blk = await rpc('eth_getBlockByNumber', ['latest', false]);
    const ts = Number.parseInt(blk && blk.timestamp, 16);
    if (!Number.isFinite(ts)) throw new Error('拿不到链上时间');
    return { ts, at: Date.now() };
  }

  async function getBalance(addr) {
    const hex = await rpc('eth_getBalance', [addr, 'latest']);
    return BigInt(hex);
  }

  async function getNonce(addr, tag) {
    const hex = await rpc('eth_getTransactionCount', [addr, tag || 'pending']);
    return Number.parseInt(hex, 16);
  }

  async function getGasPrice() {
    const hex = await rpc('eth_gasPrice', []);
    return BigInt(hex);
  }

  /** 钱包体检：地址、余额、待处理 nonce */
  function pad32(hex) {
    return String(hex || '').replace(/^0x/i, '').padStart(64, '0');
  }

  function tokenTransferData(to, amountWei) {
    return '0xa9059cbb' + pad32(to) + pad32(BigInt(amountWei).toString(16));
  }

  async function tokenBalance(owner) {
    const hex = await rpc('eth_call', [{ to: DAI, data: '0x70a08231' + pad32(owner) }, 'latest']);
    return BigInt(hex || '0x0');
  }

  function normalizeKey(pk) {
    const k = String(pk || '').trim();
    return /^[0-9a-fA-F]{64}$/.test(k) ? '0x' + k : k;
  }

  async function inspect(privateKey) {
    const eth = E();
    let w;
    try { w = new eth.Wallet(normalizeKey(privateKey)); }
    catch (e) { throw new Error('私钥格式不对'); }
    const [balance, nonce, dai] = await Promise.all([
      getBalance(w.address).catch(() => null),
      getNonce(w.address, 'pending').catch(() => null),
      tokenBalance(w.address).catch(() => null),
    ]);
    return { address: w.address, balance, nonce, tokenBalance: dai };
  }

  /** 签一笔 type 0 转账；返回 raw 与 txHash（都是本地算的） */
  async function signTransfer(opts) {
    const eth = E();
    const w = new eth.Wallet(normalizeKey(opts.privateKey));
    const tx = {
      to: eth.getAddress(opts.to),
      value: BigInt(opts.valueWei),
      nonce: Number(opts.nonce),
      gasLimit: Number(opts.gasLimit || 21000),
      gasPrice: BigInt(opts.gasPriceWei),
      chainId: NET.chainId,
      type: 0,
    };
    const raw = await w.signTransaction(tx);
    return { raw, hash: eth.keccak256(raw), from: w.address };
  }

  async function sendRaw(raw) {
    return rpc('eth_sendRawTransaction', [String(raw)]);
  }

  async function getReceipt(txHash) {
    try { return await rpc('eth_getTransactionReceipt', [String(txHash)]); }
    catch (e) { return null; }
  }

  async function waitReceipt(txHash, timeoutMs) {
    const until = Date.now() + (timeoutMs || 60000);
    while (Date.now() < until) {
      const r = await rpc('eth_getTransactionReceipt', [txHash]).catch(() => null);
      if (r) return { receipt: r, status: Number.parseInt(r.status, 16) };
      await new Promise((res) => setTimeout(res, 2500));
    }
    return null;
  }

  function explorerTx(hash) { return NET.explorer + '/tx/' + hash; }
  function explorerAddr(a) { return NET.explorer + '/address/' + a; }

  async function signTokenTransfer(opts) {
    const eth = E();
    const w = new eth.Wallet(normalizeKey(opts.privateKey));
    const tx = {
      to: DAI,
      value: 0n,
      data: tokenTransferData(opts.to, opts.amountWei),
      chainId: NET.chainId,
      nonce: Number(opts.nonce),
      gasLimit: BigInt(opts.gasLimit || TOKEN_GAS),
      gasPrice: BigInt(opts.gasPriceWei),
      type: 0,
    };
    const raw = await w.signTransaction(tx);
    return { raw, hash: eth.keccak256(raw), from: w.address };
  }

  root.Chain = {
    NET, rpc, rpcOnce, getClock, getBalance, getNonce, getGasPrice,
    DAI, TOKEN_GAS, inspect, tokenBalance, tokenTransferData, signTransfer, signTokenTransfer, sendRaw, getReceipt, waitReceipt, toChecksum, isAddress, explorerTx, explorerAddr,
  };
})(window);
