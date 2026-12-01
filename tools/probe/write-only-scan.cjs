/* 探针 D75：写进去就没人读的字段 —— 「算了但没人看」
 *
 * D74 就是这么抓到的：`cs.tagMultiplier` 被算出来存进去，
 * 全仓读 0 处，玩家永远看不见。
 *
 * 这一把扫全仓所有 `X.field = ...` 形态的赋值，
 * 统计 `.field` 在别处被读的次数 —— 读 0 次就是死字段。
 *
 * 只统计「像状态字段的名字」（>= 3 个字符，不含下划线开头的私有标记），
 * 并排除明显是 DOM / 第三方对象（el, document, root, e, event...）。
 *
 * 用法：node tools/probe/write-only-scan.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const SRC = ['src/wasteland-core.js', 'src/wasteland-shop.js', 'src/wasteland-ui.js', 'src/wasteland-npc.js'];

/* 排除：宿主对象 / DOM / 事件 */
const HOST = new Set([
  'document', 'window', 'root', 'console', 'JSON', 'Math', 'Date', 'Object', 'Array', 'String', 'Number',
  'localStorage', 'location', 'navigator', 'performance', 'requestAnimationFrame', 'setTimeout', 'setInterval'
]);

function sc(s) {
  return s
    .replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); })
    .replace(/(^|[^:'"])\/\/[^\n]*/g, function (m, p) { return p + ' '.repeat(m.length - p.length); });
}

const WRITES = new Map();  /* name -> [{file,line,text}] */
const READS = new Map();

function bump(map, n, loc) {
  if (!map.has(n)) map.set(n, []);
  map.get(n).push(loc);
}

SRC.forEach(function (f) {
  const code = sc(fs.readFileSync(path.join(root, f), 'utf8')).split(/\r?\n/);
  code.forEach(function (l, i) {
    const t = l.trim();
    /* 写：`a.b = ` / `a.b += ` —— 赋值号左边 */
    const wre = /([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\s*(?:[-+*/%|&^]|\*\*)?=(?!=)/g;
    let m;
    while ((m = wre.exec(l))) {
      const obj = m[1], name = m[2];
      if (HOST.has(obj)) continue;
      if (/^(el|ev|e|evt|btn|row|node|elm)$/.test(obj)) continue;
      if (name.length < 3) continue;
      bump(WRITES, name, f.replace(/\\/g, '/') + ':' + (i + 1) + '  ' + t.slice(0, 100));
    }
    /* 读：所有 `.name` 出现（写也算出现，先计数，后面减） */
    const rre = /\.([A-Za-z_][A-Za-z0-9_]*)\b/g;
    while ((m = rre.exec(l))) {
      const name = m[1];
      if (name.length < 3) continue;
      bump(READS, name, f.replace(/\\/g, '/') + ':' + (i + 1) + '  ' + t.slice(0, 100));
    }
  });
});

console.log('══ 探针 D75：写进去没人读的字段 ══');
console.log('');

const DEAD = [];
WRITES.forEach(function (locs, name) {
  if (locs.length < 1) return;
  const reads = READS.get(name) || [];
  /* 读的次数里，写的那几行也算 —— 所以读数 <= 写数 ⇒ 只有写没有真读 */
  if (reads.length <= locs.length) {
    DEAD.push({name: name, writes: locs, reads: reads});
  }
});

DEAD.sort(function (a, b) { return b.writes.length - a.writes.length; });
console.log('候选 ' + DEAD.length + ' 条');
DEAD.slice(0, 45).forEach(function (d) {
  console.log('');
  console.log('  .' + d.name + '   写 ' + d.writes.length + '  读 ' + d.reads.length);
  d.writes.slice(0, 6).forEach(function (x) { console.log('      写: ' + x); });
  d.reads.slice(0, 3).forEach(function (x) { console.log('      读: ' + x); });
});
