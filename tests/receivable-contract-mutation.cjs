require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D60 的修复逐条撤掉，
 * 确认 tests/receivable-contract.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/receivable-contract-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const UI   = path.join(root, 'src', 'wasteland-ui.js');
const HTML = path.join(root, 'wasteland.html');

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
    /* D60：欠条不记风险 —— 到期时无从判罚，风险又变回假的。 */
    name: 'M1 欠条不记风险等级',
    file: SHOP,
    from: `        risk:    risk,`,
    to: `        /* mutated: no risk on the receivable */`
  },
  {
    /* D60：欠条不记阵营 —— 风险判据用不了玩家看得见的声望。 */
    name: 'M2 欠条不记阵营',
    file: SHOP,
    from: `        faction: faction,`,
    to: `        /* mutated: no faction on the receivable */`
  },
  {
    /* D60：到期无条件收钱 —— 回到「欠条永远全额收回」。 */
    name: 'M3 到期无条件收钱（风险是假的）',
    file: SHOP,
    from: `      var willDefault = risk > 0 && factionRep < 0;`,
    to: `      var willDefault = false;`
  },
  {
    /* D60：烂账不扣声望 —— 注释里承诺的代价不存在。 */
    name: 'M4 烂账不扣声望',
    file: SHOP,
    from: `        if (state.reputation) {
          NPC.applyEffect(state.reputation, {overall: -risk});`,
    to: `        if (false) {
          NPC.applyEffect(state.reputation, {overall: -risk});`
  },
  {
    /* D60：烂账不记事件 —— 玩家看不到发生了什么。 */
    name: 'M5 烂账不记事件',
    file: SHOP,
    from: `        state.todayEvents.push(_makeEvent('receivable_default',`,
    to: `        /* mutated: no event on default */ if (false) state.todayEvents.push(_makeEvent('receivable_default',`
  },
  {
    /* D60：风险读法抽随机数 —— 玩家无法预判。 */
    name: 'M6 风险读法抽随机数（玩家无法预判）',
    file: SHOP,
    from: `    var tags = npc.tags || [];
    var risk = 0;`,
    to: `    var tags = npc.tags || [];
    var risk = Math.floor(Math.random() * 8);`
  },
  {
    /* D60：风险恒为 0 —— 所有欠条都必收，风险又变回假的。 */
    name: 'M7 风险恒为 0',
    file: SHOP,
    from: `    if (risk < 0) risk = 0;
    if (risk > 8) risk = 8;
    return risk;`,
    to: `    return 0;`
  },
  {
    /* D60：到期判定用 state.day 而不是 day + 1 —— 每张欠条晚一天到期。 */
    name: 'M8 到期判定用 state.day（晚一天到期）',
    file: SHOP,
    from: `      if (state.day + 1 < rec.dueDay) {`,
    to: `      if (state.day < rec.dueDay) {`
  },
  {
    /* D60：欠条板从 HTML 里删掉 —— 玩家看不见。 */
    name: 'M9 欠条板从 HTML 里消失',
    file: HTML,
    from: `      <section class="wl-info-section"><div class="wl-pane-heading"><h2>待收尾款</h2><span>分期付款的欠条</span></div><div id="wl-receivables"><p class="wl-empty">没有未结的尾款。</p></div></section>
`,
    to: ``
  },
  {
    /* D60：商店不渲染欠条板 —— 板子存在但没人填。
     *
     * 【锚点为什么改过】
     * 原来的锚点只圈了 `if (UI.renderReceivables) {` 那一行，
     * 后面那个 `UI.renderReceivables(recvEl, receivables, {today: state.day});`
     * 会在**下一行**继续匹配 —— 于是 D61 往这个调用里加了一行
     * `reputation: state.reputation` 之后，
     * 锚点就再也对不上了，变异被 SKIP。
     * 守门套件一旦开始 SKIP，就等于**静默失效** ——
     * 所以锚点必须圈住**完整的一段**，改一处就跟着变。 */
    name: 'M10 商店不渲染欠条板',
    file: SHOP,
    from: `      if (UI.renderReceivables) {
        UI.renderReceivables(recvEl, receivables, {
          today: state.day,
          /* 缺陷 D61：把声望板一起交给欠条板 ——
           * 违约判据是「你在对方阵营里的名声」，
           * 判据不跟判据的对象写在同一处，就不算判据。 */
          reputation: state.reputation
        });`,
    to: `      if (false) {
        UI.renderReceivables(recvEl, receivables, {
          today: state.day,
          reputation: state.reputation
        });`
  },
  {
    /* D60：欠条板不显示风险等级 —— 玩家判不了稳不稳。 */
    name: 'M11 欠条板不显示风险等级',
    file: UI,
    from: `      row.appendChild(el('small', {}, levelText +`,
    to: `      row.appendChild(el('small', {}, '' + levelText.substring(0,0) +`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'receivable-contract.cjs')],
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
