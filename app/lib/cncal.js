'use strict';
// 中国历法引擎:干支四柱 + 24 节气 + 农历(天文推算) + 建除十二神 + 旬空。
// 农历规则(与 GB/T 33661-2017《农历的编算和颁行》一致):
//   朔(北京时间)为月首;含冬至之月为十一月;相邻两个"十一月"之间 13 个朔月则置闰,
//   闰月 = 冬至月之后第一个不含中气的月。
// 节气/朔均由 astro.js 实时天文计算:节气±20 分钟、朔±4 小时;极端临界日可能差一天(如实披露)。
const A = require('./astro.js');

const GAN = '甲乙丙丁戊己庚辛壬癸';
const ZHI = '子丑寅卯辰巳午未申酉戌亥';
const gz = i => GAN[((i % 10) + 10) % 10] + ZHI[((i % 12) + 12) % 12];
const ganOf = i => GAN[((i % 10) + 10) % 10], zhiOf = i => ZHI[((i % 12) + 12) % 12];
const isYangGan = g => GAN.indexOf(g) % 2 === 0;
const gzIdx = (ganI, zhiI) => { for (let i = 0; i < 60; i++) if (i % 10 === ganI && i % 12 === zhiI) return i; return 0; };

const TERMS = ['春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑', '立秋', '处暑', '白露',
  '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至', '小寒', '大寒', '立春', '雨水', '惊蛰']; // 黄经 k×15°
const JIE_LONS = [315, 345, 15, 45, 75, 105, 135, 165, 195, 225, 255, 285]; // 12 节(时间序:立春→小寒)
const JIANCHU = ['建', '除', '满', '平', '定', '执', '破', '危', '成', '收', '开', '闭'];

const TZ = 8 / 24;
const jdn = jd => Math.floor(jd + TZ + 0.5);          // UTC 时刻所在北京日序

// ---------- 节气 ----------
const termCache = new Map();
function termJd(lon, y) { // 黄经 lon° 在公历年 y 的交节时刻(UTC)
  const key = lon + '/' + y;
  if (termCache.has(key)) return termCache.get(key);
  const jan1 = A.jdFromDate(y, 1, 1);
  const t = A.solarTermJd(lon, jan1 + A.norm(lon - A.sunLon(jan1)) / 0.9856);
  termCache.set(key, t); return t;
}
function termsOfJdn(n) { // 该北京日的节气(0/1 个)
  const out = [];
  for (const y of [A.dateFromJd(n - TZ).y, A.dateFromJd(n + 1 - TZ).y])
    for (let k = 0; k < 24; k++) if (jdn(termJd(k * 15, y)) === n) out.push({ name: TERMS[k], lon: k * 15, k, jd: termJd(k * 15, y) });
  return out;
}

// ---------- 四柱 ----------
function dayGzIdx(n) { return ((n + 49) % 60 + 60) % 60; }
function pillars(jdUt) {
  const n = jdn(jdUt);
  const bjHour = ((((jdUt + TZ) % 1) + 1.5) % 1) * 24; // JD 的 .0=正午,补 0.5 得钟点
  const dayIdx = dayGzIdx(n);
  const hourDayIdx = bjHour >= 23 ? dayGzIdx(n + 1) : dayIdx; // 23:00 赵时柱用次日(披露口径)
  const yApprox = A.dateFromJd(jdUt + TZ).y;
  const yearNum = jdUt < termJd(315, yApprox) ? yApprox - 1 : yApprox;      // 立春界
  const yearIdx = ((yearNum - 4) % 60 + 60) % 60;
  let kFound = -1, tFound = -1e18, mY = yApprox;                            // 月柱:时刻最晚且已过的节
  for (let k = 0; k < 12; k++) { const t = termJd(JIE_LONS[k], yApprox); if (jdUt >= t && t > tFound) { kFound = k; tFound = t; } }
  if (kFound < 0) { kFound = 10; mY = yApprox - 1; tFound = termJd(255, mY); } // 1 月小寒前 → 大雪(上年 12 月)
  const mBranch = (2 + kFound) % 12;                                         // 立春→寅
  const mGanIdx = (MH[ganOf(yearIdx)] + (mBranch - 2 + 12) % 12) % 10;       // 五虎遁
  const hBranch = Math.floor(((bjHour + 1) % 24) / 2);                       // 23-1 子 … 21-23 亥
  const hGanIdx = (HS[ganOf(hourDayIdx)] + hBranch) % 10;                    // 五鼠遁
  return {
    year: { gz: gz(yearIdx), gan: ganOf(yearIdx), zhi: zhiOf(yearIdx), idx: yearIdx },
    month: { gz: gz(gzIdx(mGanIdx, mBranch)), gan: ganOf(mGanIdx), zhi: zhiOf(mBranch), branch: mBranch, anchorJd: tFound, yearUsed: mY },
    day: { gz: gz(dayIdx), gan: ganOf(dayIdx), zhi: zhiOf(dayIdx), idx: dayIdx },
    hour: { gz: gz(gzIdx(hGanIdx, hBranch)), gan: ganOf(hGanIdx), zhi: zhiOf(hBranch), branch: hBranch },
    beijingJdn: n, bjHour
  };
}
const MH = { 甲: 2, 己: 2, 乙: 4, 庚: 4, 丙: 6, 辛: 6, 丁: 8, 壬: 8, 戊: 0, 癸: 0 }; // 寅月干起
const HS = { 甲: 0, 己: 0, 乙: 2, 庚: 2, 丙: 4, 辛: 4, 丁: 6, 壬: 6, 戊: 8, 癸: 8 }; // 子时干起

