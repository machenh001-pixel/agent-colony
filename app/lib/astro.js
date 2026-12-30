'use strict';
// 天文历算引擎(真实算法,零依赖)——八字/紫微/奇门/印度占星/西占/历法工具的公共底座。
// 精度与来源:
//  - 太阳: Meeus《Astronomical Algorithms》低精度理论(±0.01°)
//  - 月亮: Meeus ch.47 截断级数(前 18 项,±0.1° 量级)
//  - 行星: P. Schlyter 公开轨道根数 + 木土摄动(外行星 ±2', 内行星最差 ±1°)
//  - 岁差/黄赤交角: IAU 近似式; Lahiri 真恒星岁差用线性近似(±0.01°/百年内)
// 时间基准: 输入输出一律 UTC(民用),忽略 ΔT(2026 年 ≈69s→太阳 0.001°),页面上如实披露。
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const norm = a => ((a % 360) + 360) % 360;
const norm180 = a => { a = norm(a); return a > 180 ? a - 360 : a; };
const sin = d => Math.sin(d * D2R), cos = d => Math.cos(d * D2R), tan = d => Math.tan(d * D2R);
const asin = x => Math.asin(x) * R2D, atan2 = (y, x) => Math.atan2(y, x) * R2D;

// ---------- 儒略日 ----------
function jdFromDate(y, mo, d, h = 0, mi = 0, s = 0) {
  if (mo <= 2) { y -= 1; mo += 12; }
  const A = Math.floor(y / 100), B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (mo + 1)) + d + B - 1524.5
    + (h + mi / 60 + s / 3600) / 24;
}
function dateFromJd(jd) {
  const z = Math.floor(jd + 0.5), f = jd + 0.5 - z;
  let a = z;
  if (z >= 2299161) { const alpha = Math.floor((z - 1867216.25) / 36524.25); a = z + 1 + alpha - Math.floor(alpha / 4); }
  const b = a + 1524, c = Math.floor((b - 122.1) / 365.25), dd = Math.floor(365.25 * c), e = Math.floor((b - dd) / 30.6001);
  const day = b - dd - Math.floor(30.6001 * e) + f;
  const month = e < 14 ? e - 1 : e - 13;
  const year = month > 2 ? c - 4716 : c - 4715;
  const di = Math.floor(day), hf = (day - di) * 24;
  return { y: year, mo: month, d: di, h: Math.floor(hf), mi: Math.floor((hf * 60) % 60), s: Math.round((hf * 3600) % 60) };
}
// 当地民用日期 → 该日正午 UTC 的 JD(北京时间 = UTC+8)
const jdBeijingNoon = (y, mo, d) => jdFromDate(y, mo, d, 4); // +8h 的 12:00

// ---------- 太阳(视黄经, Meeus 低精度) ----------
function sunLon(jd) {
  const T = (jd - 2451545.0) / 36525;
  const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
  const C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * sin(M)
    + (0.019993 - 0.000101 * T) * sin(2 * M) + 0.000289 * sin(3 * M);
  const om = 125.04 - 1934.136 * T;
  return norm(L0 + C - 0.00569 - 0.00478 * sin(om));
}
function sunDist(jd) { // AU(Schlyter 式)
  const d = jd - 2451543.5, g = norm(356.047 + 0.9856002585 * d);
  return 1.00014 - 0.01671 * cos(g) - 0.00014 * cos(2 * g);
}
function obliquity(jd) {
  const T = (jd - 2451545.0) / 36525;
  return 23.43929111 - 0.0130042 * T - 1.64e-7 * T * T + 5.04e-7 * T * T * T;
}

