# 私钥二维码扫码导入 · 执行方案

> 状态：可行性已验证，待确认后实施
> 日期：2026-12-10
> 关联：`qr-live-plan.html`（优化报告）、`probe/qr-live-scan.html`（全屏扫码实测页）、`qr-import-plan.html`（旧报告）、`probe/qr-import-test.html`（降级实测页）

> **方案更新（2026-12-10）**：主路径改为「一次点击 → 全屏相机 → 自动识别 → 直接回填」，
> 用 `getUserMedia` + jsQR 抽帧，不再要求用户拍照后点「使用照片」。
> 原因：系统相机 App 的扫码识别结果不会回传给网页，`<input capture>` 只能拿到照片，步骤多。
> 下文第 2 节的系统相机 `capture` 方案保留为 **HTTP / 权限失败时的降级入口**；
> 全屏方案见第 10 节。

## 1. 需求

TP 钱包支持把私钥以二维码展示。页面上所有输入私钥的地方，在输入框后面加「扫码」：
直接调用系统相机识别二维码，把私钥填入输入框，不在网页里显示取景框。

现状：整站只有 `index.html:158` 的 `<textarea id="pk">` 一处私钥输入（钱包弹层），
批量页复用同一份钱包列表，没有第二处输入框。改造点集中在这一个弹层。

## 2. 降级路径：系统相机拍照（HTTP / 权限失败时）

用标准的文件选择入口，带 `capture` 属性：

```html
<!-- 用 label 绑隐藏 input：点 label 就是用户手势，iOS / Android 都不需要 JS .click() -->
<label class="btn" for="qrCam">调用系统相机</label>
<input type="file" id="qrCam" accept="image/*" capture="environment" hidden>

<label class="btn ghost" for="qrAlbum">从相册选图</label>
<input type="file" id="qrAlbum" accept="image/*" hidden>
```

```js
qrCam.onchange   = (e) => handleFile(e.target.files[0], '系统相机');
qrAlbum.onchange = (e) => handleFile(e.target.files[0], '相册');
```

用 `<label for>` 而不是 `button.onclick = () => input.click()`：label 激活 input 是浏览器原生行为，
在 iOS Safari 上更稳；如果产品 UI 必须用 `<button>`，在 click 里同步调 `input.click()` 也可以。

浏览器行为：

- iOS Safari / Android Chrome：`capture="environment"` 直接打开系统相机，拍完回到本页，
  把照片作为临时文件交给页面；页面里没有 video 取景框，也不请求 `getUserMedia`。
- 桌面浏览器：忽略 `capture`，退化成文件选择器，正好用于调试。
- 个别内置浏览器（微信 / TP DApp / 部分 WebView）可能忽略 `capture`，只弹文件选择；
  仍可拍照或选图，功能不丢。
- **HTTP 地址也能用**：file input 不受 secure context 限制，相机由系统 App 处理；
  这与 `getUserMedia` 不同（后者必须 HTTPS）。
- 页面不触发相机权限弹窗；首次使用时由系统相机弹一次权限，允许即可。

代价：拍的是静态照片，不是实时扫；一张码拍一张。对单个私钥二维码足够。

## 3. 已验证结论

| 项目 | 结果 |
| --- | --- |
| jsQR 解码成功率（11 种场景） | 11/11 |
| 750×1334 整张截图解码 | 56ms |
| 640px 相机帧解码（参考） | 9–82ms |
| 系统相机 `capture` 入口 | iOS / Android 支持；无需 HTTPS |
| 网页实时取景 `getUserMedia` | 仅 HTTPS；本方案不使用 |
| iOS Safari `BarcodeDetector` | 不支持，jsQR 兜底 |

探针：
- `probe/qr-import-probe.html`：自动生成 raw / 0x / JSON 二维码，模拟截图、模糊、旋转、低亮度、噪声，统计解码。
- `probe/qr-import-test.html`：手机实测页，系统相机 + 相册 + 解析 + 打码 + 派生地址；
  `?qr=1` 自动展开公开测试私钥二维码，方便电脑屏幕给手机拍。

TP 私钥二维码的内容格式尚缺一张真机截图：按官方说明大概率是裸 64 位十六进制；
keystore 导出的二维码是加密 JSON（需要密码），不是私钥。解析器先兼容四种格式，拿到截图再校准。

## 4. 交互设计

钱包弹层输入框下新增一行：

```
[ 调用系统相机 ]  [ 从相册选图 ]
私钥 0x…（默认只在本页内存使用）
提示：TP 与本页在同一部手机？打开 TP 私钥二维码 → 截图 → 点「从相册选图」
```

流程：

