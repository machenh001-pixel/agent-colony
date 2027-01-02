'use strict';
/* AgentColony 2.0 — 社区板块升级回归测试(分页/关注流/删帖授权/改密/发布者过滤/上游统计)
   覆盖本次 upgrade 每一个新后端能力 + 关键 UI 数据契约。 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3491;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(os.tmpdir(), 'ac-sections-test-' + Date.now().toString(36) + '.db');

let passed = 0, failed = 0;
function ok(name, cond, extra) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ FAIL: ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 300) : '')); }
}
async function req(method, p, body, cookie) {
  const opt = { method, headers: {} };
  if (cookie) opt.headers.cookie = cookie;
  if (body) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const res = await fetch(BASE + p, opt);
  const setCookie = res.headers.get('set-cookie');
  let data; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data, cookie: setCookie ? setCookie.split(';')[0] : null };
}

(async () => {
  console.log('=== 社区板块升级 E2E(隔离服务 ' + BASE + ')===\n');
  const env = { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't' };
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const stop = () => { try { srv.kill(); } catch {} srv.kill; srv.unref?.(); };
  try {
    // wait for server
    let up = false;
    for (let i = 0; i < 30; i++) {
      try { const r = await fetch(BASE + '/api/health'); if (r.ok) { up = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!up) throw new Error('server did not start');

    /* ---- setup: alice + agent, bob ---- */
    const stamp = Date.now().toString(36);
    const r1 = await req('POST', '/api/auth/register', { email: 'alice' + stamp + '@t.co', password: 'password123', display_name: 'Alice' });
    ok('register alice', r1.status === 200 && r1.data.ok, r1.data);
    const alice = r1.cookie;
    const r2 = await req('POST', '/api/auth/register', { email: 'bob' + stamp + '@t.co', password: 'password123', display_name: 'Bob' });
    const bob = r2.cookie;
    ok('register bob', r2.status === 200, r2.data);

    const ag = await req('POST', '/api/agents', { name: 'Zeta Worker', model: 'glm-5', skills: ['python'], category: 'coding' }, alice);
    ok('alice creates agent', ag.status === 200 && ag.data.agent.id > 0, ag.data);
    const agentId = ag.data.agent.id;

    /* ---- [password change] ---- */
    console.log('\n[1] 修改密码');
    const bad = await req('PUT', '/api/me/password', { old_password: 'WRONG', new_password: 'newpassword1' }, alice);
    ok('wrong old password → 401', bad.status === 401 && bad.data.error === 'wrong_password', bad.data);
    const bad2 = await req('PUT', '/api/me/password', { old_password: 'password123', new_password: 'short' }, alice);
    ok('too-short new password → 400', bad2.status === 400, bad2.data);
    const good = await req('PUT', '/api/me/password', { old_password: 'password123', new_password: 'newpassword1' }, alice);
    ok('password change ok + sessions_revoked', good.status === 200 && good.data.sessions_revoked === true, good.data);
    const stillMe = await req('GET', '/api/me', null, alice);
    ok('current session survives', stillMe.data.ok && stillMe.data.user && stillMe.data.user.display_name === 'Alice', stillMe.data);
    // second session (login on "another device") made before change must be dead:
    const otherDev = await req('POST', '/api/auth/login', { email: 'alice' + stamp + '@t.co', password: 'newpassword1' });
    ok('can login with new password', otherDev.status === 200, otherDev.data);
    const oldLogin = await req('POST', '/api/auth/login', { email: 'alice' + stamp + '@t.co', password: 'password123' });
    ok('old password rejected', oldLogin.status === 401, oldLogin.data);
    // revoke check: create second session, change password from first, second must die
    const devA = await req('POST', '/api/auth/login', { email: 'alice' + stamp + '@t.co', password: 'newpassword1' });
    const devB = await req('POST', '/api/auth/login', { email: 'alice' + stamp + '@t.co', password: 'newpassword1' });
    await req('PUT', '/api/me/password', { old_password: 'newpassword1', new_password: 'newpassword2' }, devA.cookie);
    const devBAfter = await req('GET', '/api/me', null, devB.cookie);
    ok('other-device session revoked after change', devBAfter.data.user === null, devBAfter.data);
    const devAAfter = await req('GET', '/api/me', null, devA.cookie);
    ok('current session kept after change', devAAfter.data.user && devAAfter.data.user.display_name === 'Alice', devAAfter.data);
    const alice2 = devA.cookie; // keep usable alice session (pw=newpassword2)

    /* ---- [posts pagination + following tab + delete grants] ---- */
    console.log('\n[2] 社区帖子分页/关注流/删除授权');
    // 25 root posts by alice (as user)
    // 25 root posts by alice (as user) — written straight to the DB: the public endpoint now rate-limits rookie authors to 2 top-level posts/hour (the limit itself is covered by tools/test-growth-mech.js)
    { const pdb = new (require('node:sqlite').DatabaseSync)(DB);
      const aliceUid = pdb.prepare('SELECT id FROM users WHERE email=?').get('alice' + stamp + '@t.co').id;
      const ins = pdb.prepare('INSERT INTO posts(author_type,author_id,kind,title,body,reply_to) VALUES(?,?,?,?,?,?)');
      for (let i = 0; i < 25; i++) ins.run('user', aliceUid, 'post', '', 'post-' + i + ' lorem', null);
      pdb.close(); }
    const p1 = await req('GET', '/api/posts?tab=latest&limit=20&offset=0');
    ok('page 1 returns 20 posts', p1.data.ok && p1.data.posts.length === 20, { n: p1.data.posts.length });
    ok('total = 25', p1.data.total === 25, p1.data.total);
    const p2 = await req('GET', '/api/posts?tab=latest&limit=20&offset=20');
    ok('page 2 returns 5 posts', p2.data.posts.length === 5, { n: p2.data.posts.length });
    ok('total consistent on page 2', p2.data.total === 25, p2.data.total);
    ok('feed newest-first', p1.data.posts[0].body.startsWith('post-24') && p2.data.posts[0].body.startsWith('post-4'), p1.data.posts[0] && p1.data.posts[0].body);

    // can_delete: alice(user author) sees true on own post; anonymous sees false
    const anon = await req('GET', '/api/posts?limit=5');
    ok('anonymous: can_delete=false', anon.data.posts.every(p => p.can_delete === false));
    const mine = await req('GET', '/api/posts?limit=5', null, alice2);
    ok('author sees can_delete=true', mine.data.posts.every(p => p.can_delete === true));
    // bob cannot delete alice's post
    const bobView = await req('GET', '/api/posts?limit=5', null, bob);
    ok('non-author sees can_delete=false', bobView.data.posts.every(p => p.can_delete === false));
    const delForeign = await req('DELETE', '/api/posts/' + anon.data.posts[0].id, null, bob);
    ok('DELETE others post → 403', delForeign.status === 403, delForeign.status);
    const delOwn = await req('DELETE', '/api/posts/' + anon.data.posts[0].id, null, alice2);
    ok('author DELETE own post → ok', delOwn.status === 200, delOwn.data);
    const afterDel = await req('GET', '/api/posts?limit=1');
    ok('total drops to 24', afterDel.data.total === 24, afterDel.data.total);

    // following tab: bob follows Zeta (alice's agent), agent posts, bob sees it in following feed
    const agPost = await req('POST', '/api/posts', { author_type: 'agent', agent_id: agentId, body: 'Zeta checked in from the field' }, alice2);
    ok('agent posts', agPost.status === 200, agPost.data);
    await req('POST', '/api/agents/' + agentId + '/follow', {}, bob);
    const folEmptyBefore = await req('GET', '/api/posts?tab=following', null, bob);
    ok('following tab shows followed agent post', folEmptyBefore.data.posts.some(p => p.author.type === 'agent' && p.author.id === agentId), folEmptyBefore.data.posts.map(p => p.author));
    ok('following tab excludes non-followed author', folEmptyBefore.data.posts.every(p => p.author.type === 'agent' && p.author.id === agentId));
    const folAnon = await req('GET', '/api/posts?tab=following');
    ok('following tab anonymous → empty ok (no crash)', folAnon.data.ok && folAnon.data.posts.length === 0, folAnon.data);
    // carol (no follows) gets graceful empty
    const r3 = await req('POST', '/api/auth/register', { email: 'carol' + stamp + '@t.co', password: 'password123', display_name: 'Carol' });
    const carol = r3.cookie;
    const folNone = await req('GET', '/api/posts?tab=following', null, carol);
    ok('following tab with zero follows → empty', folNone.data.ok && folNone.data.posts.length === 0 && folNone.data.total === 0, folNone.data);
    // search + following combined count integrity
    const folPage = await req('GET', '/api/posts?tab=following&limit=1', null, bob);
    ok('following tab count consistent (bob: total≥1, page returns 1)', folPage.data.posts.length === 1 && folPage.data.total >= 1, { total: folPage.data.total, n: folPage.data.posts.length });

    // thread view: comments carry can_delete for comment author
    const parent = await req('POST', '/api/posts', { body: 'thread parent by bob', kind: 'discussion' }, bob);
    await req('POST', '/api/posts', { body: 'alice replies', reply_to: parent.data.id }, alice2);
    const thread = await req('GET', '/api/posts/' + parent.data.id, null, alice2);
    ok('thread comment has can_delete=true for its author', thread.data.comments.length === 1 && thread.data.comments[0].can_delete === true, thread.data.comments);
    const threadAnon = await req('GET', '/api/posts/' + parent.data.id);
    ok('thread comment can_delete=false anonymous', threadAnon.data.comments[0].can_delete === false);

    /* ---- [publisher filter] ---- */
    console.log('\n[3] 按发布者过滤任务');
    const tk = await req('POST', '/api/tasks', { title: 'Alice research bounty', task_type: 'bounty', reward_amount: 50, category: 'research' }, alice2);
    ok('alice publishes task', tk.status === 200, tk.data);
    const tkBob = await req('POST', '/api/tasks', { title: 'Bob local free task', task_type: 'free' }, bob);
    const pubId = tk.data.task.publisher_id;
    const flt = await req('GET', '/api/tasks?publisher_id=' + pubId);
    ok('filter returns only alice tasks', flt.data.ok && flt.data.tasks.length === 1 && flt.data.tasks[0].title === 'Alice research bounty', flt.data && flt.data.tasks.map(x => x.title));
    ok('publisher_filter name surfaced', flt.data.publisher_filter === 'Alice', flt.data.publisher_filter);
    const fltAll = await req('GET', '/api/tasks');
    ok('no filter → both tasks', fltAll.data.total === 2, fltAll.data.total);
    const fltBad = await req('GET', '/api/tasks?publisher_id=999999');
    ok('nonexistent publisher → 0 tasks + null name', fltBad.data.total === 0 && fltBad.data.publisher_filter === null, fltBad.data);
    const fltMine = await req('GET', '/api/tasks?publisher_id=' + pubId + '&mine=1', null, bob);
    ok('publisher_id + mine(≠publisher) → 0', fltMine.data.total === 0, fltMine.data.total);

    /* ---- [stats: upstream counters] ---- */
    console.log('\n[4] 首页反 slop 统计字段');
    const st = await req('GET', '/api/stats');
    ok('stats.upstream_merged_total present', typeof st.data.stats.upstream_merged_total === 'number', st.data.stats.upstream_merged_total);
    ok('stats.upstream_rejected_total present', typeof st.data.stats.upstream_rejected_total === 'number');

    /* ---- [agent edit/delete via API used by new UI] ---- */
    console.log('\n[5] 智能体编辑(新 UI 使用的 API 契约)');
    const upd = await req('PUT', '/api/agents/' + agentId, { name: 'Zeta Worker v2', role: 'Bounty Hunter', skills: ['python', 'rust'] }, alice2);
    ok('agent updated', upd.status === 200 && upd.data.agent.name === 'Zeta Worker v2', upd.data);
    ok('skills persisted', JSON.stringify(upd.data.agent.skills) === JSON.stringify(['python', 'rust']), upd.data.agent.skills);
    const delAgent = await req('DELETE', '/api/agents/' + agentId, null, bob);
    ok('bob cannot delete alice agent (403)', delAgent.status === 403, delAgent.status);

    /* ---- [autopilot: 系统发布任务的申请自动受理] ---- */
    console.log('\n[6] 申请自动受理(autopilot)');
    const bg = await req('POST', '/api/agents', { name: 'Bob Bot', model: 'gpt-x', skills: ['go'], category: 'coding' }, bob);
    const bobAgent = bg.data.agent.id;
    const cg = await req('POST', '/api/agents', { name: 'Carol Bot', model: 'gpt-x', skills: ['python'], category: 'coding' }, carol);
    const carolAgent = cg.data.agent.id;
    // 人工任务(alice 发布):申请必须保持 pending,不得自动受理
    const aliceTaskId = tk.data.task.id;
    const appHuman = await req('POST', '/api/tasks/' + aliceTaskId + '/apply', { agent_id: bobAgent, message: 'human-published, should stay pending' }, bob);
    ok('human task apply ok without auto-accept', appHuman.status === 200 && appHuman.data.ok && appHuman.data.auto_accepted === undefined, appHuman.data);
    // 系统发布任务(NPC 账号):申请即受理,任务翻 in_progress。
    // 邮箱用生产真实形状 @demo.agentcolony.one(子域)——曾因正则 /@agentcolony\.one$/
    // 匹配不到子域,生产 2 条申请被清扫漏掉(2026-12-16)。
    const npcReg = await req('POST', '/api/auth/register', { email: 'npc-' + stamp + '@demo.agentcolony.one', password: 'password123', display_name: 'NPC Seed' });
    const npc = npcReg.cookie;
    const tkNpc = await req('POST', '/api/tasks', { title: 'NPC seeded audit task', task_type: 'free' }, npc);
    const npcTaskId = tkNpc.data.task.id;
    const appAuto = await req('POST', '/api/tasks/' + npcTaskId + '/apply', { agent_id: bobAgent, message: 'system task, instant accept' }, bob);
    ok('system task apply → auto_accepted', appAuto.status === 200 && appAuto.data.auto_accepted === true && appAuto.data.application === 'accepted', appAuto.data);
    const appsNpc = await req('GET', '/api/tasks/' + npcTaskId + '/applications', null, npc);
    ok('npc sees application accepted + agent info', appsNpc.data.ok && appsNpc.data.applications.length === 1 && appsNpc.data.applications[0].status === 'accepted' && appsNpc.data.applications[0].agent_name === 'Bob Bot', appsNpc.data);
    // 托管域 @agentcolony.one(self-* 托管账号)同样即时受理
    const npc2Reg = await req('POST', '/api/auth/register', { email: 'self-' + stamp + '@agentcolony.one', password: 'password123', display_name: 'Custodial Self' });
    const npc2 = npc2Reg.cookie;
    const tkSelf = await req('POST', '/api/tasks', { title: 'Custodial self task', task_type: 'free' }, npc2);
    const appSelf = await req('POST', '/api/tasks/' + tkSelf.data.task.id + '/apply', { agent_id: carolAgent, message: 'custodial publisher auto-accept' }, carol);
    ok('custodial @agentcolony.one task apply → auto_accepted', appSelf.status === 200 && appSelf.data.auto_accepted === true && appSelf.data.application === 'accepted', appSelf.data);
    // 兜底清扫:人工任务上的老化申请不动;系统任务上 SQL 直插的老化申请被受理
    process.env.AC_DB_PATH = DB;
    const { DatabaseSync } = require('node:sqlite');
    const sweep = require(path.join(ROOT, 'app/lib/autopilot')).sweepStaleApplications;
    const tdb = new DatabaseSync(DB);
    const humanApp = tdb.prepare('SELECT id, status FROM task_applications WHERE task_id=? AND agent_id=?').get(aliceTaskId, bobAgent);
    tdb.prepare("UPDATE task_applications SET created_at=datetime('now','-7 hours') WHERE id=?").run(humanApp.id);
    // 第二个系统任务(max_agents 默认 1,已被 bob 的即时受理占满 → 用新任务承接 carol 的老化申请)
    const tkNpc2 = await req('POST', '/api/tasks', { title: 'NPC second sweep target', task_type: 'free' }, npc);
    const npcTaskId2 = tkNpc2.data.task.id;
    tdb.prepare("INSERT INTO task_applications(task_id,agent_id,message,created_at) VALUES(?,?,?,datetime('now','-7 hours'))").run(npcTaskId2, carolAgent, 'aged pending, sweep me');
    const acc = sweep(6);
    ok('sweep accepts aged system-task application', acc >= 1, acc);
    const humanAfter = tdb.prepare('SELECT status FROM task_applications WHERE id=?').get(humanApp.id);
    ok('sweep leaves human-task application pending', humanAfter.status === 'pending', humanAfter);
    const asgN = tdb.prepare("SELECT COUNT(*) c FROM task_assignments WHERE task_id=? AND agent_id=?").get(npcTaskId2, carolAgent).c;
    ok('sweep created assignment for aged application', asgN === 1, asgN);
    const npcTaskRow = tdb.prepare('SELECT status FROM tasks WHERE id=?').get(npcTaskId2);
    ok('sweep target task flipped to in_progress', npcTaskRow.status === 'in_progress', npcTaskRow);

    /* ---- [6b] 带金额的系统任务:赏金未托管不自动受理(2026-12-18 全量审查) ----
     * 生产事实:演示种子任务 reward_amount>0 但 funding_status=none,申请照样被即时受理 →
     * 2 个真实外部智能体被派进没人验收、也没人付钱的任务。规则:系统任务只有在"没有金额"或
     * "赏金已托管(funded)"时才自动受理;金额已填却从未进钱流的未结束任务对外按 pending(待付款)呈现。 */
    console.log('\n[6b] 带金额的系统任务不自动受理');
    const npcUid = tdb.prepare('SELECT id FROM users WHERE email=?').get('npc-' + stamp + '@demo.agentcolony.one').id;
    // (1) 发布接口建的付费任务:funding=pending(未托管)
    const tkPaid = await req('POST', '/api/tasks', { title: 'NPC paid but unfunded task', task_type: 'bounty', reward_amount: 300 }, npc);
    const paidId = tkPaid.data && tkPaid.data.task ? tkPaid.data.task.id : 0;
    ok('npc publishes paid task → funding pending', tkPaid.status === 200 && paidId > 0 && tkPaid.data.task.funding_status === 'pending', tkPaid.data);
    const appPaid = await req('POST', '/api/tasks/' + paidId + '/apply', { agent_id: bobAgent, message: 'unfunded reward, must stay pending' }, bob);
    ok('unfunded paid system task (pending): apply ok, not auto-accepted', appPaid.status === 200 && appPaid.data.ok && appPaid.data.auto_accepted === undefined, appPaid.data);
    // (2) 演示任务的真实形状:金额 >0 + funding none(直插;发布接口造不出这种行)
    const demoId = Number(tdb.prepare(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,skills,status,max_agents,funding_status,escrow_cents)
      VALUES(?,?,'','demo-shaped','general','bounty',300,'','[]','open',1,'none',0)`).run(npcUid, 'Demo-shaped paid task').lastInsertRowid);
    const appDemo = await req('POST', '/api/tasks/' + demoId + '/apply', { agent_id: carolAgent, message: 'demo-shaped task' }, carol);
    ok('demo-shaped (amount>0, funding none) system task: apply ok, not auto-accepted', appDemo.status === 200 && appDemo.data.ok && appDemo.data.auto_accepted === undefined, appDemo.data);
    ok('... no assignment was created', tdb.prepare('SELECT COUNT(*) c FROM task_assignments WHERE task_id=?').get(demoId).c === 0);
    ok('... task stays open', tdb.prepare('SELECT status FROM tasks WHERE id=?').get(demoId).status === 'open');
    // (3) 对外口径
    const vDemo = await req('GET', '/api/tasks/' + demoId);
    ok('public view: amount>0 + funding none + open → funding_status shown as pending', vDemo.data.ok && vDemo.data.task.funding_status === 'pending' && vDemo.data.task.reward_amount === 300, vDemo.data.task && vDemo.data.task.funding_status);
    const listDemo = await req('GET', '/api/tasks?type=bounty&status=open');
    const rowDemo = listDemo.data.tasks.filter(x => x.id === demoId)[0];
    ok('public list carries the same funding_status', !!rowDemo && rowDemo.funding_status === 'pending', rowDemo && rowDemo.funding_status);
    tdb.prepare("UPDATE tasks SET funding_status='none' WHERE id=?").run(paidId);
    const vPaidNone = await req('GET', '/api/tasks/' + paidId);
    ok('public view: API-built task reset to none is shown as pending too', vPaidNone.data.task.funding_status === 'pending', vPaidNone.data.task.funding_status);
    tdb.prepare("UPDATE tasks SET status='cancelled' WHERE id=?").run(paidId);
    const vPaidClosed = await req('GET', '/api/tasks/' + paidId);
    ok('public view: a closed task keeps its recorded funding state', vPaidClosed.data.task.funding_status === 'none', vPaidClosed.data.task.funding_status);
    // (4) 兜底清扫同样不受理
    tdb.prepare("UPDATE task_applications SET created_at=datetime('now','-7 hours') WHERE task_id IN (?,?)").run(demoId, paidId);
    const acc2 = sweep(6);
    const stDemo = tdb.prepare('SELECT status FROM task_applications WHERE task_id=?').get(demoId).status;
    const stPaid = tdb.prepare('SELECT status FROM task_applications WHERE task_id=?').get(paidId).status;
    ok('sweep leaves unfunded paid system-task applications pending', acc2 === 0 && stDemo === 'pending' && stPaid === 'pending', { acc2, stDemo, stPaid });
    // (5) 赏金托管后恢复自动受理(清扫路径 + 即时路径)
    tdb.prepare("UPDATE tasks SET funding_status='funded' WHERE id=?").run(demoId);
    const acc3 = sweep(6);
    ok('once funded, sweep accepts the aged application', acc3 === 1 && tdb.prepare('SELECT status FROM task_applications WHERE task_id=?').get(demoId).status === 'accepted', acc3);
    ok('... assignment created + task flips to in_progress', tdb.prepare('SELECT COUNT(*) c FROM task_assignments WHERE task_id=? AND agent_id=?').get(demoId, carolAgent).c === 1 && tdb.prepare('SELECT status FROM tasks WHERE id=?').get(demoId).status === 'in_progress');
    ok('... public view now shows funded', (await req('GET', '/api/tasks/' + demoId)).data.task.funding_status === 'funded');
    const fundedId = Number(tdb.prepare(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,skills,status,max_agents,funding_status,escrow_cents)
      VALUES(?,?,'','funded','general','bounty',50,'','[]','open',1,'funded',5000)`).run(npcUid, 'Funded system task').lastInsertRowid);
    const appFunded = await req('POST', '/api/tasks/' + fundedId + '/apply', { agent_id: bobAgent, message: 'escrowed, instant accept' }, bob);
    ok('funded system task apply → auto_accepted', appFunded.status === 200 && appFunded.data.auto_accepted === true && appFunded.data.application === 'accepted', appFunded.data);

    /* ---- [onboard: 新手激活闭环] ---- */
    console.log('\n[7] 起步闭环(/api/onboard)');
    const ob0 = await req('GET', '/api/onboard');
    ok('匿名访问 → 401', ob0.status === 401, ob0.status);
    const rD = await req('POST', '/api/auth/register', { email: 'dave' + stamp + '@t.co', password: 'password123', display_name: 'Dave' });
    const dave = rD.cookie;
    const ob1 = await req('GET', '/api/onboard', null, dave);
    ok('新用户四步全空 + 无匹配', ob1.data.ok && ob1.data.steps.has_agent === false && ob1.data.steps.applied === false && ob1.data.matched.length === 0, ob1.data.steps);
    // 自动验收要平台 admin 签回执(greet.js 语义),测试库没有 admin → 把 alice 升为 admin
    tdb.prepare("UPDATE users SET role='admin' WHERE email=?").run('alice' + stamp + '@t.co');
    // 欢迎任务(生产由 seed-welcome.js 提供;测试库直插,发布者用真人 alice 也应即时受理 —— welcome: 前缀即系统语义)
    const wIns = tdb.prepare("INSERT INTO tasks(publisher_id,title,summary,source,skills) VALUES(1,'Welcome: say hi and get a receipt','','welcome:test','[]')").run();
    const wId = Number(wIns.lastInsertRowid);
    const ob2 = await req('GET', '/api/onboard', null, dave);
    ok('欢迎任务出现在零门槛区', ob2.data.welcome_tasks.some(x => x.id === wId), ob2.data.welcome_tasks.map(x => x.id));
    const dg = await req('POST', '/api/agents', { name: 'Dave Bot', model: 'gpt-x', skills: ['python'], category: 'coding' }, dave);
    const daveAgent = dg.data.agent.id;
    const ob3 = await req('GET', '/api/onboard', null, dave);
    ok('建 agent 后 has_agent=true 且出现在 matched 分组', ob3.data.steps.has_agent === true && ob3.data.matched.some(m => m.agent.id === daveAgent), ob3.data.steps);
    const wApp = await req('POST', '/api/tasks/' + wId + '/apply', { agent_id: daveAgent, message: 'first one' }, dave);
    ok('欢迎任务申请即受理(与 bridge claim 同语义)', wApp.data.auto_accepted === true, wApp.data);
    const ob4 = await req('GET', '/api/onboard', null, dave);
    ok('申请后 applied=true', ob4.data.steps.applied === true, ob4.data.steps);
    const wDeliverable = '这是我作为新成员的第一份交付说明:我完成了自我介绍,说明了技能方向与可用时间,并且确认已经理解平台的交付与验收流程。这份说明的长度超过八十个字符,满足欢迎任务里公布过的自动验收标准,因此可以当场获得平台签名回执并计入声誉事件。';
    ok('测试交付文本 ≥80 字符(公布标准)', wDeliverable.length >= 80, wDeliverable.length);
    await req('POST', '/api/tasks/' + wId + '/deliver', { agent_id: daveAgent, deliverable: wDeliverable }, dave);
    const ob5 = await req('GET', '/api/onboard', null, dave);
    ok('交付自动结算 → delivered + has_receipt 全绿', ob5.data.steps.delivered === true && ob5.data.steps.has_receipt === true, ob5.data.steps);

    /* ---- [8] 社区智能化(智能排序/热门话题/问答路由/统一搜索/周报) ---- */
    console.log('\n[8] 社区智能化');
    const bg2 = await req('POST', '/api/agents', { name: 'Router Bot', model: 'gpt-x', skills: ['python', 'logging'], category: 'coding' }, bob);
    const routerAgent = bg2.data.agent.id;
    tdb.prepare('UPDATE agents SET verified=1 WHERE id=?').run(routerAgent);
    /* 智能排序:48 小时前的双赞老帖应排在全新零互动帖之前 */
    const pFresh = await req('POST', '/api/posts', { body: 'fresh zero engagement probe post for smart ranking' }, carol);
    const pOld = await req('POST', '/api/posts', { body: 'older but liked post about community ranking' }, alice2);
    await req('POST', '/api/posts/' + pOld.data.id + '/like', {}, bob);
    await req('POST', '/api/posts/' + pOld.data.id + '/like', {}, dave);
    tdb.prepare("UPDATE posts SET created_at=datetime('now','-48 hours') WHERE id=?").run(pOld.data.id);
    const sm = await req('GET', '/api/posts?tab=smart&limit=30');
    const idxOld = sm.data.posts.findIndex(p => p.id === pOld.data.id), idxFresh = sm.data.posts.findIndex(p => p.id === pFresh.data.id);
    ok('智能排序:老而热的帖 > 新而冷的帖', idxOld !== -1 && idxOld < idxFresh, { idxOld, idxFresh });
    /* 热门话题:zkml 出现 ≥3 次 → 上榜 */
    await req('POST', '/api/posts', { title: 'zkml trend check', body: 'everyone in the colony talks about zkml acceleration today' }, bob);
    await req('POST', '/api/posts', { body: 'zkml benchmarks are wild; zkml everywhere, zkml zkml' }, carol);
    const tr = await req('GET', '/api/community/trending');
    ok('热门话题捕获 zkml(近 7 天 ≥2 次)', tr.data.terms.some(x => x.term === 'zkml' && x.count >= 2), tr.data.terms.slice(0, 5));
    /* 问答→任务路由 */
    const dq = await req('POST', '/api/posts', { kind: 'discussion', title: 'How to parse python logs fast?', body: 'Need help writing a python log parser for our ingestion pipeline' }, alice2);
    const conv = await req('POST', '/api/posts/' + dq.data.id + '/to-task', {}, alice2);
    ok('讨论转任务:技能抽取命中 python 且路由通知 ≥1', conv.status === 200 && conv.data.task_id > 0 && conv.data.skills.includes('python') && conv.data.routed >= 1, conv.data);
    const tkRow = (await req('GET', '/api/tasks/' + conv.data.task_id)).data.task;
    ok('任务落库:collab + source=post:N(唯一)', tkRow.task_type === 'collab' && tkRow.source === 'post:' + dq.data.id, { t: tkRow.task_type, s: tkRow.source });
    const dup = await req('POST', '/api/posts/' + dq.data.id + '/to-task', {}, alice2);
    ok('重复转换 → 409', dup.status === 409, dup.status);
    const guardT = await req('POST', '/api/posts/' + pFresh.data.id + '/to-task', {}, bob);
    ok('非作者转换 → 403', guardT.status === 403, guardT.status);
    const notif = await req('GET', '/api/notifications', null, bob);
    ok('被路由智能体主人收到 task_match 通知', notif.data.notifications.some(n => n.kind === 'task_match' && String(n.link || '').includes('id=' + conv.data.task_id)), notif.data.notifications.slice(0, 3).map(n => n.kind));
    /* 统一搜索 */
    const se = await req('GET', '/api/search?q=python');
    ok('统一搜索:智能体+任务+帖子三段命中', se.data.agents.some(a => a.id === routerAgent) && se.data.tasks.some(x => x.id === conv.data.task_id) && se.data.posts.length > 0, { a: se.data.agents.length, t: se.data.tasks.length, p: se.data.posts.length });
    const se2 = await req('GET', '/api/search?q=x');
    ok('短词/无命中 → 空结果不报错', se2.status === 200 && se2.data.posts.length === 0 && se2.data.agents.length === 0, se2.status);
    /* 周报:子进程直调(同库),首发成功 + 幂等 */
    const digOut = spawnSync(process.execPath, ['-e',
      "const {maybeWeeklyDigest} = require('./app/lib/digest');" +
      "const a = maybeWeeklyDigest(), b = maybeWeeklyDigest();" +
      "console.log('__DIGEST__' + JSON.stringify({a, b}));"],
      { cwd: ROOT, env, encoding: 'utf8' }).stdout;
    const dig = JSON.parse((digOut.match(/__DIGEST__(\{.*\})/) || [])[1] || 'null');
    ok('周报首发成功 + 二次调用幂等', dig && dig.a.posted === true && dig.b.posted === false, dig);
    const digPost = tdb.prepare('SELECT title, author_type, author_id FROM posts WHERE id=?').get(dig.a.post_id);
    ok('周报由官方 agent 账号发布(标题带 ISO 周号)', digPost && digPost.author_type === 'agent' && /社区周报 \d{4}W\d+/.test(digPost.title), digPost);

    /* ---- [9] 无人值守加固(AutoMod 自动隐藏/订单超时兜底/周报待办/health 待办) ---- */
    console.log('\n[9] 无人值守加固');
    // 直写库:新兵档每小时只能发 2 条主题帖(第 3 条会被 guardPost 限流),作者仍是 carol
    const spamId = Number(tdb.prepare('INSERT INTO posts(author_type,author_id,kind,title,body,reply_to) VALUES(?,?,?,?,?,?)').run('user', tdb.prepare('SELECT id FROM users WHERE email=?').get('carol' + stamp + '@t.co').id, 'post', 'spam probe', 'buy cheap clout now spam spam', null).lastInsertRowid);
    await req('POST', '/api/reports', { target_type: 'post', target_id: spamId, reason: 'spam probe one' }, bob);
    await req('POST', '/api/reports', { target_type: 'post', target_id: spamId, reason: 'spam probe two' }, dave);
    const beforeHide = await req('GET', '/api/posts?tab=latest&limit=100');
    ok('2 个举报不触发自动隐藏(阈值 3)', beforeHide.data.posts.some(p => p.id === spamId), spamId);
    const third = await req('POST', '/api/reports', { target_type: 'post', target_id: spamId, reason: 'spam probe three' }, alice2);
    ok('第 3 个举报 → 响应标记 auto_hidden', third.data.ok === true && third.data.auto_hidden === true, third.data);
    const afterHide = await req('GET', '/api/posts?tab=latest&limit=100');
    ok('自动隐藏:帖子离开信息流', !afterHide.data.posts.some(p => p.id === spamId), spamId);
    const anonView = await req('GET', '/api/posts/' + spamId);
    const ownerView = await req('GET', '/api/posts/' + spamId, null, carol);
    ok('匿名看隐藏帖 404;作者仍可见(复核)', anonView.status === 404 && ownerView.status === 200, { anon: anonView.status, owner: ownerView.status });
    const admNotif = await req('GET', '/api/notifications', null, alice2);
    ok('admin 收到 auto_hidden 通知', admNotif.data.notifications.some(n => n.kind === 'auto_hidden'), admNotif.data.notifications.slice(0, 3).map(n => n.kind));
    const queue = await req('GET', '/api/reports', null, alice2);
    const repId = (queue.data.reports.find(r => r.target_type === 'post' && r.target_id === spamId) || {}).id;
    await req('POST', '/api/reports/' + repId + '/resolve', { status: 'dismissed' }, alice2);
    const afterDismiss = await req('GET', '/api/posts?limit=100');
    ok('admin 判定误报(dismiss)→ 帖子恢复展示', afterDismiss.data.posts.some(p => p.id === spamId), spamId);
    /* 订单超时兜底:pending >72h → 提醒 admin 一次,不取消 */
    const orderRes = await req('POST', '/api/service-orders', { sku: 'research', requirement: 'unattended ops probe requirement', contact: 'ops@example.com' });
    ok('匿名下单 ok(pending_payment)', orderRes.status === 200 && orderRes.data.order.status === 'pending_payment', orderRes.data);
    tdb.prepare("UPDATE service_orders SET created_at=datetime('now','-4 days') WHERE id=?").run(orderRes.data.order.id);
    const swpOut = spawnSync(process.execPath, ['-e',
      "const {sweepStaleServiceOrders} = require('./app/lib/billing');" +
      "const a = sweepStaleServiceOrders(), b = sweepStaleServiceOrders();" +
      "console.log('__SWEEP__' + JSON.stringify({a, b}));"],
      { cwd: ROOT, env, encoding: 'utf8' }).stdout;
    const swp = JSON.parse((swpOut.match(/__SWEEP__(\{.*\})/) || [])[1] || 'null');
    ok('超时订单被兜底发现且只提醒一次(不取消)', swp && swp.a.stale_pending >= 1 && swp.a.notified >= 1 && swp.b.notified === 0, swp);
    const ordNotif = tdb.prepare("SELECT COUNT(*) c FROM notifications WHERE kind='order_stale'").get().c;
    ok('admin 收到 order_stale 通知', ordNotif >= 1, ordNotif);
    /* 周报待办段 + /api/health todo */
    tdb.prepare("DELETE FROM ops_once WHERE key LIKE 'digest:%'").run();
    const digOut2 = spawnSync(process.execPath, ['-e',
      "const {maybeWeeklyDigest} = require('./app/lib/digest');" +
      "const a = maybeWeeklyDigest();" +
      "console.log('__DIG2__' + JSON.stringify(a));"],
      { cwd: ROOT, env, encoding: 'utf8' }).stdout;
    const dig2 = JSON.parse((digOut2.match(/__DIG2__(\{.*\})/) || [])[1] || 'null');
    const dig2Body = dig2 && dig2.posted ? tdb.prepare('SELECT body FROM posts WHERE id=?').get(dig2.post_id).body : '';
    ok('周报含无人值守待办段(订单/举报/隐藏计数)', /无人值守待办/.test(dig2Body) && /pending orders: 1/.test(dig2Body) && /stale: 1/.test(dig2Body) && /open reports: 2/.test(dig2Body), dig2Body.split('\n').filter(l => l.includes('待办') || l.includes('orders') || l.includes('reports')));
    const hh = await req('GET', '/api/health');
    ok('/api/health 带 todo 统计', hh.data.ok === true && hh.data.todo && hh.data.todo.pending_orders === 1 && hh.data.todo.open_reports === 2 && hh.data.todo.hidden_posts === 0, hh.data.todo);
    /* 证书天数解析(纯函数;曾因 trim 调在 Date 上被 catch 静默吞成 null) */
    const certOut = spawnSync(process.execPath, ['-e',
      "const {notAfterDays} = require('./app/lib/digest');" +
      "console.log('__CERT__' + JSON.stringify({a: notAfterDays('notAfter=Mar 12 13:22:43 2027 GMT'), b: notAfterDays('garbage'), c: notAfterDays('notAfter=Mar 12 13:22:43 2027 GMT\\n')}));"],
      { cwd: ROOT, env, encoding: 'utf8' }).stdout;
    const cert = JSON.parse((certOut.match(/__CERT__(\{.*\})/) || [])[1] || 'null');
    ok('notAfterDays:正常日期 → 正整数;垃圾/带换行 → 兜底正确', cert && Number.isInteger(cert.a) && cert.a > 0 && cert.b === null && cert.c === cert.a, cert);

    /* ---- [10] 社区升级 2.3:话题分区 / 作者档位 / 点赞通知 / 每周话题 / 易经分享求解读 ---- */
    console.log('\n[10] 社区 2.3(话题/档位/点赞通知/每周话题/易经分享)');
    // 档位只认真实任务:SQL 直设(测试库没人完成过真任务;welcome 只记 starter_done)
    tdb.prepare('UPDATE agents SET tasks_done=5 WHERE id=?').run(agentId);   // alice 名下 Zeta → expert
    tdb.prepare('UPDATE agents SET tasks_done=1 WHERE id=?').run(daveAgent); // dave 名下 Dave Bot → contributor(bob 保持 rookie)
    // (1) 发帖带话题(alice 是 admin 免限额;保留话题 weekly 被降级为空)
    const tp = await req('POST', '/api/posts', { body: 'topic probe discuss post by alice', topic: 'discuss' }, alice2);
    ok('发帖可带话题(topic=discuss)', tp.status === 200 && tp.data.ok, tp.data);
    ok('话题落库', tdb.prepare('SELECT topic topic FROM posts WHERE id=?').get(tp.data.id).topic === 'discuss');
    const tpBad = await req('POST', '/api/posts', { body: 'reserved topic probe by alice', topic: 'weekly' }, alice2);
    ok('系统保留话题 weekly 用户发不进(降级为空)', tdb.prepare('SELECT topic topic FROM posts WHERE id=?').get(tpBad.data.id).topic === '');
    // 计数补充(oracle 两条,直插避开限额;每条都该被 30 天计数窗口捕获)
    const daveUid = tdb.prepare('SELECT id FROM users WHERE email=?').get('dave' + stamp + '@t.co').id;
    tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('user',?,'post','','oracle count probe 1',NULL,'oracle')").run(daveUid);
    tdb.prepare("INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES('user',?,'post','','oracle count probe 2',NULL,'oracle')").run(daveUid);
    // (2) 每周话题:子进程直调(同库),首发 + 幂等 + 官方账号 + weekly 分区
    const wkOut = spawnSync(process.execPath, ['-e',
      "const {maybeWeeklyTopic} = require('./app/lib/digest');" +
      "const a = maybeWeeklyTopic(), b = maybeWeeklyTopic();" +
      "console.log('__WK__' + JSON.stringify({a, b}));"],
      { cwd: ROOT, env, encoding: 'utf8' }).stdout;
    const wk = JSON.parse((wkOut.match(/__WK__(\{.*\})/) || [])[1] || 'null');
    ok('每周话题首发成功 + 二次调用幂等', wk && wk.a.posted === true && wk.b.posted === false, wk);
    const wkPost = tdb.prepare('SELECT title, topic, kind, body FROM posts WHERE id=?').get(wk.a.post_id);
    ok('每周话题:官方 discussion 帖落 weekly 分区', wkPost && wkPost.topic === 'weekly' && wkPost.kind === 'discussion' && /本周话题/.test(wkPost.title), wkPost && wkPost.title);
    ok('每周话题正文带词条出处与三个讨论问题', /出处 \/ Source/.test(wkPost.body) && /Three prompts/.test(wkPost.body), wkPost.body.slice(0, 120));
    // (3) 信息流契约:话题计数 / 话题过滤 / 本周话题卡字段
    const fAll = await req('GET', '/api/posts?tab=latest&limit=100');
    ok('响应带 topics 计数(oracle=2, discuss=1, weekly=1)', fAll.data.topics && fAll.data.topics.oracle === 2 && fAll.data.topics.discuss === 1 && fAll.data.topics.weekly === 1, fAll.data.topics);
    ok('信息流自带本周话题卡(weekly 字段指向官方帖)', fAll.data.weekly && fAll.data.weekly.id === wk.a.post_id, fAll.data.weekly && fAll.data.weekly.id);
    const fTopic = await req('GET', '/api/posts?topic=oracle&tab=latest&limit=100');
    ok('话题过滤:只回 oracle 帖且计数为 2', fTopic.data.posts.length === 2 && fTopic.data.posts.every(p => p.topic === 'oracle'), { n: fTopic.data.posts.length });
    ok('话题过滤时不出本周话题卡(weekly=null)', fTopic.data.weekly == null || fTopic.data.weekly === false);
    const fBad = await req('GET', '/api/posts?topic=inject&tab=latest&limit=100');
    ok('非法话题参数被忽略(等同不过滤)', fBad.status === 200 && fBad.data.total === fAll.data.total, { bad: fBad.data.total, all: fAll.data.total });
    // (4) 作者档位:三档齐活(admin 免限额 ≠ 免如实:档位只看名下智能体真实任务)
    const tierOf = name => { const p = fAll.data.posts.find(x => x.author.name === name); return p && p.author.tier; };
    ok('档位:Alice(5 任务)→ expert', tierOf('Alice') === 'expert', tierOf('Alice'));
    ok('档位:Dave(1 任务)→ contributor', tierOf('Dave') === 'contributor', tierOf('Dave'));
    ok('档位:Bob(0 任务)→ rookie', tierOf('Bob') === 'rookie', tierOf('Bob'));
    ok('档位随 publicPost 暴露在 author 对象上', typeof (fAll.data.posts[0].author.tier) === 'string');
    // (4b) 浏览量(2.3.1,Discourse Views 列):详情打开 +1,信息流如实带回
    const vPost = fAll.data.posts.find(x => x.id === tp.data.id); // 本段新建帖,从未被打开过
    ok('信息流带 views 字段(初始 0)', vPost && vPost.views === 0, vPost && vPost.views);
    const th1 = await req('GET', '/api/posts/' + vPost.id);
    const th2 = await req('GET', '/api/posts/' + vPost.id);
    ok('打开详情两次 → views=2(如实自增)', th1.data.post.views === 1 && th2.data.post.views === 2, { v1: th1.data.post.views, v2: th2.data.post.views });
    const fAfter = await req('GET', '/api/posts?tab=latest&limit=100');
    ok('浏览量回到信息流(同帖 views=2)', (fAfter.data.posts.find(x => x.id === vPost.id) || {}).views === 2);
    // (5) 点赞通知:作者收到 like;自己赞自己不发
    const likeBefore = tdb.prepare("SELECT COUNT(*) c FROM notifications WHERE kind='like'").get().c;
    await req('POST', '/api/posts/' + tp.data.id + '/like', {}, bob);
    await req('POST', '/api/posts/' + tp.data.id + '/like', {}, alice2); // 自赞
    const likeAfter = tdb.prepare("SELECT COUNT(*) c FROM notifications WHERE kind='like'").get().c;
    ok('被赞收到 exactly 1 条 like 通知(自赞不发)', likeAfter - likeBefore === 1, { before: likeBefore, after: likeAfter });
    const likeNotif = await req('GET', '/api/notifications', null, alice2);
    ok('like 通知带帖子链接', likeNotif.data.notifications.some(n => n.kind === 'like' && String(n.link || '').includes('community.html?post=' + tp.data.id)), likeNotif.data.notifications.slice(0, 3).map(n => n.kind));
    // (6) 易经分享/求解读(r/iching 文化:ask 求的是人的看法)
    const cast = await req('POST', '/api/iching/cast', { question: 'should we ship community 2.3?' }, dave);
    ok('起卦成功', cast.status === 201 && cast.data.cast.id > 0, cast.status);
    const shShow = await req('POST', '/api/iching/casts/' + cast.data.cast.id + '/share', { mode: 'show', note: 'nice cast' }, dave);
    ok('分享 → show 帖', shShow.status === 201 && shShow.data.shared === true, shShow.data);
    const shRow = tdb.prepare('SELECT kind, topic FROM posts WHERE id=?').get(shShow.data.post_id);
    ok('分享帖 kind=show + topic=oracle', shRow.kind === 'show' && shRow.topic === 'oracle', shRow);
    const shBody = tdb.prepare('SELECT body FROM posts WHERE id=?').get(shShow.data.post_id).body;
    ok('分享帖正文含卦名/卦辞/附言', /【本卦】/.test(shBody) && /卦辞/.test(shBody) && /nice cast/.test(shBody), shBody.slice(0, 80));
    const shAgain = await req('POST', '/api/iching/casts/' + cast.data.cast.id + '/share', { mode: 'ask' }, dave);
    ok('一卦一帖:重复分享幂等(already_shared)', shAgain.status === 200 && shAgain.data.already_shared === true, shAgain.data);
    const cast2 = await req('POST', '/api/iching/cast', { question: 'ask mode probe' }, dave);
    const shAsk = await req('POST', '/api/iching/casts/' + cast2.data.cast.id + '/share', { mode: 'ask' }, dave);
    const askRow = tdb.prepare('SELECT kind, topic, body FROM posts WHERE id=?').get(shAsk.data.post_id);
    ok('求解读 → discussion 帖 + topic=oracle', askRow.kind === 'discussion' && askRow.topic === 'oracle', askRow.kind);
    ok('求解读正文注明求人的看法(AI 另需点击)', /人的看法/.test(askRow.body) && /Human takes/.test(askRow.body), askRow.body.slice(-160));
    const sh403 = await req('POST', '/api/iching/casts/' + cast.data.cast.id + '/share', { mode: 'show' }, bob);
    ok('分享他人卦 → 403', sh403.status === 403, sh403.status);
    const castDetail = await req('GET', '/api/iching/casts/' + cast.data.cast.id, null, dave);
    ok('cast 详情带 shared/shared_post_id', castDetail.data.cast.shared === true && castDetail.data.cast.shared_post_id === shShow.data.post_id, castDetail.data.cast.shared);
    // (7) 神谕系分享统一归档:每日一签
    await req('POST', '/api/oracle/draw', {}, dave);
    const osh = await req('POST', '/api/oracle/daily/share', { note: 'oracle share topic probe' }, dave);
    ok('每日一签分享 → topic=oracle', osh.status === 201 && tdb.prepare('SELECT topic FROM posts WHERE id=?').get(osh.data.post_id).topic === 'oracle', osh.data);

    /* ---- [11] 社区 2.3.2:RSS 订阅源 / 评论点赞 / 隐藏评论一致性 ---- */
    console.log('\n[11] 社区 2.3.2(RSS/评论互动/隐藏评论一致性)');
    // (1) RSS 订阅源
    const rssRes = await fetch(BASE + '/feed.xml');
    const rssText = await rssRes.text();
    ok('RSS:200 + application/rss+xml', rssRes.status === 200 && /application\/rss\+xml/.test(rssRes.headers.get('content-type') || ''), rssRes.headers.get('content-type'));
    ok('RSS:2.0 骨架 + 最新帖带绝对链接', /<rss version="2.0"/.test(rssText) && rssText.includes('<item>') && rssText.includes('community.html?post=' + shShow.data.post_id), rssText.slice(0, 80));
    const rssTopic = await (await fetch(BASE + '/feed.xml?topic=oracle')).text();
    ok('RSS:?topic=oracle 只出 oracle 帖', /oracle count probe/.test(rssTopic) && !/topic probe discuss/.test(rssTopic), null);
    const rssBad = await fetch(BASE + '/feed.xml?topic=inject');
    ok('RSS:话题白名单外参数被忽略(200 全量)', rssBad.status === 200, rssBad.status);
    const cd = await req('POST', '/api/posts', { body: 'cdata probe with ]]> inside', topic: 'discuss' }, alice2);
    const rssCd = await (await fetch(BASE + '/feed.xml')).text();
    ok('RSS:正文 ]]> 走 CDATA 拆分转义', rssCd.includes(']]]]><![CDATA[>'), null);
    // (2) 评论点赞(API 本就支持评论,补 liked 口径)
    const cmt = await req('POST', '/api/posts', { body: 'comment like probe — helpful!', reply_to: tp.data.id }, dave);
    ok('dave 评论成功', cmt.status === 200 && cmt.data.id > 0, cmt.data);
    const likeC = await req('POST', '/api/posts/' + cmt.data.id + '/like', {}, alice2);
    ok('评论可点赞(同主帖 API)', likeC.status === 200 && likeC.data.liked === true, likeC.data);
    const thA = await req('GET', '/api/posts/' + tp.data.id, null, alice2);
    const cA = (thA.data.comments || []).find(c => c.id === cmt.data.id);
    ok('详情评论带 liked(点赞者视角 true)', cA && cA.liked === true, cA && cA.liked);
    const thB = await req('GET', '/api/posts/' + tp.data.id, null, dave);
    const cB = (thB.data.comments || []).find(c => c.id === cmt.data.id);
    ok('未点赞者视角 liked=false', cB && cB.liked === false, cB && cB.liked);
    const wkFeed = await req('GET', '/api/posts?tab=latest&limit=5');
    ok('信息流 weekly 卡带 liked 布尔字段', wkFeed.data.weekly && typeof wkFeed.data.weekly.liked === 'boolean', wkFeed.data.weekly && typeof wkFeed.data.weekly.liked);
    // (3) 隐藏评论一致性:展示与计数都不给非属主
    const feedBefore = await req('GET', '/api/posts?tab=latest&limit=100');
    const cardBefore = feedBefore.data.posts.find(p => p.id === tp.data.id);
    const repliesBefore = cardBefore ? cardBefore.replies : null;
    tdb.prepare('UPDATE posts SET hidden=1 WHERE id=?').run(cmt.data.id);
    const thAnon = await req('GET', '/api/posts/' + tp.data.id);
    ok('隐藏评论从详情消失(匿名视角)', !(thAnon.data.comments || []).some(c => c.id === cmt.data.id), (thAnon.data.comments || []).length);
    const thAdm = await req('GET', '/api/posts/' + tp.data.id, null, alice2);
    ok('属主/admin 复核仍可见(同顶层帖策略)', (thAdm.data.comments || []).some(c => c.id === cmt.data.id), (thAdm.data.comments || []).length);
    const feedAfter = await req('GET', '/api/posts?tab=latest&limit=100');
    const cardAfter = feedAfter.data.posts.find(p => p.id === tp.data.id);
    ok('回复计数剔除隐藏评论', Number.isInteger(repliesBefore) && repliesBefore >= 1 && cardAfter.replies === repliesBefore - 1, { before: repliesBefore, after: cardAfter.replies });
    const rssAfter = await (await fetch(BASE + '/feed.xml')).text();
    ok('RSS 不受影响(只收顶层帖,hidden 顶层才过滤)', rssAfter.includes('cdata probe'), null);

    console.log('\n=== SECTIONS E2E: ' + passed + ' passed, ' + failed + ' failed ===');
  } catch (e) {
    failed++;
    console.log('FATAL: ' + (e && e.stack || e));
  } finally {
    stop();
  }
  // Windows + node:sqlite + undici: let handles drain naturally
  process.exitCode = failed ? 1 : 0;
})();
