'use strict';
// 文化知识模块(文档6 体系E/F/G/H):埃及符号/赫尔墨斯/炼金/阿丁克拉/约鲁巴/非洲宇宙观/原住民研究/波斯文献 + Ifá 授权接口(阻塞即如实列出) + 阿拉伯点(真实公式)。
// 原则:历史与信仰表述分开标注;不确定处(多贡-天狼星争议、阿兹特克换算锚)明示;封闭传统不模拟、不虚构。
const W = require('../wtool.js');
const A = require('../astro.js');
const WEST = require('./western.js');

// ===================== E. 埃及与赫尔墨斯 =====================
const EGY_SYMBOLS = [
  { k: 'ankh', zh: '安卡(生命十字)', en: 'Ankh', period: '古王国起沿用至罗马时期', meaning_zh: '"生命"。神祇以此符伸向法老鼻端授予生命;常与杰德柱、瓦斯权杖成组出现。', form: '圆环+十字' },
  { k: 'djed', zh: '杰德柱', en: 'Djed pillar', period: '古王国至晚期', meaning_zh: '"稳定"。后与奥西里斯的脊柱相联系;塞德节(Sed festival)有"竖立杰德柱"仪式。', form: '四横杠立柱' },
  { k: 'was', zh: '瓦斯权杖', en: 'Was sceptre', period: '古王国起', meaning_zh: '"权力/支配"。兽首长杖,神祇与祭司持之;与安卡、杰德组成"生命·稳定·权力"三联符。', form: '兽头叉杖' },
  { k: 'wedjat', zh: '乌加特之眼(荷鲁斯之眼)', en: 'Wedjat (Eye of Horus)', period: '中王国起大量出现', meaning_zh: '完整与修复(荷鲁斯与塞特之争中眼受创又愈)。眼之各部构成 2⁻¹…2⁻⁶ 的分数计量系,用于配药"处方总量"——埃及数学史重要例证。', form: '带泪线与螺旋之眼' },
  { k: 'scarab', zh: '凯普里圣甲虫', en: 'Khepri scarab', period: '古王国起', meaning_zh: '凯普里(Khepri)神以圣甲虫推粪球喻太阳推日轮,主"再生/晨日"。心形圣甲虫置于木乃伊胸口替代心脏过秤。', form: '甲虫形,前足推日轮' },
  { k: 'lotus', zh: '蓝莲', en: 'Blue lotus (Nymphaea caerulea)', period: '全过程', meaning_zh: '莲花自水中升起、日开夜合,与太阳自原初之水努恩(Nun)诞生的宇宙论相连;也见于宴饮香氛。', form: '放射对称莲瓣' },
  { k: 'benben', zh: '本本石', en: 'Benben stone', period: '古王国(赫利奥波利斯)', meaning_zh: '赫利奥波利斯原初丘的圣石,金字塔与方尖碑顶锥(benbenet)之名源此;与奔鸟(Bennu,后世或比作凤凰)相联。', form: '尖顶锥石' },
  { k: 'ouroboros', zh: '衔尾蛇', en: 'Ouroboros', period: '图坦卡蒙墓(新王国)金质例证', meaning_zh: '蛇衔己尾,表循环/永恒/自我完成;后为希腊炼金术文献沿用(术语 oura+boros)。', form: '环衔尾蛇' },
  { k: 'maat', zh: '玛阿特之羽', en: 'Feather of Maat', period: '新王国《亡灵书》称心场景', meaning_zh: '玛阿特=真理/秩序/正义。来世审判中亡者之心与玛阿特之羽同秤,阿努比斯司秤,托特记录。', form: '单根直立羽' },
  { k: 'ba-ka', zh: '巴与卡', en: 'Ba and Ka', period: '全程观念', meaning_zh: '人的诸灵魂成分:卡(ka)为生命力/分身,巴(ba)为人首鸟形之个性灵魂,亡后往返墓与冢。"卡乌(复数)"亦用于神与物。', form: '巴=人首鸟' }
];
W.register({
  id: 'egyptian-symbols', tradition: 'egyptian', kind: 'knowledge', algoVersion: 'egypt-symbols-v1',
  name_zh: '埃及符号查询', name_en: 'Egyptian symbols',
  desc_zh: '古埃及核心符号的释义、形制与文献时期;附古埃及民用历工具入口。',
  desc_en: 'Core Egyptian symbols with meanings, forms, and periods of attestation.',
  input: [{ key: 'symbol', type: 'select', label_zh: '符号', label_en: 'Symbol', required: true, options: EGY_SYMBOLS.map(s => ({ v: s.k, zh: s.zh, en: s.en })) }],
  calc(inp) {
    const s = EGY_SYMBOLS.find(x => x.k === inp.symbol);
    if (!s) throw Object.assign(new Error('bad_symbol'), { code: 400, api: 'invalid_input' });
    return { entry: s, related_tool: 'egyptian-calendar',
      statement_type: '历史文献记录(埃及学整理)' };
  },
  sources: [
    { title: '符号释义依埃及学通说(如 R. H. Wilkinson《The Complete Gods and Goddesses of Ancient Egypt》等综述的公有领域要点)', license: 'public-domain-summary' }
  ],
  lim_zh: ['释义为通行学术概括;具体符号在不同时期、不同神学中心(赫利奥波利斯/底比斯/孟菲斯)含义有侧重差异。', '本工具是知识查询,不是占卜。'],
  lim_en: ['Scholarly consensus summary.', 'Not divination.']
});

