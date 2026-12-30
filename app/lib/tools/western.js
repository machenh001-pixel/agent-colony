'use strict';
// 西方占星工具集(文档6 体系C):本命盘 / 行运 / 合盘 / 太阳回归 / 月亮回归 / 盘面报告。
// 回归黄道(tropical);星历复用 astro.js(内行星 ±1°,月 ±10′);等宫制(Placidus 未实现,如实披露)。
const A = require('../astro.js');
const W = require('../wtool.js');

const SIGNS = [
  { en: 'Aries', zh: '白羊', lord: 'mars', elem: 'fire', mode: 'cardinal' }, { en: 'Taurus', zh: '金牛', lord: 'venus', elem: 'earth', mode: 'fixed' },
  { en: 'Gemini', zh: '双子', lord: 'mercury', elem: 'air', mode: 'mutable' }, { en: 'Cancer', zh: '巨蟹', lord: 'moon', elem: 'water', mode: 'cardinal' },
  { en: 'Leo', zh: '狮子', lord: 'sun', elem: 'fire', mode: 'fixed' }, { en: 'Virgo', zh: '处女', lord: 'mercury', elem: 'earth', mode: 'mutable' },
  { en: 'Libra', zh: '天秤', lord: 'venus', elem: 'air', mode: 'cardinal' }, { en: 'Scorpio', zh: '天蝎', lord: 'mars', elem: 'water', mode: 'fixed' },
  { en: 'Sagittarius', zh: '射手', lord: 'jupiter', elem: 'fire', mode: 'mutable' }, { en: 'Capricorn', zh: '摩羯', lord: 'saturn', elem: 'earth', mode: 'cardinal' },
  { en: 'Aquarius', zh: '宝瓶', lord: 'saturn', elem: 'air', mode: 'fixed' }, { en: 'Pisces', zh: '双鱼', lord: 'jupiter', elem: 'water', mode: 'mutable' }
];
const BODIES = [['sun', 'Sun', '太阳'], ['moon', 'Moon', '月亮'], ['mercury', 'Mercury', '水星'], ['venus', 'Venus', '金星'], ['mars', 'Mars', '火星'], ['jupiter', 'Jupiter', '木星'], ['saturn', 'Saturn', '土星'], ['uranus', 'Uranus', '天王星'], ['neptune', 'Neptune', '海王星']];
const CLASSIC = ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn']; // 相位计算主体
const ASPECTS = [
  { name: 'conjunction', zh: '合相', angle: 0, orb: 8 }, { name: 'sextile', zh: '六合', angle: 60, orb: 4 },
  { name: 'square', zh: '刑相', angle: 90, orb: 6 }, { name: 'trine', zh: '拱相', angle: 120, orb: 6 },
  { name: 'opposition', zh: '冲相', angle: 180, orb: 8 }
];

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
const vGeo = inp => {
  const lat = +inp.lat, lon = +inp.lon, tz = +inp.tz;
  if (Number.isNaN(lat) || Math.abs(lat) > 78 || Number.isNaN(lon) || Math.abs(lon) > 180 || Number.isNaN(tz) || tz < -12 || tz > 14)
    throw Object.assign(new Error('bad_geo'), { code: 400, api: 'invalid_input' });
  return { lat, lon, tz };
};
const birthJd = inp => {
  const dt = vDate(inp.date), tm = vTime(inp.time), g = vGeo(inp);
  return A.jdFromDate(dt.y, dt.mo, dt.d, tm.h - g.tz, tm.mi);
};
const dms = deg => `${Math.floor(deg)}°${String(Math.floor((deg % 1) * 60)).padStart(2, '0')}′`;
const signOf = lon => SIGNS[Math.floor(A.norm(lon) / 30)];
const lonInSign = lon => A.norm(lon) % 30;

