# 水果车小账本

面向水果摊 / 水果车夫妻档的记账工具：**总库存进货 → 分货到摊位 → 分账收摊（钱箱 / 剩货 / 损耗 / 开支）→ 总账自动合并 → 回本进度与分析**。

本仓库包含完整设计文档、可点流程的 HTML 原型，以及可运行的正式测试版（账号 / 邀请码 / 账本成员 / 多设备同步 / 手机端测试版）。

## 目录结构

```
.
├── ROADMAP.md                         # 项目规划与当前进度（发展方向 → 最终成品 → 阶段状态）
├── 水果车小账本-设计文档.md          # 需求、业务口径、数据模型、同步设计、页面与里程碑
├── 水果车小账本.html                 # 单文件原型（localStorage 演示版，v27）
├── 水果车小账本-v1/v2/v3原型-备份.html # 历史原型备份
├── 正式版/                            # 正式测试版（可运行）
│   ├── server.mjs                    # Node.js 服务端（零第三方依赖，node:sqlite）
│   ├── public/                       # 移动端 Web 前端（含 PWA manifest / Service Worker）
│   ├── tests/                        # 接口 / 前端 / 真实浏览器自检
│   ├── README.md                     # 正式测试版启动、邀请码、手机测试说明
│   └── package.json
├── LICENSE                           # MITNC-1.0（MIT + NO CLAUDE License）
└── .gitignore
```

## 快速开始

### 1. 看原型（无需服务端）

用浏览器直接打开 `水果车小账本.html`，内置示例数据可体验完整流程。

### 2. 正式测试版（手机可测）

要求 Node.js ≥ 22。

```bash
cd 正式版
npm install
npm start
# 控制台会打印本机地址、手机（同一 Wi-Fi）地址与二维码
```

首次使用先由运营方生成**注册邀请码**：

```bash
curl -X POST http://127.0.0.1:8787/admin/invites \
  -H "Authorization: Bearer dev-admin-token" \
  -H "Content-Type: application/json" \
  -d '{"count": 2, "expires_in_days": 30, "note": "首批测试"}'
```

然后手机浏览器扫码打开 → 注册（手机号 + 密码 + 注册邀请码）→ 设置里生成**账本邀请码**给另一半加入同一总账。手机安装到主屏幕（PWA）与 HTTPS 步骤见 `正式版/README.md`。

运行测试：

```bash
cd 正式版
npm test
```

## 文档

- 项目规划与当前进度：[ROADMAP.md](ROADMAP.md)
- 设计与业务口径：[水果车小账本-设计文档.md](水果车小账本-设计文档.md)
- 正式测试版说明：[正式版/README.md](正式版/README.md)

## 许可证（License）

本项目采用 **MIT + NO CLAUDE License（MITNC-1.0）**，详见根目录 `LICENSE`。

- 对除排除主体外的任何人/实体：保留 MIT 式宽松授权，可自由使用、修改、合并、发布、分发、转授权和出售；
- 对排除主体 **Anthropic, PBC** 及其关联方、代表其行事的员工/承包商/代理、爬虫与训练/评估流水线、Claude 等产品及内部研究模型：不授予任何权利，并保留所有文本与数据挖掘权利；
- 说明：MITNC 属于 **source-available（源代码可用）** 许可证，并非 OSI 定义的开源许可证（GitHub 可能显示为 `Other`）。

SPDX-License-Identifier: `LicenseRef-MITNC-1.0`
