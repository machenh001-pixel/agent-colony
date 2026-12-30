'use strict';
// 中国历法引擎回归:向量取自公开万年历事实。
process.env.AC_DB_PATH = process.env.AC_DB_PATH || require('os').tmpdir() + '/ac-cncal-test.db';
const A = require('../app/lib/astro.js');
const C = require('../app/lib/cncal.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { cond ? pass++ : fail++; console.log(`  ${cond ? '✓' : '✗'} ${name}${!cond && extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 200) : ''}`); };
const bj = (y, mo, d, h = 12) => A.jdFromDate(y, mo, d, h - 8); // 北京钟点 → UTC

console.log('[cncal] 四柱(开国大典 1949-10-01 15:00 北京:己丑年 癸酉月 甲子日 壬申时)');
{
  const p = C.pillars(bj(1949, 10, 1, 15));
  ok('年柱 己卯否→己丑', p.year.gz === '己丑', p.year.gz);
  ok('月柱 癸酉', p.month.gz === '癸酉', p.month.gz);
  ok('日柱 甲子(著名巧合)', p.day.gz === '甲子', p.day.gz);
  ok('时柱 壬申', p.hour.gz === '壬申', p.hour.gz);
}
console.log('[cncal] 四柱(2000-01-01 12:00 北京:己卯年 丙子月 戊午日 戊午时)');
{
  const p = C.pillars(bj(2000, 1, 1, 12));
  ok('年柱 己卯(立春前算 1999)', p.year.gz === '己卯', p.year.gz);
  ok('月柱 丙子(小寒前=子月)', p.month.gz === '丙子', p.month.gz);
  ok('日柱 戊午', p.day.gz === '戊午', p.day.gz);
  ok('时柱 戊午(午时)', p.hour.gz === '戊午', p.hour.gz);
  ok('旬空(戊午日)=子丑', JSON.stringify(C.xunkong(C.dayGzIdx(p.beijingJdn))) === '["子","丑"]', C.xunkong(C.dayGzIdx(p.beijingJdn)));
}

console.log('[cncal] 节气北京日期');
ok('2024 立春 = 2024-02-04', C.jdn(C.termJd(315, 2024)) === C.jdn(A.jdFromDate(2024, 2, 4)), C.jdn(C.termJd(315, 2024)) + ' vs ' + C.jdn(A.jdFromDate(2024, 2, 4)));
ok('2025 立春 = 2025-02-03', C.jdn(C.termJd(315, 2025)) === C.jdn(A.jdFromDate(2025, 2, 3)), C.jdn(C.termJd(315, 2025)));
ok('2024 冬至 = 2024-12-21', C.jdn(C.termJd(270, 2024)) === C.jdn(A.jdFromDate(2024, 12, 21)));
ok('2024 夏至 = 2024-06-21', C.jdn(C.termJd(90, 2024)) === C.jdn(A.jdFromDate(2024, 6, 21)));

console.log('[cncal] 农历(天文推算 vs 公开元历事实)');
const cases = [ // [公历年月日, 年干支, 月, 闰, 日]
  [2024, 2, 10, '甲辰', 1, false, 1], [2025, 1, 29, '乙巳', 1, false, 1], [2023, 1, 22, '癸卯', 1, false, 1],
  [2000, 2, 5, '庚辰', 1, false, 1], [2023, 3, 22, '癸卯', 2, true, 1], [2025, 7, 25, '乙巳', 6, true, 1],
  [2033, 12, 22, '癸丑', 11, true, 1], [2024, 2, 9, '癸卯', 12, false, 30], [2024, 6, 10, '甲辰', 5, false, 5]
];
for (const [y, mo, d, ygz, m, leap, dd] of cases) {
  const l = C.lunarOf(C.jdn(A.jdFromDate(y, mo, d)));
  ok(`${y}-${mo}-${d} = ${ygz}年${leap ? '闰' : ''}${m}月初${dd}`,
    C.gz(l.yearGzIdx) === ygz && l.month === m && l.leap === leap && l.day === dd, l);
}

console.log('[cncal] 建除自洽(由已验证四柱重算)');
{
  const n = C.jdn(A.jdFromDate(2000, 1, 1));
  const p = C.pillars(n - 8 / 24);
  const expect = C.JIANCHU[(C.ZHI.indexOf(p.day.zhi) - p.month.branch + 12) % 12];
  ok(`2000-01-01 建除=${expect}(子月午日,索引自洽)`, C.jianchu(n) === expect && expect === '破', C.jianchu(n));
}

console.log('\n=== CNCAL: ' + pass + ' passed, ' + fail + ' failed ===');
if (fail) process.exit(1);
