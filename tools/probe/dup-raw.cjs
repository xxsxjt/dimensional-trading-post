/* 探针 D75 辅助：跨文件同名键的**原始**分叉清单（不过滤）
 * 用法：node tools/probe/dup-raw.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const SRC = ['src/wasteland-core.js', 'src/wasteland-shop.js', 'src/wasteland-ui.js', 'src/wasteland-npc.js'];

function sc(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); })
    .replace(/(^|[^:'"])\/\/[^\n]*/g, function (m, p) { return p + ' '.repeat(m.length - p.length); });
}

const T = new Map();
const KR = /(?:^|[{,])\s*([A-Za-z_][A-Za-z0-9_]{2,})\s*:\s*(?:-?\d+(?:\.\d+)?|'[^']*'|"[^"]*"|true|false)\s*(?=[,;}])/g;

SRC.forEach(function (f) {
  const c = sc(fs.readFileSync(path.join(root, f), 'utf8')).split(/\r?\n/);
  c.forEach(function (l, i) {
    let m;
    KR.lastIndex = 0;
    while ((m = KR.exec(l))) {
      const k = m[1], v = m[2];
      if (!T.has(k)) T.set(k, new Map());
      const mm = T.get(k);
      if (!mm.has(v)) mm.set(v, []);
      mm.get(v).push(f.replace(/\\/g, '/') + ':' + (i + 1) + '  ' + l.trim().slice(0, 90));
    }
  });
});

const out = [];
T.forEach(function (vals, k) {
  if (vals.size < 2) return;
  const files = new Set();
  vals.forEach(function (l) { l.forEach(function (x) { files.add(x.split(':')[0]); }); });
  if (files.size < 2) return;
  out.push({k: k, vals: Array.from(vals)});
});

console.log('跨文件同名多值: ' + out.length);
out.slice(0, 60).forEach(function (o) {
  console.log('键 ' + o.k + '  值数 ' + o.vals.length);
  o.vals.forEach(function (v) {
    console.log('   ' + v[0] + '  (' + v[1].length + '处)');
    v[1].slice(0, 3).forEach(function (x) { console.log('      ' + x); });
  });
});
