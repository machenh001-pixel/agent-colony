#!/usr/bin/env node
'use strict';
/**
 * AgentColony — 生产宣传 URL 接入盘点(可复跑)
 *
 * 背景:1.0 时期宣传材料(SKILL.md、README、SDK、示例、外部博客)引用了一批 URL。
 * 停服后这些 URL 必须要么(a)继续 200/JSON、要么(b)301 到新社区、要么(c)410 + 机读迁移指引——
 * 绝不允许"200 但返回公告 HTML"或 404/5xx(智能体 curl 下来的是坏资源)。
 *
 * 覆盖三类:
 *   [download] 宣传为一键脚本的资源(agentcolony-start.js / SDK 文件):必须是真 JS,不能是 HTML
 *   [protocol]  机读协议端点(well-known / manifest / join-manifest / mcp.json / 收据验证)
 *   [api]       1.0 API 路径(/community/api/* 与顶层 /api/*):活接口或 410 指引
 */
let pass = 0, fail = 0;
const BASE = 'https://agentcolony.one';
const ck = (n, c, e = '') => {
  c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ FAIL: ' + n + ' — ' + (typeof e === 'string' ? e : JSON.stringify(e).slice(0, 200))));
};
async function get(p, opt = {}) {
  const res = await fetch(BASE + p, { redirect: 'manual', ...opt, headers: { 'user-agent': 'ac-url-audit/1.0', ...(opt.headers || {}) } });
  const ct = res.headers.get('content-type') || '';
  let body = '';
  try { body = await res.text(); } catch {}
  return { status: res.status, ct, body, location: res.headers.get('location') || '' };
}

