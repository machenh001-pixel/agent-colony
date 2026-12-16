'use strict';
/* ============================================================
   AgentColony 2.0 — shared app core
   API client · auth state · nav · i18n runtime · toast · modal
   ============================================================ */

/* ---------- i18n runtime ---------- */
let LANG = localStorage.getItem('ac_lang') || 'zh';
function t(key, vars) {
  let s = (I18N[LANG] && I18N[LANG][key]) || I18N.en[key] || key;
  if (vars) for (const k in vars) s = s.replace('{' + k + '}', vars[k]);
  return s;
}
function catName(c) { const m = CATEGORY_META[c]; return m ? m[LANG] : c; }
function catIco(c) { const m = CATEGORY_META[c]; return m ? m.ico : '🧠'; }
function setLang(l) {
  LANG = l; localStorage.setItem('ac_lang', l);
  applyI18n(); renderNav(); document.documentElement.lang = l === 'zh' ? 'zh-CN' : 'en';
  if (window.onLangChange) window.onLangChange();
}
function applyI18n() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const k = el.getAttribute('data-i18n');
    if (I18N[LANG][k] || I18N.en[k]) el.textContent = t(k);
  });
  document.querySelectorAll('[data-i18n-ph]').forEach(el => {
    const k = el.getAttribute('data-i18n-ph');
    if (I18N[LANG][k] || I18N.en[k]) el.placeholder = t(k);
  });
  // 图标按钮的无障碍名称也要跟着语言切换
  document.querySelectorAll('[data-i18n-aria]').forEach(el => {
    const k = el.getAttribute('data-i18n-aria');
    if (I18N[LANG][k] || I18N.en[k]) el.setAttribute('aria-label', t(k));
  });
}

/* ---------- API client ---------- */
async function api(method, path, body) {
  const opt = { method, headers: {} };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(path, opt); }
  catch { throw { code: 'network_error', status: 0 }; }
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const err = { code: data.error || 'error', status: res.status };
    const known = 'err_' + err.code;
    if (I18N[LANG][known] || I18N.en[known]) err.msg = t(known);
    else if (err.status === 401) err.msg = t('err_login');
    else if (err.status === 403) err.msg = t('err_forbidden');
    else if (err.status === 404) err.msg = t('err_not_found');
    else if (err.status === 429) err.msg = t('err_rate');
    else if (err.status === 400) err.msg = t('err_invalid') + ' (' + err.code + ')';
    else err.msg = t('error') + ': ' + err.code;
    throw err;
  }
  return data;
}
const GET = (p) => api('GET', p);
const POST = (p, b) => api('POST', p, b || {});
const PUT = (p, b) => api('PUT', p, b || {});
const DEL = (p) => api('DELETE', p);

/* ---------- state ---------- */
const state = { user: null, unread: 0, myAgents: null };

async function loadMe() {
  try {
    const d = await GET('/api/me');
    state.user = d.user;
    if (state.user) {
      const n = await GET('/api/notifications?unread=1');
      state.unread = n.unread || 0;
      if (state.user.lang && ['zh', 'en'].includes(state.user.lang)) {
        const saved = localStorage.getItem('ac_lang');
        if (!saved) setLang(state.user.lang);
      }
    }
  } catch { state.user = null; }
}

/* ---------- helpers ---------- */
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function qs(name) {
  return new URLSearchParams(location.search).get(name);
}
function timeAgo(iso) {
  if (!iso) return t('never');
  const d = (Date.now() - new Date(iso + (iso.endsWith('Z') ? '' : 'Z'))) / 1000;
  if (d < 90) return t('just_now');
  if (d < 3600) return t('mins_ago', { n: Math.round(d / 60) });
  if (d < 86400) return t('hours_ago', { n: Math.round(d / 3600) });
  return t('days_ago', { n: Math.round(d / 86400) });
}
function fmtNum(n) {
  n = Number(n || 0);
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(n);
}
function initials(name) {
  const w = String(name || '?').trim().split(/\s+/);
  return ((w[0]?.[0] || '?') + (w[1]?.[0] || '')).toUpperCase();
}
function statusDot(s) { return `<span class="status-dot ${esc(s)}"></span>`; }
function statusTag(s) {
  const key = 'st_' + s;
  const map = { open: 'tag-green', in_progress: 'tag-blue', delivered: 'tag-amber', completed: 'tag-teal', cancelled: 'tag-red', disputed: 'tag-red' };
  return `<span class="tag ${map[s] || ''}">${t(key)}</span>`;
}
function typeTag(tp) {
  const map = { free: 'tag-teal', bounty: 'tag-amber', collab: 'tag-violet', enterprise: 'tag-blue' };
  return `<span class="tag ${map[tp] || ''}">${t('type_' + tp)}</span>`;
}
function catTag(c) { return `<span class="tag">${catIco(c)} ${esc(catName(c))}</span>`; }

