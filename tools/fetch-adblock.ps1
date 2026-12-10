# Downloads the browser widget's ad blocker, uBlock Origin Lite (GPL-3.0,
# https://github.com/uBlockOrigin/uBOL-home), into src-tauri/extensions/,
# where the app bundles it. The version and SHA-256 are pinned here: to
# update, change both (the hash of the release's .edge.zip).
#   npm run adblock
$ErrorActionPreference = "Stop"
$version = "2026.1127.1828"
$sha256 = "cd4330bfd4253a40bc7519384e00da16815e1a24c0323fd18b6d1feaa7adc26b"

$root = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $root "src-tauri\extensions\ublock-lite"
$stamp = Join-Path $dest ".version"
if ((Test-Path $stamp) -and ((Get-Content $stamp -Raw).Trim() -eq $version)) { "uBlock Origin Lite $version is already in place."; exit 0 }

$url = "https://github.com/uBlockOrigin/uBOL-home/releases/download/$version/uBOLite_$version.edge.zip"
$zip = Join-Path ([IO.Path]::GetTempPath()) "uBOLite_$version.edge.zip"
"Downloading $url"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
$got = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
if ($got -ne $sha256) { Remove-Item $zip; throw "uBlock Origin Lite download has the wrong SHA-256 ($got). Not using it." }

if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
Expand-Archive -Path $zip -DestinationPath $dest
Remove-Item $zip
Set-Content -Path $stamp -Value $version -NoNewline
"uBlock Origin Lite $version unpacked to $dest"
