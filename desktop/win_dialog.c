#include <stdint.h>
#include <string.h>
#include <windows.h>
#include <commdlg.h>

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
    ofn.hwndOwner = GetActiveWindow();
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
    ofn.hwndOwner = GetActiveWindow();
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

    if (!OpenClipboard(GetActiveWindow())) {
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
    if (!OpenClipboard(GetActiveWindow())) return 0;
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