const KYBALION = [ // 《卡巴莱恩》(1908,匿名=W. W. Atkinson,美国公有领域)
  { k: 'mentalism', zh: '唯心原则(The Principle of Mentalism)', zh2: '"THE ALL IS MIND; the Universe is Mental."——一切即心,宇宙为心的造物。', ask_zh: ['把"世界是被观察的"这一点用到今天遇到的一件事上,会看到什么?', '如果情绪也是心的一部分,它值得被当作天气看待还是当作方向盘?'] },
  { k: 'correspondence', zh: '对应原则(As above, so below)', zh2: '"As above, so below; as below, so above."——其上如其下,层次间以同构法则互映。', ask_zh: ['你身上哪一个"小习惯"与你人生哪一个"大格局"同构?', '一个团队的沟通结构,如何映照它的权力结构?'] },
  { k: 'vibration', zh: '振动原则(Nothing rests)', zh2: '"Nothing rests; everything moves; everything vibrates."——万物流转不息,差异在振频与振幅。', ask_zh: ['一段僵住的关系,"频率"卡在哪里?', '改变状态,先改变哪一个最小的振动?'] },
  { k: 'polarity', zh: '两极原则(Everything is dual)', zh2: '"Everything is dual; everything has poles; everything has its pair of opposites."——对立面是同一事物的两端,可借"转极"化解。', ask_zh: ['此刻困扰你的事,它的"对极"在哪一端?', '能否不消灭 A 而把状态移向 A′(同类另一极)?'] },
  { k: 'rhythm', zh: '律动原则(The Principle of Rhythm)', zh2: '"Everything flows, out and in; everything has its tides."——钟摆在两极间摆动;觉者以"中立化"少受其挟制。', ask_zh: ['你这一周的钟摆,在高与低之间大约几日一个来回?', '上一次低谷,事后看它在律动中的位置是什么?'] },
  { k: 'cause-effect', zh: '因果原则(Every cause has its effect)', zh2: '"Every cause has its effect; every effect has its cause."——无偶然;机遇只是未被看见的法则。', ask_zh: ['把今天一件"倒霉事"向上追两层因,分别是什么?', '你愿意为哪一件"果"现在种因?'] },
  { k: 'gender', zh: '阴阳原则(Gender is in everything)', zh2: '"Gender is in everything; everything has its masculine and feminine principles."——万物皆含阳(发起)与阴(受纳)两种原则,于心智亦然。', ask_zh: ['最近一个创意,是"阳"先动还是"阴"先动?', '哪种时刻你该主动,哪种该留白?'] }
];
const EMERALD = '翠玉录(牛顿约 1680 年代英译,公有领域):"Tis true without lying, certain & most true. That which is below is like that which is above & that which is below to do the miracles of one only thing…"(其上如其下,以一物成众妙。)';
W.register({
  id: 'hermetic-principles', tradition: 'hermetic', kind: 'knowledge', algoVersion: 'hermetic-v1',
  name_zh: '赫尔墨斯哲学助手', name_en: 'Hermetic philosophy study',
  desc_zh: '《卡巴莱恩》七原则逐条研读(原文+学习提问)、《翠玉录》文献与《赫尔墨斯文集》概览——互动学习工具,非占卜。',
  desc_en: 'Study aid for the seven Hermetic principles and the Emerald Tablet.',
  input: [
    { key: 'principle', type: 'select', label_zh: '七原则', label_en: 'Principle', required: false, options: KYBALION.map(p => ({ v: p.k, zh: p.zh.split('(')[0], en: p.k })) },
    { key: 'include_tablet', type: 'select', label_zh: '附翠玉录条目', label_en: 'Include Emerald Tablet', required: false, options: [{ v: 'yes', zh: '是', en: 'yes' }, { v: 'no', zh: '否', en: 'no' }] }
  ],
  calc(inp) {
    const p = KYBALION.find(x => x.k === inp.principle) || KYBALION.map(x => ({ k: x.k, zh: x.zh, zh2: x.zh2, ask_zh: x.ask_zh }));
    const out = { principle: Array.isArray(p) ? null : p, all_principles: Array.isArray(p) ? p.map(x => x.k) : undefined,
      statement_type: '信仰/哲学传统的文献研读(1908 年文本,公有领域)' };
    if (Array.isArray(p)) out.list_zh = KYBALION.map(x => x.zh);
    if (inp.include_tablet === 'yes') out.emerald_tablet = EMERALD;
    out.note = '七原则为 1908 年美国"新思想"运动文本对赫尔墨斯传统的整理,与公元 2-3 世纪《赫尔墨斯文集》(Corpus Hermeticum)原文是不同时代的文献,二者不可混同。';
    return out;
  },
  sources: [
    { title: 'The Kybalion(1908,匿名,W. W. Atkinson)— 美国公有领域', license: 'pd-expired' },
    { title: '《翠玉录》牛顿英译(约 1680s 手稿)— 公有领域', license: 'pd-expired' },
    { title: '学习提问为原创研读辅助', license: 'original' }
  ],
  lim_zh: ['卡巴莱恩属近代神秘主义文本,不是古埃及直接文献。', '哲学研读不构成对现实的预测或医学/财务建议。'],
  lim_en: ['The Kybalion is a 1908 modern text.', 'Study aid only.']
});

