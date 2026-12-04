require('./lib/mutation-guard.cjs');
/* 变异测试：把缺陷 D63 的修复逐条撤掉，
 * 确认 tests/contraband-visibility-contract.cjs **真的报红**。
 *
 * 写测试不算事 —— 只有能证明「缺陷重犯后会红」的测试才算数。
 * 这个脚本做 N 次单点变异，每次只撤掉一处修复，
 * 然后跑契约套件，看它是不是真的报红。
 *
 * 用法：node tests/contraband-visibility-contract-mutation.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

const CORE = path.join(root, 'src', 'wasteland-core.js');
const UI   = path.join(root, 'src', 'wasteland-ui.js');
const SHOP = path.join(root, 'src', 'wasteland-shop.js');
const NPC  = path.join(root, 'src', 'wasteland-npc.js');
const CSS  = path.join(root, 'src', 'wasteland-shop.css');

/* 每个变异：{ 名字, 文件, 从 [A] 换成 [B] }
 * 锚点要短、要唯一 —— 用整段代码当锚点太脆，源码一改就对不上。
 *
 * 注意：源码是 **CRLF** 行尾（Windows 上编辑出来的）。
 * 锚点如果写成 LF，换行符对不上就永远匹配不到 → 变异会被 SKIP，
 * 看起来像「测试抓不住」，其实是锚点没命中。
 * 所以这里统一把锚点里的 \n 换成 \r\n，并且再准备一个 LF 版本，两种都试。 */
function crlf(s) { return s.replace(/\r?\n/g, '\r\n'); }
function lf(s) { return s.replace(/\r?\n/g, '\n'); }

