$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Write-Host ""
Write-Host "=====================================================" -ForegroundColor Green
Write-Host "  ⚡ Установка Spotify Quick Add (In-Game Hotkey)    " -ForegroundColor Green
Write-Host "=====================================================" -ForegroundColor Green
Write-Host ""

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$allExtensionFiles = @(
    "sfCore.js",
    "quickAddPlaylist.js",
    "searchDropdown.js",
    "lyricsVisual.js",
    "smartSplitter.js",
    "smartDeduplicator.js",
    "focusDj.js",
    "themeStudio.js",
    "genreExplorer.js",
    "volumeSaver.js",
    "uiTweaks.js",
    "settingsCenter.js",
    "myWave.js",
    "listeningStats.js",
    "autoSkip.js",
    "buttonHub.js"
)
$extSource = Join-Path $scriptDir "extension\quickAddPlaylist.js"
$trayExeSource = Join-Path $scriptDir "SpotifyQuickAddTray.exe"
$trayCsSource = Join-Path $scriptDir "tray-helper\SpotifyQuickAddTray.cs"

if (-not (Test-Path $extSource)) {
    Write-Host "[Ошибка] Не найден файл расширения: $extSource" -ForegroundColor Red
    exit 1
}

# Всегда пересобираем агент из исходника, чтобы не поставить устаревший .exe после изменений в .cs
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) {
    $csc = "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
}
if ((Test-Path $csc) -and (Test-Path $trayCsSource)) {
    Write-Host "[1/4] Компиляция фонового агента SpotifyQuickAddTray.exe..." -ForegroundColor Cyan
    $tmpExe = Join-Path $env:TEMP ("SpotifyQuickAddTray-build-" + [guid]::NewGuid().ToString("N") + ".exe")
    & $csc /nologo /codepage:65001 /optimize+ /target:winexe `
        /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll `
        "/out:$tmpExe" "$trayCsSource"
    if (($LASTEXITCODE -eq 0) -and (Test-Path $tmpExe)) {
        Move-Item -Path $tmpExe -Destination $trayExeSource -Force
    } else {
        Remove-Item -Path $tmpExe -Force -ErrorAction SilentlyContinue
        Write-Host "[Ошибка] Не удалось скомпилировать SpotifyQuickAddTray.cs" -ForegroundColor Red
        exit 1
    }
} elseif (-not (Test-Path $trayExeSource)) {
    Write-Host "[Ошибка] Не найден SpotifyQuickAddTray.exe и нет компилятора .NET для сборки" -ForegroundColor Red
    exit 1
} else {
    Write-Host "[!] Компилятор .NET не найден — используется уже собранный SpotifyQuickAddTray.exe" -ForegroundColor Yellow
}

