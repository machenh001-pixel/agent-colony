'use strict';
// 天文引擎回归:全部向量取自公开天文年历事实(非自造),容差按理论精度放行。
process.env.AC_DB_PATH = process.env.AC_DB_PATH || require('os').tmpdir() + '/ac-astro-test.db';
const A = require('../app/lib/astro.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { cond ? pass++ : fail++; console.log(`  ${cond ? '✓' : '✗'} ${name}${!cond && extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 160) : ''}`); };
const close = (a, b, tol) => Math.abs(A.norm180(a - b)) <= tol;
const hrs = jd => { const d = A.dateFromJd(jd); return `${d.y}-${d.mo}-${d.d} ${String(d.h).padStart(2, '0')}:${String(d.mi).padStart(2, '0')}`; };

console.log('[astro] 儒略日往返');
ok('JD(2000-01-01 12:00) = 2451545.0', A.jdFromDate(2000, 1, 1, 12) === 2451545.0, A.jdFromDate(2000, 1, 1, 12));
ok('往返 1987-01-27 03:43:12', (() => { const j = A.jdFromDate(1987, 1, 27, 3, 43, 12), d = A.dateFromJd(j); return d.y === 1987 && d.mo === 1 && d.d === 27 && d.h === 3 && d.mi === 43 && d.s === 12; })());

console.log('[astro] GMST(J2000.0 = 18h41m50.55s = 280.4606°)');
ok('GMST 2451545.0 ≈ 280.4606°', close(A.gmst(2451545.0), 280.4606, 0.01), A.gmst(2451545.0));

console.log('[astro] 二分二至 2024(年历:03-20 03:06 / 06-20 20:51 / 09-22 12:44 / 12-21 09:20 UTC)');
const eq = [ // [目标黄经, 年月日时:分, 容差(分)]
  [0, [2024, 3, 20, 3, 6], 20], [90, [2024, 6, 20, 20, 51], 20], [180, [2024, 9, 22, 12, 44], 20], [270, [2024, 12, 21, 9, 20], 20]
];
for (const [lon, [y, mo, d, h, mi], tolMin] of eq) {
  const jd = A.solarTermJd(lon, A.jdFromDate(y, mo, d, h));
  const ref = A.jdFromDate(y, mo, d, h, mi);
  ok(`黄经${lon}° 时刻 = ${y}-${mo}-${d} ${h}:${String(mi).padStart(2, '0')} UTC ±${tolMin}分`, Math.abs(jd - ref) * 1440 <= tolMin, hrs(jd));
}

console.log('[astro] 朔望 2024(年历:朔 01-11 11:57 / 望 01-25 17:54 UTC)');
ok('2024-01-11 朔:黄经差≈0(±1.2°=±2.4h)', Math.abs(A.norm180(A.elongation(A.jdFromDate(2024, 1, 11, 11, 57)))) <= 1.2, A.elongation(A.jdFromDate(2024, 1, 11, 11, 57)));
ok('2024-01-25 望:黄经差≈180(±1.2°)', Math.abs(A.norm180(A.elongation(A.jdFromDate(2024, 1, 25, 17, 54)) - 180)) <= 1.2);
ok('newMoonJd 求出的朔 ≈ 2024-01-11 11:57(±4h)', Math.abs(A.newMoonJd(A.jdFromDate(2024, 1, 11)) - A.jdFromDate(2024, 1, 11, 11, 57)) <= 4 / 24, hrs(A.newMoonJd(A.jdFromDate(2024, 1, 11))));

console.log('[astro] 行星冲日(年历:火星 2003-08-28 / 土星 2024-09-08 / 木星 2024-12-07)');
for (const [p, y, mo, d] of [['mars', 2003, 8, 28], ['saturn', 2024, 9, 8], ['jupiter', 2024, 12, 7]]) {
  const jd = A.jdFromDate(y, mo, d, 0);
  const el = A.norm180(A.planetLonLat(p, jd).lon - A.sunLon(jd));
  ok(`${p} ${y}-${mo}-${d} 冲:距角≈180°±2°(实测偏差 ${(180 - Math.abs(el)).toFixed(2)}°)`, Math.abs(Math.abs(el) - 180) <= 2, el);
}
console.log('[astro] 内行星距角物理约束(任意时刻 金星<47.5° 水星<28.5°)');
let vex = 0, mex = 0;
for (let jd = 2460000; jd < 2460400; jd += 7) {
  vex = Math.max(vex, Math.abs(A.norm180(A.planetLonLat('venus', jd).lon - A.sunLon(jd))));
  mex = Math.max(mex, Math.abs(A.norm180(A.planetLonLat('mercury', jd).lon - A.sunLon(jd))));
}
ok('金星大距 ≤ 47.5°', vex <= 47.5, vex);
ok('水星大距 ≤ 28.5°', mex <= 28.5, mex);

console.log('[astro] 上升点/中天数学性质(格林尼治与北京多时刻)');
let altOk = true, quadOk = true;
for (const jd of [2451545.0, 2460676.5, 2459500.25]) {
  for (const [lat, lon] of [[51.4779, -0.0015], [39.9042, 116.4074], [-33.8688, 151.2093]]) {
    const { asc, mc } = A.ascMc(jd, lat, lon);
    const alt = A.altitudeOf(asc, jd, lat, lon);
    if (Math.abs(alt) > 0.6) altOk = false;
    const d = A.norm180(asc - mc); if (d <= 0 || d >= 180) quadOk = false;
  }
}
ok('Asc 地平纬度恒≈0°(±0.6°)', altOk);
ok('Asc 始终位于 MC 东侧 0~180°', quadOk);

console.log('[astro] Lahiri 岁差');
ok('J2000.0 ayanamsa ≈ 23.853°', Math.abs(A.ayanamsaLahiri(2451545.0) - 23.853) < 0.02, A.ayanamsaLahiri(2451545.0));

console.log('\n=== ASTRO: ' + pass + ' passed, ' + fail + ' failed ===');
if (fail) process.exit(1);
