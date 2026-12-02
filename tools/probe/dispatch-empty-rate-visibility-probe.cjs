/* 探针 D76：派遣的空手率，看得见吗？
 *
 * 怀疑的毛病（先说清楚，不是「感觉」）：
 *
 *   1. 派遣空手率由**三处**决定：
 *        · 档位基准（tier.emptyHanded：近郊 0.12 / 中距离 0.25 / 深入禁区 0.35）
 *        · 委托人标签（武装 -0.08 / 可靠 -0.04 / 不可靠 +0.08）
 *        · 在线电力等级（每级 -0.04 个百分点）
 *      三处**都是真的**（D58 已经把标签接上线了）。
 *   2. 但面板上写的是「¤补给费 · N天 · 体力 N 点」——
 *      **空手率一个字都没有**。
 *   3. `emptyHanded` 这个字段被传进界面的数据里（shop.js:7021），
 *      但界面上**一次都没读**（ui.js 里 0 处）。
 *
 * 于是玩家派出去之前不知道这趟有多大概率空手而归；
 * 派出去之后空手了，事件只说「这趟没有带回任何物资（损失 ¤N 补给费）」——
 * 玩家不知道这是**运气**还是**必然**。
 *
 * 这跟 D75 是同一个形状：机制是真的，可见性是假的。
 *
 * 用法：node tools/probe/dispatch-empty-rate-visibility-probe.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', '..');

const shop = fs.readFileSync(path.join(root, 'src', 'wasteland-shop.js'), 'utf8');
const ui   = fs.readFileSync(path.join(root, 'src', 'wasteland-ui.js'), 'utf8');
const npc  = fs.readFileSync(path.join(root, 'src', 'wasteland-npc.js'), 'utf8');

function lineOf(src, needle) {
  const i = src.indexOf(needle);
  if (i === -1) return null;
  return src.slice(0, i).split(/\r?\n/).length;
}

console.log('══ 探针 D76：派遣空手率的可见性 ══\n');

/* ── 1. 机制确实存在（不是「没实现」，是「实现了但不说」） ── */
console.log('[一] 机制是真的');
const tiers = [...shop.matchAll(/emptyHanded:\s*([\d.]+)/g)];
tiers.forEach(m => {
  const ln = lineOf(shop, 'emptyHanded: ' + m[1]);
  console.log('  档位空手率基准 ' + m[1] + '  (shop.js:' + ln + ')');
});
console.log('  标签修正：' +
  (npc.match(/dispatchEmpty:\s*-?[\d.]+/g) || []).join('、'));
console.log('  电力修正：每级 ' +
  ((shop.match(/DISPATCH_POWER_RELIEF\s*=\s*([\d.]+)/) || [])[1] || '?') +
  ' 个百分点，地板 ' +
  ((shop.match(/DISPATCH_EMPTY_FLOOR\s*=\s*([\d.]+)/) || [])[1] || '?'));

/* ── 2. 面板数据带了空手率 ── */
console.log('\n[二] 面板数据');
const payload = shop.match(/emptyHanded:\s*t\.emptyHanded/);
console.log('  shop.js 把 emptyHanded 传给界面：' + (payload ? '是 (line ' + lineOf(shop, 'emptyHanded: t.emptyHanded') + ')' : '否'));

/* ── 3. 界面读了吗？ ── */
console.log('\n[三] 界面读了没有');
const uiReads = (ui.match(/emptyHanded/g) || []).length;
console.log('  ui.js 里 emptyHanded 出现次数：' + uiReads + (uiReads === 0 ? '  ← 写了没人读' : ''));

/* ── 4. 界面上有没有「空手率」这几个字？ ── */
console.log('\n[四] 面板文案');
const mentions = (ui.match(/空手/g) || []).length;
console.log('  ui.js 里「空手」出现次数：' + mentions);
const hint = shop.match(/越远越贵，空手概率也越高[^']*/);
console.log('  提示文案：' + (hint ? '「' + hint[0] + '」' : '（没找到）'));
console.log('  ↑ 这是**定性**的说法（「越高」），玩家仍然不知道今天这一趟具体多少。');

/* ── 5. 事件文案 ── */
console.log('\n[五] 空手事件');
const emptyEv = shop.match(/'dispatch_empty'[\s\S]{0,300}?\)\);/);
if (emptyEv) {
  console.log('  ' + emptyEv[0].replace(/\s+/g, ' ').slice(0, 200));
  console.log('  ↑ 没有报出这趟的**实际空手率**，玩家无从判断是运气还是必然。');
}

/* ── 结论 ── */
console.log('\n══ 结论 ══');
if (uiReads === 0) {
  console.log('  D76 成立：空手率机制三层都在，但界面 0 处读取 ——');
  console.log('  玩家在派出之前不知道这趟大概率空手，');
  console.log('  空手之后也不知道那是运气还是必然。');
} else {
  console.log('  界面读了 emptyHanded —— 需要人工核对读得对不对。');
}
