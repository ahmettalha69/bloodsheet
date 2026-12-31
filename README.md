<p align="center"><img src="docs/logo.svg" alt="BloodSheet logosu" width="92"></p>

<h1 align="center">BloodSheet</h1>

<p align="center">
  <b>Verileriniz cihazınızdan çıkmadan çalışan, Blood çekirdekli yerel elektronik tablo ve veri analiz uygulaması.</b><br>
  WebAssembly PWA · Yerel Windows GPU · <code>.xlsx</code> · <code>.ods</code> · <code>.csv</code> · <code>.sqlite</code> · <code>.parquet</code> · <code>.pdf</code> &nbsp;—&nbsp; sunucusuz, çevrimdışı.
</p>

<p align="center">
  <a href="https://github.com/ahmettalha69/bloodsheet/actions/workflows/ci.yml"><img src="https://github.com/ahmettalha69/bloodsheet/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="workspace.blood"><img src="https://img.shields.io/badge/Blood-0.0.23-be123c.svg" alt="Blood 0.0.23"></a>
  <a href="scripts/verify-wasm.mjs"><img src="https://img.shields.io/badge/a%C4%9F%20eri%C5%9Fimi-yok%20(0%20import)-0f766e.svg" alt="ağ erişimi yok"></a>
  <a href="workspace.blood"><img src="https://img.shields.io/badge/harici%20ba%C4%9F%C4%B1ml%C4%B1l%C4%B1k-0-0f766e.svg" alt="harici bağımlılık 0"></a>
  <a href="https://github.com/ahmettalha69/bloodsheet/releases"><img src="https://img.shields.io/badge/s%C3%BCr%C3%BCm-v0.2.0-1d4ed8.svg" alt="sürüm v0.2.0"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/lisans-GNU%20AGPL--3.0-15803d.svg" alt="Lisans: GNU AGPL-3.0"></a>
</p>

<p align="center">
  <b><a href="https://ahmettalha69.github.io/bloodsheet/">Web Sitesi</a></b> &nbsp;·&nbsp;
  <b><a href="https://ahmettalha69.github.io/bloodsheet/app/">Tarayıcıda Hemen Aç (Canlı PWA)</a></b> &nbsp;·&nbsp;
  <b><a href="https://github.com/ahmettalha69/bloodsheet/releases/latest">Windows İçin İndir (bloodsheet.exe)</a></b>
</p>

<p align="center">
  <a href="#örnek-akış">Örnek akış</a> ·
  <a href="#hızlı-başlangıç">Hızlı başlangıç</a> ·
  <a href="#ekran-görüntüleri">Ekran görüntüleri</a> ·
  <a href="#özellikler">Özellikler</a> ·
  <a href="#desteklenen-dosya-formatları">Formatlar</a> ·
  <a href="#güvenlik-ilkeleri">Güvenlik</a> ·
  <a href="#performans">Performans</a> ·
  <a href="#sınırlar">Sınırlar</a> ·
  <a href="#english">English</a>
</p>

<p align="center">
  <img src="docs/hero.png" alt="BloodSheet: Satışlar çalışma sayfasında canlı veri çubukları ve Ya Öyle Olsaydı (What-If 2.0) 2D Duyarlılık Matrisi ısı haritası" width="900">
</p>

> 🔒 **Verileriniz cihazınızdan çıkmaz.** Sunucu, hesap, telemetri, bulut API'si ya da makro motoru yok.
> Bu yalnızca bir iddia değil: GitHub Actions [CI hattı](.github/workflows/ci.yml) her commit'te
> [`scripts/verify-wasm.mjs`](scripts/verify-wasm.mjs) ile derlenen `surface.wasm` ikilisinin **0 Wasm import**
> taşıdığını, [`scripts/e2e-browser.mjs`](scripts/e2e-browser.mjs) ile de canlı tarayıcıda **0 harici ağ isteği**
> yapıldığını otomatik denetler.

Finansal model, üretim hattı ölçümleri, fatura dökümü ya da şirket içi SQL analizi yaparken verilerinizi bir bulut
tablo servisine yüklemek istemiyorsunuz; öte yandan tarayıcıda anında açılan, büyük `.xlsx` / `.csv` / `.sqlite` /
`.parquet` dosyalarını tek yerde işleyebilen hızlı ve güvenli bir araç arıyorsunuz.

