# 定时转账 · ANUBIS

提前签好一笔 ANUBIS 上的 **ERC-20 DAI 转账**，到点自动广播：开启中继就交给中继发，关闭中继就由本页直发。手续费仍用原生 gasDAI 支付。
页面风格、钱包连接方式（粘贴私钥、本地签名）、中继连接方式（地址 + key）与
`http://192.168.3.160:8913/` 一致，只把业务从「抢额度」换成「定时转账」。

## 怎么用

1. **先导入钱包**：点「导入钱包私钥」粘贴付款私钥，页面在本地算出地址、余额和 nonce；私钥只在本页内存，不上传、不落盘、刷新即清空。
2. **连接中继**：右上角「中继 · 设置」填地址和 key（key 由中继管理员发，带页面 origin 白名单），保存并测试。不想用中继，就在弹层里关掉「启用中继服务」，切到本地直发。
3. **创建交易**：填收款地址、金额（只支持 ERC-20 DAI 合约 `0x83fd06F0846d9D90B3016bF670Efe2E0B11cDe14`，18 位小数；手续费另用 gasDAI），**上下滑动『时:分:秒』滚轮选到点时间**（像手机闹钟；今天/明天，过点自动顺延），选手续费，点「签名并交给中继 / 排入本地队列」。
4. **到点看结果**：中继模式由中继广播，页面轮询 taskId；本地模式由本页到点广播并查回执。成功/失败都会弹横幅、提示音、系统通知，并给出交易哈希。
5. **批量转账（20–50 笔）**：首页底部点「批量转账」，把 `地址,金额` 两列直接从 Excel 粘进来（逗号、制表符都行），页面自动去重、校验 EIP-55 并统计有效/重复/格式错；选发送窗口（同时 / 2 / 3 / 5 秒，落点随机）和起始时间（最快 1 分钟后），确认后**一次签名**，整批会在几秒内交给中继按 nonce 顺序逐笔发。

计划存在浏览器 localStorage，关掉页面再打开还能看到；私钥刷新即清空。

- 本地模式必须保持页面打开（后台标签也行）；关页会错过，1 小时内重新打开会自动补发，超过 1 小时标「错过窗口」。
- 中继模式下页面关掉也能发，重新打开会自动补查结果。
- 批量必须走中继：每笔仍是独立中继任务（`targetTs` 在起始后的几秒窗口内随机分布、按 nonce 升序），中继接口不用改；列表里显示成一张批次卡，进度、下一笔倒计时、取消剩余都在卡上；已结束的单笔记录右侧有「清除」，批次清单里已完成的每一笔也能单独清；整批发完后卡片和清单底部都有「清除整批」。

## 线上地址

- Cloudflare Pages（长期）：https://sgxfer-timed-transfer.pages.dev
- GitHub Pages（备用）：https://agrnk0110-create.github.io/sgxfer-timed-transfer
- 源码：https://github.com/agrnk0110-create/sgxfer-timed-transfer

接真中继时，把对应域名（只到域名，如 `https://sgxfer-timed-transfer.pages.dev`）加进中继 key 的 origin 白名单。

## 本地跑起来

```sh
./serve.sh 8914          # 或 python3 -m http.server 8914
# 手机同一 Wi-Fi 打开 http://<本机IP>:8914/
```

必须用 HTTP(S) 打开，不要双击 `index.html`（`file://` 的 origin 无法被中继白名单）。

## 部署到服务器

把整个目录丢到任意静态托管即可（nginx / Cloudflare Pages / 中继同机静态目录都行），要求：

- 走 HTTPS 或内网 HTTP；页面 origin 形如 `https://tx.example.com`、`http://192.168.3.160:8914`。
- **把这个 origin 加进中继 key 的 `origin` 白名单**，否则浏览器直连会被 CORS 拦（见下）。
- 目录可放在子路径，页面用相对路径加载资源，无需改代码。

## 中继接口（页面已按此实现）

- `POST /v1/tasks`，头 `Authorization: Bearer <key>`，body：

