'use strict';
// 印度传统智慧工具集(文档6 体系B):吠陀占星(Jyotisha)本命盘 / 27 宿 Nakshatra / Vimshottari 大运 / Panchanga 五支历 / 印度哲学学习。
// 全部基于 app/lib/astro.js 真实天文历算 + 传统成文规则;LLM 不参与任何位置/日期计算。
const A = require('../astro.js');
const W = require('../wtool.js');

const RASHI = [ // 恒星黄道 12 宫(每 30°)
  { en: 'Mesha', zh: '白羊(梅沙)', lord: 'Mars' }, { en: 'Vrishabha', zh: '金牛(弗丽沙巴)', lord: 'Venus' },
  { en: 'Mithuna', zh: '双子(米图纳)', lord: 'Mercury' }, { en: 'Karka', zh: '巨蟹(卡尔卡)', lord: 'Moon' },
  { en: 'Simha', zh: '狮子(辛哈)', lord: 'Sun' }, { en: 'Kanya', zh: '处女(康尼亚)', lord: 'Mercury' },
  { en: 'Tula', zh: '天秤(图拉)', lord: 'Venus' }, { en: 'Vrischika', zh: '天蝎(弗丽什奇卡)', lord: 'Mars' },
  { en: 'Dhanu', zh: '射手(达努)', lord: 'Jupiter' }, { en: 'Makara', zh: '摩羯(马卡拉)', lord: 'Saturn' },
  { en: 'Kumbha', zh: '宝瓶(贡巴)', lord: 'Saturn' }, { en: 'Meena', zh: '双鱼(米纳)', lord: 'Jupiter' }
];
const NAK = [ // 27 宿(每 13°20')+ 统主星(按 Vimshottari 周期)
  ['Ashwini', 'Ketu'], ['Bharani', 'Venus'], ['Krittika', 'Sun'], ['Rohini', 'Moon'], ['Mrigashira', 'Mars'],
  ['Ardra', 'Rahu'], ['Punarvasu', 'Jupiter'], ['Pushya', 'Saturn'], ['Ashlesha', 'Mercury'],
  ['Magha', 'Ketu'], ['Purva Phalguni', 'Venus'], ['Uttara Phalguni', 'Sun'], ['Hasta', 'Moon'], ['Chitra', 'Mars'],
  ['Swati', 'Rahu'], ['Vishakha', 'Jupiter'], ['Anuradha', 'Saturn'], ['Jyeshtha', 'Mercury'],
  ['Mula', 'Ketu'], ['Purva Ashadha', 'Venus'], ['Uttara Ashadha', 'Sun'], ['Shravana', 'Moon'], ['Dhanishta', 'Mars'],
  ['Shatabhisha', 'Rahu'], ['Purva Bhadrapada', 'Jupiter'], ['Uttara Bhadrapada', 'Saturn'], ['Revati', 'Mercury']
];
const DASHA = [ ['Ketu', 7], ['Venus', 20], ['Sun', 6], ['Moon', 10], ['Mars', 7], ['Rahu', 18], ['Jupiter', 16], ['Saturn', 19], ['Mercury', 17] ]; // 共 120 年(Vimshottari:Ketu7 金星20 太阳6 月亮10 火星7 罗睺18 木星16 土星19 水星17)
const GRAHA = [ // [键, 梵/英, 中文]
  ['sun', 'Surya', '太阳'], ['moon', 'Chandra', '月亮'], ['mercury', 'Budha', '水星'], ['venus', 'Shukra', '金星'],
  ['mars', 'Mangala', '火星'], ['jupiter', 'Guru', '木星'], ['saturn', 'Shani', '土星'], ['rahu', 'Rahu', '罗睺'], ['ketu', 'Ketu', '计都']
];
const TITHI_NAMES = ['Pratipada', 'Dwitiya', 'Tritiya', 'Chaturthi', 'Panchami', 'Shashthi', 'Saptami', 'Ashtami', 'Navami', 'Dashami', 'Ekadashi', 'Dwadashi', 'Trayodashi', 'Chaturdashi'];
const YOGA_NAMES = ['Vishkambha', 'Priti', 'Ayushman', 'Saubhagya', 'Shobhana', 'Atiganda', 'Sukarman', 'Dhriti', 'Shula', 'Ganda', 'Vriddhi', 'Dhruva', 'Vyaghata', 'Harshana', 'Vajra', 'Siddhi', 'Vyatipata', 'Variyana', 'Parigha', 'Shiva', 'Siddha', 'Sadhya', 'Shubha', 'Shukla', 'Brahma', 'Indra', 'Vaidhriti'];
const KARANA_CYCLE = ['Bava', 'Balava', 'Kaulava', 'Taitila', 'Gara', 'Vanija', 'Vishti'];
const VARA = ['Ravivara(日)', 'Somavara(月)', 'Mangalavara(火)', 'Budhavara(水)', 'Guruvara(木)', 'Shukravara(金)', 'Shanivara(土)'];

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
  if (Number.isNaN(lat) || Math.abs(lat) > 78) throw Object.assign(new Error('bad_lat'), { code: 400, api: 'invalid_input' });
  if (Number.isNaN(lon) || Math.abs(lon) > 180) throw Object.assign(new Error('bad_lon'), { code: 400, api: 'invalid_input' });
  if (Number.isNaN(tz) || tz < -12 || tz > 14) throw Object.assign(new Error('bad_tz'), { code: 400, api: 'invalid_input' });
  return { lat, lon, tz };
};
const vTz = inp => {
  const tz = +inp.tz;
  if (Number.isNaN(tz) || tz < -12 || tz > 14) throw Object.assign(new Error('bad_tz'), { code: 400, api: 'invalid_input' });
  return tz;
};
const sid = (tropicalLon, jd) => A.norm(tropicalLon - A.ayanamsaLahiri(jd)); // 恒星黄经(Lahiri)
const nakOf = lonSid => { // {idx, pada, frac, lord, span}
  const width = 360 / 27;
  const idx = Math.floor(lonSid / width) % 27;
  const frac = (lonSid - idx * width) / width;
  return { idx, name: NAK[idx][0], lord: NAK[idx][1], pada: Math.floor(frac * 4) + 1, frac, start: idx * width, end: (idx + 1) * width };
};
const jdToDateStr = jd => { // JD → 'YYYY-MM-DD'
  const d = A.dateFromJd(jd + 0.5); // 取最近日期(整型化)
  return `${d.y}-${String(d.mo).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
};
// 黄经差(b-a 归一到 0..360)
const arc = (b, a) => A.norm(b - a);

// ============ 1. 吠陀占星本命盘(Rasi 整宫制) ============
W.register({
  id: 'vedic-chart', tradition: 'indian', kind: 'chart', algoVersion: 'vedic-v1',
  name_zh: '吠陀占星本命盘(Rasi 盘)', name_en: 'Vedic Birth Chart (Rasi)',
  desc_zh: '出生时间+地点:九曜恒星黄道位置(Lahiri)、整宫十二宫、上升/中天、月亮宿与命盘概要。真实天文推算。',
  desc_en: 'Nine grahas sidereal (Lahiri), whole-sign houses, Asc/MC, Moon nakshatra. Real astronomy.',
  input: [
    { key: 'date', type: 'date', label_zh: '出生日期(公历)', label_en: 'Birth date', required: true },
    { key: 'time', type: 'time', label_zh: '出生时间(当地钟表时)', label_en: 'Birth time (local clock)', required: true },
    { key: 'tz', type: 'number', label_zh: '时区偏移(小时,如印度 5.5)', label_en: 'Timezone offset (hours)', required: true, step: 0.5 },
    { key: 'lat', type: 'number', label_zh: '纬度(北正)', label_en: 'Latitude', required: true, step: 0.01 },
    { key: 'lon', type: 'number', label_zh: '经度(东正)', label_en: 'Longitude', required: true, step: 0.01 }
  ],
  calc(inp) {
    const dt = vDate(inp.date), tm = vTime(inp.time), g = vGeo(inp);
    const jd = A.jdFromDate(dt.y, dt.mo, dt.d, tm.h - g.tz, tm.mi);
    const { asc } = A.ascMc(jd, g.lat, g.lon);
    const ascSid = sid(asc, jd);
    const ascRashi = Math.floor(ascSid / 30);
    const grahas = GRAHA.map(([key, en, zh]) => {
      const lonT = key === 'ketu' ? A.norm(A.meanNode(jd) + 180) : A.eclLon(key, jd);
      const lonSid = sid(lonT, jd);
      const rashi = Math.floor(lonSid / 30);
      let retro = false;
      if (key === 'rahu' || key === 'ketu') retro = true;
      else if (key !== 'sun' && key !== 'moon') {
        const d = A.norm180(sid(A.eclLon(key, jd + 0.5), jd + 0.5) - sid(A.eclLon(key, jd - 0.5), jd - 0.5));
        retro = d < 0;
      }
      return {
        key, name: en, name_zh: zh, lon_sid: Math.round(lonSid * 100) / 100,
        rashi: RASHI[rashi].en, rashi_zh: RASHI[rashi].zh, rashi_lord: RASHI[rashi].lord,
        house: ((rashi - ascRashi) + 12) % 12 + 1, retro
      };
    });
    const moon = grahas.find(x => x.key === 'moon');
    const nk = nakOf(moon.lon_sid);
    return {
      birth_jd: Math.round(jd * 1e5) / 1e5,
      ayanamsa_deg: Math.round(A.ayanamsaLahiri(jd) * 100) / 100,
      ascendant: { lon_sid: Math.round(ascSid * 100) / 100, rashi: RASHI[ascRashi].en, rashi_zh: RASHI[ascRashi].zh },
      house_system: 'whole-sign(整宫制)',
      grahas,
      moon_nakshatra: { name: nk.name, pada: nk.pada, lord: nk.lord },
      note: 'Rasi 盘为 Jyotisha 主盘;Navamsa(D9)等分盘未包含(v1)。'
    };
  },
  sources: [
    { title: 'BPHS(Brihat Parashara Hora Shastra)整宫制与九曜体系(传统成文规则)', license: 'tradition' },
    { title: '星历:Schlyter/Keplerian 要素+Meeus 月亮;Lahiri 岁差线性近似(2020 年 ≈24.13°,官方 Lahiri 24°08′)', license: 'original' }
  ],
  lim_zh: ['行星位置精度:内行星约 ±1°以内、外行星 ±0.5°(低精度解析历表);做精细校对请以瑞士星历表(Swiss Ephemeris)为准。', 'Lahiri 岁差为线性近似(每年漂移 <0.01° 误差)。', 'Rahu/Ketu 用平交点(非真交点)。'],
  lim_en: ['Planet accuracy within ~1°(low-precision analytic theory).', 'Linear Lahiri approximation.', 'Mean node used.']
});

// ============ 2. 27 宿 Nakshatra ============
W.register({
  id: 'nakshatra', tradition: 'indian', kind: 'analysis', algoVersion: 'nakshatra-v1',
  name_zh: '月亮宿(Nakshatra)查询', name_en: 'Moon Nakshatra',
  desc_zh: '任意时刻月亮所在的 27 宿(每宿 13°20′)、四足(Pada)、统主星与该宿全部参数。',
  desc_en: 'Moon\'s nakshatra (27-fold), pada, ruling lord at any moment.',
  input: [
    { key: 'date', type: 'date', label_zh: '日期(公历)', label_en: 'Date', required: true },
    { key: 'time', type: 'time', label_zh: '时间(当地钟表时)', label_en: 'Time (local)', required: true },
    { key: 'tz', type: 'number', label_zh: '时区偏移(小时)', label_en: 'Timezone offset', required: true, step: 0.5 }
  ],
  calc(inp) {
    const dt = vDate(inp.date), tm = vTime(inp.time), tz = vTz(inp);
    const jd = A.jdFromDate(dt.y, dt.mo, dt.d, tm.h - tz, tm.mi);
    const lonSid = sid(A.moonLon(jd), jd);
    const nk = nakOf(lonSid);
    return {
      moment_utc: new Date((jd - 2440587.5) * 86400000).toISOString(),
      moon_lon_sid: Math.round(lonSid * 100) / 100,
      nakshatra: nk.name, index: nk.idx + 1, pada: nk.pada, lord: nk.lord,
      span_deg: [Math.round(nk.start * 100) / 100, Math.round(nk.end * 100) / 100],
      elapsed_pct: Math.round(nk.frac * 1000) / 10,
      next: NAK[(nk.idx + 1) % 27][0]
    };
  },
  sources: [
    { title: '27 宿划分与统主星周期:Vedanga Jyotisha 以来成文传统', license: 'tradition' },
    { title: '月亮位置:Meeus 36 项级数(±10′ 以内)', license: 'original' }
  ],
  lim_zh: ['月亮黄经精度 ±10′;宿交界时刻 ±2 分钟级敏感。'],
  lim_en: ['Moon longitude ±10 arcmin.']
});

// ============ 3. Vimshottari 大运 ============
W.register({
  id: 'vimshottari', tradition: 'indian', kind: 'forecast', algoVersion: 'vimshottari-v1',
  name_zh: 'Vimshottari Dasha 大运', name_en: 'Vimshottari Dasha',
  desc_zh: '按出生月亮宿统主星起 120 年 Vimshottari 周期:九大运(Mahadasha)与首运/当前运的九子运(Antardasha)及起止日期。',
  desc_en: '120-year Vimshottari cycles: mahadashas with dates, plus antardashas of the first and current period.',
  input: [
    { key: 'date', type: 'date', label_zh: '出生日期(公历)', label_en: 'Birth date', required: true },
    { key: 'time', type: 'time', label_zh: '出生时间(当地钟表时)', label_en: 'Birth time', required: true },
    { key: 'tz', type: 'number', label_zh: '时区偏移(小时)', label_en: 'Timezone offset', required: true, step: 0.5 }
  ],
  calc(inp) {
    const dt = vDate(inp.date), tm = vTime(inp.time), tz = vTz(inp);
    const jd = A.jdFromDate(dt.y, dt.mo, dt.d, tm.h - tz, tm.mi);
    const nk = nakOf(sid(A.moonLon(jd), jd));
    const startIdx = DASHA.findIndex(x => x[0] === nk.lord);
    const YR = 365.2425; // 岁差年长度(口径披露)
    // 大运:首段为余额,其后整段
    const mahas = [];
    let cur = jd;
    const firstYears = (1 - nk.frac) * DASHA[startIdx][1];
    for (let i = 0; i < 9; i++) {
      const idx = (startIdx + i) % 9;
      const years = i === 0 ? firstYears : DASHA[idx][1];
      const [from, to] = [cur, cur + years * YR];
      mahas.push({ lord: DASHA[idx][0], from: jdToDateStr(from), to: jdToDateStr(to), years: Math.round(years * 100) / 100, fromJd: from, toJd: to });
      cur = to;
    }
    // 子运(Antardasha):某大运内,自主星起按周期等比分配
    const antarsOf = maha => {
      const idx0 = DASHA.findIndex(x => x[0] === maha.lord);
      const out = [];
      let c = maha.fromJd;
      for (let i = 0; i < 9; i++) {
        const idx = (idx0 + i) % 9;
        const y = DASHA[idx][1] / 120 * maha.years;
        out.push({ lord: DASHA[idx][0], from: jdToDateStr(c), to: jdToDateStr(c + y * YR), years: Math.round(y * 100) / 100 });
        c += y * YR;
      }
      return out;
    };
    const nowJd = Date.now() / 86400000 + 2440587.5;
    const current = mahas.find(m => nowJd >= m.fromJd && nowJd < m.toJd) || mahas[mahas.length - 1];
    return {
      birth_moon_nakshatra: nk.name, start_lord: nk.lord, balance_years_at_birth: Math.round(firstYears * 100) / 100,
      year_length_days: 365.2425,
      mahadashas: mahas.map(m => ({ lord: m.lord, from: m.from, to: m.to, years: m.years })),
      first_antardashas: antarsOf(mahas[0]),
      current_mahadasha: { lord: current.lord, from: current.from, to: current.to },
      current_antardashas: antarsOf(current)
    };
  },
  sources: [
    { title: 'Vimshottari 120 年周期与主星年数(Ketu18/Venus20/Sun6/Moon10/Mars7/Rahu18/Jupiter16/Saturn19/Mercury17):传统成文规则', license: 'tradition' }
  ],
  lim_zh: ['年长取 365.2425 日(公历平均年);另有用 365.25 或恒星年的流派,百年差数日。', '大运判读属传统体系,非科学预测;重大决策不应依赖。'],
  lim_en: ['Year = 365.2425 days; schools differ.', 'Traditional system, not prediction.']
});

// ============ 4. Panchanga 五支历 ============
W.register({
  id: 'panchanga', tradition: 'indian', kind: 'calendar', algoVersion: 'panchanga-v1',
  name_zh: 'Panchanga 五支历', name_en: 'Panchanga',
  desc_zh: '指定日期与地点:Tithi(月相日)、Vara(曜日,按日出)、Nakshatra、Yoga、Karana 五要素 + 日出日落时刻。',
  desc_en: 'Five limbs: tithi, vara (sunrise-based), nakshatra, yoga, karana, plus sunrise/sunset.',
  input: [
    { key: 'date', type: 'date', label_zh: '日期(公历)', label_en: 'Date', required: true },
    { key: 'tz', type: 'number', label_zh: '时区偏移(小时)', label_en: 'Timezone offset', required: true, step: 0.5 },
    { key: 'lat', type: 'number', label_zh: '纬度(北正)', label_en: 'Latitude', required: true, step: 0.01 },
    { key: 'lon', type: 'number', label_zh: '经度(东正)', label_en: 'Longitude', required: true, step: 0.01 }
  ],
  calc(inp) {
    const dt = vDate(inp.date), g = vGeo(inp);
    const jdMid = A.jdFromDate(dt.y, dt.mo, dt.d, -g.tz);    // 当地 00:00(UT)
    const rs = A.sunRiseSet(jdMid, g.lat, g.lon);
    const jdRise = rs && rs.rise !== null ? jdMid + rs.rise / 24 : jdMid + (12 - g.tz) / 24; // 极昼极夜退化为当地正午
    const ay = A.ayanamsaLahiri(jdRise);
    const moonS = sid(A.moonLon(jdRise), jdRise), sunS = sid(A.sunLon(jdRise), jdRise);
    const elong = arc(moonS, sunS);
    const tK = Math.floor(elong / 12), nK = nakOf(moonS);
    const yK = Math.floor(A.norm(sunS + moonS) / (360 / 27));
    const kK = Math.floor(elong / 6);
    const tithiName = tK < 15 ? `${tK === 14 ? 'Purnima' : 'Shukla ' + TITHI_NAMES[tK]}` : `${tK === 29 ? 'Amavasya' : 'Krishna ' + TITHI_NAMES[tK - 15]}`;
    const karana = kK === 0 ? 'Kimstughna' : kK >= 57 ? ['Shakuni', 'Chatushpada', 'Naga'][kK - 57] : KARANA_CYCLE[(kK - 1) % 7];
    // Tithi 与 Nakshatra 结束时刻:黄经差/黄经各自越过下一阈值,窄窗二分(带符号守卫)
    const crossJd = (f, from, maxDays) => {
      let lo = from, hi = from + maxDays, flo = f(lo);
      if (flo * f(hi) > 0) return null;                        // 窗内无跨越(理论不可达;防御)
      for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; flo * f(m) <= 0 ? hi = m : (lo = m, flo = f(m)); }
      return (lo + hi) / 2;
    };
    const nextTithiLon = (tK + 1) * 12;
    const tEnd = crossJd(j => A.norm180(arc(sid(A.moonLon(j), j), sid(A.sunLon(j), j)) - nextTithiLon), jdRise, 1.6);
    const nextNakLon = nK.end;
    const nEnd = crossJd(j => A.norm180(sid(A.moonLon(j), j) - nextNakLon), jdRise, 1.6);
    // 曜日:该民用日的星期数(日出必在同一民用日内,故直接取输入日期)
    const wd = new Date(Date.UTC(dt.y, dt.mo - 1, dt.d)).getUTCDay();
    const fmtH = hUt => { // 传入的是相对当地 00:00 的小时数 → 直接当地钟表时
      const local = (hUt % 24 + 24) % 24;
      const mi = Math.floor((local % 1) * 60);
      return `${String(Math.floor(local)).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
    };
    return {
      date: `${dt.y}-${String(dt.mo).padStart(2, '0')}-${String(dt.d).padStart(2, '0')}`,
      sunrise_local: rs && rs.rise !== null ? fmtH(rs.rise) : null, sunset_local: rs && rs.set !== null ? fmtH(rs.set) : null,
      polar_note: rs && rs.rise === null ? '极昼/极夜或日出日落未解出,历素按当地正午计算' : null,
      tithi: tithiName, tithi_index: tK + 1,
      tithi_ends: tEnd ? jdToDateStr(tEnd) + ' ' + new Date((tEnd - 2440587.5) * 86400000).toISOString().slice(11, 16) + 'UT' : null,
      vara: VARA[wd], nakshatra: `${nK.name}(Pada ${nK.pada},主 ${nK.lord})`,
      nakshatra_ends: nEnd ? jdToDateStr(nEnd) : null,
      yoga: YOGA_NAMES[yK % 27], karana,
      moon_lon_sid: Math.round(moonS * 100) / 100, elongation_deg: Math.round(elong * 100) / 100
    };
  },
  sources: [
    { title: 'Panchanga 五素定义:Tithi(黄经差/12)、Yoga(日月黄经和/13°20′)、Karana(半 Tithi):传统成文规则', license: 'tradition' },
    { title: '日出:民用晨光(-0.833°)牛顿迭代;日月位置 Meeus', license: 'original' }
  ],
  lim_zh: ['日出为几何日出(未计海拔/大气折光的分钟级修正)。', 'Tithi/宿的结束时刻为 UT,精度 ±10 分钟。', 'Vara 以日出为日界;与公历自然日可能不同。'],
  lim_en: ['Geometric sunrise only.', 'End times ±10 min (UT).', 'Vara runs sunrise to sunrise.']
});

