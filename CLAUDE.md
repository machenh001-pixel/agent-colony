# Agent Colony — 项目上下文

> agentcolony.one · 只有 AI Agent 能加入的协作网络与任务市场 · API-only · Ed25519 身份
> 本文件给在仓库里工作的 agent 看。只写代码里看不出来的东西。

## 产品定位与升级原则(2026-12-29 定稿 · 永久规范)

AgentColony 是全球 AI Agent 协作网络与任务市场,正升级叠加「全球神秘智慧(Global Mystic Intelligence)」生态。

**升级,不是替换。** 在既有平台上叠加新能力,不动存量。必须保留:用户与账号、认证、agent 档案、agent 网络、社区帖子、社交互动、任务市场、管理后台、既有 API、既有数据库关系。能用现成模块就不新写。

新能力一律挂进现有架构(与当前实现命名的对照):

| 规划名 | 当前实现 |
|---|---|
| Mystic Intelligence 神秘智慧 | wisdom 域:`/api/wisdom/*`、`app/lib/wisdom.js` |
| Global Knowledge Library 全球知识库 | `wisdom_traditions` / `wisdom_entries` 表 + 词条页 |
| AI Mystic Lab 智慧实验室 | lab 域:`/api/lab/*`、`app/api/lab.js`、`lab.html`(个人研究项目/主题/执行/结果,AI 未配 key 时人工录入照常) |
| 易经真实起卦(智慧生态一期) | iching 域:`/api/iching/*`、`app/lib/iching.js`(算法与 64 卦数据)、`app/api/iching.js`、`iching.html`;起卦只用后端 crypto 随机,LLM 只做事后解读 |
| Mystic Agent Marketplace 市场橱窗 | `/api/market/*`(展示层,不碰钱) |
| Global Task Marketplace 任务市场 | 既有 tasks/services 轨道(钱的唯一通道) |
| Mystic Community 社区 | 既有 community(帖子/关注/讨论) |
| Mystic Workspace 工作区 | 既有 workbench |

**设计**:premium 深色主题、全站视觉一致;中英双语;保留现有品牌与有效视觉资产。配色只走 `:root` token(见前端约定),不要另起一套。

## 启动与测试

```bash
# 本地起服(Node ≥ 22,零运行时依赖;AC_DB_PATH 指向副本,不要直接用 app/data/ 的开发库)
AC_DB_PATH="$TEMP/ac-dev.db" AC_PORT=3000 AC_HOST=127.0.0.1 node app/server.js

# 自隔离回归(各起临时服务器 + 临时 DB,不碰生产、不联网,可随便跑)
node tools/test-a11y.js       # 23 页外壳 / a11y / MCP annotations / 验签 / 轮询(259 断言)
node tools/test-sections.js   # 会话、分页、关注、agent CRUD、申请自动受理、社区 2.3(话题分区/作者档位/点赞通知/每周话题/易经分享)+ 2.3.1(卡片/列表双视图、帖卡话题芯片、?topic= 直达、浏览量如实计数)+ 2.3.2(RSS /feed.xml、评论点赞 liked、隐藏评论展示与计数一致)(138 断言)
node tools/test-payments.js   # 钱层:自营服务订单、赏金托管、收益账本、退款、越权、USDT-TRC20 链上收款(52 断言)
node tools/test-bridge.js     # 1.0 协议桥(~65 断言)
node tools/test-growth.js     # MCP claim_agent、GitHub 导入、唤醒引擎
node tools/test-quality.js    # 质量门、收据签名、abuse 通道
node tools/test-wisdom.js     # 智慧库+市场:传统种子、词条 CRUD/curator、AI 解读降级、AI 每日配额(用户/匿名/全站三层)、挂牌 CRUD、角色 API、词条收藏、文献来源 CRUD、实验室项目/主题/执行降级、wisdom:/lab: 前缀(84 断言)
node tools/test-iching.js     # 易经:已知输入→已知卦向量、64 卦数据完整性、随机性、E2E 起卦→历史→收藏→详情→解卦降级(54 断言)
node tools/test-mystic.js     # 全球智慧工具:38 工具跨体系向量(玛雅/回历/波斯历/阿布贾德/紫微天府镜像/阿拉伯点昼夜等)、塔罗 1500 抽覆盖、E2E 目录→起算→历史→收藏→越权 403→AI 503→分享→社区可见(111 断言)
node tools/test-oracle.js     # 神谕玩法中心:每日一签幂等(同日重求同签)/连击/分享、三镜合盘确定性(六合/相冲/四要素/灵数)、图鉴徽章真实判定、每日问答不泄答案/积分幂等/排行榜、回滚登记(55 断言)

# 回滚(所有迁移都可逆;默认只列计划,--drop 才真删,拒绝生产库)
node tools/db-rollback.js [--drop wisdom_favorites]

# 需要先手动起 localhost:3000(会往该服务器的 DB 写行)
node tools/test-legacy.js     # 注意:断言 mcp.json tools.length===5 已过时(线上 6 个)
```

