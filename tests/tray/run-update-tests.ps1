# Тесты обновлятора трей-агента: собирает SpotifyQuickAddTray.cs + UpdateCheckerTests.cs в консольный exe и запускает.
#   powershell -File tests\tray\run-update-tests.ps1           — офлайн
#   powershell -File tests\tray\run-update-tests.ps1 -Online   — плюс настоящий релиз с GitHub
param([switch]$Online)
$ErrorActionPreference = "Stop"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { $csc = "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe" }
$out = Join-Path ([System.IO.Path]::GetTempPath()) ("sf-update-tests-" + [guid]::NewGuid().ToString("N") + ".exe")

& $csc /nologo /codepage:65001 /target:exe /main:SpotifyQuickAdd.UpdateCheckerTests `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll `
    /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll `
    "/out:$out" (Join-Path $root "tray-helper\SpotifyQuickAddTray.cs") (Join-Path $PSScriptRoot "UpdateCheckerTests.cs")
if ($LASTEXITCODE -ne 0) { throw "тесты обновлятора не компилируются" }

try {
    if ($Online) { & $out --online } else { & $out }
    $code = $LASTEXITCODE
} finally {
    Remove-Item $out -Force -ErrorAction SilentlyContinue
}
exit $code
