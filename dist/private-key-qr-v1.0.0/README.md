# private-key-qr

私钥二维码扫码的单文件模块：**全屏相机自动识别** + **从相册选图**，内置 jsQR，无外部依赖，不上传、不存储。

- 文件：`private-key-qr.js`（UMD，约 277 KB（284,503 字节），jsQR 已打包在里面）
- 版本：1.0.0
- 适用：任意网页（原生 JS、Vue、React、Electron 渲染进程等）
- 许可：封装代码 MIT；内置 jsQR 为 MIT

> 只发 `private-key-qr.js` 一个文件即可。`demo.html` 和本说明是可选附件。

## 这个包有什么

- `private-key-qr.js`：核心，单文件、无外部依赖，发给开发只发它也能用。
- `demo.html`：双击/本地起服务即可打开的演示页。
- `README.md`：本说明（接口、参数、返回值、错误码、限制）。


## 快速接入

```html
<script src="private-key-qr.js"></script>
<script>
  async function scanPrivateKey() {
    const r = await PrivateKeyQr.openCamera({
      // 可选：不传则自动用 window.ethers 派生地址
      deriveAddress: (key) => new ethers.Wallet(key).address
    });
    if (r.ok) {
      input.value = r.privateKey;   // 0x + 64 hex
      console.log(r.address);       // 可能为 null（没接 ethers 时）
    } else if (r.reason !== 'cancelled') {
      alert(r.message);
    }
  }
</script>
```

相册入口：

```js
const r = await PrivateKeyQr.openAlbum({ deriveAddress });
```

## API

### `PrivateKeyQr.openCamera(options?) -> Promise<Result>`

打开全屏相机，自动抽帧识别。识别到私钥后**自动关闭相机**并 resolve，不需要按快门、不需要点“使用照片”。

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `deriveAddress` | 自动用 `window.ethers` | `(key) => address`，用于预览派生地址；返回 Promise 也可以 |
| `facingMode` | `'environment'` | 后置摄像头；自拍场景可传 `'user'` |
| `frameWidth` | `720` | 抽帧宽度，范围 480–1280；越大越准、越耗电 |
| `scanInterval` | `120` | 抽帧间隔 ms，范围 80–500 |
| `albumFallback` | `true` | 相机失败时，错误卡片里是否显示“从相册选图” |
| `title` / `hint` / `closeText` / `tip` / `albumText` | 中文默认 | 界面文案 |
| `messages` | — | 覆盖错误文案，如 `{ permission: '请允许相机' }` |
| `onStatus` | — | `(text) => void`，拿到“正在打开相机…”等状态，可用于埋点 |

### `PrivateKeyQr.openAlbum(options?) -> Promise<Result>`

打开系统相册/文件选择器，选一张二维码截图，本地解码。参数同上（`facingMode`、`frameWidth`、`scanInterval` 对相册无效）。

### `PrivateKeyQr.parse(text) -> Result`

不弹界面，只解析文本。支持：

- 裸 64 位十六进制
- `0x` + 64 位
- JSON 里的 `privateKey` / `private_key` / `privKey` / `secretKey` / `secret` / `pk` / `key`，也支持嵌套在 `data` 下
- 大小写混合、前后空白、零宽字符、URL 编码
- 文本中只内嵌一段 64 位十六进制（会提取）

明确拒绝：keystore 加密 JSON、助记词、钱包地址、长度不对、多段私钥。

### `PrivateKeyQr.close() -> boolean`

关闭当前相机/相册；返回是否真的有活动会话。关闭后 Promise resolve `{ok:false, reason:'cancelled'}`。

### 其他

- `PrivateKeyQr.version`：`'1.0.0'`
- `PrivateKeyQr.maskKey(key)`：`0x1234…abcd`，只用于显示

## 返回值

成功：

```js
{
  ok: true,
  privateKey: '0x…',        // 已归一化为 0x + 64 位小写
  address: '0x…' | null,    // 派生失败或没接 ethers 时为 null
  kind: '64 位十六进制',     // 解析来源，仅用于调试
  source: 'camera' | 'album'
}
```

失败：

```js
{ ok: false, reason: 'permission', message: '相机权限被拒绝…' }
```

| reason | 含义 |
| --- | --- |
| `cancelled` | 用户关闭/取消；宿主通常静默忽略 |
| `busy` | 已有扫码窗口打开 |
| `insecure` | 非 HTTPS（localhost 除外），浏览器不允许开相机 |
| `unsupported` | 浏览器没有 `getUserMedia` |
| `permission` | 相机权限被拒绝 |
| `no-camera` | 没有可用摄像头 |
| `camera-busy` | 摄像头被其它应用占用 |
| `camera` | 其它相机打开失败 |
| `decode` | 图片里没识别到二维码 |
| `invalid` | 识别到二维码，但不是私钥 |

## 必须知道的限制

1. **相机必须 HTTPS**（`localhost` / `127.0.0.1` 除外）。局域网 `http://192.168.x.x` 打不开相机，请用相册入口。
2. **同一台手机上的 TP 私钥二维码，手机相机拍不到自己的屏幕**。这是物理限制，不是代码问题；同机请用“从相册选图”（TP 里打开二维码 → 截图 → 回页面选图）。
3. 浏览器不会把系统相机 App 的扫码结果回传给网页；所以“自动识别”只能用网页自己的摄像头流（本模块的做法）。
4. 识别成功后**只回填，不自动提交**；请让用户核对派生地址后再执行导入。
5. 相册取消在少数内嵌浏览器里可能不会触发取消事件，Promise 会挂起；模块有 3 分钟兜底取消。

## 安全边界

- 解码全部在浏览器内存里完成，不走网络。
- 不写 `localStorage` / IndexedDB / Cookie，不写相册，不打印私钥。
- 不申请麦克风、定位等无关权限。
- 调用方仍需负责：导入后清空输入框、不要在日志/埋点里带私钥、共用设备提示风险。

## 已验证

2026-12-10 在本机 WebKit 与模块测试页验证：

- 解析器 8/8：裸 64 位、0x、JSON、大小写、keystore、地址、短长度、空串
- 模拟相机：随机私钥二维码，自动识别 1 次命中，回填 66 字符，派生地址一致
- 误扫钱包地址：0 次回填，继续扫描；`close()` 能关闭并清理
- 权限拒绝：错误卡片出现，相册降级入口可见，关闭后 overlay 移除
- 相册选图：PNG 截图解码成功，地址一致，`source: 'album'`

真机摄像头还需要在手机 HTTPS 页面上点一次授权；这一步模块测试代替不了。

## 构建（维护者）

```bash
python3 scripts/build-private-key-qr.py
```

它会把 `src/private-key-qr.template.js` 和 `vendor/jsQR.js` 合成 `dist/private-key-qr.js`，并打印大小和 SHA-256。

## 许可

内置 jsQR：MIT License，Copyright (c) 2016 Cosmo Wolfe，完整许可见文件头注释。