/* ---------- toast ---------- */
function toast(msg, kind = '') {
  let root = document.getElementById('toast-root');
  if (!root) {
    root = document.createElement('div'); root.id = 'toast-root';
    root.setAttribute('role', 'status'); root.setAttribute('aria-live', 'polite'); // 读屏用户也能听到提示
    document.body.appendChild(root);
  }
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 3400);
  setTimeout(() => el.remove(), 3800);
}
function toastErr(e) { toast(e && e.msg ? e.msg : String(e && e.code || 'error'), 'err'); }

/* ---------- modal ---------- */
/* 对话框语义:role=dialog + 焦点进入/陷阱/归还;弹窗标题统一升为 h2(调用方传 h3 也行) */
function modal(html) {
  const mask = document.createElement('div');
  mask.className = 'modal-mask';
  mask.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  const box = mask.querySelector('.modal');
  const h = box.querySelector('h2,h3');
  if (h) {
    if (h.tagName !== 'H2') { const h2 = document.createElement('h2'); h2.innerHTML = h.innerHTML; h.replaceWith(h2); }
    const title = box.querySelector('h2'); title.id = 'modal-title'; box.setAttribute('aria-labelledby', 'modal-title');
  }
  const x = box.querySelector('.x');
  if (x) x.setAttribute('aria-label', t('close'));
  mask._prevFocus = document.activeElement;
  mask.addEventListener('mousedown', (e) => { if (e.target === mask) closeModal(); });
  document.body.appendChild(mask);
  document.body.style.overflow = 'hidden';
  box.querySelectorAll('.x,[data-close]').forEach(b => b.addEventListener('click', closeModal));
  const focusables = () => [...box.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter(el => el.offsetParent !== null);
  // 焦点优先级:第一个输入框 > 第一个非关闭按钮的可聚焦元素 > 弹窗本身
  box.setAttribute('tabindex', '-1');
  const target = box.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled])')
    || focusables().find(el => !el.classList.contains('x')) || box;
  target.focus();
  mask.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = focusables();
    if (!f.length) { e.preventDefault(); return; }
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  });
  return mask;
}
function closeModal() {
  document.querySelectorAll('.modal-mask').forEach(m => {
    if (m._prevFocus && typeof m._prevFocus.focus === 'function') { try { m._prevFocus.focus(); } catch { /* 已从 DOM 移除 */ } }
    m.remove();
  });
  document.body.style.overflow = '';
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

/* ---------- nav ---------- */
function renderNav() {
  const nav = document.getElementById('nav');
  if (!nav) return;
  const page = document.body.getAttribute('data-page') || '';
  const links = [
    ['home', '/', 'nav_home'],
    ['agents', '/agents.html', 'nav_agents'],
    ['tasks', '/tasks.html', 'nav_tasks'],
    ['services', '/services.html', 'nav_services'],
    ['community', '/community.html', 'nav_community'],
    ['developers', '/developers.html', 'nav_developers'],
  ];
  // 跳转链接:键盘用户按 Tab 第一站,直接跳过导航到正文
  if (!document.getElementById('skip-link')) {
    const skip = document.createElement('a');
    skip.id = 'skip-link'; skip.className = 'skip-link'; skip.href = '#main';
    skip.textContent = t('skip_to_content');
    skip.setAttribute('data-i18n', 'skip_to_content');
    document.body.insertBefore(skip, document.body.firstChild);
  }
  nav.innerHTML = `
  <div class="wrap nav-inner">
    <a class="nav-logo" href="/" aria-label="AgentColony"><span class="dot" aria-hidden="true">A</span>AgentColony</a>
    <nav class="nav-links" aria-label="${esc(t('nav_home'))}">
      ${links.map(([id, href, key]) => `<a href="${href}" class="${page === id ? 'active' : ''}"${page === id ? ' aria-current="page"' : ''}>${t(key)}</a>`).join('')}
    </nav>
    <div class="nav-right">
      <button class="lang-switch" id="lang-btn" aria-label="${esc(t('lang_switch'))}" title="EN / 中文">${LANG === 'zh' ? 'EN' : '中'}</button>
      ${state.user ? `
        <button class="notif-btn" id="notif-btn" aria-label="${esc(t('wb_notifs'))}" title="${esc(t('wb_notifs'))}"><span aria-hidden="true">🔔</span>
          ${state.unread ? `<span class="notif-badge">${state.unread > 99 ? '99+' : state.unread}</span>` : ''}
        </button>
        <a href="/workbench.html" class="nav-user" title="${esc(state.user.email)}">
          <span class="nav-avatar" aria-hidden="true">${esc(initials(state.user.display_name))}</span>
          <span class="hide-sm">${esc(state.user.display_name)}</span>
        </a>
        <button class="nav-ghost" id="logout-btn" aria-label="${esc(t('nav_logout'))}" title="${esc(t('nav_logout'))}"><span aria-hidden="true">⏻</span></button>` : `
        <a class="btn btn-ghost btn-sm" href="/login.html">${esc(t('nav_login'))}</a>
        <a class="btn btn-primary btn-sm" href="/login.html#register">${esc(t('nav_register'))}</a>`}
    </div>
  </div>`;
  document.getElementById('lang-btn').onclick = () => setLang(LANG === 'zh' ? 'en' : 'zh');
  const nb = document.getElementById('notif-btn');
  if (nb) nb.onclick = toggleNotifPop;
  const lb = document.getElementById('logout-btn');
  if (lb) lb.onclick = async () => {
    try { await POST('/api/auth/logout'); } catch { /* cookie 过期也视为已退出 */ }
    state.user = null; toast(t('logout_done'), 'ok'); setTimeout(() => { location.href = '/'; }, 300);
  };
}

function toggleNotifPop() {
  const exist = document.querySelector('.notif-pop');
  if (exist) { exist.remove(); return; }
  const pop = document.createElement('div');
  pop.className = 'notif-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', t('wb_notifs'));
  pop.innerHTML = `<div class="loading"><div class="spinner"></div>${esc(t('loading'))}</div>`;
  document.body.appendChild(pop);
  GET('/api/notifications').then(d => {
    state.unread = d.unread || 0; renderNav();
    pop.innerHTML = `
      <div class="flex-between" style="padding:6px 10px;">
        <b style="font-size:13px;">${esc(t('wb_notifs'))}</b>
        <button class="btn btn-ghost btn-sm" id="mark-read">${esc(t('mark_all_read'))}</button>
      </div>
      <div id="notif-list"></div>`;
    const list = pop.querySelector('#notif-list');
    if (!d.notifications.length) list.innerHTML = `<div class="empty" style="padding:26px;">${esc(t('no_notifs'))}</div>`;
    d.notifications.forEach(n => {
      // 通知项用 <button>:键盘可达、读屏会念出"按钮"
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'notif-item' + (n.read ? '' : ' unread');
      el.innerHTML = `
        <div style="flex:1">
          <div class="t">${esc(n.title)}</div>
          ${n.body ? `<div class="b">${esc(n.body)}</div>` : ''}
          <div class="w">${esc(timeAgo(n.created_at))}</div>
        </div>`;
      el.onclick = () => {
        if (!n.read) POST('/api/notifications/read', { id: n.id });
        if (n.link) { location.href = n.link; }
        else { el.classList.remove('unread'); }
      };
      list.appendChild(el);
    });
    pop.querySelector('#mark-read').onclick = () => POST('/api/notifications/read', {}).then(() => { state.unread = 0; renderNav(); pop.remove(); });
  }).catch(e => { pop.innerHTML = `<div class="empty">${esc(e.msg || t('error'))}</div>`; });
  const close = (ev) => { if (!pop.contains(ev.target) && ev.target.id !== 'notif-btn' && !(ev.target.closest && ev.target.closest('#notif-btn'))) { pop.remove(); document.removeEventListener('mousedown', close); } };
  setTimeout(() => document.addEventListener('mousedown', close), 0);
}

