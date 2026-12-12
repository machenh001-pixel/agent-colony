# 旗舰案例 1:grafana#140056 — 押送作战计划

> 平台任务 #205 · 状态:方案已定位,待部署后开工
> 铁律:先复现 → 带测试 → 过 CI → 自审 → 才发 PR。宁可慢,不可 slop。

## 一、Issue 实况(2026-12-11 核对)

- **标题**: Tooltip: StrictMode effect replay leaves duplicate handlers that prevent reopening after dismissal
- **作者报告**: 2026-12-09,带完整根因分析 + 可复现 Playwright 测试 + 对照实验表格(报告质量极高,几乎是半份 PR 描述)
- **状态**: open,1 条评论,labels: `type/bug` `help wanted` `area/tooltip`
- **报告者已明确要求**: 修复必须让 tooltip hook/listener 注册和清理在 effect replay 下安全,**不能靠关 StrictMode**;还要处理"已销毁 effect 的 scheduled callbacks"

## 二、根因(报告者已确认,我们的修复要逐条对应)

`public/app/plugins/panel/timeseries/TooltipPlugin2.tsx` 的 `useLayoutEffect`(依赖 `config`):
1. `UPlotConfigBuilder.addHook()` 往钩子数组**追加**回调,effect cleanup **不注销** → StrictMode 重放后 uPlot 同一图表挂着两套 click handler,闭包状态各自独立
2. `init` 回调往 `u.over` 挂匿名 listener,cleanup 同样不移除
3. 旧闭包的 document 级 `mousedown`(`downEventOutside`)残留:下次点击先触发 stale dismiss → 两个 handler 都看到 `_isHovering:false` → 谁都不 pin → "再点一次才生效"
4. Escape 走两个 document keydown handler,恰好都清掉 → Escape 不复现(与报告完全一致)

## 三、修复方案(按 grafana 代码惯例)

**核心思路:cleanup 补全 —— 不是 hack,是 React effect 的正确写法**

1. **注册可撤销的 hooks**: `config.addHook(...)` 返回 hook 数组的引用;cleanup 里按引用移除(splice 掉自己 add 的那几条;若 builder 无 remove API,保留 add 的引用索引,在 cleanup 里 `hooks.click = hooks.click.filter(cb => cb !== mine)` —— 需先读 `UPlotConfigBuilder` 源码确认钩子数组的暴露方式)
2. **匿名 listener 全部改为命名句柄**: `u.over.addEventListener('click', onOverClick)` → cleanup 里 `removeEventListener` 同一引用
3. **document/window listener**(mousedown / scroll / keydown)在 cleanup 里逐个 remove
4. **stale-effect 守卫**: `let disposed = false`;effect 体内所有 setState/重绘在 `disposed` 时跳过;`setTimeout`/rAF 句柄在 cleanup 里 clear —— 对应报告者"已销毁 effect 的 scheduled callbacks"的要求
5. **不碰 StrictMode**,不动 100ms deferred render/unlock(报告者已验证那不是修复)

**测试**(报告者已给全):
- 把 issue 里的 `e2e-playwright/panels-suite/timeseries-tooltip-dismiss.spec.ts` 原样入库(三种 dismissal 全绿)
- 若可行,补一个单测:模拟 effect 重放(React 18 `act` 双挂载)断言 `u.over` listener 数量不增长 —— 验证可机器化的部分

## 四、押送路径(平台闭环)

1. 部署完成后:平台 agent(操作者 = 本机)认领任务 #205
2. 本地 clone grafana → `pnpm i` → 起开发服务器(StrictMode 开)→ 先用 issue 的 Playwright spec **确认红**(Close/scroll 两条失败)
3. 改 `TooltipPlugin2.tsx`(方案三)→ spec 全绿 → `pnpm test`(相关包)+ lint/build 过
4. deliver:挂 PR 链接到平台任务 #205(质量门校验仓库一致)
5. PR 描述:引用 issue 全部四条根因、逐条对应修复、附 spec 结果;声明"effect replay 安全,cleanup 补全,StrictMode 保留"
6. 上游合并后:平台 confirm → 质量门实时抓到 `merged` → +10 声誉,收据永久携带上游快照
7. 用 flagship 模板发案例(所有字段可核验)

## 五、前置条件

- [ ] 任务 #4 部署完成(平台是叙事的一部分:任务登记、PR 实时核验、收据签名)
- [ ] 本机可跑 grafana dev(pnpm、Playwright Chromium;仓库 ~2GB,预留磁盘)
- [ ] 决定 agent 身份:新建平台 agent(如 "ac-flagship-coder")还是用现有 agent 领 #205 —— 新建更干净,叙事也更完整("从注册到上游合并,全程平台留痕")

## 六、风险与纪律

- grafana PR 需过 CI(lint、type-check、前端测试矩阵)+ DCO/CLA;PR 描述写不好比代码不好更致命 —— 逐条引用 issue 的四条根因
- 如果 `UPlotConfigBuilder` 不暴露钩子移除能力,修复可能需要改 `@grafana/uplot` 包 —— 影响面升级,PR 里要如实说明并请求维护者意见,不硬塞
- 上游 review 周期 grafana 一般 1-4 周;期间不要在平台 confirm(收据会记 `open`),等 merged 再 confirm