function Find-SpicetifyExe {
    $cmd = Get-Command spicetify -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }

    $candidates = @(
        (Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe"),
        (Join-Path $env:USERPROFILE "spicetify-cli\spicetify.exe"),
        (Join-Path $env:USERPROFILE ".spicetify\spicetify.exe"),
        (Join-Path $env:APPDATA "spicetify\spicetify.exe")
    )
    foreach ($p in $candidates) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

$spicetifyExe = Find-SpicetifyExe

if (-not $spicetifyExe) {
    Write-Host "[!] Spicetify (менеджер плагинов для Spotify Desktop) ещё не установлен." -ForegroundColor Yellow
    $ans = Read-Host "Установить официальный Spicetify автоматически сейчас? [Y/n]"
    if ([string]::IsNullOrWhiteSpace($ans) -or $ans -match "^[YyДд]") {
        Write-Host "Скачивание и установка Spicetify..." -ForegroundColor Cyan
        Invoke-WebRequest -UseBasicParsing "https://raw.githubusercontent.com/spicetify/cli/main/install.ps1" | Invoke-Expression
        $spicetifyExe = Find-SpicetifyExe
    }
}

if (-not $spicetifyExe) {
    Write-Host "[Ошибка] Spicetify не найден. Установи его командой:" -ForegroundColor Red
    Write-Host "  iwr -useb https://raw.githubusercontent.com/spicetify/cli/main/install.ps1 | iex" -ForegroundColor White
    Write-Host "и запусти install.bat ещё раз." -ForegroundColor Red
    exit 1
}

Write-Host "[1/4] Найден Spicetify: $spicetifyExe" -ForegroundColor Cyan

# Определяем папку userdata Spicetify
$userdataDir = $null
try {
    $rawPath = (& $spicetifyExe path userdata 2>$null | Select-Object -First 1)
    if ($rawPath -and (Test-Path $rawPath.Trim())) {
        $userdataDir = $rawPath.Trim()
    }
} catch {}

if (-not $userdataDir) {
    $userdataDir = Join-Path $env:APPDATA "spicetify"
}

$extensionsDir = Join-Path $userdataDir "Extensions"
New-Item -ItemType Directory -Force -Path $extensionsDir | Out-Null

foreach ($extFile in $allExtensionFiles) {
    $src = Join-Path $scriptDir "extension\$extFile"
    if (Test-Path $src) {
        Copy-Item -Path $src -Destination (Join-Path $extensionsDir $extFile) -Force
    }
}
Write-Host "[2/4] Расширения скопированы в: $extensionsDir" -ForegroundColor Cyan

Write-Host "[3/4] Активация расширений в Spotify..." -ForegroundColor Cyan
foreach ($extFile in $allExtensionFiles) {
    & $spicetifyExe config extensions $extFile
}

$ErrorActionPreference = "Continue"
& $spicetifyExe apply
if ($LASTEXITCODE -ne 0) {
    Write-Host "      Выполняю первичную подготовку Spicetify (backup apply)..." -ForegroundColor Yellow
    & $spicetifyExe backup apply
}
$ErrorActionPreference = "Stop"

# Устанавливаем и запускаем фоновый трей-агент
Write-Host "[4/4] Установка и запуск фонового хоткей-агента..." -ForegroundColor Cyan
Get-Process -Name "SpotifyQuickAddTray" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 300

$trayInstallDir = Join-Path $userdataDir "QuickAddTray"
New-Item -ItemType Directory -Force -Path $trayInstallDir | Out-Null
$installedTrayExe = Join-Path $trayInstallDir "SpotifyQuickAddTray.exe"
Copy-Item -Path $trayExeSource -Destination $installedTrayExe -Force

try {
    $action = New-ScheduledTaskAction -Execute $installedTrayExe -WorkingDirectory $trayInstallDir
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName "SpotifyQuickAddTray" -Action $action -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName "SpotifyQuickAddTray"
} catch {
    Start-Process -FilePath $installedTrayExe
}

Write-Host ""
$autoAns = Read-Host "Добавить фоновый хоткей-агент в автозагрузку Windows? [Y/n]"
if ([string]::IsNullOrWhiteSpace($autoAns) -or $autoAns -match "^[YyДд]") {
    $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
    Set-ItemProperty -Path $runKey -Name "SpotifyQuickAddTray" -Value "`"$installedTrayExe`" --silent"
    Write-Host "✓ Автозагрузка включена (можно в любой момент отключить через иконку в трее)." -ForegroundColor Green
}

Write-Host ""
Write-Host "=====================================================" -ForegroundColor Green
Write-Host "  ✅ Готово! Как пользоваться:                       " -ForegroundColor Green
Write-Host "=====================================================" -ForegroundColor Green
Write-Host "  1. Открой Spotify и нажми ПКМ по нужному плейлисту"
Write-Host "     -> «⚡ Сделать плейлистом для быстрого добавления»"
Write-Host "     (или кликни кнопку ⚡ справа снизу в плеере Spotify)."
Write-Host "  2. В игре (Dota 2 и др.) нажми F7 —"
Write-Host "     текущий трек мгновенно улетит в этот плейлист!"
Write-Host "  3. Сменить клавишу, звук или оверлей можно через"
Write-Host "     иконку молнии ⚡ в системном трее Windows (у часов)."
Write-Host ""
