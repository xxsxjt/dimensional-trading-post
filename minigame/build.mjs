/* 小游戏构建 —— 把逻辑层与小游戏层打成一个可上传的目录
 * ─────────────────────────────────────────────────────────────
 *
 * 微信小游戏的入口是 game.js，它用 require() 加载其它文件。
 * 所以构建要做的其实只有两件事：
 *   1. 把 src/ 里的三个逻辑模块**原样**拷进去（它们一行不改）
 *   2. 把 minigame/ 里的适配层拷进去
 *   3. 生成 game.json
 *
 * 关键约束：**逻辑层必须逐字节一致**。
 * 所以这里是纯拷贝，不做任何转译 —— 一旦开始转译，
 * 「小游戏跑的和浏览器跑的不是一个东西」这件事就再也验不出来了。
 *
 * 美术资源不在这里处理 —— 那是 tools/minigame/assets-pipeline.mjs 的活，
 * 因为它慢（要开 PowerShell 缩放），不该每次构建都跑。
 */

import { readdirSync, existsSync, mkdirSync, copyFileSync, writeFileSync, statSync, rmSync, readFileSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'minigame', 'dist');

/* 小游戏主包 4MB 上限 —— 超过就停下来报错，
 * 而不是「打包成功、传上去被拒」。 */
const MAIN_LIMIT = 4 * 1024 * 1024;

const COPY_TREE = [
  {
    from: join(ROOT, 'minigame'), to: join(OUT, 'minigame'),
    /* assets-dist 是资源管线的**中间产物** —— 它已经被拷成 dist/assets 了，
     * 再拷一遍就是白白多占 2.6MB。
     *
     * entry.js 是入口桩的**源**，但它在包里要落在**包根**（微信要求入口叫 game.js），
     * 所以单独处理，不在这里拷。
     *
     * logic-node.js 是**开发机专用**的装载器（node:vm 沙箱）——
     * 真机上没有 Node，放进去只会让人以为它能跑。 */
    skip: ['dist', 'assets-dist', 'package.json', 'build.mjs', 'node_modules', 'entry.js', 'logic-node.js']
  },
  {
    from: join(ROOT, 'src'), to: join(OUT, 'src'),
    /* 只带逻辑三件。
     * wasteland-ui.js 是**浏览器版**的 DOM 渲染层 —— 小游戏用 ui-canvas.js，
     * 带 ui.js 进去只会多占 216KB，而且会让人误以为小游戏跑的是它。 */
    skip: ['wasteland-ui.js', 'wasteland-shop.css', 'dimensional-trading-post.css']
  }
];

function walk(dir, base) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, base));
    else out.push(relative(base, full).split(sep).join('/'));
  }
  return out;
}

function copyTree(spec) {
  if (!existsSync(spec.from)) return { files: 0, bytes: 0 };
  const copied = [];
  for (const rel of walk(spec.from, spec.from)) {
    const head = rel.split('/')[0];
    if (spec.skip.includes(head)) continue;
    const src = join(spec.from, rel);
    const dst = join(spec.to, rel);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
    copied.push(dst);
  }
  return { files: copied.length, bytes: copied.reduce((a, f) => a + statSync(f).size, 0) };
}

/* ── 逻辑层注入 ────────────────────────────────────────────────
 *
 * 【为什么要注入】
 *   微信小游戏的 require 把每个文件包进**一层独立的函数作用域**，
 *   那层作用域里既没有 `window` 全局，`this` 也是 undefined（实测）。
 *   而逻辑三件的收尾是：
 *     core:  }(typeof window!=='undefined'?window:this);
 *     npc:   }(typeof window!=='undefined'?window:this);
 *     shop:  }(window);
 *
 *   改全局 window 走不通（GameGlobal.window 是 getter、无 setter、
 *   non-configurable），运行时读源码再 new Function 也走不通
 *   （包内 .js 用 readFileSync 读会 permission denied）。
 *
 *   剩下唯一无损的路：模块作用域是**函数作用域**，
 *   `var window = X` 会**遮蔽**外层全局。
 *   所以给产物里的逻辑三件各加一行前缀。
 *
 * 【零改动复用的边界】
 *   注入只发生在**产物**（minigame/dist/src/）里，
 *   仓库的 src/ 一个字节都不动。
 *   「源码没被改过」这条不变量由 verifyLogicInjection() 守着 ——
 *   它把产物去掉前缀后，必须与仓库源码**逐字节相等**。
 */

