require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D62 的修复逐条撤掉，
 * 确认 tests/rep-consequence-contract.cjs **真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本跑 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/rep-consequence-contract-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const NPCJS = path.join(root, 'src', 'wasteland-npc.js');
const UI = path.join(root, 'src', 'wasteland-ui.js');
const CSS = path.join(root, 'src', 'wasteland-shop.css');

/* 每个变异：{ 名字, 文件, 从 [A] 换成 [B] }
 *
 * 锚点要短、要唯一 —— 用整段代码当锚点太脆，源码一改就对不上。
 *
 * 注意：源码是 **CRLF** 行尾（Windows 上编辑出来的），
 * 锚点如果写成 LF，换行符对不上就永远匹配不到 —— 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n，
 * 并且再准备一份 LF 版本，两种都试。*/
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D62：系数表整个删掉 —— 声誉彻底不参与出价了 */
    name: 'M1 系数表整个删掉',
    file: NPCJS,
    from: `  var REP_FACTOR_TABLE = [
    {min: 0,    factor: 1.00},
    {min: -20,  factor: 0.95},
    {min: -40,  factor: 0.90},
    {min: -60,  factor: 0.85},
    {min: -80,  factor: 0.80},
    {min: -100, factor: 0.75}
  ];`,
    to: `  var REP_FACTOR_TABLE = [];`
  },
  {
    /* D62：所有档的系数被抹成 1.00 —— 表还在，但没后果 */
    name: 'M2 所有档的系数抹成 1.00',
    file: NPCJS,
    from: `    {min: -20,  factor: 0.95},
    {min: -40,  factor: 0.90},
    {min: -60,  factor: 0.85},
    {min: -80,  factor: 0.80},
    {min: -100, factor: 0.75}`,
    to: `    {min: -20,  factor: 1.00},
    {min: -40,  factor: 1.00},
    {min: -60,  factor: 1.00},
    {min: -80,  factor: 1.00},
    {min: -100, factor: 1.00}`
  },
  {
    /* D62：表排反了 —— 从 -100 往上排。
     *
     * 这是**静默**的错误：查表取第一个命中档，
     * 排反了之后 -10 和 -100 都拿到 0.75，
     * 「掉一点点名声」和「掉到底」压得一样狠。
     *
     * 只断言「负数 < 零」的话两种排法都过 —— 必须显式抓这一条。*/
    name: 'M3 表排反了（查表取错档）',
    file: NPCJS,
    from: `  var REP_FACTOR_TABLE = [
    {min: 0,    factor: 1.00},
    {min: -20,  factor: 0.95},
    {min: -40,  factor: 0.90},
    {min: -60,  factor: 0.85},
    {min: -80,  factor: 0.80},
    {min: -100, factor: 0.75}
  ];`,
    to: `  var REP_FACTOR_TABLE = [
    {min: -100, factor: 0.75},
    {min: -80,  factor: 0.80},
    {min: -60,  factor: 0.85},
    {min: -40,  factor: 0.90},
    {min: -20,  factor: 0.95},
    {min: 0,    factor: 1.00}
  ];`
  },
  {
    /* D62：地板被拿掉 —— 名声烂到什么程度都还有折扣下限？不对，
     * 这里是**系数能压到 0** —— 玩家直接归零。 */
    name: 'M4 系数能压到 0（地板失效）',
    file: NPCJS,
    from: `    {min: -100, factor: 0.75}
  ];`,
    to: `    {min: -100, factor: 0.00}
  ];`
  },
  {
    /* D62：负声誉被特判成 1.0 —— 声誉为负不压价（回到缺陷状态） */
    name: 'M5 负声誉不再压价',
    file: NPCJS,
    from: `    if (v >= 0) return 1.0;`,
    to: `    if (v >= -1000) return 1.0;`
  },
  {
    /* D62：正声誉开始加价 —— 开了套利链 */
    name: 'M6 正声誉开始加价',
    file: NPCJS,
    from: `    if (v >= 0) return 1.0;`,
    to: `    if (v >= 0) return 1.10;`
  },
  {
    /* D62：查表循环被撤 —— 一律返回默认值 */
    name: 'M7 查表循环被撤（一律 1.0）',
    file: NPCJS,
    from: `    for (var i = 0; i < REP_FACTOR_TABLE.length; i++) {
      if (v >= REP_FACTOR_TABLE[i].min) return REP_FACTOR_TABLE[i].factor;
    }
    return REP_FACTOR_DEFAULT;`,
    to: `    return 1.0;`
  },
  {
    /* D62：系数不再乘进出价 —— 表还在算，但根本没接上 */
    name: 'M8 系数不再乘进出价',
    file: SHOP,
    from: `    var multiplier = npc.premium * cs.attitude * wantBonus * bulkBonus *
                     agedBonus * negotiateBonus * tagBonus.multiplier * repFactor;`,
    to: `    var multiplier = npc.premium * cs.attitude * wantBonus * bulkBonus *
                     agedBonus * negotiateBonus * tagBonus.multiplier;`
  },
  {
    /* D62：_repFactor 恒返回 1.0 —— 接线还在，但取不到系数 */
    name: 'M9 _repFactor 恒返回 1.0',
    file: SHOP,
    from: `  function _repFactor() {
    var f = 1.0;`,
    to: `  function _repFactor() {
    var f = 1.0;
    return 1.0;`
  },
  {
    /* D62：柜台上记的系数与实际压价**对不上** ——
     * 价格被压了（出价确实低了），但界面读到的系数是 1.0，
     * 于是柜台不显示任何压价提示。
     *
     * 这比「干脆不赋值」更阴险：后者看起来像冗余赋值（删了也没事），
     * 前者会让玩家看到「价格莫名偏低」却找不到原因。*/
    name: 'M10 柜台记的系数与实际压价不符（压了价但界面说没压）',
    file: SHOP,
    from: `    cs.repFactor = repFactor;`,
    to: `    cs.repFactor = 1.0;`
  },
  {
    /* D62：柜台界面不显示压价后果 —— 玩家看不到为什么价低 */
    name: 'M11 柜台界面不显示压价提示',
    file: UI,
    from: `    if (Number.isFinite(s.repFactor) && s.repFactor < 1) {`,
    to: `    if (false) {`
  },
  {
    /* D62：声望板不显示压价后果 */
    name: 'M12 声望板不显示压价说明',
    file: UI,
    from: `    if (overall < 0) {`,
    to: `    if (false) {`
  },
  {
    /* D62：兜底渲染不显示压价后果 —— 载入方式不同就看不到原因 */
    name: 'M13 兜底渲染不显示压价后果',
    file: SHOP,
    from: `        if (Number.isFinite(cs.repFactor) && cs.repFactor < 1) {`,
    to: `        if (false) {`
  },
  {
    /* D62：柜台清空时系数不复位 —— 下一位商旅继承上一位的 */
    name: 'M14 柜台清空时系数不复位',
    file: SHOP,
    from: `    cs.repFactor       = 1.0;
    return {returned: returned, stranded: stranded};`,
    to: `    /* mutated: the factor is not reset when the counter is cleared */`
  },
  {
    /* D62：旧存档迁移不补系数 —— 读档后系数是 undefined */
    name: 'M15 旧存档迁移不补系数',
    file: SHOP,
    from: `    if (!Number.isFinite(state.counterState.repFactor) || state.counterState.repFactor <= 0) {
      state.counterState.repFactor = _repFactor();
    }`,
    to: `    /* mutated: old saves never get a reputation factor */`
  },
  {
    /* D62：压价提示没有样式 —— 跟普通提示长得一样，玩家扫不出来 */
    name: 'M16 压价提示没有样式',
    file: CSS,
    from: `.wl-counter-hint--bad { color: #ff9fb0; font-weight: 600; }`,
    to: `/* mutated: no style for the reputation discount hint */`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'rep-consequence-contract.cjs')],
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
  console.log('基线就红 —— 先修好再谈变异测试。');
  console.log(baseline.out);
  process.exit(1);
}
console.log('基线：测试全绿');
console.log('');

let caught = 0, missed = 0;
for (const m of MUTATIONS) {
  const src = backups[m.file];
  /* 源码行尾可能不一 —— 两种变体都试，命中哪个用哪个 */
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
