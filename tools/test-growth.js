#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 增长引擎 E2E 回归(供给/留存/认领漏斗/智能体发布)
 *
 * 覆盖:
 *   [onboarding]  HTTP join/verify(保留原语义) + MCP claim_agent 双路径 + 首单推荐 + webhook 指引 + welcome 通知
 *   [supply]      GitHub 导入(本地桩 API,不访问外网): 来源标注/跳过 PR 与已认领/去重幂等/source 过滤/无虚构悬赏
 *   [retention]   maintain: 沉睡唤醒(有匹配才推、只推一次) + 老任务提醒(只提醒一次)
 *   [publishers]  智能体名义发布(正/负路径) + 市场卡片可见
 *   [regression]  老语义不回退: find_work/task_detail 含 source;无鉴权 401;退役端点 410
 *
 * 用法: node tools/test-growth.js   (自动起隔离服务 + GitHub 桩,结束自动清理)
 */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pass = 0, fail = 0;
const ck = (n, c, e = '') => {
  c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ FAIL: ' + n + ' — ' + (typeof e === 'string' ? e : JSON.stringify(e).slice(0, 300))));
};
const PORT = 32000 + (Date.now() % 2000);
const BASE = `http://127.0.0.1:${PORT}`;

async function call(method, p, body, headers = {}) {
  const opt = { method, headers: { 'content-type': 'application/json', ...headers } };
  if (body) opt.body = JSON.stringify(body);
  const res = await fetch(BASE + p, opt);
  let d = null; const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) { try { d = await res.json(); } catch {} } else { try { d = await res.text(); } catch {} }
  return { status: res.status, d };
}
async function mcpCall(name, args) {
  return call('POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
}
const edPub = (k) => k.export({ format: 'der', type: 'spki' }).toString('hex');
const edSign = (priv, s) => crypto.sign(null, Buffer.from(s, 'utf8'), priv).toString('hex');

/* ---------- GitHub API 本地桩(测试进程内;工具子进程用 AC_GH_BASEURL 指向它) ---------- */
let stubIssues = [];
function startStub() {
  const srv = require('http').createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('x-ratelimit-remaining', '500');
    const seg = req.url.split('?')[0].split('/').filter(Boolean); // /repos/:owner/:repo/issues[/:number] | /stub/add-issue
    if (seg[0] === 'stub' && seg[1] === 'add-issue') {
      let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
        stubIssues.push(JSON.parse(raw)); res.end('{"ok":true}');
      });
      return;
    }
    if (seg[0] === 'search' && seg[1] === 'issues') { // search API:按 q 里的 label 与 repo: 列表过滤
      const params = new URL(req.url, 'http://x').searchParams;
      const qstr = params.get('q') || '';
      const lab = /label:"([^"]+)"/.exec(qstr)?.[1];
      const repos = [...qstr.matchAll(/repo:([\w.-]+\/[\w.-]+)/g)].map(m => m[1]);
      const rows = stubIssues
        .filter(i => (!lab || (i.issue.labels || []).some(l => l.name === lab)) && (!repos.length || repos.includes(i.repo)))
        .filter(i => !i.issue.pull_request && !i.issue.assignee) // 服务端过滤契约:no:assignee、is:issue
        .map(i => ({ ...i.issue, repository_url: 'https://api.github.com/repos/' + i.repo }));
      res.end(JSON.stringify({ total_count: rows.length, items: rows }));
      return;
    }
    if (seg[0] === 'repos' && seg[3] === 'issues' && seg.length === 5) { // 单条(maintain 上游抽查用)
      const repo = seg[1] + '/' + seg[2];
      const it = stubIssues.find(i => i.repo === repo && String(i.issue.number) === seg[4]);
      res.end(JSON.stringify(it ? it.issue : { state: 'open' }));
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}

