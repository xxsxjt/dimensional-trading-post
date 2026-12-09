/* 临时工具：把模拟器截图转成 ASCII art —— 用来在终端里「看」画面。
 *
 * 用法: node tools/minigame/shot-ascii.cjs <jpg> [宽]
 */
const { execFileSync } = require('node:child_process');

const file = process.argv[2];
const W = Number(process.argv[3] || 60);

const ps = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$bmp = [System.Drawing.Bitmap]::FromFile('${file.replace(/'/g, "''")}')
$w = ${W}
$h = [int]($w * $bmp.Height / $bmp.Width / 2.1)
$sb = New-Object System.Text.StringBuilder
for ($y = 0; $y -lt $h; $y++) {
  $line = New-Object System.Text.StringBuilder
  for ($x = 0; $x -lt $w; $x++) {
    $sx = [int](($x + 0.5) * $bmp.Width / $w)
    $sy = [int](($y + 0.5) * $bmp.Height / $h)
    if ($sx -ge $bmp.Width) { $sx = $bmp.Width - 1 }
    if ($sy -ge $bmp.Height) { $sy = $bmp.Height - 1 }
    $c = $bmp.GetPixel($sx, $sy)
    $lum = 0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B
    if ($lum -lt 18) { $ch = ' ' }
    elseif ($lum -lt 45) { $ch = '.' }
    elseif ($lum -lt 80) { $ch = ':' }
    elseif ($lum -lt 120) { $ch = '-' }
    elseif ($lum -lt 165) { $ch = '=' }
    elseif ($lum -lt 205) { $ch = '+' }
    elseif ($lum -lt 235) { $ch = '*' }
    else { $ch = '#' }
    [void]$line.Append($ch)
  }
  [void]$sb.AppendLine($line.ToString())
}
[Console]::Out.Write($sb.ToString())
$bmp.Dispose()
`;

const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
process.stdout.write(out.trimEnd() + '\n');