/* 注入前缀。
 * 路径相对于产物里的 src/ —— 产物布局是 dist/src/ 与 dist/minigame/ 同级，
 * 所以是 '../minigame/root.js'。
 *
 * 【为什么要同时注入 document】
 *   shop.js 里有 **115 处裸用 document**（不是 root.document）——
 *   比如 `document.getElementById('wl-intel-modal')`、
 *   `document.createElement('div')`、`document.body.appendChild(modal)`。
 *   在浏览器里 document 是全局；在小游戏运行时里它**根本不存在**。
 *
 *   所以除了 window，还得把 document 一起遮蔽掉。
 *   这仍然是「模块作用域 var 遮蔽外层」—— 同一个机制，两个标识符。
 *
 *   localStorage 不用注入 —— core/shop 里的用法都是 root.localStorage，
 *   走的是 root 上的属性（见 rg 结果：core 2 处、shop 1 处，全是 root. 前缀）。
 *
 * 三个模块都要它：core/npc 的 `typeof window!=='undefined'?window:this`
 * 和 shop 的 `}(window));` 都读这个标识符。 */
const INJECT_PROLOGUE =
  '/* 界门交易 · 小游戏构建注入（勿手改）\n' +
  ' * 把逻辑层挂到共享 root 上 —— 详见 minigame/root.js 的说明。\n' +
  ' * 这一行**只在产物里**，仓库 src/ 未做任何改动。 */\n' +
  'var window = require(\'../minigame/root.js\').root;\n' +
  'var document = window.document;\n';

const LOGIC = ['wasteland-core', 'wasteland-npc', 'wasteland-shop'];

/* 给产物里的逻辑文件加注入前缀。 */
function injectLogic(outDir) {
  for (const name of LOGIC) {
    const file = join(outDir, 'src', name + '.js');
    const code = readFileSync(file, 'utf8');
    /* 已经注入过就跳过 —— 避免重复构建时叠加两遍。 */
    if (code.startsWith(INJECT_PROLOGUE)) continue;
    writeFileSync(file, INJECT_PROLOGUE + code, 'utf8');
  }
}

/* 校验：产物去掉注入前缀后，必须与仓库源码**逐字节相等**。
 * 这条不变量保证「小游戏跑的和浏览器跑的是同一个逻辑」。 */
function verifyLogicInjection(outDir) {
  for (const name of LOGIC) {
    const src = readFileSync(join(ROOT, 'src', name + '.js'), 'utf8');
    const built = readFileSync(join(outDir, 'src', name + '.js'), 'utf8');
    if (!built.startsWith(INJECT_PROLOGUE)) {
      console.error(`  ✗ ${name}.js 缺少注入前缀`);
      return false;
    }
    if (built.slice(INJECT_PROLOGUE.length) !== src) {
      console.error(`  ✗ ${name}.js 去掉注入前缀后与仓库源码不一致`);
      return false;
    }
  }
  return true;
}

/* ── 构建 ───────────────────────────────────────────────────── */

if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

let totalFiles = 0, totalBytes = 0;
for (const spec of COPY_TREE) {
  const r = copyTree(spec);
  totalFiles += r.files;
  totalBytes += r.bytes;
  console.log(`  ${relative(ROOT, spec.from)} → ${relative(ROOT, spec.to)}：${r.files} 个文件`);
}

/* 给产物里的逻辑三件注入 window 前缀 —— 理由见 INJECT_PROLOGUE 上面的说明。 */
injectLogic(OUT);
/* 注入会让文件变大 —— 包体统计必须算进去，
 * 否则「3.43MB」是假的，真上传会被微信拒。 */
const injectionBytes = LOGIC.reduce((sum, name) =>
  sum + Buffer.byteLength(INJECT_PROLOGUE), 0);
totalBytes += injectionBytes;
console.log(`  逻辑层注入 window 前缀（仅产物，仓库 src/ 未改，+${injectionBytes} 字节）`);

