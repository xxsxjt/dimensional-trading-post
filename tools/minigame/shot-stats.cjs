/* 临时工具：分析模拟器截图的像素 —— 确认画面真的画出来了，不是死色。
 *
 * 用法: node tools/minigame/shot-stats.cjs <jpg>
 *
 * 【为什么要自己算像素】
 *   开发者工具的 automation_evaluate 跑在**逻辑层（appservice）**，
 *   而小游戏的画布跑在**渲染层（game）** —— 两个不同的沙箱。
 *   所以 evaluate 里读不到 GameGlobal.__minigame。
 *   想确认「真画出来了」，只能看画面本身。 */
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const file = process.argv[2];
if (!file) {
  console.error('用法: node tools/minigame/shot-stats.cjs <jpg>');
  process.exit(1);
}

/* 用 PowerShell 的 System.Drawing 把 JPEG 转成 PNG + 采样直方图。 */
const ps = `
Add-Type -AssemblyName System.Drawing
$bmp = [System.Drawing.Bitmap]::FromFile('${file.replace(/'/g, "''")}')
$colors = @{}
$samples = 0
for ($y = 0; $y -lt $bmp.Height; $y += 3) {
  for ($x = 0; $x -lt $bmp.Width; $x += 3) {
    $c = $bmp.GetPixel($x, $y)
    $k = '{0:X2}{1:X2}{2:X2}' -f $c.R, $c.G, $c.B
    if ($colors.ContainsKey($k)) { $colors[$k]++ } else { $colors[$k] = 1 }
    $samples++
  }
}
$top = $colors.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 12
$distinct = $colors.Count
Write-Output ("SIZE {0}x{1}" -f $bmp.Width, $bmp.Height)
Write-Output ("SAMPLES {0}" -f $samples)
Write-Output ("DISTINCT {0}" -f $distinct)
foreach ($t in $top) { Write-Output ("COLOR {0} {1}" -f $t.Key, $t.Value) }
$bmp.Dispose()
`;

const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
console.log(out.trim());