function chartAt(jd, g) { // 某时刻某地:诸星黄经+等宫 + 逆行
  const { asc, mc } = A.ascMc(jd, g.lat, g.lon);
  const ascSign = Math.floor(asc / 30);
  const bodies = BODIES.map(([key, en, zh]) => {
    const lon = A.eclLon(key, jd);
    let retro = false;
    if (key !== 'sun' && key !== 'moon') {
      const d = A.norm180(A.eclLon(key, jd + 0.5) - A.eclLon(key, jd - 0.5));
      retro = d < 0;
    }
    const s = signOf(lon);
    return { key, name: en, name_zh: zh, lon: Math.round(lon * 100) / 100, sign: s.en, sign_zh: s.zh, pos: dms(lonInSign(lon)), house: ((Math.floor(lon / 30) - ascSign) + 12) % 12 + 1, retro };
  });
  return { jd, asc: Math.round(asc * 100) / 100, mc: Math.round(mc * 100) / 100, asc_sign: SIGNS[ascSign].en, asc_sign_zh: SIGNS[ascSign].zh, chart_ruler: SIGNS[ascSign].lord, bodies, house_system: 'equal(等宫制,Asc 起 30°/宫)' };
}
function aspectsOf(list, orbScale) { // 两两相位(经典七政 + 三王)
  const keys = list.bodies.map(b => b.key);
  const out = [];
  for (let i = 0; i < list.bodies.length; i++) for (let j = i + 1; j < list.bodies.length; j++) {
    const a = list.bodies[i], b = list.bodies[j];
    if (!CLASSIC.includes(a.key) && !CLASSIC.includes(b.key)) continue;  // 三王只与七政成相
    const diff = Math.abs(A.norm180(a.lon - b.lon));
    for (const asp of ASPECTS) {
      const orb = asp.orb * orbScale;
      const d = Math.abs(diff - asp.angle);
      if (d <= orb) out.push({ a: a.name, b: b.name, a_zh: a.name_zh, b_zh: b.name_zh, aspect: asp.name, aspect_zh: asp.zh, orb: Math.round(d * 10) / 10 });
    }
  }
  return out;
}
const balanceOf = chart => { // 元素/形态计数
  const elem = { fire: 0, earth: 0, air: 0, water: 0 }, mode = { cardinal: 0, fixed: 0, mutable: 0 };
  for (const b of chart.bodies) { const s = SIGNS[Math.floor(b.lon / 30)]; elem[s.elem]++; mode[s.mode]++; }
  const asc = SIGNS[Math.floor(chart.asc / 30)]; elem[asc.elem]++; mode[asc.mode]++;
  return { elements: elem, modes: mode };
};

// ============ 1. 本命盘 ============
W.register({
  id: 'natal', tradition: 'western', kind: 'chart', algoVersion: 'natal-v1',
  name_zh: '西方本命盘', name_en: 'Natal Chart',
  desc_zh: '出生数据 → 回归黄道九星+上升中天、等宫十二宫、相位表与元素形态平衡。真实天文推算。',
  desc_en: 'Tropical natal chart: bodies, Asc/MC, equal houses, aspects, element/mode balance.',
  input: [
    { key: 'date', type: 'date', label_zh: '出生日期(公历)', label_en: 'Birth date', required: true },
    { key: 'time', type: 'time', label_zh: '出生时间(当地钟表时)', label_en: 'Birth time', required: true },
    { key: 'tz', type: 'number', label_zh: '时区偏移(小时)', label_en: 'Timezone', required: true, step: 0.5 },
    { key: 'lat', type: 'number', label_zh: '纬度', label_en: 'Latitude', required: true, step: 0.01 },
    { key: 'lon', type: 'number', label_zh: '经度(东正)', label_en: 'Longitude', required: true, step: 0.01 }
  ],
  calc(inp) {
    const jd = birthJd(inp), g = vGeo(inp);
    const chart = chartAt(jd, g);
    return {
      birth_utc: new Date((jd - 2440587.5) * 86400000).toISOString(),
      ascendant: { lon: chart.asc, sign: chart.asc_sign, sign_zh: chart.asc_sign_zh, pos: dms(chart.asc % 30) },
      midheaven: { lon: chart.mc, sign: SIGNS[Math.floor(chart.mc / 30)].en, pos: dms(chart.mc % 30) },
      chart_ruler: chart.chart_ruler, house_system: chart.house_system,
      bodies: chart.bodies.map(b => ({ name: b.name_zh, en: b.name, sign: b.sign_zh, sign_en: b.sign, pos: b.pos, house: b.house, retro: b.retro, lon: b.lon })),
      aspects: aspectsOf(chart, 1),
      balance: balanceOf(chart)
    };
  },
  sources: [
    { title: '托勒密《Tetrabiblos》以来的西方占星框架(相位/庙主/元素)', license: 'tradition' },
    { title: '星历:astro.js(Meeus 太阳/月亮 + Schlyter 行星)', license: 'original' }
  ],
  lim_zh: ['等宫制;Placidus/Koch 分宫制未实现。', '行星精度 ±1° 以内(解析历表);上升点对出生时间敏感(4 分钟约 1°)。', '凯龙/南北交点/小行星未包含(交点见吠陀模块)。'],
  lim_en: ['Equal houses only.', 'Body accuracy ~1°.', 'Chiron/nodes excluded.']
});

