# BloodSheet

%100 **Blood** (`pkg/ui` + `pkg/ui/web` + `wasm32-unknown-unknown`) ile yerelde çalışan, sunucusuz, çevrimdışı (PWA) web tablo uygulaması.

## Özellikler

- **Yerel ve izole çalışma:** Tüm Blood workspace paketleri `caps: []` ile derlenir; sıfır Wasm import, sıfır harici ağ isteği (`connect-src 'self'`), makro/VBA/`eval` yok.
- **Formül ve hesaplama motoru (`core/`):**
  - A1/AA1/`$A$1` koordinat ve aralık ayrıştırma
  - Operatör önceliği (`^`, tekli `-/+`, `* /`, `+ -`, `&`, `= <> < <= > >=`)
  - 24+ fonksiyon + Türkçe takma adlar: `SUM`/`TOPLA`, `AVERAGE`/`AVG`/`ORTALAMA`, `MIN`, `MAX`/`MAK`, `COUNT`/`SAY`, `COUNTA`, `IF`/`EĞER`, `AND`/`VE`, `OR`/`VEYA`, `NOT`/`DEĞİL`, `IFERROR`/`EĞERHATA`, `ROUND`/`YUVARLA`, `ABS`/`MUTLAK`, `FLOOR`/`TABANAYUVARLA`, `CEIL`/`TAVANAYUVARLA`, `SQRT`/`KAREKÖK`, `POWER`/`KUVVET`, `LEN`/`UZUNLUK`, `CONCAT`/`BİRLEŞTİR`, `UPPER`/`BÜYÜKHARF`, `LOWER`/`KÜÇÜKHARF`, `TRIM`/`KIRP`, `VLOOKUP`/`DÜŞEYARA`, `XLOOKUP`/`ÇAPRAZARA`
  - `std.SecureMap` tabanlı sparse grid ve artımlı DAG bağımlılık grafı (`#CYCLE!` tespiti ve otomatik kurtarma)
  - Çoklu sayfa (`Sayfa1!A1`), sınırlı `Undo`/`Redo`, sütun sıralama (`A→Z` / `Z→A`), satır ekle/sil, TSV pano kopyala/yapıştır
- **CSV / TSV ve `.xlsx` (OOXML) desteği (`io/`):**
  - `pkg/csv` ile RFC-4180 CSV/TSV okuma/yazma, `,` / `;` (Türkçe Excel) / `\t` otomatik ayırıcı algılama, UTF-8 BOM temizleme ve opsiyonel formül enjeksiyon koruması
  - `pkg/zip` + `pkg/xml` ile saf Blood çoklu sayfa `.xlsx` okuma ve yazma (formüller, paylaşılan metinler, Türkçe UTF-8, zip-bomb sınırları, XXE korumalı)
- **%100 Blood Arayüz & PWA (`web/` + `host/`):**
  - Sanallaştırılmış (virtualized) ızgara penceresi (10.000+ satırda sabit düğüm sayısı)
  - Formül çubuğu (`ui.TextField` + DOM IME köprüsü ile Türkçe `ğ, ü, ş, ı, İ, ö, ç` desteği)
  - Koyu/Açık tema, sürükle-bırak yerel CSV açma, yerel CSV indirme, çevrimdışı Service Worker

## Derleme ve Çalıştırma (Windows)

Gereksinimler: Blood `0.0.23` ve LLVM (`clang`, `wasm-ld`).

```powershell
# Tür denetimi ve birim testleri
blood check
blood test --engine vm core
blood test --engine vm io

# Wasm + PWA paketini dist/ klasörüne üret
.\scripts\build-web.ps1

# Yerel sunucuyu başlat (http://127.0.0.1:8787)
.\scripts\serve.ps1
```

## Kısayollar

- **Ok tuşları / `Tab` / `Shift+Tab` / `PageUp` / `PageDown` / `Home` / `End`:** Hücre gezintisi
- **`Shift + Ok tuşları`:** Aralık seçimi
- **`F2`:** Formül çubuğuna odaklan
- **`Enter` / `Escape`:** Düzenlemeyi uygula / iptal et
- **`Delete` / `Backspace`:** Seçili hücreleri temizle
- **`Ctrl+Z` / `Ctrl+Y`:** Geri al / İleri al
- **`Ctrl+C` / `Ctrl+V`:** TSV pano kopyala / yapıştır
- **`Ctrl+O` / `Ctrl+S`:** Yerel CSV aç / kaydet