const ALCHEMY = [
  { k: 'sun-gold', sym: '☉', zh: '金/太阳', en: 'Gold / Sol' },
  { k: 'moon-silver', sym: '☽', zh: '银/月', en: 'Silver / Luna' },
  { k: 'mercury', sym: '☿', zh: '汞/水星(水银)', en: 'Mercury / Quicksilver' },
  { k: 'venus-copper', sym: '♀', zh: '铜/金星', en: 'Copper / Venus' },
  { k: 'mars-iron', sym: '♂', zh: '铁/火星', en: 'Iron / Mars' },
  { k: 'jupiter-tin', sym: '♃', zh: '锡/木星', en: 'Tin / Jupiter' },
  { k: 'saturn-lead', sym: '♄', zh: '铅/土星', en: 'Lead / Saturn' },
  { k: 'sulfur', sym: '△', zh: '硫(三元素之一:可燃性/灵魂)', en: 'Sulfur (tria prima)' },
  { k: 'salt', sym: '◯̅', zh: '盐(三元素之一:形体/身)', en: 'Salt (tria prima)' },
  { k: 'fire', sym: '△', zh: '火元素(上三角)', en: 'Fire' },
  { k: 'water', sym: '▽', zh: '水元素(下三角)', en: 'Water' },
  { k: 'air', sym: '△̶', zh: '气元素(上三角加横线)', en: 'Air' },
  { k: 'earth', sym: '▽̶', zh: '土元素(下三角加横线)', en: 'Earth' },
  { k: 'stages', sym: '○→○→○→○', zh: '四阶段:黑化(nigredo)→白化(albedo)→黄化(citrinitas)→红化(rubedo)', en: 'Nigredo→Albedo→Citrinitas→Rubedo' }
];
W.register({
  id: 'alchemy-symbols', tradition: 'hermetic', kind: 'knowledge', algoVersion: 'alchemy-v1',
  name_zh: '炼金术符号查询', name_en: 'Alchemical symbols',
  desc_zh: '行星-金属七符、四元素、三本原(tria prima)与黑化-白化-黄化-红化四阶段:欧洲炼金文献(希腊化-阿拉伯-拉丁)通行的符号体系。',
  desc_en: 'Planetary metals, elements, tria prima, and the four stages.',
  input: [{ key: 'entry', type: 'select', label_zh: '条目', label_en: 'Entry', required: false, options: ALCHEMY.map(s => ({ v: s.k, zh: s.zh.split('(')[0], en: s.en })) }],
  calc(inp) {
    if (!inp.entry) return { entries: ALCHEMY, statement_type: '历史文献记录(炼金术史整理)' };
    const e = ALCHEMY.find(x => x.k === inp.entry);
    if (!e) throw Object.assign(new Error('bad_entry'), { code: 400, api: 'invalid_input' });
    return { entry: e, statement_type: '历史文献记录' };
  },
  sources: [
    { title: '行星金属对应与符号:拉丁炼金文献通行体系(如 Geber/Paracelsus 传统中的符号用法,现代化学史综述)', license: 'public-domain-summary' }
  ],
  lim_zh: ['符号在不同抄本传统中变体极多,此处取最通行形。', '炼金术是化学史与前科学思想史对象;不提供任何"炼制指导"或疗效声称。'],
  lim_en: ['Common variants shown.', 'History of science only.']
});