// ---------- 月亮(Meeus ch.47 截断级数) ----------
const ML = [ // [系数(1e-6 度), D, M, M', F, 是否×E]
  [6288774, 0, 0, 1, 0, 0], [1274027, 2, 0, -1, 0, 0], [658314, 2, 0, 0, 0, 0], [213618, 0, 0, 2, 0, 0],
  [-185116, 0, 1, 0, 0, 1], [-114332, 0, 0, 0, 2, 0], [58793, 2, 0, -2, 0, 0], [57066, 2, -1, -1, 0, 1],
  [53322, 2, 0, 1, 0, 0], [45758, 2, -1, 0, 0, 1], [-40923, 0, 1, -1, 0, 1], [-34720, 1, 0, 0, 0, 0],
  [-30383, 0, 1, 1, 0, 1], [15327, 2, 0, 0, -2, 0], [-12528, 0, 0, 1, 2, 0], [10980, 0, 0, 1, -2, 0],
  [10675, 4, 0, -1, 0, 0], [10034, 0, 0, 3, 0, 0], [8548, 4, 0, -2, 0, 0], [-7888, 2, 1, -1, 0, 1],
  [-6766, 2, 1, 0, 0, 1], [-5163, 1, 0, -1, 0, 1], [4987, 1, 1, 0, 0, 1], [4036, 2, -1, 1, 0, 1],
  [3994, 2, 0, 2, 0, 0], [3861, 4, 0, 0, 0, 0], [3665, 2, 0, -3, 0, 0], [-2689, 0, 1, -2, 0, 1],
  [-2602, 2, 0, -1, 2, 0], [2390, 2, -1, -2, 0, 1], [-2348, 1, 0, 2, 0, 0], [2236, 2, -2, 0, 0, 1],
  [-2120, 0, 1, 2, 0, 1], [-2069, 0, 2, 0, 0, 1], [2048, 2, -2, -1, 0, 1], [-1773, 2, 0, 1, -2, 0]
];
function moonArg(jd) {
  const T = (jd - 2451545.0) / 36525;
  return {
    Lp: norm(218.3164477 + 481267.88123421 * T - 0.0015786 * T * T + T * T * T / 538841 - T * T * T * T / 65194000),
    D: norm(297.8501921 + 445267.1114034 * T - 0.0018819 * T * T + T * T * T / 545868 - T * T * T * T / 113065000),
    M: norm(357.5291092 + 35999.0502909 * T - 0.0001536 * T * T + T * T * T / 24490000),
    Mp: norm(134.9633964 + 477198.8675055 * T + 0.0087414 * T * T + T * T * T / 69699 - T * T * T * T / 14712000),
    F: norm(93.272095 + 483202.0175233 * T - 0.0036539 * T * T - T * T * T / 3526000 + T * T * T * T / 863310000),
    E: 1 - 0.002516 * T - 0.0000074 * T * T
  };
}
function moonLon(jd) {
  const a = moonArg(jd);
  let s = 0;
  for (const [c, D, M, Mp, F, e] of ML) s += c * Math.pow(a.E, e) * sin(a.D * D + a.M * M + a.Mp * Mp + a.F * F);
  return norm(a.Lp + s / 1e6);
}