const MUTATIONS = [
  {
    /* D63：createItem 不再下发 contraband → 判据第一条彻底死掉 */
    name: 'M1 createItem 不再下发 contraband 标记',
    file: CORE,
    from: `    item.contraband = isContraband(item);`,
    to: `    item.contraband = false;`
  },
  {
    /* D63：createItem 只认目录标，不认标签里的 illegal */
    name: 'M2 createItem 只认目录标，不认 illegal 标签',
    file: CORE,
    from: `    item.contraband = isContraband(item);`,
    to: `    item.contraband = (sku.contraband === true);`
  },
  {
    /* D63：共享判据漏掉 illegal 标签 → 目录标的那批货界面认不出来 */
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
    /* D63：UI 侧不读 ITEM_TYPES 的 blink 标志 → 死字段复活 */
    name: 'M4 UI 侧不读类型配置上的 blink 标志',
    file: UI,
    from: `    var conf = typeConf(item.type || item.category);
    return !!(conf && conf.blink);`,
    to: `    /* mutated: the blink flag is dead again */`
  },
  {
    /* D63：格子上不加违禁警示 class */
    name: 'M5 仓库格子不再加违禁 class',
    file: UI,
    from: `            cell.classList.add('wl-inventory-cell--contraband');
            cell.appendChild(contrabandBadge());`,
    to: `            /* mutated: no contraband marker on the cell */`
  },
  {
    /* D63：格子上不挂 ⚡ 角标 */
    name: 'M6 仓库格子不再挂 ⚡ 违禁角标',
    file: UI,
    from: `            cell.appendChild(contrabandBadge());`,
    to: `            /* mutated: the badge is gone */`
  },
  {
    /* D63：货架上没有「⚡ 违禁」标签 */
    name: 'M7 货架上不再打「⚡ 违禁」标签',
    file: UI,
    from: `        if (isContraband(offer)) {
          meta.appendChild(el('i', {class:'wl-supply-tag wl-supply-tag--contraband'}, '⚡ 违禁'));
        }`,
    to: `        /* mutated: the shelf no longer labels contraband */`
  },
  {
    /* D63：详情面板没有违禁徽标 */
    name: 'M8 详情面板不再挂「⚡ 违禁品」徽标',
    file: UI,
    from: `    if (isContraband(item)) {
      titleWrap.appendChild(el('span', {
        class: 'wl-detail-contraband-tag', 'aria-label': '违禁品'
      }, '⚡ 违禁品'));
    }`,
    to: `    /* mutated: no contraband badge on the detail panel */`
  },
  {
    /* D63：详情面板不说违禁后果 */
    name: 'M9 详情面板不再说明「违禁后果」',
    file: UI,
    from: `      isContraband(item) ? ['违禁后果', '执法人员拒收 · 黑市商人抬价'] : null,`,
    to: `      null,`
  },
  {
    /* D63：待领区不标违禁品 */
    name: 'M10 待领区不再标违禁品',
    file: UI,
    from: `      if (isContraband(loot)) sub += ' · ⚡ 违禁品';`,
    to: `      /* mutated: the loot claim no longer marks contraband */`
  },
  {
    /* D63：reduced-motion 不再关掉闪烁 → 「尊重减弱动效」又成空话 */
    name: 'M11 prefers-reduced-motion 不再关掉违禁品闪烁',
    file: UI,
    from: `.wl-inventory-cell--contraband,.wl-inventory-warning--contraband,.wl-supply-tag--contraband{animation:none!important;}`,
    to: `/* mutated: reduced motion no longer disables the blink */`
  },
  {
    /* D63：CSS 里没有违禁品格子的样式 */
    name: 'M12 CSS 里没有违禁品格子的样式',
    file: CSS,
    from: `.wl-inventory-cell--contraband { border-color: #ff4d64 !important; animation: wlContrabandBlink 1.4s ease-in-out infinite; }`,
    to: `/* mutated: the contraband cell has no style */`
  },
  {
    /* D63：CSS 里没有违禁标签的样式 */
    name: 'M13 CSS 里没有「违禁」标签的样式',
    file: CSS,
    from: `.wl-supply-tag--contraband { border-color: #ff4d64; color: #ff8ea0; font-weight: 700; animation: wlContrabandBlink 1.4s ease-in-out infinite; }`,
    to: `/* mutated: the contraband shelf tag has no style */`
  },
  {
    /* D63：CSS 里没有违禁徽标的样式 */
    name: 'M14 CSS 里没有详情面板违禁徽标的样式',
    file: CSS,
    from: `.wl-detail-contraband-tag { margin-left: 4px; font-size: 10px; padding: 1px 6px; border: 1px solid #ff4d64; color: #ff8ea0; font-weight: 700; }`,
    to: `/* mutated: the detail badge has no style */`
  },
  {
    /* D63：keyframes 定义又被搬回 js（孤儿定义） */
    name: 'M15 wlContrabandBlink 又在 ui.js 里定义了一份',
    file: UI,
    from: `      '@keyframes wlTickerScroll{0%{transform:translateX(0)}100%{transform:translateX(-50%)}}',`,
    to: `      '@keyframes wlContrabandBlink{0%{opacity:1}100%{opacity:.3}}',
      '@keyframes wlTickerScroll{0%{transform:translateX(0)}100%{transform:translateX(-50%)}}',`
  },
  {
    /* D63：商店侧不转发 contraband → 货架上画不出警示 */
    name: 'M16 商店侧 adaptGrid 不再转发 contraband',
    file: SHOP,
    from: `        contraband: _isContrabandItem(item)`,
    to: `        contraband: false`
  },
  {
    /* D63：商店侧访客带货不标违禁 */
    name: 'M17 商店侧访客带货不再标违禁',
    file: SHOP,
    from: `        contraband: _isContrabandItem({
          contraband: sku.contraband === true,
          category: sku.category,
          tags: sku.tags
        })`,
    to: `        contraband: false`
  },
  {
    /* D63：NPC 侧的兜底判据漏掉 illegal 标签 → 三边判据打架
     *
     * D66 之后 npc 侧的判据走 Core.isContraband，
     * 本地兜底只在 Core 不在时才生效。
     * 所以这条变异必须**先让守卫失效**（走兜底），
     * 再把兜底里的标签那条去掉 ——
     * 否则改兜底根本不影响到判定，测的就不是这条缺陷了。 */
    name: 'M18 NPC 侧的兜底判据漏掉 illegal 标签（三边判据打架）',
    file: NPC,
    from: `    var Core = root.WastelandCore;
    if(Core && typeof Core.isContraband === 'function') return Core.isContraband(item);
    if(item.contraband===true)return true;
    if(item.category==='illegal')return true;
    var tags=item.tags||[];
    return tags.indexOf('illegal')!==-1;`,
    to: `    var Core = root.WastelandCore;
    if(false) return Core.isContraband(item);
    if(item.contraband===true)return true;
    if(item.category==='illegal')return true;
    return false;`
  },
  {
    /* D64：合并后的定义被挪到目录末尾 → 键顺序变了 → D58 的按件计价契约破 */
    name: 'M19 合并后的定义被挪到药品段末尾（键顺序变了）',
    file: CORE,
    from: `    painkiller:          {name:'强效止痛片',           category:'medicine', subtype:'pill',    basePrice:85,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'⚪',tags:['medicine','pill','pain','drug']},
`,
    to: ``
  },
  {
    /* D64：重复键复活 → 又一次静默覆盖 */
    name: 'M20 重复键复活（扩展包又定义了一次 painkiller）',
    file: CORE,
    from: `    antiserum:           {name:'抗毒血清',             category:'medicine', subtype:'injectable',basePrice:320,w:1,h:1,puritySystem:false,expiryDays:180, icon:'💉',tags:['medicine','injectable','antidote']},`,
    to: `    antiserum:           {name:'抗毒血清',             category:'medicine', subtype:'injectable',basePrice:320,w:1,h:1,puritySystem:false,expiryDays:180, icon:'💉',tags:['medicine','injectable','antidote']},
    painkiller:          {name:'强效止痛片',           category:'medicine', subtype:'pill',    basePrice:85,  w:1,h:1,puritySystem:false,expiryDays:365,  icon:'⚪',tags:['medicine','pill','pain']},`
  }
];

function runTests() {
  try {
    const out = execFileSync(process.execPath,
      [path.join(root, 'tests', 'contraband-visibility-contract.cjs')],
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
    console.log('MISSED ' + m.name + '  ← 测试抓不住这条！');
    console.log(r.out);
  }
}

console.log('');
console.log('变异测试结果：' + caught + ' / ' + MUTATIONS.length + ' 条被抓住');
if (missed) {
  console.log('漏网 ' + missed + ' 条 —— 对应的测试需要加断言。');
  process.exit(1);
}
console.log('全部变异都被回归测试抓住 —— 测试确实在守门。');
