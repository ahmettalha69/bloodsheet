param(
    [string]$ExePath = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not $ExePath) {
    $ExePath = Join-Path $root "dist\bloodsheet.exe"
}
if (-not (Test-Path $ExePath)) {
    throw "Desktop binary not found: $ExePath (run scripts/build-desktop.ps1 first)"
}

# 1. Verify PE Subsystem == WINDOWS_GUI (2) and embedded icon extraction
$bytes = [System.IO.File]::ReadAllBytes($ExePath)
$peOff = [BitConverter]::ToInt32($bytes, 0x3c)
$subsys = [BitConverter]::ToUInt16($bytes, $peOff + 24 + 68)
if ($subsys -ne 2) {
    throw "Expected PE Subsystem=2 (WINDOWS_GUI), got $subsys"
}
Add-Type -AssemblyName System.Drawing
$assocIcon = [System.Drawing.Icon]::ExtractAssociatedIcon($ExePath)
if (-not $assocIcon -or $assocIcon.Handle -eq [IntPtr]::Zero) {
    throw "Failed to extract embedded icon from $ExePath"
}
$iconSize = "$($assocIcon.Width)x$($assocIcon.Height)"
$assocIcon.Dispose()
Write-Host "[test-desktop] PE Subsystem=2 (WINDOWS_GUI), embedded icon=$iconSize OK"

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class BsDesktopTestWin32 {
    [DllImport("user32.dll")]
    public static extern IntPtr SendMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    public static void FocusWindow(IntPtr hWnd) {
        IntPtr fg = GetForegroundWindow();
        uint curTid = GetCurrentThreadId();
        uint dummy;
        uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
        uint targetTid = GetWindowThreadProcessId(hWnd, out dummy);
        if (fgTid != 0 && fgTid != curTid) AttachThreadInput(curTid, fgTid, true);
        if (targetTid != 0 && targetTid != curTid) AttachThreadInput(curTid, targetTid, true);
        ShowWindow(hWnd, 9);
        BringWindowToTop(hWnd);
        SetForegroundWindow(hWnd);
        if (targetTid != 0 && targetTid != curTid) AttachThreadInput(curTid, targetTid, false);
        if (fgTid != 0 && fgTid != curTid) AttachThreadInput(curTid, fgTid, false);
    }

    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    public static IntPtr MakeLParam(int x, int y) {
        return (IntPtr)((y << 16) | (x & 0xffff));
    }
}
"@

$tmpCsv = Join-Path ([System.IO.Path]::GetTempPath()) "bloodsheet_desktop_smoke.csv"
[System.IO.File]::WriteAllText($tmpCsv, "Urun,Fiyat`r`nElma,42`r`nArmut,99`r`n", (New-Object System.Text.UTF8Encoding($false)))

$origClip = $null
try { $origClip = Get-Clipboard -Raw -ErrorAction SilentlyContinue } catch {}