1. 点「调用系统相机」→ 系统相机打开（页面里没有取景框）。
2. 拍二维码 → 系统确认 → 自动回到本页。
3. `createImageBitmap(file)`（失败用 `new Image()` + object URL）→ canvas 缩放（长边上限 2000）
   → jsQR 解码；失败再按原图重试一次。
4. 解析成功后：
   - 打码显示识别到的私钥（`0x1234…abcd`）；
   - 用 `ethers.Wallet` 派生地址显示，供用户与 TP 地址核对；
   - 写入 `#pk`，触发 `input` 事件，**不自动调用 addWallet**；
   - 用户核对后按原流程点「添加」。
5. 失败：按类型提示（keystore / 助记词 / 地址 / 非私钥），不写入输入框。
6. 同一套 `handleFile` 同时服务相册；没有视频流，不需要 stop track。

## 5. 解析规则

```
normalize(raw):
  - 去空白、零宽字符、首尾引号
  - 尝试 decodeURIComponent
  - 若 JSON：
      取 privateKey/private_key/privKey/privkey/secretKey/secret_key/secret/pk/key，
      以及 data.* 下的同名字段
      含 crypto / Crypto / ciphertext / Ciphertext / cipher / kdf → 判为 keystore
  - 若 12–24 个英文单词 → 判为助记词
  - 若 40 位 hex → 判为地址
  - 若 64 位 hex（可带 0x，大小写不限）→ 私钥，统一 0x + 小写
  - 文本里恰好出现一段 64 hex → 提取；出现多段 → 拒绝
  - 其它 → 拒绝
```

错误文案（直接给用户看）：

- 「这是 keystore（加密 JSON），不是私钥二维码」
- 「这是助记词，不是私钥」
- 「这是钱包地址，不是私钥」
- 「没识别出私钥（需要 64 位十六进制）」

## 6. 改动清单

| 文件 | 改动 |
| --- | --- |
| `js/qrscan.js`（新增） | 两个 file input、图片解码、解析、预览，约 150 行 |
| `index.html` | `#walletSheet` 内加 `.keytools` 两个按钮 + 两个隐藏 input + 预览卡片；引入 `vendor/jsQR.js`、`js/qrscan.js`；版本号 +1 |
| `style.css` | 按钮、预览卡片，约 40 行（无 video 浮层） |
| `js/app.js` | 绑定扫码结果：`normalizeKey` → 填入 `#pk` → 触发 `input`；不自动 `addWallet` |
| `tests/qr.test.js`（新增） | 解析器 8 个用例：raw / 0x / JSON / 大写 / keystore / 助记词 / 地址 / 63 位 |
| `README.md` | 补一段使用说明 |
| `.deploy/` | 若发布仍走该目录，同步改动 |

不动：`js/core.js`、`js/chain.js`、`js/relay.js`、`js/store.js`、`js/batch.js`。
`normalizeKey` / `addWallet` 逻辑零改动。

## 7. 验收标准

1. 手机 HTTPS 或 HTTP 页面：点「调用系统相机」直接进入系统相机，拍另一屏上的二维码，
   回到页面后填入 `#pk`，派生地址与 TP 地址一致。
2. 同一部手机：TP 私钥二维码截图 → 「从相册选图」→ 解码填入。
3. 粘贴私钥的原有路径不受影响；输入框手动编辑照旧。
4. keystore / 助记词 / 地址二维码被拒绝，且有明确文案。
5. 私钥不出现在网络请求、localStorage、sessionStorage、console。
6. 拍照取消、返回、解码失败都有明确状态，不把页面卡死。

## 8. 排期

- P1（0.5 天）：解析器 + 相册 + 输入框按钮（同机主路径）。
- P2（0.5 天）：系统相机 capture 入口 + iOS / Android 实拍 + 失败文案。
- P3（0.5 天）：真机测试（要一张 TP 真截图校准）、发布、README。

## 9. 待确认

1. TP 私钥二维码的真机截图（用于确认内容格式）。
2. 是否也支持「keystore 二维码 + 密码」导入（当前只做私钥，keystore 明确拒绝）。
3. 系统相机入口是否保留「网页实时取景」作为备用（建议不保留，减少权限与浮层复杂度）。


## 10. 优化版：全屏自动识别（当前主路径）

### 10.1 为什么换

系统相机 App 自己识别二维码后，不会通过网页接口把内容交回来；网页从 `<input capture>` 拿到的只有照片，
所以必须「拍一张 → 点使用照片」。要「对准即识别、识别即回填」，只能网页自己开摄像头流：

```js
const stream = await navigator.mediaDevices.getUserMedia({
  audio: false,
  video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
});
video.srcObject = stream;
await video.play();
// 每 120ms 抽 720px 一帧 → jsQR → 命中即 stop tracks、关浮层、写 #pk
```

