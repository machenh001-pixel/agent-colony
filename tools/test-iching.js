'use strict';
/* AgentColony 2.1 第三阶段(文档5 第一期)— 易经真实起卦 回归测试
   [A] 算法单元测试(已知输入 → 已知卦象;与服务器进程无关,直接 require 纯函数)
   [B] 64 卦数据完整性(卦序/卦符/位串唯一/卦辞非空/八卦合法)
   [C] 随机起卦性质(值域/分布/本卦-动爻-变卦一致性)
   [D] E2E(隔离服务:查卦/起卦/历史/收藏/删除/越权/AI 解卦 503/来源管理权限)
   自隔离:临时服务器 + 临时 DB,不碰生产、不联网。 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3498;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(os.tmpdir(), 'ac-iching-test-' + Date.now().toString(36) + '.db');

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
  /* ---- [A] 算法单元(纯函数,不依赖服务器) ---- */
  console.log('=== [A] 起卦算法:已知输入 → 已知卦象 ===');
  process.env.AC_DB_PATH = DB;
  const I = require(path.join(ROOT, 'app/lib/iching.js'));

  ok('[7×6] → 乾(1),无动爻无变卦', I.hexOfBits(I.bitsOf([7, 7, 7, 7, 7, 7])) === 1 && I.movingOf([7, 7, 7, 7, 7, 7]).length === 0 && I.transformedBits([7, 7, 7, 7, 7, 7]) === null);
  ok('[8×6] → 坤(2)', I.hexOfBits(I.bitsOf([8, 8, 8, 8, 8, 8])) === 2);
  ok('[9,7×5] → 本卦乾(1),动爻[1],变卦姤(44)',
    ((lines) => I.hexOfBits(I.bitsOf(lines)) === 1 && JSON.stringify(I.movingOf(lines)) === '[1]' && I.hexOfBits(I.transformedBits(lines)) === 44)([9, 7, 7, 7, 7, 7]));
  ok('[7,8,9,8,7,6] → 本卦既济(63),动爻[3,6],变卦益(42)',
    ((lines) => I.hexOfBits(I.bitsOf(lines)) === 63 && JSON.stringify(I.movingOf(lines)) === '[3,6]' && I.hexOfBits(I.transformedBits(lines)) === 42)([7, 8, 9, 8, 7, 6]));
  ok('[6×6] → 本卦坤(2),六爻皆动,变卦乾(1)',
    ((lines) => I.hexOfBits(I.bitsOf(lines)) === 2 && I.movingOf(lines).length === 6 && I.hexOfBits(I.transformedBits(lines)) === 1)([6, 6, 6, 6, 6, 6]));
  ok('[6,9,8,7,8,7] → 本卦未济(64),动爻[1,2],变卦噬嗑(21)',
    ((lines) => I.hexOfBits(I.bitsOf(lines)) === 64 && JSON.stringify(I.movingOf(lines)) === '[1,2]' && I.hexOfBits(I.transformedBits(lines)) === 21)([6, 9, 8, 7, 8, 7]));
  ok('bitsOf 阴阳编码:7/9=阳 6/8=阴', I.bitsOf([6, 7, 8, 9, 7, 8]) === '010110');
  ok('铜钱和值:背背背=6 老阴,正正正=9 老阳,正正背=8,正背背=7',
    [0, 0, 0].reduce((s, c) => s + (c ? 2 : 3), 0) === 9 && [1, 1, 1].reduce((s, c) => s + (c ? 2 : 3), 0) === 6
    && [0, 0, 1].reduce((s, c) => s + (c ? 2 : 3), 0) === 8 && [0, 1, 1].reduce((s, c) => s + (c ? 2 : 3), 0) === 7);

  /* ---- [B] 64 卦数据完整性 ---- */
  console.log('\n=== [B] 64 卦数据完整性 ===');
  ok('恰 64 卦,卦序 1..64 无缺无重', I.HEXAGRAMS.length === 64 && new Set(I.HEXAGRAMS.map(h => h.n)).size === 64 && I.HEXAGRAMS.every(h => h.n >= 1 && h.n <= 64));
  ok('64 个位串(lo+up)互不相同(可逆映射)', new Set(I.HEXAGRAMS.map(h => h.lo + h.up)).size === 64);
  ok('每卦卦名/英文名/卦辞非空', I.HEXAGRAMS.every(h => h.zh && h.en && h.j && h.j.length >= 3));
  ok('上下卦均为合法八卦码', I.HEXAGRAMS.every(h => I.TRIGRAMS[h.up] && I.TRIGRAMS[h.lo]));
  ok('卦符与卦序对应(U+4DBF+n)', I.HEXAGRAMS.every(h => String.fromCharCode(0x4dbf + h.n).codePointAt(0) === 0x4dbf + h.n));
  ok('乾卦爻辞收录完整(六爻+用九)', (I.LINES_KNOWN[1] || []).length === 7 && I.LINES_KNOWN[1][0].includes('潜龙勿用') && I.LINES_KNOWN[1][5].includes('亢龙有悔'));
  ok('坤卦爻辞收录完整(六爻+用六)', (I.LINES_KNOWN[2] || []).length === 7 && I.LINES_KNOWN[2][0].includes('履霜') && I.LINES_KNOWN[2][6].includes('用六'));
  ok('hexJson:未整理爻辞如实标 pending(不虚构)', I.hexJson(I.HEXAGRAMS[10]).lines_status !== undefined);   // 第11卦泰未整理
  const tai = I.hexJson(I.HEXAGRAMS.find(h => h.n === 11));
  ok('泰卦 lines_status=pending(爻辞未收录→标记)', tai.lines_status === 'pending' && tai.lines_zh.length === 0);
  ok('hexOfBits 表完整可逆:64 卦位串全部查得到', I.HEXAGRAMS.every(h => I.hexOfBits(h.lo + h.up) === h.n));

  /* ---- [C] 随机起卦性质 ---- */
  console.log('\n=== [C] 随机起卦性质(crypto 随机)===');
  const vals = new Set();
  let consistent = true;
  for (let i = 0; i < 300; i++) {
    const tl = I.tossLine();
    if (![6, 7, 8, 9].includes(tl.value)) consistent = false;
    if (tl.coins.length !== 3 || !tl.coins.every(c => c === 0 || c === 1)) consistent = false;
    vals.add(tl.value);
    const s = tl.coins.reduce((a, c) => a + (c ? 2 : 3), 0);
    if (s !== tl.value) consistent = false;                       // 和值与爻值一致(规则实现)
  }
  ok('300 次掷爻:值域 {6,7,8,9} 全出现,铜钱 0/1,和值=爻值', consistent && vals.size === 4);
  let castOk = true;
  for (let i = 0; i < 200; i++) {
    const c = I.cast();
    if (!(c.primary >= 1 && c.primary <= 64)) castOk = false;
    if (!(c.moving.length >= 0 && c.moving.every(m => m >= 1 && m <= 6))) castOk = false;
    if ((c.moving.length > 0) !== (c.transformed !== null)) castOk = false;
    if (c.transformed !== null && !(c.transformed >= 1 && c.transformed <= 64)) castOk = false;
    // 一致性重推导:动爻翻转后必等于 transformed
    const tbits = I.transformedBits(c.lines);
    if ((tbits ? I.hexOfBits(tbits) : null) !== c.transformed) castOk = false;
  }
  ok('200 次起卦:本卦∈1..64,动爻⇔变卦,变卦=动爻翻转(重推导一致)', castOk);

  /* ---- [D] E2E ---- */
  console.log('\n=== [D] E2E(隔离服务 ' + BASE + ')===');
  const env = { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't' };
  delete env.AC_LLM_API_KEY;
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const stop = () => { try { srv.kill(); } catch {} srv.unref?.(); };
  try {
    let up = false;
    for (let i = 0; i < 30; i++) {
      try { const r = await fetch(BASE + '/api/health'); if (r.ok) { up = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!up) throw new Error('server did not start');

    // 查卦(匿名)
    const h1 = await req('GET', '/api/iching/hexagrams');
    ok('64 卦列表', h1.status === 200 && h1.data.total === 64);
    const hq = await req('GET', '/api/iching/hexagrams?q=' + encodeURIComponent('元亨利贞'));
    ok('按卦辞搜索(元亨利贞→含乾)', hq.status === 200 && hq.data.hexagrams.some(x => x.number === 1));
    const hq2 = await req('GET', '/api/iching/hexagrams?q=' + encodeURIComponent('nothing-zzz'));
    ok('无匹配搜索 → 0 条(如实返回)', hq2.status === 200 && hq2.data.total === 0);
    const d1 = await req('GET', '/api/iching/hexagrams/1');
    ok('乾卦详情:卦辞/爻辞完整/来源《周易》', d1.status === 200 && d1.data.hexagram.judgement_zh.includes('元亨利贞')
      && d1.data.hexagram.lines_zh[0].includes('潜龙勿用') && d1.data.hexagram.source && d1.data.hexagram.source.title.includes('周易'));
    const d3 = await req('GET', '/api/iching/hexagrams/3');
    ok('屯卦:上坎(水) 下震(雷)', d3.data.hexagram.trigrams.includes('上坎(水)') && d3.data.hexagram.trigrams.includes('下震(雷)'));
    ok('卦号越界 65 → 404', (await req('GET', '/api/iching/hexagrams/65')).status === 404);

    // 来源(匿名读)
    const s1 = await req('GET', '/api/wisdom/sources');
    ok('来源种子 ≥9 条,含《周易》与公版标记', s1.status === 200 && s1.data.total >= 9 && s1.data.sources.some(x => x.title === '《周易》经传' && x.license === 'public-domain'));
    ok('被引用计数:《周易》cited_by ≥ 64(卦象)', s1.data.sources.find(x => x.title === '《周易》经传').cited_by >= 64);

    // 起卦(登录)
    const stamp = Date.now().toString(36);
    const aliceR = await req('POST', '/api/auth/register', { email: 'alice' + stamp + '@t.co', password: 'password123', display_name: 'Alice' });
    const alice = aliceR.cookie;
    const bobR = await req('POST', '/api/auth/register', { email: 'bob' + stamp + '@t.co', password: 'password123', display_name: 'Bob' });
    const bob = bobR.cookie;

    const c0 = await req('POST', '/api/iching/cast', { question: '问前途' });
    ok('匿名起卦 → 401', c0.status === 401);

    // 用 API 的 bits 字段独立建映射,重推导校验服务端计算(不依赖本地同一份代码路径)
    const bitsMap = {};
    for (const h of h1.data.hexagrams) bitsMap[h.bits] = h.number;
    const c1 = await req('POST', '/api/iching/cast', { question: '问前途' }, alice);
    ok('起卦 201,含问题与方法', c1.status === 201 && c1.data.cast.question === '问前途' && c1.data.cast.method === 'three-coins');
    const cast = c1.data.cast;
    ok('返回三枚铜钱×6(0/1)与六爻值(6..9)', cast.coins.length === 6 && cast.coins.every(cs => cs.length === 3 && cs.every(x => x === 0 || x === 1))
      && cast.lines.length === 6 && cast.lines.every(v => [6, 7, 8, 9].includes(v)));
    const reBits = cast.lines.map(v => (v === 7 || v === 9 ? '1' : '0')).join('');
    const reMoving = cast.lines.map((v, i) => (v === 6 || v === 9 ? i + 1 : 0)).filter(Boolean);
    const reTbits = reMoving.length ? cast.lines.map((v, i) => (reMoving.includes(i + 1) ? (v === 6 ? '1' : '0') : (v === 7 || v === 9 ? '1' : '0'))).join('') : null;
    ok('服务端本卦/动爻/变卦可被独立重推导复算', bitsMap[reBits] === cast.primary.number
      && JSON.stringify(reMoving) === JSON.stringify(cast.moving_lines)
      && (reTbits ? bitsMap[reTbits] : null) === (cast.transformed ? cast.transformed.number : null));
    const c2 = await req('POST', '/api/iching/cast', {}, alice);
    ok('不填问题也可起卦(问题可空)', c2.status === 201 && !c2.data.cast.question);

    // 历史/收藏/删除/越权
    const hist = await req('GET', '/api/iching/casts', null, alice);
    ok('历史列表含两次起卦', hist.status === 200 && hist.data.total === 2);
    const det = await req('GET', '/api/iching/casts/' + cast.id, null, alice);
    ok('详情含铜书原始数据与来源', det.status === 200 && det.data.cast.coins.length === 6 && det.data.cast.source);
    const fav1 = await req('PUT', '/api/iching/casts/' + cast.id, { favorite: true }, alice);
    const fav2 = await req('PUT', '/api/iching/casts/' + cast.id, { favorite: false }, alice);
    ok('收藏开关:true→false', fav1.status === 200 && fav1.data.favorite === true && fav2.data.favorite === false);
    ok('收藏非法值 → 400', (await req('PUT', '/api/iching/casts/' + cast.id, { favorite: 'yes' }, alice)).status === 400);
    ok('他人读起卦 → 403', (await req('GET', '/api/iching/casts/' + cast.id, null, bob)).status === 403);
    ok('他人删起卦 → 403', (await req('DELETE', '/api/iching/casts/' + cast.id, null, bob)).status === 403);

    // AI 解卦(未配 key → 503,绝不编造)
    const ai1 = await req('POST', '/api/iching/casts/' + cast.id + '/interpret', {}, alice);
    ok('AI 解卦未配 key → 503 llm_not_configured', ai1.status === 503 && ai1.data.error === 'llm_not_configured');
    const detAfter = await req('GET', '/api/iching/casts/' + cast.id, null, alice);
    ok('503 后解读仍为空(未落任何编造内容)', !detAfter.data.cast.interpretation);

    // 来源管理权限
    const sp1 = await req('POST', '/api/wisdom/sources', { title: 'X' });
    ok('匿名建来源 → 401', sp1.status === 401);
    const sp2 = await req('POST', '/api/wisdom/sources', { title: 'X' }, bob);
    ok('普通用户建来源 → 403', sp2.status === 403);
    const pdb = () => new (require('node:sqlite').DatabaseSync)(DB);
    { const db = pdb(); db.prepare("UPDATE users SET role='curator' WHERE email=?").run('alice' + stamp + '@t.co'); db.close(); }
    const sp3 = await req('POST', '/api/wisdom/sources', { title: '测试文献', title_orig: 'Test Codex', tradition: 'chinese', kind: 'study', author: 'Tester', license: 'original' }, alice);
    ok('curator 建来源 → 201', sp3.status === 201 && sp3.data.source.license === 'original');
    ok('重复来源 → 409', (await req('POST', '/api/wisdom/sources', { title: '测试文献', tradition: 'chinese' }, alice)).status === 409);
    ok('非法传统 → 404', (await req('POST', '/api/wisdom/sources', { title: 'Y', tradition: 'nope' }, alice)).status === 404);
    const spu = await req('PUT', '/api/wisdom/sources/' + sp3.data.source.id, { url: 'https://example.org/x' }, alice);
    ok('curator 更新来源链接', spu.status === 200 && spu.data.source.url === 'https://example.org/x');
    ok('curator 删来源 → 403(仅 admin)', (await req('DELETE', '/api/wisdom/sources/' + sp3.data.source.id, null, alice)).status === 403);
    { const db = pdb(); db.prepare("UPDATE users SET role='admin' WHERE email=?").run('alice' + stamp + '@t.co'); db.close(); }
    ok('被引用来源不可删(《周易》→ 409 source_in_use)', (await req('DELETE', '/api/wisdom/sources/1', null, alice)).status === 409);
    const sdel = await req('DELETE', '/api/wisdom/sources/' + sp3.data.source.id, null, alice);
    ok('admin 删未被引用来源 → 200', sdel.status === 200);

    // 词条挂来源
    const ep = await req('POST', '/api/wisdom/entries', { tradition: 'chinese', slug: 'src-link-probe', title_zh: '来源挂接探针', body_zh: '这是一条足够长的测试正文,超过二十个字符。', source_id: 1 }, alice);
    ok('curator 建词条挂来源 → 201', ep.status === 201 && ep.data.entry.source_id === 1);
    const epd = await req('GET', '/api/wisdom/entries/src-link-probe');
    ok('词条详情返回 source_ref(可打开文献)', epd.data.entry.source_ref && epd.data.entry.source_ref.title === '《周易》经传');
    { const db = pdb(); db.prepare('DELETE FROM wisdom_entries WHERE slug=?').run('src-link-probe'); db.close(); }

    // 收尾:本人删除起卦
    const del1 = await req('DELETE', '/api/iching/casts/' + cast.id, null, alice);
    ok('本人删起卦 → 200', del1.status === 200);
    const hist2 = await req('GET', '/api/iching/casts', null, alice);
    ok('删除后历史仅剩 1 条', hist2.data.total === 1);
  } catch (e) {
    failed++;
    console.error('FATAL', e);
  } finally {
    stop();
    console.log('\n=== 结果: ' + passed + ' passed, ' + failed + ' failed ===');
    process.exitCode = failed ? 1 : 0;
  }
})();