// ============ 2. 行运 ============
W.register({
  id: 'transit', tradition: 'western', kind: 'forecast', algoVersion: 'transit-v1',
  name_zh: '行运盘', name_en: 'Transits',
  desc_zh: '当前(或指定)天象对本命盘的行运相位(容许度收紧至 2°)与行运星落本命宫位。',
  desc_en: 'Current sky vs natal chart, tight orbs, transiting house placements.',
  input: [
    { key: 'date', type: 'date', label_zh: '出生日期', label_en: 'Birth date', required: true },
    { key: 'time', type: 'time', label_zh: '出生时间', label_en: 'Birth time', required: true },
    { key: 'tz', type: 'number', label_zh: '时区(小时)', label_en: 'Timezone', required: true, step: 0.5 },
    { key: 'lat', type: 'number', label_zh: '纬度', label_en: 'Latitude', required: true, step: 0.01 },
    { key: 'lon', type: 'number', label_zh: '经度', label_en: 'Longitude', required: true, step: 0.01 },
    { key: 'when', type: 'datetime-local', label_zh: '行运时刻(留空=现在,输入按出生地时区)', label_en: 'Transit moment (empty = now)', required: false }
  ],
  calc(inp) {
    const g = vGeo(inp);
    const natal = chartAt(birthJd(inp), g);
    let jdT;
    if (inp.when) {
      const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(inp.when));
      if (!m) throw Object.assign(new Error('bad_when'), { code: 400, api: 'invalid_input' });
      jdT = A.jdFromDate(+m[1], +m[2], +m[3], +m[4] - g.tz, +m[5]);
    } else jdT = Date.now() / 86400000 + 2440587.5;
    const sky = chartAt(jdT, g);
    // 行运星 → 本命星相位(容许度 ×0.3,约 2°)
    const hits = [];
    for (const t of sky.bodies) {
      if (!CLASSIC.includes(t.key)) continue;
      for (const n of natal.bodies) {
        const diff = Math.abs(A.norm180(t.lon - n.lon));
        for (const asp of ASPECTS) {
          const d = Math.abs(diff - asp.angle);
          if (d <= asp.orb * 0.3) hits.push({ transiting: t.name_zh, natal: n.name_zh, aspect: asp.zh, aspect_en: asp.name, orb: Math.round(d * 10) / 10, exact_deg: asp.angle });
        }
      }
    }
    const ascSign = Math.floor(natal.asc / 30);
    const placements = sky.bodies.map(t => ({ transiting: t.name_zh, natal_house: ((Math.floor(t.lon / 30) - ascSign) + 12) % 12 + 1, sign: t.sign_zh, retro: t.retro }));
    return {
      transit_utc: new Date((jdT - 2440587.5) * 86400000).toISOString(),
      natal_asc: { lon: natal.asc, sign_zh: natal.asc_sign_zh },
      hits, placements
    };
  },
  sources: [{ title: '行运技法:传统 transit 规则(相位+宫位)', license: 'tradition' }],
  lim_zh: ['容许度约 2°(紧);行运解读属传统理论,非事件预测。', '未含逆行中点/食相等高阶技法。'],
  lim_en: ['Tight orbs.', 'No eclipses/midpoints.']
});