// ---------- 农历(天文推算) ----------
function moonsBetween(fromJdn, toJdn) { // [from,to] 内所有朔(北京日序,升序)
  const arr = [];
  let g = A.newMoonJd(fromJdn - TZ);
  while (jdn(g) < fromJdn) g = A.newMoonJd(g + 20);
  while (jdn(g) <= toJdn) { arr.push(jdn(g)); g = A.newMoonJd(g + 20); }
  return arr;
}
const hasZhongqi = (s, e) => { // [s,e) 北京日内是否含中气(跨年窗口两个年份都要查)
  for (const y of [A.dateFromJd(s - TZ).y, A.dateFromJd(e - TZ).y])
    for (let k = 0; k < 12; k++) { const t = termJd((330 + 30 * k) % 360, y); if (jdn(t) >= s && jdn(t) < e) return true; }
  return false;
};
const dongzhi = y => jdn(termJd(270, y));
function lunarOf(n) {
  const moons = moonsBetween(n - 420, n + 420); // 锚回溯≤13月、下一锚前瞻≤14月
  let i = 0; while (i + 1 < moons.length && moons[i + 1] <= n) i++;
  let a = i; // 回溯含冬至之月(十一月锚)
  for (; a > 0; a--) { const dz = dongzhi(A.dateFromJd(moons[a] - TZ).y); if (dz >= moons[a] && dz < moons[a + 1]) break; }
  let b = a; // 次年十一月锚(break 时锚 = moons[b+1])
  for (; b + 2 < moons.length; b++) { const dz = dongzhi(A.dateFromJd(moons[b + 1] - TZ).y); if (dz >= moons[b + 1] && dz < moons[b + 2]) break; }
  const leapYear = (b + 1 - a) === 13;
  let num = 11, leap = false, seenLeap = false, zhengJdn = null;
  for (let m = a + 1; m <= i; m++) {
    if (leapYear && !seenLeap && !hasZhongqi(moons[m], moons[m + 1])) { leap = true; seenLeap = true; }
    else { leap = false; num = num % 12 + 1; if (num === 1) zhengJdn = moons[m]; }
  }
  // 锚之后的下一个正月(用于冬/腊月的年归属)
  let nextZheng = null, nn = 11, sl = false;
  for (let m = a + 1; m <= a + 5 && m < moons.length; m++) {
    if (leapYear && !sl && !hasZhongqi(moons[m], moons[m + 1])) sl = true;
    else { nn = nn % 12 + 1; if (nn === 1) { nextZheng = moons[m]; break; } }
  }
  // 年号:1-10 月 → 本年正月所在公历年;11/12 月 → 下一正月所在公历年 - 1
  const yIdxYear = zhengJdn ? A.dateFromJd(zhengJdn - TZ).y
    : (nextZheng ? A.dateFromJd(nextZheng - TZ).y - 1 : A.dateFromJd(moons[i] - TZ).y);
  return { month: num, leap, day: n - moons[i] + 1, yearGzIdx: ((yIdxYear - 4) % 60 + 60) % 60, yearNum: yIdxYear, monthJdn: moons[i], zhengJdn: zhengJdn || nextZheng };
}

// ---------- 建除 / 旬空 ----------
function jianchu(n) {
  const p = pillars(n - TZ); // 北京正午
  return JIANCHU[(ZHI.indexOf(p.day.zhi) - p.month.branch + 12) % 12];
}
const xunkong = dayIdx => { const x = Math.floor(dayIdx / 10) * 10; return [zhiOf((x % 12 + 10) % 12), zhiOf((x % 12 + 11) % 12)]; };

module.exports = { GAN, ZHI, gz, ganOf, zhiOf, gzIdx, isYangGan, TERMS, JIE_LONS, JIANCHU, jdn, dayGzIdx, pillars, termJd, termsOfJdn, moonsBetween, lunarOf, dongzhi, jianchu, xunkong, MH, HS };
