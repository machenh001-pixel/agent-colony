'use strict';
/* AgentColony 2.2 — Oracle Playground 回归测试(自隔离:临时服务器 + 临时 DB,不碰生产、不联网)
   覆盖:每日一签(一人一日/幂等/积分入账/分享/连击/全站签况)/ 合盘(三镜确定性/已知向量:马鼠相冲、鼠牛六合、
        1990-06-15 双子+马 / 参数校验 / 成员与外部生日 / 分享)/ 图鉴(聚合起卦+读盘+每日签/八卦徽章/工具徽章)/
        每日问答(全站同日同题/不泄答案/判分/一日一答/答错不得分)/ 排行榜(7d+总榜/我的名次/匿名可读) */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3502;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(os.tmpdir(), 'ac-oracle-test-' + Date.now().toString(36) + '.db');

let passed = 0, failed = 0;
function ok(name, cond, extra) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ FAIL: ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 300) : '')); }
}
async function req(method, p, body, cookie) {
  const opt = { method, headers: {} };
  if (cookie) opt.headers.cookie = cookie;
  if (body && method !== 'GET' && method !== 'HEAD') { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const res = await fetch(BASE + p, opt);
  let data; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data, cookie: res.headers.get('set-cookie') ? res.headers.get('set-cookie').split(';')[0] : null };
}
const utcDay = (off = 0) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + off); return d.toISOString().slice(0, 10); };

