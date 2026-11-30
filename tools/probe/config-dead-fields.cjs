/* 探针：配置表**内层**的字段是不是真的被读过。
 *
 * D63/D64 之后，「字段定义了但没人读」这条线索值得再扫一遍：
 *   · ITEM_TYPES.contraband.blink 标了没人读（D63 修掉了）
 *   · ITEM_CATALOG.stimulant 被同名 key 覆盖（D64 修掉了）
 *
 * 上一版探针把 ITEM_CATALOG 的 **SKU 键**也当字段报了 80 多条死字段 ——
 * 那是误报：SKU 键是**动态**访问的（Core.ITEM_CATALOG[id]），
 * 源码里当然只出现 1 次。
 *
 * 所以这一版按花括号**深度**分层：
 *   深度 1 的键 = 表的条目（ITEM_CATALOG 的 skuId、ITEM_TYPES 的品类）
 *              → 动态访问，不报
 *   深度 2+ 的键 = 条目内部的字段（contraband / supplier / basePrice …）
 *              → 必须是**静态**点访问（xxx.field），出现 0 次就是死字段
 *
 * 判定：
 *   「.字段」全仓出现 0 次 = 死字段（定义了但代码里从没读过）
 *   「.字段」出现 1 次    = 只在表定义里（说明连表自己都没在用）→ 也报
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const SRC_FILES = [
  'src/wasteland-core.js',
  'src/wasteland-npc.js',
  'src/wasteland-shop.js',
  'src/wasteland-ui.js',
];
const all = SRC_FILES.map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');

/* 取某个表的完整字面量（按花括号配平），跳过字符串与注释 */
function tableBody(src, name) {
  const re = new RegExp('(?:var|const|let)\\s+' + name + '\\s*=\\s*\\{');
  const m = re.exec(src);
  if (!m) return null;
  const open = src.indexOf('{', m.index);
  let depth = 0;
  let inStr = null, inLine = false, inBlock = false;
  for (let k = open; k < src.length; k++) {
    const c = src[k], nx = src[k + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && nx === '/') { inBlock = false; k++; } continue; }
    if (inStr) {
      if (c === '\\') { k++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && nx === '/') { inLine = true; k++; continue; }
    if (c === '/' && nx === '*') { inBlock = true; k++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(open, k + 1); }
  }
  return null;
}

