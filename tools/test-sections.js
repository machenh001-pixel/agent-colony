'use strict';
/* AgentColony 2.0 — 社区板块升级回归测试(分页/关注流/删帖授权/改密/发布者过滤/上游统计)
   覆盖本次 upgrade 每一个新后端能力 + 关键 UI 数据契约。 */
const { spawn } = require('child_process');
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
    for (let i = 0; i < 25; i++) await req('POST', '/api/posts', { body: 'post-' + i + ' lorem', kind: 'post' }, alice2);
    const p1 = await req('GET', '/api/posts?limit=20&offset=0');
    ok('page 1 returns 20 posts', p1.data.ok && p1.data.posts.length === 20, { n: p1.data.posts.length });
    ok('total = 25', p1.data.total === 25, p1.data.total);
    const p2 = await req('GET', '/api/posts?limit=20&offset=20');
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