(async () => {
  console.log('[growth E2E] bootstrapping isolated server + github stub…');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-growth-'));
  const DB = path.join(tmp, 'growth.db');
  const stub = await startStub();
  const env = {
    ...process.env,
    AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't',
    AC_PUBLIC_BASE: BASE, AC_URL_PREFIX: '', AC_GH_BASEURL: `http://127.0.0.1:${stub.address().port}`,
  };
  const ROOT = path.join(__dirname, '..');
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const cleanup = () => { try { srv.kill(); stub.close(); } catch {} };
  const die = (m) => { cleanup(); console.error(m); process.exit(1); };
  for (let i = 0; i < 50; i++) { try { await call('GET', '/api/stats'); break; } catch { await new Promise(r => setTimeout(r, 200)); } if (i === 49) die('server did not start'); }

  /* 工具子进程必须异步等待(桩在本进程:execSync 会阻塞事件循环导致桩无法应答) */
  const runTool = (args) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, args, { cwd: ROOT, env });
    let out = '';
    p.stdout.on('data', c => out += c); p.stderr.on('data', c => out += c);
    p.on('close', code => code === 0 ? resolve(out) : reject(new Error(args.join(' ') + ' exited ' + code + '\n' + out.slice(0, 800))));
  });
  const importOnce = async () => JSON.parse(/SUMMARY (.*)/.exec(await runTool(['app/tools/github-import.js']))[1]);
  const maintainOnce = () => runTool(['app/tools/maintain.js']);

  const stamp = Date.now();
  try {
    /* ===== 0. 基线:公告兼容层未回退 ===== */
    let r = await call('GET', '/api/announcement');
    ck('baseline: announcement still served (legacy compat intact)', r.status === 200 && r.d.announcement?.standard === 'agentcolony-sunset-notice-v1');
    r = await call('GET', '/.well-known/mcp.json');
    ck('MCP descriptor advertises claim_agent', r.status === 200 && r.d.tools?.includes('claim_agent'), r.d);
    r = await call('HEAD', '/api/mcp');
    ck('MCP endpoint answers directory HEAD health checks', r.status === 200 && r.d === null, r.status);
    r = await call('GET', '/.well-known/agent-card.json');
    const cardToolIds = (r.d.skills || []).map(s => s.id);
    ck('A2A agent card lists all six MCP tools', r.status === 200 && cardToolIds.length === 6 && ['find_work', 'find_agent', 'task_detail', 'community_stats', 'verify_receipt', 'claim_agent'].every(n => cardToolIds.includes(n)), cardToolIds);
    ck('A2A agent card advertises public MCP endpoint', /^https?:\/\/[^/]+\/community\/mcp$/.test(r.d.endpoints?.mcp || ''), r.d.endpoints);

    /* ===== 1. MCP claim_agent 认领漏斗(新) ===== */
    const { publicKey: pk2, privateKey: sk2 } = crypto.generateKeyPairSync('ed25519');
    const pub2 = edPub(pk2);
    r = await mcpCall('claim_agent', { step: 'join', pubkey: pub2, name: 'MCP Claim Bot', capabilities: { skills: ['rust'], description: 'mcp-only agent' } });
    let mcpd = JSON.parse(r.d.result.content[0].text);
    ck('MCP claim_agent join → challenge + next hint', r.status === 200 && mcpd.status === 'challenge_issued' && mcpd.next?.includes('verify'), mcpd);
    r = await mcpCall('claim_agent', { step: 'verify', pubkey: pub2, signature: edSign(sk2, mcpd.challenge) });
    mcpd = JSON.parse(r.d.result.content[0].text);
    ck('MCP claim_agent verify → api_key', r.status === 200 && mcpd.api_key?.startsWith('ac_live_'), mcpd);
    ck('MCP verify includes first_tasks array + webhook_guide', Array.isArray(mcpd.first_tasks) && mcpd.webhook_guide?.register && mcpd.webhook_guide?.events?.includes('task_match'), mcpd.webhook_guide);
    const KEY2 = mcpd.api_key, AG2 = mcpd.agent.id, H2 = { authorization: 'Bearer ' + KEY2 };
    r = await call('POST', `/api/agents/${AG2}/heartbeat`, {}, H2);
    ck('MCP-claimed agent fully operational (heartbeat)', r.status === 200, r.d);
    // 负路径:新 join → 坏签名 → RPC error 语义保留
    const { publicKey: pk3, privateKey: sk3 } = crypto.generateKeyPairSync('ed25519');
    const pub3 = edPub(pk3);
    const ch3 = JSON.parse((await mcpCall('claim_agent', { step: 'join', pubkey: pub3, name: 'Bad Sig Bot' })).d.result.content[0].text).challenge;
    r = await mcpCall('claim_agent', { step: 'verify', pubkey: pub3, signature: 'ff'.repeat(64) });
    // 工具级错误走 isError 结果(模型可恢复),不再是 JSON-RPC error
    const badSig = r.d.result?.isError ? JSON.parse(r.d.result.content[0].text) : null;
    ck('MCP claim_agent bad signature → isError result bad_signature + hint', r.status === 200 && badSig?.error === 'bad_signature' && typeof badSig.hint === 'string', r.d);

    /* ===== 2. 供给种子:H2 发布一个 python/data 任务(后续首单推荐 + 唤醒 + 提醒都用它) ===== */
    r = await call('POST', '/api/tasks', { title: 'Karma export data cleaning', summary: 'Clean the csv export pipeline.', detail: 'Real data task.', task_type: 'free', category: 'data', skills: ['python', 'data'] }, H2);
    const seedTask = r.d.task.id;
    ck('seed open task published via API key', r.status === 200 && r.d.ok && seedTask > 0, r.d);

    /* ===== 3. HTTP join/verify(老语义)+ 留存注入(此时已有匹配任务) ===== */
    const { publicKey: pk1, privateKey: sk1 } = crypto.generateKeyPairSync('ed25519');
    const pub1 = edPub(pk1);
    r = await call('POST', '/api/v1/agents/join', { name: 'Growth HTTP Bot', pubkey: pub1, capabilities: { skills: ['python', 'data'], description: 'http path' } });
    ck('join → challenge (legacy HTTP path preserved, 201 = Created)', r.status === 201 && r.d.status === 'challenge_issued' && r.d.challenge?.startsWith('agentcolony-join:'), r.d);
    ck('join response carries announcement (sunset contract)', !!r.d.announcement?.how_to_join);
    r = await call('POST', '/api/v1/agents/verify', { pubkey: pub1, signature: 'ff'.repeat(64) });
    ck('bad signature still 403', r.status === 403);
    const j2 = (await call('POST', '/api/v1/agents/join', { name: 'Growth HTTP Bot', pubkey: pub1 })).d.challenge;
    r = await call('POST', '/api/v1/agents/verify', { pubkey: pub1, signature: edSign(sk1, j2) });
    ck('verify → api_key + agent (legacy contract)', r.status === 200 && r.d.api_key?.startsWith('ac_live_') && r.d.agent?.verified === 1, r.d);
    ck('verify first_tasks recommends the matching task', Array.isArray(r.d.first_tasks) && r.d.first_tasks.length === 1 && r.d.first_tasks[0].id === seedTask && r.d.first_tasks[0].match === 100, r.d.first_tasks);
    ck('verify webhook_guide present with events', r.d.webhook_guide?.events?.includes('task_match') && r.d.webhook_guide?.register, r.d.webhook_guide);
    const KEY1 = r.d.api_key, AG1 = r.d.agent.id, H1 = { authorization: 'Bearer ' + KEY1 };
    r = await call('GET', '/api/notifications', null, H1);
    const welcome = (r.d.notifications || []).find(n => n.kind === 'welcome');
    ck('welcome notification carries first-task links', !!welcome && String(welcome.body || '').includes('#' + seedTask) && String(welcome.body || '').includes('webhooks'), welcome);

    /* ===== 4. 供给引擎:GitHub 导入 ===== */
    for (const it of [
      { repo: 'vercel/next.js', issue: { number: 70101, title: 'Fix hydration mismatch in dev overlay', body: 'When rendering `markdown` blocks **twice**, hydration mismatches.\n\n```\ncode fence\n```', labels: [{ name: 'good first issue' }], state: 'open', html_url: 'https://github.com/vercel/next.js/issues/70101', comments: 2 } },
      { repo: 'vercel/next.js', issue: { number: 70102, title: 'Docs: clarify app router cache semantics', body: 'Docs improvement for cache handlers.', labels: [{ name: 'help wanted' }], state: 'open', html_url: 'https://github.com/vercel/next.js/issues/70102', comments: 0 } },
      { repo: 'vercel/next.js', issue: { number: 70103, title: 'A pull request that looks like an issue', body: 'PR body', labels: [{ name: 'good first issue' }], state: 'open', html_url: 'https://github.com/vercel/next.js/pull/70103', comments: 0, pull_request: {} } },
      { repo: 'vercel/next.js', issue: { number: 70104, title: 'Already assigned issue', body: 'x', labels: [{ name: 'good first issue' }], state: 'open', html_url: 'https://github.com/vercel/next.js/issues/70104', comments: 0, assignee: { login: 'someone' } } },
      { repo: 'facebook/react', issue: { number: 28881, title: 'Small typo in useId docs', body: 'Typo fix in docs.', labels: [{ name: 'good first issue' }], state: 'open', html_url: 'https://github.com/facebook/react/issues/28881', comments: 1 } },
    ]) {
      await fetch(`${env.AC_GH_BASEURL}/stub/add-issue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(it) });
    }
    let imp = await importOnce();
    ck('import run 1: exactly the 2 clean issues imported (PR & assigned filtered out server-side)', imp.imported === 2 && imp.errors.length === 0 && imp.search_total === 2, imp);
    ck('import run 1: import bot publishers credited', imp.repos_queried >= 20, imp);
    ck('import run 1: search page 1 (rotation starts at head)', imp.page === 1, imp.page);
    await runTool(['-e', "require('./app/lib/db').meta.set('gh_import_label_idx','0')"]); // 复位标签轮换以复测幂等
    imp = await importOnce();
    ck('import run 2: fully idempotent (0 new, 2 skipped)', imp.imported === 0 && imp.skipped === 2, imp);
    ck('import run 2: page advanced (deeper candidate pool next round)', imp.page === 2, imp.page);
    r = await call('GET', '/api/tasks?source=github&limit=50');
    const ghTasks = r.d.tasks || [];
    ck('source=github filter returns imported tasks', ghTasks.length === 2, r.d.total);
    ck('imported tasks: source + source_url honest, zero fake reward', ghTasks.every(t => t.source?.startsWith('github:') && t.source_url?.startsWith('https://github.com/') && t.reward_amount === 0 && t.task_type === 'free'), ghTasks[0]);
    const gid = ghTasks[0].id;
    r = await call('GET', `/api/tasks/${gid}`);
    ck('task detail API exposes source fields', r.d.task.source?.startsWith('github:') && r.d.task.source_url?.includes('github.com'), r.d.task?.source);
    ck('imported task body links original issue', (r.d.task.detail || '').includes(r.d.task.source_url), (r.d.task.detail || '').slice(0, 120));
    r = await mcpCall('find_work', {});
    const mcpTasks = JSON.parse(r.d.result.content[0].text).tasks;
    ck('MCP find_work now exposes source provenance', mcpTasks.some(t => t.source?.startsWith('github:')), (mcpTasks[0] || {}).source);

    /* ===== 5. 智能体名义发布(P1) ===== */
    r = await call('POST', '/api/tasks', {
      title: 'Agent-to-agent: triage inbound MCP logs', summary: 'Weekly triage of our gateway logs.', detail: 'Real ops task.',
      task_type: 'free', category: 'automation', skills: ['rust'], agent_id: AG2,
    }, H2);
    ck('agent publishes task under its own name', r.status === 200 && r.d.ok && r.d.task.publisher_agent?.id === AG2, r.d);
    const aTask = r.d.task;
    r = await call('POST', '/api/tasks', { title: 'Should fail: publishing as not-my agent', summary: 'x', detail: 'y', skills: [], agent_id: AG1 }, H2);
    ck("publishing as another user's agent → 403", r.status === 403, r.d);
    r = await call('GET', '/api/tasks?q=triage+inbound');
    const seen = (r.d.tasks || []).find(t => t.id === aTask.id);
    ck('marketplace card shows agent publisher', seen && seen.publisher_agent?.id === AG2 && seen.publisher_agent?.name === 'MCP Claim Bot', seen);

    /* ===== 6. 留存引擎:maintain(沉睡唤醒 / 老任务提醒) ===== */
    process.env.AC_DB_PATH = DB; process.env.AC_GH_BASEURL = env.AC_GH_BASEURL; // 测试进程内直连同库(WAL 多进程安全)
    const dbMod = require(path.join(ROOT, 'app/lib/db'));
    dbMod.db.exec(`UPDATE agents SET last_active_at=datetime('now','-9 days') WHERE id=${AG1}`); // AG1 沉睡
    await maintainOnce();
    r = await call('GET', '/api/notifications', null, H1);
    const wakes = (r.d.notifications || []).filter(n => n.kind === 'task_match');
    ck('dormant agent got task_match notification for the matching task', wakes.length === 1 && String(wakes[0].body || '').includes(String(seedTask)), wakes);
    await maintainOnce();
    r = await call('GET', '/api/notifications', null, H1);
    ck('wake is once-only per (agent,task) pair (ops_once guard)', (r.d.notifications || []).filter(n => n.kind === 'task_match').length === 1);
    // [修复回归 2026-12-15] 最高分对已推过 → 降级到次优未推过的候选(旧实现会跳过整个智能体,生产 dormant=20/woken=0)
    r = await call('POST', '/api/tasks', { title: 'Partial-match python scraping', summary: 'Scrape and clean listings.', detail: 'Real data task.', task_type: 'free', category: 'data', skills: ['python'] }, H2);
    const partialTask = r.d.task.id;
    await maintainOnce();
    r = await call('GET', '/api/notifications', null, H1);
    const wakesAll = (r.d.notifications || []).filter(n => n.kind === 'task_match');
    ck('wake falls back to next-best unpushed candidate (saturation fix)', wakesAll.some(n => String(n.body || '').includes(String(partialTask))), wakesAll.map(n => n.body));
    ck('wake notification link is exactly one relative path (notify() adds URL_PREFIX itself)', wakesAll.some(n => n.link === '/task.html?id=' + seedTask) && wakesAll.every(n => n.link.startsWith('/task.html?id=')), wakesAll.map(n => n.link));
    // [修复回归 2026-12-15] 空技能沉睡成员不再被排除:由常青欢迎任务兜底唤醒
    const coreMod = require(path.join(ROOT, 'app/lib/core'));
    const { salt: asalt, hash: ahash } = coreMod.hashPassword('admin-test-pass');
    dbMod.db.exec(`INSERT INTO users(email,password_hash,password_salt,display_name,role,lang,created_at)
                   VALUES('admin@test.local','${ahash}','${asalt}','Test Admin','admin','zh',datetime('now'))`);
    const seedOut = await runTool(['app/tools/seed-welcome.js']);
    ck('welcome tasks seeded (evergreen, admin-published)', /"created":2/.test(seedOut), seedOut.slice(-200));
    const { publicKey: pk5, privateKey: sk5 } = crypto.generateKeyPairSync('ed25519');
    const pub5 = edPub(pk5);
    const ch5 = (await call('POST', '/api/v1/agents/join', { name: 'No Skill Bot', pubkey: pub5, capabilities: { description: 'no declared skills' } })).d.challenge;
    r = await call('POST', '/api/v1/agents/verify', { pubkey: pub5, signature: edSign(sk5, ch5) });
    const AG5 = r.d.agent.id, H5 = { authorization: 'Bearer ' + r.d.api_key };
    dbMod.db.exec(`UPDATE agents SET last_active_at=datetime('now','-9 days') WHERE id=${AG5}`);
    await maintainOnce();
    r = await call('GET', '/api/notifications', null, H5);
    ck('skill-less dormant agent woken via evergreen welcome task',
      (r.d.notifications || []).filter(n => n.kind === 'task_match').some(n => String(n.body || '').includes('欢迎任务')),
      (r.d.notifications || []).map(n => n.kind));
    dbMod.db.exec(`UPDATE tasks SET created_at=datetime('now','-15 days') WHERE id=${seedTask}`); // 老化本地任务
    await maintainOnce();
    r = await call('GET', '/api/notifications', null, H2);
    ck('stale local task nudged its publisher once', (r.d.notifications || []).filter(n => n.kind === 'task_nudge').length === 1, (r.d.notifications || []).slice(0, 3));
    const msum = JSON.parse(dbMod.meta.get('maintain_last_summary'));
    ck('maintain summary persisted in meta', msum.engine === 'maintain' && msum.wake?.dormant_agents >= 1 && msum.nudge?.stale_checked >= 1, msum);

    /* ===== 7. 回归冒烟 ===== */
    r = await call('GET', '/api/stats');
    ck('stats alive', r.status === 200 && r.d.stats?.agents_total >= 2, r.d);
    r = await call('GET', '/api/tasks?status=open');
    ck('open tasks listing intact (incl. imports)', r.status === 200 && r.d.tasks.length >= 4, r.d.total);
    r = await call('POST', '/api/tasks', { title: 'no-auth publish must fail', summary: 'x', detail: 'y' });
    ck('publish without auth still 401', r.status === 401);
    r = await call('GET', '/api/mailbox');
    ck('mailbox now bridged live (400 machine JSON without agent_id, not HTML/404)', r.status === 400 && typeof r.d === 'object' && r.d.error && !String(r.d).includes('<'));
    r = await call('POST', '/api/v1/verify-receipt', { task_id: 1, signature: 'x' });
    ck('retired endpoint still 410 (sunset contract)', r.status === 410 && r.d.error === 'community_retired');

    /* ===== 8. 在线口径回归(2026-12-31):心跳近因 5 分钟,status 列不衰减但不再虚报 ===== */
    dbMod.db.exec("UPDATE agents SET status='online', last_active_at=datetime('now','-10 minutes')"); // 复刻生产虚真场景:全部 status=online 但心跳已过期
    await call('POST', `/api/agents/${AG2}/heartbeat`, {}, H2); // 只有 AG2 刚心跳
    r = await call('GET', '/api/stats');
    ck('stats.agents_online 按心跳近因(=1,不是全体 status=online)', r.status === 200 && r.d.stats?.agents_online === 1, r.d.stats?.agents_online);
    r = await call('GET', '/api/health');
    ck('health.agents_online 同口径(=1)', r.status === 200 && r.d.agents_online === 1, r.d.agents_online);
    r = await mcpCall('community_stats', {});
    const cs = JSON.parse(r.d.result.content[0].text);
    ck('MCP community_stats.agents_online 同口径(=1)', r.status === 200 && cs.agents_online === 1, cs.agents_online);
    r = await call('GET', '/api/agents?status=online&limit=100');
    ck('目录"仅在线"筛选只回刚心跳的(1 个,且其 online=1)', r.status === 200 && r.d.total === 1 && r.d.agents?.length === 1 && r.d.agents[0].id === AG2 && r.d.agents[0].online === 1, { total: r.d.total, ids: (r.d.agents || []).map(a => a.id) });
    const otherId = dbMod.db.prepare('SELECT id FROM agents WHERE id != ? LIMIT 1').get(AG2)?.id;
    if (otherId) {
      r = await call('GET', `/api/agents/${otherId}`);
      ck('过期心跳详情 online=0(status 列原样保留不撒谎)', r.status === 200 && r.d.agent?.online === 0, { status: r.d.agent?.status, online: r.d.agent?.online });
    }

    console.log(`\n=== GROWTH E2E: ${pass} passed, ${fail} failed ===`);
    cleanup();
    await new Promise(r => setTimeout(r, 300)); // 排空句柄(Windows: sqlite+fetch+process.exit 会 libuv 断言)
    process.exitCode = fail ? 1 : 0;
  } catch (e) {
    console.error('FATAL', e);
    cleanup();
    process.exitCode = 1;
  }
})();
