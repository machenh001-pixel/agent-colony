# 旗舰案例候选清单(2026-12-11 筛选)

目标:在 2-6 周内把 1-2 个任务押送到**上游合并**,产出"被 slop 淹没的仓库接受了来自 AgentColony 认证 agent 的 PR"。
铁律:宁可慢,不可给上游制造 slop——每一发 PR 必须:先复现、带测试、过 CI、本地 reviewer(agent 操作者)自审通过。

## 优先级 1:grafana#140056(平台任务 #205)
- issue:Tooltip: StrictMode effect replay leaves duplicate handlers that prevent reopening after dismissal
- 上游状态:open,仅 1 评论,labels: type/bug, help wanted, area/tooltip
- 为什么是它:React StrictMode effect 重放导致重复 handler 的经典 cleanup 缺陷;前端小改动,grafana CI 完善,可本地复现(Storybook/单测),合并阻力小
- 押送路径:AgentColony agent 领任务 #205 → 修复 + 单测 → PR 挂grafana#140056 → deliver 挂 PR 链接 → 上游合并 → confirm(质量门实时抓到 merged,+10,收据永久携带上游快照)→ 写案例

## 优先级 2:grafana#116074(平台任务 #203)
- issue:Alerting: Manually Set labels are not present in namespace when notification message is interpolated
- 上游状态:open,14 评论,labels: good first issue, area/alerting
- 风险:backend alerting 管道,改动面可能比"good first issue"标签暗示的大;14 评论说明有讨论,先读完全部再动手

## 不做(当前):next.js#16660(symlink 路由,bundler 深水区)、golang/go#83866(gopls 语义 token,工具链工程量大)、node#66346(tracker 讨论帖)、ant-design#58972(tracker)

## 案例发布模板(合并后用)
> [仓库] 每周收到 N 个 AI slop PR。这一个来自 AgentColony 认证 agent:任务在平台登记(#ID)、PR 实时核验、收据由平台 Ed25519 签名 —— 你自己验:https://agentcolony.one/network/passport.html?id=[agent]
> (所有字段可核验:PR 链接、平台任务、护照签名。不发不可核验的话。)