/* 深度 ≥2 的键 = 条目内部字段 */
function innerFields(body) {
  const out = new Map();          /* field -> depth */
  let depth = 0, inStr = null, inLine = false, inBlock = false;
  const pending = [];             /* 栈：每层的「当前键」 */
  for (let k = 0; k < body.length; k++) {
    const c = body[k], nx = body[k + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && nx === '/') { inBlock = false; k++; } continue; }
    if (inStr) {
      if (c === '\\') { k++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '/' && nx === '/') { inLine = true; k++; continue; }
    if (c === '/' && nx === '*') { inBlock = true; k++; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '{' || c === '[' || c === '(') {
      depth++;
      /* 记下这一层刚出现的键（紧跟在 { 之前的那个标识符） */
      const key = pending.pop();
      pending.push(key);
      continue;
    }
    if (c === '}' || c === ']' || c === ')') { depth--; pending.pop(); continue; }
    /* 识别 `key:` */
    const idm = /([A-Za-z_][\w]*)\s*:/.exec(body.slice(k, k + 40));
    if (idm && /[\s,{(]/.test(body[k - 1] || ' ')) {
      pending.push(idm[1]);
      k += idm[0].length - 1;
    }
  }
  /* 第二遍：正则直接抓「深度 ≥2」太麻烦，改用行首缩进判定 */
  return out;
}

/* 更稳的办法：按行 + 缩进层级判定（这个项目的表都是标准缩进风格） */
function innerFieldsByIndent(body) {
  const lines = body.split('\n');
  const fields = new Map();
  const stack = [];               /* 每层的键 */
  for (const raw of lines) {
    const line = raw.replace(/\/\*.*?\*\//g, '').trim();
    if (!line) continue;
    const indent = raw.match(/^\s*/)[0].length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const km = /^([A-Za-z_][\w]*)\s*:/.exec(line);
    if (!km) continue;
    const key = km[1];
    const level = stack.length;   /* 深度 0 = 表的条目；≥1 = 条目内部字段 */
    if (level >= 1) {
      const prev = fields.get(key);
      fields.set(key, (prev === undefined ? level : Math.min(prev, level)));
    }
    stack.push({ key, indent });
  }
  return fields;
}

function dotReads(field) {
  const re = new RegExp('\\.' + field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g');
  return (all.match(re) || []).length;
}

const TABLES = [
  ['src/wasteland-core.js', 'PURITY_NAMES'],
  ['src/wasteland-core.js', 'PURITY_MULT'],
  ['src/wasteland-core.js', 'QUALITY_NAMES'],
  ['src/wasteland-core.js', 'QUALITY_MULT'],
  ['src/wasteland-core.js', 'ORIGIN_NAMES'],
  ['src/wasteland-core.js', 'CATEGORY_NAMES'],
  ['src/wasteland-core.js', 'BRAND_MULT'],
  ['src/wasteland-core.js', 'ITEM_CATALOG'],
  ['src/wasteland-core.js', 'MACHINE_DEFS'],
  ['src/wasteland-core.js', 'RECIPE_DEFS'],
  ['src/wasteland-npc.js', 'VISITOR_WORLDS'],
  ['src/wasteland-npc.js', 'WORLD_BY_ID'],
  ['src/wasteland-npc.js', 'ROLE_IDENTITY_TAG'],
  ['src/wasteland-npc.js', 'ROLE_FACTION_TAG'],
  ['src/wasteland-npc.js', 'FACTION_ROLES'],
  ['src/wasteland-npc.js', 'ROLE_EXPERT_CATEGORY'],
  ['src/wasteland-npc.js', 'TAG_EFFECTS'],
  ['src/wasteland-npc.js', 'FACTION_CONSEQUENCE'],
  ['src/wasteland-shop.js', 'CATEGORY_COLOR'],
  ['src/wasteland-shop.js', 'BRANDS'],
  ['src/wasteland-shop.js', 'FACILITY_DEFS'],
  ['src/wasteland-shop.js', 'DISPATCH_TIERS'],
  ['src/wasteland-shop.js', 'APPRAISAL_LABEL'],
  ['src/wasteland-shop.js', 'WORLD_PLACES'],
  ['src/wasteland-shop.js', 'OUTCOME_LABELS'],
  ['src/wasteland-shop.js', 'AUCTION_POOL'],
  ['src/wasteland-shop.js', 'AUCTION_CLUE_FLAVOR'],
  ['src/wasteland-shop.js', 'SLOT_LABELS'],
  ['src/wasteland-ui.js', 'WORLD_VISITORS'],
  ['src/wasteland-ui.js', 'ITEM_TYPES'],
];

console.log('=== 配置表内层字段的静态读点 ===');
console.log('');
let hardDead = 0, suspect = 0;
for (const [file, name] of TABLES) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  const body = tableBody(src, name);
  if (!body) { console.log(name + ' :: 没找到表定义'); continue; }
  const fields = innerFieldsByIndent(body);
  const dead = [], maybe = [];
  for (const [k] of fields) {
    const n = dotReads(k);
    if (n === 0) dead.push(k);
    else if (n === 1) maybe.push(k + '(' + n + ')');
  }
  if (dead.length) {
    console.log('【死字段】' + name + ' (' + file + ')  —— 全仓 0 次静态点访问');
    console.log('   ' + dead.join(', '));
    hardDead += dead.length;
  }
  if (maybe.length) {
    console.log('【可疑】' + name + ' (' + file + ')  ' + maybe.join(', '));
    suspect += maybe.length;
  }
}
console.log('');
console.log('死字段合计：' + hardDead + '   可疑合计：' + suspect);
console.log('');
console.log('注：可疑项只有 1 次点访问 —— 得人工看那一次是不是「读这张表的这个字段」。');
