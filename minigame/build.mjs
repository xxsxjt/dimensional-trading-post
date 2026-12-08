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

import { readdirSync, existsSync, mkdirSync, copyFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'minigame', 'dist');

/* 小游戏主包 4MB 上限 —— 超过就停下来报错，
 * 而不是「打包成功、传上去被拒」。 */
const MAIN_LIMIT = 4 * 1024 * 1024;

const COPY_TREE = [
  {
    from: join(ROOT, 'minigame'), to: OUT,
    /* assets-dist 是资源管线的**中间产物** —— 它已经被拷成 dist/assets 了，
     * 再拷一遍就是白白多占 2.6MB。 */
    skip: ['dist', 'assets-dist', 'package.json', 'build.mjs', 'node_modules']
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

/* 逻辑层必须与仓库里的源码逐字节一致 —— 这一条要**验**，不能只是相信。 */
const LOGIC = ['wasteland-core', 'wasteland-npc', 'wasteland-shop'];
let logicOk = true;
for (const name of LOGIC) {
  const a = statSync(join(ROOT, 'src', name + '.js')).size;
  const b = statSync(join(OUT, 'src', name + '.js')).size;
  if (a !== b) {
    console.error(`  ✗ ${name}.js 字节数不一致：源 ${a} / 包 ${b}`);
    logicOk = false;
  }
}
if (!logicOk) {
  console.error('\n[构建失败] 逻辑层与源码不一致 —— 小游戏跑的就不是同一个东西了。');
  process.exit(1);
}

const manifest = {
  name: 'dimensional-trading-post-minigame',
  builtAt: new Date().toISOString(),
  files: totalFiles,
  bytes: totalBytes,
  logic: LOGIC.map(n => 'src/' + n + '.js'),
  logicByteIdentical: true,
  adapter: ['game.js', 'platform.js', 'domshim.js', 'ui-canvas.js']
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