// ---------- 行星(Schlyter 轨道根数) ----------
const PL = {
  mercury: { N: [48.3313, 3.24587e-5], i: [7.0047, 5.00e-8], w: [29.1241, 1.01444e-5], a: 0.387098, e: [0.205635, 5.59e-10], M: [168.6562, 4.0923344368] },
  venus: { N: [76.6799, 2.4659e-5], i: [3.3946, 2.75e-8], w: [54.8910, 1.38374e-5], a: 0.723330, e: [0.006773, -1.302e-9], M: [48.0052, 1.6021302244] },
  mars: { N: [49.5574, 2.11081e-5], i: [1.8497, -1.78e-8], w: [286.5016, 2.92961e-5], a: 1.523688, e: [0.093405, 2.516e-9], M: [18.6021, 0.5240207766] },
  jupiter: { N: [100.4542, 2.76854e-5], i: [1.3030, -1.557e-7], w: [273.8777, 1.64505e-5], a: 5.20256, e: [0.048498, 4.469e-9], M: [19.8950, 0.0830853001] },
  saturn: { N: [113.6634, 2.3898e-5], i: [2.4886, -1.081e-7], w: [339.3939, 2.97661e-5], a: 9.55475, e: [0.055546, -9.499e-9], M: [316.9670, 0.0334442282] },
  uranus: { N: [74.0005, 1.3978e-5], i: [0.7733, 1.9e-8], w: [96.6612, 3.0565e-5], a: 19.18171, e: [0.047318, 7.45e-9], M: [142.5905, 0.011725806] },
  neptune: { N: [131.7806, 3.0173e-5], i: [1.7700, -2.55e-7], w: [272.8461, -6.027e-6], a: 30.05826, e: [0.008606, 2.15e-9], M: [260.2471, 0.005995147] }
};
function keplerE(M, e) { // M 度, e 偏心率 → 偏近点角(度)
  let E = M + e * R2D * sin(M) * (1 + e * cos(M));
  for (let k = 0; k < 8; k++) {
    const dE = (E - e * R2D * sin(E) - M) / (1 - e * cos(E));
    E -= dE; if (Math.abs(dE) < 1e-8) break;
  }
  return E;
}
function planetLonLat(name, jd) { // 地心黄经/黄纬
  const p = PL[name], d = jd - 2451543.5;
  const N = norm(p.N[0] + p.N[1] * d), i = p.i[0] + p.i[1] * d, w = norm(p.w[0] + p.w[1] * d);
  const a = p.a, e = p.e[0] + p.e[1] * d, M = norm(p.M[0] + p.M[1] * d);
  const E = keplerE(M, e);
  const xv = a * (cos(E) - e), yv = a * Math.sqrt(1 - e * e) * sin(E);
  const v = atan2(yv, xv), r = Math.sqrt(xv * xv + yv * yv);
  const vw = v + w;
  const xh0 = r * (cos(N) * cos(vw) - sin(N) * sin(vw) * cos(i));
  const yh0 = r * (sin(N) * cos(vw) + cos(N) * sin(vw) * cos(i));
  let lonH = atan2(yh0, xh0);
  // 木土互相摄动(Schlyter)
  if (name === 'jupiter' || name === 'saturn') {
    const jp = PL.jupiter, sp = PL.saturn;
    const Mj = norm(jp.M[0] + jp.M[1] * d), Ms = norm(sp.M[0] + sp.M[1] * d);
    const p5 = name === 'jupiter'
      ? -0.332 * sin(2 * Mj - 5 * Ms - 67.6) - 0.056 * sin(2 * Mj - 2 * Ms + 21) + 0.042 * sin(3 * Mj - 5 * Ms + 21)
        - 0.036 * sin(Mj - 2 * Ms) + 0.022 * cos(Mj - Ms) + 0.023 * sin(2 * Mj - 3 * Ms + 52) - 0.016 * sin(Mj - 5 * Ms - 69)
      : 0.812 * sin(2 * Mj - 5 * Ms - 67.6) - 0.229 * cos(2 * Mj - 4 * Ms - 2) + 0.119 * sin(Mj - 2 * Ms - 3)
        + 0.046 * sin(2 * Mj - 6 * Ms - 69) + 0.014 * sin(Mj - 3 * Ms + 32);
    lonH = norm(lonH + p5);
  }
  const xh = r * cos(lonH), yh = r * sin(lonH), zh = r * sin(vw) * sin(i);
  const sl = sunLon(jd), sr = sunDist(jd);
  const xg = xh + sr * cos(sl), yg = yh + sr * sin(sl);
  return { lon: norm(atan2(yg, xg)), lat: atan2(zh, Math.sqrt(xg * xg + yg * yg)) };
}
const PLANETS = ['sun', 'moon', 'mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'rahu'];
function eclLon(name, jd) {
  if (name === 'sun') return sunLon(jd);
  if (name === 'moon') return moonLon(jd);
  if (name === 'rahu') return meanNode(jd); // 罗睺=平黄白交点(逆行),计都=+180°
  return planetLonLat(name, jd).lon;
}
function meanNode(jd) { // 平交点黄经(每 Draconic 月西移)
  const T = (jd - 2451545.0) / 36525;
  return norm(125.0445479 - 1934.1362891 * T + 0.0020754 * T * T + T * T * T / 467441 - T * T * T * T / 60616000);
}

// ---------- 恒星时 / 上升点 / 中天 ----------
function gmst(jd) { // 格林尼治平恒星时(度)
  const T = (jd - 2451545.0) / 36525;
  return norm(280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T * T - T * T * T / 38710000);
}
function ascMc(jd, latDeg, lonEastDeg) { // 黄道上升点(Asc)与中天(MC)黄经
  const th = norm(gmst(jd) + lonEastDeg); // LST(RAMC)
  const eps = obliquity(jd);
  const mc = norm(atan2(sin(th), cos(th) * cos(eps)));
  let asc = norm(atan2(-cos(th), sin(th) * cos(eps) + tan(latDeg) * sin(eps)));
  if (norm180(asc - mc) < 0) asc = norm(asc + 180); // 上升点必在中天东侧(逆时针 0~180)
  return { asc, mc, lst: th };
}
// 自检用:黄经点的地平纬度(asc 应恒为 0)
function altitudeOf(eclLongitude, jd, latDeg, lonEastDeg) {
  const eps = obliquity(jd), l = eclLongitude;
  const ra = norm(atan2(sin(l) * cos(eps), cos(l)));
  const dec = asin(sin(l) * sin(eps));
  const H = norm(norm(gmst(jd) + lonEastDeg) - ra);
  return asin(sin(latDeg) * sin(dec) + cos(latDeg) * cos(dec) * cos(H));
}

// ---------- 恒星岁差(Lahiri 线性近似) ----------
function ayanamsaLahiri(jd) {
  const yr = 2000 + (jd - 2451545.0) / 365.25;
  return 23.853 + (yr - 2000) * 50.29 / 3600;
}

// ---------- 求根:节气(太阳黄经=k×15°)与朔(日月黄经差=0) ----------
function solarTermJd(targetLon, jdGuess) { // targetLon∈[0,360),返回该次交节时刻
  let lo = jdGuess - 20, hi = jdGuess + 20;
  const f = j => norm180(sunLon(j) - targetLon);
  let flo = f(lo);
  while (flo * f(hi) > 0 && hi < jdGuess + 400) { hi += 40; } // 保险扩展
  for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; (flo * f(mid) <= 0) ? hi = mid : (lo = mid, flo = f(mid)); }
  return (lo + hi) / 2;
}
function newMoonJd(jdGuess) { // 朔:按平均速度 12.19°/日 定位,±4 天窄窗二分(必要时扩到 ±7,仍不含满月)
  const e0 = norm(moonLon(jdGuess) - sunLon(jdGuess));
  const dt = (360 - e0) / 12.19;
  const f = j => norm180(moonLon(j) - sunLon(j));
  let w = 4;
  while (w <= 7) {
    let lo = jdGuess + dt - w, hi = jdGuess + dt + w;
    if (f(lo) * f(hi) <= 0) {
      let flo = f(lo);
      for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; (flo * f(mid) <= 0) ? hi = mid : (lo = mid, flo = f(mid)); }
      return (lo + hi) / 2;
    }
    w += 3;
  }
  return jdGuess + dt; // 理论不可达(兜底)
}
function elongation(jd) { return norm(moonLon(jd) - sunLon(jd)); } // 0=朔 90=上弦 180=望

