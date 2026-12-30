'use strict';
// 中国传统智慧工具集(文档6 体系A):八字四柱 / 五行关系 / 易经六爻纳甲 / 紫微斗数 / 奇门遁甲 / 玄空飞星 / 历法择日。
// 全部为传统成文规则的真实实现;经典出处列入 sources;精度与流派口径列入 limitations。
// 历算底座:app/lib/cncal.js(四柱/农历/节气,23 项实测向量验证)+ app/lib/astro.js(±20 分钟节气)。
const A = require('../astro.js');
const C = require('../cncal.js');
const W = require('../wtool.js');
const ICH = require('../iching.js');

const TZ = 8 / 24;
const WX = { 甲: '木', 乙: '木', 丙: '火', 丁: '火', 戊: '土', 己: '土', 庚: '金', 辛: '金', 壬: '水', 癸: '水', 子: '水', 丑: '土', 寅: '木', 卯: '木', 辰: '土', 巳: '火', 午: '火', 未: '土', 申: '金', 酉: '金', 戌: '土', 亥: '水' };
const WX_ORDER = ['木', '火', '土', '金', '水'];
const SHENG = { 木: '火', 火: '土', 土: '金', 金: '水', 水: '木' };      // 相生:木生火…
const KE = { 木: '土', 土: '水', 水: '火', 火: '金', 金: '木' };         // 相克:木克土…
const SHENGXIAO = ['鼠', '牛', '虎', '兔', '龙', '蛇', '马', '羊', '猴', '鸡', '狗', '猪'];
const NAYIN = ['海中金', '炉中火', '大林木', '路旁土', '剑锋金', '山头火', '涧下水', '城头土', '白蜡金', '杨柳木', '泉中水', '屋上土', '霹雳火', '松柏木', '长流水', '砂石金', '山下火', '平地木', '壁上土', '金箔金', '覆灯火', '天河水', '大驿土', '钗钏金', '桑柘木', '大溪水', '沙中土', '天上火', '石榴木', '大海水']; // 六十甲子纳音(每两名一五行)
const nayin = idx => NAYIN[Math.floor((((idx % 60) + 60) % 60) / 2)];
const JU_SHU = { 金: 4, 木: 3, 水: 2, 火: 6, 土: 5 }; // 纳音五行 → 局数(水二木三金四土五火六)

function tenGod(dayGan, otherGan) { // 十神:以日主为我
  const me = WX[dayGan], he = WX[otherGan];
  const same = C.isYangGan(dayGan) === C.isYangGan(otherGan);
  if (me === he) return same ? '比肩' : '劫财';
  if (SHENG[me] === he) return same ? '食神' : '伤官';
  if (SHENG[he] === me) return same ? '偏印' : '正印';
  if (KE[me] === he) return same ? '偏财' : '正财';
  return same ? '七杀' : '正官';
}

const vDate = s => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) throw Object.assign(new Error('bad_date'), { code: 400, api: 'invalid_input' });
  const y = +m[1], mo = +m[2], d = +m[3];
  if (y < 1901 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > 31) throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' });
  return { y, mo, d };
};
const vTime = s => {
  const m = /^(\d{2}):(\d{2})$/.exec(String(s || ''));
  if (!m || +m[1] > 23 || +m[2] > 59) throw Object.assign(new Error('bad_time'), { code: 400, api: 'invalid_input' });
  return { h: +m[1], mi: +m[2] };
};
const dtJd = (dt, tm) => A.jdFromDate(dt.y, dt.mo, dt.d, tm.h - 8, tm.mi); // 输入按北京时间

