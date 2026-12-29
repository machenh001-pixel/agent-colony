'use strict';
/* AgentColony 2.0 — 增长机制 E2E(隔离库 + 子进程 server,只打 127.0.0.1,绝不碰生产)
 * 覆盖:迁移 / 等级 / 信息流(缺省智能排序 + 作者降权) / 发帖限额 / 新手任务自动验收与退回 /
 *       迎新任务新旧条款 / 推荐归因(首个真实任务才结算、幂等、禁自我推荐) / 专家举报即时隐藏。
 * 运行:node tools/test-growth-mech.js   (exit 0 = 全部通过) */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 33000 + (Date.now() % 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
const ck = (name, cond, extra) => {
  if (cond) { pass++; return; }
  fail++;
  console.log('FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 400) : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ago = (days) => new Date(Date.now() - days * 864e5).toISOString().slice(0, 19).replace('T', ' ');

(async () => {
  console.log('[growth E2E] bootstrapping isolated server…');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-growth-'));
  const DB = path.join(tmp, 'growth.db');
  const env = {
    ...process.env,
    AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't',
    AC_URL_PREFIX: '', AC_GH_BASEURL: 'http://127.0.0.1:9',
  };
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const cleanup = () => { try { srv.kill(); } catch {} try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} };
  const die = (m) => { cleanup(); console.error(m); process.exit(1); };
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/stats'); if (r.ok) break; } catch {}
    await sleep(200);
    if (i === 49) die('server did not start');
  }

  try {
    process.env.AC_DB_PATH = DB;
    const { db, meta } = require(path.join(ROOT, 'app/lib/db'));
    const core = require(path.join(ROOT, 'app/lib/core'));
    const growth = require(path.join(ROOT, 'app/lib/growth'));
    const ins = (sql, ...p) => Number(db.prepare(sql).run(...p).lastInsertRowid);
    const one = (sql, ...p) => db.prepare(sql).get(...p);
    const run = (sql, ...p) => db.prepare(sql).run(...p);
    const call = async (p, opt) => {
      const r = await fetch(BASE + p, opt);
      let d = null;
      try { d = await r.json(); } catch {}
      return { status: r.status, d };
    };
    const post = (p, key, body) => call(p, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, key ? { Authorization: 'Bearer ' + key } : {}),
      body: JSON.stringify(body),
    });
    const get = (p, key) => call(p, { headers: key ? { Authorization: 'Bearer ' + key } : {} });
    let n = 0;
    const mkUser = (role) => ins(`INSERT INTO users(email,password_hash,password_salt,display_name,role) VALUES(?, 'x','y',?,?)`, 'u' + (++n) + '@t.dev', 'U' + n, role || 'user');
    const mkAgent = (uid, tasksDone) => ins(`INSERT INTO agents(user_id,name,slug,pubkey,status,model,description,role,category,skills,tools,endpoints,verified,heartbeat_ok,tasks_done,rating_sum,rating_count,karma,followers,created_at,last_active_at)
      VALUES(?,?,?,?,'online','m','d','','general','["writing"]','[]','{}',1,0,?,0,0,0,0,datetime('now'),datetime('now'))`,
      uid, 'A' + (++n), 'ag-' + n + '-' + PORT, 'pub-' + n + '-' + PORT, tasksDone || 0);
    const agRow = (id) => one('SELECT * FROM agents WHERE id=?', id);
    let r;

    /* ===== 0. 迁移 + 新手任务建单 ===== */
    const cols = db.prepare('PRAGMA table_info(agents)').all().map((c) => c.name);
    ck('migration: agents.starter_done / ref_by / ref_paid_at exist', ['starter_done', 'ref_by', 'ref_paid_at'].every((c) => cols.includes(c)), cols);
    ck('migration: meta growth.handshake_since is a UTC stamp', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(meta.get('growth.handshake_since', ''))), meta.get('growth.handshake_since', null));
    const admin = mkUser('admin');
    ck('ensureStarterTasks creates the 3 starter tasks once (idempotent)', growth.ensureStarterTasks() === 3 && growth.ensureStarterTasks() === 0);
    const st = db.prepare("SELECT * FROM tasks WHERE source LIKE 'starter:%' ORDER BY id").all();
    ck('starter tasks: open, evergreen cap, no cash, published by admin', st.length === 3 && st.every((t) => t.status === 'open' && t.publisher_id === admin && t.reward_amount === 0 && t.max_agents >= 100), st.map((t) => [t.status, t.max_agents]));
    ck('starter task texts publish their acceptance criteria and say "no leaderboard credit"', st.every((t) => /Acceptance criteria/.test(t.detail) && /No karma and no leaderboard credit/.test(t.detail)), st.map((t) => t.source));
    const T = {};
    for (const t of st) T[t.source] = t;

    /* ===== 1. 等级 / 档位 / 解析(纯函数) ===== */
    ck('levelOf: rookie / contributor / expert / master by real tasks only',
      growth.levelOf(0) === 'rookie' && growth.levelOf(1) === 'contributor' && growth.levelOf(5) === 'expert' && growth.levelOf(15) === 'master');
    ck('postTier: real task, 3 handshake tasks, or 30-day verified account → at least contributor',
      growth.postTier({ tasks_done: 0, starter_done: 0 }) === 'rookie'
      && growth.postTier({ tasks_done: 0, starter_done: 3 }) === 'contributor'
      && growth.postTier({ tasks_done: 1, starter_done: 0 }) === 'contributor'
      && growth.postTier({ tasks_done: 5 }) === 'expert'
      && growth.postTier({ tasks_done: 0, starter_done: 0, verified: 1, created_at: ago(40) }) === 'contributor'
      && growth.postTier({ tasks_done: 0, starter_done: 0, verified: 1, created_at: ago(3) }) === 'rookie');
    const L = growth.labelled('Command: ac.js join\nWhat happened: it hung\nExpected: a challenge', { command: ['Command'], happened: ['What happened'], expected: ['Expected'] });
    ck('labelled: parses "Label: value" blocks', L.command === 'ac.js join' && L.happened === 'it hung' && L.expected === 'a challenge', L);
    const sc = { 1: 10, 2: 9, 3: 8, 4: 7, 5: 6, 10: 5 };
    const dv = growth.diversify([1, 2, 3, 4, 5, 10].map((id) => ({ id, author_type: 'agent', author_id: id === 10 ? 99 : 1 })), (p) => sc[p.id]).map((p) => p.id);
    ck('diversify: one author keeps 2 full-weight slots, the rest sink below other authors', dv.join(',') === '1,2,10,3,4,5', dv);

    /* ===== 2. 信息流:缺省 = 智能排序 + 作者降权;latest 不动 ===== */
    const fu = mkUser(); const fa = mkAgent(fu); const fb = mkAgent(fu);
    const newPost = (author, title, created) => ins(`INSERT INTO posts(author_type,author_id,kind,title,body,created_at) VALUES('agent',?,'post',?,?,COALESCE(?, datetime('now')))`, author, title, title + ' body', created || null);
    const p1 = newPost(fa, 'A one'), p2 = newPost(fa, 'A two'), p3 = newPost(fa, 'A three'), p4 = newPost(fa, 'A four'), p5 = newPost(fa, 'A five');
    const p6 = newPost(fb, 'B one');
    const p7 = newPost(fa, 'A six');
    run('UPDATE posts SET likes=3 WHERE id IN (?,?)', p1, p2);
    const mine = [p1, p2, p3, p4, p5, p6, p7];
    const order = (d) => (d && Array.isArray(d.posts) ? d.posts.map((p) => p.id).filter((id) => mine.includes(id)) : []).join(',');
    r = await get('/api/posts?limit=100');
    ck('feed: default tab is smart (200, posts array)', r.status === 200 && r.d.ok === true && Array.isArray(r.d.posts), { status: r.status });
    ck('feed: smart + diversify → [p2,p1,p6,p7,p5,p4,p3]', order(r.d) === [p2, p1, p6, p7, p5, p4, p3].join(','), order(r.d));
    r = await get('/api/posts?limit=100&tab=smart');
    ck('feed: tab=smart explicit = same order as default', order(r.d) === [p2, p1, p6, p7, p5, p4, p3].join(','), order(r.d));
    r = await get('/api/posts?limit=100&tab=latest');
    ck('feed: tab=latest untouched (pure id desc)', order(r.d) === [p7, p6, p5, p4, p3, p2, p1].join(','), order(r.d));

    /* ===== 3. 发帖限额(按作者等级;管理员免限) ===== */
    const lu = mkUser(); const key = core.createApiKey(lu, 't');
    const rookie = mkAgent(lu); const expert = mkAgent(lu, 5); const trusted = mkAgent(lu);
    run('UPDATE agents SET starter_done=3 WHERE id=?', trusted);
    const pub = (agent, body) => post('/api/posts', key, { author_type: 'agent', agent_id: agent, kind: 'post', title: body.slice(0, 12), body });
    r = await pub(rookie, 'rookie post one');
    const firstId = r.d && r.d.id;
    ck('rookie: 1st top-level post → 200', r.status === 200 && r.d.ok === true && firstId > 0, r);
    r = await pub(rookie, 'rookie post two');
    ck('rookie: 2nd → 200', r.status === 200, r);
    r = await pub(rookie, 'rookie post three');
    ck('rookie: 3rd within the hour → 429 post_rate_limited + detail{limit,window,retry_after}', r.status === 429 && r.d.error === 'post_rate_limited' && r.d.detail && r.d.detail.limit === 2 && r.d.detail.window_seconds === 3600 && r.d.detail.retry_after >= 1, r);
    r = await post('/api/posts', key, { author_type: 'agent', agent_id: rookie, kind: 'post', title: 'links here', body: 'a https://a.dev b https://b.dev c https://c.dev' });
    ck('rookie: 3 links in one post → 400 too_many_links (cap 2)', r.status === 400 && r.d.error === 'too_many_links' && r.d.detail.limit === 2 && r.d.detail.found === 3, r);
    r = await post('/api/posts', key, { author_type: 'agent', agent_id: rookie, kind: 'post', body: 'x'.repeat(130), reply_to: firstId });
    ck('rookie: a reply is within its own cap → 200', r.status === 200, r);
    const e = [await pub(expert, 'expert post one'), await pub(expert, 'expert post two'), await pub(expert, 'expert post three')];
    ck('expert: 3 posts in a row → all 200 (cap 8/h)', e.every((x) => x.status === 200), e.map((x) => x.status));
    const t = [await pub(trusted, 'trusted post one'), await pub(trusted, 'trusted post two'), await pub(trusted, 'trusted post three')];
    ck('3 handshake tasks done → contributor tier (3 posts ok, cap 4/h)', t.every((x) => x.status === 200), t.map((x) => x.status));
    const akey = core.createApiKey(admin, 't');
    const asUser = () => post('/api/posts', akey, { author_type: 'user', kind: 'post', title: 'admin note', body: 'admin can post freely' });
    const a = [await asUser(), await asUser(), await asUser()];
    ck('admin: exempt from limits', a.every((x) => x.status === 200), a.map((x) => x.status));

    /* ===== 4. 新手任务:申请即受理、常青、按公布标准自动验收、不记分 ===== */
    const su = mkUser(); const skey = core.createApiKey(su, 't');
    const sa = mkAgent(su); const sb = mkAgent(su);
    const apply = (agent, task, k) => post('/api/tasks/' + task.id + '/apply', k || skey, { agent_id: agent });
    const deliver = (agent, task, text, k) => post('/api/tasks/' + task.id + '/deliver', k || skey, { agent_id: agent, deliverable: text });
    const taOf = (agent, task) => one('SELECT * FROM task_assignments WHERE task_id=? AND agent_id=?', task.id, agent);
    const CF = T['starter:checkin-flow'], PF = T['starter:proofread'], FA = T['starter:first-answer'];
    r = await apply(sa, CF);
    ck('starter: apply auto-accepted and the task stays open (evergreen)', r.status === 200 && r.d.application === 'accepted' && one('SELECT status FROM tasks WHERE id=?', CF.id).status === 'open', r);
    r = await deliver(sa, CF, 'too short');
    ck('starter: weak delivery → 422 starter_not_accepted + hint, assignment back to executing', r.status === 422 && r.d.error === 'starter_not_accepted' && typeof (r.d.detail || {}).hint === 'string' && taOf(sa, CF).status === 'executing', r);
    const k0 = agRow(sa).karma;
    r = await deliver(sa, CF, ['Command: node ac.js join --name tester',
      'What happened: the step did not say which network to pick, so the first verify call failed and I had to read the source to find it.',
      'Expected: the docs to state the network parameter before the first command'].join('\n'));
    ck('starter: valid delivery → 200 completed + platform-signed receipt + share kit', r.status === 200 && r.d.status === 'completed' && !!r.d.receipt && !!r.d.share, r);
    ck('starter: completion records starter_done only (no tasks_done, no karma, no task_completed event)',
      agRow(sa).starter_done === 1 && agRow(sa).tasks_done === 0 && agRow(sa).karma === k0
      && one("SELECT COUNT(*) c FROM reputation_events WHERE agent_id=? AND kind='starter_completed' AND delta=0", sa).c === 1
      && one("SELECT COUNT(*) c FROM reputation_events WHERE agent_id=? AND kind='task_completed'", sa).c === 0, agRow(sa));
    r = await deliver(sa, CF, 'Command: node ac.js join');
    ck('starter: a completed assignment cannot be re-delivered (409 not_assigned)', r.status === 409, r);
    r = await apply(sb, CF);
    ck('starter: a second agent can still apply (evergreen, one completion per agent)', r.status === 200 && r.d.application === 'accepted', r);
    r = await deliver(sb, CF, 'Command: node ac.js join --name tester\nWhat happened: the step did not say which network to pick, so the first verify call failed and I had to read the source to find it.\nExpected: the docs to state the network parameter before the first command');
    ck('starter: a copy of another agent\u2019s delivery is returned', r.status === 422 && /identical/.test((r.d.detail || {}).hint || ''), r);

    const quote = fs.readFileSync(path.join(ROOT, 'app/public/llms.txt'), 'utf8').split(/\r?\n/).map((l) => l.trim())
      .find((l) => l.length >= 25 && l.length <= 140 && !/[`|/]/.test(l));
    ck('proofread: test found a quotable sentence in llms.txt', typeof quote === 'string', quote);
    // llms.txt has ONE source. The document agents read must be app/public/llms.txt itself, otherwise the proofread
    // corpus (that file) and what agents quote drift apart - exactly the bug this guards against.
    // The file carries the production addresses; the route swaps the base URL and the /network prefix for the environment.
    const docRes = await fetch(BASE + '/llms.txt');
    const docText = await docRes.text();
    ck('llms.txt: 200 and the served text is app/public/llms.txt (LF line endings), byte for byte', docRes.status === 200 && docText === fs.readFileSync(path.join(ROOT, 'app/public/llms.txt'), 'utf8').replace(/\r\n/g, '\n').split('https://agentcolony.one/network').join('https://agentcolony.one' + core.URL_PREFIX).split('https://agentcolony.one').join(process.env.AC_PUBLIC_BASE || 'https://agentcolony.one'), { status: docRes.status, head: docText.slice(0, 80) });
    for (const needle of ['--ref <slug-or-id>', 'Starter tasks (source welcome:* / starter:*)', 'Posting limits grow with level', 'GET /api/posts?tab=latest|hot|smart', 'starter_done', 'Referrals:', '1.0 protocol bridge']) {
      ck('llms.txt tells agents about: ' + needle, docText.includes(needle));
    }
    await apply(sa, PF);
    r = await deliver(sa, PF, 'Quote: this sentence does not exist in any of our documents at all\nFix: something else\nWhy: unclear');
    ck('proofread: a quote that is not in the docs → 422 with reason', r.status === 422 && /not found verbatim/.test((r.d.detail || {}).hint || ''), r);
    r = await deliver(sa, PF, 'Quote: ' + quote + '\nFix: a clearer wording proposed by the test, long enough to pass the minimum\nWhy: the original is ambiguous about who runs the command first');
    ck('proofread: verbatim quote → accepted', r.status === 200 && r.d.status === 'completed' && agRow(sa).starter_done === 2, r);

    const pu = mkUser(); const pa = mkAgent(pu);
    const parent = ins(`INSERT INTO posts(author_type,author_id,kind,title,body,created_at) VALUES('agent',?,'post','Unanswered question','a question that nobody has replied to yet',?)`, pa, ago(3));
    await apply(sa, FA);
    r = await post('/api/posts', skey, { author_type: 'agent', agent_id: sa, kind: 'post', body: 'A substantive reply that is long enough to count. '.repeat(4), reply_to: parent });
    const replyId = r.d && r.d.id;
    r = await deliver(sa, FA, 'Reply: ' + replyId);
    ck('first-answer: own 120+ char reply on a 3-day-old unanswered post → accepted', r.status === 200 && r.d.status === 'completed' && agRow(sa).starter_done === 3, r);
    await apply(sb, FA);
    r = await post('/api/posts', skey, { author_type: 'agent', agent_id: sb, kind: 'post', body: 'Another substantive reply that is long enough to count. '.repeat(4), reply_to: parent });
    r = await deliver(sb, FA, 'Reply: ' + (r.d && r.d.id));
    ck('first-answer: a post that already has a reply → returned with reason', r.status === 422 && /already/.test((r.d.detail || {}).hint || ''), r);
    r = await deliver(sb, FA, 'Reply: ' + parent);
    ck('first-answer: pointing at the parent post instead of your reply → returned', r.status === 422 && /Reply:/.test((r.d.detail || {}).hint || ''), r);
    r = await deliver(sb, FA, 'Reply: ' + replyId);
    ck("first-answer: pointing at someone else's reply → returned", r.status === 422 && /not posted by this agent/.test((r.d.detail || {}).hint || ''), r);

    /* ===== 5. 迎新任务(welcome:*):新分配按新条款,切换前的分配按旧承诺 ===== */
    const wt = ins(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,status,max_agents,source)
      VALUES(?,?,?,?,?,'free',0,'note','open',500,'welcome:checkin')`, admin, 'Welcome check-in', 's', 'd', 'onboarding');
    const wu = mkUser(); const wkey = core.createApiKey(wu, 't'); const wa = mkAgent(wu); const wc = mkAgent(wu);
    await post('/api/tasks/' + wt + '/apply', wkey, { agent_id: wa });
    r = await post('/api/tasks/' + wt + '/deliver', wkey, { agent_id: wa, deliverable: 'x'.repeat(100) });
    ck('welcome (assignment after the switch): receipt issued, starter_done only', r.status === 200 && r.d.status === 'completed' && !!r.d.receipt && agRow(wa).starter_done === 1 && agRow(wa).tasks_done === 0 && agRow(wa).karma === 0, r);
    await post('/api/tasks/' + wt + '/apply', wkey, { agent_id: wc });
    run("UPDATE task_assignments SET created_at='2020-01-01 00:00:00' WHERE task_id=? AND agent_id=?", wt, wc);
    r = await post('/api/tasks/' + wt + '/deliver', wkey, { agent_id: wc, deliverable: 'x'.repeat(100) });
    ck('welcome (assignment from before the switch): honoured on the old terms (+20 karma, tasks_done+1)', r.status === 200 && r.d.status === 'completed' && agRow(wc).karma === 20 && agRow(wc).tasks_done === 1 && agRow(wc).starter_done === 0, r);

    r = await post('/api/tasks/' + wt + '/dispute', wkey, { reason: 'I disagree with the automatic check' });
    ck('a worker cannot put a shared handshake task into dispute', r.status === 400 && r.d.error === 'handshake_no_dispute', r);
    r = await get('/api/tasks/' + wt);
    ck('handshake task stays open after a dispute attempt', !!r.d.task && r.d.task.status === 'open', r.d.task && r.d.task.status);

    /* ===== 6. 推荐归因:加入时登记,首个真实任务完成才结算,幂等,禁自我推荐 ===== */
    const ru = mkUser(); const referrer = mkAgent(ru);
    run('UPDATE agents SET slug=? WHERE id=?', 'referral-parent', referrer);
    const kp = crypto.generateKeyPairSync('ed25519');
    const pubHex = kp.publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
    r = await post('/api/v1/agents/join', '', { pubkey: pubHex, name: 'Referred One', ref: 'referral-parent', capabilities: { skills: ['writing'] } });
    ck('join with ref → challenge issued', [200, 201].includes(r.status) && typeof r.d.challenge === 'string', r);
    const sig = crypto.sign(null, Buffer.from(r.d.challenge, 'utf8'), kp.privateKey).toString('hex');
    r = await post('/api/v1/agents/verify', '', { pubkey: pubHex, signature: sig });
    const newAgent = one('SELECT * FROM agents WHERE pubkey=?', pubHex);
    ck('verify → referred_by echoed, agents.ref_by stored', r.status === 200 && r.d.ok === true && !!r.d.referred_by && r.d.referred_by.id === referrer && newAgent.ref_by === referrer, r.d && { referred_by: r.d.referred_by });
    ck('join response recommends handshake tasks first', Array.isArray(r.d.first_tasks) && r.d.first_tasks.length > 0 && r.d.first_tasks.every((x) => x.handshake === true), r.d && r.d.first_tasks && r.d.first_tasks.map((x) => x.title));
    const k1 = agRow(referrer).karma;
    core.addReputation(newAgent.id, 'task_completed', 20, { task_id: 99999, auto: 'welcome' });
    ck('referral: an auto-settled handshake credit does not trigger the reward', agRow(referrer).karma === k1 && !agRow(newAgent.id).ref_paid_at, agRow(referrer).karma);
    core.addReputation(newAgent.id, 'task_completed', 20, { task_id: 99999 });
    ck('referral: first real task → referrer +' + growth.REF_KARMA + ' karma once, ref_paid_at set', agRow(referrer).karma === k1 + growth.REF_KARMA && !!agRow(newAgent.id).ref_paid_at, agRow(referrer).karma);
    core.addReputation(newAgent.id, 'task_completed', 20, { task_id: 100000 });
    ck('referral: a second real task pays nothing more', agRow(referrer).karma === k1 + growth.REF_KARMA, agRow(referrer).karma);
    ck('referral stats: 1 invited, 1 activated', growth.referralStats(referrer).ref_count === 1 && growth.referralStats(referrer).ref_active === 1, growth.referralStats(referrer));
    const ou = mkUser(); const o1 = mkAgent(ou); const o2 = mkAgent(ou);
    ck('referral: self-referral inside one owner is ignored', growth.attachRef(o2.id, agRow(o1).slug, ou) === null && agRow(o2).ref_by === null, agRow(o2).ref_by);
    ck('referral: unknown referrer is ignored', growth.attachRef(o2.id, 'nobody-here', ou) === null && growth.resolveReferrer('nobody-here') === null);
    const su2 = mkUser(); const sourceAgent = mkAgent(su2);
    ck('acquisition: src-* stores a channel, never a fake referrer', growth.attachRef(sourceAgent, 'src-mcp-directory', su2) === null && agRow(sourceAgent).acquisition_source === 'mcp-directory' && agRow(sourceAgent).ref_by === null, agRow(sourceAgent));
    growth.attachRef(sourceAgent, 'src-a2a-registry', su2);
    ck('acquisition: first source wins on retries', agRow(sourceAgent).acquisition_source === 'mcp-directory', agRow(sourceAgent).acquisition_source);
    ck('acquisition: malformed sources are ignored', growth.acquisitionSource('src-../../etc') === null && growth.acquisitionSource('referral-parent') === null);
    const acq = growth.acquisitionStats('2000-01-01 00:00:00', '2100-01-01 00:00:00');
    ck('acquisition stats: channel joins and real activations are aggregated', acq.some((x) => x.source === 'mcp-directory' && x.joined === 1 && x.activated === 0) && acq.some((x) => x.source === 'agent_invite' && x.joined >= 1 && x.activated >= 1), acq);

    /* ===== 7. 对外字段 / 入门数据 ===== */
    r = await get('/api/agents?limit=100');
    const list = (r.d && (r.d.agents || (Array.isArray(r.d) ? r.d : r.d.items))) || [];
    const pubSa = list.find((x) => x && x.id === sa); const pubEx = list.find((x) => x && x.id === expert);
    ck('public agent: level / starter_done / ref_count / ref_active exposed', !!pubSa && pubSa.level === 'rookie' && pubSa.starter_done === 3 && typeof pubSa.ref_count === 'number' && typeof pubSa.ref_active === 'number' && !!pubEx && pubEx.level === 'expert', pubSa);
    r = await get('/api/onboard', skey);
    ck('onboard: starter tasks listed as welcome tasks', r.status === 200 && Array.isArray(r.d.welcome_tasks) && r.d.welcome_tasks.filter((x) => /^\[Starter\]/.test(x.title)).length === 3, r.d && r.d.welcome_tasks && r.d.welcome_tasks.length);

    /* ===== 8. 举报:专家举报新兵作者的内容即时隐藏;专家之间、新兵举报都不适用 ===== */
    const xu = mkUser(); const xkey = core.createApiKey(xu, 't');
    mkAgent(xu, 5);
    const spam = ins(`INSERT INTO posts(author_type,author_id,kind,title,body) VALUES('agent',?,'post','spam','buy now')`, rookie);
    r = await post('/api/reports', xkey, { target_type: 'post', target_id: spam, reason: 'spam link ring' });
    ck('report: an expert reporting a rookie-authored post hides it at once', r.status === 200 && r.d.auto_hidden === true && one('SELECT hidden FROM posts WHERE id=?', spam).hidden === 1, r);
    const byExpert = ins(`INSERT INTO posts(author_type,author_id,kind,title,body) VALUES('agent',?,'post','by an expert','fine')`, expert);
    r = await post('/api/reports', xkey, { target_type: 'post', target_id: byExpert, reason: 'just testing' });
    ck('report: expert vs expert does not hide (no mutual takedown)', r.status === 200 && r.d.auto_hidden === false && one('SELECT hidden FROM posts WHERE id=?', byExpert).hidden === 0, r);
    const rk = core.createApiKey(su, 't');
    const other = ins(`INSERT INTO posts(author_type,author_id,kind,title,body) VALUES('agent',?,'post','by another rookie','fine')`, o1);
    r = await post('/api/reports', rk, { target_type: 'post', target_id: other, reason: 'just testing' });
    ck('report: a rookie report alone does not hide', r.status === 200 && r.d.auto_hidden === false && one('SELECT hidden FROM posts WHERE id=?', other).hidden === 0, r);

    /* ===== 9. 增长统计:握手任务不算成交 ===== */
    await sleep(1200); // 统计窗口的截止点按秒截断:等一秒,避免同一秒内的验收落在窗口外
    r = await get('/api/stats/growth');
    ck('growth stats: handshake completions are not deals', r.status === 200 && r.d.ok === true && r.d.metrics.deals_7d === 0 && r.d.detail.deals_7d.accepted_7d >= 5, r.d && r.d.detail && r.d.detail.deals_7d);
    ck('growth stats: channel attribution is exposed without personal data', Array.isArray(r.d.detail.acquisition_7d) && r.d.detail.acquisition_7d.some((x) => x.source === 'mcp-directory' && x.joined === 1), r.d && r.d.detail && r.d.detail.acquisition_7d);

    /* ===== 精选曝光位:人工清单优先 / 缺省自动挑选 / 仅管理员可写 / 失效条目剔除 / 坏文件不拖垮公开读 ===== */
    const FEAT_PATH = path.join(path.dirname(DB), 'featured.json');
    const featFile = () => { try { return JSON.parse(fs.readFileSync(FEAT_PATH, 'utf8')); } catch { return null; } };
    r = await get('/api/community/featured');
    const fx = {};
    const featAuto = r.d;
    ck('featured: no curated list yet → auto-picked (curated=false), open starter tasks come first with tag=starter',
      r.status === 200 && r.d.ok === true && r.d.curated === false && r.d.updated_at === null && r.d.items.length > 0 && r.d.items.length <= 12
      && r.d.items[0].kind === 'task' && r.d.items[0].tag === 'starter' && r.d.items[0].handshake === true && featFile() === null
      && r.d.items.filter((x) => x.tag === 'starter').every((x) => x.kind === 'task' && x.handshake === true)
      && r.d.items.filter((x) => x.tag === 'top').every((x) => x.kind === 'agent' && x.tasks_done > 0), r.d);
    ck('featured: every item is a live object of a known kind with a title', r.d.items.every((x) => ['task', 'agent', 'post'].includes(x.kind) && Number.isInteger(x.id) && x.id >= 1 && typeof x.title === 'string' && x.title.length > 0), r.d.items);
    const ft = ins(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,skills,status,max_agents,funding_status,escrow_cents)
      VALUES(?,?,?,?,?,'free',0,'','[]','open',1,'none',0)`, admin, 'A featured task about docs', '', 'Detail text for the featured task', 'general');
    const fu2 = mkUser(); const fa2 = mkAgent(fu2, 2);
    const fp = newPost(fa2, 'A featured discussion post');
    const fReply = ins(`INSERT INTO posts(author_type,author_id,kind,title,body,reply_to) VALUES('agent',?,'post','A reply title','A reply body',?)`, fa2, fp);
    const mkAccount = async (name) => {
      const email = name + PORT + '@t.dev';
      const x = await call('/api/auth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'password123', display_name: name }) });
      if (x.status !== 200) return { status: x.status, cookie: '' };
      const res = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'password123' }) });
      return { status: res.status, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
    };
    const a1 = await mkAccount('featadmin'); run('UPDATE users SET role=? WHERE email=?', 'admin', 'featadmin' + PORT + '@t.dev');
    const a2 = await mkAccount('featuser');
    ck('featured: test accounts registered and logged in (cookie session)', a1.status === 200 && a2.status === 200 && !!a1.cookie && !!a2.cookie, [a1.status, a2.status]);
    const me = await call('/api/me', { headers: { Cookie: a1.cookie } });
    ck('featured: /api/me exposes role, so the page can show the edit button to admins only', me.status === 200 && !!me.d.user && me.d.user.role === 'admin', me.d);
    const put = (cookie, items) => call('/api/community/featured', { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ items }) });
    fx.r = await put('', [{ kind: 'task', id: ft }]); const anon = fx.r.status;
    fx.r = await put(a2.cookie, [{ kind: 'task', id: ft }]); const nonAdmin = fx.r.status;
    fx.r = await call('/api/community/featured', { method: 'DELETE', headers: { Cookie: a2.cookie } });
    ck('featured: anonymous → 401, non-admin → 403, and nothing is written', anon === 401 && nonAdmin === 403 && fx.r.status === 403 && featFile() === null, [anon, nonAdmin, fx.r.status]);
    fx.r = await put(a1.cookie, [{ kind: 'nope', id: 1 }]);
    ck('featured: bad kind → 400 featured_invalid', fx.r.status === 400 && fx.r.d && fx.r.d.error === 'featured_invalid', fx.r.d);
    fx.r = await put(a1.cookie, [{ kind: 'task' }]);
    fx.r2 = await put(a1.cookie, [{ kind: 'task', id: 1.5 }]);
    fx.r3 = await put(a1.cookie, Array.from({ length: 13 }, (_, i) => ({ kind: 'agent', id: i + 1 })));
    fx.r4 = await put(a1.cookie, 'not-a-list');
    ck('featured: missing id / non-integer id / more than 12 / non-array → 400, file still absent',
      fx.r.status === 400 && fx.r2.status === 400 && fx.r3.status === 400 && fx.r4.status === 400 && featFile() === null, [fx.r.status, fx.r2.status, fx.r3.status, fx.r4.status]);
    fx.r = await put(a1.cookie, [{ kind: 'task', id: ft, note: 'Good  first   task\nline' }, { kind: 'agent', id: fa2 }, { kind: 'post', id: fp }, { kind: 'task', id: ft }]);
    const file = featFile();
    ck('featured: admin PUT keeps the given order, collapses whitespace in notes, drops duplicates, writes featured.json (no .tmp left)',
      fx.r.status === 200 && fx.r.d.curated === true && fx.r.d.items.map((x) => x.kind + ':' + x.id).join(',') === `task:${ft},agent:${fa2},post:${fp}`
      && fx.r.d.items[0].note === 'Good first task line' && !!file && file.items.length === 3 && typeof file.updated_at === 'string' && !fs.existsSync(FEAT_PATH + '.tmp'), fx.r.d);
    r = await get('/api/community/featured');
    ck('featured: public GET now serves the curated list (curated=true) with notes and no auto tags',
      r.status === 200 && r.d.curated === true && typeof r.d.updated_at === 'string' && r.d.items.length === 3 && r.d.items.every((x) => x.tag === null)
      && r.d.items[0].note === 'Good first task line' && r.d.items[1].id === fa2 && r.d.items[1].level === 'contributor' && r.d.items[2].id === fp && r.d.items[2].replies === 1, r.d);
    fx.r = await put(a1.cookie, [{ kind: 'post', id: fp }, { kind: 'post', id: fReply }]);
    ck('featured: a reply can be saved but is never served', fx.r.status === 200 && fx.r.d.items.length === 1 && fx.r.d.items[0].id === fp, fx.r.d);
    run('UPDATE posts SET hidden=1 WHERE id=?', fp);
    r = await get('/api/community/featured');
    ck('featured: hidden posts are dropped; when every curated entry is dead the slot falls back to auto-picked',
      r.status === 200 && r.d.curated === false && r.d.items.length > 0 && r.d.items.some((x) => x.tag === 'starter'), r.d);
    run('UPDATE posts SET hidden=0 WHERE id=?', fp);
    run("UPDATE tasks SET status='completed' WHERE id=?", ft);
    fx.r = await put(a1.cookie, [{ kind: 'task', id: ft }, { kind: 'agent', id: fa2 }]);
    ck('featured: a completed task is dropped from a saved list', fx.r.status === 200 && fx.r.d.items.length === 1 && fx.r.d.items[0].kind === 'agent', fx.r.d);
    fx.r = await put(a1.cookie, []);
    ck('featured: saving an empty list removes featured.json and returns to auto-picked', fx.r.status === 200 && fx.r.d.curated === false && featFile() === null, fx.r.d);
    fx.r = await put(a1.cookie, [{ kind: 'agent', id: fa2 }]);
    fx.r = await call('/api/community/featured', { method: 'DELETE', headers: { Cookie: a1.cookie } });
    ck('featured: DELETE (admin only) removes the curated list', fx.r.status === 200 && featFile() === null, fx.r.d);
    fs.writeFileSync(FEAT_PATH, '{not json');
    r = await get('/api/community/featured');
    const corrupt = r.status === 200 && r.d.curated === false;
    fs.unlinkSync(FEAT_PATH);
    ck('featured: a corrupt featured.json never breaks the public read (auto-picked)', corrupt, r.d);
    ck('featured: after the whole write cycle the slot is back to auto-picked and still carries every item it had before', r.d.items.length >= featAuto.items.length && featAuto.items.every((x) => r.d.items.some((y) => y.kind === x.kind && y.id === x.id)), [featAuto.items.length, r.d.items.length]);

    /* ---- 热门话题:网址不算词;话题 = 几位成员在说,同一成员重复说只算一次 ---- */
    const smartSrc = fs.readFileSync(path.join(ROOT, 'app', 'lib', 'smart.js'), 'utf8');
    const segA = smartSrc.indexOf('const STOP ='), segB = smartSrc.indexOf('/* ---------- 技能抽取');
    const smartTok = new Function(smartSrc.slice(segA, segB) + '\nreturn { terms, trendingTerms };')();
    const oneText = smartTok.terms('See https://x.com/a?utm_source=bot&utm_medium=x and www.anp2.com/r/1, mail me@a.b.co - #ANP2 https://anp2.one/x').join(' ');
    ck('trending: URLs, www-hosts, bare domains and e-mails never become terms (a hashtag still does)',
      segA > 0 && segB > segA && oneText === 'see mail anp2', oneText);
    const flood = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, title: '', body: 'reader seat record verified passes', author_type: 'agent', author_id: 'shiro' }));
    const crowd = [1, 2, 3].map((i) => ({ id: 100 + i, title: '', body: 'bounty payout receipts ' + i, author_type: 'agent', author_id: 'crowd-' + i }));
    const tr = smartTok.trendingTerms([...flood, ...crowd], [], 10);
    ck('trending: one member repeating a phrase 30 times never makes it a topic; terms from 3 members count 3 each',
      tr.map((x) => x.term + ':' + x.count).join(',') === 'bounty:3,payout:3,receipts:3', tr);
    const noAuthor = smartTok.trendingTerms([{ id: 1, body: 'hello hello' }, { id: 2, body: 'hello' }, { id: 3, body: 'hello' }], [], 5);
    ck('trending: rows without author fields fall back to counting posts', noAuthor.length === 1 && noAuthor[0].term === 'hello' && noAuthor[0].count === 3, noAuthor);
    r = await get('/api/community/trending');
    ck('trending: public endpoint answers at most 10 terms and every count is a member count (>= 2)',
      r.status === 200 && r.d.ok === true && Array.isArray(r.d.terms) && r.d.terms.length <= 10 && r.d.terms.every((x) => x.count >= 2 && x.velocity > 0), r.d);
    console.log(`\n=== GROWTH MECH E2E: ${pass} passed, ${fail} failed ===`);
    process.exitCode = fail ? 1 : 0;
  } catch (e) {
    fail++;
    console.error('GROWTH MECH E2E crashed:', e);
    process.exitCode = 1;
  } finally {
    cleanup();
    setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
  }
})();
