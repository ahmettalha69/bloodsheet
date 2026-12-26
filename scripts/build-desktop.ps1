param(
    [switch]$Release
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    $bloodBin = Join-Path $env:LOCALAPPDATA "Programs\Blood\bin"
    $llvmBin = "C:\Program Files\LLVM\bin"
    $env:Path = "$bloodBin;$llvmBin;$env:Path"
    if (-not $env:BLOOD_CC -and (Test-Path (Join-Path $llvmBin "clang.exe"))) {
        $env:BLOOD_CC = Join-Path $llvmBin "clang.exe"
    }

    $dist = Join-Path $root "dist"
    New-Item -ItemType Directory -Force -Path $dist | Out-Null

    $hasWinSdk = Test-Path "C:\Program Files (x86)\Windows Kits\10\Include"
    if (-not $hasWinSdk) {
        Write-Warning "Windows 10/11 SDK headers (d3d12.h, windows.h) were not found under 'C:\Program Files (x86)\Windows Kits\10\Include'. Install Visual Studio Build Tools with the Desktop C++ / Windows SDK workload to link dist/bloodsheet.exe."
    }

    $exePath = Join-Path $dist "bloodsheet.exe"
    $buildArgs = @("build", "desktop", "-o", $exePath)
    if ($Release) {
        $buildArgs += "--release"
    }
    Write-Host "[bloodsheet] Running: blood $($buildArgs -join ' ')"
    & blood @buildArgs
    if ($LASTEXITCODE -ne 0) {
        throw "blood build desktop failed with exit code $LASTEXITCODE"
    }
    $exe = Get-Item $exePath -ErrorAction SilentlyContinue
    if ($exe) {
        Write-Host "[bloodsheet] Built native desktop app: dist/bloodsheet.exe ($([math]::Round($exe.Length / 1KB, 1)) KiB)"
    }
}
finally {
    Pop-Location
}