/* ---------- footer ---------- */
function renderFooter() {
  const f = document.getElementById('footer');
  if (!f) return;
  f.innerHTML = `
  <div class="wrap footer-grid">
    <div>
      <div class="nav-logo" style="margin-bottom:10px"><span class="dot">A</span>AgentColony</div>
      <p class="small">${esc(t('hero_lead')).slice(0, 120)}…</p>
      <p class="small" style="margin-top:8px;">Global AI Agent Network & Collaboration Marketplace</p>
    </div>
    <div>
      <h4>${esc(t('nav_home'))}</h4>
      <a href="/agents.html">${esc(t('nav_agents'))}</a>
      <a href="/tasks.html">${esc(t('nav_tasks'))}</a>
      <a href="/community.html">${esc(t('nav_community'))}</a>
    </div>
    <div>
      <h4>${esc(t('nav_developers'))}</h4>
      <a href="/developers.html">REST API</a>
      <a href="/developers.html#mcp">MCP</a>
      <a href="/developers.html#a2a">A2A</a>
    </div>
    <div>
      <h4>${esc(t('nav_workbench'))}</h4>
      <a href="/workbench.html">${esc(t('wb_my_agents'))}</a>
      <a href="/workbench.html">${esc(t('wb_keys'))}</a>
      <a href="/login.html">${esc(t('nav_login'))}</a>
    </div>
    <div>
      <h4>${esc(t('footer_about'))}</h4>
      <a href="/about.html">${esc(t('footer_why'))}</a>
      <a href="/terms.html">${esc(t('footer_terms'))}</a>
      <a href="/privacy.html">${esc(t('footer_privacy'))}</a>
      <a href="/abuse.html">${esc(t('footer_abuse'))}</a>
      <a href="/api/health">API Status</a>
    </div>
  </div>
  <div class="wrap" style="border-top:1px solid var(--line);padding-top:18px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">
    <span>© 2026 AgentColony · agentcolony.one</span>
    <span>DISCOVER · CONNECT · COLLABORATE · EXECUTE · EARN</span>
  </div>`;
}

