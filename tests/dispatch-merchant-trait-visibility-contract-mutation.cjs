/* 变异测试 D77：确认契约测试真的能抓住回归。
 *
 * 每个变异往源码里注入一处缺陷，然后重跑契约测试。
 * 契约测试必须**抓住每一个**（即测试变红）。
 * 如果某个变异漏网，说明那条契约是空的。
 */
'use strict';
require('./lib/mutation-guard.cjs');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const CORE = path.join(root, 'src/wasteland-core.js');
const NPC = path.join(root, 'src/wasteland-npc.js');
const SHOP = path.join(root, 'src/wasteland-shop.js');
const UI = path.join(root, 'src/wasteland-ui.js');
const TEST = path.join(root, 'tests/dispatch-merchant-trait-visibility-contract.cjs');

const MUTATIONS = [
  /* ── 一、真值源 ───────────────────────────────────────── */
  {
    name: 'M1 真值源被删掉（界面拿不到后果）',
    file: NPC,
    from: `    dispatchTagSummary:dispatchTagSummary,`,
    to: `    dispatchTagSummary:undefined,`
  },
  {
    name: 'M2 真值源不再汇总品质偏移',
    file: NPC,
    from: `      qualityShift: dispatchQualityFactor(npc),`,
    to: `      qualityShift: 0,`
  },
  {
    name: 'M3 真值源不再汇总空手率偏移',
    file: NPC,
    from: `      emptyDelta: dispatchEmptyFactor(npc),`,
    to: `      emptyDelta: 0,`
  },
  {
    name: 'M4 真值源不再汇总擅长品类',
    file: NPC,
    from: `      lootCategories: dispatchLootBias(npc).categories,`,
    to: `      lootCategories: [],`
  },
  {
    name: 'M5 真值源不再汇总体力系数',
    file: NPC,
    from: `      staminaFactor: dispatchStaminaFactor(npc),`,
    to: `      staminaFactor: 1,`
  },
  {
    name: 'M6 真值源丢掉逐标签明细',
    file: NPC,
    from: `    return summary;
  }`,
    to: `    summary.effects = [];
    return summary;
  }`
  },
  {
    name: 'M7 真值源自己另算一套（绕过既有函数）',
    file: NPC,
    from: `      emptyDelta: dispatchEmptyFactor(npc),`,
    to: `      emptyDelta: (npc && npc.tags || []).indexOf('武装') >= 0 ? -0.08 : 0,`
  },
  /* ── 二、面板数据下发 ─────────────────────────────────── */
  {
    name: 'M8 面板数据不下发标签',
    file: SHOP,
    from: `          tags: tags,`,
    to: `          tags: [],`
  },
  {
    name: 'M9 面板数据不下发后果',
    file: SHOP,
    from: `          dispatchTraits: {
            staminaFactor: summary.staminaFactor,
            emptyDelta: summary.emptyDelta,
            qualityShift: summary.qualityShift,
            lootCategories: summary.lootCategories || [],
            effects: summary.effects || []
          }`,
    to: `          dispatchTraits: {
            staminaFactor: summary.staminaFactor,
            emptyDelta: summary.emptyDelta,
            qualityShift: summary.qualityShift,
            lootCategories: summary.lootCategories || [],
            effects: []
          }`
  },
  {
    name: 'M10 品类名不翻成人话（露出英文键）',
    file: SHOP,
    from: `          text: '更常带回 ' + names.join('、')`,
    to: `          text: '更常带回 ' + e.value.join('、')`
  },
  {
    name: 'M11 阵营标签不再排掉',
    file: SHOP,
    from: `            _dispatchFactionLabels().indexOf(t) === -1;`,
    to: `            true;`
  },
  /* ── 三、界面渲染 ─────────────────────────────────────── */
  {
    name: 'M12 界面不渲染标签',
    file: UI,
    from: `        tr.tags.slice(0, 8).forEach(function (t) {
          tagRow.appendChild(el('i', {class:'wl-trait-tag'}, t));
        });`,
    to: `        tr.tags.slice(0, 0).forEach(function (t) {
          tagRow.appendChild(el('i', {class:'wl-trait-tag'}, t));
        });`
  },
  {
    name: 'M13 界面不渲染逐条后果',
    file: UI,
    from: `      if (tr.effects.length) {`,
    to: `      if (false) {`
  },
  {
    name: 'M14 后果文案被抹掉',
    file: UI,
    from: `        effRow.textContent = '他出门带着这些：' +`,
    to: `        effRow.textContent = '' +`
  },
  {
    name: 'M15 换人之后后果面板不重画',
    file: UI,
    from: `        /* 缺陷 D77：换人 → 重画这个人的派遣后果 */
        _renderTraits();`,
    to: `        /* 缺陷 D77：换人 → 重画这个人的派遣后果 */
        if (false) _renderTraits();`
  },
  {
    name: 'M16 「不影响派遣」的提示被抹掉',
    file: UI,
    from: `        traitPanel.appendChild(el('p', {class:'wl-dispatch__trait-eff'},
          '他身上的标签不影响派遣（空手率、体力、战利品都不变）。'));`,
    to: `        traitPanel.appendChild(el('p', {class:'wl-dispatch__trait-eff'}, ''));`
  },
  /* ── 四、偏置失效必须说出来 ───────────────────────────── */
  {
    name: 'M17 core 不再导出档位战利品口径',
    file: CORE,
    from: `    dispatchLootSpec: dispatchLootSpec,`,
    to: `    dispatchLootSpec: undefined,`
  },
  {
    name: 'M18 core 不再导出品类判定',
    file: CORE,
    from: `    dispatchTierHasCategory: dispatchTierHasCategory,`,
    to: `    dispatchTierHasCategory: undefined,`
  },
  {
    name: 'M19 品类判定不查真实目录（自己抄一份清单）',
    file: CORE,
    from: `        var sku=ITEM_CATALOG[skus[i]];
        if(sku&&sku.category===category)return true;`,
    to: `        if(category==='medicine')return true;
        var sku=ITEM_CATALOG[skus[i]];
        if(sku&&sku.category===category)return true;`
  },
  {
    name: 'M20 面板数据不下发偏置可用性',
    file: SHOP,
    from: `          biasByNpc: biasByNpc,`,
    to: `          biasByNpc: {},`
  },
  {
    name: 'M21 偏置判定用错档位键（永远判成派不上）',
    file: SHOP,
    from: `            if (Core.dispatchTierHasCategory(t.key, c)) useful.push(c);`,
    to: `            if (Core.dispatchTierHasCategory('__no_such_tier__', c)) useful.push(c);`
  },
  {
    name: 'M22 界面不说「专长用不上」',
    file: UI,
    from: `        if (bias && bias.dead && bias.dead.length) {`,
    to: `        if (false) {`
  }
];

