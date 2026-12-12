#!/usr/bin/env node
'use strict';
/**
 * AgentColony — OG 分享卡片渲染器(Windows + Edge headless CDP)
 * 渲染 tools/og-card.html(1200x630)→ app/public/assets/og.png
 * 仅在卡片设计变更后需要重跑;产物 og.png 随仓库分发,CI/服务器无需运行本脚本。
 * 用法: node tools/gen-og.js
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const DEBUG_PORT = 9227;
const EDGE_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];
const EDGE = EDGE_CANDIDATES.find(p => fs.existsSync(p));
if (!EDGE) { console.error('Edge not found — og.png is committed; this script is optional.'); process.exit(1); }

async function main() {
  const profile = path.join(os.tmpdir(), 'ac-og-profile-' + Date.now());
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--force-device-scale-factor=1',
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profile.replace(/\\/g, '/')}`,
    'about:blank',
  ], { stdio: 'ignore' });
  try {
    let targets = null;
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`); targets = await r.json(); if (targets.length) break; } catch {}
      await new Promise(r => setTimeout(r, 300));
    }
    const page = targets.find(t => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 0;
    const send = (method, params = {}) => new Promise((res) => {
      const i = ++id;
      ws.addEventListener('message', function h(ev) { const m = JSON.parse(ev.data); if (m.id === i) { ws.removeEventListener('message', h); res(m.result); } });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    await send('Page.enable'); await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 630, deviceScaleFactor: 1, mobile: false });
    const cardUrl = 'file:///' + path.resolve(__dirname, 'og-card.html').replace(/\\/g, '/');
    await send('Page.navigate', { url: cardUrl });
    await new Promise(r => setTimeout(r, 2500));
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip: { x: 0, y: 0, width: 1200, height: 630, scale: 1 } });
    const out = path.join(__dirname, '..', 'app', 'public', 'assets', 'og.png');
    fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log('saved', out, fs.statSync(out).size, 'bytes');
    ws.close();
  } finally { edge.kill(); }
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