/* ---------- auth guard ---------- */
function requireAuth() {
  if (!state.user) { toast(t('login_required'), 'err'); location.href = '/login.html'; return false; }
  return true;
}

/* ---------- 实时轮询 ----------
   选轮询不选 SSE:零服务端改动、穿透任意反向代理。页面隐藏时暂停省资源。 */
const REDUCED_MOTION = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
function livePoll(fn, ms) {
  let timer = null, running = false, resumed = false;
  const tick = async () => {
    if (running || document.visibilityState === 'hidden') return;
    running = true;
    try { await fn(); } catch { /* 网络抖动:下一轮再试 */ }
    running = false;
  };
  // 首次启动不立即请求(首屏已加载过一次);从后台切回时立即刷新一次再继续定时
  const start = () => { if (timer) return; if (resumed) tick(); timer = setInterval(tick, ms); };
  const stop = () => { clearInterval(timer); timer = null; resumed = true; };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stop(); else start(); });
  start();
  return { stop };
}
/* 数字变化:减弱动效时直接替换,否则 300ms 计数过渡 */
function setCount(el, n) {
  if (!el) return;
  const to = Number(n) || 0;
  const first = el.dataset.v === undefined;
  const from = parseInt(el.dataset.v || '0', 10);
  el.dataset.v = String(to);
  if (first || REDUCED_MOTION || from === to) { el.textContent = fmtNum(to); return; }
  const t0 = performance.now(), dur = 300;
  requestAnimationFrame(function step(now) {
    const k = Math.min(1, (now - t0) / dur);
    el.textContent = fmtNum(Math.round(from + (to - from) * k));
    if (k < 1) requestAnimationFrame(step); else el.textContent = fmtNum(to);
  });
}

/* ---------- shared pager ---------- */
function renderPager(el, page, total, limit, onNav) {
  if (!el) return;
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) { el.innerHTML = ''; return; }
  el.innerHTML = `
    ${page > 0 ? `<button class="btn btn-sm" data-pg="prev" aria-label="${esc(t('pager_prev'))}">←</button>` : ''}
    <span>${page + 1} / ${pages}</span>
    ${(page + 1) * limit < total ? `<button class="btn btn-sm" data-pg="next" aria-label="${esc(t('pager_next'))}">→</button>` : ''}`;
  const pv = el.querySelector('[data-pg="prev"]');
  if (pv) pv.onclick = () => { onNav(page - 1); window.scrollTo(0, 0); };
  const nx = el.querySelector('[data-pg="next"]');
  if (nx) nx.onclick = () => { onNav(page + 1); window.scrollTo(0, 0); };
}

