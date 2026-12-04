/* 变异测试 D74：把 D74 的实现改坏，契约测试必须抓住
 *
 * 守门的原则：
 *   每一条变异都是**把 D74 的修复去掉**，
 *   契约测试必须**全部**抓住 ——
 *   抓不住一条，就说明那条契约是假的。
 *
 * 用法：node tests/counter-tag-price-effect-contract-mutation.cjs
 */
'use strict';
require('./lib/mutation-guard.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const CONTRACT = path.join(root, 'tests/counter-tag-price-effect-contract.cjs');

const FILES = {
  npc: path.join(root, 'src/wasteland-npc.js'),
  shop: path.join(root, 'src/wasteland-shop.js'),
  ui: path.join(root, 'src/wasteland-ui.js')
};

const ORIGINAL = {};
for (const k of Object.keys(FILES)) ORIGINAL[k] = fs.readFileSync(FILES[k], 'utf8');

/* 每条变异：[名字, 文件键, 原文, 替换成] */
const MUTATIONS = [
  ['M1 breakdown 整个不返回',
    'npc', '      breakdown: breakdown\n', '      breakdown: []\n'],

  ['M2 breakdown 里的 counter 恒为 0',
    'npc', 'breakdown.push({tag: tags[j], counter: eff2.counter});',
    'breakdown.push({tag: tags[j], counter: 0});'],

  ['M3 breakdown 只取第一个标签',
    'npc', 'breakdown.push({tag: tags[j], counter: eff2.counter});',
    'if (breakdown.length === 0) breakdown.push({tag: tags[j], counter: eff2.counter});'],

  ['M4 柜台状态不存 breakdown',
    'shop', '    cs.tagBreakdown = Array.isArray(bonus.breakdown) ? bonus.breakdown.slice() : [];',
    '    cs.tagBreakdown = [];'],

  ['M5 breakdown 存成空数组',
    'shop', '    cs.tagBreakdown = Array.isArray(bonus.breakdown) ? bonus.breakdown.slice() : [];',
    '    cs.tagBreakdown = [];'],

  ['M6 商旅下台时不重置 breakdown',
    'shop', '    /* 缺陷 D74：逐标签贡献也一起清。 */\n    cs.tagBreakdown    = [];\n',
    ''],

  ['M6b 成交清场时不重置 breakdown',
    'shop', '    /* 缺陷 D74：逐标签贡献跟着柜台一起清空。 */\n    cs.tagBreakdown    = [];\n',
    ''],

  ['M7 界面不显示 breakdown',
    'ui', '    var tagBreakdown = Array.isArray(s.tagBreakdown) ? s.tagBreakdown : [];',
    '    var tagBreakdown = [];'],

  ['M8 界面把乘数算成 counter 本身',
    'ui', 'var mult = 1 + c;', 'var mult = c;'],

  ['M9 界面把乘数写死成 1',
    'ui', 'var mult = 1 + c;', 'var mult = 1;'],

  ['M10 fallback 不显示 breakdown',
    'shop', '        var tagParts = (Array.isArray(cs.tagBreakdown) ? cs.tagBreakdown : []).map(function (b) {',
    '        var tagParts = [].map(function (b) {'],

  ['M11 柜台初始状态没有 tagBreakdown',
    'shop', '        tagBreakdown:    [],\n', ''],

  ['M12 迁移不补 tagBreakdown',
    'shop', '    if (!Array.isArray(state.counterState.tagBreakdown)) state.counterState.tagBreakdown = [];\n', ''],

  ['M13 整单折扣不报出去（列出来的乘数对不上实际价）',
    'npc', '        setDiscount = setMult;\n', ''],

  ['M14 整单折扣不乘进出价（机制坏了）',
    'npc', '        mult *= setMult;\n', ''],

  ['M15 界面把乘数算成 counter 本身',
    'ui', 'var mult = 1 + c;', 'var mult = c;']
];

function runContract() {
  try {
    const out = execFileSync(process.execPath, [CONTRACT], {cwd: root, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']});
    return {ok: true, out: out};
  } catch (e) {
    return {ok: false, out: (e.stdout || '') + (e.stderr || '')};
  }
}

function restore() {
  for (const k of Object.keys(FILES)) fs.writeFileSync(FILES[k], ORIGINAL[k], 'utf8');
}

/* 源码可能是 CRLF 也可能是 LF ——
 * 变异点必须两种都能对上，否则会「找不到变异点」，
 * 而「找不到」会被当成漏网，把测试结果搅乱。 */
function applyMutation(src, from, to) {
  const candidates = [from, from.replace(/\n/g, '\r\n')];
  for (const c of candidates) {
    const idx = src.indexOf(c);
    if (idx >= 0) {
      const rep = c.indexOf('\r\n') >= 0 ? to.replace(/\n/g, '\r\n') : to;
      return {hit: true, out: src.slice(0, idx) + rep + src.slice(idx + c.length)};
    }
  }
  return {hit: false, out: src};
}

console.log('\n=== 变异测试 D74：柜台标签的价格后果 ===');
console.log('');

/* 先跑一次未变异的，确认基线是绿的 */
restore();
const base = runContract();
if (!base.ok) {
  console.log('基线就不绿 —— 先修好再谈变异：');
  console.log(base.out);
  process.exit(1);
}
console.log('基线：PASS（未变异）');
console.log('');

let caught = 0, missed = 0;
const missedList = [];

for (const [name, key, from, to] of MUTATIONS) {
  restore();
  const res = applyMutation(ORIGINAL[key], from, to);
  if (!res.hit) {
    console.log('SKIP ' + name + '（找不到变异点，源码变了）');
    missed++;
    missedList.push(name + '（变异点找不到）');
    continue;
  }
  fs.writeFileSync(FILES[key], res.out, 'utf8');

  const r = runContract();
  if (!r.ok) {
    caught++;
    /* 找出是哪一条断言抓住的 */
    const failed = (r.out.match(/^FAIL[^\n]*/gm) || []).slice(0, 2);
    console.log('CAUGHT ' + name);
    failed.forEach(f => console.log('        ' + f.trim().slice(0, 110)));
  } else {
    missed++;
    missedList.push(name);
    console.log('MISSED ' + name + '  ← 契约没抓住，变异漏网');
  }
}

restore();
console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网的变异：');
  missedList.forEach(m => console.log('  · ' + m));
}
console.log('RESULT: ' + (missed ? 'FAIL' : 'PASS'));
process.exit(missed ? 1 : 0);
