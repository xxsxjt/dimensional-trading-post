require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D58 的修复逐条撤掉，
 * 确认 tests/npc-tag-contract.cjs 会**真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/npc-tag-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const NPC   = path.join(root, 'src', 'wasteland-npc.js');
const SHOP  = path.join(root, 'src', 'wasteland-shop.js');
const CORE  = path.join(root, 'src', 'wasteland-core.js');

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
    /* D58：柜台出价不再接标签 —— 整条标签定价线路断掉。 */
    name: 'M1 柜台出价不再接标签',
    file: SHOP,
    from: `    var tagBonus = _applyCounterTagRules(npc, wantRatio);`,
    to: `    var tagBonus = {multiplier: 1.0, requiresSet: false, qualityFloor: 0,
            installment: false, prefer: null};`
  },
  {
    /* D58：标签系数不乘进出价 —— 标签只剩「只买套装」那几条规则。 */
    name: 'M2 标签系数不乘进出价',
    file: SHOP,
    from: `                     agedBonus * negotiateBonus * tagBonus.multiplier * repFactor;`,
    to: `                     agedBonus * negotiateBonus * repFactor;`
  },
  {
    /* D58：「指定规格」的品质门槛被无视。
     *
     * 缺陷 D86 之后，这条规则不再内联在 shop.js 的算价循环里，
     * 而是收进了 npc.js 的 counterItemAdjustments —— 锚点跟着换了地方。
     * 锚点还是短、还是唯一。 */
    name: 'M3「指定规格」的品质门槛被无视',
    file: NPC,
    from: `      if (q < qualityFloor) {
        belowFloor = true;
        qualityPenalty = TAG_QUALITY_FLOOR_PENALTY;`,
    to: `      if (false) {
        belowFloor = true;
        qualityPenalty = TAG_QUALITY_FLOOR_PENALTY;`
  },
  {
    /* D58：品质门槛改成**连坐**（乘累计值）——
     * 一件次品会把同柜的真货一起压下去，正是 D52 禁止的那种。
     *
     * 缺陷 D86 之后，逐件的折价由 npc.js 算出乘数，
     * shop 侧只有一行「把乘数乘到这一件上」——
     * 改成乘到累计值上，就是连坐。锚点落在那一行。 */
    name: 'M4 品质门槛改成连坐（整笔打折）',
    file: SHOP,
    from: `      if (adjust.multiplier !== 1.0) itemValue *= adjust.multiplier;`,
    to: `      if (adjust.multiplier !== 1.0) totalValue *= adjust.multiplier;`
  },
  {
    /* D58：偏好品类不再加成。
     *
     * 缺陷 D86 之后，这条规则收进了 npc.js 的 counterItemAdjustments。 */
    name: 'M5 偏好品类不再加成',
    file: NPC,
    from: `      preferBonus = TAG_PREFER_BONUS;`,
    to: `      preferBonus = 1.0;`
  },
  {
    /* D58：「只买套装」不再要求整单。 */
    name: 'M6「只买套装」不再要求整单',
    file: NPC,
    from: `    if (requiresSet) {
      var ratio = (typeof c.wantRatio === 'number' && isFinite(c.wantRatio)) ? c.wantRatio : 1.0;
      if (ratio < 1.0) {`,
    to: `    if (false) {
      var ratio = (typeof c.wantRatio === 'number' && isFinite(c.wantRatio)) ? c.wantRatio : 1.0;
      if (ratio < 1.0) {`
  },
  {
    /* D58：分期付款不拆账 —— 一次性全付。 */
    name: 'M7 分期付款不拆账',
    file: SHOP,
    from: `    if (cs.tagInstallment) {
      deferred = Math.round(earned * 0.4);
      earned = earned - deferred;
    }`,
    to: `    /* mutated: no installment split */`
  },
  {
    /* D58：分期付款的尾款不记账 —— 玩家少拿四成却没人还。 */
    name: 'M8 分期付款的尾款不记账',
    file: SHOP,
    from: `      state.receivables.push({
        id:      'rec_' + Date.now() + '_' + (state.receivables.length),
        npcId:   npc.id,
        npcName: npc.name,
        faction: faction,
        amount:  deferred,
        dueDay:  state.day + 3,
        risk:    risk,
        label:   npc.name + ' 的尾款'
      });`,
    to: `      /* mutated: the balance is never booked */`
  },
  {
    /* D58：应收账到期不回收 —— 尾款永远是空头支票。 */
    name: 'M9 应收账到期不回收',
    file: SHOP,
    from: `      if (state.day + 1 < rec.dueDay) {
        stillDue.push(rec);
        return;
      }`,
    to: `      if (false) {
        stillDue.push(rec);
        return;
      }`
  },
  {
    /* D58：柜台的标签状态不清空 —— 下一位商旅继承上一位的规则。
     *
     * 锚点只取**标签那几行**，不取后面的 D62 声誉那几行 ——
     * 因为中间可能夹进新的字段（缺陷 D74 就加进来一个 tagBreakdown），
     * 锚点一长就容易对不上，对不上会被 SKIP，
     * 看起来像「测试抓不住」，其实是锚点没命中。
     *
     * 还有一处要点：柜台有**两个**清场点
     * （_returnCounterItems 收回货物 / _resetCounterState 成交），
     * 各自都清一遍标签状态。
     * 只撤掉其中一个，契约照样绿 —— 另一个还在清。
     * 所以这里撤掉**两处**，缺一不可。 */
    name: 'M10 柜台的标签状态不清空',
    file: SHOP,
    from: `    cs.tagMultiplier   = 1.0;
    cs.tagRequiresSet  = false;
    cs.tagQualityFloor = 0;
    cs.tagInstallment  = false;`,
    to: ``,
    all: true
  },
  {
    /* D58：「仗义」不再有特殊后果 —— 回到随机结果。 */
    name: 'M11「仗义」不再有特殊后果',
    file: NPC,
    from: `    if(tags.indexOf('仗义')!==-1)return'forgive';`,
    to: `    /* mutated: 仗义 has no special outcome */`
  },
  {
    /* D58：派遣不再带标签 —— 派谁去都一样。 */
    name: 'M12 派遣不再带标签',
    file: CORE,
    from: `      tags: Array.isArray(tags) ? tags.slice() : [],`,
    to: `      tags: [],`
  },
  {
    /* D58：派遣的体力折扣被无视。
     *
     * 缺陷 D75 之后，这个系数不再写在 sendDispatch 的函数体里，
     * 而是收进了 _dispatchStaminaCost —— 所以锚点跟着换了地方。
     * 锚点还是短、还是唯一。 */
    name: 'M13 派遣的体力折扣被无视',
    file: SHOP,
    from: `    var factor = (NPC && NPC.dispatchStaminaFactor && NPC.dispatchStaminaFactor(npc)) || 1.0;`,
    to: `    var factor = 1.0;`
  },
  {
    /* D58：空手率修正被无视。
     *
     * 缺陷 D76 之后，标签修正不再写在结算路径里，
     * 而是收进了 _emptyHandedRate —— 所以锚点跟着换了地方。
     * 锚点还是短、还是唯一。 */
    name: 'M14 空手率修正被无视',
    file: SHOP,
    from: `    if (NPC && NPC.dispatchEmptyFactor && npc) {
      var d = NPC.dispatchEmptyFactor({tags: npc.tags || []});`,
    to: `    if (false) {
      var d = NPC.dispatchEmptyFactor({tags: npc.tags || []});`
  },
  {
    /* D58：战利品偏置被无视 —— 派谁去都一样。 */
    name: 'M15 战利品偏置被无视',
    file: CORE,
    from: `      skus=_biasPool(skus,biasCats);`,
    to: `      /* mutated: no loot bias */`
  },
  {
    /* D58：战利品偏置改成**多抽一次** ——
     * 这会推后整条种子随机流（PRNG 契约的核心）。 */
    name: 'M16 战利品偏置改成多抽一次（推后种子流）',
    file: CORE,
    from: `      skus=_biasPool(skus,biasCats);
      var skuId=skus[Math.floor(Math.random()*skus.length)];`,
    to: `      var skuId;
      if(biasCats&&biasCats.length&&Math.random()<0.5){
        var pref=skus.filter(function(s){var c=ITEM_CATALOG[s];return c&&biasCats.indexOf(c.category)!==-1;});
        skuId=(pref.length?pref:skus)[Math.floor(Math.random()*skus.length)];
      }else{
        skuId=skus[Math.floor(Math.random()*skus.length)];
      }`
  },
  {
    /* D58：访客报价不再按标签打折。
     * 缺陷 D68：调用点多传了角色带（conf.sellFactor）。 */
    name: 'M17 访客报价不再按标签打折',
    file: SHOP,
    from: `      _applyVisitorTagDiscounts(carried, dailyTags.tags, conf.sellFactor);`,
    to: `      /* mutated: no visitor discount */`
  },
  {
    /* D58：效果表被清空 —— 所有标签重新变成装饰。 */
    name: 'M18 效果表被清空（所有标签重新变装饰）',
    file: NPC,
    from: `  var TAG_EFFECTS = {`,
    to: `  var TAG_EFFECTS = {
    '__placeholder__': {},
  };
  var __unused_TAG_EFFECTS = {`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'npc-tag-contract.cjs')],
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
    if (!src.includes(from)) continue;
    if (m.all) {
      /* 撤掉**所有**出现处。
       *
       * 为什么需要：同一段清场逻辑在源码里可能出现多次
       * （比如柜台有两个清场点），只撤掉其中一个，
       * 另一个照样把状态清干净 —— 契约照样绿，
       * 变异看起来「漏网」，其实是撤得不彻底。 */
      patched = src.split(from).join(to);
    } else {
      patched = src.replace(from, to);
    }
    break;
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