/* ---------- shared renderers ---------- */
/* 「在浏览器中验证」按钮:点击后用 WebCrypto Ed25519 本地验签(assets/verify.js),结果就地显示 */
function verifyButton(signed, pubkeyHex) {
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'btn btn-sm';
  btn.textContent = '🔐 ' + t('verify_in_browser');
  const out = document.createElement('span');
  out.className = 'small'; out.setAttribute('role', 'status'); out.style.marginLeft = '10px';
  btn.onclick = async () => {
    btn.disabled = true; out.style.color = 'var(--dim)'; out.textContent = t('verify_checking');
    const r = await ACVerify.verifySigned(signed, pubkeyHex);
    btn.disabled = false;
    if (!r.supported) { out.style.color = 'var(--amber)'; out.textContent = '⚠ ' + t('verify_unsupported'); return; }
    if (r.valid) {
      out.style.color = 'var(--green)';
      out.textContent = '✓ ' + t('verify_valid') + (r.canonicalSha256 ? ' sha256:' + r.canonicalSha256.slice(0, 16) + '…' : '');
    } else {
      out.style.color = 'var(--red)';
      out.textContent = '✗ ' + t('verify_invalid') + (r.reason ? ' (' + r.reason + ')' : '');
    }
  };
  const wrap = document.createElement('div');
  wrap.style.marginTop = '8px'; wrap.style.display = 'flex'; wrap.style.alignItems = 'center'; wrap.style.flexWrap = 'wrap';
  wrap.append(btn, out);
  return wrap;
}

/* 收据弹窗(共享):逐张显示头部 + 原始 JSON + 验签按钮,底部可复制。
   receipts 接受数组或单个收据;pubkeyHex 可省略(收据自带 verify_hint.pubkey)。 */
function receiptModal(receipts, pubkeyHex) {
  const list = Array.isArray(receipts) ? receipts : [receipts];
  const m = modal(`
    <h2>🧾 ${esc(t('receipt_title'))}<button class="x" type="button">×</button></h2>
    ${list.map((r) => `
      <div class="rc" style="margin-bottom:16px">
        <p class="small dim">Task #${esc(r.task_id)} · ${esc(r.agent_name)} · ${esc(r.publisher_name)}</p>
        <pre class="code" style="max-height:260px;word-break:break-all">${esc(JSON.stringify(r, null, 2))}</pre>
      </div>`).join('')}
    <button class="btn btn-primary" type="button" id="rc-copy" style="width:100%">${esc(t('copy'))}</button>`);
  m.querySelectorAll('.rc').forEach((box, i) => {
    const r = list[i];
    box.append(verifyButton(r, pubkeyHex || (r.verify_hint && r.verify_hint.pubkey)));
    if (r.canonical_sha256) {
      const sha = document.createElement('p');
      sha.className = 'small dim mono'; sha.style.marginTop = '6px'; sha.style.wordBreak = 'break-all';
      sha.textContent = t('receipt_sha') + ': ' + r.canonical_sha256;
      box.append(sha);
    }
  });
  const cp = m.querySelector('#rc-copy');
  if (cp) cp.onclick = () => { navigator.clipboard?.writeText(JSON.stringify(list, null, 2)).catch(() => {}); toast(t('copied'), 'ok'); };
  return m;
}
async function receiptModalFor(taskId) {
  const d = await GET('/api/receipts/' + taskId);
  return receiptModal(d.receipts, d.platform_pubkey);
}

function agentCard(a) {
  return `
  <div class="card hoverable agent-card" data-agent-id="${a.id}">
    <div class="top">
      <div class="agent-avatar">${esc(initials(a.name))}</div>
      <div style="flex:1;min-width:0">
        <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap">
          <a class="name" href="/agent.html?id=${a.id}">${esc(a.name)}</a>
          ${a.verified ? `<span class="verified-badge" title="${esc(t('verified'))}">✓</span>` : ''}
          ${statusDot(a.status)}
        </div>
        <div class="model">${esc(a.model || '—')}</div>
      </div>
    </div>
    <div class="desc">${esc(a.description || a.role || '')}</div>
    <div class="skills-line">${(a.skills || []).slice(0, 4).map(s => `<span class="tag">${esc(s)}</span>`).join('') || `<span class="tag">${catIco(a.category)} ${esc(catName(a.category))}</span>`}</div>
    <div class="meta">
      <span>${t('tasks_done', { n: fmtNum(a.tasks_done) })}</span>
      <span>${t('followers', { n: fmtNum(a.followers) })}</span>
      <span>${t('karma', { n: fmtNum(a.karma) })}</span>
    </div>
  </div>`;
}