// ============ 1. 八字四柱 ============
W.register({
  id: 'bazi', tradition: 'chinese', kind: 'chart', algoVersion: 'bazi-v1',
  name_zh: '八字四柱排盘', name_en: 'BaZi Four Pillars',
  desc_zh: '按出生时间排年月日时四柱干支、五行分布、十神、旬空与大运(立春换年、节换月、23 时换日;3 日折 1 年起运)。',
  desc_en: 'Four Pillars from birth time: ganzhi, five-element balance, ten gods, void, luck cycles.',
  input: [
    { key: 'date', type: 'date', label_zh: '出生日期(公历)', label_en: 'Birth date (Gregorian)', required: true },
    { key: 'time', type: 'time', label_zh: '出生时间(北京时)', label_en: 'Birth time (Beijing)', required: true },
    { key: 'gender', type: 'select', label_zh: '性别(排大运顺逆)', label_en: 'Gender', options: [{ v: 'male', zh: '男', en: 'Male' }, { v: 'female', zh: '女', en: 'Female' }], required: true }
  ],
  calc(inp) {
    const dt = vDate(inp.date), tm = vTime(inp.time);
    const jd = dtJd(dt, tm);
    const p = C.pillars(jd);
    const lun = C.lunarOf(C.jdn(jd));
    const gods = { year: tenGod(p.day.gan, p.year.gan), month: tenGod(p.day.gan, p.month.gan), hour: tenGod(p.day.gan, p.hour.gan) };
    const counts = {}; for (const x of WX_ORDER) counts[x] = 0;
    for (const pil of ['year', 'month', 'day', 'hour']) { counts[WX[p[pil].gan]]++; counts[WX[p[pil].zhi]]++; }
    // 大运顺逆:阳年男/阴年女顺排(数到下一节),阴年男/阳年女逆排(数到上一节)
    const yangYear = C.isYangGan(p.year.gan);
    const forward = (yangYear && inp.gender === 'male') || (!yangYear && inp.gender === 'female');
    const mY = p.month.yearUsed;
    let nextT = Infinity, prevT = -Infinity;
    for (const yy of [mY - 1, mY, mY + 1]) for (let k = 0; k < 12; k++) {
      const t = C.termJd(C.JIE_LONS[k], yy);
      if (t > jd && t < nextT) nextT = t;
      if (t <= jd && t > prevT) prevT = t;
    }
    const spanDays = forward ? nextT - jd : jd - prevT;          // < 一节距(约 31 天)
    const startAge = Math.round(spanDays / 3 * 10) / 10;          // 3 日折 1 年
    const monthIdx = C.gzIdx(C.GAN.indexOf(p.month.gan), C.ZHI.indexOf(p.month.zhi));
    const luck = [];
    for (let i = 1; i <= 8; i++) {
      const idx = ((monthIdx + (forward ? i : -i)) % 60 + 60) % 60;
      luck.push({ start_age: Math.round((startAge + (i - 1) * 10) * 10) / 10, gz: C.gz(idx), nayin: nayin(idx) });
    }
    return {
      pillars: { year: p.year.gz, month: p.month.gz, day: p.day.gz, hour: p.hour.gz },
      lunar: `${C.gz(lun.yearGzIdx)}年${lun.leap ? '闰' : ''}${lun.month}月${lun.day}日`,
      day_master: p.day.gan, day_master_wx: WX[p.day.gan], gods,
      wuxing: counts, missing: WX_ORDER.filter(x => counts[x] === 0),
      dominant: WX_ORDER.slice().sort((a, b) => counts[b] - counts[a])[0],
      xunkong: C.xunkong(p.day.idx),
      luck: { forward, direction_zh: forward ? '顺行(数到下一节)' : '逆行(数到上一节)', start_age: startAge, unit_zh: '3日折1年', pillars: luck }
    };
  },
  sources: [
    { title: '《渊海子平》四柱框架与十神体系(传统命理成文规则)', license: 'tradition' },
    { title: '节气/朔由天文历算实时计算(Meeus 太阳理论,±20 分钟)', license: 'original' }
  ],
  lim_zh: ['未作真太阳时(地方经度)校正;出生地在东经 120° 以西时,时柱可能需酌情前调。', '节气时刻精度 ±20 分钟,恰在换节临界出生者月柱/大运可能受影响。', '排盘只是规则推演,吉凶判断属传统理论视角,非科学预测。'],
  lim_en: ['No true-solar-time correction.', 'Term times ±20 min.', 'Traditional rules, not scientific prediction.']
});

// ============ 2. 五行关系分析 ============
W.register({
  id: 'wuxing', tradition: 'chinese', kind: 'analysis', algoVersion: 'wuxing-v1',
  name_zh: '五行关系分析', name_en: 'Five Elements Analysis',
  desc_zh: '输入任意时刻,列出四柱五行分布、缺失/偏旺,以及五行生克制化关系矩阵。',
  desc_en: 'Five-element distribution and sheng/ke matrix for any moment.',
  input: [{ key: 'date', type: 'date', label_zh: '日期(公历)', label_en: 'Date', required: true }, { key: 'time', type: 'time', label_zh: '时间(北京时)', label_en: 'Time', required: true }],
  calc(inp) {
    const jd = dtJd(vDate(inp.date), vTime(inp.time));
    const p = C.pillars(jd);
    const counts = {}; for (const x of WX_ORDER) counts[x] = 0;
    const chars = [];
    for (const pil of ['year', 'month', 'day', 'hour']) for (const c of [p[pil].gan, p[pil].zhi]) { counts[WX[c]]++; chars.push({ char: c, wx: WX[c] }); }
    const relations = {};
    for (const x of WX_ORDER) relations[x] = { sheng: SHENG[x], sheng_by: WX_ORDER.find(y => SHENG[y] === x), ke: KE[x], ke_by: WX_ORDER.find(y => KE[y] === x) };
    return {
      pillars: { year: p.year.gz, month: p.month.gz, day: p.day.gz, hour: p.hour.gz },
      chars, counts,
      missing: WX_ORDER.filter(x => counts[x] === 0),
      dominant: WX_ORDER.slice().sort((a, b) => counts[b] - counts[a]).slice(0, 2),
      relations,
      note: '生=滋养促进,克=约束制衡;此处为字面计数,强弱加权(得令/得地/得势)属流派判断,由解读补充。'
    };
  },
  sources: [{ title: '五行生克:《尚书·洪范》以来的成文传统理论', license: 'tradition' }],
  lim_zh: ['五行统计为字面计数,未做季节旺衰加权。'],
  lim_en: ['Simple count; seasonal weighting is school-specific.']
});