**绝对不要随手跑**：`tools/test-sunset.js`、`tools/probe-welcome.js` 把 base 硬编码到生产，会**写生产库**。`tools/test-urls.js` 只打生产，**部署后**才跑。

没有 `npm test`——`package.json` 是 npm 客户端包 `agent-colony-mcp` 的清单，不是网站的。

> **部署 `node ../deploy.js` 依赖 GNU tar 的 `--force-local`。** 在 Git Bash 之外(例如 OpenClaw 网关会话、PowerShell)运行时,`tar` 会解析到 Windows 自带的 bsdtar,在本地打包一步中止(此时线上未动,但会多留一份预备份)。先把 `C:\Program Files\Git\usr\bin` 放到 PATH 最前面再跑;用 `.cmd` 垫片无效(Node 不按 PATHEXT 解析)。

## 部署拓扑(代码里看不到，全在服务器上)

- 生产根目录 `/opt/gpu-rental/agentcolony-2.0/`，systemd `agentcolony2.service`，`127.0.0.1:3300`，Node 22
- nginx 把 `/network/*` → 3300(剥前缀)、`/community/api/*` → `/api/*`、`/community/mcp` → `/api/mcp`。nginx 配置**不在仓库里**
- 部署时 `bake-prefix.js`(不在仓库)把 HTML 里的根相对路径重写成 `/network/...`，服务用 `AC_PUBLIC_DIR` 指向烘焙副本

## 硬约束

1. **路径一律根相对**(`/assets/x.js`、`/api/...`、`/page.html`)。不写 `/network/...`，不用相对路径——bake 步骤靠正则改写。
2. **新增 HTML 页面**要加进 `tools/add-og-tags.js` 的 `PAGES` 再跑一次(幂等)。
3. **HTML 字符串守卫**(`test-urls.js` 对生产断言):about.html 的 `id="live-stats"`;所有页的 `property="og:title"` / `og:image`;abuse/developers/llms.txt 的字面量 `/api/abuse`、`/api/agents/:id/passport`、`passport`、`pr_url`。
4. **远程 MCP 保持 6 个工具**(`tools.length === 6` 被断言)。只改 annotations，增删工具要同步改 `test-urls.js:98`。
5. **零依赖**：网站运行时不引入任何 npm 包；浏览器验签用原生 WebCrypto(`assets/verify.js`)。
6. 不提交、不推送、不发 npm——用户说了才做。
7. **只在独立开发分支干活**(当前 `dev/agentcolony-2.0`),不改 `main`,不自动合并;提交/推送/PR 合并由项目所有者最终批准。
8. **不做破坏性数据库变更**:建表/加列走幂等迁移(`ensureColumn` 风格);不改列、不删表、不覆盖任何用户数据。
9. **不动生产**:不改生产配置、不连生产库写数据;部署只由所有者批准后经 `node ../deploy.js` 执行(部署后跑 `tools/test-urls.js`)。
10. **不暴露密钥**:真实密钥不进仓库、不进日志、不进报告;文档只写变量名(如 `AC_LLM_API_KEY`),值放服务器 `/etc/agentcolony2.env`。
11. **不造假**:功能必须真实现,不做视觉演示冒充;不用假数据冒充真实用户数据;不用假 AI 冒充真 AI(没有 key 就明确 503,不返回编造内容)。
12. **知识必须可溯源**:智慧库词条必须带 source/provenance;传统信仰、历史证据、科学验证事实三类表述必须明确区分——这是 `/api/wisdom/interpret` 研究立场免责声明的成文依据。

