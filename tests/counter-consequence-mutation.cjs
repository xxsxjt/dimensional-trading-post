require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D55 / D56 的修复逐条撤掉，
 * 确认 tests/counter-consequence-contract.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/counter-consequence-mutation.cjs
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
    /* D55：又变成「先付钱，后算后果」—— 翻脸变成一句记事文案。 */
    name: 'M1 成交顺序又反了（先付钱后算后果）',
    file: SHOP,
    from: `    // ── 第二步：当场翻脸 → 整笔交易作废（缺陷 D55）────────────
    var rejected = fakeRecords.filter(function (rec) { return rec.outcome === 'face'; });
    if (rejected.length) {`,
    to: `    var rejected = [];
    if (rejected.length) {`
  },
  {
    /* D55：翻脸了照样付钱 —— 「当场识破」只剩一句记事。
     *
     * 【锚点为什么改过】
     * 原来锚的是 `if (state.reputation) NPC.applyEffect(state.reputation, { overall: -5 });`
     * 这一行。D61 在它前面插了一段说明「为什么分阵营也要扣」的注释、
     * 后面加了分阵营那一笔，于是这一行不再是原来那个形状 ——
     * 锚点找不到，变异被 SKIP。
     *
     * 守门套件一旦 SKIP 就等于**静默失效**。
     * 所以锚点必须跟着代码一起改：圈住**完整的判断块**，而不是其中一行。 */
    name: 'M2 当场翻脸照样付钱',
    file: SHOP,
    from: `      if (state.reputation) {
        NPC.applyEffect(state.reputation, { overall: -5 });
        var faceFaction = _npcFaction(npc);
        var faceEffect = NPC.factionConsequence
          ? NPC.factionConsequence('face', faceFaction) : null;
        if (faceEffect && faceEffect.factions) {
          NPC.applyEffect(state.reputation, faceEffect);
        }
      }`,
    to: `      /* mutated: no immediate penalty */`
  },
  {
    /* D55：翻脸了货也不退 —— 货凭空消失。 */
    name: 'M3 当场翻脸不退货（货凭空消失）',
    file: SHOP,
    from: `      var back = _returnCounterItemsToWarehouse();`,
    to: `      var back = {returned: 0, overflow: 0};`
  },
  {
    /* D55：翻脸了还照记一笔「成交」。 */
    name: 'M4 翻脸也记一笔成交（记事自相矛盾）',
    file: SHOP,
    from: `      var names = rejected.map(function (rec) { return '【' + rec.item.name + '】'; }).join('');`,
    to: `      state.gold += cs.offer;
      var names = rejected.map(function (rec) { return '【' + rec.item.name + '】'; }).join('');`
  },
  {
    /* D55：翻脸的延迟反馈也进队列 —— 扣两遍。 */
    name: 'M5 翻脸也进延迟队列（声望扣两遍）',
    file: SHOP,
    from: `      state.fbQueue.add(feedback, delay);`,
    to: `      state.fbQueue.add(feedback, delay);
      state.fbQueue.add(feedback, delay);`
  },
  {
    /* D56：'nothing' 也扣声望 —— 「软弱」的商旅成了装饰。 */
    name: 'M6「不了了之」也扣声望',
    file: SHOP,
    /* 锚点跟着 D58 的改动走 ——
     * 现在这一行多了 'forgive'（「仗义」的后果，同样不追责）。 */
    from: `      if (rec.outcome === 'silent' || rec.outcome === 'nothing' ||
          rec.outcome === 'forgive') return;`,
    to: `      if (rec.outcome === 'silent') return;`
  },
  {
    /* D56：'silent' 也扣声望。 */
    name: 'M7「没有声张」也扣声望',
    file: SHOP,
    from: `      if (rec.outcome === 'silent' || rec.outcome === 'nothing' ||
          rec.outcome === 'forgive') return;`,
    to: `      if (rec.outcome === 'nothing') return;`
  },
  {
    /* D56：延迟反馈又变成无条件入队 —— 后果系统整个失效。 */
    name: 'M8 延迟反馈又变成无条件入队',
    file: SHOP,
    from: `      if (rec.outcome === 'silent' || rec.outcome === 'nothing' ||
          rec.outcome === 'forgive') return;`,
    to: `      /* mutated: unconditional */`
  },
  {
    /* D55：翻脸的延迟反馈改成「不进队列」 —— 这一条其实是修好的方向，
     * 拿它当变异是为了确认测试会红（因为翻脸的扣分变成 -0 而不是 -5）。 */
    name: 'M9 翻脸不扣声望也不进队列',
    file: SHOP,
    from: `      if (state.reputation) {
        NPC.applyEffect(state.reputation, { overall: -5 });
        var faceFaction = _npcFaction(npc);
        var faceEffect = NPC.factionConsequence
          ? NPC.factionConsequence('face', faceFaction) : null;
        if (faceEffect && faceEffect.factions) {
          NPC.applyEffect(state.reputation, faceEffect);
        }
      }`,
    to: `      /* mutated: no penalty at all */`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'counter-consequence-contract.cjs')],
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
  fs.writeFileSync(m.file, backups[m.file]);   /* 还原 */
  if (!r.ok) {
    caught++;
    const line = (r.out.split('\n').find(l => /AssertionError|Error:/.test(l)) || '').trim();
    console.log('CAUGHT ' + m.name);
    console.log('       ' + line.slice(0, 170));
  } else {
    missed++;
    console.log('MISSED ' + m.name + '   <<< 这条测试抓不住这个缺陷！');
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加强');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