// ============ 3. 易经六爻纳甲(京房八宫) ============
// 京房八宫:每宫自八纯卦起,一世变初爻…五世变五爻,游魂再变四爻,归魂下卦复原
const PALACES = (() => {
  const pure = [['乾', '111', '111'], ['坎', '010', '010'], ['艮', '001', '001'], ['震', '100', '100'], ['巽', '011', '011'], ['离', '101', '101'], ['坤', '000', '000'], ['兑', '110', '110']];
  const map = {};
  const flip = (bits, pos) => bits.slice(0, pos) + (bits[pos] === '1' ? '0' : '1') + bits.slice(pos + 1);
  for (const [name, lo, up] of pure) {
    const cur = [lo, up]; const seq = [];
    seq.push([cur[0] + cur[1], 6, name]);                            // 本宫卦,世 6
    for (let i = 0; i < 5; i++) { cur[Math.floor(i / 3)] = flip(cur[Math.floor(i / 3)], i % 3); seq.push([cur[0] + cur[1], i + 1, name]); }
    cur[1] = flip(cur[1], 0); seq.push([cur[0] + cur[1], 4, name]);  // 游魂:五世后再变四爻(=上卦初位)
    const lower = { 乾: '111', 坎: '010', 艮: '001', 震: '100', 巽: '011', 离: '101', 坤: '000', 兑: '110' }[name];
    seq.push([lower + cur[1], 3, name]);                             // 归魂:下卦复原
    for (const [bits, shi, palace] of seq) map[bits] = { palace, shi };
  }
  return map;
})();
const PAL_WX = { 乾: '金', 兑: '金', 离: '火', 震: '木', 巽: '木', 坎: '水', 艮: '土', 坤: '土' };
const NAJIA_ZHI = { // 六爻地支(自初爻起,按本宫纯卦支序)
  乾: ['子', '寅', '辰', '午', '申', '戌'], 震: ['子', '寅', '辰', '午', '申', '戌'], 坎: ['寅', '辰', '午', '申', '戌', '子'], 艮: ['辰', '午', '申', '戌', '子', '寅'],
  巽: ['丑', '亥', '酉', '未', '巳', '卯'], 离: ['卯', '丑', '亥', '酉', '未', '巳'], 坤: ['未', '巳', '卯', '丑', '亥', '酉'], 兑: ['巳', '卯', '丑', '亥', '酉', '未']
};
const NAJIA_GAN = { 乾: '甲壬', 坤: '乙癸', 艮: '丙', 兑: '丁', 坎: '戊', 离: '己', 震: '庚', 巽: '辛' };
function liuqinOf(meWx, zhiWx) { // 六亲:以卦宫五行为我
  if (meWx === zhiWx) return '兄弟';
  if (SHENG[zhiWx] === meWx) return '父母';
  if (SHENG[meWx] === zhiWx) return '子孙';
  if (KE[meWx] === zhiWx) return '妻财';
  return '官鬼';
}
const LIUSHOU = ['青龙', '朱雀', '勾陈', '腾蛇', '白虎', '玄武'];
const liushouStart = dayGan => ({ 甲: 0, 乙: 0, 丙: 1, 丁: 1, 戊: 2, 己: 3, 庚: 4, 辛: 4, 壬: 5, 癸: 5 })[dayGan];

W.register({
  id: 'liuyao', tradition: 'chinese', kind: 'divination', algoVersion: 'liuyao-v1',
  name_zh: '易经六爻纳甲装卦', name_en: 'Liu Yao (Na Jia)',
  desc_zh: '后端三枚铜钱真实起卦(crypto 随机),按京房八宫定卦宫世应、纳甲干支、六亲六兽,并给出起卦当日干支。',
  desc_en: 'Real three-coin cast with Jing Fang palace assignment, najia stems/branches, six relatives, six beasts.',
  input: [{ key: 'question', type: 'text', label_zh: '所问之事(可选)', label_en: 'Question (optional)', required: false, max: 300 }],
  calc(inp) {
    const c = ICH.cast();                                      // {coins, lines, primary, moving, transformed}
    const lines = c.lines;
    const bits = ICH.bitsOf(lines);
    const info = PALACES[bits];
    if (!info) throw new Error('palace missing ' + bits);
    const hex = ICH.hexJson(ICH.HEXAGRAMS.find(x => x.n === c.primary));
    const zhis = NAJIA_ZHI[info.palace], gans = NAJIA_GAN[info.palace];
    const meWx = PAL_WX[info.palace];
    const now = new Date();
    const jdNow = now.getTime() / 86400000 + 2440587.5;
    const p = C.pillars(jdNow);
    const start = liushouStart(p.day.gan);
    const yao = [];
    for (let i = 0; i < 6; i++) {
      const zhi = zhis[i], gan = i < 3 ? gans[0] : (gans[1] || gans[0]);
      yao.push({
        pos: i + 1, value: lines[i], yang: lines[i] === 7 || lines[i] === 9, moving: lines[i] === 6 || lines[i] === 9,
        ganzhi: gan + zhi, liuqin: liuqinOf(meWx, WX[zhi]), liushou: LIUSHOU[(start + i) % 6],
        shi: info.shi === i + 1, ying: (info.shi + 3 - 1) % 6 + 1 === i + 1
      });
    }
    const tfEntry = c.transformed ? ICH.HEXAGRAMS.find(x => x.n === c.transformed) : null;
    return {
      cast_time_utc: now.toISOString(), day_gz: p.day.gz, month_gz: p.month.gz,
      hexagram: { number: hex.number, name_zh: hex.name_zh, judgement: hex.judgement_zh },
      palace: info.palace, palace_wx: meWx, shi_yao: info.shi,
      transformed_name: tfEntry ? ICH.hexJson(tfEntry).name_zh : null,
      yao, moving_lines: c.moving
    };
  },
  sources: [
    { title: '京房八宫/纳甲/六亲/六兽:西汉京房易学(《京氏易传》传世规则)', license: 'tradition' },
    { title: '起卦:三枚铜钱法,后端 crypto.randomInt', license: 'original' }
  ],
  lim_zh: ['用神取法(按所问事项定用神)流派各异,由解读环节与用户判断;此处只装卦不判吉凶。', '六兽按起卦当日日干排布;动爻变卦已给出,生克冲合分析在解读中。'],
  lim_en: ['No yong-shen selection: school-specific.', 'Chart assembly only; judgment left to interpretation.']
});

