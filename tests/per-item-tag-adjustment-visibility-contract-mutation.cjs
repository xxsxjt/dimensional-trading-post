/* 变异测试 D86：每一条变异都必须被契约测试抓住。
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」——
 * 所以这里对实现的**每一处关键写法**都做一次变异，
 * 看契约会不会红。红了 = 契约确实在守门。
 *
 * 变异覆盖：
 *   · npc.js 的两个常量被改 / 被内联
 *   · counterItemAdjustments 的判定被改坏
 *   · shop 侧不再调用 npc 的口径 / 自己抄一份
 *   · 逐件调整不落进柜台状态 / 不清场
 *   · 界面不读逐件调整 / 自己判门槛 / 写死数字
 *   · fallback 少显示一条
 *   · CSS 样式没了 / 类名对不上
 */
'use strict'
require('./lib/mutation-guard.cjs');;
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'per-item-tag-adjustment-visibility-contract.cjs');
const NPC = path.join(root, 'src', 'wasteland-npc.js');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');
const CSS = path.join(root, 'src', 'wasteland-shop.css');

const MUTATIONS = [
  {
    /* 门槛折价被改成 0.5 —— 机制被改坏了。 */
    name: 'M1 门槛折价被改成五折',
    file: NPC,
    from: `  var TAG_QUALITY_FLOOR_PENALTY = 0.7;`,
    to: `  var TAG_QUALITY_FLOOR_PENALTY = 0.5;`
  },
  {
    /* 偏好加成被改成 1.5。 */
    name: 'M2 偏好加成被改成 +50%',
    file: NPC,
    from: `  var TAG_PREFER_BONUS         = 1.06;`,
    to: `  var TAG_PREFER_BONUS         = 1.5;`
  },
  {
    /* 门槛判定反了 —— 够格的被打折，不够格的不打。 */
    name: 'M3 门槛判定反了',
    file: NPC,
    from: `      if (q < qualityFloor) {`,
    to: `      if (q >= qualityFloor) {`
  },
  {
    /* 门槛判定整个不生效。 */
    name: 'M4 门槛判定被忽略',
    file: NPC,
    from: `    if (qualityFloor > 0 && item) {`,
    to: `    if (false && qualityFloor > 0 && item) {`
  },
  {
    /* 偏好判定反了。 */
    name: 'M5 偏好判定反了',
    file: NPC,
    from: `        prefer.indexOf(item.category) !== -1) {`,
    to: `        prefer.indexOf(item.category) === -1) {`
  },
  {
    /* 偏好加成不再生效。 */
    name: 'M6 偏好加成被忽略',
    file: NPC,
    from: `      preferBonus = TAG_PREFER_BONUS;`,
    to: `      preferBonus = 1.0;`
  },
  {
    /* 两条规则不再连乘 —— 只剩门槛那一条。 */
    name: 'M7 两条规则不再连乘',
    file: NPC,
    from: `      multiplier: qualityPenalty * preferBonus,`,
    to: `      multiplier: qualityPenalty,`
  },
  {
    /* notes 不再报出规则 —— 界面拿不到说明。 */
    name: 'M8 notes 不再报出命中的规则',
    file: NPC,
    from: `        notes.push({
          key: 'qualityFloor',`,
    to: `        notes.push({
          key: 'mutated',`
  },
  {
    /* notes 整体为空。 */
    name: 'M9 notes 永远为空',
    file: NPC,
    from: `      notes: notes
    };
  }`,
    to: `      notes: []
    };
  }`
  },
  {
    /* counterItemAdjustments 不再导出 —— shop 拿不到口径。 */
    name: 'M10 counterItemAdjustments 不再导出',
    file: NPC,
    from: `    counterItemAdjustments:counterItemAdjustments,`,
    to: `    /* mutated: not exported */`
  },
  {
    /* shop 不再问 npc 的口径 —— 自己用兜底值。 */
    name: 'M11 shop 不再问 npc 的按件口径',
    file: SHOP,
    from: `      var adjust = NPC.counterItemAdjustments`,
    to: `      var adjust = null || NPC.counterItemAdjustments`
  },
  {
    /* shop 把自己抄的那份又拿回来。 */
    name: 'M12 shop 又自己内联写死了 0.7',
    file: SHOP,
    from: `      if (adjust.multiplier !== 1.0) itemValue *= adjust.multiplier;`,
    to: `      if (adjust.multiplier !== 1.0) itemValue *= 0.7;`
  },
  {
    /* 逐件调整不落进柜台状态。 */
    name: 'M13 逐件调整不落进柜台状态',
    file: SHOP,
    from: `    cs.itemAdjustments = itemAdjustments;`,
    to: `    /* mutated: not recorded */`
  },
  {
    /* 台面清空时不清逐件调整。 */
    name: 'M14 台面清空后逐件调整不清',
    file: SHOP,
    from: `      cs.itemAdjustments = [];
      cs.qualityFloorPenalty = null;`,
    to: `      /* mutated: stale adjustments survive */`
  },
  {
    /* 柜台状态不再下发偏好品类。 */
    name: 'M15 柜台状态不再下发偏好品类',
    file: SHOP,
    from: `    cs.tagPrefer = Array.isArray(bonus.prefer) ? bonus.prefer.slice() : [];`,
    to: `    cs.tagPrefer = [];`
  },
  {
    /* 柜台状态不再下发两个系数。 */
    name: 'M16 柜台状态不再下发按件系数',
    file: SHOP,
    from: `    cs.preferBonus = (NPC && NPC.TAG_PREFER_BONUS != null)
      ? NPC.TAG_PREFER_BONUS : null;`,
    to: `    cs.preferBonus = null;`
  },
  {
    /* 界面不再读逐件调整。 */
    name: 'M17 界面不再读逐件调整',
    file: UI,
    from: `    (Array.isArray(adjustments) ? adjustments : []).forEach(function (a) {`,
    to: `    ([]).forEach(function (a) {`
  },
  {
    /* 界面自己判门槛（抄了一份判定）。 */
    name: 'M18 界面自己判品质门槛',
    file: UI,
    from: `    if (s.tagQualityFloor > 0) {`,
    to: `    if (s.tagQualityFloor > 0 || (s.itemAdjustments && s.itemAdjustments.length)) {`
  },
  {
    /* 界面把门槛折价写死成 0.70。 */
    name: 'M19 界面把门槛折价写死成 0.70',
    file: UI,
    from: `      tagNotes.push('只收品质 ' + s.tagQualityFloor + ' 以上的货；不够格的照收，但只按 ' +
        _adjustMult(s.qualityFloorPenalty) + ' 计价');`,
    to: `      tagNotes.push('只收品质 ' + s.tagQualityFloor + ' 以上的货；不够格的照收，但只按 ×0.70 计价');`
  },
  {
    /* 界面不再显示偏好品类。 */
    name: 'M20 界面不再显示偏好品类',
    file: UI,
    from: `    if (preferList.length) {`,
    to: `    if (false) {`
  },
  {
    /* 界面不再显示偏好加成。 */
    name: 'M21 界面不再显示偏好加成',
    file: UI,
    from: `      }).join('、') + '；对味的货多拿 ' + _adjustMult(s.preferBonus));`,
    to: `      }).join('、') + '；对味的货多拿 ');`
  },
  {
    /* 逐件标记整个不渲染。 */
    name: 'M22 逐件标记整个不渲染',
    file: UI,
    from: `          var badge = _counterAdjustBadge(adjMap[item.id]);
          if (badge) slot.appendChild(badge);`,
    to: `          /* mutated: no per-item badge */`
  },
  {
    /* 标记类名对不上 CSS。 */
    name: 'M23 标记类名对不上 CSS',
    file: UI,
    from: `      badge.appendChild(el('span', {class:'wl-counter-adjust__item' + tone},`,
    to: `      badge.appendChild(el('span', {class:'wl-counter-adjust-typo' + tone},`
  },
  {
    /* 样式没了 —— 标记画出来了但没有样式，看着像没写。 */
    name: 'M24 逐件标记的样式没了',
    file: CSS,
    from: `.wl-counter-adjust {`,
    to: `/* mutated: no style for the adjustment badge */`
  },
  {
    /* fallback 少显示门槛折价。 */
    name: 'M25 fallback 少显示门槛折价',
    file: SHOP,
    from: `        if (cs.tagQualityFloor > 0 && Number.isFinite(cs.qualityFloorPenalty)) {`,
    to: `        if (false) {`
  },
  {
    /* fallback 少显示偏好加成。 */
    name: 'M26 fallback 少显示偏好加成',
    file: SHOP,
    from: `        if (Array.isArray(cs.tagPrefer) && cs.tagPrefer.length && Number.isFinite(cs.preferBonus)) {`,
    to: `        if (false) {`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath, [TEST], {encoding: 'utf8', cwd: root});
    return {ok: true, out: out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

const backups = {};
for (const m of MUTATIONS) {
  if (!backups[m.file]) backups[m.file] = fs.readFileSync(m.file, 'utf8');
}

/* 先确认基线是绿的 */
const baseline = runTests();
if (!baseline.ok) {
  console.log('基线就红了 —— 先修好再谈变异测试。');
  console.log(baseline.out);
  process.exit(1);
}
console.log('基线：测试全绿');
console.log('');

const crlf = s => s.replace(/\r?\n/g, '\r\n');
const lf = s => s.replace(/\r\n/g, '\n');

let caught = 0, missed = 0;
for (const m of MUTATIONS) {
  const src = backups[m.file];
  let patched = null;
  for (const conv of [crlf, lf]) {
    const from = conv(m.from), to = conv(m.to);
    if (src.includes(from)) { patched = src.replace(from, to); break; }
  }
  if (patched === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了？）');
    missed++;
    continue;
  }
  fs.writeFileSync(m.file, patched);
  const r = runTests();
  fs.writeFileSync(m.file, src);
  if (!r.ok) {
    caught++;
    console.log('CAUGHT ' + m.name);
  } else {
    missed++;
    console.log('MISSED ' + m.name + '  — 测试抓不住这条！');
    console.log(r.out);
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加严。');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
