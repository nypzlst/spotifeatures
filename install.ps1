# Использование:
#   install.bat                         — установить текущую версию из этой папки
#   install.ps1 -Version v1.4.1         — откатиться/перейти на версию по git-тегу (список: git tag)
#   install.ps1 -Silent [-LogPath f]    — без вопросов (так ставит обновления трей-агент); лог в файл
param([string]$Version = "", [switch]$Silent, [string]$LogPath = "")

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
if ($LogPath) { try { Start-Transcript -Path $LogPath -Force | Out-Null } catch {} }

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
    "waveBrain.js",
    "myWaveUi.js",
    "myWave.js",
    "listeningStats.js",
    "autoSkip.js",
    "buttonHub.js",
    "ytmInbox.js",
    "roflsSupport.js"
)
# --- Установка конкретной версии по git-тегу (откат) ---
if ($Version) {
    $tag = if ($Version -like "v*") { $Version } else { "v$Version" }
    $git = Get-Command git -ErrorAction SilentlyContinue
    if (-not $git) { Write-Host "[Ошибка] Для -Version нужен git" -ForegroundColor Red; exit 1 }
    & git -C $scriptDir rev-parse -q --verify "refs/tags/$tag" *> $null
    if ($LASTEXITCODE -ne 0) { & git -C $scriptDir fetch --tags --quiet 2>$null; & git -C $scriptDir rev-parse -q --verify "refs/tags/$tag" *> $null }
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[Ошибка] Нет версии $tag. Доступные:" -ForegroundColor Red
        & git -C $scriptDir tag --list "v*" --sort=-v:refname
        exit 1
    }
    $tmpRoot = Join-Path $env:TEMP ("spotifeatures-" + $tag + "-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
    $zip = "$tmpRoot.zip"
    & git -C $scriptDir archive --format=zip -o $zip $tag
    if ($LASTEXITCODE -ne 0) { Write-Host "[Ошибка] git archive $tag не удался" -ForegroundColor Red; exit 1 }
    Expand-Archive -Path $zip -DestinationPath $tmpRoot -Force
    Remove-Item $zip -Force -ErrorAction SilentlyContinue

    # Расширения, которых в той версии ещё не было, выключаем — иначе они останутся включены поверх старых файлов
    $oldInstaller = Get-Content (Join-Path $tmpRoot "install.ps1") -Raw -Encoding UTF8
    $oldList = @()
    if ($oldInstaller -match '(?s)\$allExtensionFiles\s*=\s*@\((.*?)\)') { $oldList = [regex]::Matches($Matches[1], '"([^"]+\.js)"') | ForEach-Object { $_.Groups[1].Value } }
    $extra = $allExtensionFiles | Where-Object { $oldList -notcontains $_ }
    if ($extra) {
        $sp = (Get-Command spicetify -ErrorAction SilentlyContinue).Source
        if (-not $sp) { $sp = Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe" }
        foreach ($f in $extra) {
            Write-Host "  - выключаю $f (в $tag его нет)" -ForegroundColor Yellow
            if (Test-Path $sp) { & $sp config extensions "$f-" | Out-Null }
            Remove-Item (Join-Path $env:APPDATA "spicetify\Extensions\$f") -Force -ErrorAction SilentlyContinue
        }
    }

    Write-Host "Устанавливаю SpotiFeatures $tag из $tmpRoot" -ForegroundColor Cyan
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $tmpRoot "install.ps1")
    exit $LASTEXITCODE
}

$pkgJson = Join-Path $scriptDir "package.json"
if (Test-Path $pkgJson) {
    try { Write-Host ("  Версия: " + (Get-Content $pkgJson -Raw | ConvertFrom-Json).version) -ForegroundColor DarkGray } catch {}
}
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
    if ($Silent) { Write-Host "[Ошибка] Тихая установка без Spicetify невозможна — запусти install.bat" -ForegroundColor Red; exit 1 }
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

# Установленная версия — по ней трей-агент проверяет обновления (пишем ДО запуска нового агента)
try {
    $pkgVersion = (Get-Content (Join-Path $scriptDir "package.json") -Raw -Encoding UTF8 | ConvertFrom-Json).version
    if ($pkgVersion) { [System.IO.File]::WriteAllText((Join-Path $trayInstallDir "version.txt"), $pkgVersion) }
} catch {}

try {
    $action = New-ScheduledTaskAction -Execute $installedTrayExe -WorkingDirectory $trayInstallDir
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -Priority 5
    Register-ScheduledTask -TaskName "SpotifyQuickAddTray" -Action $action -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskName "SpotifyQuickAddTray"
} catch {
    Start-Process -FilePath $installedTrayExe
}

Write-Host ""
if ($Silent) {
    # обновление: выбор автозагрузки, сделанный при первой установке, не трогаем
    Write-Host "✓ SpotiFeatures обновлён" -ForegroundColor Green
    if ($LogPath) { try { Stop-Transcript | Out-Null } catch {} }
    exit 0
}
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
