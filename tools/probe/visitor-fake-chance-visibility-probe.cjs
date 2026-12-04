/* 探针 D82：商旅带来的货里有 10% 是仿品，界面上一个字都没写。
 *
 * 缺陷假设：
 *   shop 的 `_generateVisitorOffers` 里：
 *     var genuine = Math.random() > VISITOR_FAKE_CHANCE;   // VISITOR_FAKE_CHANCE = 0.10
 *
 *   也就是说 —— **上门商旅带来的每一件货，都有 10% 的概率是仿品**。
 *   这是前期**唯一的进货来源**。
 *
 *   而界面上：
 *     · 货架只写：品类标签 / 品质 / 剩 N 件 / 他要价 / 市场价 / 转手百分比
 *     · 详情面板只写：真伪要**买回去、查过**才知道（D41 刻意如此）
 *     · 没有任何一处写着「他带来的货里有 10% 是仿品」
 *
 *   玩家于是既不知道：
 *     ① 这一架上有几件是假的（10% × 件数）；
 *     ② 一件假货会让自己亏多少 —— 卖出去只值 35%（FAKE_PENALTY_FAKE）；
 *     ③ 查一次要花多少体力（APPRAISE_RETRY_COST = 8，每多看一眼再涨 6）。
 *
 *   D41 刻意封掉了「看价格就知道真假」这条漏底 —— 那是对的，
 *   但它同时也把**唯一剩下的那条信息通路**（明说仿品率）一起封了：
 *   玩家现在既看不出、也猜不到，**只能赌**。
 *
 *   而这条赌注的规模玩家算不出来：
 *     一次买 4 件 → 期望 0.4 件是假的；
 *     每件假货按 35% 卖 → 期望损失约 **6.5% 的货值**。
 *
 * 本探针要量出来的东西：
 *   1. 仿品率是多少（代码里的真值）；
 *   2. 这个数在界面上有没有出现过；
 *   3. 一件假货实际让玩家亏多少（卖价折价 + 可能的声望后果）；
 *   4. 鉴定一次要花多少体力；
 *   5. 买 N 件的期望损失是多少。
 */
'use strict';
require('../../tests/lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

console.log('══ 一、仿品率的真值 ══');
const fakeDef = shopSrc.match(/var\s+VISITOR_FAKE_CHANCE\s*=\s*([0-9.]+)/);
if (!fakeDef) {
  console.log('  没找到 VISITOR_FAKE_CHANCE');
} else {
  const chance = Number(fakeDef[1]);
  console.log('  VISITOR_FAKE_CHANCE = ' + chance + '（' + (chance * 100) + '%）');
  const use = shopSrc.match(/Math\.random\(\)\s*>\s*VISITOR_FAKE_CHANCE/);
  console.log('  判定写法：' + (use ? 'Math.random() > VISITOR_FAKE_CHANCE（每件各判一次）' : '★ 没找到判定'));

  console.log('');
  console.log('══ 二、这个数在界面上出现过吗 ══');
  const markers = ['VISITOR_FAKE_CHANCE', '仿品率', '可能是假', '有假货', '10%'];
  markers.forEach(function (m) {
    console.log('  ui 提到「' + m + '」：' + (uiSrc.indexOf(m) >= 0 ? 'Y' : 'N ★'));
  });
  console.log('  界面上与仿品有关的字样（逐条查）：');
  const fakeWords = ['仿品', '假货', '真伪', '赝品'];
  fakeWords.forEach(function (w) {
    const hits = uiSrc.split(w).length - 1;
    console.log('    「' + w + '」× ' + hits);
  });
}

console.log('');
console.log('══ 三、一件假货让玩家亏多少 ══');
const penFake = shopSrc.match(/var\s+FAKE_PENALTY_FAKE\s*=\s*([0-9.]+)/);
const penUnsure = shopSrc.match(/var\s+FAKE_PENALTY_UNSURE\s*=\s*([0-9.]+)/);
if (penFake) {
  const pf = Number(penFake[1]);
  console.log('  鉴出是假：对方只肯给 ' + (pf * 100) + '% 的价 —— 亏 ' + ((1 - pf) * 100) + '%');
}
if (penUnsure) {
  console.log('  看不准：对方只肯给 ' + (Number(penUnsure[1]) * 100) + '% 的价');
}
console.log('  （没鉴过：按未证实的真货算，一分不少 —— 所以「不查」在账面上不吃亏）');

console.log('');
console.log('══ 四、鉴定一次要花多少体力 ══');
const rc = shopSrc.match(/var\s+APPRAISE_RETRY_COST\s*=\s*(\d+)/);
const rs = shopSrc.match(/var\s+APPRAISE_RETRY_STEP\s*=\s*(\d+)/);
const ma = shopSrc.match(/var\s+APPRAISE_MAX_ATTEMPTS\s*=\s*(\d+)/);
if (rc) console.log('  第一眼看：免费（APPRAISE_COST = 0）');
if (rc) console.log('  「再看一眼」起步：' + rc[1] + ' 点体力');
if (rs) console.log('  每多看一眼再涨：' + rs[1] + ' 点');
if (ma) console.log('  一件货最多看几眼：' + ma[1] + ' 眼');
if (rc && rs) {
  console.log('  完整走完 4 眼的体力总代价：' +
    [1, 2, 3].map(function (n) { return Number(rc[1]) + Number(rs[1]) * n; }).join(' + ') + ' = ' +
    [1, 2, 3].reduce(function (a, n) { return a + Number(rc[1]) + Number(rs[1]) * n; }, 0) + ' 点');
}

console.log('');
console.log('══ 五、买 N 件的期望损失 ══');
if (fakeDef) {
  const chance = Number(fakeDef[1]);
  const pf = penFake ? Number(penFake[1]) : 0.35;
  [1, 2, 3, 4, 5].forEach(function (n) {
    const expectedFake = n * chance;
    const lossPct = expectedFake * (1 - pf);
    console.log('  买 ' + n + ' 件：期望 ' + expectedFake.toFixed(2) + ' 件是假的' +
      '，期望损失约 ' + (lossPct * 100).toFixed(1) + '% 的货值');
  });
}

console.log('');
console.log('══ 六、货架上现在写的是什么 ══');
const shelfLines = uiSrc.split('\n');
let inShelf = false, printed = 0;
for (let i = 0; i < shelfLines.length && printed < 6; i++) {
  const l = shelfLines[i];
  if (/var\s+carried\s*=/.test(l)) inShelf = true;
  if (inShelf && /meta\.appendChild|prices\.appendChild|row\.appendChild/.test(l)) {
    console.log('  ' + l.trim());
    printed++;
  }
  if (inShelf && printed >= 6) break;
}
console.log('  （货架上只有：品类 / 品质 / 剩 N 件 / 他要价 / 市场价 / 转手%）');

console.log('');
console.log('══ 七、收口 ══');
console.log('仿品率：' + (fakeDef ? (Number(fakeDef[1]) * 100) + '%' : '?') +
  '（前期唯一进货来源，每件各判一次）');
console.log('界面提及仿品率：' + (uiSrc.indexOf('VISITOR_FAKE_CHANCE') >= 0 ? 'Y' : 'N ★'));
