$ErrorActionPreference = "Stop"
$envPath = Join-Path (Split-Path -Parent $PSScriptRoot) ".env"
$sec = Read-Host "Enter Emby Access Token (hidden)" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try {
  $token = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr).Trim()
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}
if ([string]::IsNullOrWhiteSpace($token)) {
  Write-Error "Token cannot be empty."
  exit 1
}
$lines = if (Test-Path $envPath) { Get-Content $envPath } else { @() }
$updated = $false
$out = foreach ($line in $lines) {
  if ($line -match '^EMBY_ACCESS_TOKEN=') {
    $updated = $true
    "EMBY_ACCESS_TOKEN=$token"
  } else {
    $line
  }
}
if (-not $updated) { $out += "EMBY_ACCESS_TOKEN=$token" }
Set-Content -Path $envPath -Value $out -Encoding UTF8
Write-Host "Saved EMBY_ACCESS_TOKEN to .env (gitignored). Token was not printed."