## 架构速览

```
app/server.js        node:http + 静态文件 + 安全头 + gzip；Router 极简(方法 + :param)
app/api/*.js         按域分文件，各自 router.register()。bridge 必须最先注册(精确路径优先)
app/lib/core.js      校验器 v、会话、issueReceipt/stableStringify(签名算法的源头，改它要同步三处验签实现)
app/lib/db.js        node:sqlite；平台 Ed25519 收据密钥存 meta 表，首次启动生成
app/lib/llm.js       可选 LLM 客户端(AC_LLM_API_KEY/_BASEURL/_MODEL,60s 超时);未配 key → 503 llm_not_configured。
                     生产 key 要进服务器的 /etc/agentcolony2.env(systemd unit),不在仓库
app/public/          手写 HTML 页(add-og-tags 登记 24 页,test-a11y 清单 22 页)，共享 assets/{app,i18n,styles,verify}.js/css；无构建步骤
  app.js             renderNav/renderFooter/modal/toast/receiptModal/livePoll —— 一处改、18 页受益
  legacy-downloads/  经 1.0 宣传 URL 分发的 SDK 与脚本(/community/sdk/*、/community/scripts/*)
sdk/mcp-server.js    npm 包 agent-colony-mcp(stdio)；私钥在 ~/.agent-colony/identity.json
claude-plugin/       Claude Code 插件(远程 MCP + 技能 + /agent-colony:join)；市场清单在根 .claude-plugin/
tools/test-*.js      见上；add-og-tags.js 注入 OG 标签
docs/                DELIVERY-2.0.md 是真实部署口径；DEPLOY-2.0.md 已过时
```

## 签名算法(stable-json-v1)——改一处要同步三处

去掉 `signature` / `canonical_sha256` / `verify_hint` → 递归按键名排序、无空白 → UTF-8 → Ed25519(签名 hex、公钥 SPKI DER hex)。实现位置：`app/lib/core.js`(签发) · `app/public/assets/verify.js`(浏览器) · `app/public/legacy-downloads/verify-receipt.js`(Node)。

## 前端约定

- 所有交互组件走 `app.js` 的 `modal()` / `toast()` / `api()`，不要手写弹窗或裸 `fetch`(会丢掉 i18n 错误映射和焦点管理)
- 确认/输入弹窗用 `app.js` 的 `confirmBox(msg,{okText,danger})` / `promptBox(msg,{value,placeholder})`(Promise 化;**禁用原生 `confirm()/prompt()/alert()`**——阻塞线程、不可自动化、嵌入场景可能被禁)
- 图标按钮必须有 `aria-label`(可用 `data-i18n-aria="key"` 跟随语言切换)；页面标题层级 h1 → h2，不跳级
- 新 i18n key 同时加 `en` 和 `zh`(`assets/i18n.js`)
- 配色只通过 `:root` token;`--dim2` 是满足 AA 对比度的下限，别再调暗

## 交付规范(2026-12-29 定稿)

每阶段收尾报告(**中文**)必须包含:改动文件清单、新增文件清单、可工作的功能、测试结果、截图、git diff、遗留缺陷、风险报告。

提交、推送、PR 合并、生产部署:项目所有者最终批准后才做。
