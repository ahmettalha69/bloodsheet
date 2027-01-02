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

    # Clean stale web files from dist/ (preserve desktop .exe, promo .mp4, and surface.wasm when -SkipWasm)
    Get-ChildItem -Path $dist -Force | ForEach-Object {
        if ($SkipWasm -and $_.Name -eq "surface.wasm") { return }
        if ($_.Extension -eq ".exe" -or $_.Extension -eq ".mp4") { return }
        Remove-Item -Force -Recurse $_.FullName
    }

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

    $vendorFiles = @("abi.js", "trap.js", "render.js", "editor.js", "ui.wgsl")
    foreach ($f in $vendorFiles) {
        $src = Join-Path $root "host\vendor\$f"
        if (-not (Test-Path $src)) {
            throw "Missing vendor asset: $src"
        }
        Copy-Item -Force $src (Join-Path $dist $f)
    }

    $hostFiles = @("index.html", "app_host.js", "manifest.webmanifest", "icon.svg")
    foreach ($f in $hostFiles) {
        $src = Join-Path $root "host\$f"
        if (-not (Test-Path $src)) {
            throw "Missing host asset: $src"
        }
        Copy-Item -Force $src (Join-Path $dist $f)
    }

    # Compute deterministic SHA-256 content hash over all precached dist/ assets
    $hashInputs = @("surface.wasm") + $vendorFiles + $hostFiles | Sort-Object
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $ms = New-Object System.IO.MemoryStream
        try {
            $utf8 = New-Object System.Text.UTF8Encoding($false)
            foreach ($name in $hashInputs) {
                $p = Join-Path $dist $name
                if (Test-Path $p) {
                    $nameBytes = $utf8.GetBytes("${name}:")
                    $ms.Write($nameBytes, 0, $nameBytes.Length)
                    $fileBytes = [System.IO.File]::ReadAllBytes($p)
                    $ms.Write($fileBytes, 0, $fileBytes.Length)
                }
            }
            $digest = $sha.ComputeHash($ms.ToArray())
            $buildHash = ([System.BitConverter]::ToString($digest) -replace '-', '').ToLowerInvariant().Substring(0, 12)
        }
        finally {
            $ms.Dispose()
        }
    }
    finally {
        $sha.Dispose()
    }

    # Stamp content-hashed CACHE_NAME into dist/sw.js (UTF-8 without BOM)
    $swSrc = Join-Path $root "host\sw.js"
    $swDst = Join-Path $dist "sw.js"
    $swText = [System.IO.File]::ReadAllText($swSrc, (New-Object System.Text.UTF8Encoding($false)))
    if ($swText -notmatch '__BUILD_HASH__') {
        throw "host/sw.js is missing __BUILD_HASH__ placeholder"
    }
    $swStamped = $swText.Replace('__BUILD_HASH__', $buildHash)
    if ($swStamped -match '__BUILD_HASH__' -or $swStamped -notmatch "CACHE_NAME\s*=\s*'bloodsheet-[0-9a-f]{12}'") {
        throw "Failed to stamp valid CACHE_NAME into dist/sw.js"
    }
    [System.IO.File]::WriteAllText($swDst, $swStamped, (New-Object System.Text.UTF8Encoding($false)))

    $wasmFile = Get-Item (Join-Path $dist "surface.wasm") -ErrorAction SilentlyContinue
    if ($wasmFile) {
        Write-Host "[bloodsheet] Built dist/surface.wasm ($([math]::Round($wasmFile.Length / 1KB, 1)) KiB)"
    }
    Write-Host "[bloodsheet] SW cache version: bloodsheet-$buildHash"
    Write-Host "[bloodsheet] Packaged dist/ successfully."
}
finally {
    Pop-Location
}