// ============ 4. 紫微斗数(命身宫 + 十四主星 + 辅星禄羊陀 + 四化) ============
const ZW_BRANCHES = ['寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥', '子', '丑']; // 命盘支序(寅起)
const GONG_NAMES = ['命宫', '兄弟', '夫妻', '子女', '财帛', '疾厄', '迁移', '仆役', '官禄', '田宅', '福德', '父母'];
function ziweiPos(ju, day) { // 安紫微:商借法(已按水二局/木三局逐日锚点核验)
  const q = Math.ceil(day / ju), r = q * ju - day;
  return (((q - 1) + (r % 2 === 0 ? r : -r)) % 12 + 12) % 12;   // 寅起顺数商-1;借数偶加奇减
}
const ZIWEI_SYS = [['紫微', 0], ['天机', -1], ['太阳', -3], ['武曲', -4], ['天同', -5], ['廉贞', -8]]; // 紫微系(逆)
const TIANFU_SYS = [['天府', 0], ['太阴', 1], ['贪狼', 2], ['巨门', 3], ['天相', 4], ['天梁', 5], ['七杀', 6], ['破军', 10]]; // 天府系(顺)
const SIHUA = { // 生年干四化(禄/权/科/忌)
  甲: ['廉贞', '破军', '武曲', '太阳'], 乙: ['天机', '天梁', '紫微', '太阴'], 丙: ['天同', '天机', '文昌', '廉贞'], 丁: ['太阴', '天同', '天机', '巨门'],
  戊: ['贪狼', '太阴', '右弼', '天机'], 己: ['武曲', '贪狼', '天梁', '文曲'], 庚: ['太阳', '武曲', '太阴', '天同'], 辛: ['巨门', '太阳', '文曲', '文昌'],
  壬: ['天梁', '紫微', '左辅', '武曲'], 癸: ['破军', '巨门', '太阴', '贪狼']
};
const LUCUN = { 甲: '寅', 乙: '卯', 丙: '巳', 丁: '午', 戊: '巳', 己: '午', 庚: '申', 辛: '酉', 壬: '亥', 癸: '子' };

