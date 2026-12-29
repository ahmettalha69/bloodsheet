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

    # Embed multi-size BloodSheet icon into PE resources (RT_ICON + RT_GROUP_ICON ID 1)
    $icoPath = Join-Path $root "desktop\bloodsheet.ico"
    if (Test-Path $icoPath) {
        Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public static class BloodSheetPeIcon {
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr BeginUpdateResourceW(string pFileName, bool bDeleteExistingResources);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, byte[] lpData, uint cbData);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EndUpdateResourceW(IntPtr hUpdate, bool fDiscard);

    public static void Embed(string exePath, string icoPath) {
        byte[] ico = File.ReadAllBytes(icoPath);
        if (ico.Length < 6) throw new InvalidDataException("Invalid .ico file");
        ushort count = BitConverter.ToUInt16(ico, 4);
        if (count == 0 || ico.Length < 6 + count * 16) throw new InvalidDataException("Truncated .ico header");

        IntPtr h = BeginUpdateResourceW(exePath, false);
        if (h == IntPtr.Zero) throw new InvalidOperationException("BeginUpdateResourceW failed: " + Marshal.GetLastWin32Error());

        bool committed = false;
        try {
            byte[] grp = new byte[6 + count * 14];
            Buffer.BlockCopy(ico, 0, grp, 0, 6);
            for (int i = 0; i < count; i++) {
                int srcOff = 6 + i * 16;
                int dstOff = 6 + i * 14;
                Buffer.BlockCopy(ico, srcOff, grp, dstOff, 12);
                ushort iconId = (ushort)(i + 1);
                grp[dstOff + 12] = (byte)(iconId & 0xff);
                grp[dstOff + 13] = (byte)((iconId >> 8) & 0xff);

                uint bytesInRes = BitConverter.ToUInt32(ico, srcOff + 8);
                uint imgOff = BitConverter.ToUInt32(ico, srcOff + 12);
                if ((long)imgOff + bytesInRes > ico.Length) throw new InvalidDataException("Icon entry out of bounds");
                byte[] img = new byte[bytesInRes];
                Buffer.BlockCopy(ico, (int)imgOff, img, 0, (int)bytesInRes);

                if (!UpdateResourceW(h, (IntPtr)3, (IntPtr)iconId, 0, img, bytesInRes)) {
                    throw new InvalidOperationException("UpdateResourceW(RT_ICON) failed: " + Marshal.GetLastWin32Error());
                }
            }
            if (!UpdateResourceW(h, (IntPtr)14, (IntPtr)1, 0, grp, (uint)grp.Length)) {
                throw new InvalidOperationException("UpdateResourceW(RT_GROUP_ICON) failed: " + Marshal.GetLastWin32Error());
            }
            if (!EndUpdateResourceW(h, false)) {
                throw new InvalidOperationException("EndUpdateResourceW failed: " + Marshal.GetLastWin32Error());
            }
            committed = true;
        } finally {
            if (!committed) EndUpdateResourceW(h, true);
        }
    }
}
"@
        [BloodSheetPeIcon]::Embed($exePath, $icoPath)
        Write-Host "[bloodsheet] Embedded desktop/bloodsheet.ico into dist/bloodsheet.exe"
    }

    # Switch PE subsystem from CONSOLE (3) to WINDOWS GUI (2) so no cmd.exe window pops up on launch
    $editbin = Get-Command "editbin.exe" -ErrorAction SilentlyContinue
    if ($editbin) {
        & $editbin.Source /NOLOGO /SUBSYSTEM:WINDOWS $exePath
        if ($LASTEXITCODE -ne 0) {
            throw "editbin /SUBSYSTEM:WINDOWS failed with exit code $LASTEXITCODE"
        }
        Write-Host "[bloodsheet] Switched dist/bloodsheet.exe PE subsystem to WINDOWS (no console window)"
    } else {
        Write-Warning "editbin.exe not found; dist/bloodsheet.exe may open with a console window."
    }

    $exe = Get-Item $exePath -ErrorAction SilentlyContinue
    if ($exe) {
        Write-Host "[bloodsheet] Built native desktop app: dist/bloodsheet.exe ($([math]::Round($exe.Length / 1KB, 1)) KiB)"
    }
}
finally {
    Pop-Location
}
