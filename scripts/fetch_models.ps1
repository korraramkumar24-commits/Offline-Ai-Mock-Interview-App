$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'fetch_models.mjs') @args
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}