W.register({
  id: 'ziwei', tradition: 'chinese', kind: 'chart', algoVersion: 'ziwei-v1',
  name_zh: '紫微斗数排盘(主星版)', name_en: 'Zi Wei Dou Shu (main stars)',
  desc_zh: '公历生日自动转农历,定命宫身宫五行局,安紫微天府等十四主星与文昌文曲左辅右弼禄存擎羊陀罗、生年四化与大限。',
  desc_en: 'Chart with life/body palaces, five-element bureau, 14 main stars, auxiliaries, four transformations, decade limits.',
  input: [
    { key: 'date', type: 'date', label_zh: '出生日期(公历,自动转农历)', label_en: 'Birth date (auto lunar)', required: true },
    { key: 'time', type: 'time', label_zh: '出生时间(北京时)', label_en: 'Birth time', required: true },
    { key: 'gender', type: 'select', label_zh: '性别(大限顺逆)', label_en: 'Gender', options: [{ v: 'male', zh: '男', en: 'Male' }, { v: 'female', zh: '女', en: 'Female' }], required: true }
  ],
  calc(inp) {
    const jd = dtJd(vDate(inp.date), vTime(inp.time));
    const p = C.pillars(jd);
    const lun = C.lunarOf(C.jdn(jd));
    const hb = C.ZHI.indexOf(p.hour.zhi);                     // 0=子…11=亥
    const lm = lun.month;                                      // 闰月按本月计(披露)
    const mingIdx = ((lm - 1) - hb + 120) % 12;               // 命宫:寅起正月顺数,再逆数生时
    const shenIdx = ((lm - 1) + hb) % 12;                      // 身宫:顺数生时
    const mGan = (C.MH[p.year.gan] + mingIdx) % 10;           // 命宫干:五虎遁
    const mIdx60 = C.gzIdx(mGan, (2 + mingIdx) % 12);         // ZW_BRANCHES[i]=ZHI[(2+i)%12]
    const juName = nayin(mIdx60);
    const ju = JU_SHU[juName.slice(-1)];
    if (!ju) throw new Error('ju missing ' + juName);
    // 安星
    const zw = ziweiPos(ju, lun.day);
    const tf = ((-zw) % 12 + 12) % 12;                         // 天府与紫微对称于寅申轴(ZW 空间 0=寅,镜像即取负)
    const stars = {};
    const put = (name, idx) => { const i = ((idx % 12) + 120) % 12; (stars[i] = stars[i] || []).push(name); };
    for (const [nm, off] of ZIWEI_SYS) put(nm, zw + off);
    for (const [nm, off] of TIANFU_SYS) put(nm, tf + off);
    put('文昌', 8 - hb);                                        // 戌起子时逆数
    put('文曲', 2 + hb);                                        // 辰起子时顺数
    put('左辅', 2 + (lm - 1));                                  // 辰起正月顺数
    put('右弼', 8 - (lm - 1));                                  // 戌起正月逆数
    const lsIdx = ZW_BRANCHES.indexOf(LUCUN[p.year.gan]);
    put('禄存', lsIdx); put('擎羊', lsIdx + 1); put('陀罗', lsIdx - 1);
    // 十二宫自命宫起逆布;大限按阳男阴女顺行/阴男阳女逆行,每限十年,自 ju 岁起
    const yangYear = C.isYangGan(p.year.gan);
    const forward = (yangYear && inp.gender === 'male') || (!yangYear && inp.gender === 'female');
    const palaces = [];
    for (let i = 0; i < 12; i++) {
      const idx = ((mingIdx - i) % 12 + 12) % 12;
      const nth = forward ? i : 11 - i;                         // 逆行时父母宫为第二限
      palaces.push({
        name: GONG_NAMES[i], branch: ZW_BRANCHES[idx], stars: stars[idx] || [],
        is_body: idx === shenIdx, daxian: `${ju + nth * 10}-${ju + nth * 10 + 9}岁`
      });
    }
    const hua = SIHUA[p.year.gan];
    return {
      lunar: `${C.gz(lun.yearGzIdx)}年${lun.leap ? '闰' : ''}${lm}月${lun.day}日`, hour_zhi: p.hour.zhi,
      year_gz: p.year.gz, ming_gong: { branch: ZW_BRANCHES[mingIdx], ganzhi: C.gz(mIdx60) },
      shen_gong: ZW_BRANCHES[shenIdx] + '(' + GONG_NAMES[((mingIdx - shenIdx) % 12 + 12) % 12] + ')',
      wuxing_ju: `${juName}·${ju}局`, ju,
      ziwei_at: ZW_BRANCHES[zw], tianfu_at: ZW_BRANCHES[tf],
      sihua: { lu: hua[0], quan: hua[1], ke: hua[2], ji: hua[3] },
      daxian_direction: forward ? '顺行(命→兄弟→…)' : '逆行(命→父母→…)',
      palaces, gender: inp.gender
    };
  },
  sources: [
    { title: '《紫微斗数全书》安星诀(命身宫/五行局/紫微天府星系/四化/大限)', license: 'tradition' },
    { title: '农历转换:实时天文推算(朔±4 小时;临界日或差一天)', license: 'original' }
  ],
  lim_zh: ['火星/铃星/地空/地劫/天马及杂曜未排(v1 主星版)。', '闰月按本月计(另有按半月拆分流派)。', '大限行进按通行「阳男阴女顺行」口径,个别流派相反,以师承为准。'],
  lim_en: ['Fire/bell/void stars not placed in v1.', 'Leap month counted as base month.', 'Decade direction per common school.']
});

// ============ 5. 奇门遁甲(时家奇门·拆补法·转盘) ============
const QM_JU = { // 节气 → [上元,中元,下元局数, 阳遁1/阴遁0](「烟波钓叟歌」局数表)
  冬至: [1, 7, 4, 1], 小寒: [2, 8, 5, 1], 大寒: [3, 9, 6, 1], 立春: [8, 5, 2, 1], 雨水: [9, 6, 3, 1], 惊蛰: [1, 7, 4, 1],
  春分: [3, 9, 6, 1], 清明: [4, 1, 7, 1], 谷雨: [5, 2, 8, 1], 立夏: [4, 1, 7, 1], 小满: [5, 2, 8, 1], 芒种: [6, 3, 9, 1],
  夏至: [9, 3, 6, 0], 小暑: [8, 2, 5, 0], 大暑: [7, 1, 4, 0], 立秋: [2, 5, 8, 0], 处暑: [1, 4, 7, 0], 白露: [9, 3, 6, 0],
  秋分: [7, 1, 4, 0], 寒露: [6, 9, 3, 0], 霜降: [5, 8, 2, 0], 立冬: [6, 9, 3, 0], 小雪: [5, 8, 2, 0], 大雪: [4, 7, 1, 0]
};
const QM_YI = ['戊', '己', '庚', '辛', '壬', '癸', '丁', '丙', '乙'];          // 六仪+三奇排布序
const XUN_YI = { 0: '戊', 10: '己', 20: '庚', 30: '辛', 40: '壬', 50: '癸' }; // 六甲旬首遁干
const QM_XING = { 1: '蓬', 8: '任', 3: '冲', 4: '辅', 9: '英', 2: '芮', 7: '柱', 6: '心' }; // 宫→九星(禽寄芮)
const QM_MEN = { 1: '休', 8: '生', 3: '伤', 4: '杜', 9: '景', 2: '死', 7: '惊', 6: '开' };  // 宫→八门
const RING = [1, 8, 3, 4, 9, 2, 7, 6];                                      // 转盘环序
const QM_SHEN = ['值符', '腾蛇', '太阴', '六合', '白虎', '玄武', '九地', '九天'];

