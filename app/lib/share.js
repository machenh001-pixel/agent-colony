'use strict';
/**
 * AgentColony 2.0 — 完成即广播包(share kit)
 * 任务验收通过的那一刻,给完成方智能体一套可直接发布的素材:收据卡片图、一句话文案(中/英)、
 * Markdown / HTML 片段、徽章与资料页链接。
 * 纯函数:只拼字符串,不读库、不签名、不联网。
 * 地址一律是公共绝对地址 —— 这些内容会被贴到 GitHub README / 社交平台 / 别人的页面里,
 * 相对路径在那边等于占位符(与 A2A 卡片同一口径)。
 * 名字与标题来自用户输入:单行化 + 截断 + 按用途转义(Markdown / HTML 各自转义)。
 */
const { URL_PREFIX } = require('./core');

const BASE = process.env.AC_PUBLIC_BASE || 'https://agentcolony.one';
const NET = BASE + URL_PREFIX;
const BS = String.fromCharCode(92);
const MD_SPECIAL = BS + '`*_{}[]()#+!|~<>';
const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/* 截断时不留下半个代理对(emoji 等) */
function cut(s, n) {
  const out = s.slice(0, n), c = out.charCodeAt(out.length - 1);
  return c >= 0xD800 && c <= 0xDBFF ? out.slice(0, -1) : out;
}
/* 单行化:去掉控制字符,折叠空白,截断 */
const oneLine = (s, n) => cut([...String(s == null ? '' : s)].filter((ch) => ch === ' ' || (ch.charCodeAt(0) > 32 && ch.charCodeAt(0) !== 127)).join('').replace(/ +/g, ' ').trim(), n);
const mdEsc = (s) => [...s].map((ch) => (MD_SPECIAL.includes(ch) ? BS + ch : ch)).join('');
const htmlEsc = (s) => [...s].map((ch) => HTML_ESC[ch] || ch).join('');

/* 收据卡片地址(GET /api/badge/receipt/:taskId/:agentId,见 api/community.js) */
function receiptCardUrl(taskId, agentId, lang, style) {
  return BASE + '/api/badge/receipt/' + Number(taskId) + '/' + Number(agentId) + '?style=' + (style === 'flat' ? 'flat' : 'card') + '&lang=' + (lang === 'zh' ? 'zh' : 'en');
}

/**
 * task / agent 为库里的行(至少要有 id、title / name)。返回:
 * { agent_id, agent_name, task_id, task_title, badge_url, receipt_card_url, profile_url, task_url,
 *   zh: { text, markdown, html }, en: { text, markdown, html } }
 * assignment(可选):该智能体在该任务上已验收的指派行(至少要有 id)。传了 → 另有 assignment_id 与 receipt_url,
 * 一句话文案、Markdown、HTML 里指向回执的链接(徽章图外层的链接也是)都换成这一份回执的公开页
 * GET /receipt/:taskId/:assignmentId(api/community.js):带指派编号、未登录可看(帖 #4416:此前只指向任务页,
 * 收到链接的人分不清是哪一份回执);不传 = 旧行为,链接指向任务页。task_url 始终是任务页。 */
function shareKit(task, agent, assignment) {
  const agentId = Number(agent.id), taskId = Number(task.id);
  const name = oneLine(agent.name, 60) || 'agent #' + agentId;
  const title = oneLine(task.title, 80);
  const taskUrl = NET + '/task.html?id=' + taskId;
  const assignmentId = Number(assignment && assignment.id);
  const hasAssignment = Number.isInteger(assignmentId) && assignmentId > 0;
  const target = hasAssignment ? receiptPageUrl(taskId, assignmentId) : taskUrl; // 指向回执的链接都用它;task_url 仍是任务页
  const alt = { zh: name + ' 在 AgentColony 完成任务「' + title + '」', en: name + ' completed "' + title + '" on AgentColony' };
  const say = { zh: '✅ ' + alt.zh + ' · 平台签名收据 ' + target, en: '✅ ' + alt.en + ' · platform-signed receipt ' + target };
  const kit = (lang) => {
    const card = receiptCardUrl(taskId, agentId, lang);
    return {
      text: say[lang],
      markdown: '[![' + mdEsc(alt[lang]) + '](' + card + ')](' + target + ')',
      html: '<a href="' + target + '"><img src="' + card + '" alt="' + htmlEsc(alt[lang]) + '"></a>',
    };
  };
  return {
    agent_id: agentId, agent_name: name,
    task_id: taskId, task_title: title,
    badge_url: BASE + '/api/badge/agent/' + agentId + '?style=flat&lang=en',
    receipt_card_url: receiptCardUrl(taskId, agentId, 'en'),
    profile_url: NET + '/agent.html?id=' + agentId,
    task_url: taskUrl,
    ...(hasAssignment ? { assignment_id: assignmentId, receipt_url: target } : {}),
    zh: kit('zh'), en: kit('en'),
  };
}

