Add-Type -AssemblyName System.Drawing

function New-RoundedPath {
    param([float]$x, [float]$y, [float]$w, [float]$h, [float]$r)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = [Math]::Min($r * 2, [Math]::Min($w, $h))
    $path.AddArc($x, $y, $d, $d, 180, 90)
    $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function New-LockdownIcon {
    param([int]$size, [string]$outPath)

    $bmp = New-Object System.Drawing.Bitmap($size, $size)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $s = [float]$size
    $pad = [float]($s * 0.025)
    $w = $s - ($pad * 2)
    $rect = New-Object System.Drawing.RectangleF($pad, $pad, $w, $w)

    $bg = New-RoundedPath $rect.X $rect.Y $rect.Width $rect.Height ([float]($s * 0.22))
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        $rect,
        [System.Drawing.Color]::FromArgb(255, 255, 59, 107),
        [System.Drawing.Color]::FromArgb(255, 255, 122, 69),
        [float]40
    )
    $g.FillPath($brush, $bg)

    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)

    # Lock body
    $bw = [float]($s * 0.40)
    $bh = [float]($s * 0.30)
    $bx = [float](($s - $bw) / 2)
    $by = [float]($s * 0.48)
    $body = New-RoundedPath $bx $by $bw $bh ([float]($s * 0.055))
    $g.FillPath($white, $body)

    # Shackle
    $pen = New-Object System.Drawing.Pen($white, [float]($s * 0.082))
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $sw = [float]($s * 0.28)
    $sh = [float]($s * 0.27)
    $sx = [float](($s - $sw) / 2)
    $sy = [float]($by - ($sh * 0.62))
    $g.DrawArc($pen, $sx, $sy, $sw, $sh, 180, 180)

    # Keyhole
    if ($size -ge 24) {
        $keyhole = New-Object System.Drawing.SolidBrush(
            [System.Drawing.Color]::FromArgb(150, 60, 12, 28)
        )
        $kr = [float]($s * 0.036)
        $g.FillEllipse($keyhole, [float](($s / 2) - $kr), [float](($s * 0.635) - $kr), $kr * 2, $kr * 2)
        $keyhole.Dispose()
    }

    $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)

    $pen.Dispose()
    $white.Dispose()
    $brush.Dispose()
    $bg.Dispose()
    $body.Dispose()
    $g.Dispose()
    $bmp.Dispose()
}

$dir = Join-Path $PSScriptRoot "icons"
New-Item -ItemType Directory -Force -Path $dir | Out-Null

foreach ($size in @(16, 32, 48, 128)) {
    $out = Join-Path $dir ("icon{0}.png" -f $size)
    New-LockdownIcon -size $size -outPath $out
    Write-Host "created $out"
}
