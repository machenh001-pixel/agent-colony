'use strict';
// 西方/欧洲占卜工具集(文档6 体系D):塔罗(78) / 雷诺曼(36) / 老弗萨克如尼(24) / 毕达哥拉斯数字命理。
// 抽牌一律后端 crypto 安全随机(wtool.secureInt/secureShuffle);牌义为公有领域传统象征的关键词条目(Rider-Waite 1909 / 19 世纪 Petit Lenormand / 老弗萨克铭文传统),不虚构"神谕"。
const W = require('../wtool.js');

// ---------- 塔罗 78 张(Rider-Waite 1909,公有领域) ----------
const MAJORS = [ // [号, 英, 中, 正位关键, 逆位关键]
  [0, 'The Fool', '愚者', '开端·自发·信任旅程', '鲁莽·缺乏准备'],
  [1, 'The Magician', '魔术师', '意志·资源到位·行动力', '操弄·才智滥用'],
  [2, 'The High Priestess', '女祭司', '直觉·隐秘·内在知识', '忽视直觉·秘密压抑'],
  [3, 'The Empress', '皇后', '丰饶·滋养·感官', '停滞·过度依赖'],
  [4, 'The Emperor', '皇帝', '秩序·权威·结构', '专制·僵化'],
  [5, 'The Hierophant', '教皇', '传统·传承·体制', '教条·盲从'],
  [6, 'The Lovers', '恋人', '结合·价值抉择', '失调·失衡关系'],
  [7, 'The Chariot', '战车', '意志取胜·掌控方向', '失控·方向散乱'],
  [8, 'Strength', '力量', '温柔之力·勇气·耐心', '自我怀疑·情绪失控'],
  [9, 'The Hermit', '隐士', '内省·寻光·独处', '封闭·拒绝指引'],
  [10, 'Wheel of Fortune', '命运之轮', '转机·周期·时运', '阻滞·错失节律'],
  [11, 'Justice', '正义', '权衡·因果·公正', '偏颇·逃避责任'],
  [12, 'The Hanged Man', '倒吊人', '悬止·换个视角·牺牲', '无效牺牲·停滞'],
  [13, 'Death', '死神', '终结与转化·放下', '抗拒改变·拖延长痛'],
  [14, 'Temperance', '节制', '调和·中道·疗愈', '失衡·过度'],
  [15, 'The Devil', '恶魔', '执缚·物欲·成瘾', '松绑·觉察枷锁'],
  [16, 'The Tower', '高塔', '骤变·旧结构崩塌', '侥幸拖延·灾难余波'],
  [17, 'The Star', '星星', '希望·疗愈·信念', '信心低潮'],
  [18, 'The Moon', '月亮', '梦境·不确定·潜意识', '迷雾渐散·疑惧消解'],
  [19, 'The Sun', '太阳', '明朗·成功·活力', '阴霾暂时·延迟的喜'],
  [20, 'Judgement', '审判', '召唤·复盘·重生', '自我苛责·错唤'],
  [21, 'The World', '世界', '完成·整合·圆满', '未竟·临门差步']
];
const SUITS = [
  { key: 'wands', en: 'Wands', zh: '权杖', elem: '火·行动与创造' },
  { key: 'cups', en: 'Cups', zh: '圣杯', elem: '水·情感与关系' },
  { key: 'swords', en: 'Swords', zh: '宝剑', elem: '风·思维与冲突' },
  { key: 'pentacles', en: 'Pentacles', zh: '星币', elem: '土·物质与实践' }
];
const RANKS = [ // [rank, en前缀, zh, 号义, 正位主题(按元素组合), 逆位主题]
  ['A', 'Ace of', '王牌', '本源·新开端', '开端受阻·错投'],
  ['2', 'Two of', '二', '抉择/呼应', '失衡·犹豫'],
  ['3', 'Three of', '三', '扩展·初步成果', '协作受阻·延迟'],
  ['4', 'Four of', '四', '稳定·休整', '停滞·错失安稳'],
  ['5', 'Five of', '五', '冲突/动荡', '缓和·走出低谷'],
  ['6', 'Six of', '六', '调和·小成', '回报失衡·留恋过去'],
  ['7', 'Seven of', '七', '评估·坚持', '怀疑·放弃坚守'],
  ['8', 'Eight of', '八', '推进·熟练', '发力过猛/不足'],
  ['9', 'Nine of', '九', '将成·蓄势', '临门之扰'],
  ['10', 'Ten of', '十', '完成·循环终点', '过度负荷·收尾艰难'],
  ['P', 'Page of', '侍从', '初学·消息', '稚气·方向未定'],
  ['K', 'Knight of', '骑士', '推进·冲锋', '冒进·有勇乏谋'],
  ['Q', 'Queen of', '王后', '成熟内敛·涵养', '内耗·失衡的照料'],
  ['X', 'King of', '国王', '掌控·成就', '武断·控制欲']
];
const RANK_THEME = { // 各元素×号的主题词(正/逆由 RANKS 统一语气)
  wands: { A: '行动的火花', 2: '两个方向的选择', 3: '远眺与扩张', 4: '庆祝小成', 5: '竞争与摩擦', 6: '胜利归来', 7: '守住阵地', 8: '快速推进', 9: '最后的坚持', 10: '担子与收成', P: '探索的热情', K: '奔赴的冲劲', Q: '自信的魅力', X: '领导的视野' },
  cups: { A: '情感的涌出', 2: '相互吸引', 3: '友谊与欢聚', 4: '审视所得', 5: '失落与遗珍', 6: '旧忆重温', 7: '憧憬与迷雾', 8: '离开与深探', 9: '心愿满足', 10: '家的圆满', P: '萌动的心', K: '浪漫的行动', Q: '共情的水', X: '情感的稳岸' },
  swords: { A: '清明一击', 2: '权衡的僵局', 3: '心痛剖开', 4: '静养', 5: '不光彩的赢', 6: '渡向彼岸', 7: '独行与机巧', 8: '自缚之感', 9: '深夜忧思', 10: '谷底与新晓', P: '好奇的侦探', K: '锐速的行动', Q: '清明而冷冽', X: '理性裁决' },
  pentacles: { A: '实在的机会', 2: '灵活兼顾', 3: '手艺协作', 4: '守成', 5: '匮乏与寒意', 6: '给予与受赠', 7: '评估投入', 8: '勤习', 9: '自足', 10: '传承与富足', P: '学手艺的学生', K: '稳进的实干', Q: '滋养的大地', X: '成就的建立者' }
};
function tarotDeck() {
  const d = MAJORS.map(([n, en, zh, up, rev]) => ({ n: String(n), arcana: 'major', name_en: en, name_zh: zh, up_zh: up, rev_zh: rev }));
  for (const s of SUITS) for (const [rk, pre, zhR, toneUp, toneRev] of RANKS) {
    d.push({
      n: rk === 'A' ? 'A' : rk, arcana: 'minor', suit: s.key, suit_zh: s.zh, elem: s.elem,
      name_en: `${pre} ${s.en}`, name_zh: `${s.zh}${zhR}`,
      up_zh: `${RANK_THEME[s.key][rk]}·${toneUp}`, rev_zh: toneRev
    });
  }
  return d;
}
const TAROT = tarotDeck();
const TAROT_SPREADS = {
  single: { zh: '单张·当日镜', slots: ['当下讯息'] },
  three: { zh: '三张·时间线', slots: ['过去', '现在', '趋势'] },
  celtic: { zh: '凯尔特十字(10 张)', slots: ['现状', '阻碍/相助', '根基', '过往', '可能结果', '近未来', '自我', '环境', '希望与恐惧', '终局'] }
};
W.register({
  id: 'tarot', tradition: 'european', kind: 'divination', algoVersion: 'tarot-v1',
  name_zh: '塔罗牌(Rider-Waite 78 张)', name_en: 'Tarot (Rider-Waite)',
  desc_zh: '后端 crypto 洗牌抽牌(含逆位),支持单张/三张/凯尔特十字;牌义为 RW 传统象征关键词条目。',
  desc_en: 'Crypto-shuffled 78-card draw with reversals; single/three/Celtic cross spreads.',
  input: [
    { key: 'spread', type: 'select', label_zh: '牌阵', label_en: 'Spread', required: true, options: Object.keys(TAROT_SPREADS).map(k => ({ v: k, zh: TAROT_SPREADS[k].zh, en: k })) },
    { key: 'question', type: 'text', label_zh: '所问之事(可选)', label_en: 'Question', required: false, max: 300 }
  ],
  calc(inp) {
    const sp = TAROT_SPREADS[inp.spread];
    if (!sp) throw Object.assign(new Error('bad_spread'), { code: 400, api: 'invalid_input' });
    const deck = W.secureShuffle(TAROT.slice());
    const n = sp.slots.length;
    const now = new Date().toISOString();
    const cards = deck.slice(0, n).map((c, i) => {
      const rev = W.secureInt(2) === 1;
      return { slot: sp.slots[i], name: c.name_zh, name_en: c.name_en, arcana: c.arcana, suit: c.suit_zh || null, reversed: rev, meaning_zh: rev ? c.rev_zh : c.up_zh };
    });
    return { draw_time_utc: now, spread: inp.spread, spread_zh: sp.zh, question: inp.question || null, cards };
  },
  sources: [
    { title: 'Rider-Waite 塔罗(1909,PD-US):图案与牌义传统公有领域', license: 'pd-expired' },
    { title: '抽牌:crypto 随机洗牌+独立逆位判定', license: 'original' }
  ],
  lim_zh: ['牌义为象征关键词,属西方神秘学传统;解读不构成事实断言或行动指令。', '牌阵位置语义为通行约定,不同流派命名略有出入。'],
  lim_en: ['Symbolic keywords; not factual claims.', 'Slot naming per common convention.']
});

