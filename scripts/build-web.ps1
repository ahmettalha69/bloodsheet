param(
    [switch]$Release,
    [switch]$SkipWasm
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
    if (-not $env:BLOOD_WASM_LD -and (Test-Path (Join-Path $llvmBin "wasm-ld.exe"))) {
        $env:BLOOD_WASM_LD = Join-Path $llvmBin "wasm-ld.exe"
    }

    $dist = Join-Path $root "dist"
    New-Item -ItemType Directory -Force -Path $dist | Out-Null

    if (-not $SkipWasm) {
        $buildArgs = @("build", "web", "--cdylib", "--target", "wasm32-unknown-unknown", "-o", (Join-Path $dist "surface.wasm"))
        if ($Release) {
            $buildArgs += "--release"
        }
        Write-Host "[bloodsheet] Running: blood $($buildArgs -join ' ')"
        & blood @buildArgs
        if ($LASTEXITCODE -ne 0) {
            throw "blood build failed with exit code $LASTEXITCODE"
        }
    }

    foreach ($f in @("abi.js", "trap.js", "window.js", "render.js", "editor.js", "ui.wgsl")) {
        $src = Join-Path $root "host\vendor\$f"
        if (Test-Path $src) {
            Copy-Item -Force $src (Join-Path $dist $f)
        }
    }

    foreach ($f in @("index.html", "app_host.js", "manifest.webmanifest", "sw.js", "icon.svg")) {
        $src = Join-Path $root "host\$f"
        if (Test-Path $src) {
            Copy-Item -Force $src (Join-Path $dist $f)
        }
    }

    $wasmFile = Get-Item (Join-Path $dist "surface.wasm") -ErrorAction SilentlyContinue
    if ($wasmFile) {
        Write-Host "[bloodsheet] Built dist/surface.wasm ($([math]::Round($wasmFile.Length / 1KB, 1)) KiB)"
    }
    Write-Host "[bloodsheet] Packaged dist/ successfully."
}
finally {
    Pop-Location
}
