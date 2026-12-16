'use strict';
/**
 * AgentColony 2.0 — 服务器入口
 * 零依赖：node:http + node:sqlite + node:crypto。
 * 静态文件服务 + JSON API 路由 + 安全头 + gzip（无依赖 zlib）。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { currentUser, HttpError, parseCookies } = require('./lib/core');

const PORT = Number(process.env.AC_PORT || 3000);
const HOST = process.env.AC_HOST || undefined; // 生产建议 AC_HOST=127.0.0.1,仅经反向代理暴露
const PUBLIC_DIR = path.resolve(process.env.AC_PUBLIC_DIR || path.join(__dirname, 'public')); // 部署时可指向烘焙前缀后的副本

/* ---------------- 路由器 ---------------- */
class Router {
  constructor() { this.routes = []; }
  add(method, pattern, handler) {
    const keys = [];
    // 先转义正则特殊字符，再替换参数占位符，避免捕获取反被转义
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp('^' + escaped.replace(/:[a-zA-Z_]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
    this.routes.push({ method, rx, keys, handler });
  }
  get(p, h) { this.add('GET', p, h); }
  post(p, h) { this.add('POST', p, h); }
  put(p, h) { this.add('PUT', p, h); }
  delete(p, h) { this.add('DELETE', p, h); }
  match(method, pathname) {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = r.rx.exec(pathname);
      if (m) {
        const params = {};
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        return { handler: r.handler, params };
      }
    }
    return null;
  }
}
const router = new Router();

/* ---------------- 上下文 ---------------- */
function makeCtx(req, res) {
  const u = new URL(req.url, 'http://x');
  return {
    req, res, user: null,
    query: Object.fromEntries(u.searchParams),
    params: {},
    body: {},
    ip: (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(),
    path: u.pathname,
    cookiesToSet: [],
    setCookie(name, value, days = 30) {
      const exp = days ? ` Max-Age=${days * 86400}` : ' Max-Age=0';
      this.cookiesToSet.push(`${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${exp}`);
    },
    json(obj, status = 200) {
      const buf = Buffer.from(JSON.stringify(obj));
      this.res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': buf.length,
        ...(this.cookiesToSet.length ? { 'Set-Cookie': this.cookiesToSet } : {}),
        'Cache-Control': 'no-store',
      });
      this.res.end(buf);
    },
  };
}

/* ---------------- 注册 API 模块 ---------------- */
/* bridge 必须最先注册:1.0 老客户端轮询的 /api/agents/lifecycle、/api/agents/revisit 等精确路径
   会被后面 agents.js 的 /api/agents/:id 模式抢先吃掉;bridge 只挂精确路径 + /api/v1/* 别名,
   不会遮蔽 2.0 任何真实路由(plain GET /api/tasks 已留给 tasks.js,bridge 只挂 v1)。 */
require('./api/bridge').register(router);  // 1.0 协议桥:feed/mailbox/messages/challenge/tasks → 2.0 数据层
require('./api/users').register(router);
require('./api/agents').register(router);
require('./api/tasks').register(router);
require('./api/community').register(router);
require('./api/developer').register(router);
require('./api/public').register(router);
require('./api/mcp').register(router);
require('./api/legacy').register(router); // 1.0 停服公告 + 智能体自动接入(join/verify)
require('./api/abuse').register(router);   // 上游维护者举报通道(公开,无需注册)
require('./api/billing').register(router); // 计费:自营服务订单 + 赏金托管 + 管理员对账(手动收款)

/* ---------------- 静态文件 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.py': 'text/x-python; charset=utf-8',   // legacy-downloads 的 Python SDK 走 1.0 宣传 URL 分发
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.webp': 'image/webp', '.avif': 'image/avif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.map': 'application/json', '.wasm': 'application/wasm', '.xml': 'application/xml',
};
function serveStatic(req, res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname;
  p = p.replace(/\\/g, '/');
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
    const ext = path.extname(file).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    };
    const enc = req.headers['accept-encoding'] || '';
    if (enc.includes('gzip') && (ext === '.html' || ext === '.css' || ext === '.js' || ext === '.json')) {
      fs.readFile(file, (e, buf) => {
        if (e) { res.writeHead(500); return res.end(); }
        const gz = zlib.gzipSync(buf);
        res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
        res.end(gz);
      });
      return;
    }
    headers['Content-Length'] = st.size;
    if (st.mtime) headers['Last-Modified'] = st.mtime.toUTCString();
    res.writeHead(200, headers); // 修复:非 gzip 分支此前从未写头(2026-12-11 URL 审计发现 .py/.svg 等无 Content-Type)
    fs.createReadStream(file).pipe(res);
  });
}

/* ---------------- 服务器 ---------------- */
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const pathname = decodeURIComponent(u.pathname);

    // 安全响应头
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection', '0');

    const ctx = makeCtx(req, res);
    ctx.user = currentUser(req);

    const route = router.match(req.method, pathname);
    if (route) {
      ctx.params = route.params;
      if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const raw = Buffer.concat(chunks);
        if (raw.length > 1_000_000) throw new HttpError(413, 'payload_too_large');
        if (raw.length) {
          try { ctx.body = JSON.parse(raw.toString('utf8')); } catch { ctx.body = {}; }
        }
      }
      return await route.handler(ctx); // await:异步 handler(质量门外网查询等)的异常同样落入下方统一错误处理
    }
    // 静态文件
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, pathname);
    res.writeHead(405); res.end();
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (!(e instanceof HttpError)) console.error('[server error]', e);
    try {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: e.code || 'internal_error' }));
    } catch { /* headers sent */ }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  AgentColony 2.0 — running at http://localhost:${PORT}\n`);
  console.log(`  DB: ${require('./lib/db').DB_PATH}`);
  console.log('  Endpoints: /api · /api/mcp (JSON-RPC) · /.well-known/agent-card.json (A2A)\n');
});
