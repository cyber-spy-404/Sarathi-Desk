$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$dest = Join-Path $root "backups\sarathidesk-$stamp"
New-Item -ItemType Directory -Force -Path $dest | Out-Null

# Online-safe SQLite backup using Node 24 built-in VACUUM INTO (zero corruption risk while running)
$dbSrc = Join-Path $root 'data\sarathidesk.db'
$dbDst = Join-Path $dest 'sarathidesk.db'
if (Test-Path $dbSrc) {
  node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]); db.exec('VACUUM INTO ' + JSON.stringify(process.argv[2])); db.close();" "$dbSrc" "$dbDst"
}

foreach ($dir in @('uploads', 'screenshots', 'service_files')) {
  $p = Join-Path $root "data\$dir"
  if (Test-Path $p) { Copy-Item -Recurse -Force $p (Join-Path $dest $dir) }
}
Write-Host "Backup complete: $dest (keep .env keys backed up separately in an encrypted vault!)"
