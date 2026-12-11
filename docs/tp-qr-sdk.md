# tp-qr-sdk — TP 冷钱包扫码签名工具包

给其他开发者用的一条链路：**页面给出交易参数 → 生成 TP 冷钱包授权二维码 → 用户用 TP 冷钱包扫码签名 → 页面读回签名结果 → 得到可广播的 rawTransaction**。

关键点：

- **只签名，不广播**。SDK 不碰私钥、不上传数据；raw 由你自己 `eth_sendRawTransaction` 或交给中继/定时任务。
- **单文件**：`dist/tp-qr-sdk.js`，内嵌二维码生成（qrcode-generator）与解码（jsQR），无需 npm/构建。
- **需要 ethers v6** 做本地校验（外部引入，约 400KB，不想引可跳过 `verify`/`sign` 只做 `parseResult`，但不建议）。
- 只支持 TP（TokenPocket）冷钱包/观察钱包这套 `ethereum:signTransaction` 协议；兼容 EIP-1559 交易不保证（协议只验 type 0）。

CDN：`https://taws.pages.dev/dist/tp-qr-sdk.js`

## 3 步接入

```html
<script src="https://cdn.jsdelivr.net/npm/ethers@6/dist/ethers.umd.min.js"></script>
<script src="https://taws.pages.dev/dist/tp-qr-sdk.js"></script>
```

```js
// 1) 构造交易（数值单位都是 wei；from 是冷钱包地址，to 是收款地址或合约）
var tx = {
  chainId: 6714,                 // 默认 ANUBIS；其他链先 TPQRSDK.config({chainId})
  from: '0x2D9c…Dc23',
  to:   '0x83fd…De14',           // 原生币转账：收款地址
  valueWei: 10000000000000000n,  // 0.01
  nonce: 0,
  gasLimit: 21000,
  gasPriceWei: 12000000000,      // 12 Gwei
};

// 2) 弹层：显示授权二维码，等用户用 TP 冷钱包扫码并读回结果
TPQRSDK.sign(tx, { title: '用 TP 冷钱包签名' }).then(function (r) {
  console.log(r.raw);    // 0x… 原始签名单
  console.log(r.hash);   // 本地算出的 tx hash
  // 3) 自己决定怎么发（示例：直接给节点/中继）
  // rpc('eth_sendRawTransaction', [r.raw])
}).catch(function (e) {
  if (e && e.cancelled) return;  // 用户点了关闭
  console.error(e.message);
});
```

代币转账（ERC-20，如 DAI）——`to` 填**代币合约**，金额放在 `data`：

```js
var recipient = '0x00…';
var amountWei = 10000000000000000n; // 0.01 * 10^18
var ERC20 = '0x83fd…De14';
TPQRSDK.sign({
  chainId: 6714,
  from: coldAddr,
  to: ERC20,
  valueWei: 0n,
  nonce: 3,
  gasLimit: 65000,
  gasPriceWei: 12000000000,
  data: '0xa9059cbb'
    + recipient.slice(2).padStart(64, '0')
    + amountWei.toString(16).padStart(64, '0'),
  meta: { token: 'DAI', recipient: recipient, amountWei: amountWei }, // 仅用于弹层摘要展示
});
```

## API

| 名称 | 说明 |
| --- | --- |
| `TPQRSDK.version` | 版本号 |
| `TPQRSDK.config({chainId, protocol, network})` | 全局配置，默认 chainId=6714 / TokenPocket / ethereum |
| `TPQRSDK.buildRequestURI(tx)` | 只生成 `ethereum:signTransaction-version=1.0&…&data=<JSON>` 授权码（不弹层） |
| `TPQRSDK.parseResult(text)` | 从结果码/JSON/raw 里提取 rawTransaction，不校验 |
| `TPQRSDK.verify(raw, expect)` | ethers 本地解析并校验 chainId/from/to/nonce/value/data/gasPrice；返回 `{ok, problems, hash, tx}` |
| `TPQRSDK.sign(tx, opts)` | 完整弹层链路，返回 `Promise<result>` |
| `TPQRSDK.close()` | 关闭当前弹层（等价于用户点 ✕，Promise 以 `{cancelled:true}` reject） |

`tx` 字段（`valueWei`/`gasPriceWei` 都收 BigInt / 数字 / 十进制字符串 / 0x 字符串）：

```
chainId, from, to, valueWei, nonce, gasLimit, gasPriceWei, data(可选), type(可选,默认'0x0'), meta(可选)
```

`sign` 返回：`{ raw, hash, from, to, nonce, gasPriceWei, valueWei, data }`。

`opts`：`{ title, intro }`，自定义弹层标题与说明文案。

## 用户侧流程（弹层里写好了，这里是解释）

1. TP 冷钱包 App 首页「扫码」扫请求码（**不是普通扫一扫**）。
2. 冷钱包显示交易详情，核对后确认（本地签名）。
3. 冷钱包生成**动态结果码**（多帧分片二维码）。
4. 回到网页，用「上传录屏 / 打开摄像头 / 粘贴文本」读回；SDK 自动拼片、crc32 校验、解析并校验 raw。

## 安全与边界

- **必须校验**：`sign` 内部已调用 `verify`，校验失败不会 resolve。自己拼链路时也必须 `verify`。
- SDK 不广播；广播时机、nonce 管理、重试都由调用方负责。
- 冷钱包对 `data` 字段的支持取决于机型/版本：SDK 会强制校验 `data` 一致，不一致直接报「data 不一致」。上线前务必先用小额代币转一笔验证。
- 摄像头需要 HTTPS 或 localhost；HTTP 局域网下只能用「上传录屏 / 粘贴」。
- 结果码是多帧动画，录屏需要覆盖完整一轮（一般 4 帧，约 1-2 秒）。
- 请求码是静态二维码；**TokenPocket 官方要求冷钱包场景用动态二维码**（观察钱包生成），静态码在冷钱包首页扫码入口可能无反应——这也是它被设计成「传字符串/图片」而不是依赖官方 App 的原因。
- 本协议只签 `type 0`（legacy）交易；EIP-1559 请先转成 legacy 参数。

## 常见报错

| 现象 | 原因 |
| --- | --- |
| `unknown account` | 用错入口（DApp 浏览器/普通扫一扫）或 provider 不支持只签 |
| 扫描后无反应 | 冷钱包链列表没加该链；或静态码入口不对 |
| `data 不一致…` | 冷钱包没把 data 放进签名；检查机型/版本 |
| crc32 不匹配 | 分片没录全/有遮挡，重录完整动画 |
| 弹层里二维码不显示 | 页面没加载成功 `tp-qr-sdk.js` 或 qrcode 内嵌部分损坏 |

## 构建（改源码时）

```bash
./tp-qr-sdk/build.sh   # vendor/qrcode-generator.js + vendor/jsQR.js + tp-qr-sdk/src/tp-qr-sdk.src.js → dist/tp-qr-sdk.js
```

MIT License。qrcode-generator © Kazuhiko Arase（MIT），jsQR © cozmo（Apache-2.0）。
