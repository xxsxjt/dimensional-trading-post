/* 变异测试 D76：把 D76 的实现改坏，契约测试必须抓住
 *
 * 守门的原则：
 *   每一条变异都**破坏 D76 的修复**，
 *   契约测试必须**全部**抓住 ——
 *   抓不住一条，就说明那条契约是假的。
 *
 * 本套件特别盯住四件容易退化的东西：
 *   · 三层修正（档位 / 标签 / 电力）会不会又散开
 *   · 结算会不会又回头自己算标签修正
 *   · 面板上的空手率字样会不会又消失
 *   · 结算会不会又不用「派出那一刻」定下来的那个数
 *
 * 用法：node tests/dispatch-empty-rate-visibility-contract-mutation.cjs
 */
'use strict';
require('./lib/mutation-guard.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const CONTRACT = path.join(root, 'tests/dispatch-empty-rate-visibility-contract.cjs');

const FILES = {
  shop: path.join(root, 'src/wasteland-shop.js'),
  ui: path.join(root, 'src/wasteland-ui.js')
};

const ORIGINAL = {};
for (const k of Object.keys(FILES)) ORIGINAL[k] = fs.readFileSync(FILES[k], 'utf8');

/* 每条变异：[名字, 文件键, 原文, 替换成] */
const MUTATIONS = [
  /* ── 一、单一真值源 ───────────────────────────────────── */
  ['M1 _emptyHandedRate 不吃档位基准',
    'shop',
    "    var base = tier && typeof tier.emptyHanded === 'number' ? tier.emptyHanded : 0.2;",
    '    var base = 0.2;'],

  ['M2 _emptyHandedRate 不吃委托人标签',
    'shop',
    '    var tagDelta = 0;\n    if (NPC && NPC.dispatchEmptyFactor && npc) {',
    '    var tagDelta = 0;\n    if (false) {'],

  ['M3 _emptyHandedRate 不吃在线电力修正',
    'shop',
    '    var relief = _powerOnline() ? ((_slot(\'power\').level || 0) * DISPATCH_POWER_RELIEF) : 0;\n    var rate = base - relief;',
    '    var relief = 0;\n    var rate = base;'],

  ['M4 下限被删掉（空手率可以变成 0）',
    'shop',
    '    if (rate < DISPATCH_EMPTY_FLOOR) rate = DISPATCH_EMPTY_FLOOR;',
    '    if (rate < 0) rate = 0;'],

  ['M5 上限被删掉（空手率可以变成 1 = 派遣没意义）',
    'shop',
    '    if (rate > 0.95) rate = 0.95;',
    '    if (rate > 99) rate = 99;'],

  /* ── 二、结算必须走同一个口径 ─────────────────────────── */
  ['M6 结算路径又自己调 dispatchEmptyFactor（口径分叉）',
    'shop',
    '      var rateInfo = (typeof dispatch.emptyRate === \'number\' && isFinite(dispatch.emptyRate))\n        ? {rate: dispatch.emptyRate, base: dispatch.emptyRateBase, tagDelta: 0, tagged: false}\n        : _emptyHandedRate(tier, {tags: dispatch.tags || []});',
    '      var rateInfo = _emptyHandedRate(tier, {tags: dispatch.tags || []});\n      var tagDelta = NPC.dispatchEmptyFactor({tags: dispatch.tags || []});\n      if (tagDelta) rateInfo.rate = Math.max(0, Math.min(0.95, rateInfo.rate + tagDelta));'],

  ['M7 结算不读派出那一刻的数（电力一变就对不上）',
    'shop',
    "      var rateInfo = (typeof dispatch.emptyRate === 'number' && isFinite(dispatch.emptyRate))\n        ? {rate: dispatch.emptyRate, base: dispatch.emptyRateBase, tagDelta: 0, tagged: false}\n        : _emptyHandedRate(tier, {tags: dispatch.tags || []});",
    '      var rateInfo = _emptyHandedRate(tier, {tags: dispatch.tags || []});'],

  ['M8 结算路径写死一个默认概率（0.2）',
    'shop',
    '      var chance = rateInfo.rate;',
    '      var chance = 0.2;'],

  /* ── 三、派出时必须把数存下来 ─────────────────────────── */
  ['M9 派出时不记空手率',
    'shop',
    '    trip.emptyRate = emptyRate.rate;\n    trip.emptyRateBase = emptyRate.base;',
    '    trip.emptyRate = undefined;\n    trip.emptyRateBase = undefined;'],

  /* ── 四、面板上必须看得见 ─────────────────────────────── */
  ['M10 面板不下发档位基准空手率',
    'shop',
    '          emptyBase: t.emptyHanded,',
    '          emptyBase: undefined,'],

  ['M11 面板不下发按委托人的空手率',
    'shop',
    '          emptyByNpc: emptyByNpc',
    '          emptyByNpc: undefined'],

  ['M12 界面不写空手率那一段',
    'ui',
    "        if (tierEmpty != null) {\n          var emptyText = '空手 ' + Math.round(tierEmpty * 100) + '%';",
    "        if (false) {\n          var emptyText = '空手 ' + Math.round(tierEmpty * 100) + '%';"],

  ['M13 界面的空手率写死成一个数（不来自数据）',
    'ui',
    "          var emptyText = '空手 ' + Math.round(tierEmpty * 100) + '%';",
    "          var emptyText = '空手 17%';"],

  ['M14 界面把基准写成了实际值（省了多少看不出来）',
    'ui',
    "          if (tier.emptyBase != null && tier.emptyBase > tierEmpty) {\n            emptyText += '（基准 ' + Math.round(tier.emptyBase * 100) + '%，省 ' +",
    "          if (false) {\n            emptyText += '（基准 ' + Math.round(tier.emptyBase * 100) + '%，省 ' +"],

  ['M15 换人时不重画档位那一排（屏上写着甲，派出去的是乙）',
    'ui',
    '        if (renderTierRows) renderTierRows();',
    '        /* mutated: 不重画 */'],

  ['M16 在途派遣不显示空手率',
    'ui',
    "        if (typeof trip.emptyRate === 'number' && isFinite(trip.emptyRate)) {",
    "        if (false) {"],

  /* ── 五、事件必须报出实际空手率 ─────────────────────── */
  ['M17 派遣事件不写空手率',
    'shop',
    "      '，空手率 ' + Math.round(emptyRate.rate * 100) + '%' +",
    "      '，空手率X ' + Math.round(emptyRate.rate * 100) + '%' +"],

  ['M18 空手事件不写空手率',
    'shop',
    "          '这趟的空手率是 ' + Math.round(rateInfo.rate * 100) + '%。' +",
    "          '这趟的空手率是X ' + Math.round(rateInfo.rate * 100) + '%。' +"]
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

console.log('\n=== 变异测试 D76：派遣的空手率 ===');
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
