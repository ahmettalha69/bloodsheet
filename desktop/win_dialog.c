#include <stdint.h>
#include <string.h>
#include <windows.h>
#include <commdlg.h>
#include <shellapi.h>

static HWND g_bs_main_hwnd = NULL;

static uint64_t wide_to_utf8_buf(const wchar_t *src, uint8_t *out, uint64_t cap) {
    if (!src || !out || cap == 0) return 0;
    int needed = WideCharToMultiByte(CP_UTF8, 0, src, -1, NULL, 0, NULL, NULL);
    if (needed <= 1) return 0;
    uint64_t len = (uint64_t)(needed - 1);
    if (len > cap) return 0;
    int written = WideCharToMultiByte(CP_UTF8, 0, src, -1, (char *)out, (int)cap + 1, NULL, NULL);
    if (written <= 1) {
        // Fallback without trailing NUL if cap == len
        written = WideCharToMultiByte(CP_UTF8, 0, src, (int)wcslen(src), (char *)out, (int)cap, NULL, NULL);
        return written > 0 ? (uint64_t)written : 0;
    }
    return (uint64_t)(written - 1);
}

static void utf8_to_wide_buf(const uint8_t *src, uint64_t len, wchar_t *dst, int dst_cap) {
    if (!dst || dst_cap <= 0) return;
    dst[0] = L'\0';
    if (!src || len == 0) return;
    int n = MultiByteToWideChar(CP_UTF8, 0, (const char *)src, (int)len, dst, dst_cap - 1);
    if (n > 0 && n < dst_cap) {
        dst[n] = L'\0';
    } else {
        dst[0] = L'\0';
    }
}

uint64_t bs_win_open_dialog(uint8_t *out, uint64_t cap) {
    if (!out || cap == 0) return 0;
    wchar_t path_buf[4096];
    path_buf[0] = L'\0';

    OPENFILENAMEW ofn;
    memset(&ofn, 0, sizeof(ofn));
    ofn.lStructSize = sizeof(ofn);
    ofn.hwndOwner = g_bs_main_hwnd ? g_bs_main_hwnd : GetActiveWindow();
    ofn.lpstrFilter =
        L"Tablo Dosyalari (*.xlsx;*.ods;*.csv;*.tsv;*.sqlite;*.db;*.parquet;*.json;*.ndjson)\0"
        L"*.xlsx;*.ods;*.csv;*.tsv;*.sqlite;*.db;*.parquet;*.json;*.ndjson\0"
        L"Excel (*.xlsx)\0*.xlsx\0"
        L"CSV / TSV (*.csv;*.tsv)\0*.csv;*.tsv\0"
        L"LibreOffice (*.ods)\0*.ods\0"
        L"SQLite / Parquet / JSON (*.sqlite;*.db;*.parquet;*.json;*.ndjson)\0*.sqlite;*.db;*.parquet;*.json;*.ndjson\0"
        L"Tum Dosyalar (*.*)\0*.*\0\0";
    ofn.lpstrFile = path_buf;
    ofn.nMaxFile = (DWORD)(sizeof(path_buf) / sizeof(path_buf[0]));
    ofn.lpstrTitle = L"BloodSheet - Dosya Ac";
    ofn.Flags = OFN_PATHMUSTEXIST | OFN_FILEMUSTEXIST | OFN_NOCHANGEDIR | OFN_EXPLORER;

    if (!GetOpenFileNameW(&ofn)) {
        return 0;
    }
    return wide_to_utf8_buf(path_buf, out, cap);
}

uint64_t bs_win_save_dialog(uint32_t kind, const uint8_t *default_name, uint64_t name_len, uint8_t *out, uint64_t cap) {
    if (!out || cap == 0) return 0;
    wchar_t path_buf[4096];
    utf8_to_wide_buf(default_name, name_len, path_buf, (int)(sizeof(path_buf) / sizeof(path_buf[0])));
    if (path_buf[0] == L'\0') {
        wcscpy_s(path_buf, sizeof(path_buf) / sizeof(path_buf[0]), L"bloodsheet");
    }

    const wchar_t *filter = L"Tum Dosyalar (*.*)\0*.*\0\0";
    const wchar_t *def_ext = L"";
    switch (kind) {
        case 1: filter = L"Excel Calisma Kitabi (*.xlsx)\0*.xlsx\0\0"; def_ext = L"xlsx"; break;
        case 2: filter = L"LibreOffice Calc (*.ods)\0*.ods\0\0"; def_ext = L"ods"; break;
        case 3: filter = L"CSV Dosyasi (*.csv)\0*.csv\0\0"; def_ext = L"csv"; break;
        case 4: filter = L"PDF Raporu (*.pdf)\0*.pdf\0\0"; def_ext = L"pdf"; break;
        case 5: filter = L"SQLite 3 Veritabani (*.sqlite)\0*.sqlite\0\0"; def_ext = L"sqlite"; break;
        case 6: filter = L"JSON Dosyasi (*.json)\0*.json\0\0"; def_ext = L"json"; break;
        case 7: filter = L"SVG Vektor Grafik (*.svg)\0*.svg\0\0"; def_ext = L"svg"; break;
        default: break;
    }

    OPENFILENAMEW ofn;
    memset(&ofn, 0, sizeof(ofn));
    ofn.lStructSize = sizeof(ofn);
    ofn.hwndOwner = g_bs_main_hwnd ? g_bs_main_hwnd : GetActiveWindow();
    ofn.lpstrFilter = filter;
    ofn.lpstrDefExt = def_ext;
    ofn.lpstrFile = path_buf;
    ofn.nMaxFile = (DWORD)(sizeof(path_buf) / sizeof(path_buf[0]));
    ofn.lpstrTitle = L"BloodSheet - Farkli Kaydet";
    ofn.Flags = OFN_OVERWRITEPROMPT | OFN_NOCHANGEDIR | OFN_EXPLORER;

    if (!GetSaveFileNameW(&ofn)) {
        return 0;
    }
    return wide_to_utf8_buf(path_buf, out, cap);
}