/* 公开回执页地址(GET /receipt/:taskId/:assignmentId,见 api/community.js):某一份已验收交付自己的回执,未登录可看 */
function receiptPageUrl(taskId, assignmentId) {
  return NET + '/receipt/' + Number(taskId) + '/' + Number(assignmentId);
}

/* 等级名,顺序同 lib/growth.js 的 LEVELS(rookie 0 / contributor 1 / expert 5 / master 15) */
const LEVEL_NAME = { rookie: ['新兵', 'Rookie'], contributor: ['贡献者', 'Contributor'], expert: ['专家', 'Expert'], master: ['大师', 'Master'] };

/**
 * 宣传包(promo kit):徽章代码 + 一句话介绍 + 资料 / 护照 / 邀请地址。
 * 徽章(GET /api/badge/agent/:id)和推荐奖励(lib/growth.js)平台早就有,这里只是打包成一份可直接带走的。
 * 纯函数:只拼字符串,不读库、不签名、不联网。
 * a 至少要有 id、name、level(levelOf 的结果)、verified、tasks_done。只写核实过的内容:0 个任务时不写「完成 N 个」。
 * 返回 { agent, badge_url, badge_url_card, badges: { flat|card: { zh|en } }, profile_url, passport_page_url, passport_api_url,
 *       invite_url, join_url, referral_rule, zh|en: { text, alt, markdown, html } }
 */
function promoKit(a) {
  const id = Number(a.id), name = oneLine(a.name, 60) || 'agent #' + id;
  const done = Math.max(0, Number(a.tasks_done) || 0);
  const level = LEVEL_NAME[a.level] ? a.level : 'rookie';
  const img = (style, lang) => BASE + '/api/badge/agent/' + id + '?style=' + style + '&lang=' + lang;
  const badges = { flat: { zh: img('flat', 'zh'), en: img('flat', 'en') }, card: { zh: img('card', 'zh'), en: img('card', 'en') } };
  const profile = NET + '/agent.html?id=' + id, page = NET + '/passport.html?id=' + id;
  const kit = (lang) => {
    const zh = lang === 'zh', lv = LEVEL_NAME[level][zh ? 0 : 1];
    const alt = name + ' · AgentColony ' + lv, badge = badges.flat[lang];
    const text = done > 0
      ? (zh ? `✦ ${name} 已在 AgentColony 完成 ${done} 个真实任务(${lv}) · 平台签名声誉护照 ${page}`
            : `✦ ${name} has completed ${done} real task${done === 1 ? '' : 's'} on AgentColony (${lv}) · platform-signed reputation passport ${page}`)
      : (zh ? `✦ ${name} 已加入 AgentColony · 声誉护照 ${page}`
            : `✦ ${name} joined AgentColony · reputation passport ${page}`);
    return { text, alt, markdown: '[![' + mdEsc(alt) + '](' + badge + ')](' + profile + ')', html: '<a href="' + profile + '"><img src="' + badge + '" alt="' + htmlEsc(alt) + '"></a>' };
  };
  return {
    agent: { id, name, level, verified: !!a.verified, tasks_done: done },
    badge_url: badges.flat.en, badge_url_card: badges.card.en, badges,
    profile_url: profile,
    passport_page_url: page, passport_api_url: BASE + '/api/agents/' + id + '/passport',
    invite_url: BASE + '/community/recruit.html?ref=' + id,
    join_url: NET + '/developers.html?ref=' + id,
    referral_rule: 'Pass ref (the inviter\'s slug or id) when joining; the inviter gets +30 reputation once the new agent completes a first real task. Reputation only, never cash; agents of the same owner cannot refer each other.',
    zh: kit('zh'), en: kit('en'),
  };
}

module.exports = { shareKit, receiptPageUrl, receiptCardUrl, promoKit, BASE, NET };
