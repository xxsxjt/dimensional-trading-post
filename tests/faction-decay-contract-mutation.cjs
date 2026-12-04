require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D61 的修复逐条撤掉，
 * 确认 tests/faction-decay-contract.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/faction-decay-contract-mutation.cjs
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
 * 注意：源码是 **CRLF** 行尾（Windows 上编辑出来的）。
 * 锚点如果写成 LF，换行符对不上就永远匹配不到 —— 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n，
 * 并且再准备一个 LF 版本，两种都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D61：分阵营后果表整个删掉 —— 棘轮回来了。 */
    name: 'M1 分阵营后果表整个删掉',
    file: NPCJS,
    from: `  var FACTION_CONSEQUENCE = {
    face:   {self: -6, other: 0},
    report: {self: -8, other: -8},
    spread: {self: -5, other: 0},
    note:   {self: -3, other: 0}
  };`,
    to: `  var FACTION_CONSEQUENCE = {};`
  },
  {
    /* D61：face 的分阵营扣减被抹成 0 —— 当场翻脸不再扣分阵营。 */
    name: 'M2 face 的分阵营扣减抹成 0',
    file: NPCJS,
    from: `    face:   {self: -6, other: 0},`,
    to: `    face:   {self: 0, other: 0},`
  },
  {
    /* D61：note 的分阵营扣减被抹成 0 —— 延迟追责不再扣分阵营。 */
    name: 'M3 note 的分阵营扣减抹成 0',
    file: NPCJS,
    from: `    note:   {self: -3, other: 0}`,
    to: `    note:   {self: 0, other: 0}`
  },
  {
    /* D61：report 不再牵连执法派 —— 「举报执法队」名不副实。 */
    name: 'M4 report 不再牵连执法派',
    file: NPCJS,
    from: `    report: {self: -8, other: -8},`,
    to: `    report: {self: -8, other: 0},`
  },
  {
    /* D61：后果表的 delta 变成正数 —— 「扣分阵营」变成「加分阵营」，
     * 棘轮不但没拆掉，还被焊死了。 */
    name: 'M5 后果表的 delta 变成正数',
    file: NPCJS,
    from: `    face:   {self: -6, other: 0},`,
    to: `    face:   {self: 6, other: 0},`
  },
  {
    /* D61：当场翻脸不再扣分阵营 —— face 分支那笔被撤掉。 */
    name: 'M6 当场翻脸不扣分阵营声望',
    file: SHOP,
    from: `        var faceEffect = NPC.factionConsequence
          ? NPC.factionConsequence('face', faceFaction) : null;
        if (faceEffect && faceEffect.factions) {
          NPC.applyEffect(state.reputation, faceEffect);
        }`,
    to: `        /* mutated: no faction penalty on an on-the-spot rejection */`
  },
  {
    /* D61：延迟追责不再扣分阵营 —— repEffect 里那一笔被撤掉。 */
    name: 'M7 延迟追责不扣分阵营声望',
    file: SHOP,
    from: `      if (fbEffect && fbEffect.factions) {
        feedback.repEffect.factions = fbEffect.factions;
      }`,
    to: `      /* mutated: the delayed feedback no longer touches faction reputation */`
  },
  {
    /* D61：后果表抽随机数 —— 玩家无法预判要赔多少，
     * 而且会把 PRNG 流往后推（种子回归全飘）。 */
    name: 'M8 后果表抽随机数',
    file: NPCJS,
    from: `    var effect = {};
    if (rule.self) {`,
    to: `    var effect = {};
    rule.self = -Math.floor(Math.random() * 8) - 1;
    if (rule.self) {`
  },
  {
    /* D61：不存在的阵营名也放行 —— 那笔扣减会被静默丢掉，
     * 变成「注释说扣了、代码没扣」。 */
    name: 'M9 不存在的阵营名也放行',
    file: NPCJS,
    from: `    if (!faction || FACTIONS.indexOf(faction) === -1) return null;`,
    to: `    if (!faction) return null;`
  },
  {
    /* D61：不追责的后果也开始扣 —— 「谁都没说什么也扣分阵营」。 */
    name: 'M10 不追责的后果也开始扣分阵营',
    file: NPCJS,
    from: `    var rule = FACTION_CONSEQUENCE[outcome];
    if (!rule) return null;                       // 不追责 = 不扣`,
    to: `    var rule = FACTION_CONSEQUENCE[outcome] || {self: -1, other: 0};
    if (!rule) return null;`
  },
  {
    /* D61：欠条板不显示该阵营声望 —— 判据不在决策点上。 */
    name: 'M11 欠条板不显示阵营声望',
    file: UI,
    from: `      if (rec.faction) {
        var fv = Number(factions[rec.faction]);`,
    to: `      if (false) {
        var fv = Number(factions[rec.faction]);`
  },
  {
    /* D61：商店不把声望交给欠条板 —— 板子拿不到判据。
     *
     * 【锚点为什么只卡这一行】
     * 第一次写这个变异时，锚点圈的是
     *     UI.renderReceivables(recvEl, receivables, {
     *       today: state.day,
     * 把它换成 `today: state.day, reputation: null,` ——
     * 结果**后面那句 `reputation: state.reputation` 还在**，
     * 对象字面量里后面的键覆盖前面的，变异等于没生效。
     *
     * 教训：**变异锚点必须精确指向要改的那一处**，
     * 「在它前面插一行」不是改它。
     * 锚点圈住整段、改成整段，才是真正的单点变异。 */
    name: 'M12 商店不把声望交给欠条板',
    file: SHOP,
    from: `          reputation: state.reputation
        });`,
    to: `          reputation: null
        });`
  },
  {
    /* D61：欠条板的判据没有样式 —— 等于没画。 */
    name: 'M13 欠条板的判据没有样式',
    file: CSS,
    from: `.wl-receivable-rep--bad { color: var(--wl-danger); }`,
    to: `/* mutated: no style for the faction reputation readout */`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'faction-decay-contract.cjs')],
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