$proc = $null
try {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $ExePath
    $psi.Arguments = "`"$tmpCsv`""
    $psi.WorkingDirectory = $root
    $psi.UseShellExecute = $false
    $proc = [System.Diagnostics.Process]::Start($psi)

    # Wait up to 8s for main HWND
    $hwnd = [IntPtr]::Zero
    for ($i = 0; $i -lt 80; $i++) {
        Start-Sleep -Milliseconds 100
        $proc.Refresh()
        if ($proc.HasExited) {
            throw "bloodsheet.exe exited prematurely with code $($proc.ExitCode)"
        }
        if ($proc.MainWindowHandle -ne [IntPtr]::Zero) {
            $hwnd = $proc.MainWindowHandle
            break
        }
    }
    if ($hwnd -eq [IntPtr]::Zero) {
        throw "Timed out waiting for BloodSheet main window handle"
    }
    Start-Sleep -Milliseconds 500

    # 2. Check live window icons (WM_GETICON ICON_BIG=1, ICON_SMALL=0)
    $WM_GETICON = 0x007F
    $hBig = [BsDesktopTestWin32]::SendMessageW($hwnd, $WM_GETICON, [IntPtr]1, [IntPtr]::Zero)
    $hSmall = [BsDesktopTestWin32]::SendMessageW($hwnd, $WM_GETICON, [IntPtr]0, [IntPtr]::Zero)
    if ($hBig -eq [IntPtr]::Zero -and $hSmall -eq [IntPtr]::Zero) {
        throw "Live window has no icon set (WM_GETICON big=0 small=0)"
    }
    Write-Host "[test-desktop] Live window title='$($proc.MainWindowTitle)', icons big=$hBig small=$hSmall OK"

    # 3. Verify Right-Click (WM_RBUTTONDOWN + WM_RBUTTONUP) at cell A1/B2 area does not crash and wakes UI
    $WM_LBUTTONDOWN = 0x0201
    $WM_LBUTTONUP = 0x0202
    $WM_RBUTTONDOWN = 0x0204
    $WM_RBUTTONUP = 0x0205
    $WM_KEYDOWN = 0x0100
    $WM_KEYUP = 0x0101
    $WM_CLOSE = 0x0010

    # Left click cell A1 (approx x=90, y=155 in logical px -> check client rect)
    $lpCellA1 = [BsDesktopTestWin32]::MakeLParam(90, 155)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONDOWN, [IntPtr]1, $lpCellA1)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONUP, [IntPtr]::Zero, $lpCellA1)
    Start-Sleep -Milliseconds 250

    # Right click cell B2 (approx x=200, y=180) -> triggers subclassed WM_RBUTTONDOWN -> context menu
    $lpCellB2 = [BsDesktopTestWin32]::MakeLParam(200, 180)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_RBUTTONDOWN, [IntPtr]2, $lpCellB2)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_RBUTTONUP, [IntPtr]::Zero, $lpCellB2)
    Start-Sleep -Milliseconds 300

    # Dismiss context menu with Escape
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_KEYDOWN, [IntPtr]0x1B, [IntPtr]::Zero)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_KEYUP, [IntPtr]0x1B, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 200

    # 4. Verify live Ctrl+C writes active cell A1 ("Urun") from CLI argv[1] CSV to Windows clipboard
    Set-Clipboard -Value "__BS_SENTINEL_EMPTY__"
    [BsDesktopTestWin32]::FocusWindow($hwnd)
    Start-Sleep -Milliseconds 200
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONDOWN, [IntPtr]1, $lpCellA1)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONUP, [IntPtr]::Zero, $lpCellA1)
    Start-Sleep -Milliseconds 200

    $VK_CONTROL = 0x11
    $VK_C = 0x43
    $VK_V = 0x56
    $VK_RIGHT = 0x27
    $KEYEVENTF_KEYUP = 0x0002

    function Send-CtrlKey([byte]$vk) {
        [BsDesktopTestWin32]::keybd_event($VK_CONTROL, 0, 0, [UIntPtr]::Zero)
        [BsDesktopTestWin32]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 40
        [BsDesktopTestWin32]::keybd_event($vk, 0, $KEYEVENTF_KEYUP, [UIntPtr]::Zero)
        [BsDesktopTestWin32]::keybd_event($VK_CONTROL, 0, $KEYEVENTF_KEYUP, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 260
    }

    Send-CtrlKey $VK_C
    $clipVal = Get-Clipboard -Raw -ErrorAction SilentlyContinue
    if (-not $clipVal -or $clipVal.Trim() -ne "Urun") {
        throw "Ctrl+C on A1 expected 'Urun', got: '$clipVal'"
    }
    Write-Host "[test-desktop] Ctrl+C clipboard verified: '$($clipVal.Trim())'"

    # 5. Move right to B1, set clipboard to Turkish text, Ctrl+V paste, then Ctrl+C readback
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_KEYDOWN, [IntPtr]$VK_RIGHT, [IntPtr]::Zero)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_KEYUP, [IntPtr]$VK_RIGHT, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 150
    Set-Clipboard -Value "Istanbul_42"
    Start-Sleep -Milliseconds 100
    Send-CtrlKey $VK_V
    Set-Clipboard -Value "__BS_SENTINEL_AFTER_PASTE__"
    Start-Sleep -Milliseconds 100
    Send-CtrlKey $VK_C
    $pastedBack = Get-Clipboard -Raw -ErrorAction SilentlyContinue
    if (-not $pastedBack -or $pastedBack.Trim() -ne "Istanbul_42") {
        throw "Ctrl+V paste roundtrip on B1 expected 'Istanbul_42', got: '$pastedBack'"
    }
    Write-Host "[test-desktop] Ctrl+V paste verified on B1: '$($pastedBack.Trim())'"

    # 6. Verify Mouse Drag-Select (A1 -> B2) + Multi-Cell Rectangle Ctrl+C & Ctrl+V!
    $WM_MOUSEMOVE = 0x0200
    $lpCellB2Drag = [BsDesktopTestWin32]::MakeLParam(200, 180)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONDOWN, [IntPtr]1, $lpCellA1)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_MOUSEMOVE, [IntPtr]1, [BsDesktopTestWin32]::MakeLParam(150, 168))
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_MOUSEMOVE, [IntPtr]1, $lpCellB2Drag)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONUP, [IntPtr]::Zero, $lpCellB2Drag)
    Start-Sleep -Milliseconds 200

    Set-Clipboard -Value "__BS_SENTINEL_DRAG__"
    Start-Sleep -Milliseconds 80
    Send-CtrlKey $VK_C
    $dragClip = Get-Clipboard -Raw -ErrorAction SilentlyContinue
    if (-not $dragClip -or -not ($dragClip -match "Urun\tIstanbul_42" -and $dragClip -match "Elma\t42")) {
        throw "Mouse drag-select A1:B2 expected 2x2 TSV ('Urun\tIstanbul_42' + 'Elma\t42'), got: '$dragClip'"
    }
    Write-Host "[test-desktop] Mouse drag-select A1:B2 multi-cell copy verified OK"

    # 7. Verify Mouse Drag Column Resize (drag A|B right border at x=161,y=125 -> x=251,y=125)
    # Before resize: x=200,y=155 is column B ("Istanbul_42"). After widening col A by +90px, x=200,y=155 MUST be column A ("Urun")!
    $lpResStart = [BsDesktopTestWin32]::MakeLParam(161, 125)
    $lpResMid = [BsDesktopTestWin32]::MakeLParam(206, 125)
    $lpResEnd = [BsDesktopTestWin32]::MakeLParam(251, 125)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONDOWN, [IntPtr]1, $lpResStart)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_MOUSEMOVE, [IntPtr]1, $lpResMid)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_MOUSEMOVE, [IntPtr]1, $lpResEnd)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONUP, [IntPtr]::Zero, $lpResEnd)
    Start-Sleep -Milliseconds 200

    $lpFormerB1 = [BsDesktopTestWin32]::MakeLParam(200, 155)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONDOWN, [IntPtr]1, $lpFormerB1)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONUP, [IntPtr]::Zero, $lpFormerB1)
    Start-Sleep -Milliseconds 200
    Set-Clipboard -Value "__BS_SENTINEL_RESIZE__"
    Start-Sleep -Milliseconds 80
    Send-CtrlKey $VK_C
    $resClip = Get-Clipboard -Raw -ErrorAction SilentlyContinue
    if (-not $resClip -or $resClip.Trim() -ne "Urun") {
        throw "Mouse column resize failed: clicking x=200 after widening col A expected 'Urun', got: '$resClip'"
    }
    Write-Host "[test-desktop] Mouse drag column resize (col A +90px) verified OK"

    # 8. Verify Right-Click (WM_RBUTTONDOWN) on A2 actually reaches open_context_menu_at & selects A2 ("Elma")
    $lpCellA2 = [BsDesktopTestWin32]::MakeLParam(90, 180)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_RBUTTONDOWN, [IntPtr]2, $lpCellA2)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_RBUTTONUP, [IntPtr]::Zero, $lpCellA2)
    Start-Sleep -Milliseconds 300
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_KEYDOWN, [IntPtr]0x1B, [IntPtr]::Zero)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_KEYUP, [IntPtr]0x1B, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 150
    Set-Clipboard -Value "__BS_SENTINEL_RCLICK__"
    Start-Sleep -Milliseconds 80
    Send-CtrlKey $VK_C
    $rclickCell = Get-Clipboard -Raw -ErrorAction SilentlyContinue
    if (-not $rclickCell -or $rclickCell.Trim() -ne "Elma") {
        throw "Right-click on A2 expected active cell 'Elma', got: '$rclickCell'"
    }
    Write-Host "[test-desktop] Right-click (WM_RBUTTONDOWN) verified on A2: '$($rclickCell.Trim())'"

    # 9. Verify Mouse Drag Substring Selection (blue highlight) + partial Ctrl+C in Formula Bar (B1 = "Istanbul_42")
    # Col A was widened by +90px (~202px total + 52px row header = ~254px), so B1 is around x=290, y=155.
    $lpCellB1After = [BsDesktopTestWin32]::MakeLParam(290, 155)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONDOWN, [IntPtr]1, $lpCellB1After)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONUP, [IntPtr]::Zero, $lpCellB1After)
    Start-Sleep -Milliseconds 200

    # Drag across the first ~6 chars ("Istanb") or tail ("_42") in formula bar (y=94, text starts ~x=144)
    $lpFbStart = [BsDesktopTestWin32]::MakeLParam(144, 94)
    $lpFbMid = [BsDesktopTestWin32]::MakeLParam(174, 94)
    $lpFbEnd = [BsDesktopTestWin32]::MakeLParam(205, 94)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONDOWN, [IntPtr]1, $lpFbStart)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_MOUSEMOVE, [IntPtr]1, $lpFbMid)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_MOUSEMOVE, [IntPtr]1, $lpFbEnd)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONUP, [IntPtr]::Zero, $lpFbEnd)
    Start-Sleep -Milliseconds 200

    Set-Clipboard -Value "__BS_SENTINEL_SUBSTR_FB__"
    Start-Sleep -Milliseconds 80
    Send-CtrlKey $VK_C
    $subFb = Get-Clipboard -Raw -ErrorAction SilentlyContinue
    if (-not $subFb -or $subFb.Length -lt 3 -or $subFb -eq "Istanbul_42" -or -not ("Istanbul_42".Contains($subFb))) {
        throw "Formula-bar mouse drag substring copy expected a partial substring of 'Istanbul_42', got: '$subFb'"
    }
    Write-Host "[test-desktop] Formula-bar mouse drag substring copy verified: '$subFb' (from 'Istanbul_42')"

    # 10. Verify Mouse Drag Substring Selection + partial Ctrl+C inside In-Cell Editor (F2 on B1 = "Istanbul_42")
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_KEYDOWN, [IntPtr]0x1B, [IntPtr]::Zero)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_KEYUP, [IntPtr]0x1B, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 150
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_KEYDOWN, [IntPtr]0x71, [IntPtr]::Zero) # F2
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_KEYUP, [IntPtr]0x71, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 200

    # B1 in-cell editor starts around x=254, text starts ~x=259, y=151; drag ~44px across prefix
    $lpIcStart = [BsDesktopTestWin32]::MakeLParam(259, 151)
    $lpIcMid = [BsDesktopTestWin32]::MakeLParam(281, 151)
    $lpIcEnd = [BsDesktopTestWin32]::MakeLParam(303, 151)
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONDOWN, [IntPtr]1, $lpIcStart)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_MOUSEMOVE, [IntPtr]1, $lpIcMid)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_MOUSEMOVE, [IntPtr]1, $lpIcEnd)
    Start-Sleep -Milliseconds 60
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_LBUTTONUP, [IntPtr]::Zero, $lpIcEnd)
    Start-Sleep -Milliseconds 200

    Set-Clipboard -Value "__BS_SENTINEL_SUBSTR_IC__"
    Start-Sleep -Milliseconds 80
    Send-CtrlKey $VK_C
    $subIc = Get-Clipboard -Raw -ErrorAction SilentlyContinue
    if (-not $subIc -or $subIc.Length -lt 3 -or $subIc -eq "Istanbul_42" -or -not ("Istanbul_42".Contains($subIc))) {
        throw "In-cell editor mouse drag substring copy expected a partial substring of 'Istanbul_42', got: '$subIc'"
    }
    Write-Host "[test-desktop] In-cell editor mouse drag substring copy verified: '$subIc' (from 'Istanbul_42')"

    # 11. Cleanly close window via WM_CLOSE
    [void][BsDesktopTestWin32]::PostMessageW($hwnd, $WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero)
    if (-not $proc.WaitForExit(5000)) {
        throw "bloodsheet.exe did not exit cleanly after WM_CLOSE"
    }
    if ($proc.ExitCode -ne 0) {
        throw "bloodsheet.exe exited with non-zero code: $($proc.ExitCode)"
    }
    Write-Host "[test-desktop] DESKTOP_SMOKE_PASS (window, icon, drag-select 2x2, col-resize, right-click, substring-select, Ctrl+C, Ctrl+V, clean exit)" -ForegroundColor Green
}
finally {
    if ($proc -and -not $proc.HasExited) {
        try { $proc.Kill() } catch {}
    }
    if ($null -ne $origClip) {
        try { Set-Clipboard -Value $origClip } catch {}
    }
    Remove-Item -Force -ErrorAction SilentlyContinue $tmpCsv
}