**BloodSheet**'in çekirdek formül motoru, dosya çözücüleri, SQL/Pivot/Matematik/IE motorları ve arayüz düzeni
**saf Blood** (53 dosya · 45.000+ satır) ile yazılmıştır; tarayıcı tarafında WebGPU/Canvas 2D, WebCrypto ve
IndexedDB erişimi için ince bir JavaScript köprüsü (`host/`), Windows masaüstünde ise yerel dosya diyaloğu için
tek bir C köprüsü (`desktop/win_bridge.c`) kullanılır. Aynı Blood kod tabanı hem çevrimdışı WebAssembly PWA
(`surface.wasm`) hem de sıfır harici DLL'li yerel Windows GPU uygulaması (`bloodsheet.exe`) olarak derlenir.

- **Sıfır ağ, sıfır makro, sıfır npm.** Çekirdek, dosya çözücüler ve web paketi `caps: []` yetki izolasyonuyla derlenir; VBA/`eval` bulunmaz.
- **Modern formül ve dinamik dizi motoru.** 190+ fonksiyon + Türkçe takma adlar (`TOPLA`, `EĞER`, `DÜŞEYARA`, `ÇOKETOPLA`, `ÇAPRAZARA`, `FAİZORANI`, `ETKİN`, `YILORAN`), dinamik diziler (`FILTER`, `SORT`, `SORTBY`, `UNIQUE`, `SEQUENCE`, `RANDARRAY`, `VSTACK`, `HSTACK`, `LET`, `A1#`, skaler dizi yayılımı, `50.000` hücre taşma sınırı) ve 100.000+ satırda akıcı sanallaştırılmış ızgara.
- **Tek araçta BI + Mühendislik + Finans + Matematik.** Sayfalar arası yerel SQL 2.0 (`WITH` CTE / `CASE WHEN` / `JOIN` / `GROUP BY` / çoklu `ORDER BY` + `NULLS FIRST|LAST`), canlı yenilenen 2D Pivot, What-If 2.0 (Kaydırıcı/Kasırga/Monte Carlo/2D Matris/Hedef Ara), Pareto 80/20, SPC I-MR & `Xbar-R` (`Cp`/`Cpk`/`Pp`/`Ppk`), genel 2-Faz Simplex LP Solver (`<=`/`>=`/`=`, Max/Min, sayfadan model okuma), Matris/Schur özdeğer, Kalkülüs, Çoklu OLS, FFT ve RK4 ODE.
- **Dürüst `.xlsx` ve çoklu format.** `XlsxImportReport` ile atlanan makro/grafik/pivot veya önbellek farklarını gizlemeden raporlar; `.ods`, `.sqlite`, `.parquet`, `.pdf`, `.json`, OWASP korumalı `.csv`, **Yalnız Şema (Zero-Data)** `.json` ve şifreli `.bsheet` destekler.
- **Çökme-güvenli ve çevrimdışı.** IndexedDB çift yuvalı (A/B) atomik otomatik kayıt ve SHA-256 içerik hash'li Service Worker ile internet kesilse de çalışmaya devam eder.

---

## Örnek akış

Yerel bir operasyon çalışma kitabında (`Siparisler`, `Musteriler`, `Urunler` sayfaları) verileri buluta yüklemeden uçtan uca analiz:

1. **Çok tablolu yerel SQL (`Veri → SQL`):**

```sql
SELECT m.bolge, u.kategori, COUNT(*) AS siparis, SUM(s.tutar) AS ciro
FROM Siparisler s
INNER JOIN Musteriler m ON s.musteri_id = m.id
INNER JOIN Urunler u ON s.urun_id = u.id
WHERE s.durum = 'Teslim'
GROUP BY m.bolge, u.kategori
HAVING SUM(s.tutar) > 50000
ORDER BY ciro DESC
```

2. **2D Pivot & Sütun Profili:** Oluşan `SQL Sonuç` sayfasından tek tıkla **2D Pivot** (Satır: `bolge`, Sütun: `kategori`, Değer: `TOPLA(ciro)`) ve **Sütun Profili** (doluluk, çeyrekler, 8 dilimli histogram) üretin; kaynak veri değiştiğinde **Pivot Yenile** ile anında güncelleyin.
3. **Grafik & Güvenli Çıktı:** Özet tablodan **Birleşik grafik** veya **Pareto 80/20** çıkarıp `.svg`, `.pdf`, `.xlsx` ya da OWASP korumalı `.csv` olarak kaydedin.

---

