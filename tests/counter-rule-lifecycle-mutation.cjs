/* 变异测试：把缺陷 D59 的修复逐条撤掉，
 * 确认 tests/counter-rule-lifecycle.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/counter-rule-lifecycle-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const SHOP = path.join(root, 'src', 'wasteland-shop.js');

/* 每个变异：{ 名字, 文件, 从 [A] 换成 [B] }
 * 锚点要短、要唯一 —— 用整段代码当锚点太脆，源码一改就对不上。
 *
 * 注意：源码是 **CRLF** 行尾（Windows 上编辑出来的）。
 * 锚点如果写成 LF，换行符对不上就永远匹配不到 —— 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n，
 * 并且再准备一个 LF 版本，两种都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D59：初始状态里四个字段又没了 —— 界面读到 undefined。 */
    name: 'M1 初始状态不再有标签字段',
    file: SHOP,
    from: `        tagMultiplier:   1.0,
        tagRequiresSet:  false,
        tagQualityFloor: 0,
        tagInstallment:  false,
        /* 缺陷 D62：声誉系数。与标签规则一样**一开始就存在** ——
         * 以前这里没有它，商旅刚上台时它是 undefined，
         * 界面读到 undefined 就把「为什么这个价低」整条咽下去了。 */
        repFactor:       1.0
      },`,
    to: `        tagMultiplier:   undefined,
        tagRequiresSet:  undefined,
        tagQualityFloor: undefined,
        tagInstallment:  undefined,
        repFactor:       undefined
      },`
  },
  {
    /* D59：商旅上台时不摆规则 —— 玩家在摆货前看不到规矩。 */
    name: 'M2 上台时不摆出标签规则',
    file: SHOP,
    from: `    _applyCounterTagRules(npc, 1.0);
`,
    to: `    /* mutated: the counter rules are never shown on arrival */`
  },
  {
    /* D59：台面清空时规矩被清掉 —— 玩家取回货就看不到规矩了。 */
    name: 'M3 台面清空时规矩被清掉',
    file: SHOP,
    from: `      _applyCounterTagRules(npc, 1.0);
      return;`,
    to: `      cs.tagMultiplier   = 1.0;
      cs.tagRequiresSet  = false;
      cs.tagQualityFloor = 0;
      cs.tagInstallment  = false;
      return;`
  },
  {
    /* D59：换商旅时不清规矩 —— 甲的门槛串到乙身上。 */
    name: 'M4 换商旅时不清标签规则（串味）',
    file: SHOP,
    from: `    cs.tagMultiplier   = 1.0;
    cs.tagRequiresSet  = false;
    cs.tagQualityFloor = 0;
    cs.tagInstallment  = false;
    /* 缺陷 D62：声誉系数也得跟着柜台一起清 ——
     * 留着的话，下一位商旅上台时会带着上一位的声誉系数。 */
    cs.repFactor       = 1.0;
    return {returned: returned, stranded: stranded};`,
    to: `    return {returned: returned, stranded: stranded};`
  },
  {
    /* D59：清场时不清规矩 —— 下一位商旅继承上一位的。 */
    name: 'M5 清场时不清标签规则',
    file: SHOP,
    from: `    cs.tagMultiplier   = 1.0;
    cs.tagRequiresSet  = false;
    cs.tagQualityFloor = 0;
    cs.tagInstallment  = false;
    /* 缺陷 D62：声誉系数跟着柜台一起清空。 */
    cs.repFactor       = 1.0;
    state._counterItems = {};`,
    to: `    state._counterItems = {};`
  },
  {
    /* D59：_applyCounterTagRules 抽随机数 —— PRNG 流被推后。 */
    name: 'M6 标签规则读法抽随机数（推后种子流）',
    file: SHOP,
    from: `    var bonus = (NPC.counterTagBonus && NPC.counterTagBonus(npc, {`,
    to: `    Math.random();
    var bonus = (NPC.counterTagBonus && NPC.counterTagBonus(npc, {`
  },
  {
    /* D59：品质门槛被无视 —— 规则只是显示，不参与计算。 */
    name: 'M7 品质门槛不参与计算',
    file: SHOP,
    from: `      if (tagBonus.qualityFloor > 0) {
        var q = (typeof item.quality === 'number') ? item.quality : 3;
        if (q < tagBonus.qualityFloor) itemValue *= 0.7;
      }`,
    to: `      /* mutated: the quality floor is ignored */`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'counter-rule-lifecycle.cjs')],
      {encoding: 'utf8', cwd: root});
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

let caught = 0, missed = 0;
for (const m of MUTATIONS) {
  const src = backups[m.file];
  /* 源码行尾可能不一致 —— 两种变体都试，命中哪个用哪个。 */
  let patched = null;
  for (const conv of [crlf, lf]) {
    const from = conv(m.from), to = conv(m.to);
    if (src.includes(from)) { patched = src.replace(from, to); break; }
  }
  if (patched === null) {
    console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了）');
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
    console.log('MISSED ' + m.name + '  ← 测试抓不住这条！');
    console.log(r.out);
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加强');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
