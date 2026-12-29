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
    if (-not $env:CC -and $env:BLOOD_CC) {
        $env:CC = $env:BLOOD_CC
    }

    # Auto-detect Visual Studio MSVC + Windows 10/11 SDK INCLUDE/LIB so clang links D3D12/DirectWrite/Win32 cleanly
    $msvcRoot = $null
    foreach ($vsBase in @(
        "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC",
        "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Tools\MSVC",
        "C:\Program Files\Microsoft Visual Studio\2022\Professional\VC\Tools\MSVC",
        "C:\Program Files\Microsoft Visual Studio\2022\Enterprise\VC\Tools\MSVC"
    )) {
        if (Test-Path $vsBase) {
            $latest = Get-ChildItem $vsBase -Directory | Sort-Object Name -Descending | Select-Object -First 1
            if ($latest) { $msvcRoot = $latest.FullName; break }
        }
    }

    $sdkIncBase = "C:\Program Files (x86)\Windows Kits\10\Include"
    $sdkLibBase = "C:\Program Files (x86)\Windows Kits\10\Lib"
    $sdkVer = $null
    if (Test-Path $sdkIncBase) {
        $latestSdk = Get-ChildItem $sdkIncBase -Directory | Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } | Sort-Object Name -Descending | Select-Object -First 1
        if ($latestSdk) { $sdkVer = $latestSdk.Name }
    }

    if ($msvcRoot -and $sdkVer) {
        $msvcBin = Join-Path $msvcRoot "bin\Hostx64\x64"
        if (Test-Path $msvcBin) { $env:Path = "$msvcBin;$env:Path" }
        $incParts = @(
            (Join-Path $msvcRoot "include"),
            (Join-Path $sdkIncBase "$sdkVer\ucrt"),
            (Join-Path $sdkIncBase "$sdkVer\um"),
            (Join-Path $sdkIncBase "$sdkVer\shared"),
            (Join-Path $sdkIncBase "$sdkVer\winrt")
        ) | Where-Object { Test-Path $_ }
        $libParts = @(
            (Join-Path $msvcRoot "lib\x64"),
            (Join-Path $sdkLibBase "$sdkVer\ucrt\x64"),
            (Join-Path $sdkLibBase "$sdkVer\um\x64")
        ) | Where-Object { Test-Path $_ }
        if ($incParts.Count -gt 0) {
            $env:INCLUDE = ($incParts -join ';') + ($(if ($env:INCLUDE) { ";$env:INCLUDE" } else { "" }))
        }
        if ($libParts.Count -gt 0) {
            $env:LIB = ($libParts -join ';') + ($(if ($env:LIB) { ";$env:LIB" } else { "" }))
        }
    } else {
        Write-Warning "Visual Studio C++ Build Tools or Windows 10/11 SDK not found. Install Desktop C++ / Windows SDK workload to link dist/bloodsheet.exe."
    }

    $dist = Join-Path $root "dist"
    New-Item -ItemType Directory -Force -Path $dist | Out-Null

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