// ---------- 雷诺曼 36 张(Petit Lenormand,19 世纪,公有领域) ----------
const LENORMAND = [ // [号, 英, 中, 关键词, 对应扑克]
  [1, 'Rider', '骑士', '消息·来客·动身', '红桃9'], [2, 'Clover', '三叶草', '小幸·转机·短暂', '方块6'], [3, 'Ship', '船', '远行·贸易·距离', '方块10'],
  [4, 'House', '房屋', '家宅·安稳·根基', '红桃K'], [5, 'Tree', '树', '生长·健康·根脉', '红桃7'], [6, 'Clouds', '云', '不明·波动·疑虑', '梅花K'],
  [7, 'Snake', '蛇', '绕行·第三方·智慧', '梅花Q'], [8, 'Coffin', '棺', '终结·蛰伏·收尾', '方块9'], [9, 'Bouquet', '花束', '善意·礼物·欣赏', '黑桃Q'],
  [10, 'Scythe', '镰刀', '割舍·骤断·收割', '方块J'], [11, 'Whip', '鞭', '争执·反复·竞技', '梅花J'], [12, 'Birds', '鸟', '交谈·焦虑·消息', '方块7'],
  [13, 'Child', '孩童', '新始·稚嫩·小量', '黑桃J'], [14, 'Fox', '狐', '职场·机警·防骗', '梅花9'], [15, 'Bear', '熊', '实力·守护·资源', '梅花10'],
  [16, 'Stars', '星辰', '方向·灵感·认可', '红桃6'], [17, 'Stork', '鹳', '迁动·更替·好消息', '红桃Q'], [18, 'Dog', '犬', '忠诚·友谊·追随', '红桃10'],
  [19, 'Tower', '塔', '机构·隔离·眼界', '黑桃6'], [20, 'Garden', '花园', '公众·社交·集会', '黑桃8'], [21, 'Mountain', '山', '阻隔·考验·延迟', '方块8'],
  [22, 'Crossroads', '岔路', '选择·分流', '方块Q'], [23, 'Mice', '鼠', '损耗·侵蚀·小患', '黑桃7'], [24, 'Heart', '心', '情感·爱·联结', '红桃J'],
  [25, 'Ring', '环', '契约·循环·承诺', '梅花A'], [26, 'Book', '书', '知识·未揭之秘', '方块10'], [27, 'Letter', '信', '文书·讯息·记录', '黑桃7'],
  [28, 'Man', '男人', '当事人/男性', '红桃A'], [29, 'Woman', '女人', '当事人/女性', '黑桃A'], [30, 'Lily', '百合', '成熟·德行·静好', '黑桃K'],
  [31, 'Sun', '太阳', '成功·光明·能量', '方块A'], [32, 'Moon', '月亮', '声誉·情绪·周期', '红桃8'], [33, 'Key', '钥匙', '解法·关键·开启', '方块8'],
  [34, 'Fish', '鱼', '财源·流动·丰盛', '梅花K'], [35, 'Anchor', '锚', '安定·坚持·落脚', '黑桃9'], [36, 'Cross', '十字', '考验·信念·负担', '梅花6']
];
const LEN_SPREADS = {
  three: { zh: '三张线(情境-行动-结果)', slots: ['情境', '行动', '结果'] },
  five: { zh: '五张线', slots: ['核心', '近因', '阻碍', '助力', '走向'] }
};
W.register({
  id: 'lenormand', tradition: 'european', kind: 'divination', algoVersion: 'lenormand-v1',
  name_zh: '雷诺曼卡(36 张)', name_en: 'Petit Lenormand',
  desc_zh: '19 世纪 Petit Lenormand 体系:crypto 抽牌,三张/五张线阵;组合读法(相邻牌互释)留待解读层。',
  desc_en: '36-card Petit Lenormand with crypto draw; 3/5-card lines.',
  input: [
    { key: 'spread', type: 'select', label_zh: '牌阵', label_en: 'Spread', required: true, options: Object.keys(LEN_SPREADS).map(k => ({ v: k, zh: LEN_SPREADS[k].zh, en: k })) },
    { key: 'question', type: 'text', label_zh: '所问之事(可选)', label_en: 'Question', required: false, max: 300 }
  ],
  calc(inp) {
    const sp = LEN_SPREADS[inp.spread];
    if (!sp) throw Object.assign(new Error('bad_spread'), { code: 400, api: 'invalid_input' });
    const deck = W.secureShuffle(LENORMAND.slice());
    const cards = deck.slice(0, sp.slots.length).map((c, i) => ({ slot: sp.slots[i], no: c[0], name: c[1], name_zh: c[2], meaning_zh: c[3], playing_card: c[4] }));
    return { draw_time_utc: new Date().toISOString(), spread_zh: sp.zh, question: inp.question || null, cards };
  },
  sources: [{ title: 'Petit Lenormand 36 牌体系(19 世纪欧洲,公有领域)', license: 'pd-expired' }, { title: '抽牌:crypto 随机', license: 'original' }],
  lim_zh: ['雷诺曼精髓在"组合读法"(相邻与镜像),本工具给单牌关键词,组合解释由解读层完成。', '各版本牌号/配牌略有差异,采用通行的 36 牌序列。'],
  lim_en: ['Combination reading left to interpretation.', 'Common card order used.']
});