// ============ 3. 合盘 ============
W.register({
  id: 'synastry', tradition: 'western', kind: 'analysis', algoVersion: 'synastry-v1',
  name_zh: '合盘(Synastry)', name_en: 'Synastry',
  desc_zh: '两张本命盘交叉:A 星与 B 星的相位(容许度 5°),以及 A 星落入 B 盘宫位/反之。',
  desc_en: 'Cross aspects between two charts plus mutual house placements.',
  input: [
    { key: 'date', type: 'date', label_zh: 'A 出生日期', label_en: 'A birth date', required: true },
    { key: 'time', type: 'time', label_zh: 'A 出生时间', label_en: 'A birth time', required: true },
    { key: 'tz', type: 'number', label_zh: 'A 时区', label_en: 'A timezone', required: true, step: 0.5 },
    { key: 'lat', type: 'number', label_zh: 'A 纬度', label_en: 'A latitude', required: true, step: 0.01 },
    { key: 'lon', type: 'number', label_zh: 'A 经度', label_en: 'A longitude', required: true, step: 0.01 },
    { key: 'date2', type: 'date', label_zh: 'B 出生日期', label_en: 'B birth date', required: true },
    { key: 'time2', type: 'time', label_zh: 'B 出生时间', label_en: 'B birth time', required: true },
    { key: 'tz2', type: 'number', label_zh: 'B 时区', label_en: 'B timezone', required: true, step: 0.5 },
    { key: 'lat2', type: 'number', label_zh: 'B 纬度', label_en: 'B latitude', required: true, step: 0.01 },
    { key: 'lon2', type: 'number', label_zh: 'B 经度', label_en: 'B longitude', required: true, step: 0.01 }
  ],
  calc(inp) {
    const ga = vGeo(inp);
    const gb = vGeo({ lat: inp.lat2, lon: inp.lon2, tz: inp.tz2 });
    const A_ = chartAt(birthJd(inp), ga);
    const B_ = chartAt(birthJd({ date: inp.date2, time: inp.time2, tz: inp.tz2, lat: inp.lat2, lon: inp.lon2 }), gb);
    const cross = [];
    for (const a of A_.bodies) {
      if (!CLASSIC.includes(a.key)) continue;
      for (const b of B_.bodies) {
        if (!CLASSIC.includes(b.key)) continue;
        const diff = Math.abs(A.norm180(a.lon - b.lon));
        for (const asp of ASPECTS) {
          const d = Math.abs(diff - asp.angle);
          if (d <= 5) cross.push({ a: a.name_zh, b: b.name_zh, aspect: asp.zh, aspect_en: asp.name, orb: Math.round(d * 10) / 10 });
        }
      }
    }
    const houseOf = (lon, ascSign) => ((Math.floor(lon / 30) - ascSign) + 12) % 12 + 1;
    const ascA = Math.floor(A_.asc / 30), ascB = Math.floor(B_.asc / 30);
    const aInB = A_.bodies.filter(x => CLASSIC.includes(x.key)).map(x => ({ body: x.name_zh, house_in_B: houseOf(x.lon, ascB) }));
    const bInA = B_.bodies.filter(x => CLASSIC.includes(x.key)).map(x => ({ body: x.name_zh, house_in_A: houseOf(x.lon, ascA) }));
    return {
      a_asc: A_.asc_sign_zh, b_asc: B_.asc_sign_zh,
      cross_aspects: cross,
      a_bodies_in_b_houses: aInB, b_bodies_in_a_houses: bInA,
      note: '合盘相位为传统关系占星分析框架;不能据此判断关系成败。'
    };
  },
  sources: [{ title: '合盘技法:占星关系分析传统通则', license: 'tradition' }],
  lim_zh: ['宫位依赖双方上升点,出生时间不准则宫位失真。', '组合盘(Composite)、戴维森盘未实现。', '关系分析不能替代现实沟通与专业咨询。'],
  lim_en: ['House placements need accurate birth times.', 'No composite chart.']
});

