/* 小游戏资源管线 —— 把美术缩到手机能接受的尺寸
 * ─────────────────────────────────────────────────────────────
 *
 * 【为什么需要】
 *   仓库里的美术是给**桌面浏览器**画的：
 *     · 物品 256×256 PNG，平均 50KB，228 张 = 12MB
 *     · 世界背景 1536×1536 PNG，每张 4MB，10 张 = 39MB
 *   微信小游戏主包上限 4MB —— 原样打进去是 57MB，**传不上去**。
 *
 * 【缩到多少】
 *   物品图标在手机上只显示 40–72px，256px 是纯浪费。
 *   缩到 96×96：视觉无损（超出 2 倍屏密度才看得出差别），
 *   体积降到 1/7 左右。
 *
 * 【为什么不用 sharp】
 *   仓库不想为一个构建步骤引入原生依赖（sharp 要编译）。
 *   这里用纯 JS 解 PNG → 缩放 → 重编码。
 *   但 PNG 重编码纯 JS 写起来太长 —— 所以改走：
 *   **缩放交给系统，编码交给系统**。
 *   Windows 上用 PowerShell + System.Drawing，跨平台留一个接口。
 */

import { readdirSync, existsSync, mkdirSync, writeFileSync, statSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'minigame', 'assets-dist');

/* 每类素材的目标边长 */
const TARGET = {
  items: 72,
  portraits: 192,
  machines: 160,
  facilities: 160,
  ui: 192,
  icons: 64,
  worlds: 640          /* 背景是全屏底图，留大一点 */
};

/* PNG 无损但不小 —— 手机端用 JPEG 更省。
 * 但透明通道会丢，所以带透明的（items/ui/icons）用 PNG，
 * 不透明的（worlds/portraits/machines/facilities）用 JPEG。 */
const JPEG_DIRS = new Set(['worlds', 'portraits', 'machines', 'facilities']);
const JPEG_QUALITY = 78;

/* 读一张图的边长（只看文件头，不解码）。
 * PNG: 第 16–24 字节是 IHDR 的宽高。
 * JPEG: 扫 SOFn 段。 */
function imageSize(file) {
  const buf = readFileSync(file);
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length - 9) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      /* SOF0..SOF15，排除 DHT(C4)/JPG(C8)/DAC(CC) */
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return { width: 0, height: 0 };
}

/* 图本身就已经小于等于目标边长 —— 那它不用缩 */
function isSmallImage(file, size) {
  const s = imageSize(file);
  return s.width > 0 && s.width <= size && s.height <= size;
}

function listPng(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(n => /\.png$/i.test(n));
}

/* 用 Windows 的 System.Drawing 缩放。
 * 返回 true 表示成功。 */
function resizeViaPowerShell(src, dst, size, useJpeg, quality) {
  /* 注意：脚本文件必须写成 **UTF-8 无 BOM**。
   * 带 BOM 的话，PowerShell 会把第一行当命令解析，
   * 结果是脚本静默地什么都没做 —— 退出码还是 0。
   * 这个坑很隐蔽：Node 侧看到的是「成功」，但图根本没缩。 */
  const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  const lines = [];
  lines.push("$ErrorActionPreference='Stop'");
  lines.push("Add-Type -AssemblyName System.Drawing");
  lines.push("$src=" + q(src));
  lines.push("$dst=" + q(dst));
  lines.push("$img=[System.Drawing.Image]::FromFile($src)");
  lines.push("$bmp=New-Object System.Drawing.Bitmap(" + size + "," + size + ")");
  lines.push("$g=[System.Drawing.Graphics]::FromImage($bmp)");
  lines.push("$g.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic");
  lines.push("$g.SmoothingMode=[System.Drawing.Drawing2D.SmoothingMode]::HighQuality");
  lines.push("$g.PixelOffsetMode=[System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality");
  lines.push("$g.DrawImage($img,0,0," + size + "," + size + ")");
  lines.push("$g.Dispose()");
  lines.push("$img.Dispose()");
  if (useJpeg) {
    lines.push("$codec=[System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }");
    lines.push("$ep=New-Object System.Drawing.Imaging.EncoderParameters(1)");
    lines.push("$ep.Param[0]=New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality,[long]" + quality + ")");
    lines.push("$bmp.Save($dst,$codec,$ep)");
  } else {
    lines.push("$bmp.Save($dst,[System.Drawing.Imaging.ImageFormat]::Png)");
  }
  lines.push("$bmp.Dispose()");
  const script = lines.join("\r\n") + "\r\n";

  const ps = join(process.env.TEMP || '.', 'wl_resize.ps1');
  writeFileSync(ps, script, { encoding: 'utf8' });
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps], { stdio: 'pipe' });

  if (!existsSync(dst)) throw new Error('缩放后文件不存在：' + dst);
  return true;
}

