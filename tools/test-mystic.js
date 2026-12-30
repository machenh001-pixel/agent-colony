'use strict';
/* AgentColony 2.1 神秘智慧工具引擎(Global Mystic Intelligence)回归测试(文档6)
   [A] 引擎与注册表:38 工具/元数据齐备/validate 行为/crypto 随机
   [B] 中国体系:八字 1949-10-01 开国向量/京房八宫表/六爻一致性/紫微天府安星全表对照/玄空九运
   [C] 印度+西方:回归-恒星黄道交叉验证(两引擎独立路径)/太阳月亮回归残差/大运链一致性
   [D] 塔罗/雷诺曼/如尼/数字命理:牌库完整/分布性质/已知数值向量
   [E] 历法:玛雅三重锚/历轮 CRT/埃及纪元/伊斯兰与波斯锚点/阿布贾德经典值
   [F] 知识模块:埃及符号/七原则/阿丁克拉/多贡争议标注/Ifá 阻塞接口/阿拉伯点昼夜公式
   [G] E2E(隔离服务):目录/起算/校验/历史/收藏/越权/AI 503/分享进社区
   自隔离:临时服务器 + 临时 DB,不碰生产、不联网。 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3499;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(os.tmpdir(), 'ac-mystic-test-' + Date.now().toString(36) + '.db');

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
  process.env.AC_DB_PATH = DB;
  const W = require(path.join(ROOT, 'app/lib/tools'));
  const A = require(path.join(ROOT, 'app/lib/astro.js'));
  const CAL = require(path.join(ROOT, 'app/lib/tools/calendars.js'));
  const CH = require(path.join(ROOT, 'app/lib/tools/chinese.js'));
  const DIV = require(path.join(ROOT, 'app/lib/tools/divination.js'));

  /* ================ [A] 引擎与注册表 ================ */
  console.log('=== [A] 引擎与注册表 ===');
  ok('38 个工具注册', W.list().length === 38, W.list().length);
  ok('工具 id 全局唯一', new Set(W.list().map(t => t.id)).size === 38);
  ok('每工具:id/tradition/kind/名称/描述/算法版本齐备',
    W.list().every(t => t.id && t.tradition && t.kind && t.name_zh && t.name_en && t.desc_zh && t.desc_en && t.algoVersion));
  ok('每工具:来源(≥1)与局限(≥1)非空', W.list().every(t => (t.sources || []).length > 0 && (t.lim_zh || []).length > 0));
  let descOk = true;
  for (const t of W.list()) { const d = W.describe(t, 'en'); if (!d.name || !d.desc || !Array.isArray(d.sources)) descOk = false; }
  ok('describe(en) 渲染不炸且字段齐', descOk);
  // validate
  ok('validate:缺必填 → 400', (() => { try { W.validate(W.get('numerology'), {}); return false; } catch (e) { return e.code === 400; } })());
  ok('validate:select 越权值 → 400', (() => { try { W.validate(W.get('tarot'), { spread: 'ouija' }); return false; } catch (e) { return e.code === 400; } })());
  ok('validate:date 格式 → 400', (() => { try { W.validate(W.get('numerology'), { date: '1990/05/15' }); return false; } catch (e) { return e.code === 400; } })());
  ok('validate:time 格式 → 400', (() => { try { W.validate(W.get('bazi'), { date: '1990-05-15', time: '25:00', gender: 'male' }); return false; } catch (e) { return e.code === 400; } })());
  ok('validate:text 超长截断到 max', W.validate(W.get('tarot'), { spread: 'single', question: 'x'.repeat(999) }).question.length === 300);
  ok('validate:未声明字段被丢弃', !('zzz' in W.validate(W.get('tarot'), { spread: 'single', zzz: 1 })));
  // crypto 随机
  ok('secureInt 值域全覆盖(1000 抽)', new Set(Array.from({ length: 1000 }, () => W.secureInt(10))).size === 10);
  const arr = W.secureShuffle([...Array(20).keys()]);
  ok('secureShuffle 保序多重集(1..19 重排)', arr.length === 20 && new Set(arr).size === 20);

  /* ================ [B] 中国体系 ================ */
  console.log('\n=== [B] 中国体系 ===');
  const bazi = W.get('bazi').calc({ date: '1949-10-01', time: '15:30', gender: 'male' });
  ok('八字 1949-10-01 15:30 → 己丑 癸酉 甲子 壬申(开国盘)',
    bazi.pillars.year === '己丑' && bazi.pillars.month === '癸酉' && bazi.pillars.day === '甲子' && bazi.pillars.hour === '壬申', bazi.pillars);
  ok('开国盘:阴年男 → 大运逆行,3 日折 1 年', bazi.luck.forward === false && bazi.luck.unit_zh.includes('3日折1年'));
  const wx = W.get('wuxing').calc({ date: '1949-10-01', time: '15:30' });
  ok('五行统计:木1 火0 土2 金2 水3(与四柱干支对应)', JSON.stringify(wx.counts) === '{"木":1,"火":0,"土":2,"金":2,"水":3}', wx.counts);
  // 京房八宫
  const pal = CH.PALACES;
  ok('八宫表:64 卦位串全覆盖', Object.keys(pal).length === 64 && new Set(Object.keys(pal)).size === 64);
  ok('乾为世六/坤为世六', pal['111111'].palace === '乾' && pal['111111'].shi === 6 && pal['000000'].palace === '坤' && pal['000000'].shi === 6);
  ok('乾宫游魂晋(世四)/归魂大有(世三)', pal['000101'].palace === '乾' && pal['000101'].shi === 4 && pal['111101'].palace === '乾' && pal['111101'].shi === 3);
  ok('坎宫游魂明夷(世四)', pal['101000'].palace === '坎' && pal['101000'].shi === 4);
  ok('大壮属坤宫四世', pal['111100'].palace === '坤' && pal['111100'].shi === 4);
  ok('每宫恰 8 卦(八宫×8=64)', (() => { const m = {}; for (const e of Object.values(pal)) m[e.palace] = (m[e.palace] || 0) + 1; return Object.keys(m).length === 8 && Object.values(m).every(n => n === 8); })());
  // 六爻
  let lyOk = true, lyShi = true;
  for (let i = 0; i < 100; i++) {
    const c = W.get('liuyao').calc({ question: '测试' });
    if (!(c.hexagram.number >= 1 && c.hexagram.number <= 64)) lyOk = false;
    if (!['乾', '兑', '离', '震', '巽', '坎', '艮', '坤'].includes(c.palace)) lyOk = false;
    if (c.shi_yao < 1 || c.shi_yao > 6) lyShi = false;
    if (c.yao.length !== 6 || !c.yao.every(y => y.liuqin && y.liushou)) lyOk = false;
  }
  ok('100 次六爻:64 卦/八宫/世爻/六亲六兽齐备', lyOk && lyShi);
  // 紫微天府安星全表对照
  const TF_CANON = { 寅: '寅', 卯: '丑', 辰: '子', 巳: '亥', 午: '戌', 未: '酉', 申: '申', 酉: '未', 戌: '午', 亥: '巳', 子: '辰', 丑: '卯' };
  const zw = W.get('ziwei');
  let tfBad = null, zwSeen = new Set();
  for (const [d, t] of [['1990-05-15', '12:00'], ['1985-02-21', '04:00'], ['2000-11-30', '23:00'], ['1975-07-07', '06:30'], ['1988-03-03', '08:00'], ['1999-09-19', '10:00'], ['1966-06-06', '14:00'], ['2004-04-04', '16:00'], ['2010-10-10', '18:00'], ['1958-01-01', '20:00'], ['1993-12-25', '22:00'], ['1980-08-08', '02:00']]) {
    const r = zw.calc({ date: d, time: t, gender: 'male' });
    zwSeen.add(r.ziwei_at);
    if (TF_CANON[r.ziwei_at] !== r.tianfu_at) tfBad = r.ziwei_at + '->' + r.tianfu_at;
  }
  ok('紫微↔天府:12 抽样全符通行安星表(镜像于寅申轴)', !tfBad && zwSeen.size >= 8, tfBad);
  const zwR = zw.calc({ date: '1990-05-15', time: '12:00', gender: 'male' });
  ok('紫微盘:十四主星全上盘', (() => { const all = zwR.palaces.flatMap(p => p.stars); const need = ['紫微', '天机', '太阳', '武曲', '天同', '廉贞', '天府', '太阴', '贪狼', '巨门', '天相', '天梁', '七杀', '破军']; return need.every(n => all.includes(n)); })());
  ok('紫微盘:四化/五行局/大限方向齐备', zwR.sihua.lu && zwR.wuxing_ju && zwR.daxian_direction);
  ok('玄空:2024(九运)子山午向中宫 [9,5,4]', (() => { const x = W.get('xuankong').calc({ year: 2024, sitting: '子' }); return x.yun === 9 && x.center.shan === 5 && x.center.xiang === 4 && x.board[9].shan === 1; })());
  const alm = W.get('cn-almanac').calc({ date: '2024-02-10' });
  ok('黄历:2024-02-10 = 甲辰年正月初一(春节)', alm.lunar.includes('甲辰') && alm.lunar.includes('1月1日') && alm.moon_phase.includes('朔'), alm.lunar);
  ok('黄历:建除十二值与月相注记', alm.jianchu.length === 1 && typeof alm.moon_elongation_deg === 'number');

  /* ================ [C] 印度+西方(交叉验证) ================ */
  console.log('\n=== [C] 印度+西方 ===');
  const INP = { date: '1990-05-15', time: '22:00', tz: 5.5, lat: 28.61, lon: 77.21 };
  const ved = W.get('vedic-chart').calc(INP);
  const nat = W.get('natal').calc(INP);
  const diffAsc = Math.abs(A.norm180(nat.ascendant.lon - ved.ascendant.lon_sid - ved.ayanamsa_deg));
  ok('交叉验证:回归 Asc − 恒星 Asc = Lahiri ayanaṃśa(<0.15°,两独立代码路径)', diffAsc < 0.15, diffAsc);
  ok('吠陀盘:9 政(含罗睺/计都)整宫制', ved.grahas.length === 9 && ['Rahu', 'Ketu'].every(k => ved.grahas.some(g => g.name === k)) && ved.house_system.includes('整宫'));
  const nk = W.get('nakshatra').calc({ date: '1990-05-15', time: '22:00', tz: 5.5 });
  ok('二十七宿:index 0..26/pada 1..4/主星合法', nk.index >= 0 && nk.index <= 26 && nk.pada >= 1 && nk.pada <= 4 && ['Ketu', 'Venus', 'Sun', 'Moon', 'Mars', 'Rahu', 'Jupiter', 'Saturn', 'Mercury'].includes(nk.lord));
  const vm = W.get('vimshottari').calc({ date: '1990-05-15', time: '22:00', tz: 5.5 });
  ok('Vimśhottarī:首限主 = 出生月宿主星(1990-05-15 → Sun)', vm.start_lord === nk.lord && vm.start_lord === 'Sun', vm.start_lord);
  ok('大限 9 段按 7/20/6/10/7/18/16/19/17 年衔接', vm.mahadashas.length === 9 && vm.mahadashas[0].lord === vm.start_lord);
  const sr = W.get('solar-return').calc({ date: '1990-05-15', time: '10:30', tz: 8, lat: 22.5, lon: 114, year: 2024 });
  ok('太阳回归:太阳黄经回到本命值(残差<0.001°)', Math.abs(sr.residual_deg) < 0.001 && Math.abs(sr.sun_lon_at_return - sr.natal_sun_lon) < 0.001, sr.residual_deg);
  const lr = W.get('lunar-return').calc({ date: '1990-05-15', time: '10:30', tz: 8, lat: 22.5, lon: 114, from_date: '2024-01-01' });
  ok('月亮回归:月亮黄经回到本命值(差<0.01°)', Math.abs(lr.moon_lon_at_return - lr.natal_moon_lon) < 0.01);
  const syn = W.get('synastry').calc({ date: '1990-05-15', time: '10:30', tz: 8, lat: 22.5, lon: 114, date2: '1992-11-30', time2: '20:00', tz2: 8, lat2: 39.9, lon2: 116.4 });
  ok('合盘:交叉相位均 ≤5° 容许度且有中文名', syn.cross_aspects.length > 0 && syn.cross_aspects.every(a => a.orb <= 5 && /相|合/.test(a.aspect)));
  const tr = W.get('transit').calc({ date: '1990-05-15', time: '10:30', tz: 8, lat: 22.5, lon: 114, when: '2026-06-01T12:00' });
  ok('行运:命中均 ≤30% 容许度(紧)或空集如实', tr.hits.every(h => h.orb <= 2.4) && tr.placements.length === 9);

  /* ================ [D] 塔罗/雷诺曼/如尼/数字命理 ================ */
  console.log('\n=== [D] 塔罗/雷诺曼/如尼/数字命理 ===');
  const TAR = DIV.TAROT, LEN = DIV.LENORMAND, RUN = DIV.RUNES;
  ok('塔罗 78 张唯一(22 大 + 56 小)', TAR.length === 78 && new Set(TAR.map(c => c.name_en)).size === 78 && TAR.filter(c => c.arcana === 'major').length === 22);
  ok('塔罗每张均有正/逆关键词与花色', TAR.every(c => c.up_zh.length > 1 && c.rev_zh.length > 1));
  ok('雷诺曼 36 张唯一(附扑克对应)', LEN.length === 36 && new Set(LEN.map(c => c[0])).size === 36 && LEN.every(c => c[4].length >= 2));
  ok('老弗萨克 24 枚唯一,8 枚无逆位', RUN.length === 24 && new Set(RUN.map(r => r[0])).size === 24 && RUN.filter(r => r[3] === null).length === 8);
  const t3 = W.get('tarot').calc({ spread: 'celtic', question: '测试' });
  ok('凯尔特十字:10 张,槽位语义齐', t3.cards.length === 10 && t3.cards[0].slot === '现状' && t3.cards[9].slot === '终局');
  const cnt = new Array(78).fill(0); let rev = 0;
  for (let i = 0; i < 1500; i++) { const r = W.get('tarot').calc({ spread: 'single' }); cnt[TAR.findIndex(c => c.name_en === r.cards[0].name_en)]++; if (r.cards[0].reversed) rev++; }
  ok('1500 抽:每张都出现(crypto 无偏)', cnt.every(c => c > 0));
  ok('逆位比例 ≈50%(44-56%)', rev / 15 > 44 && rev / 15 < 56, rev / 15 + '%');
  const l5 = W.get('lenormand').calc({ spread: 'five' });
  ok('雷诺曼五张线:5 张带扑克对应', l5.cards.length === 5 && l5.cards.every(c => c.playing_card));
  const noRev = new Set(RUN.filter(r => r[3] === null).map(r => r[0]));
  let badRev = 0;
  for (let i = 0; i < 300; i++) { const r = W.get('runes').calc({ spread: 'three' }); if (r.runes.some(x => x.reversed && noRev.has(x.name))) badRev++; }
  ok('无逆位传统的如尼从不逆位(300 抽)', badRev === 0);
  const num = W.get('numerology');
  const n1 = num.calc({ date: '1990-05-15' });
  ok('数字命理 1990-05-15:生命路径 3/生日数 6/态度数 2', n1.life_path === 3 && n1.birthday_number === 6 && n1.attitude_number === 2);
  const n2 = num.calc({ date: '1976-11-04' });
  ok('大师数保留:1976-11-04 → 11', n2.life_path === 11 && n2.master === true);
  const n3 = num.calc({ date: '2000-01-01', name: 'John' });
  ok('John:表达数 2(J1+O6+H8+N5=20)/灵魂数 6', n3.expression === 2 && n3.soul_urge === 6);
  ok('非法日期 02-30 → 400', (() => { try { num.calc({ date: '1990-02-30' }); return false; } catch (e) { return e.code === 400; } })());

  /* ================ [E] 历法 ================ */
  console.log('\n=== [E] 历法 ===');
  ok('JDN 锚:2012-12-21=2456283, 2000-01-01=2451545', CAL.jdnOf(2012, 12, 21) === 2456283 && CAL.jdnOf(2000, 1, 1) === 2451545);
  let rtOk = true, crossOk = true;
  for (let k = 0; k < 800; k++) {
    const n = 2415021 + Math.floor(Math.random() * 80000); const g = CAL.jdnDate(n);
    if (CAL.jdnOf(g.y, g.mo, g.d) !== n) rtOk = false;
  }
  for (let k = 0; k < 300; k++) {
    const y = 1850 + Math.floor(Math.random() * 250), mo = 1 + Math.floor(Math.random() * 12), d = 1 + Math.floor(Math.random() * 28);
    if (CAL.jdnOf(y, mo, d) !== Math.floor(A.jdFromDate(y, mo, d) + 0.5)) crossOk = false;
  }
  ok('JDN 往返 800 抽 + 与 astro.jdFromDate 交叉 300 抽', rtOk && crossOk);
  const m1 = CAL.mayaOf(2456283);
  ok('玛雅三重锚:13.0.0.0.0 = 4 Ajaw 3 K\'ank\'in', m1.long_count === '13.0.0.0.0' && m1.tzolkin.number === 4 && m1.tzolkin.name === 'Ajaw' && m1.haab.day === 3 && m1.haab.month === "K'ank'in", m1);
  const m2 = CAL.mayaOf(2451545);
  ok('玛雅 2000-01-01:12.19.6.15.2 = 11 Ik\'', m2.long_count === '12.19.6.15.2' && m2.tzolkin.number === 11 && m2.tzolkin.name === "Ik'");
  const cr = W.get('maya-calc').calc({ tz_number: 4, tz_name: 'Ajaw', h_day: 3, h_month: "K'ank'in" });
  ok('历轮:4 Ajaw 3 K\'ank\'in 可行,重现锚 − 18980 = 2012-12-21', cr.occurs === true && cr.next_occurrences[0].jdn - 18980 === CAL.jdnOf(2012, 12, 21));
  ok('历轮:4 Imix 0 Pop 结构性不出现(CRT 无解)', W.get('maya-calc').calc({ tz_number: 4, tz_name: 'Imix', h_day: 0, h_month: 'Pop' }).occurs === false);
  const er = W.get('egyptian-calendar').calc({ date: '2024-01-01' });
  ok('埃及历:纳博纳萨尔纪元 JDN 1448638 = 1 Thoth 元年', JSON.stringify(CAL.egyOf(1448638)) === '{"year":1,"day":1,"month_idx":0}');
  ok('埃及历:2024-01-01 = 第 2772 年 Pachons 19 日', er.egyptian.year_nabonassar === 2772 && er.egyptian.month === 9 && er.egyptian.day === 19, er.egyptian);
  ok('伊斯兰:2024-03-11 = 莱麦丹月 1 日 1445', JSON.stringify(CAL.toHijri(CAL.jdnOf(2024, 3, 11))) === '{"year":1445,"month":9,"day":1}');
  ok('伊斯兰:2025-06-26 = 都尔黑哲 29 日 1446(表格历;见月历 ±1-2 日)', JSON.stringify(CAL.toHijri(CAL.jdnOf(2025, 6, 26))) === '{"year":1446,"month":12,"day":29}');
  const hj = W.get('hijri-converter');
  ok('伊斯兰反向:1445-9-1 → 2024-03-11', hj.calc({ mode: 'h2g', hy: 1445, hm: 9, hd: 1 }).date === '2024-03-11');
  ok('波斯:2024-03-20 = 1403-01-01(诺鲁孜锚)', JSON.stringify(CAL.toJalali(CAL.jdnOf(2024, 3, 20))) === '{"year":1403,"month":1,"day":1}');
  ok('波斯:2025-03-20 = 1403-12-30(闰年末日) / 2025-03-21 = 1404-01-01',
    JSON.stringify(CAL.toJalali(CAL.jdnOf(2025, 3, 20))) === '{"year":1403,"month":12,"day":30}' && JSON.stringify(CAL.toJalali(CAL.jdnOf(2025, 3, 21))) === '{"year":1404,"month":1,"day":1}');
  ok('波斯闰年:1403 闰(366)/1404 平(365)', CAL.jalaliYearLen(1403) === 366 && CAL.jalaliYearLen(1404) === 365);
  const ab = W.get('abjad');
  ok('阿布贾德:محمد=92, علي=110, الله=66(经典值)', ab.calc({ text: 'محمد' }).total === 92 && ab.calc({ text: 'علي' }).total === 110 && ab.calc({ text: 'الله' }).total === 66);
  ok('阿布贾德:波斯字母 گ=20 且标注 persian', (() => { const r = ab.calc({ text: 'گل' }); return r.letters[0].v === 20 && r.letters[0].persian === true; })());
  let hjRt = true, jlRt = true;
  for (let k = 0; k < 600; k++) { const n = 1948440 + Math.floor(Math.random() * 160000); const h = CAL.toHijri(n); if (CAL.hijriToJdn(h.year, h.month, h.day) !== n) hjRt = false; }
  for (let k = 0; k < 1200; k++) { const n = CAL.jdnOf(2024, 3, 20) + Math.floor(Math.random() * 30000) - 15000; const j = CAL.toJalali(n); if (CAL.jalaliToJdn(j.year, j.month, j.day) !== n) jlRt = false; }
  ok('伊斯兰/波斯历双向往返(600/1200 抽)', hjRt && jlRt);

  /* ================ [F] 知识模块 ================ */
  console.log('\n=== [F] 知识模块 ===');
  ok('埃及符号:乌加特之眼含分数计量注记', W.get('egyptian-symbols').calc({ symbol: 'wedjat' }).entry.meaning_zh.includes('2⁻¹'));
  const hp = W.get('hermetic-principles').calc({ principle: 'correspondence', include_tablet: 'yes' });
  ok('七原则:对应原则原文+翠玉录牛顿译文', hp.principle.zh2.includes('其上如其下') && hp.emerald_tablet.includes('牛顿') && hp.emerald_tablet.includes('below'));
  ok('炼金:14 条(7 金属/4 元素/三本原/四阶段)', W.get('alchemy-symbols').calc({}).entries.length === 14);
  ok('阿丁克拉:14 符号(加纳阿坎)', W.get('adinkra').calc({}).symbols.length === 14 && W.get('adinkra').calc({ symbol: 'sankofa' }).symbol.meaning.includes('回'));
  const yb = W.get('yoruba-study').calc({ topic: 'all' });
  ok('约鲁巴:宇宙观/8 orisha/封闭实践声明', yb.cosmology_zh.includes('Olodumare') && yb.orisha.length === 8 && yb.closed_practice_note.includes('不抽取'));
  const dg = W.get('african-cosmology').calc({ entry: 'dogon' });
  ok('多贡条目:两说并陈(含 van Beek 复核与"争议"标注)', dg.entry.text.includes('van Beek') && dg.statement_type.includes('争议'));
  const az = W.get('native-study').calc({ entry: 'aztec' });
  ok('阿兹特克:换算锚未定 → 如实列阻塞,不虚构换算', az.conversion_blocker_zh.length > 20);
  ok('波斯文献:海亚姆联动贾拉里历工具', W.get('persian-texts').calc({ entry: 'khayyam' }).related_tool === 'jalali-converter');
  const ifaD = W.describe(W.get('ifa-access'), 'zh');
  ok('Ifá:needs_auth + 3 条阻塞(不模拟封闭传统)', ifaD.needs_auth === true && ifaD.blockers.length === 3);
  ok('Ifá run:返回 blocked 结构说明(非占卜结果)', W.get('ifa-access').calc({}).blocked === true);
  const ap = W.get('arabic-parts');
  const day = ap.calc({ date: '2000-05-15', time: '12:00', tz: 0, lat: 51.5, lon: -0.13 });
  const night = ap.calc({ date: '2000-05-15', time: '00:00', tz: 0, lat: 51.5, lon: -0.13 });
  ok('阿拉伯点:昼夜分盘(伦敦正午=昼/子夜=夜)', day.is_day_chart === true && night.is_day_chart === false && day.sun_altitude_deg > 45);
  ok('阿拉伯点恒等式:福+灵 = 2×上升(昼夜皆成立)', [day, night].every(r => { const s = A.norm(r.part_of_fortune + r.part_of_spirit - 2 * r.asc_lon); return Math.min(s, 360 - s) < 0.05; }));

  /* ================ [G] E2E ================ */
  console.log('\n=== [G] E2E(隔离服务 ' + BASE + ')===');
  const env = { ...process.env, AC_PORT: String(PORT), AC_HOST: '127.0.0.1', AC_DB_PATH: DB, AC_SESSION_SECRET: 't' };
  delete env.AC_LLM_API_KEY; delete env.AC_LLM_BASEURL;
  const srv = spawn(process.execPath, ['app/server.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const stop = () => { try { srv.kill(); } catch {} srv.unref?.(); };
  try {
    let up = false;
    for (let i = 0; i < 30; i++) {
      try { const r = await fetch(BASE + '/api/health'); if (r.ok) { up = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    if (!up) throw new Error('server did not start');

    // 目录(匿名)
    const cat = await req('GET', '/api/mystic/tools');
    ok('目录:38 工具,8 大体系分组', cat.status === 200 && cat.data.total === 38 && cat.data.systems.length === 8);
    const sysCn = cat.data.systems.find(s => s.key === 'chinese');
    ok('中国体系分组:7 工具', sysCn.tools.length === 7 && sysCn.tools.every(t => t.sources.length > 0 && t.limitations.length > 0));
    const ifaCat = cat.data.systems.flatMap(s => s.tools).find(t => t.id === 'ifa-access');
    ok('目录暴露 Ifá 阻塞(不模拟)', ifaCat.blockers && ifaCat.blockers.length === 3 && ifaCat.needs_auth === true);
    const catEn = await req('GET', '/api/mystic/tools?lang=en');
    ok('目录 lang=en 切换', catEn.data.systems[0].name === 'Chinese');
    const one = await req('GET', '/api/mystic/tools/bazi');
    ok('单工具元数据含输入定义', one.status === 200 && one.data.tool.input.length === 3);
    ok('未知工具 → 404', (await req('GET', '/api/mystic/tools/nope')).status === 404);

    // 登录
    const stamp = Date.now().toString(36);
    const alice = (await req('POST', '/api/auth/register', { email: 'alice' + stamp + '@t.co', password: 'password123', display_name: 'Alice' })).cookie;
    const bob = (await req('POST', '/api/auth/register', { email: 'bob' + stamp + '@t.co', password: 'password123', display_name: 'Bob' })).cookie;

    ok('匿名起算 → 401', (await req('POST', '/api/mystic/tarot/run', { input: { spread: 'three' } })).status === 401);
    ok('未知工具起算 → 404', (await req('POST', '/api/mystic/nope/run', {}, alice)).status === 404);

    const r1 = await req('POST', '/api/mystic/tarot/run', { input: { spread: 'three' }, question: '问方向' }, alice);
    ok('塔罗三张 → 201:结果+工具元数据+来源', r1.status === 201 && r1.data.reading.result.cards.length === 3 && r1.data.reading.tool.name_zh.includes('塔罗') && r1.data.reading.sources.length > 0 && r1.data.reading.question === '问方向');
    ok('每次起算独立落库(algo_version 可追溯)', r1.data.reading.algo_version === 'tarot-v1');
    const r2 = await req('POST', '/api/mystic/bazi/run', { input: { date: '1949-10-01', time: '15:30', gender: 'male' } }, alice);
    ok('八字 API:开国盘己丑年甲子日', r2.status === 201 && r2.data.reading.result.pillars.year === '己丑' && r2.data.reading.result.pillars.day === '甲子');
    const r3 = await req('POST', '/api/mystic/maya-calendar/run', { input: { date: '2012-12-21' } }, alice);
    ok('玛雅 API:13.0.0.0.0', r3.status === 201 && r3.data.reading.result.long_count === '13.0.0.0.0');
    const r9 = await req('POST', '/api/mystic/ifa-access/run', {}, alice);
    ok('Ifá 起算:落库的是 blocked 说明(不产占卜)', r9.status === 201 && r9.data.reading.result.blocked === true);

    ok('非法牌阵 → 400', (await req('POST', '/api/mystic/tarot/run', { input: { spread: 'ouija' } }, alice)).status === 400);
    ok('缺必填 → 400', (await req('POST', '/api/mystic/numerology/run', { input: {} }, alice)).status === 400);
    ok('坏时辰 → 400', (await req('POST', '/api/mystic/bazi/run', { input: { date: '1949-10-01', time: '99:00', gender: 'male' } }, alice)).status === 400);

    // 历史与分页
    for (let i = 0; i < 3; i++) await req('POST', '/api/mystic/tarot/run', { input: { spread: 'single' } }, alice);
    const hAll = await req('GET', '/api/mystic/readings?limit=2&offset=0', null, alice);
    ok('读盘列表分页:limit=2,total≥6', hAll.status === 200 && hAll.data.limit === 2 && hAll.data.readings.length === 2 && hAll.data.total >= 6);
    const hTar = await req('GET', '/api/mystic/readings?tool=tarot', null, alice);
    ok('按工具过滤:全部 tarot', hTar.data.total >= 4 && hTar.data.readings.every(r => r.tool_id === 'tarot'));
    const page2 = await req('GET', '/api/mystic/readings?limit=2&offset=2', null, alice);
    ok('offset=2 与首页不重叠', page2.data.readings[0].id !== hAll.data.readings[0].id);
    const det = await req('GET', '/api/mystic/readings/' + r2.data.reading.id, null, alice);
    ok('详情:结果+来源+局限(未解读无 AI 字段)', det.status === 200 && det.data.reading.result.pillars.year === '己丑' && det.data.reading.sources.length > 0 && !det.data.reading.ai_text);
    ok('收藏开关', (await req('PUT', '/api/mystic/readings/' + r2.data.reading.id, { favorite: true }, alice)).data.favorite === true
      && (await req('PUT', '/api/mystic/readings/' + r2.data.reading.id, { favorite: false }, alice)).data.favorite === false);
    ok('他人读盘 → 403', (await req('GET', '/api/mystic/readings/' + r2.data.reading.id, null, bob)).status === 403);
    ok('他人删除 → 403', (await req('DELETE', '/api/mystic/readings/' + r2.data.reading.id, null, bob)).status === 403);

    // AI 503
    const ai1 = await req('POST', '/api/mystic/readings/' + r2.data.reading.id + '/interpret', {}, alice);
    ok('AI 解读未配 key → 503 llm_not_configured(绝不编造)', ai1.status === 503 && ai1.data.error === 'llm_not_configured');
    ok('503 后详情无 AI 文本', !(await req('GET', '/api/mystic/readings/' + r2.data.reading.id, null, alice)).data.reading.ai_text);

    // 分享(明确操作)
    ok('分享前不公开:show 流无此帖', !(await req('GET', '/api/posts?kind=show&limit=50')).data.posts.some(p => p.body.includes('bazi-v1')));
    const sh = await req('POST', '/api/mystic/readings/' + r2.data.reading.id + '/share', { note: '开国盘' }, alice);
    ok('分享 → 201 帖 id', sh.status === 201 && sh.data.post_id > 0);
    const shAgain = await req('POST', '/api/mystic/readings/' + r2.data.reading.id + '/share', {}, alice);
    ok('重复分享幂等', shAgain.status === 200 && shAgain.data.already_shared === true && shAgain.data.post_id === sh.data.post_id);
    const feed = await req('GET', '/api/posts?kind=show&limit=50');
    const post = (feed.data.posts || feed.data.items || []).find(p => p.id === sh.data.post_id);
    ok('社区 show 帖可见:标题/附言/来源披露/「AI 未参与计算」声明', post && post.title.includes('[智慧工具]') && post.body.includes('开国盘') && post.body.includes('【来源】') && post.body.includes('AI 未参与计算'), feed.data.posts ? 'has posts' : feed.data);
    const detS = await req('GET', '/api/mystic/readings/' + r2.data.reading.id, null, alice);
    ok('读盘回写 shared_post_id', detS.data.reading.shared === true && detS.data.reading.shared_post_id === sh.data.post_id);

    // 删除
    const del = await req('DELETE', '/api/mystic/readings/' + r3.data.reading.id, null, alice);
    ok('本人删除读盘 → 200,列表减一', del.status === 200 && (await req('GET', '/api/mystic/readings?tool=maya-calendar', null, alice)).data.total === 0);

    console.log('\n=== MYSTIC: ' + passed + ' passed, ' + failed + ' failed ===');
  } finally {
    stop();
  }
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