// ============ 4. 太阳回归盘 ============
W.register({
  id: 'solar-return', tradition: 'western', kind: 'forecast', algoVersion: 'solarreturn-v1',
  name_zh: '太阳回归盘', name_en: 'Solar Return',
  desc_zh: '太阳回到本命黄经的确切时刻(二分法求根),以该时刻+所在地排盘,作为年度盘。',
  desc_en: 'Chart at the exact moment the Sun returns to its natal longitude, for a chosen location.',
  input: [
    { key: 'date', type: 'date', label_zh: '出生日期', label_en: 'Birth date', required: true },
    { key: 'time', type: 'time', label_zh: '出生时间', label_en: 'Birth time', required: true },
    { key: 'tz', type: 'number', label_zh: '时区', label_en: 'Timezone', required: true, step: 0.5 },
    { key: 'lat', type: 'number', label_zh: '纬度', label_en: 'Latitude', required: true, step: 0.01 },
    { key: 'lon', type: 'number', label_zh: '经度', label_en: 'Longitude', required: true, step: 0.01 },
    { key: 'year', type: 'number', label_zh: '目标年份(生日所在年)', label_en: 'Target year', required: true }
  ],
  calc(inp) {
    const g = vGeo(inp);
    const jdB = birthJd(inp);
    const target = A.norm(A.sunLon(jdB));
    const yr = Math.round(+inp.year || 0);
    if (!(yr >= 1901 && yr <= 2099)) throw Object.assign(new Error('year'), { code: 400, api: 'invalid_input' });
    // 从目标年生日附近 ±200 天内找 sunLon≈target(必有一解)
    let guess = A.jdFromDate(yr, Math.round((jdB % 1 + 0.5) * 24) >= 12 ? 7 : 6, 1); // 常规在生日前后
    const bInfo = A.dateFromJd(jdB);
    guess = A.jdFromDate(yr, bInfo.mo, bInfo.d);
    const f = j => A.norm180(A.sunLon(j) - target);
    let lo = guess - 2, hi = guess + 2, flo = f(lo);
    if (flo * f(hi) > 0) { lo -= 2; hi += 2; }              // 保险扩窗
    if (flo * f(hi) > 0) throw Object.assign(new Error('no_return'), { code: 500, api: 'calc_error' });
    // 先令 lo<hi 有解再二分
    flo = f(lo);
    for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; flo * f(m) <= 0 ? hi = m : (lo = m, flo = f(m)); }
    const jdRet = (lo + hi) / 2;
    const chart = chartAt(jdRet, g);
    return {
      natal_sun_lon: Math.round(target * 100) / 100,
      return_utc: new Date((jdRet - 2440587.5) * 86400000).toISOString(),
      sun_lon_at_return: Math.round(A.sunLon(jdRet) * 100) / 100,
      residual_deg: Math.round(f(jdRet) * 1e6) / 1e6,
      chart: {
        ascendant: chart.asc_sign_zh, asc_lon: chart.asc, mc: chart.mc,
        house_system: chart.house_system,
        bodies: chart.bodies.map(b => ({ name: b.name_zh, sign: b.sign_zh, sign_en: b.sign, pos: b.pos, house: b.house, retro: b.retro }))
      },
      aspects: aspectsOf(chart, 1)
    };
  },
  sources: [{ title: '太阳回归技法:传统年度盘规则', license: 'tradition' }, { title: '求根:太阳黄经二分(60 次迭代,残差<1e-6°)', license: 'original' }],
  lim_zh: ['回归时刻以出生时间准确为前提;时辰差 4 分钟回归时刻约差 4-8 分钟。', '年度盘为传统技法,非事件预测。'],
  lim_en: ['Sensitive to birth-time accuracy.', 'Traditional technique.']
});

// ============ 5. 月亮回归盘 ============
W.register({
  id: 'lunar-return', tradition: 'western', kind: 'forecast', algoVersion: 'lunarreturn-v1',
  name_zh: '月亮回归盘', name_en: 'Lunar Return',
  desc_zh: '月亮回到本命黄经的时刻(27.32 日周期内求根)+ 当地盘面,作为月度盘。',
  desc_en: 'Chart when the Moon returns to its natal longitude (27.32-day cycle).',
  input: [
    { key: 'date', type: 'date', label_zh: '出生日期', label_en: 'Birth date', required: true },
    { key: 'time', type: 'time', label_zh: '出生时间', label_en: 'Birth time', required: true },
    { key: 'tz', type: 'number', label_zh: '时区', label_en: 'Timezone', required: true, step: 0.5 },
    { key: 'lat', type: 'number', label_zh: '纬度', label_en: 'Latitude', required: true, step: 0.01 },
    { key: 'lon', type: 'number', label_zh: '经度', label_en: 'Longitude', required: true, step: 0.01 },
    { key: 'from', type: 'datetime-local', label_zh: '起点时刻(留空=现在,当地时区)', label_en: 'Start moment (empty = now)', required: false }
  ],
  calc(inp) {
    const g = vGeo(inp);
    const jdB = birthJd(inp);
    const target = A.norm(A.moonLon(jdB));
    let from;
    if (inp.from) {
      const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(inp.from));
      if (!m) throw Object.assign(new Error('bad_from'), { code: 400, api: 'invalid_input' });
      from = A.jdFromDate(+m[1], +m[2], +m[3], +m[4] - g.tz, +m[5]);
    } else from = Date.now() / 86400000 + 2440587.5;
    // 根查找:按月亮平均速度 13.176°/日 预算回目标点还需弧度 → ±1 天窄窗二分(避开 ±180° 跳变)
    const f = j => A.norm180(A.moonLon(j) - target);
    const rem = A.norm(target - A.moonLon(from)) || 360;      // 距目标弧度(0→取整圈)
    const guess = from + rem / 13.176;
    let lo = guess - 1, hi = guess + 1;
    if (f(lo) * f(hi) > 0) throw Object.assign(new Error('no_return'), { code: 500, api: 'calc_error' });
    let flo = f(lo);
    for (let k = 0; k < 50; k++) { const m = (lo + hi) / 2; flo * f(m) <= 0 ? hi = m : (lo = m, flo = f(m)); }
    const jdRet = (lo + hi) / 2;
    const chart = chartAt(jdRet, g);
    return {
      natal_moon_lon: Math.round(target * 100) / 100,
      return_utc: new Date((jdRet - 2440587.5) * 86400000).toISOString(),
      moon_lon_at_return: Math.round(A.moonLon(jdRet) * 100) / 100,
      chart: {
        ascendant: chart.asc_sign_zh, asc_lon: chart.asc, mc: chart.mc, house_system: chart.house_system,
        bodies: chart.bodies.map(b => ({ name: b.name_zh, sign: b.sign_zh, pos: b.pos, house: b.house, retro: b.retro }))
      },
      aspects: aspectsOf(chart, 1)
    };
  },
  sources: [{ title: '月亮回归技法:传统月度盘规则', license: 'tradition' }],
  lim_zh: ['月亮每 27.32 日回归一次;跨月多次回归,本工具给起点后的第一次。', '出生时间不准则回归时刻失真。'],
  lim_en: ['First return after start point.', 'Needs accurate birth time.']
});

