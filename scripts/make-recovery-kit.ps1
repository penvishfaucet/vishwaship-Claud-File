# Builds a "recovery kit": everything that exists ONLY on this laptop, in one folder.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts/make-recovery-kit.ps1 -Dest "E:\"
# -Dest should be a pen drive / external disk. The kit contains SECRETS: never email it,
# never put it on GitHub, never share it on WhatsApp. See docs/DISASTER-RECOVERY.md.
param([Parameter(Mandatory = $true)][string]$Dest)
$ErrorActionPreference = 'Stop'

$git = "C:\Program Files\Git\cmd\git.exe"
if (-not (Test-Path $git)) { $git = "git" }
$root = Split-Path $PSScriptRoot -Parent
if (-not (Test-Path $Dest)) { throw "Destination not found: $Dest" }

$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$kit = Join-Path $Dest "vishwaship-recovery-kit_$stamp"
$secrets = Join-Path $kit 'secrets'
$code = Join-Path $kit 'code'
New-Item -ItemType Directory -Force $secrets, $code | Out-Null
$report = @()

function Copy-IfPresent([string]$Source, [string]$TargetDir, [string]$Label) {
  if (Test-Path $Source) {
    New-Item -ItemType Directory -Force $TargetDir | Out-Null
    Copy-Item $Source $TargetDir -Force
    $script:report += "OK       $Label"
  } else {
    $script:report += "MISSING  $Label  ($Source)"
  }
}

# 1. Secrets that live only on this laptop
Copy-IfPresent (Join-Path $root '.env.production') $secrets 'APP_ENCRYPTION_KEY file (.env.production)'
Copy-IfPresent (Join-Path $env:USERPROFILE '.vishwaship\upload.jks') (Join-Path $secrets 'android') 'Android upload key (upload.jks)'
Copy-IfPresent (Join-Path $env:USERPROFILE '.vishwaship\upload-keystore.properties') (Join-Path $secrets 'android') 'Android upload key passwords'
Copy-IfPresent (Join-Path $env:USERPROFILE '.ssh\vishwaship_staging') (Join-Path $secrets 'ssh') 'Staging server SSH key (private)'
Copy-IfPresent (Join-Path $env:USERPROFILE '.ssh\vishwaship_staging.pub') (Join-Path $secrets 'ssh') 'Staging server SSH key (public)'

# 2. All code: every branch and every commit, including ones not yet on GitHub
Push-Location $root
try {
  & $git bundle create (Join-Path $code 'vishwaship-all-branches.bundle') --all 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) { $report += 'OK       All branches and commits (git bundle)' } else { $report += 'FAILED   git bundle' }

  # 3. Work that is not committed yet
  & $git diff HEAD --binary "--output=$(Join-Path $code 'uncommitted-changes.patch')"
  $report += 'OK       Uncommitted edits (uncommitted-changes.patch)'

  $new = @(& $git ls-files --others --exclude-standard)
  foreach ($f in $new) {
    $target = Join-Path (Join-Path $code 'new-files') $f
    New-Item -ItemType Directory -Force (Split-Path $target -Parent) | Out-Null
    Copy-Item -LiteralPath (Join-Path $root $f) -Destination $target -Force
  }
  $report += "OK       New files not yet in git ($($new.Count) files)"
  $branch = & $git rev-parse --abbrev-ref HEAD
  $head = & $git rev-parse --short HEAD
} finally { Pop-Location }

# 4. Claude's project notes (they live only on this laptop)
$memDir = Join-Path $env:USERPROFILE ('.claude\projects\' + ($root -replace '[:\\/]', '-') + '\memory')
if (Test-Path $memDir) {
  Copy-Item $memDir (Join-Path $kit 'claude-memory') -Recurse -Force
  $report += 'OK       Claude project notes (claude-memory)'
} else { $report += "MISSING  Claude project notes  ($memDir)" }

# 5. The guide itself
Copy-IfPresent (Join-Path $root 'docs\DISASTER-RECOVERY.md') $kit 'Recovery guide'

$lines = @(
  "Vishwaship recovery kit - made $stamp on $env:COMPUTERNAME",
  "Branch at the time: $branch ($head)",
  "",
  "CONTAINS SECRETS. Keep on a pen drive / external disk in a safe place.",
  "How to use it: open DISASTER-RECOVERY.md (section 6).",
  ""
) + $report
$lines | Set-Content -Path (Join-Path $kit 'KIT-CONTENTS.txt') -Encoding UTF8

$report | ForEach-Object { Write-Output $_ }
Write-Output ""
Write-Output "Recovery kit ready -> $kit"
if ($report -match '^(MISSING|FAILED)') { Write-Output "Some items were not found - see the lines above." }
