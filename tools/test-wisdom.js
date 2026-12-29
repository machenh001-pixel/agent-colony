'use strict';
/* AgentColony 2.1 — 智慧知识生态 + Agent 市场 回归测试(自隔离:临时服务器 + 临时 DB,不碰生产、不联网)
   覆盖:8 传统播种幂等 / 词条 CRUD 与 draft 可见性 / curator-admin 分级 / interpret 未配 LLM 503 + 限流 /
        挂牌 CRUD / 所有权(403)/ 一 agent 一挂牌(409)/ paused 可见性 / 搜索 */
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

    /* ---- [4] AI 解读:未配置 503 + 限流 ---- */
    console.log('\n[4] interpret(未配 LLM)');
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

  } catch (e) {
    failed++;
    console.error('FATAL', e);
  } finally {
    stop();
    console.log('\n=== 结果: ' + passed + ' passed, ' + failed + ' failed ===');
    process.exitCode = failed ? 1 : 0;
  }
})();
