/* 变异测试 D75：把 D75 的实现改坏，契约测试必须抓住
 *
 * 守门的原则：
 *   每一条变异都**破坏 D75 的修复**，
 *   契约测试必须**全部**抓住 ——
 *   抓不住一条，就说明那条契约是假的。
 *
 * 本套件特别盯住三件容易退化的东西：
 *   · 「高体力」的折扣会不会又兑现不了（回到基准值）
 *   · 报错文案会不会又报基准值
 *   · 面板上的体力字样会不会又消失
 *
 * 用法：node tests/dispatch-stamina-visibility-contract-mutation.cjs
 */
'use strict';
require('./lib/mutation-guard.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const CONTRACT = path.join(root, 'tests/dispatch-stamina-visibility-contract.cjs');

const FILES = {
  shop: path.join(root, 'src/wasteland-shop.js'),
  ui: path.join(root, 'src/wasteland-ui.js')
};

const ORIGINAL = {};
for (const k of Object.keys(FILES)) ORIGINAL[k] = fs.readFileSync(FILES[k], 'utf8');

/* 每条变异：[名字, 文件键, 原文, 替换成] */
const MUTATIONS = [
  /* ── 一、单一真值源 ───────────────────────────────────── */
  ['M1 sendDispatch 里另算一遍基准成本（两处口径）',
    'shop',
    '    var staminaCost = _dispatchStaminaCost(tier, candidate);',
    '    var staminaCost = {base: STAMINA_DISPATCH_COST + (tier.days || 0) * STAMINA_DISPATCH_DAY_COST, factor: 1.0, actual: STAMINA_DISPATCH_COST + (tier.days || 0) * STAMINA_DISPATCH_DAY_COST, discounted: false};'],

  ['M2 sendDispatch 不调用 _dispatchStaminaCost',
    'shop',
    '    var staminaCost = _dispatchStaminaCost(tier, candidate);',
    '    var staminaCost = {base: 0, factor: 1.0, actual: 0, discounted: false};'],

  /* ── 二、检查与扣费必须是同一个数 ─────────────────────── */
  ['M3 前置检查改回用基准值（折扣兑现不了）',
    'shop',
    '    if (_stamina() < staminaCost.actual) {',
    '    if (_stamina() < staminaCost.base) {'],

  ['M4 实际扣费改回用基准值',
    'shop',
    '    _spendStamina(staminaCost.actual);',
    '    _spendStamina(staminaCost.base);'],

  ['M5 折扣系数被忽略（高体力不再省）',
    'shop',
    '    var factor = (NPC && NPC.dispatchStaminaFactor && NPC.dispatchStaminaFactor(npc)) || 1.0;',
    '    var factor = 1.0;'],

  ['M6 折扣上限被写成 < 1（高体力反而更贵）',
    'shop',
    '    if (!isFinite(factor) || factor <= 0 || factor > 1) factor = 1.0;',
    '    if (!isFinite(factor) || factor <= 0) factor = 1.0;'],

  ['M7 实付值被四舍五入成基准',
    'shop',
    '    var actual = Math.max(1, Math.round(base * factor));',
    '    var actual = base;'],

  /* ── 三、文案必须报实付值 ────────────────────────────── */
  ['M8 报错文案改报基准值',
    'shop',
    "        '派人前往' + tier.label + '需要 ' + staminaCost.actual + ' 点体力，当前只剩 ' +",
    "        '派人前往' + tier.label + '需要 ' + staminaCost.base + ' 点体力，当前只剩 ' +"],

  ['M9 报错文案把实付值写死',
    'shop',
    "        '派人前往' + tier.label + '需要 ' + staminaCost.actual + ' 点体力，当前只剩 ' +",
    "        '派人前往' + tier.label + '需要 29 点体力，当前只剩 ' +"],

  /* ── 四、面板必须看得见 ──────────────────────────────── */
  ['M10 面板数据不下发 stamina',
    'shop',
    '          staminaBase: c.base,\n          stamina: c.actual,',
    '          staminaBase: undefined,\n          stamina: undefined,'],

  ['M11 面板数据不下发当前体力',
    'shop',
    '        stamina:       _stamina(),\n        staminaMax:    STAMINA_MAX,',
    '        stamina:       undefined,\n        staminaMax:    undefined,'],

  ['M12 面板数据不下发 staminaByNpc',
    'shop',
    '          staminaByNpc: byNpc,',
    '          staminaByNpc: undefined,'],

  ['M13 界面不显示体力那一行',
    'ui',
    "          metaParts.push(stamText);",
    "          metaParts.push('');"],

  ['M14 界面不显示当前体力',
    'ui',
    "    if (d.stamina != null) {\n      container.appendChild(el('p', {class:'wl-dispatch__stamina'},",
    "    if (false) {\n      container.appendChild(el('p', {class:'wl-dispatch__stamina'},"],

  ['M15 体力不够时不禁用按钮',
    'ui',
    '      btn.disabled = !affordable || full || !haveStamina;',
    '      btn.disabled = !affordable || full;'],

  ['M16 界面把体力数字写死',
    'ui',
    "          var stamText = '体力 ' + tierStamina;",
    "          var stamText = '体力 17';"],
  ['M17 界面不显示「省了多少」',
    'ui',
    "          if (tier.staminaBase != null && tier.staminaBase > tierStamina) {",
    "          if (false) {"],

  /* ── 五、staminaCost 不许只写不读 ─────────────────────── */
  ['M18 界面不显示在途队伍已耗的体力',
    'ui',
    "        if (typeof trip.staminaCost === 'number' && isFinite(trip.staminaCost)) {",
    "        if (false) {"],

  ['M19 存档不记 staminaCost',
    'shop',
    '    trip.staminaCost = staminaCost.actual;',
    '    trip.staminaCost = undefined;'],

  ['M20 存档不记基准值与系数',
    'shop',
    '    trip.staminaBase = staminaCost.base;\n    trip.staminaFactor = staminaCost.factor;',
    ''],

  /* ── 六、事件必须说出体力消耗 ────────────────────────── */
  ['M21 派遣事件不说体力消耗',
    'shop',
    "      '支出补给费 ¤' + tier.fee + '，消耗体力 ' + staminaCost.actual + ' 点' +",
    "      '支出补给费 ¤' + tier.fee + '，' +"],

  ['M22 派遣事件不说省了多少',
    'shop',
    "      (staminaCost.discounted ? '（基准 ' + staminaCost.base + ' 点，省了 ' +\n        (staminaCost.base - staminaCost.actual) + ' 点）' : '') +",
    "      '' +"]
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

console.log('\n=== 变异测试 D75：派遣的体力代价 ===');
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
