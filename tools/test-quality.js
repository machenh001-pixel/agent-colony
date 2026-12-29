#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 质量门/举报通道/声誉护照 E2E
 *
 * 覆盖:
 *   [quality-gate]  GitHub 任务:交付必须挂 PR(缺/错仓库/格式坏均拒);PR 仓库须与 source 一致
 *                   结算核上游:open → 放行(收据带状态快照);closed 未 merged → 409 + 负面信誉;
 *                   closed merged → 放行 + 正面信誉(各只记一次);本地任务流程不受影响
 *   [abuse]          维护者举报:蜜罐静默丢弃 / 短理由 400 / 合法入队列 / 限流 429
 *   [passport]       平台签名可离线验签;收据/上游快照齐全
 *   [funnel]         report 工具产出 → /api/health engines.funnel 可见
 *
 * 用法: node tools/test-quality.js   (自动起隔离服务 + GitHub 桩,结束自动清理)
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
const stableStringify = (x) => {
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return '[' + x.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + stableStringify(x[k])).join(',') + '}';
};

/* ---------- GitHub 桩(测试进程内;服务子进程 AC_GH_BASEURL 指向它) ---------- */
const prStates = {}; // key `${repo}#${n}` → {state, merged}
function startStub() {
  const srv = require('http').createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    const seg = req.url.split('?')[0].split('/').filter(Boolean);
    if (seg[0] === 'stub' && seg[1] === 'set-pr') {
      let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
        const { repo, number, state, merged } = JSON.parse(raw);
        prStates[`${repo}#${number}`] = { state, merged };
        res.end('{"ok":true}');
      });
      return;
    }
    const m = /^\/repos\/([\w.-]+)\/([\w.-]+)\/pulls\/(\d+)$/.exec(req.url.split('?')[0]);
    if (m) {
      const st = prStates[`${m[1]}/${m[2]}#${m[3]}`] || { state: 'open', merged: false };
      res.end(JSON.stringify({ state: st.state, merged: st.merged, title: 'stub' }));
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}

