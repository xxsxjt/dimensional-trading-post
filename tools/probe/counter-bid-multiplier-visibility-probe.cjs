/* 探针 D84：柜台出价公式有八个乘数，界面只讲了其中两个。
 *
 * 缺陷假设：
 *
 *   shop 的 evaluateCounterOffer 里最终出价是八个乘数相乘：
 *
 *     var multiplier = npc.premium      // ① 角色定价基线
 *                      * cs.attitude     // ② 角色态度基线 × 当日心情
 *                      * wantBonus       // ③ 清单达成率加成（1 + 0.3×达成率）
 *                      * bulkBonus       // ④ 凑齐整单的批发加成（×1.25）
 *                      * agedBonus       // ⑤ 陈年酒加成（藏家 ×1.30）
 *                      * negotiateBonus  // ⑥ 议价技能加成（1 + 0.06×技能）
 *                      * tagBonus.multiplier // ⑦ 标签系数（D74 已可见）
 *                      * repFactor;      // ⑧ 声誉系数（D62 已可见）
 *
 *   而柜台上玩家能看到的只有：
 *     ⑦ 逐标签贡献（D74 修过）
 *     ⑧ 声誉系数（D62 修过）
 *   另外 ①②③④⑤⑥ 六个乘数，**一个字都没提**。
 *
 *   后果：
 *     · 议价技能面板上写着「嘴皮子越利，出价越高」，
 *       但柜台上从来不说你的技能让他多付了多少 ——
 *       D43 让技能看得见了，D84 让它**说不上话**。
 *     · 陈年酒 +30%（藏家 ×1.30）完全隐形 ——
 *       玩家把酒在仓库放 10 天再卖给藏家，多拿三成，他不知道。
 *     · 达成率 78% 写着，但「达成率越高他越急着买」这条因果没写。
 *     · 凑齐整单说「含批发加成」，但不说加成是 ×1.25。
 *
 * 本探针要量出来的东西：
 *   1. 出价公式里到底有几个乘数；
 *   2. 每个乘数在柜台上**看不看得见**（界面上有没有它的贡献）；
 *   3. 看不见的那些，各自能差多少。
 */
'use strict';
require('../../tests/lib/test-read-gate.cjs');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const shopSrc = fs.readFileSync(path.join(root, 'src/wasteland-shop.js'), 'utf8');
const uiSrc = fs.readFileSync(path.join(root, 'src/wasteland-ui.js'), 'utf8');

console.log('══ 一、出价公式里有几个乘数 ══');
const mulMatch = shopSrc.match(/var multiplier = ([\s\S]*?);\s*\n/);
if (!mulMatch) {
  console.log('  找不到 multiplier 那行');
} else {
  const names = mulMatch[1]
    .split('*')
    .map(s => s.trim())
    .filter(Boolean);
  console.log('  乘数个数：' + names.length);
  names.forEach(function (n, i) {
    console.log('    ' + (i + 1) + '. ' + n);
  });
}

console.log('');
console.log('══ 二、每个乘数在界面上说不说得出 ══');

/* 每个乘数：名字 / 界面上用来解释它的词（任一命中即算「看得见」） */
const FACTORS = [
  { key: 'npc.premium', label: '角色定价基线',
    tells: ['premiumFactor', '定价基线', '身份基价'] },
  { key: 'cs.attitude', label: '角色态度基线 × 当日心情',
    tells: ['attitudeFactor', '态度', '心情'] },
  { key: 'wantBonus', label: '清单达成率加成',
    tells: ['wantFactor', '达成率加成', '清单加成'] },
  { key: 'bulkBonus', label: '凑齐整单的批发加成',
    tells: ['bulkFactor', '批发加成', '整单加成'] },
  { key: 'agedBonus', label: '陈年酒加成',
    tells: ['agedFactor', '陈年加成', '陈年'] },
  { key: 'negotiateBonus', label: '议价技能加成',
    tells: ['negotiateFactor', '议价加成', '嘴皮子'] },
  { key: 'tagBonus.multiplier', label: '标签系数（D74 已修）',
    tells: ['出价 ×', 'tagBreakdown'] },
  { key: 'repFactor', label: '声誉系数（D62 已修）',
    tells: ['repFactor', '声誉'] }
];

FACTORS.forEach(function (f) {
  const hit = f.tells.some(function (t) { return uiSrc.indexOf(t) >= 0; });
  console.log('  ' + (hit ? '✓' : '✗ ★') + ' ' + f.label.padEnd(24) + ' (' + f.key + ')');
});

console.log('');
console.log('══ 三、下发给界面的数据里有没有这些乘数 ══');
const downMatch = shopSrc.match(/var counterData = Object\.assign\([^]*?\n\s*\}\);/);
const down = downMatch ? downMatch[0] : '';
FACTORS.forEach(function (f) {
  const short = f.key.split('.').pop();
  const has = new RegExp('\\b' + short + '\\b').test(down);
  console.log('  ' + (has ? '✓' : '✗ ★') + ' counterData 里有 ' + short);
});

console.log('');
console.log('══ 四、看不见的那些能差多少 ══');
/* 议价技能：0 → 1.06，差 6% */
console.log('  议价技能加成：×1.00（没练） → ×1.06（满级）  = 差 6%');
/* 达成率：0 → 1.3，差 30% */
console.log('  清单达成率加成：×1.00（没凑齐） → ×1.30（全凑齐） = 差 30%');
/* 整单：×1.25 */
console.log('  整单批发加成：×1.25 = 差 25%');
/* 陈年酒：×1.30 */
console.log('  陈年酒加成（藏家 + 陈年 >10 天）：×1.30 = 差 30%');
/* 态度：角色基线 0.96~1.06，× 心情 0.95~1.05 */
console.log('  角色态度基线：0.96（拾荒者）~ 1.06（藏家），再叠当日心情 0.95~1.05');
console.log('    → 同一天同一个商旅，态度浮动最多 ±5%');
/* 角色 premium */
console.log('  角色定价基线 premium：也是每角色一个（0.96~1.06 那一族）');

console.log('');
console.log('══ 五、收口 ══');
const visible = FACTORS.filter(f => f.tells.some(t => uiSrc.indexOf(t) >= 0)).length;
console.log('  乘数总数：' + FACTORS.length);
console.log('  柜台上说得出贡献的：' + visible);
console.log('  说不出贡献的：' + (FACTORS.length - visible) + ' ★ ← 缺陷');
console.log('  玩家能不能据此判断「卖给谁更划算」：不能');
