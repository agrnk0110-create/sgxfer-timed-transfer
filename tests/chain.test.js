/* 真实链交互冒烟：读 RPC + 本地签名（不发交易） */
const path = require('path');
global.window = global;
global.ethers = require(path.join(__dirname, '..', 'vendor', 'ethers.umd.min.js'));
require(path.join(__dirname, '..', 'js', 'chain.js'));

const C = global.Chain;
const { ethers } = global;

(async () => {
  let pass = 0, fail = 0;
  const ok = (name, cond, extra) => {
    if (cond) { pass++; console.log('ok   ' + name + (extra ? '  ' + extra : '')); }
    else { fail++; console.log('FAIL ' + name + (extra ? '  ' + extra : '')); }
  };

  const clock = await C.getClock();
  ok('getClock', Number.isFinite(clock.ts) && clock.ts > 1e9, 'ts=' + clock.ts + ' block=' + clock.block);

  const w = ethers.Wallet.createRandom();
  const to = ethers.Wallet.createRandom().address;
  const bal = await C.getBalance(w.address);
  ok('getBalance', typeof bal === 'bigint' && bal >= 0n, bal.toString());
  const nonce = await C.getNonce(w.address, 'pending');
  ok('getNonce', Number.isInteger(nonce) && nonce >= 0, 'nonce=' + nonce);
  const gp = await C.getGasPrice();
  ok('getGasPrice', typeof gp === 'bigint' && gp > 0n, gp.toString());

  const signed = await C.signTransfer({
    privateKey: w.privateKey, to, valueWei: '10000000000000000', nonce,
    gasLimit: 21000, gasPriceWei: '12000000000',
  });
  const tx = ethers.Transaction.from(signed.raw);
  ok('sign raw parses', !!tx.hash && tx.type === 0, 'type=' + tx.type);
  ok('sign chainId 6714', tx.chainId === 6714n, 'chainId=' + tx.chainId);
  ok('sign to', tx.to.toLowerCase() === to.toLowerCase());
  ok('sign value', tx.value === 10000000000000000n);
  ok('sign nonce', tx.nonce === nonce);
  ok('sign gasPrice', tx.gasPrice === 12000000000n);
  ok('sign hash', signed.hash === tx.hash);
  ok('sign from', signed.from.toLowerCase() === w.address.toLowerCase());
  ok('tx.from matches wallet', tx.from.toLowerCase() === w.address.toLowerCase(), tx.from);

  const chk = C.toChecksum(to.toLowerCase());
  ok('toChecksum', ethers.getAddress(chk) === chk);
  ok('isAddress', C.isAddress(to) === true && C.isAddress('0x123') === false);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); process.exit(1); });
