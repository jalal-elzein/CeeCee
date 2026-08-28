# Builds jobextractor.zip for AMO submission.
# The ZIP must contain manifest.json at its ROOT — not inside a JobExtractor/ folder.
# Entries are written with forward slashes; PS 5.1's Compress-Archive uses backslashes,
# which breaks path resolution for nested files like icons/icon.svg.

$root = $PSScriptRoot
$out  = Join-Path $root 'jobextractor.zip'

$files = @(
  'manifest.json',
  'models.js',
  'background.js',
  'content.js',
  'popup.html',
  'popup.js',
  'popup.css',
  'options.html',
  'options.js',
  'icons/icon.svg'
)

$missing = $files | Where-Object { -not (Test-Path (Join-Path $root $_)) }
if ($missing) { throw "Missing files: $($missing -join ', ')" }

Add-Type -AssemblyName System.IO.Compression.FileSystem
if (Test-Path $out) { Remove-Item $out -Force }

$zip = [System.IO.Compression.ZipFile]::Open($out, 'Create')
try {
  foreach ($f in $files) {
    $src = Join-Path $root $f
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $src, $f) | Out-Null
  }
} finally {
  $zip.Dispose()
}

Write-Output "Built $out"
