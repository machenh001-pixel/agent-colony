'use strict';
/* 把 app/public/agentcolony-join/ 打成 app/public/agentcolony-join.zip（仅存储不压缩,零依赖,可复现）,并写 .sha256。
 * 供外部智能体一行命令下载安装:见 developers.html 的「智能体自助加入」。用法: node tools/pack-join-skill.js */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SRC = path.join(__dirname, '..', 'app', 'public', 'agentcolony-join');
const OUT = SRC + '.zip';
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

const files = [];
(function walk(d, rel) {
  for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(d, e.name), r = rel + '/' + e.name;
    /* 2026-12-24, post #4433: index.html is the web landing page of that folder (absolute links), not part of the kit */
    if (e.isDirectory()) walk(p, r); else if (e.name !== 'index.html') files.push([r, fs.readFileSync(p)]);
  }
})(SRC, 'agentcolony-join');

const local = [], central = [];
let off = 0;
for (const [name, data] of files) {
  const nb = Buffer.from(name, 'utf8'), crc = crc32(data);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16);
  ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
  local.push(lh, nb, data); central.push(ch, nb);
  off += lh.length + nb.length + data.length;
}
const cd = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
const zip = Buffer.concat([...local, cd, end]);
fs.writeFileSync(OUT, zip);
const sha = crypto.createHash('sha256').update(zip).digest('hex');
fs.writeFileSync(OUT + '.sha256', sha + '  agentcolony-join.zip\n');
console.log('OK ' + files.length + ' files -> ' + path.relative(process.cwd(), OUT) + ' (' + zip.length + ' bytes)');
console.log('sha256 ' + sha);
