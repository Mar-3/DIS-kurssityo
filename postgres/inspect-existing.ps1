param(
  [string]$EmployeesUrl = $env:EMPLOYEES_DATABASE_URL,
  [string]$InventoryUrl = $env:INVENTORY_DATABASE_URL,
  [string]$SalesUrl = $env:SALES_DATABASE_URL
)

$ErrorActionPreference = 'Stop'
$targets = @(
  @{ Name = 'Employees'; Url = $EmployeesUrl },
  @{ Name = 'Inventory'; Url = $InventoryUrl },
  @{ Name = 'Sales'; Url = $SalesUrl }
)

foreach ($target in $targets) {
  if ([string]::IsNullOrWhiteSpace($target.Url)) {
    throw "Set the $($target.Name) database URL through its *_DATABASE_URL environment variable."
  }
}

$psql = Get-Command psql -ErrorAction SilentlyContinue
if (-not $psql) {
  throw 'Install PostgreSQL client tools and ensure psql is on PATH.'
}

$oldPgOptions = $env:PGOPTIONS
try {
  $env:PGOPTIONS = '-c default_transaction_read_only=on'
  foreach ($target in $targets) {
    Write-Output "--- $($target.Name) database inspection (read-only; URL omitted) ---"
    & $psql.Source $target.Url -X -v ON_ERROR_STOP=1 -f (Join-Path $PSScriptRoot 'inspection/catalog-and-data-fingerprints.sql')
    if ($LASTEXITCODE -ne 0) {
      throw "$($target.Name) database inspection failed with exit code $LASTEXITCODE. No schema or data changes were made."
    }
  }
}
finally {
  $env:PGOPTIONS = $oldPgOptions
}