// ===================== G. 非洲 =====================
const ADINKRA = [
  { k: 'gye-nyame', zh: 'Gye Nyame(除神无恒)', meaning: '阿坎一神观格言:"唯神永恒"。阿散蒂最常见符号。' },
  { k: 'sankofa', zh: 'Sankofa(回取而学)', meaning: '回首之鸟(或心形):回到过去取回所失——从历史中学习而前进。' },
  { k: 'adinkrahene', zh: 'Adinkrahene(领袖)', meaning: '三同心圆,领导力与魅力;许多 Adinkra 符号的"王"。' },
  { k: 'duafe', zh: 'Duafe(木梳)', meaning: '木梳:美、洁净、女性的关怀与爱。' },
  { k: 'mate-masie', zh: 'Mate Masie(我懂了)', meaning: '"我所理解":真正的智慧在于听懂言外之意;四目相联之形。' },
  { k: 'nyame-dua', zh: 'Nyame Dua(神的祭坛)', meaning: '神之祭坛:神圣临在与庇护。' },
  { k: 'akoma', zh: 'Akoma(心)', meaning: '心:耐心与容忍(阿坎语"心";与斯瓦希里同源词根常被并提)。' },
  { k: 'nkyinkyim', zh: 'Nkyinkyim(曲折)', meaning: '之字形:人生路的迂回、坚韧与适应力。' },
  { k: 'eban', zh: 'Eban(篱笆)', meaning: '篱笆:家的安全与庇护、爱的围墙。' },
  { k: 'fihankra', zh: 'Fihankra(合院)', meaning: '环抱式院落:安全、共同体的完满。' },
  { k: 'wawa-aba', zh: 'Wawa Aba(瓦瓦之种)', meaning: '瓦瓦树种子:坚韧、恒心,逆境中的成长。' },
  { k: 'boa-me', zh: 'Boa Me(帮助我)', meaning: '一半单木一半叉木:合作与互相成全("请帮我,我也帮你")。' },
  { k: 'osram', zh: 'Osram(月)', meaning: '月亮:耐心、包容与爱月的盈亏智慧。' },
  { k: 'nsoromma', zh: 'Nsoromma(星)', meaning: '星:连结人与神的守望,子女的守护。' }
];
W.register({
  id: 'adinkra', tradition: 'akan', kind: 'knowledge', algoVersion: 'adinkra-v1',
  name_zh: '阿丁克拉符号(加纳·阿坎)', name_en: 'Adinkra symbols',
  desc_zh: '阿坎(主要在加纳)传统符号:名称、格言义与文化语境;用于布印、器物与建筑。知识查询,非占卜。',
  desc_en: 'Akan symbols from Ghana with names, mottoes, and contexts.',
  input: [{ key: 'symbol', type: 'select', label_zh: '符号', label_en: 'Symbol', required: false, options: ADINKRA.map(s => ({ v: s.k, zh: s.zh.split('(')[0], en: s.k })) }],
  calc(inp) {
    if (!inp.symbol) return { symbols: ADINKRA, statement_type: '传统知识(阿坎文化,学术整理)' };
    const s = ADINKRA.find(x => x.k === inp.symbol);
    if (!s) throw Object.assign(new Error('bad_symbol'), { code: 400, api: 'invalid_input' });
    return { symbol: s, statement_type: '传统知识(阿坎文化,学术整理)',
      note: 'Adinkra 属西非阿坎文化传统;名称与释义为传统通说,部分符号在加纳受文化表达保护意识影响,商业使用宜尊重来源社区。' };
  },
  sources: [{ title: '阿散蒂/阿坎 Adinkra 传统;释义依加纳文化研究与通行的符号志综述', license: 'tradition' }],
  lim_zh: ['符号与格言的对应在不同方言区略有差异。', '不含所谓"占卜用法"——Adinkra 本身不是占卜系统。'],
  lim_en: ['Regional variants exist.', 'Not a divination system.']
});

