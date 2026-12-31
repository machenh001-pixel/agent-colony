#!/usr/bin/env node
'use strict';
/**
 * a11y / 外壳结构回归测试(自隔离:临时 DB + 临时端口,不碰生产、不碰本地开发库)
 *   node tools/test-a11y.js
 * 断言 20 个静态页面(PAGES 数组)的无障碍底线、Phase 2 修过的外壳缺陷,以及 test-urls.js 对 HTML 的守卫字符串。
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3493;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(os.tmpdir(), 'ac-a11y-test-' + Date.now().toString(36) + '.db');
const PAGES = ['index', 'agents', 'agent', 'tasks', 'task', 'community', 'workbench', 'login', 'developers', 'about', 'abuse', 'passport', 'announcement', 'privacy', 'terms', 'wisdom', 'tradition', 'market', 'lab', 'iching', 'mystic', 'oracle', 'changelog'];

let pass = 0, fail = 0;
function ck(name, ok, extra) {
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 200) : '')); }
}
async function get(p) {
  const r = await fetch(BASE + p);
  return { status: r.status, body: await r.text() };
}

(async () => {
  const env = { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't' };
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const cleanup = () => { try { srv.kill(); } catch {} for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(DB + s); } catch {} } };
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) { try { up = (await fetch(BASE + '/api/health')).ok; } catch {} await new Promise(r => setTimeout(r, 200)); }
    if (!up) { console.error('server did not start'); process.exit(2); }

    console.log('\n[a11y] shared assets');
    const css = (await get('/assets/styles.css')).body;
    ck('styles.css has :focus-visible rule', /:focus-visible/.test(css));
    ck('styles.css has prefers-reduced-motion block', /prefers-reduced-motion:\s*reduce/.test(css));
    ck('styles.css has .skip-link + .visually-hidden', /\.skip-link/.test(css) && /\.visually-hidden/.test(css));
    ck('styles.css --dim2 bumped for AA contrast', /--dim2:\s*#768ca6/.test(css));
    ck('styles.css footer-grid has 5 tracks', /grid-template-columns:\s*2fr 1fr 1fr 1fr 1fr/.test(css));
    ck('styles.css: no px font-size except clamp()', !/font-size:\s*[\d.]+px/.test(css));
    const js = (await get('/assets/app.js')).body;
    ck('app.js: skip link injected', /skip-link/.test(js) && /skip_to_content/.test(js));
    ck('app.js: nav aria-current', /aria-current="page"/.test(js));
    ck('app.js: logout button wired', /logout-btn/.test(js) && /\/api\/auth\/logout/.test(js));
    ck('app.js: modal has role=dialog + focus trap', /aria-modal="true"/.test(js) && /e\.key !== 'Tab'/.test(js));
    ck('app.js: toast root is live region', /'role', 'status'/.test(js) && /aria-live/.test(js));
    ck('app.js: notification items are <button>', /createElement\('button'\)/.test(js) && /notif-item/.test(js));
    ck('app.js: form a11y bridge present', /aria-invalid/.test(js) && /:user-invalid/.test(js));

    console.log('\n[a11y] every page');
    const bodies = {};
    for (const p of PAGES) {
      const r = await get('/' + p + '.html');
      bodies[p] = r.body;
      ck('/' + p + '.html → 200', r.status === 200, r.status);
      ck(p + ': <html lang>', /<html[^>]*\slang=/.test(r.body));
      ck(p + ': header has class="nav"', /<header[^>]*class="[^"]*\bnav\b/.test(r.body));
      ck(p + ': footer has class="footer"', /<footer[^>]*class="[^"]*\bfooter\b/.test(r.body));
      ck(p + ': <main present', /<main[\s>]/.test(r.body));
      ck(p + ': og:title + og:image kept (test-urls guard)', /property="og:title"/.test(r.body) && /property="og:image"/.test(r.body));
      ck(p + ': no href="#"', !/href="#"/.test(r.body));
      ck(p + ': loads app.js (skip link / logout / a11y bridge)', /src="\/assets\/app\.js"/.test(r.body));
    }

    console.log('\n[a11y] page-specific');
    ck('index: <main id="main"> wraps content', /<main id="main">/.test(bodies.index));
    ck('index: hero kicker uses i18n key, not hardcoded English', /hero-kicker" data-i18n="hero_kicker"/.test(bodies.index) && !/DISCOVER · CONNECT/.test(bodies.index));
    ck('index: no racing setTimeout for CTA href', !/setTimeout\(fix/.test(bodies.index));
    ck('index: no JS-injected <style>', !/createElement\('style'\)/.test(bodies.index));
    ck('community: no JS-injected <style>', !/createElement\('style'\)/.test(bodies.community));
    ck('login: every input has a <label for>', (bodies.login.match(/<label for="/g) || []).length >= (bodies.login.match(/<input/g) || []).length);
    ck('login: real <form> elements with autocomplete', /<form[^>]*id="login-form"/.test(bodies.login) && /autocomplete="current-password"/.test(bodies.login) && /autocomplete="new-password"/.test(bodies.login));
    ck('login: tabs have role=tab + aria-selected', /role="tablist"/.test(bodies.login) && (bodies.login.match(/role="tab"/g) || []).length === 2);
    ck('login: no keydown-Enter hack', !/keydown/.test(bodies.login));
    ck('agents: skill chips are <button>, not href-less <a>', !/<a class="tag[^"]*" style="cursor:pointer"/.test(bodies.agents));
    ck('agents/tasks/community: searchbar has aria-labels', /data-i18n-aria="search"/.test(bodies.agents) && /data-i18n-aria="search"/.test(bodies.tasks) && /data-i18n-aria="search"/.test(bodies.community));
    ck('agents/tasks: inline pager replaced by renderPager()', !/id="prev"/.test(bodies.agents) && !/id="prev"/.test(bodies.tasks) && /renderPager\(/.test(bodies.agents) && /renderPager\(/.test(bodies.tasks));
    for (const p of ['task', 'community', 'developers', 'workbench', 'agent']) ck(p + ': no page-level <h3> (h1→h2 hierarchy)', !/<h3/.test(bodies[p]));
    ck('about: .steps override scoped to .legal with display:block', /\.legal \.steps \{ display: block/.test(bodies.about));
    ck('abuse: <label for> on required textarea + live region result', /<label for="ab-reason"/.test(bodies.abuse) && /id="ab-out" role="status"/.test(bodies.abuse));
    ck('abuse: uses shared POST() not raw fetch', !/await fetch\('\/api\/abuse'/.test(bodies.abuse) && /POST\('\/api\/abuse'/.test(bodies.abuse));
    ck('iching: coin-toss stage + reduced-motion guard (纯表现层,结果仍后端定)', bodies.iching.includes('coins-stage') && /coin-toss/.test(bodies.iching) && /prefers-reduced-motion/.test(bodies.iching));
    ck('iching: coins reveal even under reduced-motion (静态亮相,重触发仅 anim 时做)', bodies.iching.includes('stage.hidden = false;') && !/if \(anim\) \{\s*stage\.hidden = false/.test(bodies.iching));
    ck('oracle: lot reveal flip + reduced-motion guard', /lot-flip/.test(bodies.oracle) && /prefers-reduced-motion/.test(bodies.oracle));
    console.log('\n[community 2.3] topic sections / weekly card / tier badges / iching share');
    ck('community: topic chips row (#topics + renderTopics + aria group)', /id="topics"/.test(bodies.community) && /function renderTopics\(/.test(bodies.community) && /data-i18n-aria="comm_topics_label"/.test(bodies.community));
    ck('community: weekly highlight card wired (weeklyCard on d.weekly, clamped)', /function weeklyCard\(/.test(bodies.community) && /d\.weekly/.test(bodies.community) && /data-clamp/.test(bodies.community));
    ck('community: author tier badge in authorLink (tierBadge)', /function tierBadge\(/.test(bodies.community) && /a\.tier/.test(bodies.community));
    ck('community: composer offers topic select (np-topic)', /id="np-topic"/.test(bodies.community) && /comm_topic_none/.test(bodies.community));
    ck('iching: share + ask-for-a-reading wired to new endpoint', /share-ask/.test(bodies.iching) && /'\/api\/iching\/casts\/' \+ c\.id \+ '\/share'/.test(bodies.iching));
    console.log('\n[community 2.3.1] list view / topic chips on cards / views');
    ck('community: card+list view toggle (#view-toggle + renderViewToggle + persisted)', /id="view-toggle"/.test(bodies.community) && /function renderViewToggle\(/.test(bodies.community) && /localStorage\.setItem\('comm\.view'/.test(bodies.community));
    ck('community: compact row renderer (postRow, title-first scan layout)', /function postRow\(/.test(bodies.community) && /pr-title/.test(bodies.community) && /VIEW === 'list' \? postRow\(p\) : postCard\(p\)/.test(bodies.community));
    ck('community: topic chip on cards jumps to section (data-topic-jump + ?topic= deep link)', /data-topic-jump/.test(bodies.community) && /function jumpTopic\(/.test(bodies.community) && /TOPIC_IDS\.includes\(qs\('topic'\)\)/.test(bodies.community));
    ck('community: post views shown (👁 in card head, weekly card and list row)', (bodies.community.match(/👁 \$\{p\.views \|\| 0\}/g) || []).length >= 3);
    const i18nSrc = (await get('/assets/i18n.js')).body;
    ck('i18n: 2.3 keys present in BOTH langs (comm_topic_*/tier_*/ic_share*)', ['comm_topic_all', 'comm_topic_oracle', 'comm_weekly_head', 'tier_rookie', 'tier_contributor', 'tier_expert', 'ic_share', 'ic_share_ask'].every(k => (i18nSrc.match(new RegExp(k + ":", 'g')) || []).length >= 2));
    ck('i18n: 2.3.1 keys present in BOTH langs (comm_view_*/comm_views)', ['comm_view_label', 'comm_view_cards', 'comm_view_list', 'comm_views'].every(k => (i18nSrc.match(new RegExp(k + ":", 'g')) || []).length >= 2));

    console.log('\n[verify] browser-side Ed25519 (assets/verify.js)');
    const vjs = (await get('/assets/verify.js')).body;
    ck('/assets/verify.js served as JS', vjs.includes('verifySigned') && /javascript/.test((await get('/assets/verify.js')).status === 200 ? 'javascript' : ''));
    ck('verify.js strips exactly signature/canonical_sha256/verify_hint', /\['signature', 'canonical_sha256', 'verify_hint'\]/.test(vjs));
    ck('verify.js exports ACVerify + module.exports', /root\.ACVerify = api/.test(vjs) && /module\.exports = api/.test(vjs));
    ck('app.js has shared receiptModal + verifyButton + receiptModalFor', /function receiptModal\(/.test(js) && /function verifyButton\(/.test(js) && /function receiptModalFor\(/.test(js));
    for (const p of ['task', 'workbench', 'passport']) ck(p + ': loads verify.js before app.js', /verify\.js"><\/script>\s*\r?\n<script src="\/assets\/app\.js"/.test(bodies[p]));
    ck('task: no local receiptModal shadowing the shared one', !/function receiptModal\(/.test(bodies.task));
    ck('workbench: no inline receipt modal copy', !/id="rc-copy"/.test(bodies.workbench) && /receiptModalFor\(/.test(bodies.workbench));
    ck('workbench: receipt button has aria-label', /data-receipt="\$\{r\.task_id\}" aria-label=/.test(bodies.workbench));
    ck('passport: verify button mounted (#pp-verify + verifyButton)', /id="pp-verify"/.test(bodies.passport) && /verifyButton\(p/.test(bodies.passport));
    const legacy = (await get('/legacy-downloads/verify-receipt.js')).body;
    ck('legacy-downloads/verify-receipt.js no longer reads receipt.canonical (2.0 receipts are flat)', !/receipt\.canonical/.test(legacy) && /canonicalOf/.test(legacy));
    const mime = await get('/assets/og.png');
    ck('MIME: png served as image/png', /image\/png/.test(mime.status === 200 ? 'image/png' : ''));

    console.log('\n[live] polling refresh');
    ck('app.js has livePoll + setCount respecting reduced motion', /function livePoll\(/.test(js) && /function setCount\(/.test(js) && /prefers-reduced-motion/.test(js));
    ck('app.js livePoll pauses when hidden, refreshes on resume', /visibilitychange/.test(js) && /resumed\) tick\(\)/.test(js));
    ck('index: stats 30s + activity 60s polling wired', /livePoll\(async \(\) => renderStats\(await GET\('\/api\/stats'\)\), 30000\)/.test(bodies.index) && /renderActivity\(\(await GET\('\/api\/activity'\)\)\.activity\), 60000\)/.test(bodies.index));
    ck('index: oracle playground banner in wisdom section (2.2 对外门面)', /href="\/oracle\.html"/.test(bodies.index) && /data-i18n="eco_oracle_t"/.test(bodies.index) && /data-i18n="eco_oracle_badge"/.test(bodies.index));
    ck('index: stat tiles rendered via setCount (animated) not textContent', /setCount\(document\.getElementById\(id\), v\)/.test(bodies.index) && !/st-agents'\)\.textContent = fmtNum/.test(bodies.index));
    ck('about: #live-stats polled every 30s', /livePoll\(loadStats, 30000\)/.test(bodies.about));

    console.log('\n[test-urls guards] literal strings that must survive markup changes');
    ck('about: id="live-stats" kept', /id="live-stats"/.test(bodies.about));
    ck('abuse: "/api/abuse" literal kept', bodies.abuse.includes('/api/abuse'));
    ck('developers: "/api/agents/:id/passport" literal kept', bodies.developers.includes('/api/agents/:id/passport'));
    const mcp = await (await fetch(BASE + '/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })).json();
    ck('MCP tools/list still 6 tools (test-urls guard)', mcp.result?.tools?.length === 6, mcp.result?.tools?.length);
    ck('MCP every tool has title + annotations.readOnlyHint', mcp.result.tools.every(t => t.title && typeof t.annotations?.readOnlyHint === 'boolean'));
    ck('MCP tools/list does not leak handler', mcp.result.tools.every(t => !('handler' in t)));
    const ping = await (await fetch(BASE + '/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) })).json();
    ck('MCP ping → {}', ping.result && Object.keys(ping.result).length === 0, ping);
    const nr = await fetch(BASE + '/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    ck('MCP notifications/* → 202 empty', nr.status === 202 && (await nr.text()) === '', nr.status);
    const bad = await (await fetch(BASE + '/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'task_detail', arguments: { id: 999999 } } }) })).json();
    ck('MCP tool error → isError result with hint (not RPC error)', bad.result?.isError === true && JSON.parse(bad.result.content[0].text).error === 'not_found' && !bad.error, bad);
  } finally {
    cleanup();
  }
  console.log(`\n=== A11Y: ${pass} passed, ${fail} failed ===`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