// ---------- 老弗萨克如尼 24 枚 ----------
const RUNES = [ // [英, 中, 正位, 逆位(部分古义无逆位)
  ['Fehu', '费胡(牲畜)', '流动·获得·富足', '失流·贪滞'],
  ['Uruz', '乌鲁兹(原牛)', '力量·塑形之劲', '力误用·弱势'],
  ['Thurisaz', '苏里萨兹(荆棘)', '防刺·门槛考验', '鲁撞·内耗'],
  ['Ansuz', '安苏兹(神谕)', '讯息·灵感·言灵', '误导·失言'],
  ['Raidho', '莱多(骑行)', '旅程·节奏', '行迟·路阻'],
  ['Kenaz', '肯纳兹(火炬)', '技艺·照亮', '熄暗·泄劲'],
  ['Gebo', '吉波(馈赠)', '赠予·平衡交换', null],
  ['Wunjo', '温佑(喜悦)', '圆满·欢悦', '失谐·愁'],
  ['Hagalaz', '哈格拉兹(冰雹)', '骤试·不可控之力', null],
  ['Nauthiz', '瑙提兹(匮乏)', '需要·磨炼', '沉溺困顿'],
  ['Isa', '伊萨(冰)', '凝滞·静观', null],
  ['Jera', '耶拉(年轮)', '收获·因果成熟', null],
  ['Eihwaz', '艾瓦兹(紫杉)', '韧干·生死之枢', null],
  ['Perthro', '佩斯罗(骰盅)', '机运·未揭之秘', '泄密·空掷'],
  ['Algiz', '阿尔吉兹(麋角)', '护卫·警觉', '失防·警号'],
  ['Sowilo', '索维洛(太阳)', '胜利·光能', null],
  ['Tiwaz', '提瓦兹(提尔)', '正义·牺牲得胜', '义亏·泄气'],
  ['Berkano', '贝尔卡诺(桦树)', '孕育·滋养', '生长受阻'],
  ['Ehwaz', '埃瓦兹(马)', '伙伴·协同推进', '失配·叛离'],
  ['Mannaz', '曼纳兹(人)', '自省·同侪', '自负·孤绝'],
  ['Laguz', '拉古兹(水)', '直觉·潮流', '溺情·迷航'],
  ['Ingwaz', '英格瓦兹(英格)', '蓄势·完成内孕', null],
  ['Dagaz', '达加兹(昼)', '破晓·转化', null],
  ['Othala', '奥萨拉(家园)', '传承·根土', '困守·失根']
];
const RUNE_SPREADS = {
  single: { zh: '单枚', slots: ['当下讯息'] },
  three: { zh: '三枚(情境-障碍-指引)', slots: ['情境', '障碍', '指引'] }
};
W.register({
  id: 'runes', tradition: 'norse', kind: 'divination', algoVersion: 'runes-v1',
  name_zh: '老弗萨克如尼(24 枚)', name_en: 'Elder Futhark Runes',
  desc_zh: '24 枚老弗萨克如尼(2-8 世纪铭文传统):crypto 抽取,含可逆位的逆读;无逆位传统的牌不翻转。',
  desc_en: 'Elder Futhark draw with crypto randomness; reversal only where tradition has it.',
  input: [
    { key: 'spread', type: 'select', label_zh: '阵法', label_en: 'Spread', required: true, options: Object.keys(RUNE_SPREADS).map(k => ({ v: k, zh: RUNE_SPREADS[k].zh, en: k })) },
    { key: 'question', type: 'text', label_zh: '所问之事(可选)', label_en: 'Question', required: false, max: 300 }
  ],
  calc(inp) {
    const sp = RUNE_SPREADS[inp.spread];
    if (!sp) throw Object.assign(new Error('bad_spread'), { code: 400, api: 'invalid_input' });
    const pool = W.secureShuffle(RUNES.slice());
    const n = sp.slots.length;
    const runes = pool.slice(0, n).map((r, i) => {
      const hasRev = r[3] !== null;
      const rev = hasRev && W.secureInt(2) === 1;
      return { slot: sp.slots[i], name: r[0], name_zh: r[1], reversed: rev, meaning_zh: rev ? r[3] : r[2] };
    });
    return { draw_time_utc: new Date().toISOString(), spread_zh: sp.zh, question: inp.question || null, runes };
  },
  sources: [
    { title: '老弗萨克 24 如尼:2-8 世纪铭文传统(名称与诗体如尼歌传统公有领域)', license: 'pd-ancient' },
    { title: '抽枚:crypto 随机;逆位仅在传统有逆读的如尼上判定', license: 'original' }
  ],
  lim_zh: ['如尼逆位是现代流行用法的一部分,古铭文传统并不强调逆位;此处仅对传统有逆读条目的如尼翻转并如实标注。', '如尼咒术(galdr)等实践性内容不提供。'],
  lim_en: ['Reversals only where attested.', 'No galdr practice content.']
});