uint64_t bs_win_clip_write(const uint8_t *text, uint64_t len) {
    if (!text) return 0;
    int wlen = (len > 0) ? MultiByteToWideChar(CP_UTF8, 0, (const char *)text, (int)len, NULL, 0) : 0;
    HGLOBAL hmem = GlobalAlloc(GMEM_MOVEABLE, (size_t)(wlen + 1) * sizeof(wchar_t));
    if (!hmem) return 0;
    wchar_t *dst = (wchar_t *)GlobalLock(hmem);
    if (!dst) {
        GlobalFree(hmem);
        return 0;
    }
    if (wlen > 0) {
        MultiByteToWideChar(CP_UTF8, 0, (const char *)text, (int)len, dst, wlen);
    }
    dst[wlen] = L'\0';
    GlobalUnlock(hmem);

    HWND owner = g_bs_main_hwnd ? g_bs_main_hwnd : GetActiveWindow();
    if (!OpenClipboard(owner) && !OpenClipboard(NULL)) {
        GlobalFree(hmem);
        return 0;
    }
    EmptyClipboard();
    if (!SetClipboardData(CF_UNICODETEXT, hmem)) {
        CloseClipboard();
        GlobalFree(hmem);
        return 0;
    }
    CloseClipboard();
    return 1;
}

uint64_t bs_win_clip_read(uint8_t *out, uint64_t cap) {
    if (!out || cap == 0) return 0;
    HWND owner = g_bs_main_hwnd ? g_bs_main_hwnd : GetActiveWindow();
    if (!OpenClipboard(owner) && !OpenClipboard(NULL)) return 0;
    HANDLE hdata = GetClipboardData(CF_UNICODETEXT);
    if (!hdata) {
        CloseClipboard();
        return 0;
    }
    const wchar_t *src = (const wchar_t *)GlobalLock(hdata);
    uint64_t written = 0;
    if (src) {
        written = wide_to_utf8_buf(src, out, cap);
        GlobalUnlock(hdata);
    }
    CloseClipboard();
    return written;
}

uint64_t bs_win_write_file(const uint8_t *path, uint64_t path_len, const uint8_t *data, uint64_t data_len) {
    if (!path || path_len == 0) return 0;
    wchar_t wpath[4096];
    utf8_to_wide_buf(path, path_len, wpath, (int)(sizeof(wpath) / sizeof(wpath[0])));
    if (wpath[0] == L'\0') return 0;
    HANDLE h = CreateFileW(wpath, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (h == INVALID_HANDLE_VALUE) return 0;
    uint64_t off = 0;
    while (off < data_len) {
        uint64_t rem = data_len - off;
        DWORD chunk = (rem > 0x40000000ULL) ? 0x40000000UL : (DWORD)rem;
        DWORD written = 0;
        if (!WriteFile(h, data + off, chunk, &written, NULL) || written == 0) {
            CloseHandle(h);
            return 0;
        }
        off += (uint64_t)written;
    }
    CloseHandle(h);
    return 1;
}

static WNDPROC g_bs_orig_wndproc = NULL;
static HHOOK g_bs_cbt_hook = NULL;
static HICON g_bs_icon_big = NULL;
static HICON g_bs_icon_small = NULL;
static volatile LONG g_bs_rclick_pending = 0;
static int32_t g_bs_rclick_x16 = 0;
static int32_t g_bs_rclick_y16 = 0;
static int32_t g_bs_client_w16 = 1280 * 16;
static int32_t g_bs_client_h16 = 820 * 16;

static double bs_win_dpi_scale(HWND hwnd) {
    UINT dpi = hwnd ? GetDpiForWindow(hwnd) : 96u;
    if (dpi < 48u) dpi = 96u;
    return (double)dpi / 96.0;
}

static void bs_win_update_client_size(HWND hwnd) {
    if (!hwnd) return;
    RECT cr;
    if (GetClientRect(hwnd, &cr) && cr.right > cr.left && cr.bottom > cr.top) {
        double sc = bs_win_dpi_scale(hwnd);
        g_bs_client_w16 = (int32_t)(((double)(cr.right - cr.left) / sc) * 16.0);
        g_bs_client_h16 = (int32_t)(((double)(cr.bottom - cr.top) / sc) * 16.0);
    }
}

static LRESULT CALLBACK bs_subclassed_wndproc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_SIZE || msg == WM_DPICHANGED) {
        LRESULT r = CallWindowProcW(g_bs_orig_wndproc, hwnd, msg, wp, lp);
        bs_win_update_client_size(hwnd);
        return r;
    }
    if (msg == WM_RBUTTONDOWN) {
        bs_win_update_client_size(hwnd);
        double sc = bs_win_dpi_scale(hwnd);
        short px = (short)LOWORD(lp);
        short py = (short)HIWORD(lp);
        g_bs_rclick_x16 = (int32_t)(((double)px / sc) * 16.0);
        g_bs_rclick_y16 = (int32_t)(((double)py / sc) * 16.0);
        InterlockedExchange(&g_bs_rclick_pending, 1);
        // Trigger Blood's UI event loop synchronously via VK_F12 so on_desktop opens the context menu at (x, y).
        CallWindowProcW(g_bs_orig_wndproc, hwnd, WM_KEYDOWN, VK_F12, 0);
        CallWindowProcW(g_bs_orig_wndproc, hwnd, WM_KEYUP, VK_F12, (LPARAM)(1u << 31));
        return 0;
    }
    if (msg == WM_RBUTTONUP || msg == WM_CONTEXTMENU) {
        return 0;
    }
    return CallWindowProcW(g_bs_orig_wndproc, hwnd, msg, wp, lp);
}