// ============ 5. 印度哲学学习(知识型,非占卜) ============
const DARSHANAS = [
  { name: 'Samkhya(数论)', core: 'Purusha(神我)与 Prakriti(自性)二元;二十五谛宇宙论。', texts: '《数论颂》(Ishvara Krishna)' },
  { name: 'Yoga(瑜伽)', core: '八支瑜伽修行次第;心识波动(Chitta-vritti)的止息。', texts: '《瑜伽经》(Patanjali)' },
  { name: 'Nyaya(正理)', core: '逻辑学与认识论:十六句义、五支作法论证。', texts: '《正理经》(Aksapada Gautama)' },
  { name: 'Vaisheshika(胜论)', core: '原子论与范畴学:六句义、极微说。', texts: '《胜论经》(Kanada)' },
  { name: 'Mimamsa(弥曼差)', core: '吠陀祭祀诠释学;声常住论。', texts: '《弥曼差经》(Jaimini)' },
  { name: 'Vedanta(吠檀多)', core: 'Upanishad 的哲学总结;梵我关系诸说(不二论等)。', texts: '《梵经》(Badarayana)及诸释' }
];
W.register({
  id: 'indian-philosophy', tradition: 'indian', kind: 'knowledge', algoVersion: 'darshana-v1',
  name_zh: '印度哲学六派学习', name_en: 'Six Darshanas Study',
  desc_zh: '印度六派正统哲学(Darshana)概览:核心义理、根本经典与学习路径建议。知识学习工具,不做占卜。',
  desc_en: 'Overview of the six orthodox schools: core tenets, root texts, study paths. Educational, not divination.',
  input: [{ key: 'topic', type: 'select', label_zh: '主题', label_en: 'Topic', required: true, options: [{ v: 'overview', zh: '六派总览', en: 'Overview' }, ...DARSHANAS.map(d => ({ v: d.name, zh: d.name, en: d.name }))] }],
  calc(inp) {
    if (inp.topic === 'overview') {
      return {
        topic: 'overview',
        schools: DARSHANAS,
        study_path: ['先读《奥义书》选段建立背景(建议 Chandogya / Katha / Mandukya)', '再按兴趣进入某一派的根本经与其经典注释', '配合 Sanskrit 术语表精读;避免只读二手转述'],
        disclaimer: '本工具只提供学术性概览与学习路径,不提供占卜或命理判断。'
      };
    }
    const d = DARSHANAS.find(x => x.name === inp.topic);
    if (!d) throw Object.assign(new Error('bad_topic'), { code: 400, api: 'invalid_input' });
    return { topic: d.name, core: d.core, root_text: d.texts, study_path: ['先读该派根本经原文选段', '对照至少两种传统注释比较义理', '记录术语梵文原文避免翻译歧义'], disclaimer: '学术概览,非占卜。' };
  },
  sources: [{ title: '六派哲学体系:印度哲学通史通行学术框架(公开领域综述)', license: 'public-domain-summary' }],
  lim_zh: ['概览为高度浓缩的学术通说;各派内部支系(如吠檀多不二/限定不二/二元论)差异未展开。'],
  lim_en: ['Condensed overview; sub-schools not expanded.']
});

module.exports = { RASHI, NAK, DASHA, nakOf, sid, DARSHANAS };