```json
{
  "idempotencyKey": "sgxfer:p_xxx:ab12cd34ef56",
  "chain": { "name": "anubis", "chainId": 6714 },
  "targetTs": 1796808624,
  "notBefore": 1796808623,
  "expiresAt": 1796808924,
  "items": [{ "ref": "p_xxx", "raw": "0x...", "maxAttempts": 2 }],
  "meta": { "app": "sgxfer/1", "from": "0x...", "to": "0x...", "amount": "0.001", "amountWei": "1000000000000000", "token": "DAI", "tokenAddr": "0x83fd06F0846d9D90B3016bF670Efe2E0B11cDe14", "nonce": 3 }
}
```

- `GET /v1/tasks/{id}` 查状态；`POST /v1/tasks/{id}/cancel` 撤销。
- 中继要求 `targetTs` 比当前时间晚 15 秒以上（常见配置 30–45 秒，被拒时按提示顺延；批量页最快档「15 秒后」，默认仍是 1 分钟后）；页面按**本机墙钟**下发 `targetTs`（到点显示与任务目标一致，链头模式可能晚 1~2 秒），上限 24 小时，并把 `expiresAt` 设为 `targetTs + 300` 秒（到点后 5 分钟内可重试）。
- 同一 `idempotencyKey` 重提返回同一个任务（页面因此可安全重推）。
- 页面不传 `chain.rpc`，由中继用它自己的节点，避免客户端指定 RPC 被安全策略拒绝。
- 批量转账就是连续提交 N 个任务：每个任务 `items` 里只有 1 笔，`targetTs` 落在同一段几秒的随机窗口里、按 nonce 升序，`ref` 是各自的计划 id；中继看到的只是「很多独立的定时任务」，因此无需协议改动。

## 常见问题

- **连不上中继 / Load failed**：页面 origin 不在 key 的 `origin` 白名单里；或中继是 http 而页面是 https（混合内容）。
- **401 unauthorized**：key 错、被禁用，或 key 不属于该地址。
- **DAI 余额不够 / gasDAI 不够付手续费**：DAI 转账本金和 gas 是两种余额，页面会分别校验；同一钱包的预约会预占本金和手续费。
- **nonce 冲突**：同一个钱包同时有多笔未完成预约时，新的一笔必须比上一笔更晚；页面会提示。
- **过期未发**：中继到 `expiresAt` 还没轮到（链上拥堵）会标 `expired/missed`，可重新签一笔。
- **通知**：网页打开时用系统通知 + 提示音；iOS 需先把页面「添加到主屏幕」并允许通知。页面关掉时中继仍会发交易，重新打开页面会自动补查结果。
- **批量按钮变成「先启用中继并填 key」**：批量只支持中继托管，先去首页启用中继；填好 key 后回到签署页即可一次签完。
- **批量某一笔失败**：同一钱包的 nonce 必须顺序出块，后面的会等前面重试完再过；整批不会因为一笔失败就停。

## 文件

- `index.html` / `style.css`：页面与样式（沿用 8913 版的排版、圆环、底部胶囊、弹层）
- `js/core.js`：纯逻辑（金额、倒计时、状态机、校验）；`js/chain.js`：RPC 与本地签名；`js/relay.js`：中继调用；`js/store.js`：localStorage；`js/app.js`：交互与轮询
- `js/batch.js`：批量转账三步底部弹窗（粘贴名单 → 节奏 → 确认签名，与「新建定时转账」同一种 sheet）、批次卡与批次清单
- `vendor/ethers.umd.min.js`：ethers 6.13.4（离线可用）
- `tests/`：`node tests/core.test.js`、`node tests/batch.test.js`、`node tests/chain.test.js`（后者要联网读 ANUBIS RPC）
- `manifest.webmanifest` / `sw.js` / `icon-*.png`：可添加到主屏、通知图标

## 安全

- 私钥只存在页面内存（`S.wallets`），不写 localStorage、不上传；刷新即清空。
- localStorage 只放计划：收款地址、金额、nonce、已签名 raw（任务结束后自动删掉 raw）。
- 中继 key 存在本机 localStorage，仅用于调中继；建议给这个页面单独发一把 key，只开必要权限。
- 页面无后端、无第三方统计；ethers 与样式全部本地文件。