function bytesOf(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isFile()) total += statSync(p).size;
  }
  return total;
}

/* ── 主流程 ─────────────────────────────────────────────────── */

if (existsSync(OUT)) {
  /* 只清图片目录，保留 game.js 等 */
}
mkdirSync(OUT, { recursive: true });

let totalFiles = 0, totalBytes = 0;
const report = [];
const failedList = [];

for (const [kind, size] of Object.entries(TARGET)) {
  const srcDir = join(ROOT, 'assets', kind);
  const files = listPng(srcDir);
  if (!files.length) continue;
  const dstDir = join(OUT, kind);
  mkdirSync(dstDir, { recursive: true });

  const useJpeg = JPEG_DIRS.has(kind);
  let before = 0, after = 0, failed = 0;

  for (const name of files) {
    const src = join(srcDir, name);
    const srcSize = statSync(src).size;
    before += srcSize;
    const base = name.replace(/\.png$/i, '');
    const dst = join(dstDir, useJpeg ? base + '.jpg' : base + '.png');
    try {
      resizeViaPowerShell(src, dst, size, useJpeg, JPEG_QUALITY);
      const outSize = statSync(dst).size;
      /* 缩放失败有两种情况：
       *   1. 真的没变小（图本来就很小，或已经是目标尺寸）
       *   2. 缩放过程出错
       * 第 1 种不是错误 —— 原图本来就该直接用。
       * 所以只有「原图大于目标边长却没变小」才算失败。 */
      const srcIsSmall = isSmallImage(src, size);
      if (outSize >= srcSize && !srcIsSmall) {
        throw new Error('缩放后没有变小（原 ' + srcSize + ' → 新 ' + outSize + '）');
      }
      after += outSize;
      totalFiles++;
    } catch (e) {
      failed++;
      failedList.push(name + '：' + (e && e.message));
      const raw = readFileSync(src);
      writeFileSync(join(dstDir, name), raw);
      after += raw.length;
      totalFiles++;
    }
  }
  const pct = before ? Math.round((1 - after / before) * 100) : 0;
  report.push(`  ${kind.padEnd(11)} ${String(files.length).padStart(4)} 张  ${size}px  ` +
    `${(before / 1024 / 1024).toFixed(1)}MB → ${(after / 1024 / 1024).toFixed(1)}MB  (-${pct}%)` +
    (failed ? `  ⚠ ${failed} 张缩放失败` : ''));
  totalBytes += after;
}

/* 资源索引：小游戏侧按 kind/id 取路径 */
const index = {};
for (const kind of Object.keys(TARGET)) {
  const dir = join(OUT, kind);
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir)) {
    const id = f.replace(/\.(png|jpg)$/i, '');
    const key = kind === 'items' ? id
      : kind === 'portraits' ? 'npc_' + id
      : kind === 'machines' ? 'machine_' + id
      : kind === 'facilities' ? 'facility_' + id
      : kind === 'worlds' ? 'world_' + id
      : kind === 'ui' ? 'ui_' + id.replace(/-/g, '_')
      : 'icon_' + id;
    index[key] = 'assets/' + kind + '/' + f;
  }
}
writeFileSync(join(OUT, 'art-index.js'),
  'window.WL_ART = ' + JSON.stringify(index, null, 0) + ';\n');

console.log('资源管线：');
report.forEach(r => console.log(r));
console.log(`\n共 ${totalFiles} 个文件，${(totalBytes / 1024 / 1024).toFixed(2)} MB`);

if (failedList.length) {
  console.error(`\n[警告] ${failedList.length} 张图缩放失败，已原样拷贝（会让包体超标）：`);
  failedList.slice(0, 5).forEach(f => console.error('  ' + f));
  if (failedList.length > 5) console.error(`  ... 还有 ${failedList.length - 5} 张`);
  process.exit(1);
}
