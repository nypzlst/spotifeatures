# Сборка установщика для передачи другим людям: dist\SpotiFeatures-<версия>.zip
# Запуск: powershell -ExecutionPolicy Bypass -File tools\build-package.ps1
# Внутри: расширения, исходник и свежесобранный SpotifyQuickAddTray.exe, install/uninstall (.bat + .ps1),
# README, CHANGELOG и УСТАНОВКА.txt. Без тестов, node_modules, config.ini и прочего локального.
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Definition)
Set-Location $root

# Версия: из package.json; если текущий коммит не помечен тегом vX.Y.Z — добавляем короткий хэш
$version = (Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json).version
$label = "v$version"
$git = Get-Command git -ErrorAction SilentlyContinue
if ($git) {
    $tagHere = (& git tag --points-at HEAD) | Where-Object { $_ -eq "v$version" }
    $dirty = (& git status --porcelain --untracked-files=no)
    if (-not $tagHere -or $dirty) {
        $sha = (& git rev-parse --short HEAD).Trim()
        $label = "v$version-dev-$sha" + $(if ($dirty) { "-modified" } else { "" })
    }
}
Write-Host "Сборка SpotiFeatures $label" -ForegroundColor Cyan

# Список расширений — ровно тот, что ставит install.ps1
$installer = Get-Content (Join-Path $root "install.ps1") -Raw -Encoding UTF8
if ($installer -notmatch '(?s)\$allExtensionFiles\s*=\s*@\((.*?)\)') { throw "не найден список расширений в install.ps1" }
$extFiles = [regex]::Matches($Matches[1], '"([^"]+\.js)"') | ForEach-Object { $_.Groups[1].Value }
foreach ($f in $extFiles) { if (-not (Test-Path (Join-Path $root "extension\$f"))) { throw "нет extension\$f" } }

$dist = Join-Path $root "dist"
$name = "SpotiFeatures-$label"
$stage = Join-Path $dist $name
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $stage "extension"), (Join-Path $stage "tray-helper") | Out-Null

# Трей-агент: собираем заново, чтобы .exe точно соответствовал исходнику
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { $csc = "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe" }
if (-not (Test-Path $csc)) { throw "не найден csc.exe (.NET Framework 4)" }
& $csc /nologo /codepage:65001 /optimize+ /target:winexe `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll `
    "/out:$(Join-Path $stage 'SpotifyQuickAddTray.exe')" (Join-Path $root "tray-helper\SpotifyQuickAddTray.cs")
if ($LASTEXITCODE -ne 0) { throw "трей-агент не компилируется" }

foreach ($f in $extFiles) { Copy-Item (Join-Path $root "extension\$f") (Join-Path $stage "extension\$f") }
Copy-Item (Join-Path $root "tray-helper\SpotifyQuickAddTray.cs") (Join-Path $stage "tray-helper\")
foreach ($f in "install.bat", "install.ps1", "uninstall.bat", "uninstall.ps1", "README.md", "CHANGELOG.md", "package.json") {
    Copy-Item (Join-Path $root $f) (Join-Path $stage $f)
}
$readme = Get-Content (Join-Path $root "tools\УСТАНОВКА.txt") -Raw -Encoding UTF8
[System.IO.File]::WriteAllText((Join-Path $stage "УСТАНОВКА.txt"), $readme.Replace("{VERSION}", $label), (New-Object System.Text.UTF8Encoding($true)))

$zip = Join-Path $dist "$name.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
# Записываем zip вручную с путями через «/»: Compress-Archive и даже ZipFile.CreateFromDirectory в Windows
# PowerShell 5.1 пишут «\», и часть архиваторов распаковывает такие файлы плоско («extension\myWave.js»)
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$fs = [System.IO.File]::Open($zip, [System.IO.FileMode]::CreateNew)
$archive = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create, $false, [System.Text.Encoding]::UTF8)
try {
    foreach ($file in Get-ChildItem $stage -Recurse -File) {
        $rel = $name + "/" + $file.FullName.Substring($stage.Length + 1).Replace([string][char]92, "/")
        [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal)
    }
} finally {
    $archive.Dispose()
    $fs.Dispose()
}
Remove-Item $stage -Recurse -Force

$size = [math]::Round((Get-Item $zip).Length / 1KB)
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash
Write-Host "Готово: $zip ($size КБ)" -ForegroundColor Green
Write-Host "SHA256: $hash"
