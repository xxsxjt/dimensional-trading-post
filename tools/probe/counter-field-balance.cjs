/* 探针 D74-H：柜台标签字段的读写平衡
 *
 * D59 给柜台加了四个「标签规则字段」，D62 又加了一个「声誉系数」：
 *   tagRequiresSet / tagQualityFloor / tagInstallment / tagMultiplier / repFactor
 *
 * 界面把前两个（和 installment）显示出来了，
 * 但 **tagMultiplier 一次都没被读过** ——
 * 玩家看不到「他这个标签把我的出价抬/压了多少」。
 *
 * 这个探针把每个字段的「写在哪 / 读在哪」都列出来，
 * 让人一眼看出哪些是**只写不读**的。
 *
 * 用法：node tools/probe/counter-field-balance.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const FIELDS = [
  'tagMultiplier', 'tagRequiresSet', 'tagQualityFloor', 'tagInstallment',
  'repFactor', 'demands', 'excludedCount', 'wantRatio', 'bulkMet', 'attitude', 'offer'
];

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, function (m) { return m.replace(/[^\n]/g, ' '); })
    .replace(/(^|[^:'"])\/\/[^\n]*/g, function (m, p1) { return p1 + ' '.repeat(m.length - p1.length); });
}

const shopRaw = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiRaw = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');
const npcRaw = fs.readFileSync(path.join(root, 'src/wasteland-npc.js'), 'utf8');
const shop = stripComments(shopRaw).split(/\r?\n/);
const ui = stripComments(uiRaw).split(/\r?\n/);
const npc = stripComments(npcRaw).split(/\r?\n/);

console.log('══ 探针 D74-H：柜台字段的读写平衡 ══');
console.log('');
console.log('字段'.padEnd(18) + '| shop 写 | shop 读 | ui 读 | npc 读 | 判定');
console.log('-'.repeat(70));

const verdict = [];
FIELDS.forEach(function (f) {
  let w = 0, rShop = 0, rUi = 0, rNpc = 0;
  shop.forEach(function (l) {
    const isWrite = new RegExp('\\bcs\\.' + f + '\\s*=[^=]').test(l) ||
                    new RegExp('\\bstate\\.counterState\\.' + f + '\\s*=[^=]').test(l);
    const mentions = new RegExp('\\.' + f + '\\b').test(l);
    if (isWrite) w++;
    else if (mentions) rShop++;
  });
  ui.forEach(function (l) { if (new RegExp('\\b' + f + '\\b').test(l)) rUi++; });
  npc.forEach(function (l) { if (new RegExp('\\b' + f + '\\b').test(l)) rNpc++; });

  const reads = rShop + rUi + rNpc;
  let mark = 'OK';
  if (w > 0 && reads === 0) mark = '!! 只写不读';
  verdict.push({f: f, w: w, rShop: rShop, rUi: rUi, rNpc: rNpc, mark: mark});
  console.log(f.padEnd(18) + '| ' + String(w).padStart(7) + ' | ' + String(rShop).padStart(7) +
    ' | ' + String(rUi).padStart(4) + ' | ' + String(rNpc).padStart(5) + ' | ' + mark);
});

console.log('');
console.log('【判定说明】');
console.log('  只写不读 = 这个字段算出来了、写进状态了，');
console.log('             但没有任何地方读它 —— 它对玩家没有任何影响。');
console.log('             这跟 D71（安保的「与损失」）是同一族缺陷。');
console.log('');

const dead = verdict.filter(v => v.mark !== 'OK');
if (dead.length) {
  console.log('【只写不读的字段】');
  dead.forEach(function (d) {
    console.log('  · ' + d.f);
    /* 把它写在哪打出来 */
    shop.forEach(function (l, i) {
      if (new RegExp('\\bcs\\.' + d.f + '\\s*=[^=]').test(l))
        console.log('      shop.js:' + (i + 1) + '  ' + l.trim().slice(0, 110));
    });
  });
} else {
  console.log('  （没有只写不读的字段）');
}
