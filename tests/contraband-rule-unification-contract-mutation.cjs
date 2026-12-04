require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D66 的修复逐条撤掉，
 * 确认 tests/contraband-rule-unification-contract.cjs **真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/contraband-rule-unification-contract-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const CORE = path.join(root, 'src', 'wasteland-core.js');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const NPC  = path.join(root, 'src', 'wasteland-npc.js');
const UI   = path.join(root, 'src', 'wasteland-ui.js');

/* 源码是 CRLF 行尾（Windows 上编辑出来的）——
 * 锚点写成 LF 换行符会永远匹配不到 → 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n，并且再准备一份 LF 版本，两种都试。*/
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D66：Core 不再导出唯一的违禁判据 */
    name: 'M1 Core 不再导出 isContraband',
    file: CORE,
    from: `    isContraband: isContraband,`,
    to: `    /* mutated: the shared contraband rule is gone */`
  },
  {
    /* D66：createItem 不再用共享判据 —— 退回自己抄一份。
     * 抄的那份恰好一样，所以行为不变；但「判据只有一份」这条就破了。 */
    name: 'M2 createItem 不再用共享判据',
    file: CORE,
    from: `    item.contraband = isContraband(item);`,
    to: `    item.contraband = (sku.contraband === true) ||
      (Array.isArray(item.tags) && item.tags.indexOf('illegal') !== -1) ||
      (item.category === 'illegal');`
  },
  {
    /* D66：Core.isContraband 漏掉「标签含 illegal」这一条 ——
     * 漏掉之后，开锁工具套装、管制药品都不再是违禁品。
     * 这是缺陷 D66 的根：判据的第二条被抄丢了。 */
    name: 'M3 共享判据漏掉 illegal 标签',
    file: CORE,
    from: `    if(thing.contraband === true) return true;
    if(thing.category === 'illegal') return true;
    return Array.isArray(thing.tags) && thing.tags.indexOf('illegal') !== -1;`,
    to: `    if(thing.contraband === true) return true;
    if(thing.category === 'illegal') return true;
    return false;`
  },
  {
    /* D66：箱子退回「只看 categories 里有没有 illegal 品类」——
     * 这正是 D65 那个最窄的判据，low 档整档漏掉。 */
    name: 'M4 箱子退回只认 illegal 品类',
    file: SHOP,
    from: `      contraband: contraSkus.length > 0,`,
    to: `      contraband: cats.indexOf('illegal') !== -1,`
  },
  {
    /* D66：箱子不再点名违禁品 —— 玩家看不见 NPC 知道的那件事。 */
    name: 'M5 箱子不再点名违禁品',
    file: SHOP,
    from: `      contrabandSkus: contraSkus,`,
    to: `      contrabandSkus: [],`
  },
  {
    /* D66：箱底清单不再写违禁品线索 ——
     * NPC 知道箱里有违禁品，玩家却看不见 → 知识契约破了。 */
    name: 'M6 箱底清单不再写违禁品线索',
    file: SHOP,
    from: `    var contraSkus = _auctionTierContrabandSkus(tier);
    if (contraSkus.length) {`,
    to: `    var contraSkus = [];
    if (contraSkus.length) {`
  },
  {
    /* D66：界面不再写「箱里有违禁品」 */
    name: 'M7 界面不再写箱里有违禁品',
    file: UI,
    from: `    if (crate && crate.contraband) {`,
    to: `    if (false) {`
  },
  {
    /* D66：界面写警告但不点名是哪几件 */
    name: 'M8 界面警告不点名违禁品',
    file: UI,
    from: `      var names = Array.isArray(crate.contrabandNames) ? crate.contrabandNames : [];`,
    to: `      var names = [];`
  },
  {
    /* D66：shop 自己抄判据，不问 Core */
    name: 'M9 shop 自己抄判据',
    file: SHOP,
    from: `    return Core.isContraband(item);`,
    to: `    if (item.contraband === true) return true;
    if (item.category === 'illegal') return true;
    var tags = item.tags || [];
    return tags.indexOf('illegal') !== -1;`
  },
  {
    /* D66：npc 自己抄判据，不问 Core */
    name: 'M10 npc 自己抄判据',
    file: NPC,
    from: `    var Core = root.WastelandCore;
    if(Core && typeof Core.isContraband === 'function') return Core.isContraband(item);
    if(item.contraband===true)return true;
    if(item.category==='illegal')return true;
    var tags=item.tags||[];
    return tags.indexOf('illegal')!==-1;`,
    to: `    if(item.contraband===true)return true;
    if(item.category==='illegal')return true;
    var tags=item.tags||[];
    return tags.indexOf('illegal')!==-1;`
  },
  {
    /* D66：ui 自己抄判据，不问 Core */
    name: 'M11 ui 自己抄判据',
    file: UI,
    from: `    var core = window.WastelandCore;
    if (core && typeof core.isContraband === 'function') {
      if (core.isContraband(item)) return true;
    } else {`,
    to: `    var core = window.WastelandCore;
    if (false) {
      if (core.isContraband(item)) return true;
    } else {`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'contraband-rule-unification-contract.cjs')],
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
  console.log('基线就红 —— 先修好再谈变异测试：');
  console.log(baseline.out);
  process.exit(1);
}
console.log('基线：测试全绿');
console.log('');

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
    console.log('MISSED ' + m.name + '  ← 测试抓不住这条！');
    console.log(r.out);
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加断言');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
