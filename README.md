# BloodSheet

%100 **Blood** (`pkg/ui` + `pkg/ui/web` + `wasm32-unknown-unknown` + yerel GPU masaüstü) ile çalışan, sunucusuz, çevrimdışı (PWA & Native), sıfır harici ağ istekli tablo ve veri analiz uygulaması.

## Özellikler

- **Yerel ve izole çalışma:** Çekirdek, codec ve web paketleri (`core`, `io`, `web`) `caps: []` ile derlenir; sıfır Wasm import, sıfır harici ağ isteği (`connect-src 'self'`), makro/VBA/`eval` yok. Yerel masaüstü girişi (`desktop`) yalnızca başlangıç dosya yükleme için `BLOODSHEET_FILE` okur.
- **Formül Motoru 2.0 + Dinamik Diziler (`core/`):**
  - A1/AA1/`$A$1` göreli/mutlak koordinat, aralık ve satır/sütun ekle-sil referans kaydırma
  - **95+ fonksiyon + Türkçe takma adlar:**
    - Temel & koşullu özetler: `SUM`/`TOPLA`, `AVERAGE`/`ORTALAMA`, `MIN`, `MAX`/`MAK`, `COUNT`/`SAY`, `COUNTA`, `SUMIF`/`ETOPLA`, `SUMIFS`/`ÇOKETOPLA`, `COUNTIF`/`EĞERSAY`, `COUNTIFS`, `AVERAGEIF`, `AVERAGEIFS`, `MAXIFS`, `MINIFS`, `SUBTOTAL`/`ALTTOPLAM`
    - **Modern Dinamik Diziler (Spill + `#SPILL!` çakışma koruması):** `FILTER`/`FİLTRE`, `UNIQUE`/`BENZERSİZ`, `SORT`/`SIRALA`, `SEQUENCE`/`SIRA`
    - **Hücre İçi Mini Grafikler:** `=SPARKLINE(aralık)` / `=MİNİGRAFİK(aralık)` (Canvas 2D & WebGPU vektör çizimi)
    - Tarih & saat (Excel 1900 seri sistemi): `DATE`/`TARİH`, `TIME`, `TODAY`/`BUGÜN`, `NOW`/`ŞİMDİ`, `YEAR`, `MONTH`, `DAY`, `WEEKDAY`, `EDATE`, `EOMONTH`, `DATEDIF`, `NETWORKDAYS`, `DATEVALUE`
    - Arama & mantık: `IF`/`EĞER`, `IFS`/`ÇOKEĞER`, `IFERROR`, `IFNA`, `SWITCH`, `CHOOSE`, `AND`, `OR`, `NOT`, `VLOOKUP`/`DÜŞEYARA`, `HLOOKUP`/`YATAYARA`, `XLOOKUP`/`ÇAPRAZARA`, `INDEX`/`İNDİS`, `MATCH`/`KAÇINCI`, `ISBLANK`, `ISERROR`, `ISNUMBER`, `ISTEXT`, `ROW`, `COLUMN`, `ROWS`, `COLUMNS`
    - Metin & doğrusal zamanlı Regex (`pkg/regex`, ReDoS korumalı): `LEFT`, `RIGHT`, `MID`, `FIND`, `SEARCH`, `SUBSTITUTE`, `REPLACE`, `TEXTJOIN`, `SPLIT`, `VALUE`, `TEXT`, `REPT`, `PROPER`, `LEN`, `CONCAT`, `UPPER`, `LOWER`, `TRIM`, `REGEXMATCH`, `REGEXEXTRACT`, `REGEXREPLACE`
    - İstatistik, matematik & finans: `MEDIAN`, `MODE`, `STDEV`/`STDEVP`, `VAR`/`VARP`, `PERCENTILE`, `RANK`, `SUMPRODUCT`, `ROUND`, `ABS`, `FLOOR`, `CEIL`, `SQRT`, `POWER`, `MOD`, `INT`, `SIGN`, `LOG`, `LN`, `EXP`, `PI`, `PMT`, `FV`, `PV`, `NPV`, `IRR`
  - **Adlandırılmış Aralıklar (`Named Ranges`)** ve artımlı DAG bağımlılık grafı (`#CYCLE!` tespiti + otomatik kurtarma)
  - Formül otomatik tamamlama (`↑`/`↓`/`Tab` klavye gezintisi), ızgarada 4 renkli referans vurgulama ve fareyle tıkla/sürükle referans ekleme
- **Yerel SQL Sorgu Motoru (`core/sql_engine.blood`):**
  - Çalışma sayfaları üzerinde sıfır sunuculu `SELECT ... FROM <Sayfa> [WHERE ...] [GROUP BY ...] [ORDER BY ...] [LIMIT N]` sorguları (`SUM`, `AVG`, `COUNT`, `MIN`, `MAX`, `LIKE`, `CONTAINS`, `AS`) ve sonucu doğrudan biçimli **`SQL Sonuç`** sayfasına aktarma