/* 入口桩：微信要求包根有 game.js。
 * 它只是一行 require('./minigame/game.js')。
 * 【为什么要这个桩】
 *   真正的入口在 minigame/game.js，因为 logic-wx.js 要
 *   require('../src/xxx.js') —— 这条路径要求 src 和 minigame **同级**。
 *   包的布局必须镜像仓库布局，否则「开发机能跑、真机 require 不到」。 */
const ENTRY_STUB = [
  '/* 界门交易 · 微信小游戏 · 入口桩（自动生成，勿手改） */',
  "require('./minigame/game.js');",
  ''
].join('\n');
writeFileSync(join(OUT, 'game.js'), ENTRY_STUB);
totalFiles += 1;
totalBytes += Buffer.byteLength(ENTRY_STUB);
console.log('  入口桩 → minigame\\dist\\game.js');

/* game.json 与 project.config.json 放包根 —— 微信在包根找这两个。 */
for (const f of ['game.json', 'project.config.json']) {
  const src = join(ROOT, 'minigame', f);
  if (!existsSync(src)) continue;
  copyFileSync(src, join(OUT, f));
  totalFiles += 1;
  totalBytes += statSync(join(OUT, f)).size;
}
console.log('  game.json / project.config.json → 包根');

/* 美术资源：优先用资源管线缩过的版本。
 * 没跑过就现跑一次 —— 慢（要开 PowerShell 缩放 258 张图），但正确。 */
const ASSETS_SRC = join(ROOT, 'minigame', 'assets-dist');
if (!existsSync(ASSETS_SRC)) {
  console.log('  美术：未找到缩放版，正在调用资源管线（慢，258 张图）…');
  const { execFileSync } = await import('node:child_process');
  execFileSync(process.execPath, [join(ROOT, 'tools', 'minigame', 'assets-pipeline.mjs')],
    { stdio: 'inherit' });
}
const assetsDir = join(OUT, 'assets');
copyTree({ from: ASSETS_SRC, to: assetsDir, skip: [] });
let assetBytes = 0, assetFiles = 0;
for (const rel of walk(assetsDir, assetsDir)) {
  assetBytes += statSync(join(assetsDir, rel)).size;
  assetFiles++;
}
totalFiles += assetFiles;
totalBytes += assetBytes;
console.log(`  assets → minigame\\dist\\assets：${assetFiles} 个文件`);

/* 逻辑层必须与仓库里的源码一致 —— 这一条要**验**，不能只是相信。
 *
 * 【校验的是什么】
 *   不是「产物 == 源码」（产物多了一行注入前缀，不相等），
 *   而是「**产物去掉注入前缀** == 源码」——
 *   这才是「零改动复用」这条不变量的准确表述。 */
if (!verifyLogicInjection(OUT)) {
  console.error('\n[构建失败] 逻辑层与源码不一致 —— 小游戏跑的就不是同一个东西了。');
  process.exit(1);
}
console.log('  逻辑层三件去掉注入前缀后与仓库源码**逐字节一致**（已校验）');

const manifest = {
  name: 'dimensional-trading-post-minigame',
  builtAt: new Date().toISOString(),
  files: totalFiles,
  bytes: totalBytes,
  logic: LOGIC.map(n => 'src/' + n + '.js'),
  logicInjection: 'var window = require(\'../minigame/root.js\').root;',
  logicMatchesSource: true,
  adapter: ['minigame/game.js', 'minigame/platform.js', 'minigame/domshim.js',
    'minigame/ui-canvas.js', 'minigame/screens.js', 'minigame/logic-wx.js',
    'minigame/root.js'],
  entry: 'game.js'
};
writeFileSync(join(OUT, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

const mb = (totalBytes / 1024 / 1024).toFixed(2);
console.log(`\n小游戏包：${totalFiles} 个文件，${mb} MB`);
console.log('逻辑层三件与仓库源码**逐字节一致**（已校验）。');

if (totalBytes > MAIN_LIMIT) {
  console.error(
    `\n[构建失败] 主包 ${mb} MB 超过微信的 ${MAIN_LIMIT / 1024 / 1024} MB 上限。\n` +
    `  下一步：把 assets/ 改成 CDN 直连，或拆成分包。\n` +
    `  本地仍然可以跑（开发者工具不校验包体），但**不能上传**。`
  );
  process.exit(1);
}