// ============ 6. 盘面报告(结构化解读底稿,供 AI 扩写) ============
W.register({
  id: 'astro-report', tradition: 'western', kind: 'analysis', algoVersion: 'astroreport-v1',
  name_zh: '占星盘面报告', name_en: 'Chart Report',
  desc_zh: '把本命盘压缩成结构化底稿:元素/形态侧重、命主星、突出相位(容许度最小优先)、逆行星。给解读用,不判吉凶。',
  desc_en: 'Structured digest of a natal chart for interpretation: balances, ruler, tightest aspects, retrogrades.',
  input: [
    { key: 'date', type: 'date', label_zh: '出生日期', label_en: 'Birth date', required: true },
    { key: 'time', type: 'time', label_zh: '出生时间', label_en: 'Birth time', required: true },
    { key: 'tz', type: 'number', label_zh: '时区', label_en: 'Timezone', required: true, step: 0.5 },
    { key: 'lat', type: 'number', label_zh: '纬度', label_en: 'Latitude', required: true, step: 0.01 },
    { key: 'lon', type: 'number', label_zh: '经度', label_en: 'Longitude', required: true, step: 0.01 }
  ],
  calc(inp) {
    const g = vGeo(inp);
    const chart = chartAt(birthJd(inp), g);
    const bal = balanceOf(chart);
    const asp = aspectsOf(chart, 1).sort((a, b) => a.orb - b.orb);
    const elemRank = Object.entries(bal.elements).sort((a, b) => b[1] - a[1]);
    const modeRank = Object.entries(bal.modes).sort((a, b) => b[1] - a[1]);
    return {
      asc: chart.asc_sign_zh, chart_ruler: chart.chart_ruler,
      element_emphasis: elemRank.slice(0, 2).map(([k, v]) => `${k}:${v}`),
      element_lacking: elemRank.slice(-1).map(([k, v]) => `${k}:${v}`),
      mode_emphasis: modeRank.slice(0, 1).map(([k, v]) => `${k}:${v}`),
      retrogrades: chart.bodies.filter(b => b.retro).map(b => b.name_zh),
      tightest_aspects: asp.slice(0, 8),
      aspect_count: asp.length,
      disclaimer: '结构化底稿仅为传统占星框架的客观排布,吉凶判断属解读层,不构成对现实事件的预测。'
    };
  },
  sources: [{ title: '传统占星解读框架通则', license: 'tradition' }],
  lim_zh: ['报告为排布摘要,不含心理或事件论断;论断由 AI 解读环节生成并须遵守不确定性披露。'],
  lim_en: ['Layout digest only; interpretation is separate.']
});

module.exports = { SIGNS, ASPECTS, chartAt, aspectsOf, balanceOf, vGeo, birthJd };