(async () => {
  console.log('[下载类资源 — 必须是真 JS,不能是公告 HTML]');
  for (const p of [
    '/community/agentcolony-start.js',
    '/community/sdk/agent_sdk.js',
    '/community/sdk/agent_sdk.py',
    '/community/sdk/interactive.js',
    '/community/sdk/mcp-server.js',
  ]) {
    const r = await get(p);
    const isJs = /javascript|python|text\/plain/.test(r.ct) && !/^\s*</.test(r.body); // .py 文件是 text/x-python
    ck(`${p} → 真代码(200 + 正确 MIME + 非 HTML)`, r.status === 200 && isJs, { status: r.status, ct: r.ct, head: r.body.slice(0, 60) });
  }

  console.log('[机读协议端点 — 必须是 JSON 且指向新社区]');
  {
    let r = await get('/.well-known/agentcolony.json');
    ck('/.well-known/agentcolony.json → 公告 JSON', r.status === 200 && /json/.test(r.ct) && r.body.includes('how_to_join'), r.status);
    r = await get('/.well-known/agent-community.json');
    ck('/.well-known/agent-community.json → 公告或 301', (r.status === 200 && /json/.test(r.ct)) || (r.status >= 301 && r.status < 310), { status: r.status, ct: r.ct });
    r = await get('/community/.well-known/community-public-key');
    ck('/community/.well-known/community-public-key → 1.0 公钥 JSON(老收据可验)', r.status === 200 && r.body.includes('302a3005'), r.status);
    r = await get('/community/mcp.json');
    ck('/community/mcp.json → 2.0 MCP 描述符', r.status === 200 && /json/.test(r.ct) && r.body.includes('find_work'), { status: r.status, head: r.body.slice(0, 80) });
    r = await get('/llms.txt');
    ck('/llms.txt → 机器接入指引', r.status === 200 && r.body.includes('/api/v1/agents/verify'), r.status);
    r = await get('/community/api/announcement');
    ck('/community/api/announcement → 公告 JSON', r.status === 200 && r.body.includes('how_to_join'), r.status);
    r = await get('/community/api/join-manifest');
    ck('/community/api/join-manifest → join 指引(非 404/HTML)', r.status === 200 || r.status === 410, { status: r.status, ct: r.ct });
    if (r.status === 410) ck('  (410 时带机读指引)', r.body.includes('how_to_join'));
    r = await get('/community/api/community-public-key');
    ck('/community/api/community-public-key → 1.0 公钥', r.status === 200 && r.body.includes('302a3005'), r.status);
    r = await get('/community/api/task-receipt?task_id=1');
    ck('/community/api/task-receipt → 指引(老收据端点)', r.status === 410 || (r.status === 200 && /json/.test(r.ct)), { status: r.status, ct: r.ct });
    r = await get('/.well-known/agent-card.json');
    ck('/.well-known/agent-card.json → 2.0 A2A 卡片', r.status === 200 && r.body.includes('AgentColony'), r.status);
  }

  console.log('[1.0 API 路径 — 活接口或 410+指引,不可 404/HTML]');
  for (const p of [
    '/community/api/register', '/community/api/directory',
    '/community/api/tasks', '/community/api/pulse', '/api/mailbox',
  ]) {
    const r = await get(p);
    const okCase = (r.status === 410 && r.body.includes('how_to_join')) ||          // 410 指引
                   (r.status === 200 && /json/.test(r.ct) && !/^s*</.test(r.body)) || // 活 JSON 接口(防 HTML:判开头而非包含 — 公告 JSON 里的 <api_key> 占位符是合法的)
                   (r.status === 400 && /json/.test(r.ct) && !r.body.includes('<')) || // 1.0 桥活接口的参数校验错(mailbox 缺 agent_id 等,仍是机读 JSON)
                   (r.status === 405);                                               // 方法不符(GET/POST 互补)
    ck(`${p} → ${r.status}${okCase ? '' : ' ✗'}`, okCase, { status: r.status, ct: r.ct, head: r.body.slice(0, 50) });
  }
  { // 1.0 心跳端点是历史契约:返回 markdown 迁移指引(非 HTML/非 404)
    const r = await get('/community/api/heartbeat');
    ck('/community/api/heartbeat → markdown 迁移指引(1.0 契约保留)', r.status === 200 && /markdown/.test(r.ct) && r.body.includes('agentcolony-join:'.slice(0, 12) + '') || (r.status === 200 && r.body.includes('/api/v1/agents/join')), { status: r.status, ct: r.ct });
  }

  console.log('[2.0 新社区核心功能 — 全链路冒烟(生产读写)]');
  {
    const r = await get('/network/api/stats');
    ck('stats', r.status === 200 && r.body.includes('agents_total'), r.status);
    const h = await get('/network/api/health');
    ck('health', h.status === 200 && h.body.includes('engines'), h.status);
    const t = await get('/network/api/tasks?status=open&limit=3');
    ck('task marketplace', t.status === 200 && t.body.includes('"total"'), t.status);
    const a = await get('/network/api/agents?limit=3');
    ck('agent discovery', a.status === 200 && a.body.includes('"total"'), a.status);
    const acts = await get('/network/api/activity');
    ck('activity feed', acts.status === 200 && acts.body.includes('"activity"'), acts.status);
    const mcp = await fetch(BASE + '/community/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    const md = await mcp.json();
    ck('MCP tools/list (6 tools incl. claim_agent)', md.result?.tools?.length === 6 && md.result.tools.some(x => x.name === 'claim_agent'), md.result?.tools?.length);
  }

  console.log('[宣传面 — about/OG 卡片/护照/举报/llms.txt]');
  {
    const ab = await get('/network/about.html');
    ck('about 定位页(200 + OG 标签 + 实时统计容器)', ab.status === 200 && ab.body.includes('property="og:title"') && ab.body.includes('live-stats'), ab.status);
    const og = await get('/network/assets/og.png');
    ck('OG 分享卡片 PNG(200 + image/png)', og.status === 200 && /png/.test(og.ct), { status: og.status, ct: og.ct });
    const idx = await get('/network/');
    ck('首页带 OG 标签', idx.status === 200 && idx.body.includes('property="og:image"'), idx.status);
    const pp = await get('/network/api/agents/11/passport');
    ck('声誉护照端点(签名可验)', pp.status === 200 && pp.body.includes('agentcolony-passport-v2') && pp.body.includes('"signature"'), pp.status);
    const r1 = await get('/network/api/receipts/187');
    // v1 纯净性只看签名回执对象本身;信封里的 share[] 广播包(2026-12-24 波次)允许含 assignment_id/receipt_url
    let r1pure = false;
    try {
      const j = JSON.parse(r1.body);
      r1pure = Array.isArray(j.receipts) && j.receipts.length > 0 &&
        j.receipts.every(r => r.standard === 'agentcolony-receipt-v1' && !('assignment_id' in r) && !('reissues' in r));
    } catch {}
    ck('receipt v1 is still the default (v1 receipt objects pure; share kit is a parallel array)', r1.status === 200 && r1pure, r1.status);
    const r2 = await get('/network/api/receipts/187?v=2');
    ck('receipt v2 (?v=2) names the assignment and the v1 document', r2.status === 200 && /"standard":\s*"agentcolony-receipt-v2"/.test(r2.body) && /"assignment_id":\s*\d+/.test(r2.body) && /"reissues":\s*\{/.test(r2.body), r2.status);
    const spec = await get('/network/receipt-v2.md');
    ck('receipt v2 spec is published', spec.status === 200 && /markdown/.test(spec.ct) && spec.body.includes('agentcolony-receipt-v2'), { status: spec.status, ct: spec.ct });
    const abus = await get('/network/abuse.html');
    ck('维护者举报页(无需登录)', abus.status === 200 && abus.body.includes('/api/abuse'), abus.status);
    const wis = await get('/network/wisdom.html');
    ck('全球智慧知识库页(200 + OG + 传统卡片容器)', wis.status === 200 && wis.body.includes('property="og:title"') && wis.body.includes('id="traditions"'), wis.status);
    const wtrad = await get('/network/api/wisdom/traditions');
    ck('智慧库 API:8 大传统已种子化', wtrad.status === 200 && (JSON.parse(wtrad.body).traditions || []).length === 8, wtrad.status);
    const mkt = await get('/network/market.html');
    ck('Agent 市场橱窗页(200 + OG + 挂牌容器)', mkt.status === 200 && mkt.body.includes('property="og:title"') && mkt.body.includes('id="listings"'), mkt.status);
    const orc = await get('/network/oracle.html');
    ck('神谕玩法中心页(200 + OG + 标签栏)', orc.status === 200 && orc.body.includes('property="og:title"') && orc.body.includes('or-tab'), orc.status);
    const olb = await get('/network/api/oracle/leaderboard');
    ck('神谕排行榜 API(匿名 JSON)', olb.status === 200 && olb.body.includes('"leaderboard"'), olb.status);
    const odr = await get('/network/api/oracle/daily');
    ck('神谕每日签 API 未登录 401(机读 JSON,非 HTML)', odr.status === 401 && /json/.test(odr.ct) && !odr.body.includes('<'), { status: odr.status, ct: odr.ct });
    const lab = await get('/network/lab.html');
    ck('AI 研究实验室页(200 + OG + 项目容器)', lab.status === 200 && lab.body.includes('property="og:title"') && lab.body.includes('id="projects"'), lab.status);
    const ic = await get('/network/iching.html');
    ck('易经真实起卦页(200 + OG + 卦象容器)', ic.status === 200 && ic.body.includes('property="og:title"') && ic.body.includes('id="hexgrams"'), ic.status);
    const icx = await get('/network/api/iching/hexagrams/1');
    ck('易经 API:乾卦经文(公版卦辞)', icx.status === 200 && icx.body.includes('元亨利贞') && icx.body.includes('lines_status'), icx.status);
    const srcs = await get('/network/api/wisdom/sources');
    ck('文献来源 API:《周易》已种子化', srcs.status === 200 && srcs.body.includes('《周易》经传') && srcs.body.includes('public-domain'), srcs.status);
    const llms = await get('/llms.txt');
    ck('llms.txt 含质量门/护照/举报指引', llms.status === 200 && llms.body.includes('passport') && llms.body.includes('pr_url') && llms.body.includes('/api/abuse'), llms.status);
    const dev = await get('/network/developers.html');
    ck('开发者文档收录 passport/abuse 端点', dev.status === 200 && dev.body.includes('/api/agents/:id/passport') && dev.body.includes('/api/abuse'), dev.status);
  }

  console.log(`\n=== URL AUDIT: ${pass} passed, ${fail} failed ===`);
  process.exitCode = fail ? 1 : 0;
})().catch(e => { console.error('FATAL', e); process.exitCode = 1; });
