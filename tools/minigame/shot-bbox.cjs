/* 临时工具：找出截图里某种颜色像素的包围盒 —— 用来精确定位 UI 元素。 */
const { execFileSync } = require('node:child_process');

const file = process.argv[2];
const hex = (process.argv[3] || '85E6ED').replace('#', '');

const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$bmp = [System.Drawing.Bitmap]::FromFile('${file.replace(/'/g, "''")}')
$minX = 999999; $maxX = -1; $minY = 999999; $maxY = -1; $n = 0
for ($y = 0; $y -lt $bmp.Height; $y += 2) {
  for ($x = 0; $x -lt $bmp.Width; $x += 2) {
    $c = $bmp.GetPixel($x, $y)
    $k = '{0:X2}{1:X2}{2:X2}' -f $c.R, $c.G, $c.B
    if ($k -eq '${hex}') {
      $n++
      if ($x -lt $minX) { $minX = $x }
      if ($x -gt $maxX) { $maxX = $x }
      if ($y -lt $minY) { $minY = $y }
      if ($y -gt $maxY) { $maxY = $y }
    }
  }
}
Write-Output ("SIZE {0}x{1}" -f $bmp.Width, $bmp.Height)
Write-Output ("COUNT {0}" -f $n)
if ($n -gt 0) {
  Write-Output ("BOX {0},{1} -> {2},{3}" -f $minX, $minY, $maxX, $maxY)
  Write-Output ("CENTER {0},{1}" -f [int](($minX+$maxX)/2), [int](($minY+$maxY)/2))
}
$bmp.Dispose()
`;

process.stdout.write(execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }));
