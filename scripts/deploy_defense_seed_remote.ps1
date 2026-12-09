# Uploads the verified defense-year dump and restores it on the VPS.
# Interactive SSH/SCP password prompts — run from PowerShell in C:\corvex.
param(
  [string]$Server = "deploy@72.61.116.57",
  [string]$DumpGz = "backups/corvex-defense-seeded-for-prod.sql.gz",
  [switch]$SkipUpload
)

$ErrorActionPreference = "Stop"
$remoteScriptLocal = "scripts/remote_restore_defense_seed.sh"
$remoteDump = "/home/deploy/backups/corvex-defense-seeded-for-prod.sql.gz"
$remoteScript = "/home/deploy/backups/remote_restore_defense_seed.sh"

if (-not (Test-Path $DumpGz)) { throw "Missing dump: $DumpGz" }
if (-not (Test-Path $remoteScriptLocal)) { throw "Missing script: $remoteScriptLocal" }

# Force LF line endings for the remote bash script (CRLF breaks `set -o pipefail` on Linux)
$bash = [System.IO.File]::ReadAllText((Resolve-Path $remoteScriptLocal)) -replace "`r`n", "`n" -replace "`r", "`n"
$tmpSh = Join-Path $env:TEMP "remote_restore_defense_seed.sh"
[System.IO.File]::WriteAllText($tmpSh, $bash)

if (-not $SkipUpload) {
  Write-Host "1) Upload dump -> ${Server}:$remoteDump"
  scp $DumpGz "${Server}:$remoteDump"
} else {
  Write-Host "1) Skip upload (dump already on server)"
}

Write-Host "2) Upload restore script -> ${Server}:$remoteScript"
scp $tmpSh "${Server}:$remoteScript"

Write-Host "3) Run remote restore"
# -t gives a real TTY if anything interactive is needed later
ssh -t $Server "chmod +x $remoteScript && bash $remoteScript"

Write-Host "Done. Smoke-test SA/OM/BM logins on the live site."
