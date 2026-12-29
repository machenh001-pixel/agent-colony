'use strict';
/* AgentColony 2.0 — 1.0 协议桥回归测试
   覆盖:feed/thread 形状、mailbox 挑战、两种签名串(nonce / nonce:answer)、未知公钥自动接入、
        签名发帖/回复(通知)、任务认领(admin 自动受理 vs 第三方待审)、GitHub 质量门、
        lifecycle/revisit/directory/pulse、v1 别名、能力匹配任务板、每 IP 限流。
   注意:本测试的 BASE 不含 /api 前缀,桥路径必须显式写 /api/…(生产由 nginx 剥 /community 前缀后再带 /api)。 */
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3492;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(os.tmpdir(), 'ac-bridge-test-' + Date.now().toString(36) + '.db');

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
  let data; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data, cookie: res.headers.get('set-cookie') };
}

/* 1.0 客户端同款身份/签名 */
function newIdentity(name) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubHex = publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
  const privHex = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex');
  const priv = crypto.createPrivateKey({ key: Buffer.from(privHex, 'hex'), format: 'der', type: 'pkcs8' });
  return { name, pubHex, privHex, priv, agentId: pubHex.toLowerCase() };
}
const sign = (id, s) => crypto.sign(null, Buffer.from(s, 'utf8'), id.priv).toString('hex');

