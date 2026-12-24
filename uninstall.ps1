$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Write-Host "Удаление Spotify Quick Add..." -ForegroundColor Yellow

Get-Process -Name "SpotifyQuickAddTray" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName "SpotifyQuickAddTray" -Confirm:$false -ErrorAction SilentlyContinue

$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
Remove-ItemProperty -Path $runKey -Name "SpotifyQuickAddTray" -ErrorAction SilentlyContinue

$spicetifyExe = (Get-Command spicetify -ErrorAction SilentlyContinue).Source
if (-not $spicetifyExe) {
    $candidate = Join-Path $env:LOCALAPPDATA "spicetify\spicetify.exe"
    if (Test-Path $candidate) { $spicetifyExe = $candidate }
}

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

if ($spicetifyExe) {
    foreach ($extFile in $allExtensionFiles) {
        & $spicetifyExe config extensions "$extFile-"
    }
    & $spicetifyExe apply
}

$userdataDir = Join-Path $env:APPDATA "spicetify"
foreach ($extFile in $allExtensionFiles) {
    Remove-Item -Path (Join-Path $userdataDir "Extensions\$extFile") -Force -ErrorAction SilentlyContinue
}
Remove-Item -Path (Join-Path $userdataDir "QuickAddTray") -Recurse -Force -ErrorAction SilentlyContinue

Write-Host "✅ Spotify Quick Add полностью удалён." -ForegroundColor Green