取景是 `position:fixed;inset:0` 的全屏 video + 中间扫描框，不是页面里的小 video。
识别成功后自动关闭相机、振动、回填；不自动导入，用户核对派生地址后按原流程点「添加」。

### 10.2 已验证

- 模拟视频（`probe/qr-live-scan.html?mock=1`）：随机私钥自动识别，回填 66 字符，派生地址一致。
- 误扫拦截（`?mock=1&bad=1`）：故意放钱包地址，拒绝回填并继续扫。
- 静态截图解码 11/11，750×1334 56ms；640px 抽帧 9–82ms。
- 线上 HTTPS：`isSecureContext=true`、`navigator.mediaDevices.getUserMedia` 存在。
- iOS Safari 无 `BarcodeDetector`，统一用 jsQR。
- 真实摄像头取景/权限需要在手机上点一次确认；模拟视频只验证识别、回填、拒绝整条链路。

### 10.3 改动清单（替代第 6 节）

| 文件 | 改动 |
| --- | --- |
| `js/qrscan.js`（新增） | 全屏取景 overlay、getUserMedia、720px/120ms 抽帧、jsQR、解析、相册/系统相机降级 |
| `index.html` | `#walletSheet` 输入框后加「扫码」按钮 + 全屏 overlay + 引入 `vendor/jsQR.js`、`js/qrscan.js`；版本号 +1 |
| `style.css` | 全屏取景、扫描框、关闭按钮，约 50 行 |
| `js/app.js` | 识别结果写 `#pk` → 触发 `input`；走原 `normalizeKey` / `addWallet`；不自动导入 |
| `tests/qr.test.js`（新增） | 解析器 8 个用例：raw / 0x / JSON / 大写 / keystore / 助记词 / 地址 / 63 位 |
| `README.md` | 补一段扫码说明 |
| `.deploy/` | 若发布仍走该目录，同步改动 |

不动：`js/core.js`、`js/chain.js`、`js/relay.js`、`js/store.js`、`js/batch.js`。

### 10.4 验收标准（补充）

1. HTTPS 页面点「扫码」→ 全屏取景 → 对准另一屏二维码 → 自动关闭并回填，全程不按快门。
2. 权限拒绝 / 非 HTTPS / 没有摄像头：给明确文案，并可改用相册或系统相机。
3. 同一部手机的 TP 二维码：仍走「截图 → 从相册选图」。
4. keystore / 助记词 / 地址二维码继续拒绝，且有明确文案。
5. 识别成功后相机轨道立即 stop；私钥不进网络请求、localStorage、sessionStorage、console。
6. 识别失败继续扫；关闭取景后页面不残留 video、不锁滚动。

### 10.5 排期（替代第 8 节）

- P1（0.5–1 天）：全屏扫码 + 解析 + 回填。
- P2（0.5 天）：相册 / 系统相机降级 + iOS / Android 真机。
- P3（0.5 天）：真 TP 截图校准、发布、README。

## 11. 已实现：可复用单文件模块（2026-12-10）

- 交付文件：`dist/private-key-qr.js`（UMD，约 277 KB，内置 jsQR；只发这一个文件）。
- API：
  - `PrivateKeyQr.openCamera(options?) -> Promise<Result>`：全屏取景，自动抽帧识别，命中后自动关闭并回填。
  - `PrivateKeyQr.openAlbum(options?) -> Promise<Result>`：从相册/文件选择器选二维码截图。
  - `PrivateKeyQr.parse(text)`、`PrivateKeyQr.close()`、`PrivateKeyQr.version`。
- 成功返回 `{ok:true, privateKey, address, kind, source}`；失败 `{ok:false, reason, message}`，`reason` 包括 `cancelled / permission / insecure / unsupported / no-camera / camera-busy / decode / invalid`。
- `deriveAddress` 可选；不传时自动用 `window.ethers.Wallet` 派生地址。
- 产品接入：`index.html` 增加 `#pkScan` / `#pkAlbum` 两个按钮和模块 script；`js/app.js` 绑定回填 `#pk`，走原 `normalizeKey` / `deriveAddress` / `addWallet` 流程；`style.css` 增加 `.qrrow`。
- 模块测试页 `probe/qr-module-test.html`：解析 8/8、模拟相机识别、误扫地址拒绝、权限拒绝、相册 PNG 解码全部通过。
- 演示页 `dist/private-key-qr.demo.html`；用法见 `dist/private-key-qr.README.md`。
- 限制不变：相机需 HTTPS；同机 TP 用相册；识别后只回填，不自动导入。
