# 定时转账 · TP 钱包授权签名 接入规划（v2 · 实机验证后修订）

> 目标：页面不再粘贴私钥，改用手机 TokenPocket（TP）里的钱包给交易签名。
> 状态：P0 实机验证已完成（2026-12-10）。原方案「TP DApp 浏览器 `eth_signTransaction` 预签名」**不可行**，现改为「到点签名」模式；私钥模式保留给无人值守场景。
> 关联：TP 官方 [RPC API](https://help.tokenpocket.pro/developer-cn/extension-wallet/api-reference/rpc-api.md)、[DeepLink](https://help.tokenpocket.pro/developer-cn/mobile-wallet/deeplink.md)、[WalletConnect](https://help.tokenpocket.pro/developer-cn/wallet-connect.md)。

## 0. 一句话结论（v2）

**TP 能签能发，但不能「只签不发」。** 实机验证：TP DApp 浏览器里 `eth_signTransaction` 在 ANUBIS 6714 和 Ethereum 主网均报 `unknown account`（参数变体 A/B/C/D 全试过）；`eth_sendTransaction` 在 ANUBIS 上正常（0 值测试交易已上链，账户 nonce 0→1）。DeepLink `pushTransaction` 同样是签完即广播；TP WalletConnect 官方仅支持 Ethereum/Solana，不含 6714。
⇒ 「预签名 raw + 中继到点广播」在 TP 上走不通。**改为：计划到点 → 提醒 → 用户点开 → TP 确认 → 直接广播**（私钥仍零接触，但要到点在线）。

## 1. 实机验证结果（2026-12-10 · TP DApp 浏览器 · ANUBIS 6714）

| 步骤 | 结果 |
| --- | --- |
| 注入 window.ethereum（isTokenPocket:true） | ✅ |
| wallet_addEthereumChain(0x1a3a, gasDAI, rpc.anubispace.org) | ✅ 返回 null |
| eth_requestAccounts | ✅ `0x2d9cc234921c4b8a2635b9fcf39708321b47dc23` |
| eth_signTransaction · A 原样（含 chainId） | ❌ `unknown account` |
| eth_signTransaction · B 去掉 chainId | ❌ `unknown account` |
| eth_signTransaction · C checksum 地址 | ❌ `unknown account` |
| eth_signTransaction · D checksum + 无 chainId | ❌ `unknown account` |
| eth_signTransaction · 主网对照（chainId 0x1） | ❌ `unknown account` |
| personal_sign | ✅（唯一一次失败是用户误点拒绝） |
| eth_sendTransaction（0 值自转，6714） | ✅ 已上链，nonce 0→1 |

结论：`unknown account` 与参数、与链无关——TP DApp 浏览器的 `eth_signTransaction` 整体不可用（TP 官方 DApp RPC 支持列表只有 `eth_sendTransaction`/`eth_sign` 等，没有 `eth_signTransaction`；请求被转给 RPC 节点，节点没有私钥，故报 unknown account）。

## 2. 五条路线对比（更新）

| 方案 | 能只签不发 | 自定义链 6714 | 结论 |
| --- | --- | --- | --- |
| ① DApp 浏览器 `eth_signTransaction` | ❌ | ❌ | 不可行（已实机证伪） |
| ② DeepLink `pushTransaction` | ❌ 签+发 | 需公网回调端点；nonce 不自控 | 仅「到点签名」可用 |
| ③ WalletConnect v2 | 待验证 | ❌ TP 官方仅 Ethereum/Solana | 不做 |
| ④ 到点签名（`eth_sendTransaction`） | —（直接发） | ✅ 已实机验证 | **推荐** |
| ⑤ 私钥模式（现状） | ✅ 可预签名 | ✅ | 保留（无人值守定时广播） |

## 3. 新方案：到点签名（TP 模式）

1. 新建计划：只存 `{to, amountWei, targetTs, gasPrice}`，**不再预存 raw**。
2. 页面本地 tick 到点 → 计划卡变「待签名」并提醒（页面开着时；也可用浏览器通知）。
3. 用户点「用 TP 签名并发送」→ `eth_sendTransaction({from, to: DAI 合约, data: transfer(...), gas: 65000, gasPrice})`；
   nonce 由 TP 自动取（同一时刻只发一笔，避免与页面 nonce 预排冲突）。
4. TP 弹原生确认（收款方/金额/手续费）→ 用户指纹 → TP 广播 → 返回 tx hash。
5. 页面回填计划（txHash，state=pending/success）→ 轮询 RPC 确认。

中继的角色：TP 模式不再需要中继（TP 直接广播）；私钥模式继续用中继「到点广播」，保持无人值守。

## 4. 改造落点（TP 模式）

| 文件 | 改动 |
| --- | --- |
| 新增 `js/tp.js` | provider 连接、`wallet_addEthereumChain`、`eth_sendTransaction` 封装、事件 |
| `js/app.js` | 钱包入口「连接 TokenPocket」；计划执行改为「到点 → 签名并发送」；TP 模式不存 raw |
| `js/batch.js` | 批量改逐笔 `eth_sendTransaction`（每笔一次确认），显示「第 i/N 笔」 |
| `js/chain.js` | 保留私钥签名分支；新增「只发不签」通道（签名在 TP 内完成） |
| `index.html` / `style.css` | 连接按钮、TP 状态徽标、到点提醒文案 |

`js/core.js` 的金额预留/校验/幂等逻辑不动；TP 模式下 nonce 不预排，由 TP 管理。

## 5. 安全模型（v2）

- 私钥：永不出 TP；页面只见地址 + tx hash。
- 签名：TP 原生确认窗展示收款方/金额/手续费，用户可与页面核对短地址后再确认。
- 到点签名不经过中继：少一个信任点；代价是必须到点在线。
- 私钥模式风险不变（页面内存短暂持有私钥，raw 存 localStorage 交中继）。

## 6. 排期（v2）

- **P0 实机验证** ✅ 已完成（2026-12-10，探针 v2，6 项证据见第 1 节）
- **P1 单笔到点签名**（1 天）：`tp.js` + 连接 UI + `eth_sendTransaction` + 计划状态回填 + 到点提醒
- **P2 批量逐笔**（1 天）：批量子单逐笔确认 + 进度「第 i/N 笔」
- **P3 打磨发布**（1 天）：引导/错误文案（拒绝、网络未加、超时）、README 与部署同步

## 7. 风险清单（v2）

| 风险 | 等级 | 应对 |
| --- | --- | --- |
| 到点需用户在线点确认，错过时间 | 高 | 到点提醒 + 「立即补签」；超时状态标注 |
| 批量 N 次确认体验差 | 中 | 限流提示 + 大批量劝回私钥模式 |
| nonce 由 TP 管理，与页面 nonce 预排不同 | 中 | TP 模式不预排 nonce；同一时刻只发一笔 |
| TP 版本差异（旧版 provider 缺方法） | 低 | 特性检测 + 私钥模式兜底 |

## 8. 不做的事

- 不做自动签名/免确认（TP 协议无此能力，是安全特性）。
- 不接 WalletConnect v2（TP 官方不支持自定义链 6714，且需额外项目 ID / relay）。
- 不改中继协议；私钥模式维持现状。

## 9. 证据

- 探针页：`probe/tp-probe.html`（v2：4 种参数变体 + 主网对照 + `personal_sign` + `eth_sendTransaction`）。
- 测试交易：TP 返回 hash `0x8b93…e965`（截图 OCR 长度异常，精确值以 TP 记录为准）；
  链上核验：地址 `0x2d9c…dc23` 的 nonce 已由 0 变为 1 → 交易确实上链。
