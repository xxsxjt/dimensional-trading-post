/* 变异测试 D81：确认契约测试真的能抓住「失败产物不可见」的回归。
 *
 * 每个变异往源码里注入一处缺陷，然后重跑契约测试。
 * 契约测试必须**抓住每一个**（即测试变红）。
 * 如果某个变异漏网，说明那条契约是空的。
 *
 * 变异分四组：
 *   一、core 的口径本身（表算错、抽随机数、算占格算错）
 *   二、shop 的下发（不下发、下发空、下发自己的口径）
 *   三、界面的渲染（不写失败产物、不写价值、不写差额、不写占格）
 *   四、事件的文案（开工/结算只写「副产物」）
 *
 * 行尾注意：源文件是 CRLF，变异点写成 LF 会永远匹配不上 ——
 * 所以先统一成 LF 再比对，写回时再还原原来的行尾。
 */
'use strict';
require('./lib/mutation-guard.cjs');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const root = path.join(__dirname, '..');
const CORE = path.join(root, 'src/wasteland-core.js');
const SHOP = path.join(root, 'src/wasteland-shop.js');
const UI = path.join(root, 'src/wasteland-ui.js');
const TEST = path.join(root, 'tests/machine-fail-output-contract.cjs');

const MUTATIONS = [
  /* ── 一、core 的口径 ───────────────────────────────────── */
  {
    name: 'M1 core 不导出 recipeFailOutput',
    file: CORE,
    from: `    recipeFailOutput: recipeFailOutput,`,
    to: `    recipeFailOutput: undefined,`
  },
  {
    name: 'M2 core 不导出 recipeSuccessOutput',
    file: CORE,
    from: `    recipeSuccessOutput: recipeSuccessOutput,`,
    to: `    recipeSuccessOutput: undefined,`
  },
  {
    name: 'M3 失败产物数量写死成 1',
    file: CORE,
    from: `    var qty=spec.qty||1;
    var unit=item.basePrice||0;
    return {
      skuId: spec.skuId,
      qty: qty,
      name: item.name||spec.skuId,
      unitPrice: unit,
      totalValue: unit*qty,
      cells: (item.w||1)*(item.h||1)*qty,
      w: item.w||1,
      h: item.h||1
    };
  }

  /* 一道配方的成功产物`,
    to: `    var qty=1;
    var unit=item.basePrice||0;
    return {
      skuId: spec.skuId,
      qty: qty,
      name: item.name||spec.skuId,
      unitPrice: unit,
      totalValue: unit*qty,
      cells: (item.w||1)*(item.h||1)*qty,
      w: item.w||1,
      h: item.h||1
    };
  }

  /* 一道配方的成功产物`
  },
  {
    name: 'M4 失败产物总额不乘数量',
    file: CORE,
    from: `      totalValue: unit*qty,
      cells: (item.w||1)*(item.h||1)*qty,
      w: item.w||1,
      h: item.h||1
    };
  }

  /* 一道配方的成功产物`,
    to: `      totalValue: unit,
      cells: (item.w||1)*(item.h||1)*qty,
      w: item.w||1,
      h: item.h||1
    };
  }

  /* 一道配方的成功产物`
  },
  {
    name: 'M5 失败产物占格数不乘数量',
    file: CORE,
    from: `      totalValue: unit*qty,
      cells: (item.w||1)*(item.h||1)*qty,
      w: item.w||1,
      h: item.h||1
    };
  }

  /* 一道配方的成功产物`,
    to: `      totalValue: unit*qty,
      cells: (item.w||1)*(item.h||1),
      w: item.w||1,
      h: item.h||1
    };
  }

  /* 一道配方的成功产物`
  },
  {
    name: 'M6 失败产物口径抽随机数（破坏 PRNG 契约）',
    file: CORE,
    from: `  function recipeFailOutput(recipe){
    if(!recipe||!recipe.failOutput)return null;`,
    to: `  function recipeFailOutput(recipe){
    if(!recipe||!recipe.failOutput)return null;
    Math.random();`
  },
  {
    name: 'M7 成功产物口径抽随机数（破坏 PRNG 契约）',
    file: CORE,
    from: `  function recipeSuccessOutput(recipe){
    if(!recipe||!recipe.output)return null;`,
    to: `  function recipeSuccessOutput(recipe){
    if(!recipe||!recipe.output)return null;
    Math.random();`
  },
  {
    name: 'M8 失败产物名字回退成货号',
    file: CORE,
    from: `      name: item.name||spec.skuId,
      unitPrice: unit,
      totalValue: unit*qty,
      cells: (item.w||1)*(item.h||1)*qty,
      w: item.w||1,
      h: item.h||1
    };
  }

  /* 一道配方的成功产物`,
    to: `      name: spec.skuId,
      unitPrice: unit,
      totalValue: unit*qty,
      cells: (item.w||1)*(item.h||1)*qty,
      w: item.w||1,
      h: item.h||1
    };
  }

  /* 一道配方的成功产物`
  },
  /* ── 二、shop 的下发 ────────────────────────────────────── */
  {
    name: 'M9 shop 不下发 failOutputs',
    file: SHOP,
    from: `      failOutputs:  failOutputs,`,
    to: `      failOutputs:  {},`
  },
  {
    name: 'M10 shop 不下发 successOutputs',
    file: SHOP,
    from: `      successOutputs: successOutputs,`,
    to: `      successOutputs: {},`
  },
  {
    name: 'M11 shop 自己抄一份失败产物口径（口径分叉）',
    file: SHOP,
    from: `        var fo = Core.recipeFailOutput(rec);`,
    to: `        var fo = {skuId: rec.failOutput.skuId, qty: rec.failOutput.qty, name: '副产物', unitPrice: 0, totalValue: 0, cells: 1, w: 1, h: 1};`
  },
  {
    name: 'M12 shop 的失败产物把总额清零',
    file: SHOP,
    from: `        var fo = Core.recipeFailOutput(rec);`,
    to: `        var fo = Core.recipeFailOutput(rec); fo.totalValue = 0;`
  },
  {
    name: 'M13 shop 不给失败产物算占格',
    file: SHOP,
    from: `        var fo = Core.recipeFailOutput(rec);`,
    to: `        var fo = Core.recipeFailOutput(rec); fo.cells = 1;`
  },
  /* ── 三、界面的渲染 ─────────────────────────────────────── */
  {
    name: 'M14 界面整段丢掉失败产物那一行（D81 原始缺陷）',
    file: UI,
    from: `        var failOut = (d.failOutputs && d.failOutputs[rid]) || null;
        if (failOut) {`,
    to: `        var failOut = null;
        if (failOut) {`
  },
  {
    name: 'M15 界面不写失败产物名字',
    file: UI,
    from: `          var failTxt = '失败出 ' + failOut.name + '×' + failOut.qty +`,
    to: `          var failTxt = '失败出 ' + failOut.qty +`
  },
  {
    name: 'M16 界面不写失败产物的价值',
    file: UI,
    from: `            '（约 ¤' + failOut.totalValue + '）';`,
    to: `            '（价值不明）';`
  },
  {
    name: 'M17 界面不写成功值',
    file: UI,
    from: `            failTxt += '，成功值约 ¤' + okOut.totalValue +`,
    to: `            failTxt += '，成功值未知' +`
  },
  {
    name: 'M18 界面不写差额',
    file: UI,
    from: `              '，这一炉差 ¤' + Math.max(0, okOut.totalValue - failOut.totalValue);`,
    to: `              '，这一炉差 一点点';`
  },
  {
    name: 'M19 界面不写占格数',
    file: UI,
    from: `            failTxt += '，且占 ' + failOut.cells + ' 格（成品只占 ' +`,
    to: `            failTxt += '，且占点地方（成品只占 ' +`
  },
  {
    name: 'M20 界面把占格条件写反（只在该占的时候不说）',
    file: UI,
    from: `          if (failOut.cells > (okOut ? okOut.cells : 0)) {`,
    to: `          if (failOut.cells < (okOut ? okOut.cells : 0)) {`
  },
  {
    name: 'M21 界面没有 failOutputs 兜底（老存档会崩）',
    file: UI,
    from: `        var failOut = (d.failOutputs && d.failOutputs[rid]) || null;`,
    to: `        var failOut = d.failOutputs[rid];`
  },
  {
    name: 'M22 界面把失败产物当成成功产物写（口径反了）',
    file: UI,
    from: `          var okOut = (d.successOutputs && d.successOutputs[rid]) || null;`,
    to: `          var okOut = (d.failOutputs && d.failOutputs[rid]) || null;`
  },
  /* ── 四、事件的文案 ─────────────────────────────────────── */
  {
    name: 'M23 开工事件退回「失败只出副产物」',
    file: SHOP,
    from: `        ? '。配方成功率有限，失败出 ' +
          (startFailOut ? (startFailOut.name + '×' + startFailOut.qty) : '副产物') + '。'`,
    to: `        ? '。配方成功率有限，失败只出副产物。'`
  },
  {
    name: 'M24 开工事件不取失败产物',
    file: SHOP,
    from: `    var startFailOut = Core.recipeFailOutput ? Core.recipeFailOutput(recipe) : null;`,
    to: `    var startFailOut = null;`
  },
  {
    name: 'M25 结算事件不点名失败产物',
    file: SHOP,
    from: `      var failOutInfo = (out.failed && Core.recipeFailOutput && recipe)
        ? Core.recipeFailOutput(recipe) : null;`,
    to: `      var failOutInfo = null;`
  },
  {
    name: 'M26 结算事件不报失败产物的价值',
    file: SHOP,
    from: `            (failOutInfo ? ('（' + failOutInfo.name + '×' + failOutInfo.qty +
              '，约 ¤' + failOutInfo.totalValue + '）') : '') + '。' +`,
    to: `            (failOutInfo ? ('（' + failOutInfo.name + '×' + failOutInfo.qty + '）') : '') + '。' +`
  }
];

function run() {
  let caught = 0, missed = 0;
  const failedNames = [];
  for (const m of MUTATIONS) {
    const raw = fs.readFileSync(m.file, 'utf8');
    /* 源文件是 CRLF，变异点写成 LF 会永远匹配不上 ——
     * 所以先统一成 LF 再比对，写回时再还原原来的行尾。 */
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