W.register({
  id: 'qimen', tradition: 'chinese', kind: 'divination', algoVersion: 'qimen-v1',
  name_zh: '奇门遁甲排盘(拆补·转盘)', name_en: 'Qi Men Dun Jia',
  desc_zh: '按问事时刻的节气与日干支符头定三元局数,排地盘三奇六仪,转盘法布九星八门八神,标值符值使落宫。',
  desc_en: 'Hour-based Qi Men chart: term + cycle head decide the bureau; rotating plates for stars, doors, gods.',
  input: [
    { key: 'when', type: 'datetime-local', label_zh: '问事时刻(留空=现在,北京时)', label_en: 'Moment (empty = now)', required: false },
    { key: 'question', type: 'text', label_zh: '所问之事(可选)', label_en: 'Question', required: false, max: 300 }
  ],
  calc(inp) {
    let jd;
    if (inp.when) {
      const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(inp.when));
      if (!m) throw Object.assign(new Error('bad_when'), { code: 400, api: 'invalid_input' });
      jd = A.jdFromDate(+m[1], +m[2], +m[3], +m[4] - 8, +m[5]);
    } else jd = Date.now() / 86400000 + 2440587.5;
    const p = C.pillars(jd);
    const y = A.dateFromJd(jd + TZ).y;
    // 最近已过的节气(24 节气之一,含节与气)
    let termName = null, termT = -1e18;
    for (const yy of [y, y - 1]) for (let k = 0; k < 24; k++) {
      const t = C.termJd(k * 15, yy);
      if (jd >= t && t > termT) { termT = t; termName = C.TERMS[k]; }
    }
    const ju0 = QM_JU[termName];
    if (!ju0) throw new Error('term missing ' + termName);
    const yangDun = ju0[3] === 1;
    // 三元:回溯到最近甲/己日=符头;符头支 子午卯酉→上元,辰戌丑未→中元,寅申巳亥→下元
    const ftIdx = p.day.idx - (p.day.idx % 5);
    const ftZ = C.ZHI.indexOf(C.zhiOf(ftIdx));
    const yuanIdx = [0, 3, 6, 9].includes(ftZ) ? 0 : [1, 5, 7, 11].includes(ftZ) ? 1 : 2;
    const ju = ju0[yuanIdx];
    // 地盘:戊落局数宫,余仪按序阳顺阴逆
    const diPan = {};
    for (let i = 0; i < 9; i++) {
      const gong = yangDun ? ((ju - 1 + i) % 9) + 1 : ((((ju - 1 - i) % 9) + 9) % 9) + 1;
      diPan[gong] = QM_YI[i];
    }
    // 时干(甲遁旬首六仪)落宫 → 值符星/值使门(中五寄坤二)
    const hIdx60 = C.gzIdx(C.GAN.indexOf(p.hour.gan), C.ZHI.indexOf(p.hour.zhi));
    const yi = p.hour.gan === '甲' ? XUN_YI[Math.floor(hIdx60 / 10) * 10] : p.hour.gan;
    const zsGong0 = +Object.keys(diPan).find(g => diPan[g] === yi);
    if (!zsGong0) throw new Error('yi not on board ' + yi);
    const fuHome = zsGong0 === 5 ? 2 : zsGong0;
    const zhiFuStar = QM_XING[fuHome], zhiShiMen = QM_MEN[fuHome];
    // 天盘九星:值符星移到时干仪所在宫(寄坤二),余星随环序
    const r0 = RING.indexOf(fuHome), r1 = RING.indexOf(zsGong0 === 5 ? 2 : zsGong0);
    const tianPanXing = {};
    for (let i = 0; i < 8; i++) tianPanXing[RING[(r1 + i) % 8]] = QM_XING[RING[(r0 + i) % 8]];
    // 值使门落宫:自值使本宫起本旬旬首时辰,阳顺阴逆数到当前时支(九宫数序,落中五寄二)
    const hsIdx = Math.floor(hIdx60 / 10) * 10;                 // 时柱旬首(甲X)
    const ho = (C.ZHI.indexOf(p.hour.zhi) - (hsIdx % 12) + 12) % 12; // 距旬首时辰的步数(0..9)
    let zsLand = yangDun ? ((fuHome - 1 + ho) % 9) + 1 : ((((fuHome - 1 - ho) % 9) + 9) % 9) + 1;
    if (zsLand === 5) zsLand = 2;
    const m0 = RING.indexOf(fuHome), m1 = RING.indexOf(zsLand);
    const menPan = {};
    for (let i = 0; i < 8; i++) menPan[RING[(m1 + i) % 8]] = QM_MEN[RING[(m0 + i) % 8]];
    // 八神:值符神落值符星所在宫,阳遁顺/阴遁逆,按九宫数序(跳中五)
    const NUM8 = [1, 2, 3, 4, 6, 7, 8, 9];
    const s0 = NUM8.indexOf(zsGong0 === 5 ? 2 : zsGong0);
    const shenPan = {};
    for (let i = 0; i < 8; i++) shenPan[NUM8[(((s0 + (yangDun ? i : -i)) % 8) + 8) % 8]] = QM_SHEN[i];
    const board = {};
    for (let g = 1; g <= 9; g++) {
      board[g] = g === 5
        ? { gong: 5, di_yi: diPan[5], star: '禽(寄坤二)', door: '', god: '' }
        : { gong: g, di_yi: diPan[g], star: tianPanXing[g] || '', door: menPan[g] || '', god: shenPan[g] || '' };
    }
    return {
      time_utc: new Date((jd - 2440587.5) * 86400000).toISOString(),
      four_pillars: { year: p.year.gz, month: p.month.gz, day: p.day.gz, hour: p.hour.gz },
      futou: C.gz(ftIdx), term: termName, dun: yangDun ? '阳遁' : '阴遁', ju,
      yuan: ['上元', '中元', '下元'][yuanIdx],
      zhiFu: { star: zhiFuStar, door: zhiShiMen, from_gong: fuHome, star_at: zsGong0 === 5 ? 2 : zsGong0, door_at: zsLand },
      board
    };
  },
  sources: [
    { title: '节气局数表:「烟波钓叟歌」传世口诀(冬至一七四…夏至九三六…)', license: 'tradition' },
    { title: '拆补法定三元(符头甲/己)+转盘法布星门神(中五寄坤二)', license: 'tradition' }
  ],
  lim_zh: ['采用拆补法;置闰派(超神接气)与飞盘法结果会不同。', '刻家奇门未实现。', '八神取白虎/玄武通行版;作勾陈/朱雀的流派结果不同。', '值使门自本旬旬首时辰起数(正统口径);从子时起数的流派会差数宫。'],
  lim_en: ['Cha-bu method; run-insertion and flying-plate schools differ.', 'God names per common set.']
});

