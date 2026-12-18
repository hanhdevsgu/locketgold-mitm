param(
  [Parameter(Mandatory=$true)][string]$JobFile
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$job = Get-Content -Raw -Encoding UTF8 $JobFile | ConvertFrom-Json

function HexColor([string]$h, [string]$fb = "#FFB6C1") {
  if (-not $h) { $h = $fb }
  $h = $h.Trim().TrimStart('#')
  if ($h.Length -eq 8) { $h = $h.Substring(2) }
  if ($h.Length -ne 6) { $h = $fb.TrimStart('#') }
  try {
    return [System.Drawing.Color]::FromArgb(255, [Convert]::ToInt32($h.Substring(0,2),16), [Convert]::ToInt32($h.Substring(2,2),16), [Convert]::ToInt32($h.Substring(4,2),16))
  } catch {
    return [System.Drawing.Color]::FromArgb(255, 255, 182, 193)
  }
}

function BlendColor($c1, $c2, [double]$t) {
  if ($c1 -is [object[]]) { $c1 = @($c1)[-1] }
  if ($c2 -is [object[]]) { $c2 = @($c2)[-1] }
  if ($t -lt 0) { $t = 0 }; if ($t -gt 1) { $t = 1 }
  return [System.Drawing.Color]::FromArgb(255,
    [int]($c1.R + ($c2.R - $c1.R) * $t),
    [int]($c1.G + ($c2.G - $c1.G) * $t),
    [int]($c1.B + ($c2.B - $c1.B) * $t))
}

function WithAlpha($c, [int]$a) {
  return [System.Drawing.Color]::FromArgb([Math]::Max(0, [Math]::Min(255, $a)), $c.R, $c.G, $c.B)
}

function New-RoundPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  if ($w -le 0 -or $h -le 0) { return $p }
  if ($r -le 0.5) {
    $p.AddRectangle((New-Object System.Drawing.RectangleF($x, $y, $w, $h)))
    return $p
  }
  $r = [Math]::Min($r, [Math]::Min($w, $h) / 2)
  $d = [single]($r * 2)
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function Draw-Cover($g, $img, [single]$dx, [single]$dy, [single]$dw, [single]$dh, [single]$bx = 0.5, [single]$by = 0.42) {
  $iw = [single]$img.Width; $ih = [single]$img.Height
  if ($iw -le 0 -or $ih -le 0 -or $dw -le 0 -or $dh -le 0) { return }
  $scale = [Math]::Max($dw / $iw, $dh / $ih)
  $sw = [Math]::Min($iw, $dw / $scale)
  $sh = [Math]::Min($ih, $dh / $scale)
  $sx = [Math]::Max(0, [Math]::Min($iw - $sw, ($iw - $sw) * $bx))
  $sy = [Math]::Max(0, [Math]::Min($ih - $sh, ($ih - $sh) * $by))
  $dest = New-Object System.Drawing.RectangleF($dx, $dy, $dw, $dh)
  $src = New-Object System.Drawing.RectangleF($sx, $sy, $sw, $sh)
  $g.DrawImage($img, $dest, $src, [System.Drawing.GraphicsUnit]::Pixel)
}

function New-Canvas([int]$W, [int]$H, $bgColor) {
  $bmp = New-Object System.Drawing.Bitmap($W, $H, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  $g.Clear($bgColor)
  return @{ bmp = $bmp; g = $g }
}

function Save-Jpeg($bmp, [string]$outFile, [int]$quality = 92) {
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" }
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$quality)
  $bmp.Save($outFile, $codec, $ep)
  $ep.Dispose()
}

function Apply-ExifOrientation($img) {
  try {
    if ($img.PropertyIdList -contains 274) {
      $prop = $img.GetPropertyItem(274)
      if ($prop -and $prop.Value -and $prop.Value.Length -ge 2) {
        $ori = [BitConverter]::ToUInt16($prop.Value, 0)
        switch ($ori) {
          2 { $img.RotateFlip([System.Drawing.RotateFlipType]::RotateNoneFlipX) }
          3 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipNone) }
          4 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate180FlipX) }
          5 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipX) }
          6 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate90FlipNone) }
          7 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate270FlipX) }
          8 { $img.RotateFlip([System.Drawing.RotateFlipType]::Rotate270FlipNone) }
        }
        try { $img.RemovePropertyItem(274) } catch { }
      }
    }
  } catch { }
}