function run() {
  let caught = 0, missed = 0;
  const failedNames = [];
  for (const m of MUTATIONS) {
    const raw = fs.readFileSync(m.file, 'utf8');
    /* 源文件是 CRLF，变异点写成 LF 会永远匹配不上 ——
     * 所以先统一成 LF 再比对，写回时再还原原来的行尾。
     * 不这么做的话，跨行的变异点会全部变成 SKIP（静默漏网）。 */
    const crlf = raw.indexOf('\r\n') !== -1;
    const src = raw.replace(/\r\n/g, '\n');
    const from = m.from.replace(/\r\n/g, '\n');
    const to = m.to.replace(/\r\n/g, '\n');
    if (src.indexOf(from) === -1) {
      console.log('SKIP   ' + m.name + '  （没找到变异点，源码变了）');
      continue;
    }
    if (src.split(from).length - 1 > 1) {
      console.log('SKIP   ' + m.name + '  （变异点不唯一）');
      continue;
    }
    const mutated = src.replace(from, to);
    fs.writeFileSync(m.file, crlf ? mutated.replace(/\n/g, '\r\n') : mutated, 'utf8');
    let failed = false;
    try {
      execFileSync(process.execPath, [TEST], {cwd: root, stdio: 'pipe'});
    } catch (e) {
      failed = true;
    }
    fs.writeFileSync(m.file, raw, 'utf8');
    if (failed) { caught++; console.log('CAUGHT ' + m.name); }
    else { missed++; failedNames.push(m.name); console.log('MISSED ' + m.name + '  ← 契约没抓住，变异漏网'); }
  }
  console.log('\n' + caught + ' caught, ' + missed + ' missed');
  console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
  if (missed) {
    console.log('漏网的变异：');
    MUTATIONS.forEach(m => {
      if (failedNames.indexOf(m.name) >= 0) console.log('  · ' + m.name);
    });
  }
  console.log(missed === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
  process.exit(missed === 0 ? 0 : 1);
}
run();
