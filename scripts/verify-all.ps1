param(
    [switch]$Release,
    [switch]$NativeWebTests
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    $bloodBin = Join-Path $env:LOCALAPPDATA "Programs\Blood\bin"
    $llvmBin = "C:\Program Files\LLVM\bin"
    $env:Path = "$bloodBin;$llvmBin;$env:Path"

    function Invoke-Step([string]$Label, [scriptblock]$Block) {
        Write-Host "`n=== [verify-all] $Label ===" -ForegroundColor Cyan
        & $Block
        if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
            throw "Step failed ($Label) with exit code $LASTEXITCODE"
        }
    }

    Invoke-Step "blood check" { & blood check }

    Invoke-Step "blood lint (0 findings required)" {
        $lintOut = & blood lint 2>&1
        $lintExit = $LASTEXITCODE
        $lintOut | ForEach-Object { Write-Host $_ }
        if ($lintExit -ne 0) {
            throw "blood lint exited with $lintExit"
        }
        $joined = ($lintOut | Out-String)
        if ($joined -match '(?i)warning:|error:|finding[s]?:\s*[1-9]') {
            throw "blood lint reported warnings or findings"
        }
    }

    Invoke-Step "blood test --engine vm core" { & blood test --engine vm core }
    Invoke-Step "blood test --engine vm io" { & blood test --engine vm io }

    if ($NativeWebTests) {
        Invoke-Step "blood test web (native)" { & blood test web }
    } else {
        Write-Host "`n=== [verify-all] web tests note ===" -ForegroundColor Yellow
        Write-Host "[verify-all] Skipping 'blood test web' (requires native Windows SDK; Wasm UI is verified below via scripts/verify-wasm.mjs). Pass -NativeWebTests to run native web tests."
    }

    Invoke-Step "JS syntax check (host)" {
        & node --check (Join-Path $root "host\app_host.js")
        if ($LASTEXITCODE -ne 0) { throw "host/app_host.js syntax error" }
        & node --check (Join-Path $root "host\sw.js")
        if ($LASTEXITCODE -ne 0) { throw "host/sw.js syntax error" }
    }

    Invoke-Step "scripts/build-web.ps1" {
        if ($Release) {
            & (Join-Path $root "scripts\build-web.ps1") -Release
        } else {
            & (Join-Path $root "scripts\build-web.ps1")
        }
    }

    Invoke-Step "Verify dist/sw.js hash & syntax" {
        $distSw = Join-Path $root "dist\sw.js"
        if (-not (Test-Path $distSw)) { throw "dist/sw.js missing" }
        $swContent = [System.IO.File]::ReadAllText($distSw)
        if ($swContent -match '__BUILD_HASH__') {
            throw "dist/sw.js still contains unreplaced __BUILD_HASH__"
        }
        if ($swContent -notmatch "CACHE_NAME\s*=\s*'bloodsheet-[0-9a-f]{12}'") {
            throw "dist/sw.js CACHE_NAME does not match bloodsheet-<12-hex>"
        }
        & node --check $distSw
        if ($LASTEXITCODE -ne 0) { throw "dist/sw.js syntax error" }
        Write-Host "[verify-all] dist/sw.js hash verified."
    }

    Invoke-Step "node scripts/verify-wasm.mjs" {
        & node (Join-Path $root "scripts\verify-wasm.mjs")
    }

    Write-Host "`n[verify-all] ALL GATES PASSED." -ForegroundColor Green
}
finally {
    Pop-Location
}