## Hızlı başlangıç

### 1. Tarayıcıda hemen kullan (kurulumsuz)

[Canlı PWA uygulamasını](https://ahmettalha69.github.io/bloodsheet/app/) (veya [ürün web sitesini](https://ahmettalha69.github.io/bloodsheet/)) açın. İlk yüklemeden sonra çevrimdışı olarak cihazınıza kurulabilir; hiçbir dosya sunucuya gönderilmez.

### 2. Windows masaüstü uygulaması (`bloodsheet.exe`)

1. [Son sürümden](https://github.com/ahmettalha69/bloodsheet/releases/latest) **`bloodsheet-v0.1.0-windows-x64.exe`** dosyasını indirin (`5.1 MB`, kurulum ve harici DLL gerekmez).
2. Çift tıklayarak açın ya da doğrudan bir dosya ile başlatın:

```powershell
.\bloodsheet-v0.1.0-windows-x64.exe rapor.xlsx
```

> İlk açılışta Windows SmartScreen uyarısı çıkabilir; imzasız yeni açık kaynak uygulamalarda olağandır (**"Ek bilgi → Yine de çalıştır"**). İndirdiğiniz dosyanın bütünlüğünü sürümdeki `SHA256SUMS.txt` dosyasıyla doğrulayabilirsiniz.

### 3. Kaynak koddan derleme (Windows)

Gereksinimler: **Blood `0.0.23`** ve **LLVM** (`clang`, `wasm-ld`).

```powershell
# Tam doğrulama kapısı (check, 0 lint, VM testleri, PWA derlemesi, SW hash, verify-wasm)
.\scripts\verify-all.ps1

# Yerel PWA sunucusu (http://127.0.0.1:8787)
.\scripts\serve.ps1

# Yerel Windows GPU masaüstü uygulaması (D3D12 + DirectWrite, 0 harici DLL)
.\scripts\build-desktop.ps1
.\scripts\test-desktop.ps1

# Ek test ve performans paketleri (fuzz/işkence, canlı tarayıcı E2E, benchmark)
node .\scripts\torture-wasm.mjs
node .\scripts\e2e-browser.mjs
node .\scripts\bench-wasm.mjs
```

---

## Ekran görüntüleri

*Aşağıdaki tüm ekran görüntüleri uydurma verilerle doğrudan canlı `dist/` arayüzünden alınmıştır.*

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/math-lab.png" alt="Yüksek Matematik Laboratuvarı: Kalkülüs eğrisi, belirli integral alanı ve kök tespiti"><br>
      <sub><b>Yüksek Matematik Laboratuvarı</b> — Kalkülüs, Matris (Schur/Ters), Çoklu OLS, FFT ve RK4 ODE</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/ie-pack.png" alt="Endüstri Mühendisliği Paketi: SPC I-MR kontrol grafiği, ±3σ ve Nelson ihlali, Cp/Cpk"><br>
      <sub><b>Endüstri Mühendisliği Paketi</b> — SPC I-MR (<code>Cp</code>/<code>Cpk</code>), Pareto 80/20 + ABC ve Simplex LP</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/data-profile.png" alt="Canlı Sütun Veri Profili: 1550 satırda doluluk, tekil sayım, histogram ve en sık değerler"><br>
      <sub><b>Canlı Sütun Profili &amp; BI</b> — 8 dilimli histogram, çeyrekler, SQL JOIN ve 2D Pivot</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/charts-ui.png" alt="9 Türlü Saf Blood Vektör Grafik: Birleşik sütun-çizgi grafiği ve SVG dışa aktarım"><br>
      <sub><b>9 Türlü Saf Blood Grafikler</b> — Sütun, Çizgi, Alan, Birleşik, Şelale, Kutu, Pasta, Dağılım, Histogram + <code>.svg</code></sub>
    </td>
  </tr>
</table>

---

## Mimari ve veri izolasyonu

```
  Yerel Dosyalar (.xlsx / .ods / .csv / .sqlite / .parquet / .json / .bsheet)
                                  │
                                  ▼  (dosya cihazdan çıkmaz)
 ┌───────────────────────────────────────────────────────────────────────────┐
 │  BloodSheet Çekirdeği  —  Saf Blood  ·  caps: []  ·  0 Wasm import        │
 │                                                                           │
 │   core/  Formül 2.0 · Dinamik Diziler · DAG · SQL · Pivot · What-If ·     │
 │          IE Paketi (Pareto / SPC / LP) · Matematik Lab (Schur/OLS/FFT)    │
 │   io/    OOXML 2.0 · ODS · OWASP CSV · PDF 1.4 · SQLite · Parquet · JSON  │
 │   web/   Sanallaştırılmış Izgara · Ribbon · Vektör Grafikler · Undo/Redo  │
 └───────────────────────────────┬───────────────────────┬───────────────────┘
                                 │                       │
                                 ▼                       ▼
                 WebAssembly PWA (dist/)      Yerel Masaüstü (bloodsheet.exe)
             WebGPU / Canvas 2D · IndexedDB       D3D12 + DirectWrite (0 DLL)
             CSP connect-src 'self' · 0 ağ       Doğrudan yerel dosya aç/kaydet
```

> **Dil notu:** Çekirdek motor, dosya çözücüler ve kullanıcı arayüzü **53 `.blood` dosyası (`1,85 MB`, 45.000+ satır)** ile saf Blood dilinde yazılmıştır; `host/` yalnızca ince WebGPU/Canvas 2D tarayıcı köprüsünü, `desktop/` ise Win32 dosya diyaloğu köprüsünü içerir. GitHub Linguist `.blood` uzantısını henüz resmî dil listesine eklemediği için yardımcı betikler ve köprü dosyaları `.gitattributes` üzerinden ayrılmıştır.

---

## Özellikler

| Alan | Kapsam |
|---|---|
| **Formül Motoru 2.0** | 190+ fonksiyon + Türkçe takma adlar (`TOPLA`, `ORTALAMA`, `EĞER`, `ETOPLA`, `ÇOKETOPLA`, `DÜŞEYARA`, `ÇAPRAZARA`, `İNDİS`, `KAÇINCI`, `FAİZORANI`, `ETKİN`, `YILORAN`), Türkçe `UPPER`/`LOWER`, `A:A`/`1:1` tam referanslar, `A1#` taşma aralığı (`50.000` hücre sınırı), `LET` (dizi/spill), `INDIRECT`, `OFFSET`, `FILTER`, `SORT`, `SORTBY`, `UNIQUE`, `SEQUENCE`, `RANDARRAY`, `VSTACK`/`HSTACK`, `SPLIT`, `TOCOL`/`TOROW`, `TAKE`/`DROP`, skaler dizi yayılımı, `MINVERSE`/`MMULT`/`MDETERM`, `SPARKLINE`, doğrusal zamanlı `REGEX*`, tam finans seti (`PMT`/`PV`/`FV`/`NPV`/`IRR`/`XNPV`/`XIRR`/`RATE`/`NPER`/`IPMT`/`PPMT`/`CUMIPMT`/`CUMPRINC`/`EFFECT`/`NOMINAL`/`MIRR`/`SLN`/`DB`/`DDB`/`YEARFRAC`/`DAYS360`), karmaşık sayılar (`COMPLEX(..., "j")`, `IM*`), 15 basamak `NORM.DIST`/`NORM.INV` + tam dağılım ailesi (`T.*`, `F.*`, `CHISQ.*`, `LOGNORM.*`, `EXPON.DIST`, `WEIBULL.DIST`, `GAMMA.*`, `GAMMALN`, `BETA.DIST`, `BINOM.*`, `POISSON.DIST`, `HYPGEOM.DIST`, `NEGBINOM.DIST`, `ERF`/`ERFC`, `FACT`, `LOG2`), 1900 & 1904 tarih sistemleri ve Adlandırılmış Aralıklar. |
| **Yerel İlişkisel SQL 2.0 & Pivot** | Çalışma sayfaları arasında `WITH` CTE, `SELECT [DISTINCT]`, `CASE WHEN ... THEN ... ELSE ... END`, `SUM(CASE WHEN ...)`, `INNER/LEFT JOIN`, `WHERE (IS NULL / IN / LIKE / CONTAINS)`, `GROUP BY`, `HAVING`, çoklu `ORDER BY ... NULLS FIRST|LAST`, `LIMIT` sorguları (`SQL Sonuç` sayfasına temiz başlıklarla aktarım), canlı `=SUM(...)` genel toplamlı 1D/2D Pivot Tablo ve tek tıkla **Pivot Yenile**. |
| **Ya Öyle Olsaydı 2.0 & Denetim** | Bağımlılık grafiğinden yaprak girdileri geçişli keşfeden **Canlı Kaydırıcılar**, **Kasırga (Tornado)** grafiği, 500 turlu yerel **Monte Carlo** (`P10`/`P50`/`P90`), **Senaryo Yöneticisi**, **5×5 2D Duyarlılık Matrisi** ısı haritası, sayfa-arası **Hedef Ara (Goal Seek)**, **Formül Denetimi** (Precedents/Dependents), **Anlık Görüntü Farkı (Snapshot Diff)** ve **Canlı Sütun Profili**. |
| **Endüstri Mühendisliği Paketi** | Tek tıkla **Pareto 80/20 + ABC** sınıflandırması (formülsüz özet satırı korumalı), **SPC I-MR & `Xbar-R (n=1..5)`** (`CL`/`UCL`/`LCL`, `±3σ` ve Nelson eğilim/nokta ayrımı, `Cp`/`Cpk`/`Pp`/`Ppk`) ve genel **2-Faz Simplex LP Solver** (`<=`/`>=`/`=`, Max/Min, Uygunsuz/Sınırsız tespiti, aktif sayfadan model okuma, atıl kapasite ve Gölge Fiyatlar / Duals). |
| **Yüksek Matematik Laboratuvarı** | **Matris:** Determinant, iz, rank, `κ∞`, Gauss-Jordan tersi `A⁻¹`, Wilkinson Real Schur karmaşık özdeğerler (`a ± bi`), `A·x = b`. **Kalkülüs:** Kutup korumalı Simpson 1/3 integrali, 1./2. türev, çift kök bulucu. **Regresyon:** Householder QR Doğrusal/Pol 2°/Pol 3°/Üstel/Log + **Çoklu OLS** (`β`, SE, `t`, `p`, `F`, `Adj R²`, `DW`). **Sinyal & ODE:** Hann pencereli Radix-2 **FFT** ve 4. derece **Runge-Kutta (RK4)**. |
| **Ofis UX & Görselleştirme** | 5 sekmeli Ribbon (`Giriş · Ekle · Veri · Matematik · Görünüm`), hücre içi düzenleme, formül çubuğu ve hücre içinde fareyle mavi boyayıp kısmi kopyalama, formül tamamlama + 4 renkli referans vurgusu, 50 renkli palet, 8 kenarlık, **Özel Yapıştır**, **Hızlı Doldur (`Ctrl+E`)**, **AutoFilter**, **Veri Doğrulama**, **Koşullu Biçimlendirme Yöneticisi** (Veri Çubuğu, Isı Haritası, Simge Kümesi `▲●▼`), **Sayfa Koru**, **Satır Gruplama**, **Baskı Önizleme**, 9 türlü vektör grafik + `.svg` dışa aktarım ve açık/koyu tema. |

---

## Desteklenen dosya formatları

| Format | Okuma | Yazma | Notlar |
|---|:---:|:---:|---|
| **Excel (`.xlsx`)** | ✅ | ✅ | Çoklu sayfa, formül, stil, `1900`/`1904` tarih, birleştirme, bölme dondurma, koruma, satır grubu, doğrulama, AutoFilter, adlandırılmış aralık, `<dxfs>` koşullu biçimlendirme, hücre notları ve dürüst **`XlsxImportReport`**. |
| **LibreOffice (`.ods`)** | ✅ | ✅ | Çoklu sayfa OpenDocument + OpenFormula dönüşümü. |
| **CSV / TSV (`.csv`, `.tsv`)** | ✅ | ✅ | UTF-8 BOM + `,`/`;`/`\t` otomatik algılama; varsayılan **OWASP formül enjeksiyon korumalı** dışa aktarım + isteğe bağlı ham CSV. |
| **PDF 1.4 (`.pdf`)** | — | ✅ | Çok sayfalı yatay A4, Türkçe karakter destekli vektör tablo raporu. |
| **SQLite 3 (`.sqlite`, `.db`)** | ✅ | ✅ | Saf Blood ikili okuyucu + çok sayfalı B-tree (`0x05`/`0x0d`) yazıcı. |
| **Apache Parquet (`.parquet`)** | ✅ | — | Sütunsal özet (`Parquet Analiz`, `Satır Grupları` — Uncompressed/Snappy/Zstd/Gzip) + sıkıştırmasız `PLAIN` satır düzeyi okuma (`Parquet Veri`, `50.000` satıra kadar, `caps: []`). |
| **JSON / NDJSON (`.json`, `.ndjson`)** | ✅ | ✅ | Otomatik şema çıkarımlı içe aktarım (metinlerdeki `=` ifadeleri formül olarak çalıştırılmaz). |
| **Yalnız Şema (`-sema.json`)** | — | ✅ | **Zero-Data** dışa aktarım: ham hücre verisi çıkarmadan yalnızca sayfa/sütun şeması ve veri tiplerini üretir. |
| **Şifreli `.bsheet`** | ✅ | ✅ | Tarayıcıda asenkron **WebCrypto PBKDF2-HMAC-SHA256 (600.000 tur)** + **ChaCha20-Poly1305** (AAD doğrulamalı). |
| **Markdown (`.md`)** | — | ✅ | Seçili aralığı tek tıkla GFM Markdown tablosu olarak panoya kopyalar. |

---

## Güvenlik ilkeleri

- **Sıfır ağ ve sıfır harici çağrı:** `core`, `io`, `web` paketleri `caps: []` ile derlenir; `dist/surface.wasm` **0 Wasm import** içerir ve `host/index.html` sıkı CSP (`default-src 'self'; connect-src 'self'; object-src 'none';`) uygular.
- **Makro ve `eval` yok:** VBA, eklenti veya dinamik kod yürütme desteklenmez; untrusted dosya anahtarlarında HashDoS korumalı `std.SecureMap` kullanılır; XML çözücüsü dış varlık (XXE) yüklemez.
- **Formül enjeksiyonu koruması:** JSON, XLSX, ODS, SQLite ve boşluk-önekli CSV dizgelerindeki `=` ifadeleri canlı formül olarak çalıştırılmaz; Güvenli CSV dışa aktarımı negatif/bilimsel sayıları bozmadan `=`, `+`, `-`, `@`, `\t`, `\r` ve tam genişlik sürümlerini korur.
- **Zero-Data şema çıkarımı:** `Dışa Aktar ▾ → Yalnız Şema (Zero-Data)` gerçek hücre değerlerini asla dışarı sızdırmadan yalnızca yapısal şemayı dışa aktarır.

---

## Performans

Doğrulanmış `dist/surface.wasm` (`wasm32-unknown-unknown`, `caps: []`, `0` import) ölçümleri ([`scripts/bench-wasm.mjs`](scripts/bench-wasm.mjs)):

| İşlem | Süre |
|---|---:|
| `50.000` satır CSV içe aktarma | `245.6 ms` |
| `100.000` satır CSV içe aktarma | `560.2 ms` |
| `50.000` satırda tek hücre düzenleme | `0.05 ms` |
| `50.000` satırda seyrek `SUM` + `SUMIF` | `80.4 ms` |
| `600.000` tur WebCrypto PBKDF2-HMAC-SHA256 | `147.4 ms` |

---

## Klavye kısayolları

| Kısayol | İşlev |
|---|---|
| `Oklar` · `Ctrl+Ok` · `Tab` · `Home` · `Ctrl+Home` · `End` · `PgUp`/`PgDn` | Hücre gezintisi, akıllı blok atlama ve `A1`'e dönüş |
| `Shift+Ok` · `Shift+Tık` · `Ctrl+A` · Fare sürükleme | Aralık / tümünü seçme |
| `Çift tık` · `F2` · Doğrudan yazma | Hücre içi düzenleme (`↑`/`↓`/`Tab` formül tamamlama) |
| `Sağ tık` · `Shift+F10` | Bağlam menüsü (Kes/Kopyala/Özel Yapıştır/Satır-Sütun/Sırala/Pivot) |
| `Ctrl+B` · `Ctrl+I` · `Ctrl+U` | Kalın · İtalik · Altı çizili |
| `Ctrl+D` · `Ctrl+R` · `Ctrl+E` | Aşağı doldur · Sağa doldur · Hızlı Doldur (Flash Fill) |
| `Ctrl+\`` | Formülleri Göster / Gizle |
| `Ctrl+F` · `Ctrl+H` | Türkçe duyarsız Bul & Değiştir |
| `Ctrl+Z` · `Ctrl+Y` | Geri al · İleri al |
| `Ctrl+O` · `Ctrl+S` | Yerel dosya aç · CSV kaydet |

---

## Sınırlar

- **Makro / VBA / eski `.xls` ve şifreli `.xlsx`:** Güvenlik gereği VBA makroları çalıştırılmaz; eski ikili `.xls` ve şifreli `.xlsx` (OLE/CFB) dosyaları açılmaz ve `XlsxImportReport` bunu açıkça bildirir.
- **Excel grafik ve Pivot içe aktarımı:** Mevcut `.xlsx` içindeki gömülü Excel grafikleri, haricî veri bağlantıları ve PivotTable tanımları veri güvenliği için sessizce atlanmak yerine `XlsxImportReport` ile kullanıcıya raporlanır; BloodSheet içinde kendi grafik ve Pivot tablolarınızı doğrudan oluşturabilirsiniz.
- **İnternet tabanlı fonksiyonlar:** `WEBSERVICE`, `STOCKHISTORY` veya haricî URL çeken fonksiyonlar sıfır-ağ ilkesi gereği yoktur.
- **Tek cihaz / yerel depolama:** Gerçek zamanlı çoklu kullanıcı eşzamanlaması yoktur; dosyalar yerel diskinizde ve tarayıcı `IndexedDB` deposunda kalır.
- **Pre-alpha dil ve araç zinciri:** Blood `0.0.23` geliştirme aşamasındadır; kritik finansal veya resmî raporlarda çıktıları her zaman kontrol edin.
- **Kod modülerliği (süren çalışma):** Finans (`core/finance_funcs.blood`), istatistik (`core/stat_funcs.blood`) ve formül kataloğu (`core/func_catalog.blood`) ayrıştırıldı; büyük arayüz dağıtıcılarının (`web/update.blood`, `web/view.blood`) daha da bölünmesi sonraki sürümlerin yol haritasındadır.

---

## English

**BloodSheet** is a local-first, offline-capable spreadsheet and data analysis suite whose core formula engine, file codecs, SQL/Pivot/IE/Math engines, and UI layout are written in pure **Blood** (53 files, 45,000+ lines, `caps: []`), paired with a thin WebGPU/Canvas 2D browser host (`host/`) and a Win32 C file-dialog bridge (`desktop/win_bridge.c`). It compiles to both a zero-import WebAssembly PWA (`surface.wasm`, zero external network requests verified in CI) and a standalone zero-DLL native Windows GPU desktop app (`bloodsheet.exe`, D3D12 + DirectWrite). It includes 190+ spreadsheet functions with scalar array broadcasting, dynamic arrays up to 50,000 spill cells (`LET`, `FILTER`, `SORT`, `SORTBY`, `UNIQUE`, `SEQUENCE`, `RANDARRAY`, `VSTACK`/`HSTACK`, `A1#`, `SPARKLINE`), full corporate finance (`RATE`/`NPER`/`IPMT`/`PPMT`/`CUMIPMT`/`CUMPRINC`/`EFFECT`/`NOMINAL`/`MIRR`/`SLN`/`DB`/`DDB`/`YEARFRAC`/`DAYS360`) and statistical distributions (`F.INV`/`CHISQ.INV`/`LOGNORM`/`EXPON`/`WEIBULL`/`GAMMA`/`BETA`/`BINOM.INV`/`HYPGEOM`/`NEGBINOM`/`ERF`), an in-memory multi-table SQL 2.0 engine (`WITH` CTE, `CASE WHEN`, `INNER`/`LEFT JOIN`, `GROUP BY`, `HAVING`, multi-column `ORDER BY` with `NULLS FIRST/LAST`), live-refresh 2D Pivot Tables, What-If 2.0 (sliders, Tornado, Monte Carlo, scenarios, 2D sensitivity heatmap, cross-sheet Goal Seek), an Industrial Engineering pack (Pareto 80/20 + ABC, SPC I-MR & `Xbar-R` with `Cp`/`Cpk`/`Pp`/`Ppk`, general 2-Phase Simplex LP Solver with `<=`/`>=`/`=`, Max/Min, and sheet-table reading), a Higher Math Lab (Schur complex eigenvalues, Calculus, Multi-OLS, Radix-2 FFT, RK4 ODE), and pure-Blood codecs for `.xlsx` (with `XlsxImportReport`), `.ods`, OWASP-safe `.csv`, `.pdf`, `.sqlite`, row-level + summary `.parquet`, `.json`, Zero-Data schema export, and WebCrypto PBKDF2 + ChaCha20-Poly1305 `.bsheet` encryption. Licensed under **GNU AGPL-3.0**.

---

## Lisans

BloodSheet açık kaynak çekirdeği [GNU AGPL-3.0](LICENSE) lisansı altında yayımlanır.