function Load-Image([string]$file) {
  $bytes = [System.IO.File]::ReadAllBytes($file)
  $ms = New-Object System.IO.MemoryStream(, $bytes)
  $img = [System.Drawing.Image]::FromStream($ms)
  Apply-ExifOrientation $img
  return @{ img = $img; ms = $ms }
}

function Draw-Pill($g, [single]$x, [single]$y, [string]$text, $font, $bgColor, $fgColor, [single]$padX = 26, [single]$padY = 10) {
  $fmt = New-Object System.Drawing.StringFormat
  $sz = $g.MeasureString($text, $font)
  $w = [single]($sz.Width + $padX * 2)
  $h = [single]($sz.Height + $padY * 2)
  $path = New-RoundPath $x $y $w $h ([single]($h / 2))
  $br = New-Object System.Drawing.SolidBrush($bgColor)
  $g.FillPath($br, $path)
  $br.Dispose(); $path.Dispose()
  $tb = New-Object System.Drawing.SolidBrush($fgColor)
  $g.DrawString($text, $font, $tb, [single]($x + $padX), [single]($y + $padY))
  $tb.Dispose(); $fmt.Dispose()
  return @{ w = $w; h = $h }
}

$mode = [string]$job.mode
if (-not $mode) { $mode = "natural" }
$outFile = [string]$job.outFile
$outDir = Split-Path -Parent $outFile
if ($outDir -and -not (Test-Path $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }

$bg = HexColor ([string]$job.bgColor) "#FFF9EF"
$accent = HexColor ([string]$job.accent) "#FFB6C1"
$border = HexColor ([string]$job.border) "#E05A7A"
$textCol = HexColor ([string]$job.textColor) "#6E354B"
$tint = HexColor ([string]$job.tint) "#FFB6C1"
$slotList = @()
if ($job.slots) { $slotList = @($job.slots) }
$photoFiles = @()
if ($job.photos) { $photoFiles = @($job.photos) }

$loaded = @()
try {
  foreach ($pf in $photoFiles) {
    if ($pf -and (Test-Path ([string]$pf))) { $loaded += (Load-Image ([string]$pf)) }
  }
  if ($loaded.Count -eq 0) { throw "no input photo" }

  if ($mode -eq "collage") {
    $W = [int]$job.canvasW; $H = [int]$job.canvasH
    if ($W -le 0) { $W = 1254 }; if ($H -le 0) { $H = $W }
    $c = New-Canvas $W $H $bg
    $g = $c.g; $bmp = $c.bmp
    $hasOverlay = ($job.overlay -and (Test-Path ([string]$job.overlay)))
    $isWebpOv = ([string]$job.overlay -match '\.webp$')
    $nSlots = [Math]::Max(1, $slotList.Count)
    $filled = [Math]::Min($loaded.Count, $nSlots)
    $allRounded = ($nSlots -gt 1)
    foreach ($sl in $slotList) { if ([string]$sl.mask -ne "rounded") { $allRounded = $false; break } }
    $fontSlot = New-Object System.Drawing.Font("Segoe UI", [single]([Math]::Max(24, $W * 0.045)), [System.Drawing.FontStyle]::Bold)
    for ($i = 0; $i -lt $nSlots; $i++) {
      $s = $slotList[$i]
      $sx0 = [Math]::Max(0.0, [Math]::Min(1.0, [double]$s.x))
      $sy0 = [Math]::Max(0.0, [Math]::Min(1.0, [double]$s.y))
      $sw0 = [Math]::Max(0.01, [Math]::Min(1.0 - $sx0, [double]$s.w))
      $sh0 = [Math]::Max(0.01, [Math]::Min(1.0 - $sy0, [double]$s.h))
      $bleedX = if ($hasOverlay -and -not $isWebpOv -and $allRounded) { [Math]::Min(0.002, $sw0 * 0.01) } else { 0.0 }
      $bleedY = if ($hasOverlay -and -not $isWebpOv -and $allRounded) { [Math]::Min(0.002, $sh0 * 0.01) } else { 0.0 }
      $dx = [single]([Math]::Max(0.0, $sx0 - $bleedX) * $W)
      $dy = [single]([Math]::Max(0.0, $sy0 - $bleedY) * $H)
      $dw = [single]([Math]::Min(1.0 - [Math]::Max(0.0, $sx0 - $bleedX), $sw0 + $bleedX * 2) * $W)
      $dh = [single]([Math]::Min(1.0 - [Math]::Max(0.0, $sy0 - $bleedY), $sh0 + $bleedY * 2) * $H)
      $state = $g.Save()
      if ([string]$s.mask -eq "rounded") {
        $rad = [single]([Math]::Min($dw, $dh) * 0.045)
        $clip = New-RoundPath $dx $dy $dw $dh $rad
        $g.SetClip($clip)
      } else {
        $g.SetClip((New-Object System.Drawing.RectangleF($dx, $dy, $dw, $dh)))
      }
      if ($i -lt $filled) {
        Draw-Cover $g $loaded[$i].img $dx $dy $dw $dh 0.5 0.5
      } else {
        $phBr = New-Object System.Drawing.SolidBrush((WithAlpha ([System.Drawing.Color]::White) 225))
        $g.FillRectangle($phBr, $dx, $dy, $dw, $dh)
        $phBr.Dispose()
        $phPen = New-Object System.Drawing.Pen((WithAlpha $accent 140), [single]([Math]::Max(3, $W * 0.004)))
        $g.DrawRectangle($phPen, $dx + 8, $dy + 8, [Math]::Max(2, $dw - 16), [Math]::Max(2, $dh - 16))
        $phPen.Dispose()
        $lbl = "$($i + 1)/$nSlots"
        $szL = $g.MeasureString($lbl, $fontSlot)
        $tbL = New-Object System.Drawing.SolidBrush((WithAlpha $textCol 170))
        $g.DrawString($lbl, $fontSlot, $tbL, [single]($dx + ($dw - $szL.Width) / 2), [single]($dy + ($dh - $szL.Height) / 2))
        $tbL.Dispose()
      }
      $g.Restore($state)
    }
    $fontSlot.Dispose()
    if ($hasOverlay) {
      $ovL = Load-Image ([string]$job.overlay)
      try { $g.DrawImage($ovL.img, [single]0, [single]0, [single]$W, [single]$H) } finally { $ovL.img.Dispose(); $ovL.ms.Dispose() }
    }
    if ($W -ne $H -or $job.safePad) {
      $edgeCol = HexColor ([string]$job.edgeColor) ([string]$job.bgColor)
      $cardS = [Math]::Max($W, [Math]::Max($H, 1080))
      $ratio = if ($W -ne $H) { 0.94 } else { 0.935 }
      $box = [int]([Math]::Round($cardS * $ratio))
      $sc = [Math]::Min($box / [double]$W, $box / [double]$H)
      $nw = [single]([Math]::Round($W * $sc))
      $nh = [single]([Math]::Round($H * $sc))
      $ox = [single](($cardS - $nw) / 2.0)
      $oy = [single](($cardS - $nh) / 2.0)
      $c2 = New-Canvas $cardS $cardS $edgeCol
      $c2.g.DrawImage($bmp, $ox, $oy, $nw, $nh)
      $g.Dispose(); $bmp.Dispose()
      $g = $c2.g; $bmp = $c2.bmp
      $W = $cardS; $H = $cardS
    }
    if ($filled -lt $nSlots) {
      $fontHint = New-Object System.Drawing.Font("Segoe UI", [single]([Math]::Max(20, [Math]::Round($W * 0.026))), [System.Drawing.FontStyle]::Bold)
      $hintText = if (($nSlots - $filled) -eq 1) {
        "Da chup $filled/$nSlots anh · Bam (X) chup o cuoi"
      } else {
        "Da chup $filled/$nSlots anh · Bam dau (X) chup o $($filled + 1)"
      }
      $szH = $g.MeasureString($hintText, $fontHint)
      $pxH = [single]([Math]::Max(18, $W * 0.024))
      $pyH = [single]([Math]::Max(8, $H * 0.008))
      $pillW = $szH.Width + $pxH * 2
      $pillH = $szH.Height + $pyH * 2
      $pillX = [single]([Math]::Max(8, ($W - $pillW) / 2))
      $pillY = [single]([Math]::Max(10, $H - $pillH - [Math]::Round($H * 0.016)))
      $null = Draw-Pill $g $pillX $pillY $hintText $fontHint (WithAlpha ([System.Drawing.Color]::FromArgb(45, 27, 24)) 230) ([System.Drawing.Color]::White) $pxH $pyH
      $fontHint.Dispose()
    }
    $g.Dispose()
    Save-Jpeg $bmp $outFile 94
    $bmp.Dispose()
    Write-Output "OK collage $W x $H"
  }
  elseif ($mode -eq "single") {
    $W = [int]$job.canvasW; $H = [int]$job.canvasH
    if ($W -le 0) { $W = 1254 }; if ($H -le 0) { $H = $W }
    $c = New-Canvas $W $H $bg
    $g = $c.g; $bmp = $c.bmp
    $hasOverlay = ($job.overlay -and (Test-Path ([string]$job.overlay)))
    $img = $loaded[0].img
    if ($slotList.Count -gt 0) {
      $s = $slotList[0]
      $sx0 = [Math]::Max(0.0, [Math]::Min(1.0, [double]$s.x))
      $sy0 = [Math]::Max(0.0, [Math]::Min(1.0, [double]$s.y))
      $sw0 = [Math]::Max(0.01, [Math]::Min(1.0 - $sx0, [double]$s.w))
      $sh0 = [Math]::Max(0.01, [Math]::Min(1.0 - $sy0, [double]$s.h))
      # Neu khung vien full-bleed (slot rong >= 82% hoac tran le), ve anh full canvas (0,0,W,H) duoi overlay de khong lo nen thua
      if ($hasOverlay -and ($sw0 * $sh0 -ge 0.72 -or ([double]$s.x + [double]$s.w) -gt 1.01 -or ([double]$s.y + [double]$s.h) -gt 1.01)) {
        Draw-Cover $g $img 0 0 $W $H 0.5 0.5
      } else {
        $bleedX = if ($hasOverlay) { 0.02 } else { 0.0 }
        $bleedY = if ($hasOverlay) { 0.02 } else { 0.0 }
        $dx = [single]([Math]::Max(0.0, $sx0 - $bleedX) * $W)
        $dy = [single]([Math]::Max(0.0, $sy0 - $bleedY) * $H)
        $dw = [single]([Math]::Min(1.0 - [Math]::Max(0.0, $sx0 - $bleedX), $sw0 + $bleedX * 2) * $W)
        $dh = [single]([Math]::Min(1.0 - [Math]::Max(0.0, $sy0 - $bleedY), $sh0 + $bleedY * 2) * $H)
        $state = $g.Save()
        if ([string]$s.mask -eq "rounded") {
          $clip = New-RoundPath $dx $dy $dw $dh ([single]([Math]::Min($dw, $dh) * 0.05))
          $g.SetClip($clip)
        } else {
          $g.SetClip((New-Object System.Drawing.RectangleF($dx, $dy, $dw, $dh)))
        }
        Draw-Cover $g $img $dx $dy $dw $dh 0.5 0.5
        $g.Restore($state)
      }
    } else {
      Draw-Cover $g $img 0 0 $W $H 0.5 0.5
    }
    if ($hasOverlay) {
      $ovL = Load-Image ([string]$job.overlay)
      try { $g.DrawImage($ovL.img, [single]0, [single]0, [single]$W, [single]$H) } finally { $ovL.img.Dispose(); $ovL.ms.Dispose() }
    }
    $g.Dispose()
    Save-Jpeg $bmp $outFile 94
    $bmp.Dispose()
    Write-Output "OK single $W x $H"
  }
  elseif ($mode -eq "step") {
    $img0 = $loaded[0].img
    $step = [int]$job.step; $total = [int]$job.total
    if ($total -le 0) { $total = 4 }
    if ($step -lt 1) { $step = 1 }
    $ratio = $img0.Height / $img0.Width
    if ($ratio -gt 1.08) { $W = 1080; $H = 1440 } elseif ($ratio -lt 0.92) { $W = 1440; $H = 1080 } else { $W = 1200; $H = 1200 }
    $lightBg = BlendColor $accent $bg 0.72
    $bgTop = BlendColor $lightBg $bg 0.35
    $c = New-Canvas $W $H $bg
    $g = $c.g; $bmp = $c.bmp

    # gradient background
    $lg = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
      (New-Object System.Drawing.PointF(0, 0)), (New-Object System.Drawing.PointF(0, $H)), $bgTop, $bg)
    $g.FillRectangle($lg, 0, 0, $W, $H)
    $lg.Dispose()

    # soft decorative circles
    $soft = New-Object System.Drawing.SolidBrush((WithAlpha $accent 42))
    $soft2 = New-Object System.Drawing.SolidBrush((WithAlpha $accent 26))
    $g.FillEllipse($soft, [single]($W - 330), [single](-150), [single]520, [single]520)
    $g.FillEllipse($soft2, [single](-210), [single]($H - 390), [single]470, [single]470)
    $g.FillEllipse($soft2, [single]($W - 190), [single]($H - 240), [single]300, [single]300)
    $soft.Dispose(); $soft2.Dispose()

    $fontFamily = "Segoe UI"
    $fBadge = New-Object System.Drawing.Font($fontFamily, [single]34, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $fTitle = New-Object System.Drawing.Font($fontFamily, [single]52, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $fSub = New-Object System.Drawing.Font($fontFamily, [single]32, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
    $fNum = New-Object System.Drawing.Font($fontFamily, [single]40, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $fSmall = New-Object System.Drawing.Font($fontFamily, [single]26, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)

    $margin = 68
    # header: step pill left, frame name right
    $pill = Draw-Pill $g ([single]$margin) ([single]56) ("TAM " + $step + "/" + $total) $fBadge $accent ([System.Drawing.Color]::White) 30 12
    if ($job.frameName) {
      $nameStr = [string]$job.frameName
      $szN = $g.MeasureString($nameStr, $fSub)
      $maxW = [single]($W - $margin * 2 - $pill.w - 30)
      while ($szN.Width -gt $maxW -and $nameStr.Length -gt 6) { $nameStr = $nameStr.Substring(0, $nameStr.Length - 2); $szN = $g.MeasureString(($nameStr + "…"), $fSub) }
      if ($nameStr -ne [string]$job.frameName) { $nameStr = $nameStr + "…" }
      $tbName = New-Object System.Drawing.SolidBrush((BlendColor $textCol $bg 0.25))
      $g.DrawString($nameStr, $fSub, $tbName, [single]($W - $margin - $szN.Width), [single]74)
      $tbName.Dispose()
    }

    # photo card
    $cardTop = 158; $cardPad = 18
    $footerH = 280
    $cardX = $margin; $cardY = $cardTop
    $cardW = $W - $margin * 2
    $cardH = $H - $cardTop - $footerH - 26
    if ($cardH -lt 300) { $cardH = $H - $cardTop - 210 }

    $shadow = New-Object System.Drawing.SolidBrush((WithAlpha ([System.Drawing.Color]::Black) 46))
    $shPath = New-RoundPath ([single]($cardX + 4)) ([single]($cardY + 14)) ([single]$cardW) ([single]$cardH) ([single]44)
    $g.FillPath($shadow, $shPath); $shadow.Dispose(); $shPath.Dispose()

    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $cardPath = New-RoundPath ([single]$cardX) ([single]$cardY) ([single]$cardW) ([single]$cardH) ([single]44)
    $g.FillPath($white, $cardPath); $white.Dispose(); $cardPath.Dispose()

    $px = $cardX + $cardPad; $py = $cardY + $cardPad
    $pw = $cardW - $cardPad * 2; $ph = $cardH - $cardPad * 2
    $st = $g.Save()
    $pClip = New-RoundPath ([single]$px) ([single]$py) ([single]$pw) ([single]$ph) ([single]30)
    $g.SetClip($pClip)
    Draw-Cover $g $img0 ([single]$px) ([single]$py) ([single]$pw) ([single]$ph) 0.5 0.40
    $g.Restore($st)

    # caption
    $capY = $cardY + $cardH + 30
    $sfC = New-Object System.Drawing.StringFormat
    $sfC.Alignment = [System.Drawing.StringAlignment]::Center
    $tTitle = New-Object System.Drawing.SolidBrush($textCol)
    $titleStr = "Da chup tam " + $step + "/" + $total
    $g.DrawString($titleStr, $fTitle, $tTitle, (New-Object System.Drawing.RectangleF([single]0, [single]$capY, [single]$W, [single]70)), $sfC)
    $tTitle.Dispose()

    $subStr = "Bam nut X roi chup tam tiep theo"
    if ($step -eq ($total - 1)) { $subStr = "Con 1 tam nua - bam X de chup tam cuoi" }
    $subBrush = New-Object System.Drawing.SolidBrush((BlendColor $textCol ([System.Drawing.Color]::White) 0.22))
    $g.DrawString($subStr, $fSub, $subBrush, (New-Object System.Drawing.RectangleF([single]0, [single]($capY + 70), [single]$W, [single]50)), $sfC)
    $subBrush.Dispose()
    $sfC.Dispose()

    # progress thumbnails
    $thumb = 88; $gap = 20
    $rowW = $total * $thumb + ($total - 1) * $gap
    $tx0 = ($W - $rowW) / 2
    $ty = $H - 148
    for ($i = 0; $i -lt $total; $i++) {
      $tx = [single]($tx0 + $i * ($thumb + $gap)); $tyF = [single]$ty
      if ($i -lt $loaded.Count) {
        $st2 = $g.Save()
        $tp = New-RoundPath $tx $tyF ([single]$thumb) ([single]$thumb) ([single]24)
        $g.SetClip($tp)
        Draw-Cover $g $loaded[$i].img $tx $tyF ([single]$thumb) ([single]$thumb) 0.5 0.40
        $g.Restore($st2)
        $penW = 5; if ($i -eq ($step - 1)) { $penW = 7 }
        $penCol = $accent; if ($i -lt ($step - 1)) { $penCol = BlendColor($accent, $bg, 0.35) }
        $pen = New-Object System.Drawing.Pen($penCol, [single]$penW)
        $tp2 = New-RoundPath $tx $tyF ([single]$thumb) ([single]$thumb) ([single]24)
        $g.DrawPath($pen, $tp2)
        $pen.Dispose(); $tp2.Dispose()
      } else {
        $futFill = New-Object System.Drawing.SolidBrush((WithAlpha ([System.Drawing.Color]::White) 150))
        $futPath = New-RoundPath $tx $tyF ([single]$thumb) ([single]$thumb) ([single]24)
        $g.FillPath($futFill, $futPath); $futFill.Dispose()
        $pen = New-Object System.Drawing.Pen((WithAlpha $accent 170), [single]4)
        $g.DrawPath($pen, $futPath); $pen.Dispose(); $futPath.Dispose()
        $sfN = New-Object System.Drawing.StringFormat
        $sfN.Alignment = [System.Drawing.StringAlignment]::Center
        $sfN.LineAlignment = [System.Drawing.StringAlignment]::Center
        $nb = New-Object System.Drawing.SolidBrush((WithAlpha $accent 210))
        $g.DrawString([string]($i + 1), $fNum, $nb, (New-Object System.Drawing.RectangleF($tx, $tyF, [single]$thumb, [single]$thumb)), $sfN)
        $nb.Dispose(); $sfN.Dispose()
      }
    }
    $noteBrush = New-Object System.Drawing.SolidBrush((WithAlpha $textCol 140))
    $sfF = New-Object System.Drawing.StringFormat
    $sfF.Alignment = [System.Drawing.StringAlignment]::Center
    $g.DrawString("Tam 4 se tu ghep khung Photobooth", $fSmall, $noteBrush, (New-Object System.Drawing.RectangleF([single]0, [single]($ty + $thumb + 8), [single]$W, [single]36)), $sfF)
    $noteBrush.Dispose(); $sfF.Dispose()

    $fBadge.Dispose(); $fTitle.Dispose(); $fSub.Dispose(); $fNum.Dispose(); $fSmall.Dispose()
    $g.Dispose()
    Save-Jpeg $bmp $outFile 92
    $bmp.Dispose()
    Write-Output "OK step $step/$total"
  }
  elseif ($mode -eq "sticker") {
    $img0 = $loaded[0].img
    $ratio = $img0.Height / $img0.Width
    if ($ratio -gt 1.08) { $W = 1080; $H = 1440 } elseif ($ratio -lt 0.92) { $W = 1440; $H = 1080 } else { $W = 1200; $H = 1200 }
    $c = New-Canvas $W $H ([System.Drawing.Color]::White)
    $g = $c.g; $bmp = $c.bmp
    Draw-Cover $g $img0 0 0 $W $H 0.5 0.45
    if ($job.sticker -and (Test-Path ([string]$job.sticker))) {
      $stL = Load-Image ([string]$job.sticker)
      try {
        $sw = [single]($W * 0.40); $sh = $sw
        $sx = [single]($W - $sw - $W * 0.045); $sy = [single]($H - $sh - $W * 0.045)
        # soft shadow behind sticker
        $shB = New-Object System.Drawing.SolidBrush((WithAlpha ([System.Drawing.Color]::Black) 55))
        $g.FillEllipse($shB, [single]($sx + $sw * 0.08), [single]($sy + $sh * 0.82), [single]($sw * 0.84), [single]($sh * 0.20))
        $shB.Dispose()
        $g.DrawImage($stL.img, $sx, $sy, $sw, $sh)
      } finally { $stL.img.Dispose(); $stL.ms.Dispose() }
    }
    $g.Dispose()
    Save-Jpeg $bmp $outFile 92
    $bmp.Dispose()
    Write-Output "OK sticker"
  }
  else {
    $img0 = $loaded[0].img
    $ratio = $img0.Height / $img0.Width
    if ($ratio -gt 1.08) { $W = 1080; $H = 1440 } elseif ($ratio -lt 0.92) { $W = 1440; $H = 1080 } else { $W = 1200; $H = 1200 }
    if ($job.keepDims -eq $true) { $W = $img0.Width; $H = $img0.Height }
    $c = New-Canvas $W $H ([System.Drawing.Color]::White)
    $g = $c.g; $bmp = $c.bmp
    Draw-Cover $g $img0 0 0 $W $H 0.5 0.45
    $g.Dispose()
    Save-Jpeg $bmp $outFile 92
    $bmp.Dispose()
    Write-Output "OK natural"
  }
}
finally {
  foreach ($l in $loaded) { try { $l.img.Dispose(); $l.ms.Dispose() } catch { } }
}