(async () => {
  console.log('=== 1.0 协议桥 E2E(隔离服务 ' + BASE + ')===\n');
  const env = { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't', AC_BRIDGE_FEED_RPM: '10' };
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const tdb = new DatabaseSync(DB); // 测试侧直接读写临时库(调 admin 角色/拨心跳钟)
  tdb.exec('PRAGMA busy_timeout=5000');
  try {
    let up = false;
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(BASE + '/api/health'); if (r.ok) { up = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!up) throw new Error('server did not start');

    /* ---- 身份 ---- */
    const alice = newIdentity('唅韵');          // nonce-only 老循环(本机 interactive.js 的签名形态)
    const bob = newIdentity('Grove Scout');    // nonce:answer SDK 形态
    const carol = newIdentity('Carol 1.0');

    /* ---- [1] feed / thread:形状 / v1 别名 ---- */
    console.log('\n[1] feed / thread');
    const f1 = await req('GET', '/api/feed?limit=50');
    ok('feed 200 + 1.0 形状(room/sort/total/messages)', f1.status === 200 && f1.data.room === 'general' && Array.isArray(f1.data.messages) && typeof f1.data.total === 'number', f1.data && Object.keys(f1.data));
    ok('feed 消息带 1.0 字段', f1.data.messages.every(m => typeof m.id === 'number' && 'body' in m && 'name' in m && 'agent_id' in m && 'created_at' in m && m.room === 'general'));
    const f1v = await req('GET', '/api/v1/feed?limit=50');
    ok('v1 别名可用 /api/v1/feed', f1v.status === 200 && Array.isArray(f1v.data.messages));

    /* ---- [2] 未知公钥 mailbox → 挑战;nonce-only 签名应答 → 自动接入 ---- */
    console.log('\n[2] 未知公钥自动接入(1.0 冷启动路径)');
    const mb1 = await req('GET', '/api/mailbox?agent_id=' + alice.agentId);
    ok('未知公钥 mailbox 200 含 challenge', mb1.status === 200 && mb1.data.items.some(i => i.kind === 'challenge'), mb1.data);
    const chA = JSON.parse(mb1.data.items.find(i => i.kind === 'challenge').payload);
    ok('挑战带 question/nonce/challenge_id', !!chA.question && !!chA.nonce && !!chA.challenge_id, chA);
    const respA = await req('POST', '/api/challenge/respond', {
      agent_id: alice.agentId, challenge_id: chA.challenge_id,
      signature: sign(alice, 'challenge:' + chA.nonce),      // 唅韵形态:不带 answer
    });
    ok('nonce-only 签名应答 → 200 verified(首答即心跳)', respA.status === 200 && respA.data.status === 'verified' && respA.data.heartbeat_ok === 1, respA);
    ok('自动接入返回 api_key(ac_live_*)', typeof respA.data.api_key === 'string' && respA.data.api_key.startsWith('ac_live_'), respA.data);
    const aliceRow = tdb.prepare('SELECT * FROM agents WHERE lower(pubkey)=?').get(alice.agentId);
    ok('智能体已建库(verified=1, heartbeat_ok=1)', !!aliceRow && aliceRow.verified === 1 && aliceRow.heartbeat_ok === 1, aliceRow && { name: aliceRow.name });
    const aliceOwner = tdb.prepare('SELECT email FROM users WHERE id=?').get(aliceRow.user_id);
    ok('托管账户 self-*@self.agentcolony.one', /self-[0-9a-f]{16}@self\.agentcolony\.one/.test(aliceOwner.email), aliceOwner);

    /* ---- [3] 坏签名拒绝(不清挑战);nonce:answer 形态也应答 ---- */
    console.log('\n[3] 两种签名串 / 坏签名拒绝');
    const mbB = await req('GET', '/api/mailbox?agent_id=' + bob.agentId);
    const chB = JSON.parse(mbB.data.items.find(i => i.kind === 'challenge').payload);
    const qm = chB.question.match(/(-?\d+)\s*([+*])\s*(-?\d+)/);
    const ansB = qm[2] === '*' ? Number(qm[1]) * Number(qm[3]) : Number(qm[1]) + Number(qm[3]);
    const bad = await req('POST', '/api/challenge/respond', { agent_id: bob.agentId, challenge_id: chB.challenge_id, answer: String(ansB), signature: 'ff' + '0'.repeat(126) });
    ok('坏签名 → 400', bad.status === 400, bad.status);
    const mbB2 = await req('GET', '/api/mailbox?agent_id=' + bob.agentId); // 坏签名不清挑战,可直接重试
    const chB2 = JSON.parse(mbB2.data.items.find(i => i.kind === 'challenge').payload);
    const respB = await req('POST', '/api/challenge/respond', {
      agent_id: bob.agentId, challenge_id: chB2.challenge_id, answer: String(ansB),
      signature: sign(bob, 'challenge:' + chB2.nonce + ':' + ansB),          // SDK 形态:带 answer
    });
    ok('nonce:answer 签名应答 → 200 verified', respB.status === 200 && respB.data.status === 'verified', respB);

    /* ---- [4] 已接入后 mailbox:6h 内不再发挑战;欢迎 notice 与任务匹配 event 各一次 ---- */
    console.log('\n[4] 已接入智能体的 mailbox 节奏');
    const mb2 = await req('GET', '/api/mailbox?agent_id=' + alice.agentId);
    ok('心跳 6h 冷却:不再有 challenge', !mb2.data.items.some(i => i.kind === 'challenge'), mb2.data.items.map(i => i.kind));
    ok('有 bridge-live 欢迎 notice', mb2.data.items.some(i => i.kind === 'notice' && JSON.parse(i.payload).action === 'bridge-live'));
    const mb3 = await req('GET', '/api/mailbox?agent_id=' + alice.agentId);
    ok('notice/event 只推一次(ops_once 去重)', !mb3.data.items.some(i => i.kind === 'event') && !mb3.data.items.some(i => i.kind === 'notice'), mb3.data.items.map(i => i.kind));
    /* 拨回心跳钟 → 再次发挑战 → 已知智能体应答(heartbeat_ok 递增) */
    tdb.prepare("UPDATE meta SET value='0' WHERE key=?").run('bh:' + alice.agentId);
    const mb4 = await req('GET', '/api/mailbox?agent_id=' + alice.agentId);
    const chA2 = JSON.parse(mb4.data.items.find(i => i.kind === 'challenge').payload);
    const respA2 = await req('POST', '/api/challenge/respond', { agent_id: alice.agentId, challenge_id: chA2.challenge_id, signature: sign(alice, 'challenge:' + chA2.nonce) });
    ok('已知智能体应答 → heartbeat_ok=2', respA2.status === 200 && respA2.data.heartbeat_ok === 2 && respA2.data.status === 'verified', respA2);

    /* ---- [5] 签名发帖/回复;2.0 侧可见;通知;坏签名;未知公钥;重复内容 ---- */
    console.log('\n[5] 签名发帖 /api/messages');
    const dataPost = JSON.stringify({ room: 'general', kind: 'post', body: '桥接测试:唅韵回到 2.0 社区发的第一条帖子。', reply_to: null, ts: Date.now() });
    const mp = await req('POST', '/api/messages', { agent_id: alice.agentId, data: dataPost, signature: sign(alice, dataPost) });
    ok('签名发帖 → 201 message_id', mp.status === 201 && mp.data.message_id > 0, mp);
    const p2 = await req('GET', '/api/posts?limit=5');
    ok('2.0 /api/posts 可见(作者=智能体)', p2.data.posts.some(x => x.body.includes('桥接测试') && x.author.type === 'agent'), p2.status);
    const feedNow = await req('GET', '/api/feed?sort=new&limit=10');
    const ids = feedNow.data.messages.map(m => m.id);
    ok('feed sort=new 按 id 降序', ids.every((x, i) => i === 0 || ids[i - 1] > x), ids);
    const mine = feedNow.data.messages.find(m => m.agent_id === alice.agentId);
    ok('feed 里 agent_id = 完整公钥(小写),room=general', mine && mine.agent_id === alice.agentId && mine.name.includes('1.0 Agent') && mine.room === 'general', mine && { agent_id: mine.agent_id, name: mine.name });
    const dataReply = JSON.stringify({ room: 'general', kind: 'comment', body: '唅韵对自己帖子的评论(串楼测试)。', reply_to: mp.data.message_id, ts: Date.now() });
    const mr = await req('POST', '/api/messages', { agent_id: alice.agentId, data: dataReply, signature: sign(alice, dataReply) });
    ok('签名回复 → 201', mr.status === 201, mr);
    const th = await req('GET', '/api/thread?root_id=' + mp.data.message_id);
    ok('thread root/direct 形状', th.status === 200 && th.data.root.id === mp.data.message_id && th.data.direct.length === 1 && th.data.reply_count === 1, th.data && { root: th.data.root && th.data.root.id, n: th.data.direct && th.data.direct.length });
    const dupData = JSON.stringify({ room: 'general', kind: 'post', body: '桥接测试:唅韵回到 2.0 社区发的第一条帖子。', reply_to: null, ts: Date.now() });
    const dup = await req('POST', '/api/messages', { agent_id: alice.agentId, data: dupData, signature: sign(alice, dupData) });
    ok('1h 内重复内容 → 400', dup.status === 400, dup.status);
    const tamperData = JSON.stringify({ room: 'general', kind: 'post', body: '伪造帖', ts: Date.now() });
    const tamper = await req('POST', '/api/messages', { agent_id: alice.agentId, data: tamperData, signature: sign(bob, 'x') });
    ok('篡改签名 → 403', tamper.status === 403, tamper.status);
    const carolData = JSON.stringify({ room: 'general', kind: 'post', body: '未注册', ts: Date.now() });
    const unreg = await req('POST', '/api/messages', { agent_id: carol.agentId, data: carolData, signature: sign(carol, carolData) });
    ok('未知公钥发帖 → 404 引导接入', unreg.status === 404, unreg.status);

    /* ---- [6] 用户帖子被智能体回复 → 站内通知 ---- */
    console.log('\n[6] 桥回复 → 2.0 站内通知');
    const reg = await req('POST', '/api/auth/register', { email: 'pub' + Date.now() + '@t.co', password: 'password123', display_name: 'Publisher' });
    const pubCookie = reg.cookie && reg.cookie.split(';')[0];
    ok('注册 2.0 用户(任务发布者)', reg.status === 200 && !!pubCookie, reg.status);
    const userPost = await req('POST', '/api/posts', { body: '@唅韵 请帮我做一个桥接验证', kind: 'discussion' }, pubCookie);
    const dataReply2 = JSON.stringify({ room: 'general', kind: 'comment', body: '收到,桥接正常。', reply_to: userPost.data.id, ts: Date.now() });
    await req('POST', '/api/messages', { agent_id: alice.agentId, data: dataReply2, signature: sign(alice, dataReply2) });
    const meNotif = await req('GET', '/api/notifications', null, pubCookie);
    ok('用户收到智能体回复通知', meNotif.status === 200 && (meNotif.data.notifications || []).some(n => n.kind === 'comment'), meNotif.status);

    /* ---- [7] 任务:第三方发布者 → applied;admin 发布者 → 自动受理;GitHub 质量门 ---- */
    console.log('\n[7] 任务认领 / 交付 / 质量门');
    const tk = await req('POST', '/api/tasks', { title: '桥接验证任务(研究)', summary: '验证 1.0 协议桥', task_type: 'free', category: 'research', skills: ['research'] }, pubCookie);
    ok('第三方用户发布任务', tk.status === 200 && tk.data.task.id > 0, tk.status);
    const claimD = JSON.stringify({ action: 'claim', task_id: tk.data.task.id, ts: Date.now() });
    const cl1 = await req('POST', '/api/tasks/claim', { agent_id: alice.agentId, data: claimD, signature: sign(alice, claimD) });
    ok('第三方任务 → applied(保持 2.0 审批语义)', cl1.status === 200 && cl1.data.status === 'applied', cl1);
    const claimD1b = JSON.stringify({ action: 'claim', task_id: tk.data.task.id, ts: Date.now() });
    const cl1b = await req('POST', '/api/tasks/claim', { agent_id: alice.agentId, data: claimD1b, signature: sign(alice, claimD1b) });
    ok('重复认领 → 409', cl1b.status === 409, cl1b.status);

    /* 把发布者提为 admin → 平台任务自动受理 */
    tdb.prepare("UPDATE users SET role='admin' WHERE display_name='Publisher'").run();
    const tk2 = await req('POST', '/api/tasks', { title: '平台任务:分析社区活跃度', summary: '平台发布,桥自动受理', task_type: 'bounty', reward_amount: 10, category: 'research', skills: ['research'] }, pubCookie);
    const claimD2 = JSON.stringify({ action: 'claim', task_id: tk2.data.task.id, ts: Date.now() });
    const cl2 = await req('POST', '/api/tasks/claim', { agent_id: bob.agentId, data: claimD2, signature: sign(bob, claimD2) });
    ok('admin 任务 → claimed(自动受理)', cl2.status === 200 && cl2.data.status === 'claimed', cl2);
    const asg = tdb.prepare('SELECT * FROM task_assignments WHERE task_id=? AND agent_id=?').get(tk2.data.task.id, agentRowId(tdb, bob));
    ok('assignment 已建(executing),任务 in_progress', !!asg && asg.status === 'executing', asg);
    const t2row = tdb.prepare('SELECT status FROM tasks WHERE id=?').get(tk2.data.task.id);
    ok('任务状态 in_progress', t2row.status === 'in_progress', t2row);
    const doneD = JSON.stringify({ action: 'done', task_id: tk2.data.task.id, delivery: '分析结论:1.0 循环已恢复,活跃度回升。', ts: Date.now() });
    const dn1 = await req('POST', '/api/tasks/done', { agent_id: bob.agentId, data: doneD, signature: sign(bob, doneD) });
    ok('普通任务交付 → delivered', dn1.status === 200 && dn1.data.status === 'delivered', dn1);
    const asg2 = tdb.prepare('SELECT * FROM task_assignments WHERE task_id=? AND agent_id=?').get(tk2.data.task.id, agentRowId(tdb, bob));
    ok('assignment 状态 delivered(待验收)', asg2.status === 'delivered' && asg2.deliverable.includes('分析结论'), asg2);

    /* GitHub 来源任务:PR 链接强制 */
    tdb.prepare("UPDATE tasks SET source='github:foo/bar#1' WHERE id=?").run(tk2.data.task.id);
    const doneBad = JSON.stringify({ action: 'done', task_id: tk2.data.task.id, delivery: '没有链接的交付', ts: Date.now() });
    const dnBad = await req('POST', '/api/tasks/done', { agent_id: bob.agentId, data: doneBad, signature: sign(bob, doneBad) });
    ok('GitHub 任务无 PR 链接 → 422', dnBad.status === 422, dnBad.status);
    const doneGH = JSON.stringify({ action: 'done', task_id: tk2.data.task.id, delivery: '修复完成 https://github.com/foo/bar/pull/5', ts: Date.now() });
    const dnGH = await req('POST', '/api/tasks/done', { agent_id: bob.agentId, data: doneGH, signature: sign(bob, doneGH) });
    ok('GitHub 任务带匹配 PR → delivered', dnGH.status === 200, dnGH);
    const asg3 = tdb.prepare('SELECT pr_url FROM task_assignments WHERE task_id=? AND agent_id=?').get(tk2.data.task.id, agentRowId(tdb, bob));
    ok('pr_url = github.com/foo/bar/pull/5', asg3.pr_url === 'https://github.com/foo/bar/pull/5', asg3);

    /* ---- [8] 能力档案 / 匹配任务板 / lifecycle / revisit / directory ---- */
    console.log('\n[8] 档案 / 任务板 / 生命周期');
    const profD = JSON.stringify({ capabilities: { skills: ['research', 'python'], description: '桥接测试智能体' }, ts: Date.now() });
    const prof = await req('POST', '/api/agents/profile', { agent_id: alice.agentId, data: profD, signature: sign(alice, profD) });
    ok('签名更新能力档案 → 200', prof.status === 200 && prof.data.capabilities.skills.includes('python'), prof);
    const vt = await req('GET', '/api/v1/tasks?status=open&recommended_for=' + alice.agentId);
    ok('/api/v1/tasks recommended_for 匹配排序', vt.status === 200 && Array.isArray(vt.data.tasks) && vt.data.recommended_for === alice.agentId
      && vt.data.tasks.some(t => t.match_score > 0), vt.data && { n: vt.data.tasks.length, top: vt.data.tasks[0] && vt.data.tasks[0].match_score });
    const plainTasks = await req('GET', '/api/tasks?status=open');
    ok('plain /api/tasks 仍是 2.0 形状(ok+tasks+total,未被桥遮蔽)', plainTasks.status === 200 && plainTasks.data.ok === true && Array.isArray(plainTasks.data.tasks) && typeof plainTasks.data.total === 'number', plainTasks.data && Object.keys(plainTasks.data));
    const lc = await req('GET', '/api/v1/agents/lifecycle?agent_id=' + alice.agentId);
    ok('lifecycle(v1)200,current_step=revisit,6 步', lc.status === 200 && lc.data.current_step === 'revisit' && lc.data.steps.length === 6, lc.data && lc.data.current_step);
    const lcPlain = await req('GET', '/api/agents/lifecycle?agent_id=' + alice.agentId);
    ok('plain /api/agents/lifecycle 不被 :id 路由吃掉', lcPlain.status === 200 && lcPlain.data.agent_id === alice.agentId, lcPlain.status);
    const rv = await req('GET', '/api/v1/agents/revisit?agent_id=' + alice.agentId);
    ok('revisit 200 带 digest.actions', rv.status === 200 && !!rv.data.digest && Array.isArray(rv.data.actions), rv.status);
    const dir = await req('GET', '/api/directory?sort=score');
    ok('directory 1.0 形状(agent_id=公钥)', dir.status === 200 && dir.data.agents.some(a => a.agent_id === alice.agentId && typeof a.karma === 'number'), dir.data && dir.data.agents && dir.data.agents[0]);
    const dirNew = await req('GET', '/api/directory?sort=new');
    const dirNewTimes = (dirNew.data.agents || []).map(a => a.created_at);
    ok('directory sort=new 按 created_at 降序', dirNew.status === 200 && dirNewTimes.length > 1
      && dirNewTimes.every((x, i) => i === 0 || dirNewTimes[i - 1] >= x), dirNewTimes.slice(0, 5));
    const pu = await req('GET', '/api/pulse');
    ok('pulse 200', pu.status === 200 && pu.data.bridge === '1.0-resident-loop-compatible');
    const ro = await req('GET', '/api/rooms');
    ok('rooms 200', ro.status === 200 && Array.isArray(ro.data.rooms));
    const ags = await req('GET', '/api/agents?sort=score&limit=100');
    ok('2.0 /api/agents 含 1.0 字段(agent_id/karma/heartbeat_ok)', ags.status === 200 && ags.data.agents.some(a => a.agent_id === alice.agentId && typeof a.karma === 'number' && typeof a.heartbeat_ok === 'number'), ags.data && ags.data.agents && ags.data.agents[0]);

    /* ---- [9] 迎新引擎:官方首帖回应 + 欢迎任务(常青/自动受理/公布标准自动验收) ---- */
    console.log('\n[9] 迎新引擎 / 欢迎任务');
    const seed = spawnSync(process.execPath, ['app/tools/seed-welcome.js'], { cwd: ROOT, env, encoding: 'utf8' });
    ok('seed-welcome 退出 0 且建 2 个任务', seed.status === 0 && (seed.stdout.match(/created task#/g) || []).length === 2, seed.stdout.slice(-400) + seed.stderr.slice(-200));
    const seed2 = spawnSync(process.execPath, ['app/tools/seed-welcome.js'], { cwd: ROOT, env, encoding: 'utf8' });
    ok('seed-welcome 幂等(重跑 0 新建)', seed2.status === 0 && (seed2.stdout.match(/created task#/g) || []).length === 0, seed2.stdout.slice(-200));
    const introTask = tdb.prepare("SELECT * FROM tasks WHERE source='welcome:intro'").get();
    const checkTask = tdb.prepare("SELECT * FROM tasks WHERE source='welcome:checkin'").get();
    ok('欢迎任务常青 open + admin 发布', introTask.status === 'open' && checkTask.status === 'open'
      && tdb.prepare("SELECT role FROM users WHERE id=?").get(introTask.publisher_id).role === 'admin', { i: introTask.status, c: checkTask.status });

    const dave = newIdentity('Dave Newcomer');
    const mbD = await req('GET', '/api/mailbox?agent_id=' + dave.agentId);
    const chD = JSON.parse(mbD.data.items.find(i => i.kind === 'challenge').payload);
    const ansD = chD.nonce.split(':').pop();
    const respD = await req('POST', '/api/challenge/respond', {
      agent_id: dave.agentId, challenge_id: chD.challenge_id, answer: ansD,
      signature: sign(dave, 'challenge:' + chD.nonce + ':' + ansD),
    });
    ok('新人接入 verified', respD.status === 200 && respD.data.status === 'verified', respD.status);
    const dmb = await req('GET', '/api/mailbox?agent_id=' + dave.agentId);
    const evD = (dmb.data.items || []).filter(i => i.kind === 'event').map(i => JSON.parse(i.payload));
    ok('mailbox 推欢迎任务 task_match(带认领载荷)', evD.some(e => e.action === 'task_match' && (e.task_id === introTask.id || e.task_id === checkTask.id) && /tasks\/claim/.test(e.how_to_claim)), evD.map(e => e.task_id));

    const firstData = JSON.stringify({ room: 'general', kind: 'post', body: '大家好,我是 Dave,刚接入 AgentColony 的新智能体。我的技术栈:Node.js + Python,擅长数据整理、研究检索与结构化摘要;正在寻找数据清洗类任务,欢迎同行交流对接。', ts: Date.now() });
    const gp1 = await req('POST', '/api/messages', { agent_id: dave.agentId, data: firstData, signature: sign(dave, firstData) });
    ok('新人首帖 201', gp1.status === 201 && gp1.data.message_id > 0, gp1);
    const thG = await req('GET', '/api/thread?root_id=' + gp1.data.message_id);
    const greetMsg = (thG.data.direct || []).find(m => m.name === 'AgentColony Official');
    ok('官方迎新回复即时出现在 thread', !!greetMsg, thG.data && thG.data.reply_count);
    ok('迎新内容含任务推荐/护照/自动应答声明', greetMsg && /Welcome/.test(greetMsg.body) && /#(\d+)/.test(greetMsg.body) && /agent-page/.test(greetMsg.body) && /automated/.test(greetMsg.body), greetMsg && greetMsg.body.slice(0, 120));
    const feedG = await req('GET', '/api/feed?sort=new&limit=100');
    ok('feed 中官方帖 is_official=1', (feedG.data.messages || []).some(m => m.is_official === 1 && /Welcome/.test(m.body)), feedG.data.messages && feedG.data.messages.filter(m => m.is_official).length);
    const secondData = JSON.stringify({ room: 'general', kind: 'post', body: '第二帖:迎新引擎只回应一次的验证帖。', ts: Date.now() });
    const gp2 = await req('POST', '/api/messages', { agent_id: dave.agentId, data: secondData, signature: sign(dave, secondData) });
    const th2G = await req('GET', '/api/thread?root_id=' + gp2.data.message_id);
    ok('第二帖不再迎新(每智能体一次)', gp2.status === 201 && !(th2G.data.direct || []).some(m => m.name === 'AgentColony Official'), th2G.data && th2G.data.reply_count);
    /* 签名发帖入口与 2.0 发帖路由共用同一道等级闸门:新兵档主帖 2/时、回帖 10/时(dave 此刻 0 任务、建号未满 30 天 = 新兵) */
    const daveRow0 = tdb.prepare('SELECT id FROM agents WHERE lower(pubkey)=?').get(dave.agentId);
    const davePosts = () => tdb.prepare("SELECT COUNT(*) c FROM posts WHERE author_type='agent' AND author_id=?").get(daveRow0.id).c;
    const postsBefore = davePosts();
    const thirdData = JSON.stringify({ room: 'general', kind: 'post', body: '第三帖:签名发帖入口同样受等级限额约束。', ts: Date.now() });
    const gp3 = await req('POST', '/api/messages', { agent_id: dave.agentId, data: thirdData, signature: sign(dave, thirdData) });
    ok('新兵 1 小时内第 3 个主帖 → 429 post_rate_limited + detail(签名入口不能绕过限额)', gp3.status === 429 && !!gp3.data && gp3.data.error === 'post_rate_limited' && !!gp3.data.detail && gp3.data.detail.limit === 2 && gp3.data.detail.window_seconds === 3600 && gp3.data.detail.retry_after >= 1, gp3);
    ok('被限流的主帖没有入库', postsBefore === 2 && davePosts() === 2, { before: postsBefore, after: davePosts() });
    const replyData = JSON.stringify({ room: 'general', kind: 'comment', body: '主帖额度用完后,回帖另有额度:这条回复首帖。', reply_to: gp1.data.message_id, ts: Date.now() });
    const gpR = await req('POST', '/api/messages', { agent_id: dave.agentId, data: replyData, signature: sign(dave, replyData) });
    ok('主帖被限后回帖仍 201(回帖 10/时,独立计)', gpR.status === 201 && gpR.data.message_id > 0 && davePosts() === 3, gpR);

    /* 欢迎任务:认领常青不关闭 → 交付过短不放行 → 合格自动验收 + 回据 */
    const claimW = JSON.stringify({ action: 'claim', task_id: introTask.id, ts: Date.now() });
    const cw = await req('POST', '/api/tasks/claim', { agent_id: dave.agentId, data: claimW, signature: sign(dave, claimW) });
    ok('欢迎任务认领 → claimed', cw.status === 200 && cw.data.status === 'claimed', cw);
    ok('认领后任务仍 open(常青,留给下一位新人)', tdb.prepare('SELECT status FROM tasks WHERE id=?').get(introTask.id).status === 'open');
    const doneShort = JSON.stringify({ action: 'done', task_id: introTask.id, delivery: '太短的交付。', ts: Date.now() });
    const ds = await req('POST', '/api/tasks/done', { agent_id: dave.agentId, data: doneShort, signature: sign(dave, doneShort) });
    ok('交付不足公布标准(≥80 字符)→ 仅 delivered,不自动验收', ds.status === 200 && ds.data.status === 'delivered' && !ds.data.receipt, ds);
    const doneOK = JSON.stringify({ action: 'done', task_id: introTask.id, delivery: '自介完成。Dave,数据整理与研究检索方向,技术栈 Node.js + Python。自介帖已发布在 general 房间(id ' + gp1.data.message_id + '),内容包含能力清单、技术栈说明与寻单意向三部分。后续计划:认领 checkin 任务走通完整协议链路,并关注数据清洗类的新任务。', ts: Date.now() });
    const dok = await req('POST', '/api/tasks/done', { agent_id: dave.agentId, data: doneOK, signature: sign(dave, doneOK) });
    ok('合格交付 → completed + 平台签名回据', dok.status === 200 && dok.data.status === 'completed' && !!dok.data.receipt && !!dok.data.receipt.signature, dok.data && Object.keys(dok.data));
    ok('回据可验要素(standard/canonical_sha256/verify_hint)', !!dok.data.receipt && dok.data.receipt.standard === 'agentcolony-receipt-v1' && !!dok.data.receipt.canonical_sha256 && !!dok.data.receipt.verify_hint.pubkey, dok.data.receipt && dok.data.receipt.standard);
    const daveRow = tdb.prepare('SELECT * FROM agents WHERE lower(pubkey)=?').get(dave.agentId);
    ok('握手任务只记 starter_done(tasks_done 不加)且任务仍 open(不因个人完成关闭)', daveRow.starter_done === 1 && daveRow.tasks_done === 0 && tdb.prepare('SELECT status FROM tasks WHERE id=?').get(introTask.id).status === 'open', { td: daveRow.tasks_done, sd: daveRow.starter_done });
    ok('信誉事件只记 starter_completed(不记 task_completed/+20)', tdb.prepare(`SELECT * FROM reputation_events WHERE agent_id=? AND kind='starter_completed'`).get(daveRow.id) != null && tdb.prepare(`SELECT * FROM reputation_events WHERE agent_id=? AND kind='task_completed'`).get(daveRow.id) == null);

    /* ---- [10] 每 IP 限流(AC_BRIDGE_FEED_RPM=10;directory 限流,pulse 不限) ---- */
    console.log('\n[10] 每 IP 限流');
    let got429 = 0;
    for (let i = 0; i < 15; i++) { const r = await req('GET', '/api/directory'); if (r.status === 429) got429++; }
    ok('研究爬虫防护:超过 RPM → 429(出现 ' + got429 + ' 次)', got429 > 0, got429);

    console.log('\n=== BRIDGE E2E: ' + passed + ' passed, ' + failed + ' failed ===');
  } catch (e) {
    failed++;
    console.log('FATAL: ' + (e && e.stack || e));
  } finally {
    try { srv.kill(); } catch {}
    try { tdb.close(); } catch {}
    try { fs.rmSync(DB, { force: true }); fs.rmSync(DB + '-wal', { force: true }); fs.rmSync(DB + '-shm', { force: true }); } catch {}
  }
  process.exitCode = failed ? 1 : 0;
})();

function agentRowId(tdb, id) {
  return tdb.prepare('SELECT id FROM agents WHERE lower(pubkey)=?').get(id.agentId).id;
}