// ============ 6. 玄空飞星(下卦) ============
const MOUNTAINS = { // 24 山 → [卦宫, 三元龙(0地1天2人), 阴阳(1阳0阴)]
  壬: [1, 0, 1], 子: [1, 1, 0], 癸: [1, 2, 0], 丑: [8, 0, 0], 艮: [8, 1, 1], 寅: [8, 2, 1],
  甲: [3, 0, 1], 卯: [3, 1, 0], 乙: [3, 2, 0], 辰: [4, 0, 0], 巽: [4, 1, 1], 巳: [4, 2, 1],
  丙: [9, 0, 1], 午: [9, 1, 0], 丁: [9, 2, 0], 未: [2, 0, 0], 坤: [2, 1, 1], 申: [2, 2, 1],
  庚: [7, 0, 1], 酉: [7, 1, 0], 辛: [7, 2, 0], 戌: [6, 0, 0], 乾: [6, 1, 1], 亥: [6, 2, 1]
};
const M24 = Object.keys(MOUNTAINS);
const FLY = [5, 6, 7, 8, 9, 1, 2, 3, 4]; // 飞布轨迹:中→乾→兑→艮→离→坎→坤→震→巽
function flyChart(center, forward) {     // 星数入中,顺/逆飞 → {宫:星}
  const out = {};
  for (let i = 0; i < 9; i++) out[FLY[i]] = ((center - 1 + (forward ? i : -i)) % 9 + 9) % 9 + 1;
  return out;
}
W.register({
  id: 'xuankong', tradition: 'chinese', kind: 'analysis', algoVersion: 'xuankong-v1',
  name_zh: '玄空飞星排盘(下卦)', name_en: 'Xuan Kong Flying Stars',
  desc_zh: '输入建造年份与坐向(24 山),按三元九运起运盘,山星向星入中,依三元龙阴阳顺逆飞布九宫。',
  desc_en: 'Flying-star chart from construction year and axis (24 mountains, lower gauge).',
  input: [
    { key: 'year', type: 'number', label_zh: '建造/入伙年份(公历)', label_en: 'Construction year', required: true, min: 1864, max: 2100 },
    { key: 'sitting', type: 'select', label_zh: '坐山(24 山)', label_en: 'Sitting mountain', options: M24.map(m => ({ v: m, zh: '坐' + m + '向' + M24[(M24.indexOf(m) + 12) % 24], en: m })), required: true }
  ],
  calc(inp) {
    const year = Math.round(+inp.year || 0);
    if (!(year >= 1864 && year <= 2100)) throw Object.assign(new Error('year'), { code: 400, api: 'invalid_input' });
    const mt = MOUNTAINS[inp.sitting];
    if (!mt) throw Object.assign(new Error('sitting'), { code: 400, api: 'invalid_input' });
    const yun = Math.min(9, Math.floor(((year - 1864) % 180) / 20) + 1);
    const y0 = 1864 + Math.floor((year - 1864) / 180) * 180 + (yun - 1) * 20;
    const faceMt = M24[(M24.indexOf(inp.sitting) + 12) % 24];
    const yunPan = flyChart(yun, true);
    const shanStar = yunPan[mt[0]], xiangStar = yunPan[MOUNTAINS[faceMt][0]];
    const shanPan = flyChart(shanStar, mt[2] === 1);            // 坐山阴阳:阳顺阴逆
    const xiangPan = flyChart(xiangStar, MOUNTAINS[faceMt][2] === 1);
    const board = {};
    for (const g of [1, 2, 3, 4, 6, 7, 8, 9]) board[g] = { palace: g, yun: yunPan[g], shan: shanPan[g], xiang: xiangPan[g] };
    return {
      year, yun, yun_years: `${y0}-${y0 + 19}`,
      sitting: inp.sitting, facing: faceMt,
      center: { yun, shan: shanStar, xiang: xiangStar },
      fly: { shan: mt[2] === 1 ? '顺' : '逆', xiang: MOUNTAINS[faceMt][2] === 1 ? '顺' : '逆' },
      mountain_class: ['地元', '天元', '人元'][mt[1]],
      board
    };
  },
  sources: [{ title: '玄空飞星下卦法(沈氏玄空学传世规则;洛书轨迹飞布)', license: 'tradition' }],
  lim_zh: ['仅下卦(正向);兼线替卦未实现。', '元运以 1864 年上元甲子起 20 年一运。', '风水属传统环境学说,非现代科学结论。'],
  lim_en: ['Lower gauge only.', 'Feng shui is traditional theory, not science.']
});

