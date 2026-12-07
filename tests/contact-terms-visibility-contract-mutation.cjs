/* 变异测试 D92：每一条变异都必须被契约测试抓住。
 *
 * 契约测试最容易出的问题是「看着绿，其实什么都没守」——
 * 所以这里对实现的**每一处关键写法**都做一次变异，
 * 看契约会不会红。红了 = 契约确实在守门。
 *
 * 变异覆盖：
 *   · 口径函数被删 / 不再用
 *   · 折扣带写死（不取 CONTACT_DEFS）
 *   · 中点算法被抄成第二份（走散）
 *   · 中点公式被改（与实扣价对不上）
 *   · 门槛写死（不取 CONTACT_DEFS）
 *   · 当前声誉 / 成交笔数取错来源
 *   · 「还差多少」算错（负数、恒为 0）
 *   · 口径函数抽了随机数（PRNG 契约）
 *   · shop 不再下发 terms / progress
 *   · 界面不再读 contact.terms / contact.progress
 *   · 界面退回自己算中点 / 自己找门槛表
 *   · 界面不再写「折扣带」/「中点」/「声誉 N」/「成交 N 笔」/「还差 N」
 *   · 旧的模糊文案回来
 *   · 达标了还写「还差」
 *   · 折扣带只写一条边
 */
'use strict'
require('./lib/mutation-guard.cjs');;
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const TEST = path.join(root, 'tests', 'contact-terms-visibility-contract.cjs');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');

