# BloodSheet

%100 **Blood** (`pkg/ui` + `pkg/ui/web` + `wasm32-unknown-unknown` + yerel GPU masaüstü) ile çalışan, sunucusuz, çevrimdışı (PWA & Native), sıfır harici ağ istekli tablo ve veri analiz uygulaması.

## Özellikler

- **Yerel ve izole çalışma:** Tüm Blood workspace paketleri (`core`, `io`, `web`, `desktop`) `caps: []` ile derlenir; sıfır Wasm import, sıfır harici ağ isteği (`connect-src 'self'`), makro/VBA/`eval` yok.
- **Formül Motoru 2.0 (`core/`):**
  - A1/AA1/`$A$1` göreli/mutlak koordinat, aralık ve satır/sütun ekle-sil referans kaydırma
  - **90+ fonksiyon + Türkçe takma adlar:**
    - Temel & koşullu özetler: `SUM`/`TOPLA`, `AVERAGE`/`ORTALAMA`, `MIN`, `MAX`/`MAK`, `COUNT`/`SAY`, `COUNTA`, `SUMIF`/`ETOPLA`, `SUMIFS`/`ÇOKETOPLA`, `COUNTIF`/`EĞERSAY`, `COUNTIFS`, `AVERAGEIF`, `AVERAGEIFS`, `MAXIFS`, `MINIFS`, `SUBTOTAL`/`ALTTOPLAM`
    - Tarih & saat (Excel 1900 seri sistemi): `DATE`/`TARİH`, `TIME`, `TODAY`/`BUGÜN`, `NOW`/`ŞİMDİ`, `YEAR`, `MONTH`, `DAY`, `WEEKDAY`, `EDATE`, `EOMONTH`, `DATEDIF`, `NETWORKDAYS`, `DATEVALUE`
    - Arama & mantık: `IF`/`EĞER`, `IFS`/`ÇOKEĞER`, `IFERROR`, `IFNA`, `SWITCH`, `CHOOSE`, `AND`, `OR`, `NOT`, `VLOOKUP`/`DÜŞEYARA`, `HLOOKUP`/`YATAYARA`, `XLOOKUP`/`ÇAPRAZARA`, `INDEX`/`İNDİS`, `MATCH`/`KAÇINCI`, `ISBLANK`, `ISERROR`, `ISNUMBER`, `ISTEXT`, `ROW`, `COLUMN`, `ROWS`, `COLUMNS`
    - Metin & doğrusal zamanlı Regex (`pkg/regex`, ReDoS korumalı): `LEFT`, `RIGHT`, `MID`, `FIND`, `SEARCH`, `SUBSTITUTE`, `REPLACE`, `TEXTJOIN`, `SPLIT`, `VALUE`, `TEXT`, `REPT`, `PROPER`, `LEN`, `CONCAT`, `UPPER`, `LOWER`, `TRIM`, `REGEXMATCH`, `REGEXEXTRACT`, `REGEXREPLACE`
    - İstatistik, matematik & finans: `MEDIAN`, `MODE`, `STDEV`/`STDEVP`, `VAR`/`VARP`, `PERCENTILE`, `RANK`, `SUMPRODUCT`, `ROUND`, `ABS`, `FLOOR`, `CEIL`, `SQRT`, `POWER`, `MOD`, `INT`, `SIGN`, `LOG`, `LN`, `EXP`, `PI`, `PMT`, `FV`, `PV`, `NPV`, `IRR`
  - **Adlandırılmış Aralıklar (`Named Ranges`)** ve artımlı DAG bağımlılık grafı (`#CYCLE!` tespiti + otomatik kurtarma)
  - Formül otomatik tamamlama açılır listesi ve ızgarada 4 renkli referans vurgulama
