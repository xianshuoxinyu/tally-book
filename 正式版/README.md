# 水果车小账本 · 正式测试版

按 `水果车小账本-设计文档.md` 实现的可运行测试版本：真实的账号 / 邀请码 / 账本与成员 / 服务端同步，前端保留原型全部业务流程（进货 → 总库存 → 分货 → 分账收摊 → 总账合并 → 回本进度等）。

> 说明：本目录用于**本机/局域网测试**。设计文档的正式服务端选型是 Rust + PostgreSQL；测试环境没有 PostgreSQL，因此这里用 **Node.js 内置模块（`node:sqlite`）实现同构 API 与数据库**，业务口径、表结构与同步语义保持一致。联调通过后再迁到 Rust + PostgreSQL（见 README 末尾「与设计文档的差异」）。

## 目录结构

```
正式版/
  server.mjs        # 后端：账号/邀请码/账本/成员/sync push-pull + 静态页面
  public/
    index.html      # 正式测试版前端（单页，手机优先）
  tests/
    api.test.mjs    # 接口集成测试
  data/             # SQLite 数据库（运行时生成）
```

## 启动

要求：Node.js ≥ 22（内置 `node:sqlite`）。

```bash
cd 正式版
node server.mjs
# 默认 http://127.0.0.1:8787，手机同网段访问 http://<本机IP>:8787
```

可选环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | 8787 | 服务端口 |
| `HOST` | 0.0.0.0 | 监听地址 |
| `HTTPS` | 未开启 | 设为 `1` 时启用 HTTPS（自签证书，手机可安装到主屏幕） |
| `SSL_KEY` / `SSL_CERT` | `data/ssl.key` / `data/ssl.crt` | 自签证书路径；不存在时自动用 openssl 生成 |
| `DB_PATH` | `data/tally.db` | SQLite 数据库路径 |
| `ADMIN_TOKEN` | `dev-admin-token` | 运营方管理接口 token（部署务必修改） |
| `JWT_SECRET` | `dev-jwt-secret-change-me` | JWT 签名密钥（部署务必修改） |

启动后控制台会打印：本机地址、手机（同一 Wi-Fi）地址，以及一个**二维码**（终端直接扫码打开）。

Windows PowerShell 示例：

```powershell
$env:PORT = "8787"
$env:ADMIN_TOKEN = "我的管理token"
$env:JWT_SECRET = "我的JWT密钥"
node server.mjs
```

## 手机测试（同一 Wi-Fi）

1. 电脑和手机连**同一个 Wi-Fi**；启动服务（`node server.mjs` 或 `npm start`）。
2. 控制台会打印 `手机（同一 Wi-Fi）: http://192.168.x.x:8787` 和二维码；手机浏览器扫码或直接输入该地址打开。
3. 首次打开如被 Windows 防火墙拦截：允许「Node.js」在专用网络访问，或临时关闭防火墙测试。
4. 注册/登录后即可正常记账；关闭浏览器再打开，数据仍在（本地缓存 + 服务端同步）。
5. 想在手机上像 App 一样使用（可安装到主屏幕、离线打开外壳）：
   - 用 `HTTPS=1` 启动（自动生成自签证书）：`$env:HTTPS="1"; node server.mjs`
   - 手机打开 `https://192.168.x.x:8787`，浏览器提示证书不受信任 → 点「高级 → 继续访问」；
   - Android Chrome：菜单 →「添加到主屏幕 / 安装应用」；iOS Safari：分享 →「添加到主屏幕」。
   - 不开 HTTPS 也能测试全部功能，只是没有「安装到主屏幕」的 App 体验。

## 生成注册邀请码（运营方）

管理接口仅运营方使用，用 `Authorization: Bearer <ADMIN_TOKEN>`：

```bash
curl -X POST http://127.0.0.1:8787/admin/invites \
  -H "Authorization: Bearer dev-admin-token" \
  -H "Content-Type: application/json" \
  -d '{"count": 2, "expires_in_days": 30, "note": "首批试点"}'
```

PowerShell：