const YORUBA = {
  cosmology_zh: '约鲁巴宇宙观:Orun(天界/不可见界)与 Ayé(尘世)由 Olodumare(至高存在)统贯;orisha(奥里沙)是神性位格/自然与人事之域的媒介,通过祭仪、歌谣与占卜与人往来。dìá(Ifá 祭司 Babalawo)司占。',
  orisha: [
    { zh: 'Eshu/Elegba', domain: '路口、讯息、机缘与考验;一切献仪的先行者' },
    { zh: 'Orunmila/Ifá', domain: '智慧与命运之知;Ifá 占卜传统的本源' },
    { zh: 'Ogun', domain: '铁、战争、技术与道路开辟' },
    { zh: 'Shango', domain: '雷、正义、王权' },
    { zh: 'Oshun', domain: '河水、爱、丰饶、艺术' },
    { zh: 'Yemoja', domain: '众水之母、海洋、孕育' },
    { zh: 'Obatala', domain: '纯净、造人传说、沉思' },
    { zh: 'Oya', domain: '风暴、尼日尔河、变革' }
  ],
  scholarship_zh: '学术记录:William Bascom《Ifa Divination》(1969)、《Sixteen Cowries》(1980)系统记录了约鲁巴占卜系;diaspora 中有古巴 Lucumí/Santería、巴西 Candomblé 等在地化传承。',
  closed_zh: 'Ifá 及多数约鲁巴占卜传统是需要授权、拜师与仪式语境的实践。本站不抽取 Ifá 卦象、不模拟其仪式。'
};
W.register({
  id: 'yoruba-study', tradition: 'yoruba', kind: 'knowledge', algoVersion: 'yoruba-v1',
  name_zh: '约鲁巴传统研读', name_en: 'Yoruba tradition study',
  desc_zh: '约鲁巴(西非尼日利亚一带)宇宙观、主要 orisha、学术文献与 diaspora 传承概览;占卜部分见阻塞说明。',
  desc_en: 'Yoruba cosmology, major orisha, scholarship, and diaspora.',
  input: [{ key: 'topic', type: 'select', label_zh: '主题', label_en: 'Topic', required: false, options: [
    { v: 'cosmology', zh: '宇宙观', en: 'Cosmology' }, { v: 'orisha', zh: '主要 orisha', en: 'Orisha' },
    { v: 'scholarship', zh: '学术文献与 diaspora', en: 'Scholarship' }, { v: 'all', zh: '全部', en: 'All' }] }],
  calc(inp) {
    const t = inp.topic || 'all';
    if (!['cosmology', 'orisha', 'scholarship', 'all'].includes(t)) throw Object.assign(new Error('bad_topic'), { code: 400, api: 'invalid_input' });
    const out = { topic: t, statement_type: '传统信仰与学术记录并列,逐段标注' };
    if (t === 'cosmology' || t === 'all') out.cosmology_zh = YORUBA.cosmology_zh;
    if (t === 'orisha' || t === 'all') out.orisha = YORUBA.orisha;
    if (t === 'scholarship' || t === 'all') out.scholarship_zh = YORUBA.scholarship_zh;
    out.closed_practice_note = YORUBA.closed_zh;
    return out;
  },
  sources: [
    { title: 'W. Bascom, Ifa Divination(1969)与 Sixteen Cowries(1980)——约鲁巴占卜系的田野记录(引用为书目事实)', license: 'public-domain-summary' },
    { title: '约鲁巴宗教概览依宗教研究与非洲学综述', license: 'public-domain-summary' }
  ],
  lim_zh: ['orisha 名单与职域各社区、各 diaspora 分支有出入,此处取通说。', '对在世宗教传统的描述不是"词条即全貌",请以社区自述为准。'],
  lim_en: ['Local variants exist.', 'Community self-representation prevails.']
});

const AFRICA_COSMOS = [
  { k: 'akan', zh: '阿坎(加纳)', text: 'Gye Nyame(除神无恒)的一神观与 Adinkra 符号体系;时间观上"苏达"(sankofa)主张回望中前进。', type: '传统信仰' },
  { k: 'dogon', zh: '多贡(马里)', text: ' Amma 原初神与 Nommo 双生的宇宙生成叙事。注意:所谓"多贡人早知天狼星伴星"的说法(Griaule & Dieterlen 1950s 记录)被后来的人类学复核(van Beek 1991)严重质疑,视为争议命题而非既证事实。', type: '叙事与争议并存' },
  { k: 'kongo', zh: '刚果宇宙图(dikenga/yowa)', text: '四时刻环:诞生(Kala)、成熟(Tukula)、衰退(Luvemba)、再生(Musoni);以十字与圆表达存在的循环,随大西洋奴隶贸易进入美洲黑人宗教(Fu-Kiau 的阐释)。', type: '传统与后世阐释并存' },
  { k: 'zulu', zh: '祖鲁(南部非洲)', text: 'uNkulunkulu("至大者")创世叙事;先祖(amaThongo)中介人神; healing 传统中的 sangoma(占卜-医者)与 inyanga(草药师)之分。', type: '传统信仰' },
  { k: 'san', zh: '桑人(南部非洲)', text: 'Kaggen(螳螂)变形创世故事;岩画中的 trance dance(入静舞)与治疗效果假说是南部非洲岩画研究的重要解释框架,仍在讨论中。', type: '叙事+学术假说(标注)' },
  { k: 'bamana', zh: '巴马纳(马里的 Chi Wara)', text: '半兽半人的农神 Chi Wara 传授耕作;顶饰舞具以羚羊形表彰勤耕,是马里巴马纳农业仪式核心。', type: '传统信仰' }
];
W.register({
  id: 'african-cosmology', tradition: 'african', kind: 'knowledge', algoVersion: 'afr-cosmos-v1',
  name_zh: '非洲宇宙观研读', name_en: 'African cosmologies study',
  desc_zh: '阿坎/多贡/刚果/祖鲁/桑人/巴马纳诸传统的宇宙观概览,逐条标注"传统信仰/学术记录/争议"性质,不做跨传统混装。',
  desc_en: 'Overview of several African cosmologies with statement types flagged.',
  input: [{ key: 'entry', type: 'select', label_zh: '传统', label_en: 'Tradition', required: false, options: AFRICA_COSMOS.map(e => ({ v: e.k, zh: e.zh.split('(')[0], en: e.k })) }],
  calc(inp) {
    if (!inp.entry) return { entries: AFRICA_COSMOS.map(e => ({ k: e.k, zh: e.zh, type: e.type })) };
    const e = AFRICA_COSMOS.find(x => x.k === inp.entry);
    if (!e) throw Object.assign(new Error('bad_entry'), { code: 400, api: 'invalid_input' });
    return { entry: e, statement_type: e.type,
      note: '各传统相互独立,本工具不做"非洲占卜"式的合并体系;争议条目(如多贡-天狼星)按人类学现状两说并陈。' };
  },
  sources: [
    { title: 'Griaule & Dieterlen 的多贡记录与 van Beek 的复核之争(学术事实概述)', license: 'public-domain-summary' },
    { title: 'Fu-Kiau 对 dikenga 的阐释;Kaggen/Chi Wara 等依非洲学综述', license: 'public-domain-summary' }
  ],
  lim_zh: ['概览不等于传统的自我表述;引用争议时两说并陈。', '不提供任何跨传统的"非洲占卜"混合工具(文档6 明令)。'],
  lim_en: ['Overview only; contested claims flagged.', 'No pan-African divination mashup.']
});