static LRESULT CALLBACK bs_cbt_proc(int nCode, WPARAM wParam, LPARAM lParam) {
    if (nCode == HCBT_CREATEWND && wParam != 0 && lParam != 0) {
        CBT_CREATEWNDW *cw = (CBT_CREATEWNDW *)lParam;
        if (cw && cw->lpcs && (cw->lpcs->style & WS_CHILD) == 0 &&
            (cw->lpcs->style & (WS_CAPTION | WS_SYSMENU)) != 0) {
            HWND hwnd = (HWND)wParam;
            if (g_bs_icon_big) {
                SetClassLongPtrW(hwnd, GCLP_HICON, (LONG_PTR)g_bs_icon_big);
                PostMessageW(hwnd, WM_SETICON, ICON_BIG, (LPARAM)g_bs_icon_big);
            }
            if (g_bs_icon_small) {
                SetClassLongPtrW(hwnd, GCLP_HICONSM, (LONG_PTR)g_bs_icon_small);
                PostMessageW(hwnd, WM_SETICON, ICON_SMALL, (LPARAM)g_bs_icon_small);
            }
            if (!g_bs_main_hwnd) {
                g_bs_main_hwnd = hwnd;
                WNDPROC prev = (WNDPROC)SetWindowLongPtrW(hwnd, GWLP_WNDPROC, (LONG_PTR)bs_subclassed_wndproc);
                if (prev && prev != bs_subclassed_wndproc) {
                    g_bs_orig_wndproc = prev;
                }
                bs_win_update_client_size(hwnd);
            }
        }
    }
    return CallNextHookEx(g_bs_cbt_hook, nCode, wParam, lParam);
}

uint64_t bs_win_take_rclick(int32_t *out, uint64_t cap) {
    if (g_bs_main_hwnd) {
        bs_win_update_client_size(g_bs_main_hwnd);
    }
    LONG had = InterlockedExchange(&g_bs_rclick_pending, 0);
    if (out && cap >= 4) {
        out[0] = g_bs_rclick_x16;
        out[1] = g_bs_rclick_y16;
        out[2] = g_bs_client_w16;
        out[3] = g_bs_client_h16;
    }
    return had ? 1 : 0;
}

uint64_t bs_win_cli_arg1(uint8_t *out, uint64_t cap) {
    if (!out || cap == 0) return 0;
    int argc = 0;
    LPWSTR *argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (!argv) return 0;
    uint64_t written = 0;
    for (int i = 1; i < argc; i++) {
        if (argv[i] && argv[i][0] != L'\0' && argv[i][0] != L'-') {
            written = wide_to_utf8_buf(argv[i], out, cap);
            break;
        }
    }
    LocalFree(argv);
    return written;
}

uint64_t bs_win_init_icon(void) {
    HINSTANCE hInst = GetModuleHandleW(NULL);
    if (!g_bs_icon_big) {
        g_bs_icon_big = (HICON)LoadImageW(
            hInst, MAKEINTRESOURCEW(1), IMAGE_ICON,
            GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON),
            LR_DEFAULTCOLOR);
    }
    if (!g_bs_icon_small) {
        g_bs_icon_small = (HICON)LoadImageW(
            hInst, MAKEINTRESOURCEW(1), IMAGE_ICON,
            GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON),
            LR_DEFAULTCOLOR);
    }
    if (!g_bs_cbt_hook) {
        g_bs_cbt_hook = SetWindowsHookExW(WH_CBT, bs_cbt_proc, NULL, GetCurrentThreadId());
    }
    return g_bs_cbt_hook ? 1 : 0;
}