```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8787/admin/invites `
  -Headers @{ Authorization = "Bearer dev-admin-token" } `
  -ContentType "application/json" `
  -Body '{"count":2,"expires_in_days":30,"note":"首批试点"}'
```

返回 `codes: ["XXXX-XXXX", ...]`，一次性使用、默认 30 天有效；`GET /admin/invites` 查看状态，`DELETE /admin/invites/{id}` 作废。

## 测试步骤

1. 打开 `http://127.0.0.1:8787`，进入登录页，切到「注册」：填手机号 + 密码 + 注册邀请码（称呼选填）→ 注册成功自动创建「我的总账 + 默认分账 + 8 种常见水果 + 4 个预设集市」。
2. 在「设置 → 分账管理」建第二个分账（如 A 摊 / B 摊）；在「成员与账本邀请码」生成**账本邀请码**。
3. 另一台设备（或无痕浏览器）注册第二个账号，登录后把账本邀请码填到「设置 → 成员与账本邀请码」加入同一总账，即可看到同一套数据并互相同步。
4. 正常使用：进货 → 分货 → 收摊（多张账单、补记过去日期、一键不出摊）→ 首页回本进度、库存明细、分析页。每次保存会自动 push/pull；右上角同步点可手动同步；断网时数据进本地缓存，联网自动补推。
5. 收摊后可「重新编辑」；账单、进货、分货、损耗等删除均为软删墓碑，多端同步一致。

## 接口一览（与设计文档 §6.3 对齐）

- `POST /auth/register`（手机号 + 注册邀请码 + 密码）
- `POST /auth/login`（手机号 + 密码 → JWT 30 天）
- `GET /me`
- `POST|GET /admin/invites`、`DELETE /admin/invites/{id}`（`Bearer <ADMIN_TOKEN>`）
- `POST /ledgers`、`PATCH /ledgers/{id}`、`DELETE /ledgers/{id}`、`GET /ledgers`
- `POST /ledgers/{id}/invites`、`POST /invites/{code}/accept`、`GET /ledgers/{id}/members`、`DELETE /ledgers/{id}/members/{userId}`
- `POST /ledgers/{id}/sync/push`、`GET /ledgers/{id}/sync/pull?since=<rev>`

同步表与字段见设计文档 §5.2；`rev` 由服务端单调递增分配，pull 增量返回，冲突按 LWW；总账聚合不落库、各端本地重算。

## 运行测试

```bash
cd 正式版
node --test tests/api.test.mjs
node --test tests/frontend.test.mjs
```

可选：用本机 Edge 做一次真实浏览器自检（注册 → 点击提示图标 → 弹窗，检查控制台无报错；需要本机已安装 Edge）：

```bash
node tests/browser-check.mjs
```

> IDE 内置预览里可能看到 `getBoundingClientRect` 相关报错，那是预览工具注入脚本的内部问题（真实 Edge/Chrome 已验证无任何报错），不影响账本功能；建议用普通浏览器测试。

## 与设计文档的差异（本测试版本）

| 设计文档 | 本测试版实现 | 说明 |
|---|---|---|
| Rust + Axum + PostgreSQL | Node.js 内置 `node:sqlite` | 本机测试无 PostgreSQL/Docker；接口、表结构、同步语义保持一致，后续可迁移 |
| argon2id | `scrypt`（Node 内置 crypto） | 测试版使用 Node 原生算法，部署正式版时替换 |
| Android 原生 App | 移动端 Web（手机浏览器） | 流程与口径按设计实现；原生打包在 M5，本轮先做可运行的服务端 + Web 测试版 |
| 管理后台 UI | 仅提供 REST 管理接口 | 与设计一致（v1 不做管理后台 UI） |
| 账本邀请码二维码 | 仅邀请码文本 | 测试版先不做二维码 |

## 许可证

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**，完整条款见仓库根目录 [`../LICENSE`](../LICENSE)。

SPDX-License-Identifier: `LicenseRef-MITNC-1.0`（source-available，非 OSI 开源许可证；排除 Anthropic, PBC 及其关联方/Claude 相关使用）。