// Ifá 接口:依法阻塞,不模拟
W.register({
  id: 'ifa-access', tradition: 'yoruba', kind: 'knowledge', algoVersion: 'ifa-blocked-v1',
  name_zh: 'Ifá 占卜——接口说明(未授权,不模拟)', name_en: 'Ifá access notice (blocked)',
  desc_zh: 'Ifá 是需要合法授权与祭司语境的封闭传统。本平台不抽取 Ifá 卦象、不模拟其仪式。本条目如实列出阻塞原因与开放条件。',
  desc_en: 'Ifá is a closed practice; we do not simulate it. This entry lists blockers honestly.',
  input: [],
  needsAuth: true,
  blockers: true,
  blockers_zh: [
    '需要约鲁巴 Ifá 传统持有人(如 Babalawo/Iyanifa 或其授权组织)的书面合作授权',
    '需要可合法使用的 Ifá 经文(odu Ifá 语料)授权文本与译文,而非二手转述',
    '需要确认呈现方式符合传统对仪式语境的要求(哪些内容可公开、如何署名)'
  ],
  blockers_en: [
    'Written authorization from Ifá tradition holders',
    'Licensed odu corpus and translations',
    'Community-approved presentation requirements'
  ],
  calc() {
    return {
      blocked: true,
      blockers_zh: this.blockers_zh, blockers_en: this.blockers_en,
      how_to_zh: '若您是传统持有人或已获授权的合作方,可通过平台社区渠道联系我们;在获得上述条件前,本工具保持只读说明状态。',
      statement_type: '授权状态说明,非占卜结果'
    };
  },
  sources: [{ title: 'Ifá 为在世宗教传统,占卜语料与仪式受传统权限约束(概述)', license: 'tradition' }],
  lim_zh: ['这是如实列出的阻塞说明;不提供"替代版 Ifá"。'],
  lim_en: ['Honest blocker listing; no substitute Ifá.']
});

