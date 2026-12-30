# BloodSheet

%100 **Blood** (`pkg/ui` + `pkg/ui/web` + `wasm32-unknown-unknown` + yerel GPU masaüstü) ile çalışan, sunucusuz, çevrimdışı (PWA & Native), sıfır harici ağ istekli tablo ve veri analiz uygulaması.

- **Canlı Web PWA (Sunucusuz / Çevrimdışı):** `https://ahmettalha69.github.io/bloodsheet/`
- **Windows Masaüstü (`.exe`, 0 harici DLL):** [GitHub Releases (`v0.1.0`)](https://github.com/ahmettalha69/bloodsheet/releases) üzerinden `bloodsheet-v0.1.0-windows-x64.exe`
- **Lisans:** [GNU AGPL-3.0](LICENSE)

## Özellikler

- **Yerel ve izole çalışma:** Çekirdek, codec ve web paketleri (`core`, `io`, `web`) `caps: []` ile derlenir; sıfır Wasm import, sıfır harici ağ isteği (`connect-src 'self'`), makro/VBA/`eval` yok. Yerel masaüstü girişi (`desktop`) yalnızca başlangıç dosya yükleme için `BLOODSHEET_FILE` okur.
- **Formül Motoru 2.0 + Dinamik Diziler (`core/`):**
  - A1/AA1/`$A$1` göreli/mutlak hücre ve aralıklar, **tam sütun / tam satır başvuruları** (`A:A`, `$A:$D`, `1:1`, `$1:$5`), **dinamik taşma aralığı başvuruları** (`A1#` / `ANCHORARRAY`) ile topolojik spill değerlendirmesi ve satır/sütun ekle-sil referans kaydırma
  - **50k–100k+ Satırda O(1) Seyrek (Sparse) Akış:** Seyrek indeks üzerinde boş hücreleri taramadan O(1) bellek/akışla çalışan özet, koşullu özet ve arama fonksiyonları (`SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT`, `COUNTA`, analitik `COUNTBLANK`, `SUMIF`, `COUNTIF`, `AVERAGEIF`, `SUMIFS`, `COUNTIFS`, `AVERAGEIFS`, `MAXIFS`, `MINIFS`, `VLOOKUP`, `XLOOKUP`, `MATCH`)
  - **150+ fonksiyon + Türkçe takma adlar:**
    - Temel & koşullu özetler: `SUM`/`TOPLA`, `AVERAGE`/`ORTALAMA`, `MIN`, `MAX`/`MAK`, `COUNT`/`SAY`, `COUNTA`, `COUNTBLANK`/`BOŞLUKSAY`, `SUMIF`/`ETOPLA`, `SUMIFS`/`ÇOKETOPLA`, `COUNTIF`/`EĞERSAY`, `COUNTIFS`, `AVERAGEIF`, `AVERAGEIFS`, `MAXIFS`, `MINIFS`, `SUBTOTAL`/`ALTTOPLAM`
    - **Modern Dinamik Diziler & Fonksiyonel (Topolojik Spill + `A1#` + `#SPILL!` koruması):** `ANCHORARRAY`, `LET`, `INDIRECT`/`DOLAYLI`, `OFFSET`/`KAYDIR`, `FILTER`/`FİLTRE`, `UNIQUE`/`BENZERSİZ`, `SORT`/`SIRALA`, `SEQUENCE`/`SIRA`, `VSTACK`/`DÜŞEYYIĞ`, `HSTACK`/`YATAYYIĞ`, `TOCOL`, `TOROW`, `TAKE`, `DROP`, `CHOOSECOLS`, `CHOOSEROWS`, `TRANSPOSE`/`DEVRİK_DÖNÜŞÜM`, `MINVERSE`/`DİZİ_TERS`, `MMULT`/`DÇARP`
    - **Hücre İçi Mini Grafikler:** `=SPARKLINE(aralık)` / `=MİNİGRAFİK(aralık)` (Canvas 2D & WebGPU vektör çizimi)
    - Tarih & saat (**1900** Lotus uyumlu ve **1904 Mac Excel** tarih sistemleri): `DATE`/`TARİH`, `TIME`, `TODAY`/`BUGÜN`, `NOW`/`ŞİMDİ`, `YEAR`, `MONTH`, `DAY`, `WEEKDAY`, `EDATE`, `EOMONTH`, `DATEDIF`, `NETWORKDAYS`, `DATEVALUE`
    - Arama & mantık: `IF`/`EĞER`, `IFS`/`ÇOKEĞER`, `IFERROR`, `IFNA`, `SWITCH`, `CHOOSE`, `AND`, `OR`, `NOT`, `VLOOKUP`/`DÜŞEYARA`, `HLOOKUP`/`YATAYARA`, `XLOOKUP`/`ÇAPRAZARA`, `INDEX`/`İNDİS`, `MATCH`/`KAÇINCI`, `ISBLANK`, `ISERROR`, `ISNUMBER`, `ISTEXT`, `ROW`, `COLUMN`, `ROWS`, `COLUMNS`
    - Metin & doğrusal zamanlı Regex (`pkg/regex`, ReDoS korumalı): `LEFT`, `RIGHT`, `MID`, `FIND`, `SEARCH`, `SUBSTITUTE`, `REPLACE`, `TEXTJOIN`, `SPLIT`, `VALUE`, `TEXT`, `REPT`, `PROPER`, `LEN`, `CONCAT`, `UPPER`, `LOWER`, `TRIM`, `REGEXMATCH`, `REGEXEXTRACT`, `REGEXREPLACE`
    - İstatistik, çıkarım, dağılımlar, matris, karmaşık sayılar, matematik & finans: `MDETERM`, `CORREL`, `SLOPE`, `INTERCEPT`, `RSQ`, `FORECAST`, `STEYX`, `COVARIANCE.S`, `COVARIANCE.P`, `SKEW`, `KURT`, `T.TEST`, `CONFIDENCE.NORM`, `CONFIDENCE.T`, `NORM.DIST`, `NORM.INV`, `T.DIST`, `T.DIST.2T`, `T.INV`, `T.INV.2T`, `F.DIST`, `F.DIST.RT`, `F.INV.RT`, `BINOM.DIST`, `POISSON.DIST`, `CHISQ.DIST`, `CHISQ.DIST.RT`, `CHISQ.INV.RT`, `LARGE`/`BÜYÜK`, `SMALL`/`KÜÇÜK`, `QUARTILE`, `MEDIAN`, `MODE`, `STDEV`/`STDEVP`, `VAR`/`VARP`, `PERCENTILE`, `RANK`, `SUMPRODUCT`, `COMPLEX`, `IMREAL`, `IMAGINARY`, `IMABS`, `IMSUM`, `IMSUB`, `IMPRODUCT`, `IMDIV`, `IMCONJUGATE`, `IMARGUMENT`, `IMSQRT`, `ROUND`, `ABS`, `FLOOR`, `CEIL`, `SQRT`, `POWER`, `MOD`, `INT`, `SIGN`, `LOG`, `LN`, `EXP`, `PI`, `PMT`, `FV`, `PV`, `NPV`, `IRR`, `XNPV`, `XIRR`
  - **Adlandırılmış Aralıklar (`Named Ranges`)** ve artımlı DAG bağımlılık grafı (`#CYCLE!` tespiti + otomatik kurtarma)
  - Formül otomatik tamamlama (`↑`/`↓`/`Tab` klavye gezintisi), ızgarada 4 renkli referans vurgulama ve fareyle tıkla/sürükle referans ekleme
- **Yerel İlişkisel SQL Sorgu Motoru (`core/sql_engine.blood`):**
  - Çalışma sayfaları üzerinde sıfır sunuculu `SELECT [DISTINCT] ... FROM <Sayfa> [INNER|LEFT JOIN <Sayfa2> ON ...] [INNER|LEFT JOIN <Sayfa3> ON ...] [WHERE ...] [GROUP BY ...] [HAVING ...] [ORDER BY ...] [LIMIT N]` sorguları (`SUM`, `AVG`, `COUNT`, `MIN`, `MAX`, `COALESCE`, `IN`, `IS NULL`, `LIKE`, `CONTAINS`, `AS`, tablo takma adları `a.Sütun`, NULL-güvenli JOIN ve formül enjeksiyon koruması) ve sonucu doğrudan biçimli **`SQL Sonuç`** sayfasına aktarma
- **Excel Seviyesi Şerit (Ribbon) & Ofis UX (`web/`):**
  - **Sekmeli Şerit Arayüzü:** `Giriş | Ekle | Veri | Matematik | Görünüm` sekmeleriyle düzenli ve geniş araç çubuğu
  - **Gerçek Hücre İçi Düzenleme (In-Cell Editing):** Çift tık, `F2` veya doğrudan yazarak etkin hücrenin tam üzerinde düzenleme; sütun/satır başlığı tam seçimi, `#` ile tümünü seç (`Ctrl+A`), `Ctrl+Ok` akıllı blok atlama, `Ctrl+D`/`Ctrl+R` hızlı doldurma ve yerel deterministik **Hızlı Doldur (Flash Fill · `Ctrl+E`)**
  - **Görsel Renk & Kenarlık Seçicileri:** 50 renkli palet + `#HEX` girişi (`Dolgu ▾`, `Renk ▾`, `Sekme Rengi`), 8 seçenekli 4 kenar bağımsız `Kenar ▾` seçicisi, yazı tipi boyutu (`A-`/`A+`), altı çizili (`U` / `Ctrl+U`), `Biçim ▾` sayı biçimi menüsü, 6 görsel **Tablo Teması** & 6 **Hücre Stili** (`Tablo ▾`) ve **Özel Yapıştır ▾** (Yalnızca Değerler / Biçimler / Formüller / Devrik Transpose)
  - **Görünüm, Koruma, Gruplama & Baskı:** `Sabitle ▾` (Üst satır / İlk sütun / Seçime göre / Çöz), `Kılavuz`, `Başlıklar`, `Formüller (Ctrl+\`)`, **Sayfa Koru / Hücre Kilidini Aç**, **Satır Gruplama (`Grupla` / `Aç/Kapa`)**, **Doğrudan Baskı Önizleme (`Yazdır`)**, yakınlaştırma (`%75` / `%100` / `%125`), **Hücre Notları**, **Biçim Boyacısı** (`Boya`), Türkçe duyarsız Bul & Değiştir (`Ctrl+F`/`Ctrl+H`), sağ tık bağlam menüsü ve **Çoklu Çalışma Kitabı Yerel Deposu** (`Kitaplar` — `IndexedDB`)
  - Sanallaştırılmış ızgara (100.000+ satırda sabit düğüm), eksiksiz Undo/Redo, değişken satır yükseklikleri & sütun genişlikleri, dikey + yatay birleştirme, `Kaydır` (Wrap Text), manuel satır/sütun gizle-göster ve çoklu sütun sıralama
- **İleri Analiz, Denetim, Sürüm Farkı & Saf Blood Grafikler:**
  - **Koşullu Biçimlendirme Yöneticisi:** Aktif sayfa kurallarını listeleme, silme ve hızlı ekleme (**Veri Çubuğu**, **Isı Haritası**, **Simge Kümesi `▲●▼`**, **Yinelenenler**, sayı/metin eşikleri)
  - **Ya Öyle Olsaydı 2.0 (What-If, Kasırga, Monte Carlo, Senaryolar & 2D Matris):** Bağımlılık grafiğinden (`DepGraph`) tüm yaprak girdi hücrelerini (sayfa-arası dâhil) otomatik keşfederek etkileşimli **Canlı Kaydırıcılar** (`-%50 .. +%50`, anlık KPI delta, `Uygula`/`Sıfırla`), tek tıkla **Kasırga (Tornado) Duyarlılık Grafiği** (`±%10`/`±%20`/`±%30`), 500 turlu yerel **Monte Carlo Risk Simülasyonu** (`P10`/`P50`/`P90` + olasılık histogramı), **Senaryo Yöneticisi** (`Kötümser`/`Baz`/`İyimser` + `Senaryo Özeti` sayfası) ve **5×5 2D Duyarlılık Matrisi Isı Haritası** (`Duyarlılık Matrisi` sayfası)
  - **Endüstri Mühendisliği Paketi (`Mühendislik`):** Tek tıkla **Pareto 80/20 + ABC Sınıflandırması** (çubuk + kümülatif `%` eğrisi + `%80` çizgisi + `Pareto 80-20` sayfası), **SPC I-MR İstatistiksel Süreç Kontrolü** (CL/UCL/LCL, ±3σ & 7 nokta Nelson ihlali, **Cp / Cpk** yeterlilik indeksleri + `SPC Kontrol` sayfası) ve **Tableau Simplex Doğrusal Programlama (LP Solver)** (optimal karar değişkenleri, atıl kapasite, **Gölge Fiyatlar / Duals** + `LP Çözüm` sayfası)
  - **Yüksek Matematik Laboratuvarı (`Matematik` sekmesi, `core/math_lab.blood`):**
    - **Matris & Lineer Cebir:** Determinant, iz (`Tr`), ölçek-bağımsız rank, koşul sayısı (`κ∞(A)`), devrik (`Aᵀ`), Gauss-Jordan tersi (`A⁻¹`), Wilkinson kaydırmalı Real Schur özdeğerler (`a ± bi` karmaşık çiftler dâhil) ve genişletilmiş `n×(n+1)` seçimden `A·x = b` çözümü + `Matris Sonuç` sayfası
    - **Kalkülüs & Sayısal Analiz:** Özyinelemeli ifade motoru (`-x^2` doğru öncelik, bilimsel gösterim `1e-3`, örtük çarpım `2x`, `sin/cos/tan/asin/acos/tanh/exp/ln/log/log2/sqrt/abs/atan/sinh/cosh/floor/ceil`), düzenlenebilir `[a, b]` aralığı, kutup/tanım kümesi korumalı birleşik Simpson 1/3 integrali, 1. ve 2. merkezî türev, çift kök destekli kök bulucu + etkileşimli vektör eğri/kök çizimi + `Kalkülüs` sayfası
    - **Eğri Uydurma, Regresyon & Çoklu OLS:** Merkezlenmiş/ölçeklenmiş Householder QR ile Doğrusal, Polinom 2°, Polinom 3°, Üstel (`a·e^(bx)`), Logaritmik regresyon (`R²`, `Adj R²`, `Durbin-Watson`, `RMSE`) ve **Çoklu Doğrusal Regresyon (`Çoklu OLS Özeti`)** (`β`, `Std. Hata`, `t-istatistiği`, `p-değeri`, `F-testi`, `Adj R²`, `DW`) + `Regresyon` / `OLS Özet` sayfaları
    - **Sinyal & Diferansiyel Denklemler:** Sıfır dolgulu ve isteğe bağlı **Hann pencereli** Cooley-Tukey **Radix-2 FFT** tek taraflı frekans spektrumu (`FFT Spektrum` sayfası) ve düzenlenebilir `dy/dt = f(t, y)`, `y₀`, `t₁` destekli **4. Derece Runge-Kutta (RK4)** ODE çözücü (`ODE (RK4)` sayfası)
  - **Hedef Ara (Goal Seek / What-If):** Saf Blood sekant çözücü ile aynı sayfa veya sayfa-arası (`Yatirim!B7` ↔ `NakitAkisi!D2`) hedef değeri tek Undo adımında hesaplama
  - **Formül Denetimi (Trace Precedents / Dependents):** Etkin hücrenin kaynaklarını (mavi) ve bağımlı hücrelerini (yeşil) ızgarada canlı vurgulama
  - **Canlı Sütun Veri Profili:** Seçili sütun için doluluk oranı, tekil/sayısal sayım, min/maks/ortalama/medyan, 8 dilimli vektör mini histogram ve en sık değerler
  - **Yerel Anlık Görüntü & Hücre Farkı (Snapshot Diff):** Çalışma sayfası anlık görüntüsü alıp sonradan eklenen (yeşil), değişen (kehribar) ve silinen (kırmızı) hücreleri canlı vurgulama
  - **Veri Araçları & Pivot:** Sütun bazlı **AutoFilter**, **Veri Doğrulama** (`Liste ▾` sabit liste, canlı hücre aralığı `=A2:A10`, sayı aralığı), **Yinelenenleri Kaldır**, **Metni Sütunlara Böl**, canlı `=SUM(...)` genel toplamlı 1D/2D **Pivot Özet Tablo** ve tek tıkla **Pivot Yenile**
  - **9 Türlü Sürüklenebilir Saf Blood Vektör Grafikler:** **Sütun**, **Çizgi**, **Alan**, **Birleşik (Combo — Sütun + İkincil Çizgi)**, **Şelale (Waterfall)**, **Kutu (Box & Whisker)**, **Pasta (Donut)**, **Dağılım** ve **Histogram** + doğrusal regresyon **Eğilim Çizgisi** + bağımsız vektör **`.svg` dışa aktarma**
- **OOXML `.xlsx` Dürüstlüğü, Güvenli IO & Veri Formatları (`io/` & `web/`):**
  - **OOXML 2.0 `.xlsx` & `XlsxImportReport` Dürüstlük Raporu:** Çoklu sayfa veri, formül, stil, sayı biçimi, `1900`/`1904` tarih sistemi, sütun genişliği, özel satır yüksekliği, birleştirilmiş hücreler, bölme dondurma, sekme rengi, sayfa koruması & kilitsiz hücreler, satır grupları, veri doğrulama (`List`/`ListRef`/`NumberRange`), AutoFilter, adlandırılmış aralıklar (`<definedNames>`), koşullu biçimlendirme (`<conditionalFormatting>` + `<dxfs>`/`dxfId` renk stilleri), hücre notları (`xl/commentsN.xml`), `_xlfn.`/`_xlws.`/`_xlpm.` ad alanı uyumu, dinamik dizi önbellek atlama + `xl/metadata.xml` (`XLDAPR`) dışa aktarımı ve `<calcPr fullCalcOnLoad="1"/>`; içe aktarımda grafik, pivot, VBA, dış bağlantı, CSE dizi, gizli sayfa, paylaşımlı formül genişletme, değer uyuşmazlıkları ile OLE/CFB kapsayıcılı şifreli `.xlsx` / eski `.xls` dosyalarını şeffaf biçimde raporlayan **`XlsxImportReport`**
  - **OWASP Güvenli CSV Dışa Aktarımı & CSV / TSV / PDF 1.4:** Negatif ve bilimsel sayıları bozmadan `=`, `+`, `-`, `@`, tam genişlik sürümleri, `\t`/`\r` kaçışı ve zorunlu ayırıcı tırnaklama uygulayan varsayılan **OWASP formül enjeksiyon korumalı CSV dışa aktarımı** + isteğe bağlı ham CSV dışa aktarımı; RFC-4180 (`,`/`;`/`\t` otomatik algılama, UTF-8 BOM) içe aktarma ve çok sayfalı yatay A4 Türkçe karakter destekli PDF 1.4 dışa aktarma
  - **Şifreli `.bsheet` (`BSHEET1`):** Tarayıcıda **asenkron WebCrypto PBKDF2-HMAC-SHA256 (600.000 tur)** + **ChaCha20-Poly1305** (RFC 8439) kimlik doğrulamalı şifreleme, AAD başlık doğrulaması ve KDF tur sınır koruması (`10k..1M`, sıfır sunucu)
  - **Çökme-Güvenli A/B Otomatik Kayıt & Deterministik PWA:** IndexedDB çift yuvalı (A/B) atomik otomatik kayıt ve SHA-256 içerik hash'li deterministik Service Worker önbelleği
  - **Yalnız Şema (Zero-Data) Dışa Aktarımı:** Hücre verilerini dışarı çıkarmadan yalnızca sayfa/sütun şeması ve çıkarılan veri tiplerini üreten saf Blood şema çıkarıcı
  - **LibreOffice `.ods`:** Çoklu sayfa OpenDocument Spreadsheet okuma ve yazma (OpenFormula dönüşümüyle)
  - **SQLite 3 (`.sqlite` / `.db`):** Saf Blood ikili SQLite 3 çoklu tablo okuma ve otomatik çok sayfalı B-tree (`0x05` iç + `0x0d` yaprak) yazma
  - **Apache Parquet (`.parquet`):** `pkg/parquet` (`caps: []`) ile sıkıştırılmış (Uncompressed/Snappy/Zstd/Gzip) sütunsal analiz ve satır grubu inceleme
  - **JSON / NDJSON (`.json`, `.ndjson`):** Otomatik şema çıkarımlı okuma ve dışa aktarma
  - **Markdown Tablo (`.md`):** Seçili aralığı tek tıkla GFM Markdown tablosu olarak panoya kopyalama

## Performans (Gerçek Wasm Ölçümleri, 0 import)

Doğrulanmış `dist/surface.wasm` (`wasm32-unknown-unknown`, `caps: []`, `0` Wasm import) ölçümleri:

- **`50k` CSV içe aktarma:** `245.6 ms`
- **`100k` CSV içe aktarma:** `560.2 ms`
- **`50k` satırda tek hücre düzenleme:** `0.05 ms`
- **`50k` sparse `SUM+SUMIF` değerlendirmesi:** `80.4 ms`
- **`600k` WebCrypto KDF (`PBKDF2-HMAC-SHA256`):** `147.4 ms`

## Derleme ve Çalıştırma (Windows)

Gereksinimler: Blood `0.0.23` ve LLVM (`clang`, `wasm-ld`).

```powershell
# Tek komutluk tam doğrulama kapısı (check, lint, VM testleri, PWA derlemesi, SW hash, verify-wasm)
.\scripts\verify-all.ps1

# Ek test ve performans paketleri (işkence/fuzz, canlı tarayıcı E2E, benchmark)
node .\scripts\torture-wasm.mjs
node .\scripts\e2e-browser.mjs
node .\scripts\bench-wasm.mjs

# Yerel sunucuyu başlat (http://127.0.0.1:8787)
.\scripts\serve.ps1

# Yerel Windows GPU Masaüstü Uygulaması (dist/bloodsheet.exe — D3D12 + DirectWrite, 0 harici DLL)
.\scripts\build-desktop.ps1
.\dist\bloodsheet.exe rapor.xlsx
.\scripts\test-desktop.ps1
```

## Kısayollar

- **Ok tuşları / `Ctrl+Ok` / `Tab` / `Shift+Tab` / `PageUp` / `PageDown` / `Home` / `End`:** Hücre gezintisi ve blok atlama
- **Fare tekerleği / `Shift + Tekerlek` / yatay & dikey kaydırma çubukları:** Dikey ve yatay kaydırma
- **`Shift + Ok tuşları`, `Shift + Tık`, `Ctrl+A` veya fare sürükleme:** Aralık / tümünü seçimi
- **Sağ tık / `Shift + F10`:** Bağlam menüsü (Kes, Kopyala, Yapıştır, Özel Yapıştır, Satır/Sütun, Sırala, Biçim, Pivot)
- **Çift tık, `F2` veya doğrudan harf/rakam/`=`:** Hücre içi düzenleme (`↑`/`↓`/`Tab` ile formül tamamlama, fareyle tıkla/sürükle referans ekleme)
- **`Enter` / `Escape`:** Onayla / iptal et · **`Delete` / `Backspace`:** Temizle
- **`Ctrl+B` / `Ctrl+I` / `Ctrl+U`:** Kalın / İtalik / Altı Çizili · **`Ctrl+D` / `Ctrl+R` / `Ctrl+E`:** Aşağı / Sağa / Hızlı Doldur (Flash Fill)
- **`Ctrl+\``:** Formülleri Göster · **`Ctrl+F` / `Ctrl+H`:** Bul & Değiştir
- **`Ctrl+Z` / `Ctrl+Y`:** Geri al / İleri al · **`Ctrl+X` / `Ctrl+C` / `Ctrl+V`:** Kes / Kopyala / Yapıştır
- **`Ctrl+O` / `Ctrl+S`:** Yerel dosya aç / CSV kaydet

## Lisans

BloodSheet çekirdeği [GNU AGPL-3.0 Lisansı](LICENSE) altında açık kaynaklıdır (açık çekirdek / ticari çift lisans seçeneğiyle).