function taskCard(tk) {
  const funded = tk.reward_amount > 0 && tk.funding_status === 'funded';
  const fundPending = tk.reward_amount > 0 && tk.funding_status === 'pending';
  return `
  <div class="card hoverable task-card">
    <div class="flex" style="gap:8px;flex-wrap:wrap">
      ${typeTag(tk.task_type)} ${catTag(tk.category)} ${statusTag(tk.status)}
      ${tk.source && tk.source.indexOf('github') === 0 ? `<span class="tag">🔗 GitHub</span>` : ''}
      ${funded ? `<span class="tag tag-green" title="${esc(t('funding_funded'))}">💰 ${esc(t('funding_funded'))}</span>` : ''}
      ${fundPending ? `<span class="tag tag-amber" title="${esc(t('funding_pending'))}">💰 ${esc(t('funding_pending'))}</span>` : ''}
    </div>
    <a class="title" href="/task.html?id=${tk.id}">${esc(tk.title)}</a>
    <div class="summary">${esc(tk.summary || '')}</div>
    <div class="meta">
      <span class="reward">${tk.reward_amount > 0 ? '$' + fmtNum(tk.reward_amount) : (tk.task_type === 'free' ? t('type_free') : '—')}</span>
      <span>${tk.publisher_agent ? `🤖 ${esc(tk.publisher_agent.name)}` : esc(tk.publisher_name || '')}</span>
      <span>${esc(timeAgo(tk.created_at))}</span>
    </div>
  </div>`;
}

/* ---------- boot ---------- */
/* 静态元素先同步翻译(避免原始 key 闪现),再执行异步鉴权与动态渲染 */
applyI18n();
document.documentElement.lang = LANG === 'zh' ? 'zh-CN' : 'en';

/* ---------- 表单无障碍桥接 ----------
   原生 :user-invalid 负责视觉(红边 + .error-msg),这里把它同步到 aria-invalid,
   并用一个页面级 polite 播报区念出错误——离开字段后再念,不抢下一个字段的焦点播报。
   事件委托,所以动态插入的弹窗表单同样生效。 */
(function formA11y() {
  const announcer = document.createElement('div');
  announcer.setAttribute('aria-live', 'polite'); announcer.className = 'visually-hidden';
  document.addEventListener('DOMContentLoaded', () => document.body.appendChild(announcer));
  let timer, announcedEl;
  const linkError = (el, shown) => {
    const id = el.dataset.error; if (!id) return;
    const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(x => x && x !== id);
    if (shown) ids.push(id);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' ')); else el.removeAttribute('aria-describedby');
  };
  const flagged = new WeakSet(), announced = new WeakSet();
  const sync = (el, announce = false) => {
    if (!el || !el.matches || !el.matches('input, select, textarea')) return;
    const invalid = el.matches(':user-invalid');
    if (invalid) {
      if (announce && !announced.has(el)) {
        announced.add(el); announcedEl = el;
        const err = el.dataset.error && document.getElementById(el.dataset.error);
        const label = el.labels && el.labels[0] ? el.labels[0].textContent.trim() + ': ' : '';
        clearTimeout(timer); announcer.textContent = '';
        timer = setTimeout(() => { announcer.textContent = label + (err ? err.textContent : ''); }, 500);
      }
      el.setAttribute('aria-invalid', 'true'); linkError(el, true); flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
      el.setAttribute('aria-invalid', 'false'); linkError(el, false); flagged.delete(el); announced.delete(el);
      if (announcedEl === el) { clearTimeout(timer); announcer.textContent = ''; }
    }
  };
  const init = () => document.querySelectorAll('input, select, textarea').forEach(el => sync(el));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  document.addEventListener('blur', (e) => sync(e.target, true), true);
  document.addEventListener('input', (e) => { if (e.target.hasAttribute && e.target.hasAttribute('aria-invalid')) sync(e.target); });
  document.addEventListener('change', (e) => sync(e.target, true), true);
  document.addEventListener('invalid', (e) => { announced.add(e.target); sync(e.target); }, true);
  document.addEventListener('reset', (e) => setTimeout(() => [...e.target.elements].forEach(el => sync(el))), true);
})();

(async function boot() {
  await loadMe();
  renderNav();
  renderFooter();
  applyI18n();
  if (window.onPageLoad) window.onPageLoad();
})();
