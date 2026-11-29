# Copies the joint-account app (joint.html and exactly the files it loads)
# into the shared Drive folder, so Inbar runs the same version you do.
#
#   powershell -ExecutionPolicy Bypass -File tools\publish-joint.ps1
#
# Only what joint.html references is copied: never index.html, the mobile
# app or any data file. The app goes into <folder>\app (replaced each time);
# the data file joint-finance.json next to it is never touched.
param(
  [string]$Folder = "G:\My Drive\joint-finance"
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$page = Join-Path $repo "joint.html"
$app = Join-Path $Folder "app"

if (-not (Test-Path $Folder)) { throw "Shared folder not found: $Folder" }

# Every local script and stylesheet joint.html loads.
$html = Get-Content -Raw -Encoding UTF8 $page
$refs = [regex]::Matches($html, '(?:src|href)="([^"#:]+\.(?:js|css))"') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
foreach ($r in $refs) {
  if ($r -match '^\.\.|^/' -or $r -match 'index\.html|\.json$|mobile/') { throw "Refusing to publish $r" }
  if (-not (Test-Path (Join-Path $repo $r))) { throw "joint.html loads a missing file: $r" }
}

# Copy over the files in place, then remove ones the app no longer loads.
# (Deleting and recreating the whole folder races with Google Drive, which
# locks a folder it's still deleting.)
New-Item -ItemType Directory -Force $app | Out-Null
Copy-Item -Force $page (Join-Path $app "joint.html")
foreach ($r in $refs) {
  $dest = Join-Path $app $r
  New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null
  Copy-Item -Force (Join-Path $repo $r) $dest
}
$keep = @("joint.html", "VERSION.txt") + ($refs | ForEach-Object { $_ -replace '/', '\' })
Get-ChildItem -Recurse -File $app | ForEach-Object {
  $rel = $_.FullName.Substring($app.Length + 1)
  if ($keep -notcontains $rel) { Remove-Item -Force -Confirm:$false $_.FullName; Write-Host "Removed old $rel" }
}

# Instructions for Inbar, next to the data file.
Copy-Item (Join-Path $PSScriptRoot "joint-README.txt") (Join-Path $Folder "README.txt")

$commit = (git -C $repo log -1 --format="%h %cs") 2>$null
Set-Content -Encoding UTF8 (Join-Path $app "VERSION.txt") "$commit`r`npublished $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
Write-Host "Published $($refs.Count + 1) files to $app ($commit)"