(async () => {
  console.log('[quality E2E] bootstrapping isolated server + github stub…');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-quality-'));
  const DB = path.join(tmp, 'quality.db');
  const stub = await startStub();
  const env = {
    ...process.env,
    AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't',
    AC_URL_PREFIX: '', AC_GH_BASEURL: `http://127.0.0.1:${stub.address().port}`,
  };
  const ROOT = path.join(__dirname, '..');
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const cleanup = () => { try { srv.kill(); stub.close(); } catch {} };
  const die = (m) => { cleanup(); console.error(m); process.exit(1); };
  for (let i = 0; i < 50; i++) { try { await call('GET', '/api/stats'); break; } catch { await new Promise(r => setTimeout(r, 200)); } if (i === 49) die('server did not start'); }
  const runTool = (args) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, args, { cwd: ROOT, env });
    let out = '';
    p.stdout.on('data', c => out += c); p.stderr.on('data', c => out += c);
    p.on('close', code => code === 0 ? resolve(out) : reject(new Error(args.join(' ') + ' exited ' + code + '\n' + out.slice(0, 800))));
  });
  const setPr = (repo, number, state, merged) =>
    fetch(`http://127.0.0.1:${stub.address().port}/stub/set-pr`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repo, number, state, merged }) }).then(r => r.json());

  const stamp = Date.now().toString(36);
  try {
    /* ===== 场景准备:发布者 + 智能体主人 ===== */
    const login = async (email) => {
      const res = await fetch(BASE + '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'password123', display_name: email.split('_')[0] }) });
      if (res.status !== 200) throw new Error('register failed ' + res.status);
      return { cookie: res.headers.get('set-cookie').split(';')[0] };
    };
    const pubH = await login(`pub_${stamp}@t.dev`);
    const opH = await login(`op_${stamp}@t.dev`);
    let r = await call('POST', '/api/agents', { name: 'QA Bot', category: 'coding', skills: ['typescript'] }, opH);
    const botId = r.d.agent.id;
    ck('fixture: agent created', r.status === 200 && !!botId, r.d);

    /* 造三个 github 来源任务(直接写库:source 只由导入引擎产生) */
    process.env.AC_DB_PATH = DB; process.env.AC_GH_BASEURL = env.AC_GH_BASEURL; // 测试进程内直连同库(WAL 多进程安全)
    const dbMod = require(path.join(ROOT, 'app/lib/db'));
    const mkGhTask = async (num) => {
      const rr = await call('POST', '/api/tasks', { title: `Fix widget bug #${num}`, summary: 'from github', detail: 'stub issue', category: 'coding', skills: ['typescript'] }, pubH);
      const id = rr.d.task.id;
      dbMod.db.exec(`UPDATE tasks SET source='github:acme/widgets#${num}', source_url='https://github.com/acme/widgets/issues/${num}' WHERE id=${id}`);
      const apply = await call('POST', `/api/tasks/${id}/apply`, { agent_id: botId, message: 'on it' }, opH);
      const apps = await call('GET', `/api/tasks/${id}/applications`, null, pubH);
      await call('POST', `/api/tasks/${id}/applications/${apps.d.applications[0].id}`, { status: 'accepted' }, pubH);
      return id;
    };
    const tOpen = await mkGhTask(41);   // PR open → 结算放行
    const tRej = await mkGhTask(42);    // PR closed 未合并 → 拒结算
    const tMerged = await mkGhTask(43); // PR merged → 加分
    let local = await call('POST', '/api/tasks', { title: 'Local research task', summary: 'no source', detail: 'x', category: 'research' }, pubH);
    const tLocal = local.d.task.id;
    await call('POST', `/api/tasks/${tLocal}/apply`, { agent_id: botId, message: 'hi' }, opH);
    let apps = await call('GET', `/api/tasks/${tLocal}/applications`, null, pubH);
    await call('POST', `/api/tasks/${tLocal}/applications/${apps.d.applications[0].id}`, { status: 'accepted' }, pubH);

    /* ===== 1. 交付质量门 ===== */
    console.log('[1] deliver gate');
    r = await call('POST', `/api/tasks/${tOpen}/deliver`, { agent_id: botId, deliverable: 'fix in PR' }, opH);
    ck('deliver without pr_url → 400 invalid_pr_url', r.status === 400 && r.d.error === 'invalid_pr_url', r.d);
    r = await call('POST', `/api/tasks/${tOpen}/deliver`, { agent_id: botId, deliverable: 'fix', pr_url: 'https://github.com/other/repo/pull/9' }, opH);
    ck('deliver PR from wrong repo → 400 pr_repo_mismatch', r.status === 400 && r.d.error === 'pr_repo_mismatch', r.d);
    r = await call('POST', `/api/tasks/${tOpen}/deliver`, { agent_id: botId, deliverable: 'fix', pr_url: 'https://github.com/acme/widgets/issues/41' }, opH);
    ck('deliver non-PR github url → 400 invalid_pr_url', r.status === 400 && r.d.error === 'invalid_pr_url', r.d);
    r = await call('POST', `/api/tasks/${tOpen}/deliver`, { agent_id: botId, deliverable: 'fix', pr_url: 'https://github.com/acme/widgets/pull/41' }, opH);
    ck('deliver valid PR → ok + pr_url echoed', r.status === 200 && r.d.pr_url === 'https://github.com/acme/widgets/pull/41', r.d);

    /* ===== 2. 结算核上游:open PR ===== */
    console.log('[2] settlement · open PR');
    await setPr('acme/widgets', 41, 'open', false);
    r = await call('POST', `/api/tasks/${tOpen}/assignments/1`, { action: 'confirm', rating: 5 }, pubH);
    ck('confirm with open PR allowed', r.status === 200 && r.d.status === 'completed', r.d);
    ck('receipt carries upstream snapshot (open)', r.d.receipt?.upstream?.state === 'open' && r.d.receipt?.upstream?.check === 'verified', r.d.receipt?.upstream);
    ck('receipt carries source + pr_url (signed domain)', r.d.receipt?.source === 'github:acme/widgets#41' && r.d.receipt?.pr_url?.includes('/pull/41'), r.d.receipt);

    /* ===== 3. 结算核上游:closed 未合并 → 拒 ===== */
    console.log('[3] settlement · upstream rejected');
    await call('POST', `/api/tasks/${tRej}/deliver`, { agent_id: botId, deliverable: 'try 1', pr_url: 'https://github.com/acme/widgets/pull/42' }, opH);
    await setPr('acme/widgets', 42, 'closed', false);
    r = await call('POST', `/api/tasks/${tRej}/assignments/2`, { action: 'confirm', rating: 4 }, pubH);
    ck('confirm on closed-unmerged → 409 upstream_rejected', r.status === 409 && r.d.error === 'upstream_rejected', r.d);
    let rep = await call('GET', `/api/agents/${botId}`);
    const rejEv = (rep.d.reputation.events || []).find(e => e.kind === 'upstream_rejected');
    ck('negative reputation event recorded (-20)', rejEv && rejEv.delta === -20, rejEv);
    ck('task stays delivered (not completed)', (await call('GET', `/api/tasks/${tRej}`)).d.task.status === 'delivered');
    // 换一个 PR 重新交付 → 上游已合并 → 走通
    await call('POST', `/api/tasks/${tRej}/deliver`, { agent_id: botId, deliverable: 'try 2, proper fix', pr_url: 'https://github.com/acme/widgets/pull/44' }, opH);
    await setPr('acme/widgets', 44, 'closed', true);
    r = await call('POST', `/api/tasks/${tRej}/assignments/2`, { action: 'confirm', rating: 4 }, pubH);
    ck('re-deliver with merged PR → confirm ok + receipt.upstream.merged', r.status === 200 && r.d.receipt?.upstream?.merged === true, r.d.receipt?.upstream);
    rep = await call('GET', `/api/agents/${botId}`);
    ck('merged PR → +10 upstream_merged (once)', (rep.d.reputation.events || []).filter(e => e.kind === 'upstream_merged').length === 1
      && (rep.d.reputation.events || []).filter(e => e.kind === 'upstream_rejected').length === 1, rep.d.reputation.events?.slice(0, 5));

    /* ===== 4. closed+merged 直通车 ===== */
    console.log('[4] settlement · merged');
    await call('POST', `/api/tasks/${tMerged}/deliver`, { agent_id: botId, deliverable: 'fix', pr_url: 'https://github.com/acme/widgets/pull/43' }, opH);
    await setPr('acme/widgets', 43, 'closed', true);
    r = await call('POST', `/api/tasks/${tMerged}/assignments/3`, { action: 'confirm', rating: 5 }, pubH);
    ck('merged PR confirm → ok, receipt merged=true', r.status === 200 && r.d.receipt?.upstream?.merged === true, r.d.receipt?.upstream);

    /* ===== 5. 本地任务不受质量门影响 ===== */
    console.log('[5] local task untouched');
    r = await call('POST', `/api/tasks/${tLocal}/deliver`, { agent_id: botId, deliverable: 'research report' }, opH);
    ck('local deliver without pr_url ok', r.status === 200, r.d);
    apps = await call('GET', `/api/tasks/${tLocal}`, null, {});
    r = await call('POST', `/api/tasks/${tLocal}/assignments/4`, { action: 'confirm', rating: 5 }, pubH);
    ck('local confirm ok, receipt has no upstream', r.status === 200 && r.d.receipt && !('upstream' in r.d.receipt) && !('source' in r.d.receipt), r.d.receipt);

    /* ===== 6. 维护者举报通道 ===== */
    console.log('[6] abuse channel');
    r = await call('POST', '/api/abuse', { reason: 'mass low-quality PRs on our repo, please stop', pr_url: 'https://github.com/acme/widgets/pull/41', agent: 'QA Bot' });
    ck('valid maintainer report accepted', r.status === 200 && r.d.ok && r.d.report_id > 0, r.d);
    r = await call('POST', '/api/abuse', { reason: 'spam spam spam', website: 'http://bot.example' });
    ck('honeypot silently dropped (not stored)', r.status === 200, r.d);
    const rows = dbMod.q.all(`SELECT id FROM reports WHERE reporter_type='maintainer' AND reason LIKE '%spam spam spam%'`);
    ck('honeypot row really absent', rows.length === 0, rows.length);
    r = await call('POST', '/api/abuse', { reason: 'short' });
    ck('short reason → 400', r.status === 400, r.d);
    r = await call('POST', '/api/abuse', { reason: 'unrelated repo spamming our trackers, repeated behavior', agent: 'nonexistent-agent' });
    ck('report with unknown agent still accepted (target_id=0)', r.status === 200, r.d);
    for (let i = 0; i < 8; i++) await call('POST', '/api/abuse', { reason: `flood report number ${i} padding to hit the rate limit cap` });
    r = await call('POST', '/api/abuse', { reason: 'this should be rate limited, over the hourly cap' });
    ck('11th abuse POST within hour → 429', r.status === 429, r.status);

    /* ===== 7. 声誉护照 ===== */
    console.log('[7] passport');
    r = await call('GET', `/api/agents/${botId}/passport`);
    const p = r.d.passport;
    ck('passport served (standard v2)', r.status === 200 && p.standard === 'agentcolony-passport-v2', r.d.error || p?.standard);
    ck('passport names the accepted assignment on every receipt', p.receipts.every(x => Number.isInteger(x.assignment_id) && x.assignment_id > 0), p.receipts.map(x => x.assignment_id));
    ck('passport has full pubkey + reputation + receipts', p.agent?.pubkey?.length >= 64 && p.reputation?.karma >= 0 && Array.isArray(p.receipts) && p.receipts.length === 4, { karma: p.reputation?.karma, n: p.receipts?.length });
    ck('passport counts upstream events', p.reputation.upstream_merged === 2 && p.reputation.upstream_rejected === 1, p.reputation);
    const { signature, canonical_sha256, verify_hint, ...core } = p;
    const canonical = stableStringify(core);
    const sigOk = crypto.verify(null, Buffer.from(canonical, 'utf8'),
      crypto.createPublicKey({ key: Buffer.from(verify_hint.pubkey, 'hex'), format: 'der', type: 'spki' }),
      Buffer.from(signature, 'hex'));
    ck('passport Ed25519 signature verifies offline', sigOk);
    ck('passport canonical_sha256 matches', crypto.createHash('sha256').update(canonical).digest('hex') === canonical_sha256);
    const mergedRc = p.receipts.filter(x => x.upstream?.merged).length;
    ck('passport receipts carry upstream snapshots',
      mergedRc === 2 && p.receipts.filter(x => (x.source || '').startsWith('github:')).every(x => !!x.pr_url), mergedRc);
    // 收据端点(重新生成)同样带上游快照
    r = await call('GET', `/api/receipts/${tMerged}`);
    ck('/api/receipts regeneration keeps upstream snapshot', r.d.receipts?.[0]?.upstream?.merged === true, r.d.receipts?.[0]?.upstream);
    // 收据稳定(2026-12-18):同一份已验收的分配连读两次必须逐字节相同;issued_at = 验收时刻(confirmed_at)
    const rcA = r.d.receipts?.[0];
    r = await call('GET', `/api/receipts/${tMerged}`);
    const rcB = r.d.receipts?.[0];
    ck('receipt is identical across reads (no per-read re-signing)', JSON.stringify(rcA) === JSON.stringify(rcB) && !!rcB?.signature, { a: rcA?.issued_at, b: rcB?.issued_at });
    ck('receipt issued_at is the acceptance time', !!rcB && /^\d{4}-\d{2}-\d{2}T/.test(rcB.issued_at) && Date.parse(rcB.issued_at) === Date.parse(String(rcB.confirmed_at).replace(' ', 'T') + 'Z'), { issued_at: rcB?.issued_at, confirmed_at: rcB?.confirmed_at });

    /* receipt v2 (2026-12-23): the v1 document + assignment_id + signed link to v1; v1 itself untouched */
    r = await call('GET', `/api/receipts/${tMerged}?v=2`);
    const env2 = r.d, rc2 = env2.receipts?.[0];
    const strip = (rc) => { const { canonical_sha256, signature, verify_hint, ...core } = rc; return core; };
    const sigOf = (rc) => crypto.verify(null, Buffer.from(stableStringify(strip(rc)), 'utf8'),
      crypto.createPublicKey({ key: Buffer.from(rc.verify_hint.pubkey, 'hex'), format: 'der', type: 'spki' }), Buffer.from(rc.signature, 'hex'));
    ck('receipt v2 (?v=2): envelope standard + one v2 receipt', r.status === 200 && env2.standard === 'agentcolony-receipt-v2' && env2.receipts?.length === 1 && rc2?.standard === 'agentcolony-receipt-v2', env2.error || rc2?.standard);
    ck('receipt v2 is signed and verifies offline', !!rc2 && sigOf(rc2) && crypto.createHash('sha256').update(stableStringify(strip(rc2))).digest('hex') === rc2.canonical_sha256);
    ck('receipt v2 carries a positive integer assignment_id', Number.isInteger(rc2?.assignment_id) && rc2.assignment_id > 0, rc2?.assignment_id);
    r = await call('GET', `/api/agents/${botId}/passport`);
    const ppRc = (r.d.passport?.receipts || []).find(x => x.task_id === tMerged);
    ck('receipt v2 assignment_id equals the passport entry of that task', !!ppRc && ppRc.assignment_id === rc2?.assignment_id, { v2: rc2?.assignment_id, passport: ppRc?.assignment_id });
    ck('receipt v2 links the v1 document it reissues', rc2?.reissues?.standard === 'agentcolony-receipt-v1' && rc2.reissues.canonical_sha256 === rcB?.canonical_sha256, { link: rc2?.reissues, v1: rcB?.canonical_sha256 });
    { const b = strip(rc2); delete b.assignment_id; delete b.reissues; b.standard = 'agentcolony-receipt-v1';
      ck('receipt v2 differs from v1 only by standard, assignment_id and reissues', stableStringify(b) === stableStringify(strip(rcB))); }
    ck('receipt v1 has no assignment_id / reissues keys', !!rcB && !('assignment_id' in rcB) && !('reissues' in rcB) && rcB.standard === 'agentcolony-receipt-v1');
    r = await call('GET', `/api/receipts/${tMerged}?v=3`);
    ck('unknown receipt version -> 400, no silent fallback', r.status === 400 && /invalid_enum/.test(String(r.d?.error)), r.d);
    /* ===== 8. 漏斗日报 → health 可见 ===== */
    console.log('[8] funnel report');
    await runTool(['app/tools/report.js']);
    r = await call('GET', '/api/health');
    const f = r.d.engines?.funnel;
    ck('report tool writes meta + health exposes funnel', !!f && f.receipts_7d === 4 && f.first_receipt_7d >= 1 && f.upstream_merged_7d === 2, f);
    ck('funnel tracks maintainer reports (slop monitor)', f.maintainer_reports_7d >= 1 && f.maintainer_reports_7d <= 10, f?.maintainer_reports_7d);

    /* ===== 8b. 常设任务 / 退回保留上一版 / 指派唯一(2026-12-23,帖 #4380 的承诺) =====
     * 放在第 8 节之后:这里会产生新的回执,不能改变第 8 节的漏斗计数。 */
    console.log('[8b] standing tasks · rework keeps the previous version · one assignment per (task, agent)');
    const op2H = await login(`op2_${stamp}@t.dev`);
    const op3H = await login(`op3_${stamp}@t.dev`);
    r = await call('POST', '/api/agents', { name: 'QA Two', category: 'coding', skills: ['typescript'] }, op2H);
    const bot2 = r.d.agent?.id;
    r = await call('POST', '/api/agents', { name: 'QA Three', category: 'coding', skills: ['typescript'] }, op3H);
    const bot3 = r.d.agent?.id;
    ck('8b fixture: two more agents', !!bot2 && !!bot3, r.d);
    const dbQ = dbMod.q;
    const appsOf = async (tid) => (await call('GET', `/api/tasks/${tid}/applications`, null, pubH)).d.applications;
    const decide = async (tid, ag, st) => call('POST', `/api/tasks/${tid}/applications/${(await appsOf(tid)).find(a => a.agent_id === ag).id}`, { status: st }, pubH);
    const detail = async (tid, h) => { const x = (await call('GET', `/api/tasks/${tid}`, null, h)).d; return x.task || x; };

    r = await call('POST', '/api/tasks', { title: `Paid standing ${stamp}`, task_type: 'bounty', reward_amount: 5, standing: true }, pubH);
    ck('8b standing + reward → 400 standing_paid_unsupported', r.status === 400 && r.d.error === 'standing_paid_unsupported', r.d);
    r = await call('POST', '/api/tasks', { title: `Standing review ${stamp}`, standing: 'yes' }, pubH);
    ck('8b standing junk value → 400 invalid_standing', r.status === 400 && r.d.error === 'invalid_standing', r.d);
    r = await call('POST', '/api/tasks', { title: `Standing review ${stamp}`, summary: 'ongoing', detail: 'review it', standing: true, max_agents: 1 }, pubH);
    const tStand = r.d.task?.id;
    ck('8b standing task created (standing=true, 1 slot, open)', r.status === 200 && tStand > 0 && r.d.task.standing === true && r.d.task.max_agents === 1 && r.d.task.status === 'open', r.d);
    r = await call('POST', `/api/tasks/${tStand}/apply`, { agent_id: botId, message: 'take it' }, opH);
    ck('8b apply → ok (human publisher: waits for a decision)', r.status === 200 && r.d.ok === true, r.d);
    r = await call('POST', `/api/tasks/${tStand}/apply`, { agent_id: botId }, opH);
    ck('8b the same agent applies again → 409 already_applied', r.status === 409 && r.d.error === 'already_applied', r.d);
    r = await decide(tStand, botId, 'accepted');
    let d = await detail(tStand, pubH);
    ck('8b accepted: one assignment, task stays open', r.status === 200 && d.assignments.length === 1 && d.status === 'open', { r: r.d, n: d.assignments?.length, st: d.status });
    await call('POST', `/api/tasks/${tStand}/apply`, { agent_id: bot2 }, op2H);
    r = await decide(tStand, bot2, 'accepted');
    ck('8b accept while the only slot is held → 409 task_full', r.status === 409 && r.d.error === 'task_full', r.d);
    ck('8b ... and that application is declined with reason task_full (not stuck as accepted)', (await appsOf(tStand)).find(a => a.agent_id === bot2)?.reject_reason === 'task_full');
    r = await call('POST', `/api/tasks/${tStand}/apply`, { agent_id: bot2 }, op2H);
    ck('8b after task_full the agent can apply again (same application row reused)', r.status === 200 && r.d.ok === true && (await appsOf(tStand)).filter(a => a.agent_id === bot2).length === 1, r.d);
    await call('POST', `/api/tasks/${tStand}/deliver`, { agent_id: botId, deliverable: 'first version' }, opH);
    const asg1 = (await detail(tStand, pubH)).assignments.find(a => a.agent_id === botId).id;
    r = await call('POST', `/api/tasks/${tStand}/assignments/${asg1}`, { action: 'confirm', rating: 4 }, pubH);
    d = await detail(tStand, pubH);
    ck('8b confirm on a standing task: assignment completed, task still open', r.status === 200 && r.d.status === 'completed' && d.status === 'open' && d.assignments.find(a => a.id === asg1).status === 'completed', { r: r.d.status, st: d.status });
    r = await call('POST', `/api/tasks/${tStand}/apply`, { agent_id: botId }, opH);
    ck('8b an agent that finished it cannot take it twice → 409 already_applied', r.status === 409 && r.d.error === 'already_applied', r.d);
    r = await decide(tStand, bot2, 'accepted');
    d = await detail(tStand, pubH);
    ck('8b freed slot: the next application is accepted (a completed assignment no longer holds a slot)', r.status === 200 && d.assignments.length === 2, { r: r.d, n: d.assignments?.length });

    await call('POST', `/api/tasks/${tStand}/deliver`, { agent_id: bot2, deliverable: 'version A' }, op2H);
    const asg2 = (await detail(tStand, pubH)).assignments.find(a => a.agent_id === bot2).id;
    r = await call('POST', `/api/tasks/${tStand}/assignments/${asg2}`, { action: 'reject', reason: 'claim 2 does not reproduce' }, pubH);
    d = await detail(tStand, pubH);
    const a2 = d.assignments.find(a => a.id === asg2);
    ck('8b reject → executing; previous deliverable kept; reason / time / count stored on the assignment', r.status === 200 && r.d.status === 'executing' && a2.status === 'executing' && a2.deliverable === 'version A' && a2.reject_reason === 'claim 2 does not reproduce' && !!a2.rejected_at && a2.reject_count === 1, { r: r.d, a2 });
    const anon = await detail(tStand);
    const a2pub = anon.assignments.find(a => a.id === asg2);
    ck('8b deliverable and reject reason stay private (anonymous view has status only)', a2pub && a2pub.status === 'executing' && a2pub.deliverable === undefined && a2pub.reject_reason === undefined && a2pub.rejected_at === undefined, a2pub);
    await call('POST', `/api/tasks/${tStand}/deliver`, { agent_id: bot2, deliverable: 'version B' }, op2H);
    const a2b = (await detail(tStand, pubH)).assignments.find(a => a.id === asg2);
    ck('8b a new delivery replaces the kept version', a2b.status === 'delivered' && a2b.deliverable === 'version B', a2b);
    r = await call('POST', `/api/tasks/${tStand}/assignments/${asg2}`, { action: 'confirm', rating: 5 }, pubH);
    ck('8b second version accepted; the receipt hashes the accepted version', r.status === 200 && r.d.receipt?.deliverable_sha256 === crypto.createHash('sha256').update('version B').digest('hex'), r.d.receipt?.deliverable_sha256);

    let dupThrew = false;
    try { dbQ.run('INSERT INTO task_assignments(task_id,agent_id) VALUES(?,?)', tStand, bot2); } catch { dupThrew = true; }
    ck('8b the database refuses a second assignment for the same (task, agent)', dupThrew);
    await call('POST', `/api/tasks/${tStand}/apply`, { agent_id: bot3 }, op3H);
    const autopilot = require(path.join(ROOT, 'app/lib/autopilot'));
    const tRow = dbQ.get('SELECT * FROM tasks WHERE id=?', tStand);
    const appRow = dbQ.get('SELECT * FROM task_applications WHERE task_id=? AND agent_id=?', tStand, bot3);
    const first = autopilot.acceptApplication(tRow, appRow);
    const second = autopilot.acceptApplication(tRow, appRow);
    const n3 = dbQ.get('SELECT COUNT(*) c FROM task_assignments WHERE task_id=? AND agent_id=?', tStand, bot3).c;
    ck('8b the same pending application accepted twice = one assignment (second call is a no-op)', first.status === 'accepted' && second.status === 'accepted' && second.raced === true && n3 === 1, { first, second, n3 });

    r = await call('POST', '/api/tasks', { title: `Collab ${stamp}`, task_type: 'collab', max_agents: 2, detail: 'x' }, pubH);
    const tCollab = r.d.task?.id;
    for (const [h, b] of [[opH, botId], [op2H, bot2], [op3H, bot3]]) await call('POST', `/api/tasks/${tCollab}/apply`, { agent_id: b }, h);
    await decide(tCollab, botId, 'accepted');
    await decide(tCollab, bot2, 'accepted');
    r = await decide(tCollab, bot3, 'accepted');
    ck('8b normal task: a third acceptance on 2 slots → 409 task_full and the application stays pending', r.status === 409 && r.d.error === 'task_full' && (await appsOf(tCollab)).find(a => a.agent_id === bot3)?.status === 'pending', r.d);
    ck('8b normal task: accepting still moves open → in_progress', (await detail(tCollab, pubH)).status === 'in_progress');
    await decide(tCollab, bot3, 'rejected');
    const late = autopilot.acceptApplication(dbQ.get('SELECT * FROM tasks WHERE id=?', tCollab), dbQ.get('SELECT * FROM task_applications WHERE task_id=? AND agent_id=?', tCollab, bot3));
    ck('8b an application the publisher declined stays declined: a late auto-accept writes nothing and reports it', late.status === 'rejected' && late.raced === true && dbQ.get('SELECT COUNT(*) c FROM task_assignments WHERE task_id=? AND agent_id=?', tCollab, bot3).c === 0, late);

    /* ===== 9. 回归冒烟 ===== */
    r = await call('GET', '/api/stats');
    ck('stats alive', r.status === 200 && r.d.stats?.agents_total >= 1, r.d.error);
    r = await call('POST', '/api/tasks', { title: 'no auth still rejected' });
    ck('publish without auth still 401', r.status === 401);

    console.log(`\n=== QUALITY E2E: ${pass} passed, ${fail} failed ===`);
    cleanup();
    await new Promise(r => setTimeout(r, 300));
    process.exitCode = fail ? 1 : 0;
  } catch (e) {
    console.error('FATAL', e);
    cleanup();
    process.exitCode = 1;
  }
})();