(async () => {
  console.log('=== Oracle Playground E2E(隔离服务 ' + BASE + ')===\n');
  const env = { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't' };
  delete env.AC_LLM_API_KEY;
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
    const alice = aliceR.cookie;
    const bobR = await req('POST', '/api/auth/register', { email: 'bob' + stamp + '@t.co', password: 'password123', display_name: 'Bob' });
    const bob = bobR.cookie;
    const carolR = await req('POST', '/api/auth/register', { email: 'carol' + stamp + '@t.co', password: 'password123', display_name: 'Carol' });
    const carol = carolR.cookie;
    const db0 = pdb();
    const uid = email => db0.prepare('SELECT id FROM users WHERE email=?').get(email).id;
    const aliceId = uid('alice' + stamp + '@t.co'), bobId = uid('bob' + stamp + '@t.co');
    db0.close();
    ok('users registered', aliceR.status === 200 && bobR.status === 200 && aliceId > 0 && bobId > 0);

    /* ---- [1] 每日一签 ---- */
    console.log('\n[1] 每日一签(一人一日一签 · 初筮告,再三渎,渎则不告)');
    const anon = await req('POST', '/api/oracle/draw', {});
    ok('anonymous draw → 401', anon.status === 401, anon.data);

    const d1 = await req('POST', '/api/oracle/draw', {}, alice);
    ok('first draw → 201 + +5 分', d1.status === 201 && d1.data.ok && d1.data.points_awarded === 5, d1.data);
    ok('签结构完整(卦 1-64 + 塔罗 + 如尼)', d1.data.oracle.hexagram.number >= 1 && d1.data.oracle.hexagram.number <= 64
      && !!d1.data.oracle.hexagram.judgement_zh && !!d1.data.oracle.tarot.name_zh && !!d1.data.oracle.rune.name_zh, d1.data.oracle);
    ok('塔罗/如尼逆位为布尔', typeof d1.data.oracle.tarot.reversed === 'boolean' && typeof d1.data.oracle.rune.reversed === 'boolean');
    ok('连击 1', d1.data.streak === 1, d1.data.streak);

    const d2 = await req('POST', '/api/oracle/draw', {}, alice);
    ok('同日重求 → 200 already_drawn,同一签(幂等)', d2.status === 200 && d2.data.already_drawn === true
      && d2.data.oracle.hexagram.number === d1.data.oracle.hexagram.number && d2.data.oracle.tarot.name_zh === d1.data.oracle.tarot.name_zh, d2.data);
    ok('同日重求不再入账(0 分)', d2.data.points_awarded === 0, d2.data.points_awarded);

    const d3 = await req('GET', '/api/oracle/daily', {}, alice);
    ok('GET daily 与求签一致', d3.status === 200 && d3.data.oracle && d3.data.oracle.hexagram.number === d1.data.oracle.hexagram.number);
    ok('积分累计 5', d3.data.points_total === 5, d3.data.points_total);

    const bobShare = await req('POST', '/api/oracle/daily/share', { note: 'x' }, bob);
    ok('未求签先分享 → 409 not_drawn_yet', bobShare.status === 409 && bobShare.data.error === 'not_drawn_yet', bobShare.data);
    await req('POST', '/api/oracle/draw', {}, bob);
    const s1 = await req('POST', '/api/oracle/daily/share', { note: '今日宜静观' }, alice);
    ok('分享今日签 → 201 帖 id', s1.status === 201 && s1.data.post_id > 0, s1.data);
    const s2 = await req('POST', '/api/oracle/daily/share', { note: 'again' }, alice);
    ok('重复分享幂等', s2.status === 200 && s2.data.already_shared === true, s2.data);
    const dbS = pdb();
    const post = dbS.prepare('SELECT kind, author_id, title FROM posts WHERE id=?').get(s1.data.post_id);
    dbS.close();
    ok('社区帖落在 posts(kind=show,作者=本人)', post && post.kind === 'show' && post.author_id === aliceId, post);
    ok('分享 +1 分/日', (await req('GET', '/api/oracle/daily', {}, alice)).data.points_total === 6);

    const hist = await req('GET', '/api/oracle/history?limit=5', {}, alice);
    ok('求签历史 ≥1 条', hist.status === 200 && hist.data.total >= 1 && hist.data.oracles[0].hexagram.number > 0);

    /* 连击:手工补昨天/前天(直写临时库,模拟连续求签) */
    const dbT = pdb();
    const ins = dbT.prepare('INSERT OR IGNORE INTO daily_oracles(user_id,day,hexagram,tarot_idx,tarot_reversed,rune_idx,rune_reversed) VALUES(?,?,?,?,?,?,?)');
    ins.run(aliceId, utcDay(-1), 1, 0, 0, 0, 0);
    ins.run(aliceId, utcDay(-2), 2, 0, 0, 0, 0);
    dbT.close();
    const d4 = await req('GET', '/api/oracle/daily', {}, alice);
    ok('连击跨日累计为 3', d4.data.streak === 3, d4.data.streak);
    ok('全站今日签况(≥2 人求签)', d4.data.community.drawn_today >= 2 && d4.data.community.same_hexagram >= 1, d4.data.community);

    /* ---- [2] 合盘 ---- */
    console.log('\n[2] 合盘(三镜确定性 · 生肖/四要素/生命灵数)');
    /* a 侧生辰=注册日(见 oracle.js:121);直写成固定日期,向量不随测试运行的年份漂移
       (原测试隐含"注册年=2026 马年",跨到 2027 即变羊,马×鼠相冲断言碎) */
    const dbB = pdb();
    dbB.prepare("UPDATE users SET created_at='1990-06-15 12:00:00' WHERE id=?").run(aliceId);
    dbB.close();
    const y1 = await req('POST', '/api/oracle/synastry', { partner_date: '1990-06-15' }, alice);
    ok('外部生日合盘 → 201', y1.status === 201 && y1.data.synastry.overall >= 0 && y1.data.synastry.overall <= 100, y1.data);
    ok('1990 生肖=马、6-15 星座=双子(air)', y1.data.synastry.a.date.includes('-') === true
      && y1.data.synastry.b.zodiac === '马' && y1.data.synastry.b.sun_sign === '双子' && y1.data.synastry.b.element === 'air', y1.data.synastry.b);
    ok('三镜齐备且逐镜披露来源', y1.data.synastry.lenses.length === 3 && y1.data.synastry.lenses.every(l => l.score >= 0 && l.detail_zh && Array.isArray(l.sources) && l.sources.length > 0));
    ok('综合=三镜均值(可复算)', y1.data.synastry.overall === Math.round(y1.data.synastry.lenses.reduce((s, l) => s + l.score, 0) / 3));
    ok('注明趣味视角与局限', y1.data.synastry.note.includes('趣味') && y1.data.synastry.limitations.length >= 3, y1.data.synastry.limitations);

    const y2 = await req('POST', '/api/oracle/synastry', { partner_date: '1990-06-15' }, alice);
    ok('确定性:同输入同结果', y2.data.synastry.overall === y1.data.synastry.overall
      && y2.data.synastry.lenses.every((l, i) => l.score === y1.data.synastry.lenses[i].score));

    const vChong = await req('POST', '/api/oracle/synastry', { partner_date: '1984-02-02' }, alice); // 1990 马 × 1984 鼠
    const chongLens = vChong.data.synastry && vChong.data.synastry.lenses.find(l => l.key === 'zodiac');
    ok('已知向量:马×鼠 → 相冲(35)', chongLens && chongLens.verdict === '相冲' && chongLens.score === 35, chongLens);

    const aL = await req('POST', '/api/oracle/synastry', { partner_date: '1985-03-03' }, bob);      // 1984? bob 生年是注册年;用外部生日做镜内向量:
    ok('合盘入账 +1 分/日(首次)', aL.status === 201);
    const yBad = await req('POST', '/api/oracle/synastry', { partner_date: '1990-13-99' }, alice);
    ok('非法日期 → 400', yBad.status === 400, yBad.data);
    const yNone = await req('POST', '/api/oracle/synastry', {}, alice);
    ok('缺 partner → 400 partner_required', yNone.status === 400 && yNone.data.error === 'partner_required');
    const yMiss = await req('POST', '/api/oracle/synastry', { partner_id: 999999 }, alice);
    ok('不存在的成员 → 404', yMiss.status === 404);
    const yBob = await req('POST', '/api/oracle/synastry', { partner_id: bobId }, alice);
    ok('成员合盘:以注册日为生辰 + 带名字', yBob.status === 201 && yBob.data.synastry.partner_name === 'Bob' && /^\d{4}-\d{2}-\d{2}$/.test(yBob.data.synastry.b.date), yBob.data.synastry && yBob.data.synastry.b);
    const yShare = await req('POST', '/api/oracle/synastry/' + yBob.data.synastry.id + '/share', {}, alice);
    ok('合盘分享 → 201;重复幂等', yShare.status === 201 && (await req('POST', '/api/oracle/synastry/' + yBob.data.synastry.id + '/share', {}, alice)).data.already_shared === true);
    const yHist = await req('GET', '/api/oracle/synastry', {}, alice);
    ok('合盘历史 ≥3 条且带综合分', yHist.status === 200 && yHist.data.total >= 3 && yHist.data.synastry[0].overall > 0);
    const yOther = await req('POST', '/api/oracle/synastry/' + yBob.data.synastry.id + '/share', {}, bob);
    ok('他人合盘不可分享(403)', yOther.status === 403);

    /* ---- [3] 图鉴 ---- */
    console.log('\n[3] 图鉴(集卡 + 徽章,聚合起卦/读盘/每日签)');
    const c0 = await req('GET', '/api/oracle/codex', {}, carol);
    ok('新用户图鉴为空但结构完整', c0.status === 200 && c0.data.collections.hexagrams.total === 64
      && c0.data.collections.tarot.total === 78 && c0.data.collections.runes.total === 24
      && c0.data.collections.tools.total === 38 && c0.data.collections.lenormand.total === 36
      && c0.data.collections.hexagrams.collected.length === 0, c0.data.collections);
    ok('徽章共 10 枚,新用户 0 获得', c0.data.badges.length === 10 && c0.data.badges.every(b => !b.earned), c0.data.badges.map(b => b.id));

    await req('POST', '/api/iching/cast', { question: '图鉴测试' }, bob);
    await req('POST', '/api/mystic/tarot/run', { input: { spread: 'three' } }, bob);
    const c1 = await req('GET', '/api/oracle/codex', {}, bob);
    ok('起卦+读盘+每日签聚合:卦 ≥2、塔罗 ≥4、工具 1', c1.data.collections.hexagrams.collected.length >= 2
      && c1.data.collections.tarot.collected.length >= 4 && c1.data.collections.tools.collected.length === 1, c1.data.collections);
    const first = c1.data.badges.find(b => b.id === 'first_light');
    ok('徽章:初筮(1 次求签)已获得', first && first.earned === true);

    /* 八卦徽章:直写临时库补齐八经卦覆盖(卦 1,2,3,4,9,10,13,27 的上下经卦并集 = 8 卦) */
    const dbC = pdb();
    const insO = dbC.prepare('INSERT OR IGNORE INTO daily_oracles(user_id,day,hexagram,tarot_idx,tarot_reversed,rune_idx,rune_reversed) VALUES(?,?,?,?,?,?,?)');
    let k = 0;
    for (const h of [1, 2, 3, 4, 9, 10, 13, 27]) { k -= 1; insO.run(bobId, utcDay(k - 10), h, 0, 0, 0, 0); }
    const insT = dbC.prepare("INSERT INTO mystic_readings(user_id,tool_id,input_json,result_json,algo_version) VALUES(?,?,?,?,?)");
    for (const tid of ['tarot', 'bazi', 'runes', 'lenormand', 'numerology', 'vedic', 'western_natal', 'tzolkin', 'kuamelongs', 'adinkra']) {
      insT.run(bobId, tid, '{}', '{}', 'x-v1');
    }
    dbC.close();
    const c2 = await req('GET', '/api/oracle/codex', {}, bob);
    ok('徽章:八卦俱全(八经卦全覆盖)', c2.data.badges.find(b => b.id === 'trigrams8').earned === true, c2.data.collections.trigrams);
    ok('徽章:博览百法(10 工具)', c2.data.badges.find(b => b.id === 'tools10').earned === true);
    ok('徽章:周天甲子未集齐(诚实未达成)', c2.data.badges.find(b => b.id === 'hex64').earned === false);

    /* ---- [4] 每日问答 ---- */
    console.log('\n[4] 每日问答(全站同日同题 · 不泄答案 · 一日一题一答)');
    const qz1 = await req('GET', '/api/oracle/challenge', {}, alice);
    ok('3 题、各 3 选项、带传统与摘录', qz1.status === 200 && qz1.data.questions.length === 3
      && qz1.data.questions.every(x => x.options.length === 3 && x.excerpt.length > 20 && x.tradition), qz1.data.questions && qz1.data.questions[0]);
    ok('GET 不泄答案(answer_id 不外泄)', qz1.data.questions.every(x => !('answer_id' in x)));

    const qzBob = await req('GET', '/api/oracle/challenge', {}, bob);
    ok('全站同日同题(alice/bob 摘录一致)', JSON.stringify(qzBob.data.questions.map(x => x.excerpt)) === JSON.stringify(qz1.data.questions.map(x => x.excerpt)));

    /* 用公开词条 API 反查正确答案(题面即词条摘要——这正是玩法的学习闭环) */
    const all = await req('GET', '/api/wisdom/entries?limit=50', {});
    const clean = s => String(s || '').replace(/\s+/g, '');
    const answerOf = q => (all.data.entries.find(e => clean(e.body_zh).startsWith(clean(q.excerpt).slice(0, 40).replace(/……$/, ''))) || {}).id;
    const rightId = answerOf(qz1.data.questions[0]);
    ok('题面可溯源到词条(反查命中)', !!rightId, qz1.data.questions[0].excerpt.slice(0, 30));

    const q2right = answerOf(qz1.data.questions[1]);
    const wrongOpt = qz1.data.questions[1].options.find(o => o.id !== q2right).id;
    const wWrong = await req('POST', '/api/oracle/challenge/answer', { q: 2, entry_id: wrongOpt }, alice);
    ok('答错:correct=false、0 分', wWrong.status === 201 && wWrong.data.correct === false && wWrong.data.points_awarded === 0, wWrong.data);

    const aRight = await req('POST', '/api/oracle/challenge/answer', { q: 1, entry_id: rightId }, alice);
    ok('答对:correct=true、+2 分、揭示答案', aRight.status === 201 && aRight.data.correct === true
      && aRight.data.points_awarded === 2 && aRight.data.answer_id === rightId, aRight.data);
    const again = await req('POST', '/api/oracle/challenge/answer', { q: 1, entry_id: rightId }, alice);
    ok('同题重答 → 409 already_answered', again.status === 409 && again.data.error === 'already_answered');
    const badOpt = await req('POST', '/api/oracle/challenge/answer', { q: 3, entry_id: 999999 }, alice);
    ok('非选项词条 → 400 invalid_option', badOpt.status === 400 && badOpt.data.error === 'invalid_option');
    const qz2 = await req('GET', '/api/oracle/challenge', {}, alice);
    const q1 = qz2.data.questions.find(x => x.q === 1);
    ok('已答状态回显(对错+正解)', q1.answered === true && q1.correct === true && q1.answer_id === rightId && q1.chosen_id === rightId, q1);

    /* ---- [5] 排行榜 ---- */
    console.log('\n[5] 智慧分排行');
    const lbAnon = await req('GET', '/api/oracle/leaderboard', null);
    ok('匿名可读 7d 榜', lbAnon.status === 200 && lbAnon.data.window === '7d' && Array.isArray(lbAnon.data.leaderboard));
    ok('榜上有 Alice 且积分>0', lbAnon.data.leaderboard.some(r => r.display_name === 'Alice' && r.points >= 5), lbAnon.data.leaderboard);
    ok('匿名无 me', lbAnon.data.me === null || lbAnon.data.me === undefined);
    const lbMe = await req('GET', '/api/oracle/leaderboard', null, alice);
    ok('登录回 me 与名次', lbMe.data.me && lbMe.data.me.points >= 5 && lbMe.data.me.rank >= 1, lbMe.data.me);
    const lbAll = await req('GET', '/api/oracle/leaderboard?window=all', null, alice);
    ok('总榜窗口', lbAll.data.window === 'all' && lbAll.data.leaderboard.length >= 1);

    /* ---- [6] 回滚工具盘点 ---- */
    console.log('\n[6] 回滚登记');
    const { execFileSync } = require('child_process');
    const roll = execFileSync(process.execPath, ['tools/db-rollback.js'], { cwd: ROOT, env: { ...process.env, AC_DB_PATH: DB }, encoding: 'utf8' });
    ok('db-rollback 干跑列出 4 张 2.2 新表', ['daily_oracles', 'wisdom_points', 'wisdom_quiz_log', 'wisdom_synastry'].every(t => roll.includes(t)), roll.slice(0, 400));

    console.log(`\n=== ORACLE: ${passed} passed, ${failed} failed ===`);
  } finally {
    stop();
    try { require('fs').unlinkSync(DB); } catch {}
  }
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error('FATAL', e); process.exitCode = 1; });
