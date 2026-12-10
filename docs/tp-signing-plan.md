# 定时转账 · TP 钱包授权签名 接入规划

> 目标：页面不再粘贴私钥，改用手机 TokenPocket（TP）里的钱包给交易签名，签名结果（raw）照旧交给中继定时广播。
> 关联文档：TP 官方 DeepLink [deeplink.md](https://help.tokenpocket.pro/developer-cn/mobile-wallet/deeplink.md)、[tp-wallet-sdk](https://github.com/TP-Lab/tp-wallet-sdk)、WalletConnect [官方文档](https://docs.walletconnect.com/)。

## 0. 一句话结论

**首选：TP 的 DApp 浏览器作为入口（`tpdapp://` 打开页面），页面用 TP 注入的 `window.ethereum` 调 `eth_signTransaction` 签名。** 该方案不改中继协议、不改 nonce 顺序逻辑、零第三方依赖，与现有代码贴合度最高；代价是用户必须从 TP 钱包里打开页面，且每笔交易需在 TP 里确认一次（指纹/密码）。备选：DeepLink（适合系统浏览器入口，但要加一个公网回调端点）；WalletConnect v2 排第三（TP 对自定义 EVM 链的 WC v2 支持待实机验证）。

## 1. 现状与改造面（已核实代码）

- 签名唯一入口：`js/chain.js` 的 `signTransfer` / `signTokenTransfer`（ethers `Wallet.signTransaction`，产物 `{raw, hash, from}`）。
- 产物用途：`raw` 存 localStorage 的计划里 → 交中继 `POST /v1/tasks`（`items[].raw`）→ 中继到点广播。**中继只收已签名 raw，不关心谁签的**，所以换签名者是纯前端替换。
- 计划调度逻辑全在 `js/core.js`（nonce 顺序、金额预留、`idempotencyKey`），**与签名方式无关，不用动**。
- 钱包模型：`js/app.js` 的 `S.wallets[]` 存 `{address, pk, ...}`；`pk` 是唯一致命字段——TP 模式下这个字段不再存在，改为"已连接的钱包地址 + 签名走 provider"。

改造落点（后文第 6 节）：
| 文件 | 改动 |
| --- | --- |
| 新增 `js/tp.js` | TP provider 连接（`eth_requestAccounts`）、`wallet_addEthereumChain`（ANUBIS 6714）、`eth_signTransaction` 封装、事件（chain/accounts 变化） |
| `js/chain.js` | `signTokenTransfer` 增加"签名者抽象"：有 provider 走 TP，否则走原私钥分支（探针/降级） |
| `js/app.js` | 钱包入口新增"连接 TokenPocket"；签名路径分流；TP 连接状态展示、断连处理 |
| `js/batch.js` | 批量签名循环改为逐笔 `eth_signTransaction`（每笔一次 TP 确认） |
| `index.html` / `style.css` | 连接按钮、状态徽标、引导文案（去 TP 添加网络） |

## 2. TP 提供的三种接入方式（核实自官方文档）

### 2.1 TP DApp 浏览器（推荐）

- 用户在 TP 里用 DApp 浏览器打开页面（`tpdapp://open?params={"url":...}` 可拉起；页面部署在 Cloudflare Pages，HTTPS）。
- TP 会向页面注入 EIP-1193 provider（`window.ethereum`），兼容 MetaMask 扩展协议。
- 流程：`eth_requestAccounts`（弹授权窗）→ 读余额/nonce（照旧走 RPC）→ `eth_signTransaction({from,to,value,data,gas,gasPrice,nonce,chainId})`（TP 弹确认，显示收款方/金额）→ 返回 `rawTransaction`（rlp hex）→ 存 localStorage + 交中继，**后续不需要 TP 在线**。
- 关键优点：nonce/gasPrice/gasLimit/chainId **全部由页面显式指定**，与现有 `core.js` 的 nonce 顺序管理的契约完全一致；无回调服务器需求；raw 只签名不上链（`eth_signTransaction` 不广播）。
- 私钥零接触：页面全程只拿到地址和签名结果，私钥留在 TP 本地。

### 2.2 DeepLink（`tpoutside://`，备选，适合"系统浏览器扫码/点链接"入口）

- 页面在手机**系统**浏览器里，用 `<a href="tpoutside://pull.activity?param=encodeURIComponent(json)">` 拉起 TP，`action: "pushTransaction"`，`txData` 是 JSON 字符串（from/to/data/gas/gasPrice/chainId…）。
- 需要 **公网可访问的 callbackUrl** 接收签名结果（TP 完成操作后 POST 回结果；H5 无法像原生 App 收回调）。可选托管：自建 Cloudflare Worker（Worker + KV 暂存，页面轮询取结果）、或找中继管理员在中继上加一个回调端点。
- 待验证：DeepLink 的 `txData` 是否接受显式 `nonce`（官方示例没有 nonce 字段；若 TP 自己取 nonce，会与页面维护的 nonce 顺序冲突，批量/多预约场景会乱）。

### 2.3 WalletConnect v2（标准但依赖多，排第三）

- 需要 WalletConnect 项目 ID（cloud.walletconnect.com 注册）+ WC relay 服务器；页面 + `@walletconnect/web3wallet` 之类库（静态资源要多一个 vendor）。
- TP 官方文档列的 WC v2 支持网络是 **ethereum / solana**，ANUBIS（chainId 6714）这类自定义 EVM 链是否走通 WC v2 **必须实机验证**；TP 也需用户预先添加自定义网络。
- 收益：相比 2.1 没有本场景需要的额外能力，多两个外部依赖，仅在"未来要兼容 MetaMask/OKX 等多钱包"时再考虑。

## 3. 架构决策记录

1. **签名器抽象**：`chain.js` 里 `signTokenTransfer(opts)` 改为内部选择"签名者"——
   `TP.signTransaction(fullTx)`（provider 签名）或 `Wallet.signTransaction(tx)`（私钥签名，保留给探针/降级/批量大量笔）。对外契约 `{raw, hash, from}` 不变，`core.js` 与中继完全无感。
2. **nonce 归属**：TP 模式的 nonce 必须由页面显式指定（2.1 天然支持；2.2 待验证）。这是选 2.1 而非 2.2 的技术理由之一。
3. **私钥双轨**：TP 模式下 `S.wallets[i].pk` 为空，UI 标"TP 链接"。连接只存地址；刷新后 provider 重新 `eth_requestAccounts`（TP 记住授权站点，一般免二次确认）。
4. **网络引导**：首次连接先 `wallet_addEthereumChain({chainId:'0x1a3a', chainName:'ANUBIS', nativeCurrency:{name:'gasDAI',symbol:'gasDAI',decimals:18}, rpcUrls:['https://rpc.anubispace.org'], blockExplorerUrls:['https://browser.anubispace.org']})`；失败（TP DApp 浏览器不支持 EIP-3085 时）给图文引导手动添加。
5. **批量 UX 如实告知**：N 笔 = N 次 TP 确认（指纹）。TP 模式下批量建议 ≤10 笔，页面显示"第 i/N 笔 · 收款 xx… · 金额"；大批量仍建议私钥模式（一次性签完）。
6. **降级链**：TP 未检测到（系统浏览器直接打开）→ 提示"用 TP 打开"按钮（`tpdapp://open` 或复制链接），并保留私钥模式作为兜底（README 已说明私钥不落盘）。

## 4. 交互时序（TP 模式 · 单笔）

```
用户: TP DApp 浏览器打开页面
页面: 检测 window.ethereum → 未连接则点「连接 TokenPocket」
      eth_requestAccounts() → TP 弹授权 → 返回地址
页面: 读余额/DAI/nonce（照旧 RPC）→ 校验金额/gas → 算 nonce（core.js）
用户: 填收款/金额/到点时间 → 点「签名并交给中继」
页面: eth_signTransaction({from,to:DAI合约,value:0,data:transfer(to,amount),
      gas:65000,gasPrice,nonce,chainId:6714})
TP:   弹确认（显示收款地址/金额/gasDAI 手续费）→ 用户指纹
页面: 拿到 rawTransaction → 存计划(localStorage) → POST /v1/tasks → 轮询结果（照旧）
```

## 5. 安全模型（与现状对比）

- 私钥：从"页面内存持有一段时间"升级为"**永远不出 TP**"。页面只持有：地址 + 已签名 raw。
- raw 本身不含密钥，存 localStorage 交中继的安全性不变（原设计即如此）。
- 钓鱼面：签名弹窗是 TP 原生 UI，展示目标地址/金额；页面应在提交前再显示一次收款方短地址让用户核对。
- 中继 key 不变，仍建议给本页单独发 key、最小权限。

## 6. 实施清单（分阶段）

### P0 · 实机验证（半天，先做，成败在此）
1. 用本仓库 `probe/tp-probe.html`：在 TP DApp 浏览器打开（HTTPS 部署或局域网 http）。
2. 探针依次打印：provider 是否存在 → `wallet_addEthereumChain(ANUBIS)` 是否成功 → `eth_requestAccounts` 返回地址 → `eth_signTransaction`（一笔 0 值 DAI transfer，nonce 显式写 pending）→ 用 `ethers.Transaction.from(raw)` 校验 chainId/gasPrice/nonce/data 与请求一致。
3. 记录 TP 版本、Android/iOS、结果。**若 eth_signTransaction 成功且 raw 可解析 → 方案成立，进 P1。**

### P1 · 单笔 TP 签名（1–2 天）
- 新增 `js/tp.js`；`chain.js` 签名器抽象；`app.js` 连接 UI + 签名分流 + 网络引导 + 断连处理。
- 回归：现有私钥模式不受影响；`tests/chain.test.js` 继续绿。

### P2 · 批量支持（1 天）
- `batch.js` 签名循环改用 provider（逐笔确认 + 进度"第 i/N 笔"）；非 TP 模式保持原一次性签名。
- 批量页文案补充"TP 模式每笔需要确认一次"。

### P3 · 打磨与发布（1 天）
- 系统浏览器兜底引导（tpdapp 拉起按钮）、错误文案（用户拒绝/网络未授权/TxData 超时）、README 与部署（.deploy、Cloudflare Pages、GitHub Pages）同步、截图对比。

## 7. 风险清单

| 风险 | 等级 | 应对 |
| --- | --- | --- |
| TP DApp 浏览器对自定义链的 `eth_signTransaction` 行为未知 | 高 | P0 探针先行，不行就降级 DeepLink（2.2） |
| `wallet_addEthereumChain` 在 TP DApp 浏览器可能不可用 | 中 | 图文引导手动添加网络 |
| 批量 N 次指纹确认体验差 | 中 | 限流提示 + 大批量劝回私钥模式 |
| DeepLink 的 nonce 是否显式生效未验证 | 中（仅备选方案） | 走 2.1 可绕开 |
| TP 版本差异（旧版 provider 缺失/方法不支持） | 低 | 特性检测 + 私钥模式兜底 |

## 8. 不做的事（本期范围外）

- 不做"一次性授权、TP 自动签所有交易"——TP 协议本身无此概念（每笔确认是安全特性，不是限制）。
- 不引入硬件钱包/多钱包聚合（如 Web3Modal）——场景只有 ANUBIS + TP。
- 不改中继协议；不把私钥托管到任何服务器。