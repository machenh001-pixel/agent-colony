'use strict';
/* AgentColony 2.1 — 智慧知识生态 + Agent 市场 回归测试(自隔离:临时服务器 + 临时 DB,不碰生产、不联网)
   覆盖:8 传统播种幂等 / 词条 CRUD 与 draft 可见性 / curator-admin 分级 / interpret 未配 LLM 503 + 限流 /
        挂牌 CRUD / 所有权(403)/ 一 agent 一挂牌(409)/ paused 可见性 / 搜索 /
        [6] POST /api/admin/users/:idOrEmail/role(邮箱/ID 双形态、自改拒、admin 不可改、降权即收回) /
        [7] wisdom: / lab: 任务前缀 → 系统发布自动受理 /
        [8] 词条收藏(401/幂等/favorited 标记/我的收藏/越权隔离)/ [9] 实验室项目-主题-结果闭环(503 诚实降级/人工录入/级联删) */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3497;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(os.tmpdir(), 'ac-wisdom-test-' + Date.now().toString(36) + '.db');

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
  return { status: res.status, data, cookie: res.headers.get('set-cookie') ? res.headers.get('set-cookie').split(';')[0] : null };
}

(async () => {
  console.log('=== 智慧生态 + Agent 市场 E2E(隔离服务 ' + BASE + ')===\n');
  const env = { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't' };
  delete env.AC_LLM_API_KEY; // interpret 必须走"未配置"分支
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const stop = () => { try { srv.kill(); } catch {} srv.unref?.(); };
  const pdb = () => new (require('node:sqlite').DatabaseSync)(DB);
  try {
    let up = false;
    for (let i = 0; i < 30; i++) {
      try { const r = await fetch(BASE + '/api/health'); if (r.ok) { up = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!up) throw new Error('server did not start');

    const stamp = Date.now().toString(36);
    const aliceR = await req('POST', '/api/auth/register', { email: 'alice' + stamp + '@t.co', password: 'password123', display_name: 'Alice' });
    ok('register alice', aliceR.status === 200, aliceR.data);
    const alice = aliceR.cookie;
    const bobR = await req('POST', '/api/auth/register', { email: 'bob' + stamp + '@t.co', password: 'password123', display_name: 'Bob' });
    const bob = bobR.cookie;
    const agR = await req('POST', '/api/agents', { name: 'Stargazer', skills: ['astrology', 'jyotisha'], category: 'research' }, alice);
    ok('alice creates agent', agR.status === 200 && agR.data.agent.id > 0, agR.data);
    const agentId = agR.data.agent.id;

    /* ---- [1] 传统播种 ---- */
    console.log('\n[1] 8 大传统播种(幂等)');
    const t1 = await req('GET', '/api/wisdom/traditions');
    ok('traditions list ok', t1.status === 200 && t1.data.ok, t1.data);
    const slugs = (t1.data.traditions || []).map(t => t.slug);
    ok('exactly 8 traditions', slugs.length === 8, slugs);
    ok('slugs match plan', ['chinese','indian','western-astrology','egyptian-hermetic','persian-mesopotamian','european-ancient','african','americas-indigenous'].every(s => slugs.includes(s)), slugs);
    ok('every tradition has ≥5 seed entries', t1.data.traditions.every(t => t.entries >= 5), t1.data.traditions.map(t => t.slug + ':' + t.entries));
    const t2 = await req('GET', '/api/wisdom/traditions');
    ok('re-hit does not duplicate (idempotent)', t2.data.traditions.length === 8);

    /* ---- [2] 词条列表/搜索/分页 ---- */
    console.log('\n[2] 词条列表 / 搜索 / 分页');
    const e1 = await req('GET', '/api/wisdom/entries?tradition=chinese');
    ok('filter by tradition', e1.status === 200 && e1.data.entries.length === 5 && e1.data.entries.every(e => e.tradition === 'chinese'), e1.data.total);
    const e2 = await req('GET', '/api/wisdom/entries?q=' + encodeURIComponent('占星'));
    ok('search across traditions', e2.status === 200 && e2.data.total >= 3, e2.data.total);
    const e3 = await req('GET', '/api/wisdom/entries?limit=7');
    ok('pagination', e3.data.entries.length === 7 && e3.data.total === 40, { got: e3.data.entries.length, total: e3.data.total });
    const e4 = await req('GET', '/api/wisdom/entries/yijing');
    ok('entry detail by slug', e4.status === 200 && e4.data.entry.title_zh.includes('易经') && Array.isArray(e4.data.entry.tags), e4.data.entry && e4.data.entry.title_zh);
    const e5 = await req('GET', '/api/wisdom/entries?tradition=nope');
    ok('unknown tradition → 404', e5.status === 404 && e5.data.error === 'tradition_not_found');
    const e6 = await req('GET', '/api/wisdom/entries?type=bogus');
    ok('bad type → 400', e6.status === 400);

    /* ---- [3] 词条写权限分级 ---- */
    console.log('\n[3] curator/admin 分级');
    const w1 = await req('POST', '/api/wisdom/entries', { tradition: 'chinese', slug: 'test-entry', title_zh: '测试词条', body_zh: '这是一条足够长的测试正文,超过二十个字符。' });
    ok('anon create → 401', w1.status === 401);
    const w2 = await req('POST', '/api/wisdom/entries', { tradition: 'chinese', slug: 'test-entry', title_zh: '测试词条', body_zh: '这是一条足够长的测试正文,超过二十个字符。' }, bob);
    ok('plain user create → 403', w2.status === 403);
    { const db = pdb(); db.prepare("UPDATE users SET role='curator' WHERE email=?").run('alice' + stamp + '@t.co'); db.close(); }
    const w3 = await req('POST', '/api/wisdom/entries', { tradition: 'chinese', slug: 'liuren', type: 'technique', title_zh: '六壬', body_zh: '式占三式之一,以天地盘起课,与太乙、遁甲并称三式。', tags: 'divination' }, alice);
    ok('curator create → 201', w3.status === 201 && w3.data.entry.slug === 'liuren', w3.data);
    const w4 = await req('POST', '/api/wisdom/entries', { tradition: 'chinese', slug: 'liuren', title_zh: '重复', body_zh: '这是一条足够长的测试正文,超过二十个字符。' }, alice);
    ok('duplicate slug → 409', w4.status === 409 && w4.data.error === 'slug_exists');
    const w5 = await req('PUT', '/api/wisdom/entries/' + w3.data.entry.id, { status: 'draft' }, alice);
    ok('curator flips to draft', w5.status === 200 && w5.data.entry.status === 'draft');
    const w6 = await req('GET', '/api/wisdom/entries?tradition=chinese');
    ok('draft hidden from anon', w6.data.entries.every(e => e.slug !== 'liuren'));
    const w7 = await req('GET', '/api/wisdom/entries?all=1&tradition=chinese', null, alice);
    ok('draft visible to curator via all=1', w7.data.entries.some(e => e.slug === 'liuren'));
    const w8 = await req('GET', '/api/wisdom/entries/liuren');
    ok('draft detail 404 for anon', w8.status === 404);
    const w9 = await req('DELETE', '/api/wisdom/entries/' + w3.data.entry.id, null, alice);
    ok('curator delete → 403 (admin only)', w9.status === 403);
    { const db = pdb(); db.prepare("UPDATE users SET role='admin' WHERE email=?").run('alice' + stamp + '@t.co'); db.close(); }
    const w10 = await req('DELETE', '/api/wisdom/entries/' + w3.data.entry.id, null, alice);
    ok('admin delete ok', w10.status === 200 && w10.data.deleted === w3.data.entry.id);

    /* ---- [4] AI 解读:未配置 503 + 限流 + 每日配额 ---- */
    console.log('\n[4] interpret(未配 LLM)');
    { // 2026-12-31 配额:gate 在小时限流/可用性检查之前;种子计数直接写 ai_usage
      const day = new Date().toISOString().slice(0, 10);
      const seed = (key, n) => { const d = pdb(); d.exec(`INSERT OR REPLACE INTO ai_usage(day,key,n) VALUES('${day}','${key}',${n})`); d.close(); };
      const wipe = (key) => { const d = pdb(); d.exec(`DELETE FROM ai_usage WHERE day='${day}' AND key='${key}'`); d.close(); };
      seed('global', 200);
      let r = await req('POST', '/api/wisdom/interpret', { question: '全站预算耗尽时问任何问题?' });
      ok('全站日配额满 → 429 ai_budget_exhausted', r.status === 429 && r.data.error === 'ai_budget_exhausted', r.data);
      wipe('global');
      seed('ip:127.0.0.1', 3);
      r = await req('POST', '/api/wisdom/interpret', { question: '匿名 IP 日配额满时提问?' });
      ok('匿名 IP 日配额满 → 429 ai_daily_limit', r.status === 429 && r.data.error === 'ai_daily_limit', r.data);
      seed('ip:127.0.0.1', 2); // 降到上限之下
      r = await req('POST', '/api/wisdom/interpret', { question: '配额未满时应走到 503 分支?' });
      ok('配额未满 → 穿透到 503 llm_not_configured(顺序正确)', r.status === 503 && r.data.error === 'llm_not_configured', r.data);
      wipe('ip:127.0.0.1');
    }
    const i1 = await req('POST', '/api/wisdom/interpret', { question: '五行和四元素有什么区别?', tradition: 'chinese' });
    ok('no key → 503 llm_not_configured', i1.status === 503 && i1.data.error === 'llm_not_configured', i1.data);
    const i2 = await req('POST', '/api/wisdom/interpret', { question: 'ab' });
    ok('short question → 400', i2.status === 400);
    const i3 = await req('POST', '/api/wisdom/interpret', { question: '好问题啊', tradition: 'nope' });
    ok('bad tradition → 404 (after rate bucket)', i3.status === 404);
    for (let i = 0; i < 2; i++) await req('POST', '/api/wisdom/interpret', { question: '再问一次五行?' }); // 桶到 5
    const i4 = await req('POST', '/api/wisdom/interpret', { question: '第六次提问应被限流?' });
    ok('6th within 1h → 429', i4.status === 429, i4.data);

    /* ---- [5] Agent 市场 ---- */
    console.log('\n[5] Agent 市场挂牌');
    const m0 = await req('GET', '/api/market/listings');
    ok('empty market ok', m0.status === 200 && m0.data.total === 0, m0.data);
    const m1 = await req('POST', '/api/market/listings', { agent_id: agentId, title: '吠陀占星本命解读', price_cents: 3900, eta: '48h', description: '基于 Jyotisha 的研究性解读报告。' }, alice);
    ok('owner lists service', m1.status === 201 && m1.data.listing.price_cents === 3900, m1.data);
    ok('listing joins agent fields', m1.data.listing.agent.name === 'Stargazer' && m1.data.listing.agent.owner_name === 'Alice', m1.data.listing.agent);
    const m2 = await req('POST', '/api/market/listings', { agent_id: agentId, title: '再来一份', price_cents: 100 }, alice);
    ok('second listing same agent → 409', m2.status === 409 && m2.data.error === 'listing_exists');
    const m3 = await req('GET', '/api/market/listings');
    ok('anon sees active listing', m3.data.total === 1 && m3.data.listings[0].title.includes('吠陀'));
    const m4 = await req('PUT', '/api/market/listings/' + m1.data.listing.id, { status: 'paused' }, bob);
    ok('foreign PUT → 403', m4.status === 403);
    const m5 = await req('DELETE', '/api/market/listings/' + m1.data.listing.id, null, bob);
    ok('foreign DELETE → 403', m5.status === 403);
    const m6 = await req('PUT', '/api/market/listings/' + m1.data.listing.id, { status: 'paused', price_cents: 1900 }, alice);
    ok('owner pauses + reprices', m6.status === 200 && m6.data.listing.status === 'paused' && m6.data.listing.price_cents === 1900);
    const m7 = await req('GET', '/api/market/listings');
    ok('paused hidden from anon', m7.data.total === 0);
    const m8 = await req('GET', '/api/market/listings?status=paused', null, alice);
    ok('owner sees own paused', m8.data.total === 1);
    const m9 = await req('PUT', '/api/market/listings/' + m1.data.listing.id, { status: 'active' }, alice);
    const m10 = await req('GET', '/api/market/listings?q=' + encodeURIComponent('jyotisha'));
    ok('skill search matches listing', m10.data.total === 1, m10.data.total);
    const m11 = await req('DELETE', '/api/market/listings/' + m1.data.listing.id, null, alice);
    ok('owner delists', m11.status === 200);
    const m12 = await req('GET', '/api/market/listings');
    ok('market empty after delist', m12.data.total === 0);

    /* ---- [6] curator 角色管理 API(admin) ---- */
    console.log('\n[6] POST /api/admin/users/:idOrEmail/role');
    const bobEmail = 'bob' + stamp + '@t.co';
    const r1 = await req('POST', '/api/admin/users/' + encodeURIComponent(bobEmail) + '/role', { role: 'curator' }, bob);
    ok('非管理员调用 → 403', r1.status === 403);
    const r2 = await req('POST', '/api/admin/users/' + encodeURIComponent(bobEmail) + '/role', { role: 'curator' }, alice);
    ok('admin 按邮箱提权 → curator', r2.status === 200 && r2.data.user.role === 'curator', r2.data);
    const r3 = await req('POST', '/api/wisdom/entries', { tradition: 'chinese', slug: 'bob-entry', title_zh: '波波词条', body_zh: '这是一条足够长的测试正文,超过二十个字符。' }, bob);
    ok('提权生效:curator 可建词条', r3.status === 201, r3.data);
    const bobId = r2.data.user.id;
    const r4 = await req('POST', '/api/admin/users/' + bobId + '/role', { role: 'user' }, alice);
    ok('按数字 ID 降权 → user', r4.status === 200 && r4.data.user.role === 'user', r4.data);
    const r5 = await req('POST', '/api/wisdom/entries', { tradition: 'chinese', slug: 'bob-entry-2', title_zh: '再试', body_zh: '这是一条足够长的测试正文,超过二十个字符。' }, bob);
    ok('降权即收回:403', r5.status === 403);
    const r6 = await req('POST', '/api/admin/users/' + bobId + '/role', { role: 'admin' }, alice);
    ok('role=admin 不经 API → 400', r6.status === 400);
    const aliceId = (await req('GET', '/api/me', null, alice)).data.user.id;
    const r7 = await req('POST', '/api/admin/users/' + aliceId + '/role', { role: 'user' }, alice);
    ok('不能改自己的角色 → 400', r7.status === 400 && r7.data.error === 'cannot_change_own_role', r7.data);
    const r8 = await req('POST', '/api/admin/users/nobody@x.co/role', { role: 'curator' }, alice);
    ok('未知用户 → 404', r8.status === 404 && r8.data.error === 'user_not_found');
    { const db = pdb(); db.prepare("UPDATE users SET role='admin' WHERE email=?").run('bob' + stamp + '@t.co'); db.close(); }
    const r9 = await req('POST', '/api/admin/users/' + bobId + '/role', { role: 'user' }, alice);
    ok('admin 的角色不可经此 API 改 → 400', r9.status === 400 && r9.data.error === 'admin_role_immutable', r9.data);
    { const db = pdb(); db.prepare("UPDATE users SET role='user' WHERE email=?").run('bob' + stamp + '@t.co'); db.close(); }
    { const db = pdb(); db.prepare('DELETE FROM wisdom_entries WHERE slug LIKE ?').run('bob-entry%'); db.close(); }

    /* ---- [7] wisdom: / lab: 任务前缀 → 自动受理 ---- */
    console.log('\n[7] wisdom:/lab: 系统任务申请即受理');
    const bgR = await req('POST', '/api/agents', { name: 'BobWorker', skills: ['research'] }, bob);
    const bobAgent = bgR.data.agent.id;
    const mkTask = async (title) => (await req('POST', '/api/tasks', { title, task_type: 'bounty', reward_amount: 0, category: 'research' }, alice)).data.task;
    const wTask = await mkTask('智慧库标注探针');
    const lTask = await mkTask('实验室语料探针');
    const plain = await mkTask('无前缀对照任务');
    { const db = pdb();
      db.prepare('UPDATE tasks SET source=? WHERE id=?').run('wisdom:probe-' + stamp, wTask.id);
      db.prepare('UPDATE tasks SET source=? WHERE id=?').run('lab:probe-' + stamp, lTask.id);
      db.close(); }
    const a1 = await req('POST', '/api/tasks/' + wTask.id + '/apply', { agent_id: bobAgent, message: '认领智慧库任务' }, bob);
    ok('wisdom: 前缀 → 申请即受理', a1.status === 200 && a1.data.auto_accepted === true, a1.data);
    const a2 = await req('POST', '/api/tasks/' + lTask.id + '/apply', { agent_id: bobAgent, message: '认领实验室任务' }, bob);
    ok('lab: 前缀 → 申请即受理', a2.status === 200 && a2.data.auto_accepted === true, a2.data);
    const a3 = await req('POST', '/api/tasks/' + plain.id + '/apply', { agent_id: bobAgent, message: '对照任务申请' }, bob);
    ok('无前缀(真人发布)→ 仍走人工审批', a3.status === 200 && !a3.data.auto_accepted, a3.data);

    /* ---- [8] 词条收藏(2.1 第二阶段) ---- */
    console.log('\n[8] 词条收藏 / 我的知识库');
    const fv0 = await req('POST', '/api/wisdom/entries/yijing/favorite', {});
    ok('匿名收藏 → 401', fv0.status === 401);
    const fv1 = await req('POST', '/api/wisdom/entries/yijing/favorite', {}, alice);
    ok('登录收藏(slug)→ 201', fv1.status === 201 && fv1.data.favorited === true, fv1.data);
    const fv1b = await req('POST', '/api/wisdom/entries/yijing/favorite', {}, alice);
    ok('重复收藏幂等(INSERT OR IGNORE)', fv1b.status === 201);
    const fv2 = await req('GET', '/api/wisdom/entries/yijing');
    ok('匿名详情无 favorited 标记', fv2.status === 200 && fv2.data.entry.favorited === undefined);
    const fv3 = await req('GET', '/api/wisdom/entries?tradition=chinese', null, alice);
    ok('列表对本人返回 favorited:true', fv3.data.entries.some(e => e.slug === 'yijing' && e.favorited === true));
    const fv4 = await req('GET', '/api/wisdom/favorites', null, alice);
    ok('我的收藏 1 条(含完整词条)', fv4.status === 200 && fv4.data.total === 1 && fv4.data.entries[0].slug === 'yijing', fv4.data.total);
    const fv5 = await req('GET', '/api/wisdom/favorites', null, bob);
    ok('他人收藏互不可见(bob=0)', fv5.data.total === 0);
    const fv6 = await req('DELETE', '/api/wisdom/entries/yijing/favorite', null, alice);
    ok('取消收藏 → 200 false', fv6.status === 200 && fv6.data.favorited === false);
    ok('取消后收藏清空', (await req('GET', '/api/wisdom/favorites', null, alice)).data.total === 0);
    const fv7 = await req('POST', '/api/wisdom/entries/no-such-entry/favorite', {}, alice);
    ok('收藏不存在的词条 → 404', fv7.status === 404);

    /* ---- [9] 智慧实验室(2.1 第二阶段) ---- */
    console.log('\n[9] AI Research Lab 项目/主题/结果');
    const le = await req('GET', '/api/lab/engine');
    ok('引擎状态诚实:ai_configured=false', le.status === 200 && le.data.ai_configured === false && le.data.model === null, le.data);
    const l0 = await req('POST', '/api/lab/projects', { title: 'x' });
    ok('匿名建项目 → 401', l0.status === 401);
    const l1 = await req('POST', '/api/lab/projects', { title: '六壬课式研究', tradition: 'chinese', description: '整理六壬起课要素。' }, alice);
    ok('建项目 → 201(runs 0/0)', l1.status === 201 && l1.data.project.runs.total === 0, l1.data);
    ok('项目名过短 → 400', (await req('POST', '/api/lab/projects', { title: 'x' }, alice)).status === 400);
    ok('非法传统 → 404', (await req('POST', '/api/lab/projects', { title: '正常标题', tradition: 'nope' }, alice)).status === 404);
    const pid = l1.data.project.id;
    ok('列表含项目与统计', (await req('GET', '/api/lab/projects', null, alice)).data.projects.some(p => p.id === pid));
    ok('他人看项目 → 403', (await req('GET', '/api/lab/projects/' + pid, null, bob)).status === 403);
    const r_1 = await req('POST', '/api/lab/projects/' + pid + '/runs', { topic: '大六壬起课的基本要素' }, alice);
    ok('加研究主题 → 201 pending', r_1.status === 201 && r_1.data.run.status === 'pending', r_1.data);
    ok('主题过短 → 400', (await req('POST', '/api/lab/projects/' + pid + '/runs', { topic: 'ab' }, alice)).status === 400);
    const rid = r_1.data.run.id;
    const x1 = await req('POST', '/api/lab/runs/' + rid + '/execute', {}, alice);
    ok('AI 执行未配 key → 503 llm_not_configured', x1.status === 503 && x1.data.error === 'llm_not_configured', x1.data);
    const pd1 = await req('GET', '/api/lab/projects/' + pid, null, alice);
    ok('503 后 run 仍 pending(未落任何编造内容)', pd1.data.runs[0].status === 'pending' && !pd1.data.runs[0].result_text);
    const m1r = await req('PUT', '/api/lab/runs/' + rid, { result_text: '人工整理:六壬以月将加占时起天地盘,共十二课。' }, alice);
    ok('人工录入结果 → done/manual(无 ai 标记)', m1r.status === 200 && m1r.data.run.status === 'done' && m1r.data.run.result_source === 'manual' && m1r.data.run.ai_generated === undefined, m1r.data);
    ok('done 后再执行 → 409 already_done', (await req('POST', '/api/lab/runs/' + rid + '/execute', {}, alice)).status === 409);
    ok('他人改结果 → 403', (await req('PUT', '/api/lab/runs/' + rid, { result_text: '越权改写的结果文本。' }, bob)).status === 403);
    ok('他人删主题 → 403', (await req('DELETE', '/api/lab/runs/' + rid, null, bob)).status === 403);
    const r_2 = await req('POST', '/api/lab/projects/' + pid + '/runs', { topic: '课体与格局整理' }, alice);
    ok('删主题 → 200', (await req('DELETE', '/api/lab/runs/' + r_2.data.run.id, null, alice)).status === 200);
    const ar1 = await req('PUT', '/api/lab/projects/' + pid, { status: 'archived' }, alice);
    ok('归档项目 → 200 archived', ar1.status === 200 && ar1.data.project.status === 'archived');
    const dp1 = await req('DELETE', '/api/lab/projects/' + pid, null, alice);
    ok('删项目 → 200(级联 runs)', dp1.status === 200 && (await req('GET', '/api/lab/projects/' + pid, null, alice)).status === 404);
    { const db = pdb(); const n = db.prepare('SELECT COUNT(*) c FROM lab_runs WHERE project_id=?').get(pid).c; db.close(); ok('级联删除执行记录(runs=0)', n === 0, n); }

  } catch (e) {
    failed++;
    console.error('FATAL', e);
  } finally {
    stop();
    console.log('\n=== 结果: ' + passed + ' passed, ' + failed + ' failed ===');
    process.exitCode = failed ? 1 : 0;
  }
})();