// ---------- 日出日落(民用 -0.833°,用于 Panchanga vara/埃及历等) ----------
function sunRiseSet(jdMidnightLocal, latDeg, lonEastDeg) { // jd=当地 00:00;返回 {rise,set} 当地钟点小时,极昼极夜返回 null
  const approx = jdMidnightLocal + 0.5; // 当地正午(经度差已含在"当地 00:00"里)
  const eq = j => { // 太阳时角方程
    const l = sunLon(j), eps = obliquity(j);
    const ra = norm(atan2(sin(l) * cos(eps), cos(l))), dec = asin(sin(l) * sin(eps));
    const H = norm(norm(gmst(j) + lonEastDeg) - ra);
    return sin(latDeg) * sin(dec) + cos(latDeg) * cos(dec) * cos(H) - sin(-0.833);
  };
  let lo = approx - 0.6, hi = approx - 0.1, flo = eq(lo);
  if (flo * eq(hi) > 0) return null;
  for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; flo * eq(m) <= 0 ? hi = m : (lo = m, flo = eq(m)); }
  const rise = (lo + hi) / 2;
  lo = approx + 0.1; hi = approx + 0.6; flo = eq(lo);
  if (flo * eq(hi) > 0) return null;
  for (let k = 0; k < 30; k++) { const m = (lo + hi) / 2; flo * eq(m) <= 0 ? hi = m : (lo = m, flo = eq(m)); }
  const set = (lo + hi) / 2;
  return { rise: (rise - jdMidnightLocal) * 24, set: (set - jdMidnightLocal) * 24 };
}

module.exports = { norm, norm180, sin, cos, tan, asin, atan2, jdFromDate, dateFromJd, jdBeijingNoon, sunLon, sunDist, obliquity, moonLon, moonArg, planetLonLat, PLANETS, eclLon, meanNode, gmst, ascMc, altitudeOf, ayanamsaLahiri, solarTermJd, newMoonJd, elongation, sunRiseSet };
