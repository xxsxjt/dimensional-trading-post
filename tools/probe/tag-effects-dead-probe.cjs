/* 探针：TAG_EFFECTS 里声明的每一个效果键，代码里到底用没用？
 *
 * D71/D72 的形状：一个「承诺」声明在某处，实现里那一半是空的。
 * TAG_EFFECTS 是游戏里**最集中**的承诺表 ——
 * 25 个键，每一个都对应一句写在 NPC 档案上的说明。
 *
 * 手法：
 *   ① 从 npc.js 里解析出 TAG_EFFECTS 的每个键
 *   ② 在**全仓**（core / npc / shop / ui）里找每个键的**消费点**
 *   ③ 消费点数 = 0 的键 → 声明了但没人用 = 死效果
 *
 * 用法：node tools/probe/tag-effects-dead-probe.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const files = [
  'src/wasteland-core.js',
  'src/wasteland-npc.js',
  'src/wasteland-shop.js',
  'src/wasteland-ui.js'
];

function stripComments(text) {
  let out = '', i = 0;
  const n = text.length;
  let quote = null;
  while (i < n) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === '\\') { out += text[i + 1] || ''; i += 2; continue; }
      if (ch === quote) quote = null;
      i++; continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; out += ch; i++; continue; }
    if (ch === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i++;
      }
      i += 2; continue;
    }
    out += ch; i++;
  }
  return out;
}

const code = {};
files.forEach(f => { code[f] = stripComments(fs.readFileSync(path.join(root, f), 'utf8')); });

/* 解析 TAG_EFFECTS 的键与它们的属性 */
const npcSrc = code['src/wasteland-npc.js'];
const start = npcSrc.indexOf('var TAG_EFFECTS = {');
const end = npcSrc.indexOf('\n  };', start);
const block = npcSrc.slice(start, end);

/* 每个条目：'名字': {prop:val, ...} */
const entries = [];
const entryRe = /'([^']+)'\s*:\s*\{([^}]*)\}/g;
let m;
while ((m = entryRe.exec(block))) {
  const name = m[1];
  const body = m[2];
  const props = [];
  const propRe = /(\w+)\s*:/g;
  let pm;
  while ((pm = propRe.exec(body))) props.push(pm[1]);
  entries.push({name: name, props: props});
}

console.log('══ 探针：TAG_EFFECTS 的死效果 ══');
console.log('');
console.log('TAG_EFFECTS 声明了 ' + entries.length + ' 个效果条目');
console.log('');

/* 收集所有属性键 */
const allProps = new Set();
entries.forEach(e => e.props.forEach(p => allProps.add(p)));
console.log('属性键: ' + [...allProps].join(', '));
console.log('');

/* 每个属性键的「消费点」：在 TAG_EFFECTS 块**之外**被读的地方 */
const outside = npcSrc.slice(0, start) + npcSrc.slice(end);
const allOutside = Object.values(code).map(c => c.replace(block, '')).join('\n');

const deadProps = [];
[...allProps].forEach(p => {
  const re = new RegExp('\\.' + p + '\\b', 'g');
  const hits = (allOutside.match(re) || []).length;
  /* 还要看 attr 的读取形式：eff.xxx */
  const re2 = new RegExp('eff\\.' + p + '\\b', 'g');
  const hits2 = (allOutside.match(re2) || []).length;
  const total = hits + hits2;
  console.log('  ' + p.padEnd(18) + ' 消费点 ' + total + (total === 0 ? '   ← 死效果！' : ''));
  if (total === 0) deadProps.push(p);
});

console.log('');
console.log('死效果属性: ' + (deadProps.length ? deadProps.join(', ') : '（无）'));
console.log('');

/* 逐个条目看：它声明的属性里，有没有全部是死效果的 */
console.log('══ 逐条检查：整个条目都无效果的 tag ══');
const deadTags = [];
entries.forEach(e => {
  const dead = e.props.filter(p => deadProps.indexOf(p) !== -1);
  if (dead.length === e.props.length) {
    deadTags.push(e.name);
    console.log('  ⚠ ' + e.name + '  属性 [' + e.props.join(', ') + '] 全部无消费点');
  }
});
console.log('');
console.log('整条无效的 tag: ' + (deadTags.length ? deadTags.join('、') : '（无）'));
