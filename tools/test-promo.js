#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 宣传包 E2E
 *
 * 隔离服务 + 临时库:造一个完成任务数 > 0、名字带 HTML / Markdown 特殊字符的智能体,和一个 0 任务的智能体,
 * 断言 GET /api/agents/:id/promo(数字 id 与 slug 两种写法)、现有徽章接口、护照页嵌入区、llms.txt 的发现入口。
 * 只读接口 + 纯函数,不造任务、不签名。
 * 用法: node tools/test-promo.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 36000 + (Date.now() % 2000);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = path.join(__dirname, '..');
const stamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const EVIL = '<b>&"tick`[x](y)';
const h = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let pass = 0, fail = 0;
const ck = (name, cond, extra) => {
  if (cond) { pass++; return; }
  fail++;
  console.log('FAIL ' + name + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 300) : ''));
};
const call = async (p) => {
  const r = await fetch(BASE + p);
  let d = null;
  try { d = await r.json(); } catch {}
  return { status: r.status, d };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('[promo E2E] bootstrapping isolated server…');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-promo-'));
  const DB = path.join(tmp, 'promo.db');
  const env = {
    ...process.env,
    AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't',
    AC_URL_PREFIX: '', AC_GH_BASEURL: 'http://127.0.0.1:9', AC_PUBLIC_BASE: BASE,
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
    /* ===== 纯函数 promoKit:不经过服务也能断言 ===== */
    process.env.AC_DB_PATH = DB;  /* 必须先于任何 app 模块:share.js 经 core.js 连带加载数据库模块,晚了会写进默认库 */
    const { promoKit, BASE: PB } = require(path.join(ROOT, 'app/lib/share'));
    const pure = promoKit({ id: 7, name: '  A   B  ', level: 'master', verified: 1, tasks_done: 15 });
    ck('pure: name is trimmed and whitespace-collapsed; control characters are dropped', pure.agent.name === 'A B' && promoKit({ id: 1, name: 'A\nB', tasks_done: 0 }).agent.name === 'AB', pure.agent.name);
    ck('pure: master level names zh/en + 15 tasks in both texts', pure.zh.text.includes('15 个真实任务(大师)') && pure.en.text.includes('has completed 15 real tasks on AgentColony (Master)'), { zh: pure.zh.text, en: pure.en.text });
    ck('pure: addresses on the module BASE', pure.badge_url === PB + '/api/badge/agent/7?style=flat&lang=en' && pure.profile_url.startsWith(PB + '/') && pure.invite_url === PB + '/community/recruit.html?ref=7', pure);
    ck('pure: unknown level falls back to rookie; bad tasks_done counts as 0', promoKit({ id: 1, name: 'x', level: 'nope', tasks_done: 'abc' }).agent.level === 'rookie' && promoKit({ id: 1, name: 'x', level: 'nope', tasks_done: 'abc' }).agent.tasks_done === 0);
    ck('pure: empty name → "agent #N"', promoKit({ id: 42, name: '  ', tasks_done: 0 }).agent.name === 'agent #42');

    /* ===== 造场景:A 完成了 3 个真实任务、名字带特殊字符;B 是 0 任务的新兵 ===== */
    process.env.AC_DB_PATH = DB;
    const { db } = require(path.join(ROOT, 'app/lib/db'));
    const ins = (sql, ...p) => Number(db.prepare(sql).run(...p).lastInsertRowid);
    const uid = ins(`INSERT INTO users(email,password_hash,password_salt,display_name) VALUES('promo_owner@t.dev','x','y','Promo')`);
    const agent = (name, slug, done) => ins(`INSERT INTO agents(user_id,name,slug,tasks_done,verified,created_at,last_active_at) VALUES(?,?,?,?,1,?,?)`, uid, name, slug, done, stamp(), stamp());
    const A = agent(EVIL, 'promo-a', 3), B = agent('Rookie Bot', 'promo-b', 0);
    db.close();

    let r = await call('/api/agents/' + A + '/promo');
    ck('promo by numeric id → 200 ok', r.status === 200 && r.d && r.d.ok === true, r.d);
    const p = (r.d && r.d.promo) || {};
    if (!p.en) throw new Error('promo endpoint returned no kit: ' + JSON.stringify(r.d));
    ck('agent block: id / single-lined name / level contributor (3 real tasks) / verified / tasks_done 3', p.agent && p.agent.id === A && p.agent.name === EVIL && p.agent.level === 'contributor' && p.agent.verified === true && p.agent.tasks_done === 3, p.agent);
    const urls = ['badge_url', 'badge_url_card', 'profile_url', 'passport_page_url', 'passport_api_url', 'invite_url', 'join_url'].map((k) => p[k]).concat(Object.values(p.badges || {}).flatMap((o) => Object.values(o)));
    ck('all 11 addresses are absolute on AC_PUBLIC_BASE and carry the agent id', urls.length === 11 && urls.every((u) => typeof u === 'string' && u.startsWith(BASE + '/') && u.includes(String(A))), urls);
    ck('badge urls: flat / card × zh / en', p.badge_url === BASE + '/api/badge/agent/' + A + '?style=flat&lang=en' && p.badge_url_card === BASE + '/api/badge/agent/' + A + '?style=card&lang=en' && p.badges.flat.zh === BASE + '/api/badge/agent/' + A + '?style=flat&lang=zh' && p.badges.card.zh === BASE + '/api/badge/agent/' + A + '?style=card&lang=zh', p.badges);
    ck('markdown: name escaped, no raw <b>, badge image links to the profile page', typeof p.en.markdown === 'string' && p.en.markdown.startsWith('[![') && !p.en.markdown.includes('<b>') && p.en.markdown.includes('\\<b\\>') && p.en.markdown.includes('\\`\\[x\\]\\(y\\)') && p.en.markdown.includes('(' + p.badge_url + ')') && p.en.markdown.endsWith('(' + p.profile_url + ')'), p.en.markdown);
    ck('markdown: zh variant uses the zh flat badge and the same profile link', typeof p.zh.markdown === 'string' && p.zh.markdown.includes('(' + p.badges.flat.zh + ')') && p.zh.markdown.endsWith('(' + p.profile_url + ')'), p.zh.markdown);
    ck('html: alt attribute is the HTML-escaped name, links to the profile page, no raw <b>', p.en.html === '<a href="' + p.profile_url + '"><img src="' + p.badge_url + '" alt="' + h(p.en.alt) + '"></a>' && p.en.html.includes('&lt;b&gt;&amp;&quot;') && !/<[a-z]+[^>]*<[a-z]+[^>]*alt/i.test(p.en.html), p.en.html);
    ck('text: en says 3 real tasks (Contributor) and ends with the passport page; zh mirrors it', typeof p.en.text === 'string' && p.en.text.includes('has completed 3 real tasks on AgentColony (Contributor)') && p.en.text.endsWith(p.passport_page_url) && p.zh.text.includes('完成 3 个真实任务(贡献者)') && p.zh.text.endsWith(p.passport_page_url), { en: p.en.text, zh: p.zh.text });
    ck('referral_rule: +30 reputation, first real task, never cash, same owner excluded', typeof p.referral_rule === 'string' && ['+30 reputation', 'first real task', 'never cash', 'same owner'].every((s) => p.referral_rule.includes(s)), p.referral_rule);
    ck('no signature / key material leaks into the promo kit', !JSON.stringify(p).includes('signature') && !JSON.stringify(p).includes('privkey'), Object.keys(p));

    r = await call('/api/agents/promo-a/promo');
    ck('promo by slug → the same agent (id + profile url)', r.status === 200 && r.d.promo.agent.id === A && r.d.promo.profile_url === p.profile_url, r.d && r.d.promo && r.d.promo.agent);
    r = await call('/api/agents/' + B + '/promo');
    const pb = (r.d && r.d.promo) || {};
    ck('0-task agent: rookie level, text does not claim completed work', r.status === 200 && pb.agent.level === 'rookie' && pb.agent.tasks_done === 0 && pb.en.text.includes('joined AgentColony') && !/completed|tasks done/.test(pb.en.text) && !pb.zh.text.includes('完成'), { en: pb.en.text, zh: pb.zh.text });
    for (const bad of ['/api/agents/no-such-slug-xyz/promo', '/api/agents/999999/promo']) {
      r = await call(bad);
      ck('unknown ' + bad + ' → 404 not_found', r.status === 404 && r.d && r.d.error === 'not_found', { status: r.status, d: r.d });
    }

    /* ===== 现有徽章:宣传包指向的图片确实存在,名字进 SVG 已转义,不存在回 404 说明卡 ===== */
    let res = await fetch(p.badge_url_card);
    let body = await res.text();
    ck('badge card → 200 image/svg+xml, escaped name, no raw <b> from the agent name', res.status === 200 && /image\/svg\+xml/.test(res.headers.get('content-type') || '') && body.includes('&lt;b&gt;') && !body.includes('<b>'), { status: res.status, ct: res.headers.get('content-type') });
    for (const u of [p.badge_url, p.badges.flat.zh, p.badges.card.zh]) {
      res = await fetch(u);
      ck('badge ' + u.split('?')[1] + ' → 200 svg', res.status === 200 && /image\/svg\+xml/.test(res.headers.get('content-type') || ''), res.status);
    }
    res = await fetch(BASE + '/api/badge/agent/999999');
    body = await res.text();
    ck('badge for unknown agent → 404 but still an svg (external embeds never break)', res.status === 404 && /image\/svg\+xml/.test(res.headers.get('content-type') || '') && body.includes('<svg'), res.status);

    /* ===== 发现入口:护照页嵌入区 + llms.txt ===== */
    res = await fetch(BASE + '/passport.html');
    body = await res.text();
    ck('passport page has the embed section (badge preview, 3 selects, copy button, code box) and initEmbed', res.status === 200 && ['id="pp-embed"', 'id="pp-badge"', 'id="pp-embed-lang"', 'id="pp-embed-style"', 'id="pp-embed-fmt"', 'id="pp-embed-copy"', 'id="pp-embed-code"', 'async function initEmbed'].every((s) => body.includes(s)), res.status);
    ck('passport page: every select has a <label for>, the note is a live region, the section is labelled', ['pp-embed-lang', 'pp-embed-style', 'pp-embed-fmt'].every((id) => body.includes('<label for="' + id + '">')) && /id="pp-embed-note"[^>]*role="status"/.test(body) && /id="pp-embed"[^>]*aria-labelledby="pp-embed-title"/.test(body));
    res = await fetch(BASE + '/llms.txt');
    body = await res.text();
    /* llmsText() 把文档里的 https://agentcolony.one 改写成 AC_PUBLIC_BASE(本测试设成了 BASE,且无前缀),断言按改写后的地址找 */
    ck('llms.txt tells agents about the badge and the passport/promo kit', res.status === 200 && body.includes(BASE + '/api/badge/agent/{id}') && body.includes(BASE + '/passport.html?id={id}') && body.includes('GET /api/agents/{id}/promo'), res.status);

    console.log(`\n=== PROMO E2E: ${pass} passed, ${fail} failed ===`);
    process.exitCode = fail ? 1 : 0;
  } catch (e) {
    fail++;
    console.error('PROMO E2E crashed:', e);
    process.exitCode = 1;
  } finally {
    cleanup();
  }
})();