const MUTATIONS = [
  {
    /* 条款口径函数被删掉 —— 契约钉的是「只有一处」。 */
    name: 'M1 条款口径函数被删掉',
    file: SHOP,
    from: `  function _contactTerms(def) {`,
    to: `  function _contactTermsDead(def) {`
  },
  {
    /* 解锁进度口径函数被删掉。 */
    name: 'M2 解锁进度口径函数被删掉',
    file: SHOP,
    from: `  function _contactProgress(contact) {`,
    to: `  function _contactProgressDead(contact) {`
  },
  {
    /* 折扣带写死 —— 不取 CONTACT_DEFS。
     * 改的是 _contactTerms 里的那一份（_contactMid 里也有一份，
     * 但改它不影响输出 —— 那条留给 M5 单独验）。 */
    name: 'M3 折扣带写死',
    file: SHOP,
    from: `    var lo = Number(def.discount[0]);
    var hi = Number(def.discount[1]);
    if (!isFinite(lo) || !isFinite(hi)) return null;
    /* 中点必须与 _contactUnitCost 用的是**同一个算法** ——
     * 不许这里再写一遍 (a+b)/2（抄一份就会走散）。 */
    var mid = _contactMid(def);`,
    to: `    var lo = 0.72;
    var hi = 0.88;
    if (!isFinite(lo) || !isFinite(hi)) return null;
    /* 中点必须与 _contactUnitCost 用的是**同一个算法** ——
     * 不许这里再写一遍 (a+b)/2（抄一份就会走散）。 */
    var mid = _contactMid(def);`
  },
  {
    /* 中点算法被抄成第二份 —— 走散。 */
    name: 'M4 中点算法被抄成第二份',
    file: SHOP,
    from: `    var mid = _contactMid(def);
    if (!isFinite(mid)) return null;`,
    to: `    var mid = (lo + hi) / 2;
    if (!isFinite(mid)) return null;`
  },
  {
    /* 中点公式被改 —— 与实扣价对不上。 */
    name: 'M5 中点公式被改',
    file: SHOP,
    from: `    return (lo + hi) / 2;`,
    to: `    return lo;`
  },
  {
    /* 门槛写死 —— 不取 CONTACT_DEFS。 */
    name: 'M6 声誉门槛写死',
    file: SHOP,
    from: `      repNeed:  def.minRep,`,
    to: `      repNeed:  20,`
  },
  {
    /* 成交门槛写死。 */
    name: 'M7 成交门槛写死',
    file: SHOP,
    from: `      tradesNeed: def.minTrades,`,
    to: `      tradesNeed: 5,`
  },
  {
    /* 当前声誉取错来源。 */
    name: 'M8 当前声誉取错来源',
    file: SHOP,
    from: `    var rep = (state.reputation && state.reputation.overall) || 0;`,
    to: `    var rep = 0;`
  },
  {
    /* 当前成交笔数取错来源。 */
    name: 'M9 当前成交笔数取错来源',
    file: SHOP,
    from: `    var trades = state.tradeCount || 0;`,
    to: `    var trades = 0;`
  },
  {
    /* 「还差声誉」算错 —— 恒为 0（玩家永远不知道自己差多少）。 */
    name: 'M10 还差声誉恒为 0',
    file: SHOP,
    from: `      repLeft:    Math.max(0, def.minRep - rep),`,
    to: `      repLeft:    0,`
  },
  {
    /* 「还差成交」算错。 */
    name: 'M11 还差成交恒为 0',
    file: SHOP,
    from: `      tradesLeft: Math.max(0, def.minTrades - trades),`,
    to: `      tradesLeft: 0,`
  },
  {
    /* 口径函数抽了随机数 —— PRNG 契约。 */
    name: 'M12 口径函数抽了随机数',
    file: SHOP,
    from: `    var rep = (state.reputation && state.reputation.overall) || 0;`,
    to: `    var rep = (state.reputation && state.reputation.overall) || 0;
    Math.random();`
  },
  {
    /* shop 不再下发 terms。 */
    name: 'M13 shop 不再下发 terms',
    file: SHOP,
    from: `          terms:    _contactTerms(_contactDef(c.id)),`,
    to: `          terms:    undefined,`
  },
  {
    /* shop 不再下发 progress。 */
    name: 'M14 shop 不再下发 progress',
    file: SHOP,
    from: `          progress: _contactProgress(c)`,
    to: `          progress: undefined`
  },
  {
    /* 界面不再读 contact.terms。 */
    name: 'M15 界面不再读 contact.terms',
    file: UI,
    from: `      var headTerms = contact.terms || null;`,
    to: `      var headTerms = null;`
  },
  {
    /* 界面不再读 contact.progress。 */
    name: 'M16 界面不再读 contact.progress',
    file: UI,
    from: `      var prog = contact.progress || null;`,
    to: `      var prog = null;`
  },
  {
    /* 界面退回自己算中点 —— 又一份口径。 */
    name: 'M17 界面退回自己算中点',
    file: UI,
    from: `          '（按中点 ×' + Math.round(headTerms.discountMid * 100) + ' 结算）';`,
    to: `          '（结算）';`
  },
  {
    /* 界面不再写「折扣带」。 */
    name: 'M18 界面不再写「折扣带」',
    file: UI,
    from: `        sub += ' · 折扣带 ×' + Math.round(headTerms.discountLow * 100) +`,
    to: `        sub += ' · 优惠 ×' + Math.round(headTerms.discountLow * 100) +`
  },
  {
    /* 界面不再写「中点」。 */
    name: 'M19 界面不再写「中点」',
    file: UI,
    from: `          '（按中点 ×' + Math.round(headTerms.discountMid * 100) + ' 结算）';`,
    to: `          '（按中间 ×' + Math.round(headTerms.discountMid * 100) + ' 结算）';`
  },
  {
    /* 界面不再写「声誉 N」。 */
    name: 'M20 界面不再写「声誉 N」',
    file: UI,
    from: `          needBits.push('声誉 ' + prog.repNeed +`,
    to: `          needBits.push('名望 ' + prog.repNeed +`
  },
  {
    /* 界面不再写「成交 N 笔」。 */
    name: 'M21 界面不再写「成交 N 笔」',
    file: UI,
    from: `          needBits.push('成交 ' + prog.tradesNeed + ' 笔' +`,
    to: `          needBits.push('单子 ' + prog.tradesNeed + ' 笔' +`
  },
  {
    /* 界面不再写「现在 N」。 */
    name: 'M22 界面不再写「现在 N」',
    file: UI,
    from: `            '（现在 ' + prog.rep + (prog.repLeft > 0 ? '，还差 ' + prog.repLeft : '，已达标') + '）');`,
    to: `            '（' + (prog.repLeft > 0 ? '还差 ' + prog.repLeft : '已达标') + '）');`
  },
  {
    /* 界面不再写「还差 N」。 */
    name: 'M23 界面不再写「还差 N」',
    file: UI,
    from: `            '（现在 ' + prog.rep + (prog.repLeft > 0 ? '，还差 ' + prog.repLeft : '，已达标') + '）');`,
    to: `            '（现在 ' + prog.rep + '）');`
  },
  {
    /* 旧的模糊文案回来 —— 门槛又看不见了。 */
    name: 'M24 旧的模糊文案回来',
    file: UI,
    from: `          sub = '尚未打通 · 需要 ' + needBits.join(' · ');`,
    to: `          sub = '尚未打通 · 需要更高声誉与更多成交';`
  },
  {
    /* 达标了还写「还差」。 */
    name: 'M25 达标了还写「还差」',
    file: UI,
    from: `            '（现在 ' + prog.rep + (prog.repLeft > 0 ? '，还差 ' + prog.repLeft : '，已达标') + '）');`,
    to: `            '（现在 ' + prog.rep + '，还差 ' + prog.repLeft + '）');`
  },
  {
    /* 折扣带只写一条边 —— 带变成了点。 */
    name: 'M26 折扣带只写一条边',
    file: UI,
    from: `        sub += ' · 折扣带 ×' + Math.round(headTerms.discountLow * 100) +
          '~×' + Math.round(headTerms.discountHigh * 100) +`,
    to: `        sub += ' · 折扣带 ×' + Math.round(headTerms.discountLow * 100) +`
  },
  {
    /* 逐行那条也不再写折扣带。 */
    name: 'M27 逐行不再写折扣带',
    file: UI,
    from: `          var terms = contact.terms || null;
          if (terms && isFinite(terms.discountLow) && isFinite(terms.discountHigh)) {`,
    to: `          var terms = null;
          if (terms && isFinite(terms.discountLow) && isFinite(terms.discountHigh)) {`
  },
  {
    /* 逐行那条只写中点，不写带。 */
    name: 'M28 逐行只写中点',
    file: UI,
    from: `            sub += ' · 折扣带 ×' + Math.round(terms.discountLow * 100) +
              '~×' + Math.round(terms.discountHigh * 100) +
              '（按中点 ×' + Math.round(terms.discountMid * 100) + ' 结算）';`,
    to: `            sub += ' · 折扣 ×' + Math.round(terms.discountMid * 100) + '%';`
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
