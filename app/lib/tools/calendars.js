'use strict';
// 历法转换工具集(文档6 体系E/F/H):玛雅长纪历/历轮 · 埃及民用历 · 伊斯兰表格历 · 波斯贾拉里历 · 阿布贾德字母数值。
// 全部为确定性算术转换,不用 LLM、不用运行期查表服务;向量见 tools/test-mystic.js。
const W = require('../wtool.js');

// ---------- 公历 ↔ JDN(纯外推格里高利,与 astro.jdFromDate 交叉验证) ----------
function jdnOf(y, mo, d) {
  const a = Math.floor((14 - mo) / 12), yy = y + 4800 - a, mm = mo + 12 * a - 3;
  return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
}
function jdnDate(n) { // 反向:用已验证的正向公式(与 astro 交叉)粗估+走步,不做易错的闭式换算
  let y = Math.floor((n - 1721426) / 365.2425) + 1; // 1-1-1 = JDN 1721426
  while (jdnOf(y, 1, 1) > n) y--;
  while (jdnOf(y + 1, 1, 1) <= n) y++;
  const doy = n - jdnOf(y, 1, 1); // 0-based
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const cum = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  let mo = 1;
  while (mo < 12 && cum[mo] + (leap && mo >= 2 ? 1 : 0) <= doy) mo++;
  return { y, mo, d: doy - (cum[mo - 1] + (leap && mo > 2 ? 1 : 0)) + 1 };
}
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const pad = n => String(n).padStart(2, '0');
const isoOf = n => { const g = jdnDate(n); return `${g.y}-${pad(g.mo)}-${pad(g.d)}`; };
function parseDate(s) { // 'YYYY-MM-DD' → {y,mo,d,jdn};非法即抛 400
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) throw Object.assign(new Error('bad_date'), { code: 400, api: 'invalid_input' });
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const chk = new Date(Date.UTC(y, mo - 1, d));
  if (chk.getUTCMonth() !== mo - 1 || chk.getUTCDate() !== d || chk.getUTCFullYear() !== y)
    throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' });
  return { y, mo, d, jdn: jdnOf(y, mo, d) };
}
// 广义中国剩余定理:x ≡ a1 (mod m1), x ≡ a2 (mod m2);无解返回 null
function crt2(a1, m1, a2, m2) {
  const g = gcd(m1, m2);
  if (((a2 - a1) % g + g) % g !== 0) return null;
  const l = m1 / g * m2, s = invMod(m1 / g, m2 / g);
  const t = (((a2 - a1) / g) % (m2 / g) + (m2 / g)) % (m2 / g);
  return ((a1 + m1 * ((t * s) % (m2 / g))) % l + l) % l;
}
function gcd(a, b) { while (b) { [a, b] = [b, a % b]; } return a; }
function invMod(a, m) { // m 与 a 需互素
  let [r0, r1] = [a % m, m], [s0, s1] = [1, 0];
  while (r1) { const q = Math.floor(r0 / r1); [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; }
  return ((s0 % m) + m) % m;
}

// ---------- 玛雅历(GMT 584283) ----------
const MAYA_EPOCH = 584283;          // JDN,= 0.0.0.0.0 = 4 Ajaw 8 Kumk'u
const TZOLKIN_NAMES = ['Imix', "Ik'", "Ak'b'al", "K'an", 'Chikchan', 'Kimi', "Manik'", 'Lamat', 'Muluk', 'Ok', 'Chuwen', "Eb'", "B'en", 'Ix', 'Men', "K'ib'", "Kab'an", "Etz'nab'", 'Kawak', 'Ajaw'];
const TZOLKIN_ZH = ['伊米希(鳄)', '伊克(风)', '阿克巴(夜)', '坎(玉米)', '奇克恰(蛇)', '基米(死)', '马尼克(鹿)', '拉马特(星)', '穆卢克(水)', '奥克(犬)', '丘温(猴)', '埃布(路)', '本(芦)', '伊希(豹)', '门(鹰)', '基布(秃鹫)', '卡班(土)', '埃茨纳卜(燧)', '卡瓦克(雨)', '阿哈乌(主)'];
const HAAB_MONTHS = ["Pop", "Wo'", 'Sip', "Sotz'", 'Sek', 'Xul', "Yaxk'in", 'Mol', "Ch'en", 'Yax', "Sak'", 'Keh', 'Mak', "K'ank'in", 'Muwan', 'Pax', 'Kayab', "Kumk'u", 'Wayeb'];
const HAAB_ZH = ['波普', '沃', '西普', '索茨(蝠)', '塞克', '许尔', '亚希金(新玉米)', '莫尔', '琴', '亚希(绿)', '萨克(白)', '凯赫(鹿)', '马克', "坎金(黄)", '穆万(枭)', '帕希(种植)', '卡亚布(龟)', '库姆库(鹌)', '瓦耶布(无名日)'];
const tzN = d => (((d + 3) % 13) + 13) % 13 + 1;
const tzName = d => (((d + 19) % 20) + 20) % 20;
const haabDoy = d => (((d + 348) % 365) + 365) % 365; // 0..364;Wayeb 为第 19"月"0-4
function mayaOf(jdn) {
  const d = jdn - MAYA_EPOCH;
  const kin = ((d % 20) + 20) % 20, uinal = (Math.floor(d / 20) % 18 + 18) % 18, tun = (Math.floor(d / 360) % 20 + 20) % 20,
    katun = (Math.floor(d / 7200) % 20 + 20) % 20, baktun = Math.floor(d / 144000);
  const hd = haabDoy(d);
  return {
    long_count: `${baktun}.${katun}.${tun}.${uinal}.${kin}`,
    tzolkin: { number: tzN(d), name: TZOLKIN_NAMES[tzName(d)], name_zh: TZOLKIN_ZH[tzName(d)] },
    haab: { day: hd % 20, month: HAAB_MONTHS[Math.floor(hd / 20)], month_zh: HAAB_ZH[Math.floor(hd / 20)], is_wayeb: hd >= 360 }
  };
}
W.register({
  id: 'maya-calendar', tradition: 'maya', kind: 'calendar', algoVersion: 'maya-gmt584283-v1',
  name_zh: '玛雅历(长纪历·卓尔金·哈布)', name_en: 'Maya calendar (Long Count · Tzolk’in · Haab’)',
  desc_zh: '公历日期 → 玛雅长纪历/卓尔金历(260 日)/哈布历(365 日),GMT 584283 相关系数。纪元锚:2012-12-21 = 13.0.0.0.0 = 4 Ajaw 3 K’ank’in。',
  desc_en: 'Gregorian → Long Count, Tzolk’in and Haab’ using the GMT 584283 correlation.',
  input: [{ key: 'date', type: 'date', label_zh: '公历日期', label_en: 'Date', required: true }],
  calc(inp) {
    const { jdn } = parseDate(inp.date);
    const r = mayaOf(jdn);
    return { date: inp.date, weekday_zh: WEEK[(jdn + 1) % 7], jdn, days_since_epoch: jdn - MAYA_EPOCH, ...r,
      note: '长纪历位数采用通行 20 进制(乌纳尔 18 位为传统约定);更上位的皮克顿等高位不展开。卓尔金/哈布译名为学界通行译法。' };
  },
  sources: [
    { title: 'GMT(Goodman-Martínez-Thompson)相关系数 584283,玛雅学通行标准', license: 'public-domain-summary' },
    { title: '卓尔金/哈布月份与日名:经典期玛雅铭文传统转写(标准玛雅学正字法)', license: 'public-domain-summary' }
  ],
  lim_zh: ['相关系数另有少数派主张(584281/584285 等),本工具采用学界最通行的 584283。', '现代乔尔基/尤卡坦守月传统与古典期铭文体系有差异,此处为铭文体系。'],
  lim_en: ['Minority correlations not implemented.', 'Epigraphic system, not modern daykeeping.']
});

// 历轮组合分析(卓尔金×哈布在 18980 日历轮内的匹配)
W.register({
  id: 'maya-calc', tradition: 'maya', kind: 'analysis', algoVersion: 'maya-cr-v1',
  name_zh: '玛雅历轮组合分析', name_en: 'Maya Calendar Round analysis',
  desc_zh: '给定卓尔金(数+日名)与哈布(日+月),用中国剩余定理判定该组合是否出现在 18980 日历轮中,并列出未来出现日期。',
  desc_en: 'Given a Tzolk’in day and a Haab’ day, decide via CRT whether the pair occurs in the 18,980-day Calendar Round and list upcoming dates.',
  input: [
    { key: 'tz_number', type: 'number', label_zh: '卓尔金数(1-13)', label_en: 'Tzolk’in number (1-13)', required: true },
    { key: 'tz_name', type: 'select', label_zh: '卓尔金日名', label_en: 'Tzolk’in name', required: true, options: TZOLKIN_NAMES.map((n, i) => ({ v: n, zh: TZOLKIN_ZH[i], en: n })) },
    { key: 'h_day', type: 'number', label_zh: '哈布日序(0=置席,0-19;Wayeb 0-4)', label_en: 'Haab’ day (0-19)', required: true },
    { key: 'h_month', type: 'select', label_zh: '哈布月', label_en: 'Haab’ month', required: true, options: HAAB_MONTHS.map((n, i) => ({ v: n, zh: HAAB_ZH[i], en: n })) }
  ],
  calc(inp) {
    const n = Math.round(+inp.tz_number), ni = TZOLKIN_NAMES.indexOf(String(inp.tz_name));
    const hd = Math.round(+inp.h_day), mi = HAAB_MONTHS.indexOf(String(inp.h_month));
    if (n < 1 || n > 13 || ni < 0) throw Object.assign(new Error('bad_tz'), { code: 400, api: 'invalid_input' });
    if (isNaN(hd) || hd < 0 || hd > 19 || mi < 0) throw Object.assign(new Error('bad_haab'), { code: 400, api: 'invalid_input' });
    if (mi === 18 && hd > 4) throw Object.assign(new Error('bad_wayeb'), { code: 400, api: 'invalid_input' });
    // d ≡ 约束(以历元 d=0 为参照):数 n → d≡n-4 (mod13);名 i → d≡i-19 (mod20);哈布 → d≡doy-348 (mod365)
    const rTz = crt2(((n - 4) % 13 + 13) % 13, 13, ((ni - 19) % 20 + 20) % 20, 20);
    if (rTz === null) throw Object.assign(new Error('bad_crt'), { code: 400, api: 'invalid_input' }); // 13⊥20 恒有解,兜底
    const rH = ((mi * 20 + hd - 348) % 365 + 365) % 365;
    const r = crt2(rTz, 260, rH, 365);
    if (r === null) return {
      tzolkin: { number: n, name: TZOLKIN_NAMES[ni] }, haab: { day: hd, month: HAAB_MONTHS[mi] },
      occurs: false, why: '该组合在历轮中从不出现:卓尔金与哈布周期(260/365)公因子为 5,只有同余(模 5)的配对才会相遇(18980/94900 种配对可行)——这正是传统历轮配对的数学形式。',
      note: '不出现并非错误,而是历轮结构本身排除的配对。'
    };
    const today = jdnOf(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, new Date().getUTCDate());
    let first = MAYA_EPOCH + r; // 该组合出现的 d(历元起算) → JDN
    first += Math.ceil((today - first) / 18980) * 18980;
    const next3 = [0, 1, 2].map(k => { const j = first + k * 18980; return { date: isoOf(j), jdn: j, ...mayaOf(j).tzolkin, haab: mayaOf(j).haab }; });
    return {
      tzolkin: { number: n, name: TZOLKIN_NAMES[ni], name_zh: TZOLKIN_ZH[ni] },
      haab: { day: hd, month: HAAB_MONTHS[mi], month_zh: HAAB_ZH[mi] },
      occurs: true, calendar_round_days: 18980, cycle_years_approx: 52,
      next_occurrences: next3,
      note: '同一历轮组合每 18980 日(约 52 年)重现一次;日期为公历(GMT 584283)。'
    };
  },
  sources: [
    { title: '历轮= lcm(260,365)=18980 日;配对可行性由中国剩余定理解释', license: 'original' },
    { title: 'GMT 584283 相关系数', license: 'public-domain-summary' }
  ],
  lim_zh: ['结果由整数同余算术精确给出,无近似。', '52 年为约数(18980/365.2425≈51.96 太阳年)。'],
  lim_en: ['Exact integer arithmetic.', '52 solar years is approximate.']
});

// ---------- 埃及民用历 ----------
const EGY_EPOCH = 1448638; // JDN,纳博纳萨尔元年托特月 1 日(儒略前 747-02-26,托勒密《天文学大成》纪元)
const EGY_MONTHS = ['Thoth 托特', 'Phaophi 法奥菲', 'Athyr 阿提尔', 'Choiak 乔亚克', 'Tybi 提比', 'Mechir 梅希尔', 'Phamenoth 法梅诺斯', 'Pharmuthi 法尔穆提', 'Pachons 帕孔斯', 'Payni 帕尼', 'Epiphi 埃皮菲', 'Mesore 梅索雷'];
function egyOf(jdn) {
  const days = jdn - EGY_EPOCH, y = Math.floor(days / 365) + 1, doy = days - (y - 1) * 365; // 0..364
  if (doy >= 360) return { year: y, day: doy - 360 + 1, month_idx: 12, epagomenal: ['I', 'II', 'III', 'IV', 'V'][doy - 360] };
  return { year: y, day: doy % 30 + 1, month_idx: Math.floor(doy / 30) };
}
W.register({
  id: 'egyptian-calendar', tradition: 'egyptian', kind: 'calendar', algoVersion: 'egypt-civil-v1',
  name_zh: '古埃及民用历', name_en: 'Ancient Egyptian civil calendar',
  desc_zh: '公历 → 古埃及民用历(360 日 12 月×30 日 + 5 个闰余日),以纳博纳萨尔纪元(前 747 年托特月 1 日=JDN 1448638,托勒密《天文学大成》所用)起算。',
  desc_en: 'Gregorian → Egyptian civil calendar from the Nabonassar era (epoch JDN 1448638).',
  input: [{ key: 'date', type: 'date', label_zh: '公历日期(1583-2500)', label_en: 'Date', required: true }],
  calc(inp) {
    const { y: gy, jdn } = parseDate(inp.date);
    if (gy < 1583 || gy > 2500) throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' });
    const e = egyOf(jdn);
    const decan = e.epagomenal ? null : Math.floor((e.day - 1) / 10) + 1 + e.month_idx * 3; // 旬星序(每 10 日一旬星,共 36)
    return {
      date: inp.date, egyptian: e.epagomenal
        ? { year_nabonassar: e.year, epagomenal_day: e.epagomenal, label_zh: `闰余日第 ${e.epagomenal} 日`, label_en: `Epagomenal day ${e.epagomenal}` }
        : { year_nabonassar: e.year, month: e.month_idx + 1, month_name: EGY_MONTHS[e.month_idx], day: e.day, label_zh: `托特纪元第 ${e.year} 年 ${EGY_MONTHS[e.month_idx]} ${e.day} 日` },
      decan_index: decan, // 1..36,结构性旬星序号
      note: '民用历每年 365 日、不置闰,与太阳年每年漂移约 1/4 日,约 1460 年(天狼星周期)绕回;公元前 238 年坎诺珀斯敕令曾试图每 4 年加 1 日但未持续。旬星(decan)本工具只给结构序号(每 10 日一位、共 36 位、分属 12 月×3),不给具体旬星神名——各家写本名单出入较大,不虚构。'
    };
  },
  sources: [
    { title: '托勒密《天文学大成》纳博纳萨尔纪元(前 747 年);埃及民用历 365 日结构', license: 'public-domain-summary' },
    { title: 'O. Neugebauer & R. A. Parker, Egyptian Astronomical Texts I(1960)对民用历/旬星结构的整理', license: 'public-domain-summary' }
  ],
  lim_zh: ['晚期埃及另有亚历山大/坎诺珀斯改革历(每 4 年闰 1 日),本工具为古王国以来的"游移年"。', '旬星神名各写本不一致,故只给序号。'],
  lim_en: ['Wandering year only; Alexandrian reform not implemented.', 'Decan names omitted due to textual variance.']
});

// ---------- 伊斯兰表格历 ----------
const HIJRI_EPOCH = 1948440; // JDN,1 Muharram 1 AH(622-07-16 儒略历)
const HIJRI_LEAP = new Set([2, 5, 7, 10, 13, 16, 18, 21, 24, 26, 29]); // 30 年周期内闰年序号
const HIJRI_MONTHS_ZH = ['穆哈兰姆', '赛法尔', '赖比儿·敖外鲁', '赖比儿·阿赫尔', '主马达·敖外鲁', '主马达·阿赫尔', '赖哲卜', '舍尔邦', '莱麦丹', '闪瓦鲁', '都尔喀尔德', '都尔黑哲'];
const HIJRI_MONTHS_EN = ['Muharram', 'Safar', 'Rabi’ al-awwal', 'Rabi’ al-thani', 'Jumada al-awwal', 'Jumada al-thani', 'Rajab', 'Sha’ban', 'Ramadan', 'Shawwal', 'Dhu al-Qi’dah', 'Dhu al-Hijjah'];
function hijriYearLen(y) { return HIJRI_LEAP.has((((y - 1) % 30) + 30) % 30 + 1) ? 355 : 354; }
function toHijri(jdn) {
  const days = jdn - HIJRI_EPOCH;
  const cycles = Math.floor(days / 10631), cyc30 = 30 * cycles;
  let rem = days - cycles * 10631, yIn = 1;
  while (rem >= hijriYearLen(cyc30 + yIn)) { rem -= hijriYearLen(cyc30 + yIn); yIn++; }
  const y = cyc30 + yIn, doy = rem + 1;
  const mLens = [30, 29, 30, 29, 30, 29, 30, 29, 30, 29, 30, hijriYearLen(y) === 355 ? 30 : 29];
  let m = 1, acc = 0;
  while (doy > acc + mLens[m - 1]) { acc += mLens[m - 1]; m++; }
  return { year: y, month: m, day: doy - acc };
}
function hijriToJdn(y, m, d) {
  const cyc30 = 30 * Math.floor((y - 1) / 30);
  let days = Math.floor((y - 1) / 30) * 10631;
  for (let yy = 1; yy <= y - cyc30 - 1; yy++) days += hijriYearLen(cyc30 + yy);
  const mLens = [30, 29, 30, 29, 30, 29, 30, 29, 30, 29, 30, hijriYearLen(y) === 355 ? 30 : 29];
  let acc = 0; for (let mm = 1; mm < m; mm++) acc += mLens[mm - 1];
  return HIJRI_EPOCH + days + acc + d - 1;
}
W.register({
  id: 'hijri-converter', tradition: 'islamic', kind: 'calendar', algoVersion: 'hijri-tabular-v1',
  name_zh: '伊斯兰历转换(表格历)', name_en: 'Hijri converter (tabular)',
  desc_zh: '公历 ↔ 伊斯兰历双向转换,采用 30 年 10631 日的算术表格历(闰年序 2,5,7,10,13,16,18,21,24,26,29)。锚:2024-03-11 = 莱麦丹月 1 日 1445。',
  desc_en: 'Gregorian ↔ Hijri, both directions, arithmetic tabular calendar.',
  input: [
    { key: 'mode', type: 'select', label_zh: '方向', label_en: 'Direction', required: true, options: [
      { v: 'g2h', zh: '公历 → 伊斯兰历', en: 'Gregorian → Hijri' }, { v: 'h2g', zh: '伊斯兰历 → 公历', en: 'Hijri → Gregorian' }] },
    { key: 'date', type: 'date', label_zh: '公历日期(g2h 时必填)', label_en: 'Gregorian date (for g2h)', required: false },
    { key: 'hy', type: 'number', label_zh: '伊斯兰年(h2g 时必填)', label_en: 'Hijri year', required: false },
    { key: 'hm', type: 'number', label_zh: '伊斯兰月(1-12)', label_en: 'Hijri month', required: false },
    { key: 'hd', type: 'number', label_zh: '伊斯兰日(1-30)', label_en: 'Hijri day', required: false }
  ],
  calc(inp) {
    if (inp.mode === 'g2h') {
      const { jdn } = parseDate(inp.date);
      const h = toHijri(jdn);
      return { date: inp.date, hijri: h, hijri_label_zh: `伊斯兰历 ${h.year} 年 ${HIJRI_MONTHS_ZH[h.month - 1]} ${h.day} 日`, month_en: HIJRI_MONTHS_EN[h.month - 1],
        note: '表格(算术)伊斯兰历,用于史学与历算;实际宗教历以新月观测/乌姆库拉历为准,两者常见 ±1-2 日差异。' };
    }
    const y = Math.round(+inp.hy), m = Math.round(+inp.hm), d = Math.round(+inp.hd);
    if (!(y >= 1 && y <= 1600) || !(m >= 1 && m <= 12)) throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' });
    const mLen = [30, 29, 30, 29, 30, 29, 30, 29, 30, 29, 30, hijriYearLen(y) === 355 ? 30 : 29][m - 1];
    if (!(d >= 1 && d <= mLen)) throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' });
    const jdn = hijriToJdn(y, m, d);
    return { hijri: { year: y, month: m, day: d }, date: isoOf(jdn), jdn, month_en: HIJRI_MONTHS_EN[m - 1],
      note: '表格历结果;与见月/乌姆库拉历可能相差 1-2 日。' };
  },
  sources: [
    { title: 'Kuwaiti/表格算法:30 年 10631 日,闰年序号 2,5,7,10,13,16,18,21,24,26,29(伊斯兰历算通行方案)', license: 'public-domain-summary' },
    { title: '历元:1 Muharram 1 AH = JDN 1948440(622-07-16 儒略历)', license: 'public-domain-summary' }
  ],
  lim_zh: ['不是乌姆库拉历或见月定历;宗教节日请以当地权威公告为准。', '向公历转换在 622 年后适用。'],
  lim_en: ['Not Umm al-Qura nor observed crescent.', 'Valid from 622 CE.']
});

// ---------- 波斯贾拉里历(比拉什克 33 年周期) ----------
const JALALI_ANCHOR_JDN = jdnOf(2024, 3, 20), JALALI_ANCHOR_Y = 1403; // 1403-01-01 = 2024-03-20(诺鲁孜,已验证)
const JALALI_LEAP = new Set([1, 5, 9, 13, 17, 22, 26, 30]); // 比拉什克 33 年周期内余数
const jalaliYearLen = y => JALALI_LEAP.has((((y % 33) + 33) % 33)) ? 366 : 365;
const JALALI_MLENS = [31, 31, 31, 31, 31, 31, 30, 30, 30, 30, 30, 29];
function toJalali(jdn) {
  let y = JALALI_ANCHOR_Y, start = JALALI_ANCHOR_JDN;
  if (jdn >= start) { while (jdn >= start + jalaliYearLen(y)) { start += jalaliYearLen(y); y++; } }
  else { do { y--; start -= jalaliYearLen(y); } while (jdn < start); }
  const doy = jdn - start; // 0-based
  let m = 1, acc = 0;
  const last = jalaliYearLen(y) === 366 ? 30 : 29;
  const lens = JALALI_MLENS.slice(0, 11).concat([last]);
  while (doy >= acc + lens[m - 1]) { acc += lens[m - 1]; m++; }
  return { year: y, month: m, day: doy - acc + 1 };
}
function jalaliToJdn(y, m, d) {
  let jdn = JALALI_ANCHOR_JDN; // 从锚起算
  if (y >= JALALI_ANCHOR_Y) { for (let yy = JALALI_ANCHOR_Y; yy < y; yy++) jdn += jalaliYearLen(yy); }
  else { for (let yy = JALALI_ANCHOR_Y - 1; yy >= y; yy--) jdn -= jalaliYearLen(yy); }
  const last = jalaliYearLen(y) === 366 ? 30 : 29;
  const lens = JALALI_MLENS.slice(0, 11).concat([last]);
  let acc = 0; for (let mm = 1; mm < m; mm++) acc += lens[mm - 1];
  return jdn + acc + d - 1;
}
const JALALI_MONTHS_ZH = ['法瓦尔丁', '奥尔迪贝赫什特', '霍尔达德', '提尔', '莫尔达德', '沙赫里瓦尔', '梅赫尔', '阿班', '阿扎尔', '戴', '巴赫曼', '埃斯凡德'];
W.register({
  id: 'jalali-converter', tradition: 'persian', kind: 'calendar', algoVersion: 'jalali-birashk-v1',
  name_zh: '波斯历(贾拉里/太阳历)转换', name_en: 'Jalali (Solar Hijri) converter',
  desc_zh: '公历 ↔ 贾拉里太阳历双向转换,比拉什克 33 年周期(365/366 日,闰年置于周期内余数 1,5,9,13,17,22,26,30)。锚:1403-01-01 = 2024-03-20 诺鲁孜。',
  desc_en: 'Gregorian ↔ Jalali both directions, Birashk 33-year rule.',
  input: [
    { key: 'mode', type: 'select', label_zh: '方向', label_en: 'Direction', required: true, options: [
      { v: 'g2j', zh: '公历 → 波斯历', en: 'Gregorian → Jalali' }, { v: 'j2g', zh: '波斯历 → 公历', en: 'Jalali → Gregorian' }] },
    { key: 'date', type: 'date', label_zh: '公历日期(g2j 时必填)', label_en: 'Gregorian date', required: false },
    { key: 'jy', type: 'number', label_zh: '波斯年(j2g 时必填)', label_en: 'Jalali year', required: false },
    { key: 'jm', type: 'number', label_zh: '波斯月(1-12)', label_en: 'Jalali month', required: false },
    { key: 'jd', type: 'number', label_zh: '波斯日(1-31)', label_en: 'Jalali day', required: false }
  ],
  calc(inp) {
    if (inp.mode === 'g2j') {
      const { y: gy, jdn } = parseDate(inp.date);
      if (gy < 1800 || gy > 2200) throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' });
      const j = toJalali(jdn);
      return { date: inp.date, jalali: j, jalali_label_zh: `波斯历 ${j.year} 年 ${JALALI_MONTHS_ZH[j.month - 1]} ${j.day} 日`, is_leap: jalaliYearLen(j.year) === 366,
        note: '比拉什克算术闰法;伊朗官方历以德黑兰正午前后的春分实测为准,个别年份(尤其 21/22 日交界)可能与算术法差 1 日。' };
    }
    const y = Math.round(+inp.jy), m = Math.round(+inp.jm), d = Math.round(+inp.jd);
    if (!(y >= 1178 && y <= 1498) || !(m >= 1 && m <= 12)) throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' });
    const lens = JALALI_MLENS.slice(0, 11).concat([jalaliYearLen(y) === 366 ? 30 : 29]);
    if (!(d >= 1 && d <= lens[m - 1])) throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' });
    const jdn = jalaliToJdn(y, m, d);
    return { jalali: { year: y, month: m, day: d }, date: isoOf(jdn), jdn, weekday_zh: WEEK[(jdn + 1) % 7] };
  },
  sources: [
    { title: '比拉什克(Birashk)33 年周期闰法,波斯历算通行近似', license: 'public-domain-summary' },
    { title: '锚定:1403-01-01 = 2024-03-20(诺鲁孜,公开历表可核)', license: 'original' }
  ],
  lim_zh: ['与伊朗官方天文历在个别年份相差 1 日(春分时刻贴近德黑兰正午时)。', '中亚各国的波斯历闰法与伊朗略有不同。'],
  lim_en: ['May differ by 1 day from the official astronomical calendar in edge years.', 'Central Asian variants differ.']
});

// ---------- 阿布贾德字母数值 ----------
const ABJAD = { 'ا': 1, 'ب': 2, 'ج': 3, 'د': 4, 'ه': 5, 'و': 6, 'ز': 7, 'ح': 8, 'ط': 9, 'ي': 10, 'ك': 20, 'ل': 30, 'م': 40, 'ن': 50, 'س': 60, 'ع': 70, 'ف': 80, 'ص': 90, 'ق': 100, 'ر': 200, 'ش': 300, 'ت': 400, 'ث': 500, 'خ': 600, 'ذ': 700, 'ض': 800, 'ظ': 900, 'غ': 1000 };
const ABJAD_PERSIAN = { 'پ': 2, 'چ': 3, 'ژ': 7, 'گ': 20 }; // 波斯字母补(按通行对应,如实标注)
W.register({
  id: 'abjad', tradition: 'islamic', kind: 'analysis', algoVersion: 'abjad-v1',
  name_zh: '阿布贾德字母数值(حساب الجمل)', name_en: 'Abjad numerals',
  desc_zh: '输入阿拉伯/波斯词句,按东阿布贾德序列(ا1…غ1000)逐字母求值并求和——编年铭文(chronogram)与波斯-阿拉伯数字命理的基础工具。',
  desc_en: 'Compute the Eastern Abjad value of Arabic/Persian text, letter by letter.',
  input: [{ key: 'text', type: 'text', label_zh: '阿拉伯/波斯文词句', label_en: 'Text', required: true, max: 120 }],
  calc(inp) {
    const text = String(inp.text || '').trim();
    if (!text) throw Object.assign(new Error('empty'), { code: 400, api: 'invalid_input' });
    const letters = [], unknown = [];
    for (const ch of text) {
      if (/[\sً-ْٰ،.,!؟?:ـ]/.test(ch)) continue; // 跳过空格/动符/标点
      if (ABJAD[ch]) letters.push({ ch, v: ABJAD[ch], persian: false });
      else if (ABJAD_PERSIAN[ch]) letters.push({ ch, v: ABJAD_PERSIAN[ch], persian: true });
      else unknown.push(ch);
    }
    if (!letters.length) throw Object.assign(new Error('no_letters'), { code: 400, api: 'invalid_input' });
    return { text, letters, total: letters.reduce((s, l) => s + l.v, 0),
      unknown: unknown.length ? unknown : null,
      note: '东系(波斯-阿拉伯)数值;西系(马格里布)字母序在前半段不同。波斯字母 پ چ ژ گ 为后世补入,按通行对应取值并已在 letters.persian 标注。' };
  },
  sources: [
    { title: '东阿布贾德字母序列(ا=1…غ=1000),古典阿拉伯语文学与编年传统', license: 'public-domain-summary' },
    { title: '波斯补字母对应(پ2 چ3 ژ7 گ20)按通行约定', license: 'tradition' }
  ],
  lim_zh: ['东西两个系统数值不同,本工具为东系。', '数值求和是文字学/编年传统工具,不构成对事件的预测。'],
  lim_en: ['Eastern system only.', 'A philological tool, not prediction.']
});

module.exports = { jdnOf, jdnDate, isoOf, parseDate, crt2, MAYA_EPOCH, TZOLKIN_NAMES, HAAB_MONTHS, mayaOf, egyOf, toHijri, hijriToJdn, hijriYearLen, toJalali, jalaliToJdn, jalaliYearLen, ABJAD, ABJAD_PERSIAN };