- **Günlük Excel UX & Ofis Konfor Paketi (`web/`):**
  - Sanallaştırılmış ızgara (10.000+ satırda sabit düğüm), eksiksiz Undo/Redo (hücre, stil, birleştirme ve satır/sütun ekle-sil), değişken satır yükseklikleri & sütun genişlikleri (sürükle + çift tıkla sığdır), dikey + yatay hücre birleştirme, `Kaydır` (Wrap Text), manuel satır/sütun gizle-göster, çoklu sütun sıralama, Freeze Panes (`Sabit`/`Çöz`)
  - **Hücre Notları** (kehribar köşe göstergesi + durum çubuğu önizlemesi), **Biçim Boyacısı** (`Boya`), **Yakınlaştırma** (`%75` / `%100` / `%125`), Türkçe duyarsız Bul & Değiştir (`Ctrl+F`/`Ctrl+H`), sağ tık bağlam menüsü ve **Çoklu Çalışma Kitabı Yerel Deposu** (`Kitaplar` — `IndexedDB`)
  - Hücre stilleri (`Ctrl+B`/`Ctrl+I`, hizalama, `₺`/`$`/`€`/`%`/tarih/binlik/ondalık biçimleri, dolgu/yazı rengi, kenarlık) ve **Koşullu Biçimlendirme** (alt çizgi Data Bar, Renk Ölçeği, metin/sayı kuralları)
- **Veri Analizi, Pivot & Saf Blood Grafikler:**
  - Sütun bazlı **AutoFilter**, **Veri Doğrulama** (`Liste ▾` açılır seçicisi, sayı aralığı), **Yinelenenleri Kaldır**, **Metni Sütunlara Böl** ve canlı `=SUM(...)` genel toplamlı **Pivot Özet Tablo**
  - Sıfır JS kütüphanesiz %100 Blood vektör grafik paneli: **Sütun**, **Çizgi**, **Pasta (Donut)** ve **Dağılım**
- **Çoklu Dosya, Şifreleme & Veri Mühendisliği Formatları (`io/`):**
  - **OOXML 2.0 `.xlsx`:** Kayıpsız çoklu sayfa veri, formül, stil, sayı biçimi, sütun genişliği, özel satır yüksekliği, birleştirilmiş hücreler, bölme dondurma, adlandırılmış aralıklar (`<definedNames>`) ve koşullu biçimlendirme (`<conditionalFormatting>`)
  - **Şifreli `.bsheet`:** Yerel parola korumalı kap (**PBKDF2-HMAC-SHA256** 100.000 tur + **ChaCha20-Poly1305** RFC 8439 kimlik doğrulamalı şifreleme, AAD başlık doğrulaması, sıfır sunucu)
  - **LibreOffice `.ods`:** Çoklu sayfa OpenDocument Spreadsheet okuma ve yazma (OpenFormula dönüşümüyle)
  - **SQLite 3 (`.sqlite` / `.db`):** Saf Blood ikili SQLite 3 çoklu tablo okuma ve otomatik çok sayfalı B-tree (`0x05` iç + `0x0d` yaprak) yazma
  - **Apache Parquet (`.parquet`):** `pkg/parquet` (`caps: []`) ile sıkıştırılmış (Uncompressed/Snappy/Zstd/Gzip) sütunsal analiz ve satır grubu inceleme
  - **JSON / NDJSON (`.json`, `.ndjson`):** Otomatik şema çıkarımlı okuma ve dışa aktarma
  - **Markdown Tablo (`.md`):** Seçili aralığı tek tıkla GFM Markdown tablosu olarak panoya kopyalama
  - **CSV / TSV & PDF 1.4:** RFC-4180 (`,`/`;`/`\t` otomatik algılama, UTF-8 BOM) ve çok sayfalı yatay A4 Türkçe karakter destekli PDF dışa aktarma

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
- **`F2` veya doğrudan harf/rakam/`=`:** Hücre düzenleme (`↑`/`↓`/`Tab` ile formül tamamlama, fareyle tıkla/sürükle referans ekleme)
- **`Enter` / `Escape`:** Onayla / iptal et · **`Delete` / `Backspace`:** Temizle
- **`Ctrl+B` / `Ctrl+I`:** Kalın / İtalik · **`Ctrl+F` / `Ctrl+H`:** Bul & Değiştir
- **`Ctrl+Z` / `Ctrl+Y`:** Geri al / İleri al · **`Ctrl+X` / `Ctrl+C` / `Ctrl+V`:** Kes / Kopyala / Yapıştır
- **`Ctrl+O` / `Ctrl+S`:** Yerel dosya aç / CSV kaydet
