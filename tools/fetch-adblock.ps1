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
if ([IO.File]::Exists($stamp) -and ([IO.File]::ReadAllText($stamp).Trim() -eq $version)) { "uBlock Origin Lite $version is already in place."; exit 0 }

$url = "https://github.com/uBlockOrigin/uBOL-home/releases/download/$version/uBOLite_$version.edge.zip"
$zip = Join-Path ([IO.Path]::GetTempPath()) "uBOLite_$version.edge.zip"
"Downloading $url"
# Plain .NET throughout: on CI runners Windows PowerShell's own modules
# (Get-FileHash, Expand-Archive) aren't always loadable.
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
(New-Object Net.WebClient).DownloadFile($url, $zip)
$fs = [IO.File]::OpenRead($zip)
try { $got = -join ([Security.Cryptography.SHA256]::Create().ComputeHash($fs) | ForEach-Object { $_.ToString("x2") }) } finally { $fs.Dispose() }
if ($got -ne $sha256) { [IO.File]::Delete($zip); throw "uBlock Origin Lite download has the wrong SHA-256 ($got). Not using it." }

if ([IO.Directory]::Exists($dest)) { [IO.Directory]::Delete($dest, $true) }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($zip, $dest)
[IO.File]::Delete($zip)
[IO.File]::WriteAllText($stamp, $version)
"uBlock Origin Lite $version unpacked to $dest"
