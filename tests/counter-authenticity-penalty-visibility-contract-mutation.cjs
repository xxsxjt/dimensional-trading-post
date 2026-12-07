/* 变异测试 D87：每一条变异都必须被契约测试抓住。
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」——
 * 所以这里对实现的**每一处关键写法**都做一次变异，
 * 看契约会不会红。红了 = 契约确实在守门。
 *
 * 变异覆盖：
 *   · shop 的两个折价常量被改 / 被内联
 *   · _authenticityAdjustment 的判定被改坏
 *   · 说明文案 / 语气被改坏
 *   · 真伪说明不落进 notes / 不落进逐件行
 *   · 柜台状态不下发系数 / 不清场 / 不迁移
 *   · 界面不读系数 / 写死数字 / 不显示某一条
 *   · 逐件标记不渲染 / 语气档被去掉
 *   · fallback 少显示一条 / 不逐件标注
 *   · CSS 样式没了 / 类名对不上
 */
'use strict'
require('./lib/mutation-guard.cjs');;
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'counter-authenticity-penalty-visibility-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');
const CSS = path.join(root, 'src', 'wasteland-shop.css');

const MUTATIONS = [
  {
    /* 仿品折价被改成五折 —— 机制被改坏了。 */
    name: 'M1 仿品折价被改成五折',
    file: SHOP,
    from: `  var FAKE_PENALTY_FAKE = 0.35;`,
    to: `  var FAKE_PENALTY_FAKE = 0.5;`
  },
  {
    /* 看不准折价被改成九折。 */
    name: 'M2 看不准折价被改成九折',
    file: SHOP,
    from: `  var FAKE_PENALTY_UNSURE = 0.75;`,
    to: `  var FAKE_PENALTY_UNSURE = 0.9;`
  },
  {
    /* 说明函数不再问结算用的那个系数 —— 自己写一份。 */
    name: 'M3 说明函数自己写死系数',
    file: SHOP,
    from: `    var factor = _counterItemPenalty(item);`,
    to: `    var factor = verdict === 'fake' ? 0.35 : 0.75;`
  },
  {
    /* 说明函数不再判断「是不是被折价了」。 */
    name: 'M4 说明函数不再判断折价',
    file: SHOP,
    from: `    if (!verdict || !(factor < 1.0)) return null;`,
    to: `    if (!verdict) return null;`
  },
  {
    /* 说明函数永远返回 null —— 界面拿不到任何说明。 */
    name: 'M5 说明函数永远返回 null',
    file: SHOP,
    from: `    var label = AUTHENTICITY_PENALTY_LABELS[verdict] || '真伪存疑';`,
    to: `    return null;
    var label = AUTHENTICITY_PENALTY_LABELS[verdict] || '真伪存疑';`
  },
  {
    /* 文案表被改坏 —— 玩家看不出是仿品那一条。 */
    name: 'M6 文案表里仿品那一条被改掉',
    file: SHOP,
    from: `    fake:     '鉴出是仿品，只肯给仿品价',`,
    to: `    fake:     '有点问题',`
  },
  {
    /* 语气表被改坏 —— 看不准那条也变成 bad 语气。 */
    name: 'M7 看不准那条的语气被改成 bad',
    file: SHOP,
    from: `    uncertain: 'warn'`,
    to: `    uncertain: 'bad'`
  },
  {
    /* 真伪说明不再并进 notes。 */
    name: 'M8 真伪说明不再并进 notes',
    file: SHOP,
    from: `      if (authAdj) adjNotes = adjNotes.concat([authAdj.note]);`,
    to: `      /* mutated: authenticity note dropped */`
  },
  {
    /* 估值循环不再问说明函数。 */
    name: 'M9 估值循环不再问说明函数',
    file: SHOP,
    from: `      var authAdj = _authenticityAdjustment(item);`,
    to: `      var authAdj = null;`
  },
  {
    /* 逐件行不再记下真伪结论。 */
    name: 'M10 逐件行不再记下真伪结论',
    file: SHOP,
    from: `        authenticity: authAdj ? authAdj.verdict : null,`,
    to: `        authenticity: null,`
  },
  {
    /* 逐件行不再记下折价系数。 */
    name: 'M11 逐件行不再记下折价系数',
    file: SHOP,
    from: `        authenticityFactor: authAdj ? authAdj.factor : null`,
    to: `        authenticityFactor: null`
  },
  {
    /* 柜台状态不再下发仿品折价系数。 */
    name: 'M12 柜台状态不再下发仿品折价系数',
    file: SHOP,
    from: `    cs.fakeVerdictFactor = FAKE_PENALTY_FAKE;`,
    to: `    cs.fakeVerdictFactor = null;`
  },
  {
    /* 柜台状态不再下发看不准折价系数。 */
    name: 'M13 柜台状态不再下发看不准折价系数',
    file: SHOP,
    from: `    cs.unsureVerdictFactor = FAKE_PENALTY_UNSURE;`,
    to: `    cs.unsureVerdictFactor = null;`
  },
  {
    /* 旧存档迁移兜底没了。 */
    name: 'M14 旧存档不再迁移两个系数',
    file: SHOP,
    from: `    if (!Number.isFinite(state.counterState.fakeVerdictFactor)) state.counterState.fakeVerdictFactor = null;`,
    to: `    /* mutated: no migration */`
  },
  {
    /* 收台面货时不清系数。 */
    name: 'M15 收台面货时不清两个系数',
    file: SHOP,
    from: `    cs.fakeVerdictFactor = null;
    cs.unsureVerdictFactor = null;
    return {returned: returned, stranded: stranded};`,
    to: `    /* mutated: stale factors survive */`
  },
  {
    /* 界面不再读仿品折价系数。 */
    name: 'M16 界面不再读仿品折价系数',
    file: UI,
    from: `    if (Number.isFinite(s.fakeVerdictFactor) && s.fakeVerdictFactor < 1) {`,
    to: `    if (false) {`
  },
  {
    /* 界面不再读看不准折价系数。 */
    name: 'M17 界面不再读看不准折价系数',
    file: UI,
    from: `    if (Number.isFinite(s.unsureVerdictFactor) && s.unsureVerdictFactor < 1) {`,
    to: `    if (false) {`
  },
  {
    /* 界面把仿品折价写死成字面量。 */
    name: 'M18 界面把仿品折价写死成字面量',
    file: UI,
    from: `        '鉴出是仿品的货，对方只肯给 ' + _adjustMult(s.fakeVerdictFactor) + ' 计价。'));`,
    to: `        '鉴出是仿品的货，对方只肯给 ×0.35 计价。'));`
  },
  {
    /* 界面把看不准折价写死成字面量。 */
    name: 'M19 界面把看不准折价写死成字面量',
    file: UI,
    from: `        '看不准的货，对方也拿不准，只给 ' + _adjustMult(s.unsureVerdictFactor) + ' 计价。'));`,
    to: `        '看不准的货，对方也拿不准，只给 ×0.75 计价。'));`
  },
  {
    /* 界面不再显示「计价」两个字 —— 只剩结论。 */
    name: 'M20 界面只写结论不写计价',
    file: UI,
    from: `        '鉴出是仿品的货，对方只肯给 ' + _adjustMult(s.fakeVerdictFactor) + ' 计价。'));`,
    to: `        '鉴出是仿品的货。'));`
  },
  {
    /* warn 语气档被去掉 —— 看不准那条跟别的没区别。 */
    name: 'M21 warn 语气档被去掉',
    file: UI,
    from: `               : (note && note.tone === 'warn') ? ' wl-counter-adjust__item--warn' : '';`,
    to: `               : '';`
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
    /* 逐件标记按错误的 id 取 —— 挂错件。 */
    name: 'M23 逐件标记按错误的 id 取',
    file: UI,
    from: `          var badge = _counterAdjustBadge(adjMap[item.id]);`,
    to: `          var badge = _counterAdjustBadge(adjMap['__none__']);`
  },
  {
    /* 样式没了 —— 标记画出来了但没有样式，看着像没写。 */
    name: 'M24 warn 档的样式没了',
    file: CSS,
    from: `.wl-counter-adjust__item--warn {`,
    to: `/* mutated: no style for the warn tone */`
  },
  {
    /* 标记类名对不上 CSS。 */
    name: 'M25 标记类名对不上 CSS',
    file: UI,
    from: `      badge.appendChild(el('span', {class:'wl-counter-adjust__item' + tone},`,
    to: `      badge.appendChild(el('span', {class:'wl-counter-adjust-typo' + tone},`
  },
  {
    /* fallback 不再显示仿品折价。 */
    name: 'M26 fallback 不再显示仿品折价',
    file: SHOP,
    from: `        if (Number.isFinite(cs.fakeVerdictFactor) && cs.fakeVerdictFactor < 1) {`,
    to: `        if (false) {`
  },
  {
    /* fallback 不再显示看不准折价。 */
    name: 'M27 fallback 不再显示看不准折价',
    file: SHOP,
    from: `        if (Number.isFinite(cs.unsureVerdictFactor) && cs.unsureVerdictFactor < 1) {`,
    to: `        if (false) {`
  },
  {
    /* fallback 不逐件标注 —— 台面上那一件没有标记。 */
    name: 'M28 fallback 不逐件标注',
    file: SHOP,
    from: `          var fbAdj = fbAdjMap[id];`,
    to: `          var fbAdj = null;`
  },
  {
    /* fallback 不读逐件调整。 */
    name: 'M29 fallback 不读逐件调整',
    file: SHOP,
    from: `      (Array.isArray(cs.itemAdjustments) ? cs.itemAdjustments : []).forEach(function (a) {`,
    to: `      ([]).forEach(function (a) {`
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