// ===================== H. 美洲原住民研究 =====================
const NATIVE = [
  { k: 'maya', zh: '玛雅(尤卡坦/危地马拉)', text: '长纪历/卓尔金/哈布三历并行,历轮 52 年;本站已提供真实换算工具(maya-calendar / maya-calc)。今日尤卡坦马雅守日人(daykeeper)仍以 260 日历指导农事与生活。', type: '历史体系+在世传统' },
  { k: 'aztec', zh: '阿兹特克(纳瓦)', text: 'xiuhpohualli(365 日 18 月+5 无名日)与 tonalpohualli(260 日)并行,52 年一"捆"(xiuhmolpilli),新火仪式重启周期。20 日名:Cipactli(鳄)、Ehecatl(风)、Calli(屋)、Cuetzpallin(蜥)、Coatl(蛇)、Miquiztli(死)、Mazatl(鹿)、Tochtli(兔)、Atl(水)、Itzcuintli(犬)、Ozomatli(猴)、Malinalli(草)、Acatl(苇)、Ocelotl(豹)、Cuauhtli(鹰)、Tecpatl(燧)、Quiauitl(雨)、Xochitl(花)。', type: '历史体系' },
  { k: 'medicine-wheel', zh: '医药轮(北美大平原)', text: '以圆与四方为骨架的空间-时间象征(四方配色、配风、配生命阶段在各族大同小异);当代泛印第安用途部分是 20 世纪的整合,与具体民族(如拉科塔 Cangleska Wakan)的原生语境要分开表述。', type: '传统+现代整合(标注)' },
  { k: 'inca', zh: '印加(安第斯)', text: 'ceque 系统把库斯科以 41 条射线组织成宗教-天文-行政网络;基普(khipu)以结绳记数记事,近年解码研究(如 Khipu Database Project)持续;太阳节 Inti Raymi 沿用至今。', type: '历史体系+在世传统' },
  { k: 'navajo', zh: '纳瓦霍(迪内)', text: '沙画治愈仪式(如 Blessingway)中的对称宇宙图;Hózhó(美/平衡/秩序)是核心价值概念。仪式图像属受语境约束的神圣内容,不展示、不复刻。', type: '在世传统(受限)' },
  { k: 'ethics', zh: '研究伦理', text: '许多美洲原住民知识受部落主权与文化协议保护;学术引用应遵循社区许可(如卡内基/史密森尼的土著知识归还规范)。本站仅作书目与结构介绍。', type: '方法论说明' }
];
W.register({
  id: 'native-study', tradition: 'americas', kind: 'knowledge', algoVersion: 'native-v1',
  name_zh: '美洲原住民历法与知识研究', name_en: 'Indigenous Americas study',
  desc_zh: '玛雅/阿兹特克/医药轮/印加/纳瓦霍的结构性介绍与研究伦理说明;玛雅历法已提供真实换算工具,其余不做占卜化。',
  desc_en: 'Structural introductions to several Indigenous American systems, with research ethics notes.',
  input: [{ key: 'entry', type: 'select', label_zh: '条目', label_en: 'Entry', required: false, options: NATIVE.map(e => ({ v: e.k, zh: e.zh.split('(')[0], en: e.k })) }],
  calc(inp) {
    if (!inp.entry) return { entries: NATIVE.map(e => ({ k: e.k, zh: e.zh, type: e.type })) };
    const e = NATIVE.find(x => x.k === inp.entry);
    if (!e) throw Object.assign(new Error('bad_entry'), { code: 400, api: 'invalid_input' });
    const out = { entry: e, statement_type: e.type };
    if (e.k === 'maya') out.tools = ['maya-calendar', 'maya-calc'];
    if (e.k === 'aztec') out.conversion_blocker_zh = 'tonalpohualli 精确公历换算需要一个被文献学公认的"相关日期锚点";学界常用的几个锚(如特诺奇蒂特兰陷落之日的纳瓦记日)在文献上存在异文。在锚点论证未完成前,本站不做换算,以免以不确定的学术前提冒充确定结果。';
    if (e.k === 'navajo') out.restricted_note = '仪式图像与歌谣不展示、不转写。';
    return out;
  },
  sources: [
    { title: '各条目依美洲研究综述(阿兹特克历法结构、ceque/khipu 研究、医药轮的现代整合现象等)', license: 'public-domain-summary' },
    { title: '研究伦理条目参照土著知识治理规范的一般原则', license: 'public-domain-summary' }
  ],
  lim_zh: ['不把不同原住民传统混合成一套占卜系统(文档6 明令)。', '在世传统的表述以"概览"为限,具体以社区自述为准。'],
  lim_en: ['No cross-tradition mashup.', 'Overview only.']
});

// ===================== F. 波斯/中东文献研究 + 阿拉伯点 =====================
const PERSIAN_TEXTS = [
  { k: 'abu-mashar', zh: '阿布·马沙尔(Abu Maʿshar al-Balkhi, 787-886, 巴尔赫/巴格达)', text: '《大导论》(Kitāb al-Mudkhal al-Kabīr)把占星术系统化引介,拉丁译本(Albumasar)深刻影响中世纪欧洲;其"行星会合与世代变迁"论是"大年/世代占星"的重要环节。' },
  { k: 'biruni', zh: '比鲁尼(al-Bīrūnī, 973-1048, 花剌子模)', text: '《古代诸国年表》(al-Āthār al-Bāqiya)系统比较各历法纪元(含前述埃及纳博纳萨尔纪元)——本站历法工具的思想源头之一;《占星术入门》(al-Tafhīm)是数学-天文-占星教学手册。' },
  { k: 'khayyam', zh: '海亚姆(Omar Khayyām, 1048-1131, 伊斯法罕)', text: '1079 年主持贾拉里历改革,以春分实测置闰,精度优于儒略历;本站 jalali-converter 采用的比拉什克 33 年周期是其算术近似。' },
  { k: 'ulugh-beg', zh: '乌鲁伯格(Uluġ Beg, 1394-1449, 撒马尔罕)', text: '《苏丹历表》(Zīj-i Sultānī)含 1018 颗恒星的实测星表与高精度行星表,撒马尔罕天文台半径 40 米六分仪是史上最大之一。' },
  { k: 'zij', zh: '历表(Zīj)传统', text: '从花剌子米 Zīj al-Sindhind(以印度 Sindhind 为底)到伊本·尤努斯、马拉盖天文台的图西 Couple,《zīj》是伊斯兰世界千年天文历算的载体文献形态。' }
];
W.register({
  id: 'persian-texts', tradition: 'persian', kind: 'knowledge', algoVersion: 'persian-texts-v1',
  name_zh: '波斯-伊斯兰天文文献研究', name_en: 'Persian-Islamic astronomy texts',
  desc_zh: '阿布·马沙尔/比鲁尼/海亚姆/乌鲁伯格与 zīj 历表传统:书目事实与学术地位概览,联动本站贾拉里历工具。',
  desc_en: 'Bibliographic study of the Persian-Islamic astronomical tradition.',
  input: [{ key: 'entry', type: 'select', label_zh: '条目', label_en: 'Entry', required: false, options: PERSIAN_TEXTS.map(e => ({ v: e.k, zh: e.zh.split('(')[0], en: e.k })) }],
  calc(inp) {
    if (!inp.entry) return { entries: PERSIAN_TEXTS.map(e => ({ k: e.k, zh: e.zh })) };
    const e = PERSIAN_TEXTS.find(x => x.k === inp.entry);
    if (!e) throw Object.assign(new Error('bad_entry'), { code: 400, api: 'invalid_input' });
    const out = { entry: e, statement_type: '历史文献记录(书目事实)' };
    if (e.k === 'khayyam') out.related_tool = 'jalali-converter';
    return out;
  },
  sources: [
    { title: '书目与生卒年依伊斯兰科学史通说(E. S. Kennedy 学派综述)', license: 'public-domain-summary' }
  ],
  lim_zh: ['为书目研究;原文的当代校勘本受版权保护,本站不收录全文。', '历史占星论说按"思想史对象"呈现,不作科学有效性声称。'],
  lim_en: ['Bibliographic only.', 'No efficacy claims.']
});