// ---------- 数字命理(毕达哥拉斯) ----------
const LIFE_PATH = {
  1: '开创·独立·引领', 2: '协作·感受·平衡', 3: '表达·创造·社交', 4: '建构·秩序·务实',
  5: '变化·自由·体验', 6: '照护·责任·和谐', 7: '探究·内省·求真', 8: '执行·资源·成就',
  9: '博爱·整合·奉献', 11: '高直觉的启迪者(大师数)', 22: '建造者(大师数)', 33: '导师之爱(大师数)'
};
const PYTH = ch => { // A=1..I=9, J=1…(毕达哥拉斯字母表)
  const c = ch.toUpperCase();
  if (!/[A-Z]/.test(c)) return 0;
  return ((c.charCodeAt(0) - 65) % 9) + 1;
};
const reduceNum = (n, keepMaster) => {
  while (n > 9) {
    if (keepMaster && [11, 22, 33].includes(n)) return n;
    n = String(n).split('').reduce((s, d) => s + +d, 0);
  }
  return n;
};
W.register({
  id: 'numerology', tradition: 'european', kind: 'analysis', algoVersion: 'numerology-v1',
  name_zh: '数字命理(毕达哥拉斯)', name_en: 'Numerology (Pythagorean)',
  desc_zh: '出生日期 → 生命路径数(保留大师数 11/22/33)、生日数、态度数;可选姓名 → 表达数(毕达哥拉斯字母表)。',
  desc_en: 'Life path (master numbers kept), birthday, attitude numbers; optional expression number from name.',
  input: [
    { key: 'date', type: 'date', label_zh: '出生日期(公历)', label_en: 'Birth date', required: true },
    { key: 'name', type: 'text', label_zh: '姓名(拉丁字母,可选)', label_en: 'Name (Latin, optional)', required: false, max: 60 }
  ],
  calc(inp) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(inp.date || ''));
    if (!m) throw Object.assign(new Error('bad_date'), { code: 400, api: 'invalid_input' });
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    if (y < 1800 || y > 2099) throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' });
    if (mo < 1 || mo > 12 || d < 1 || d > 31) throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' });
    const chk = new Date(Date.UTC(y, mo - 1, d));
    if (chk.getUTCMonth() !== mo - 1 || chk.getUTCDate() !== d) throw Object.assign(new Error('range'), { code: 400, api: 'invalid_input' }); // 拦 02-30 之类
    const digits = String(y) + String(mo) + String(d);
    const lifePath = reduceNum([...digits].reduce((s, c) => s + +c, 0), true);
    const birthday = reduceNum(d, false);
    const attitude = reduceNum(mo + d, false);
    const out = {
      date: inp.date,
      life_path: lifePath, life_path_zh: LIFE_PATH[lifePath] || '',
      birthday_number: birthday, birthday_zh: LIFE_PATH[birthday] || '',
      attitude_number: attitude, attitude_zh: LIFE_PATH[attitude] || '',
      master: [11, 22, 33].includes(lifePath)
    };
    if (inp.name && inp.name.trim()) {
      const letters = [...String(inp.name)].map(PYTH).filter(x => x > 0);
      if (!letters.length) throw Object.assign(new Error('bad_name'), { code: 400, api: 'invalid_input' });
      const soulVowels = [...String(inp.name).toUpperCase()].filter(c => /[AEIOU]/.test(c)).map(PYTH);
      out.expression = reduceNum(letters.reduce((s, x) => s + x, 0), true);
      out.expression_zh = LIFE_PATH[out.expression] || '';
      out.soul_urge = reduceNum(soulVowels.reduce((s, x) => s + x, 0), true);
      out.soul_urge_zh = LIFE_PATH[out.soul_urge] || '';
    }
    out.note = '毕达哥拉斯数字命理为希腊-近代西方传统;数字含义为传统象征,非性格测评。';
    return out;
  },
  sources: [{ title: '毕达哥拉斯数字命理体系(近代西方传统,字母表通则)', license: 'tradition' }],
  lim_zh: ['与迦勒底体系(字母值不同)结果会不同,未实现。', '姓名数仅支持拉丁字母。'],
  lim_en: ['Chaldean variant not implemented.', 'Latin letters only.']
});

module.exports = { TAROT, LENORMAND, RUNES, MAJORS, reduceNum };
