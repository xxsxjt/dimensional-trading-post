/* 探针：ITEM_CATALOG 里有没有**重名 key**。
 *
 * 线索：D63 修完之后，「标签含 illegal 的管制药品」这条判据没命中 ——
 * stimulant 的 tags 里没有 illegal。
 * 但源码里明明写着：
 *   stimulant: {... tags:['medicine','controlled','illegal']}
 * 而且**后面还有一条同名定义**：
 *   stimulant: {... tags:['medicine','injectable','stimulant']}
 *
 * JS 对象字面量里同名 key **后者覆盖前者** ——
 * 所以扩展包 D 那一批重名条目把原定义整个吃掉了，
 * 'illegal' / 'controlled' 这两个标签**从来没生效过**。
 *
 * 这份探针把目录里所有重名 key 列出来。
 *
 * 用法：node tools/probe/catalog-duplicate-keys.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');
const core = fs.readFileSync(path.join(root, 'src', 'wasteland-core.js'), 'utf8');

/* 只取 ITEM_CATALOG 那一段 */
const start = core.indexOf('var ITEM_CATALOG');
const end = core.indexOf('};', start);
const body = core.slice(start, end);

/* 抓 `key: {` 形式 */
const re = /(?:^|[,{\s])([a-zA-Z_$][\w$]*)\s*:\s*\{/gm;
const seen = new Map();
let m;
while ((m = re.exec(body))) {
  const key = m[1];
  const at = core.slice(0, start + m.index).split('\n').length;
  if (!seen.has(key)) seen.set(key, []);
  seen.get(key).push({at, text: m[0].trim()});
}

const dups = [...seen.entries()].filter(function (e) { return e[1].length > 1; });

console.log('=== ITEM_CATALOG 里重名的 key ===\n');
if (!dups.length) {
  console.log('（没有）');
} else {
  dups.forEach(function (e) {
    console.log(e[0] + '  （' + e[1].length + ' 处）');
    e[1].forEach(function (s) { console.log('    wasteland-core.js:' + s.at + '  ' + s.text); });
  });
  console.log('\n共 ' + dups.length + ' 个重名 key。');
  console.log('JS 对象字面量里同名 key 后者覆盖前者 ——');
  console.log('被覆盖的那条里的标签/字段**从来没生效过**。');
}