// ============ 7. 历法择日 ============
const JC_MEANING = {
  建: '旺相之日,宜出行上任,忌动土', 除: '除旧布新,宜扫舍求医', 满: '满盈,宜祈福开市,忌服药', 平: '平常,宜修整道路',
  定: '安定,宜订盟纳采', 执: '执守,宜立契捕捉', 破: '冲破,大事不宜', 危: '危险,宜安床,忌登高',
  成: '成就,宜开业嫁娶', 收: '收敛,宜纳财入仓', 开: '开启,宜开业动工,忌安葬', 闭: '闭塞,宜填穴筑堤'
};
W.register({
  id: 'cn-almanac', tradition: 'chinese', kind: 'calendar', algoVersion: 'almanac-v1',
  name_zh: '中国历法择日', name_en: 'Chinese Almanac (Zeri)',
  desc_zh: '任意日期 → 农历、四柱干支、当日节气、月相、建除十二神与民俗通则(全部实时天文推算,无查表)。',
  desc_en: 'Any date to lunar calendar, ganzhi, solar terms, moon phase, Jian-Chu day quality.',
  input: [{ key: 'date', type: 'date', 'label_zh': '日期(公历)', label_en: 'Date', required: true }],
  calc(inp) {
    const dt = vDate(inp.date);
    const n = C.jdn(A.jdFromDate(dt.y, dt.mo, dt.d));
    const p = C.pillars(n - TZ);                              // 北京正午
    const lun = C.lunarOf(n);
    const terms = C.termsOfJdn(n);
    const elong = A.elongation(n - TZ);
    const phase = elong < 22.5 || elong >= 337.5 ? '朔(新月)' : elong < 67.5 ? '蛾眉月' : elong < 112.5 ? '上弦'
      : elong < 157.5 ? '盈凸月' : elong < 202.5 ? '望(满月)' : elong < 247.5 ? '亏凸月' : elong < 292.5 ? '下弦' : '残月';
    const jc = C.jianchu(n);
    return {
      gregorian: `${dt.y}-${String(dt.mo).padStart(2, '0')}-${String(dt.d).padStart(2, '0')}`,
      lunar: `${C.gz(lun.yearGzIdx)}年(属${SHENGXIAO[lun.yearGzIdx % 12]})${lun.leap ? '闰' : ''}${lun.month}月${lun.day}日`,
      ganzhi: { year: p.year.gz, month: p.month.gz, day: p.day.gz },
      terms: terms.map(t => t.name),
      jianchu: jc, jianchu_meaning: JC_MEANING[jc] || '',
      moon_phase: phase, moon_elongation_deg: Math.round(elong * 10) / 10
    };
  },
  sources: [
    { title: '建除十二神:月建起建逐日顺行(《协纪辨方书》成文规则)', license: 'tradition' },
    { title: '农历/节气/月相:实时天文推算(Meeus;GB/T 33661-2017 规则)', license: 'original' }
  ],
  lim_zh: ['十二神宜忌为传统民俗通则,各流派通书差异较大,重要事项以当地通书为准。', '临界交节/交朔日的归属可能因分钟级精度偏一天。'],
  lim_en: ['Day-quality texts are folk conventions.', 'Boundary dates may shift a day.']
});

module.exports = { WX, SHENG, KE, tenGod, nayin, PALACES, liuqinOf, ziweiPos, vDate, vTime, dtJd, MOUNTAINS, flyChart };