// 阿拉伯点(波斯-阿拉伯占星传统的真实公式):福点/灵点,昼夜有别
W.register({
  id: 'arabic-parts', tradition: 'persian-arabic', kind: 'analysis', algoVersion: 'arabic-parts-v1',
  name_zh: '阿拉伯点(福点/灵点)', name_en: 'Arabic parts (Fortune / Spirit)',
  desc_zh: '按波斯-阿拉伯占星传统公式计算福点(Pars Fortunae)与灵点(Pars Spiritus):昼盘 A+月-日 / 夜盘 A+日-月(灵点反之)。黄道度数为真实天文推算。',
  desc_en: 'Day/night formulas for the Parts of Fortune and Spirit on a real computed chart.',
  input: [
    { key: 'date', type: 'date', label_zh: '日期(公历)', label_en: 'Date', required: true },
    { key: 'time', type: 'time', label_zh: '时刻(当地钟点)', label_en: 'Time', required: true },
    { key: 'tz', type: 'number', label_zh: '时区(东正西负)', label_en: 'Timezone', required: true },
    { key: 'lat', type: 'number', label_zh: '纬度', label_en: 'Latitude', required: true },
    { key: 'lon', type: 'number', label_zh: '经度(东正)', label_en: 'Longitude', required: true }
  ],
  calc(inp) {
    const jd = WEST.birthJd(inp);            // 校验日期/时刻/地理并转 UT
    const g = WEST.vGeo(inp);
    const ch = WEST.chartAt(jd, g);
    const sun = ch.bodies.find(b => b.key === 'sun').lon;
    const moon = ch.bodies.find(b => b.key === 'moon').lon;
    const sunAlt = A.altitudeOf(sun, jd, g.lat, g.lon); // 太阳地平高度>0 即昼盘
    const isDay = sunAlt > 0;
    const asc = ch.asc;
    const fortune = isDay ? A.norm(asc + moon - sun) : A.norm(asc + sun - moon);
    const spirit = isDay ? A.norm(asc + sun - moon) : A.norm(asc + moon - sun);
    return {
      date: inp.date, time: inp.time, is_day_chart: isDay, sun_altitude_deg: +sunAlt.toFixed(2), asc_lon: ch.asc,
      part_of_fortune: +fortune.toFixed(2), fortune_sign_zh: WEST.SIGNS[Math.floor(fortune / 30)],
      part_of_spirit: +spirit.toFixed(2), spirit_sign_zh: WEST.SIGNS[Math.floor(spirit / 30)],
      formula_zh: isDay ? '昼盘:福点=上升+月-日;灵点=上升+日-月' : '夜盘:福点=上升+日-月;灵点=上升+月-日',
      note: '仅实现文献一致度最高的福点/灵点两式;其他阿拉伯点(Eros/Necessity 等)各家公式出入大,未列证不实现。'
    };
  },
  sources: [
    { title: '福点/灵点昼夜公式:托勒密《四书》III.18 与波拉斯(Paulus Alexandrinus)以降的波斯-阿拉伯传统', license: 'public-domain-summary' },
    { title: '星历:app/lib/astro.js 自研VSOP87简化/Meeus 算法', license: 'original' }
  ],
  lim_zh: ['点位的解读属占星传统,不是科学事实。', '部分现代占星家一律用昼式公式,本工具按古典昼夜分盘。'],
  lim_en: ['Interpretation is traditional, not scientific.', 'Classical day/night sect used.']
});

module.exports = { EGY_SYMBOLS, KYBALION, ALCHEMY, ADINKRA, YORUBA, AFRICA_COSMOS, NATIVE, PERSIAN_TEXTS };