- **Günlük Excel UX & Biçimlendirme (`web/`):**
  - Sanallaştırılmış ızgara (10.000+ satırda sabit düğüm), fareyle sürükle-seç, Autofill, sütun genişliği sürükleme & çift tıkla sığdırma, Freeze Panes (`Dondur`/`Çöz`), hücre içi doğrudan yazma, sağ tık bağlam menüsü, Türkçe duyarsız Bul & Değiştir (`Ctrl+F`/`Ctrl+H`), sayfa yönetimi ve yerel `IndexedDB` otomatik kayıt
  - Hücre stilleri (`Ctrl+B`/`Ctrl+I`, hizalama, `₺`/`$`/`€`/`%`/tarih/binlik/ondalık biçimleri, dolgu/yazı rengi, kenarlık, hücre birleştirme) ve **Koşullu Biçimlendirme** (Veri Çubuğu / Data Bar, Renk Ölçeği, metin/sayı kuralları)
- **Veri Analizi, Pivot & Saf Blood Grafikler:**
  - Sütun bazlı **AutoFilter**, **Veri Doğrulama** (`Liste ▾` açılır seçicisi, sayı aralığı), **Yinelenenleri Kaldır**, **Metni Sütunlara Böl** ve canlı `=SUM(...)` genel toplamlı **Pivot Özet Tablo**
  - Sıfır JS kütüphanesiz %100 Blood vektör grafik paneli: **Sütun**, **Çizgi**, **Pasta (Donut)** ve **Dağılım**
- **Çoklu Dosya & Veri Mühendisliği Formatları (`io/`):**
  - **CSV / TSV:** RFC-4180, `,` / `;` / `\t` otomatik algılama, UTF-8 BOM temizleme
  - **OOXML 2.0 `.xlsx`:** Çoklu sayfa veri, formül, stil, sayı biçimi, sütun genişliği, birleştirilmiş hücreler ve bölme dondurma
  - **LibreOffice `.ods`:** Çoklu sayfa OpenDocument Spreadsheet okuma ve yazma (OpenFormula dönüşümüyle)
  - **PDF 1.4:** Çok sayfalı yatay A4 Türkçe karakter destekli doğrudan yerel PDF dışa aktarma
  - **Apache Parquet (`.parquet`):** `pkg/parquet` (`caps: []`) ile sıkıştırılmış (Uncompressed/Snappy/Zstd/Gzip) sütunsal analiz ve satır grubu inceleme
  - **SQLite 3 (`.sqlite` / `.db`):** Saf Blood ikili SQLite 3 çoklu tablo okuma ve yazma

## Derleme ve Çalıştırma (Windows)

Gereksinimler: Blood `0.0.23` ve LLVM (`clang`, `wasm-ld`).

```powershell
# Tür denetimi, lint ve birim testleri
blood check --all-errors
blood lint
blood test --engine vm core
blood test --engine vm io

# Web / PWA derlemesi (dist/surface.wasm + PWA dosyaları)
.\scripts\build-web.ps1
node scripts/verify-wasm.mjs

# Yerel sunucuyu başlat (http://127.0.0.1:8787)
.\scripts\serve.ps1

# Yerel Windows GPU Masaüstü Uygulaması (dist/bloodsheet.exe — D3D12 + DirectWrite)
.\scripts\build-desktop.ps1
```

## Kısayollar

- **Ok tuşları / `Tab` / `Shift+Tab` / `PageUp` / `PageDown` / `Home` / `End`:** Hücre gezintisi
- **`Shift + Ok tuşları` veya fare sürükleme:** Aralık seçimi
- **`F2` veya doğrudan harf/rakam/`=`:** Hücre düzenleme
- **`Enter` / `Escape`:** Onayla / iptal et · **`Delete` / `Backspace`:** Temizle
- **`Ctrl+B` / `Ctrl+I`:** Kalın / İtalik · **`Ctrl+F` / `Ctrl+H`:** Bul & Değiştir
- **`Ctrl+Z` / `Ctrl+Y`:** Geri al / İleri al · **`Ctrl+X` / `Ctrl+C` / `Ctrl+V`:** Kes / Kopyala / Yapıştır
- **`Ctrl+O` / `Ctrl+S`:** Yerel dosya aç / CSV kaydet
