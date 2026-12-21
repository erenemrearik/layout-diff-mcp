# Birleşik UI Auditor + Visual Diff MCP — Araştırma ve 5 Günlük MVP Planı

**Çalışma Adı Önerileri:** `ui-eye-mcp`, `pixelguard-mcp`, `layout-diff-mcp`  
**Hedef:** AI kodlama ajanlarına (Claude Code, Cursor, Windsurf, Codex) frontend geliştirirken "görsel ve yapısal göz" kazandırmak; Percy/Chromatic gibi ücretli görsel regresyon araçlarına %100 yerel, ücretsiz ve token-cimrisi bir alternatif sunmak.

---

## 1. Pazar ve Rakip Analizi (2026)

| Mevcut Çözüm | Ne Yapıyor? | Eksik / Acı Noktası | Bizim Farkımız |
| :--- | :--- | :--- | :--- |
| **Percy / Chromatic** | Bulut tabanlı görsel regresyon testi | Aylık $100+ maliyet, CI/CD kurulum yükü, yerel geliştirmede AI ajanı döngüsüne kapalı | %100 yerel, ücretsiz, tek komutla (`npx`) ajan döngüsünde çalışır |
| **Microsoft Playwright MCP** | Genel amaçlı tarayıcı otomasyonu | Tüm DOM/accessibility ağacını döndürür, yüksek token tüketir; piksel/layout farkı hesaplamaz | Sadece hata ve fark odaklı, ~20 satırlık sıkıştırılmış JSON çıktı üretir |
| **VisualSentinel MCP** | Uptime + görsel izleme | SaaS hesabı ve API key gerektirir, canlı siteler içindir | `localhost` odaklı, hesap/API key yok, veri makineden çıkmaz |

**Ana Değer Önerisi:** *"Abonelik yok, API key yok, dev DOM çıktıları yok. AI ajanına 15 satırda neyin kırıldığını ve kaç piksel kaydığını söyleyen yerel frontend gözü."*

---

## 2. Teknik Mimari ve Teknoloji Yığını

* **Dil & Çalışma Zamanı:** TypeScript, Node.js 20+ (ESM)
* **MCP SDK:** `@modelcontextprotocol/sdk` (`stdio` transport)
* **Tarayıcı Motoru:** `playwright` (tek bir paylaşımlı Chromium instance ile düşük RAM ve hızlı ardışık tarama)
* **Görsel İşleme & Fark:** `sharp` (hızlı resize, WebP/PNG sıkıştırma, kırpma) + `pixelmatch` (piksel bazlı diff ve fark maskesi üretimi)
* **Doğrulama:** `zod` (MCP tool parametre şemaları)
* **Dağıtım:** `npx -y ui-eye-mcp` (sıfır kurulum)

---

## 3. MCP Araç Seti (Tool Surface) — Sadece 4 Net Araç

Ajanların kafasını karıştırmamak ve token tüketimini düşük tutmak için araç yüzeyi dar ve keskin tutulmalıdır:

### 1. `audit_ui`
* **Girdi:** `url` (zorunlu), `viewports` (varsayılan: `["mobile:390x844", "desktop:1440x900"]`), `waitFor` (`networkidle` | `load`)
* **Ne Yapar:** Sayfayı belirtilen ekran boyutlarında açar ve DOM içinde tek bir `page.evaluate()` ile şu kontrolleri çalıştırır:
  * Yatay taşma (`document.documentElement.scrollWidth > window.innerWidth`) ve taşmaya sebep olan spesifik CSS seçicisi.
  * Kırık görseller (`img.complete && img.naturalWidth === 0`).
  * Konsol hataları (`console.error`, `pageerror`) ve başarısız ağ istekleri (4xx / 5xx).
  * Mobil tıklama alanı (tap target) ihlalleri (`< 44x44px` olan buton/linkler).
  * Temel erişilebilirlik eksikleri (eksik `alt`, etiketsiz butonlar).
* **Çıktı:** Özet skor + sadece hataları içeren kompakt JSON (hata yoksa tek satır: `{"status": "clean", "issues": 0}`).

### 2. `visual_diff`
* **Girdi:** `urlA` (veya `baselinePath`), `urlB` (veya `referenceImagePath`), `viewport`, `threshold` (varsayılan `0.1`), `selector` (opsiyonel)
* **Ne Yapar:** İki URL'i (ör. staging vs localhost) veya bir referans tasarım görselini (Figma export) canlı sayfayla karşılaştırır.
* **Çıktı:**
  * Fark yüzdesi (`diffPercentage`), değişen piksel sayısı.
  * Farkın yoğunlaştığı bölge koordinatları (bounding box) ve o bölgedeki en yakın DOM elementlerinin seçicileri (ör. `header.navbar`, `section.pricing`).
  * Farkları kırmızıyla işaretleyen sıkıştırılmış diff görselinin yerel dosya yolu (isteğe bağlı base64).

### 3. `save_baseline`
* **Girdi:** `url`, `name`, `viewport`
* **Ne Yapar:** Büyük bir CSS/refactor değişikliğinden önce mevcut ekranın görüntüsünü `.ui-eye/baselines/` klasörüne kaydeder. Böylece ajan değişiklik sonrası `visual_diff` ile kendi yaptığı bozulmayı anında yakalar.

### 4. `capture_element`
* **Girdi:** `url`, `selector`, `viewport`
* **Ne Yapar:** Tüm sayfa yerine sadece ilgili bileşeni (`nav`, `.pricing-card`) sıkıştırılmış WebP/PNG olarak yakalar. Ajanın görsel inceleme yaparken token maliyetini %70+ düşürür.

---

## 4. 5 Günlük MVP Geliştirme Planı

### Gün 1: İskelet ve Tarayıcı Yöneticisi
* TypeScript + `@modelcontextprotocol/sdk` proje kurulumu, `bin` yapılandırması (`npx` uyumlu).
* Tekil (singleton) Playwright Chromium yöneticisi: ilk çağrıda açılır, boşta kalınca veya süreç kapanınca temizce kapanır.
* `audit_ui` aracının temel iskeleti (konsol + network 4xx/5xx yakalama).

### Gün 2: Token-Optimized Layout Denetleyicisi
* `page.evaluate()` içine yatay taşma, kırık görsel, taşan element tespiti ve `<44px` tap-target kontrollerinin eklenmesi.
* Çıktı formatının standartlaştırılması (maksimum 20–25 satır, öncelik sırasına göre: `critical` → `warning`).

### Gün 3: Visual Diff ve Baseline Motoru
* `save_baseline` ve `visual_diff` araçlarının `sharp` + `pixelmatch` ile geliştirilmesi.
* Farklı yükseklikteki görsellerin otomatik hizalanması (padding/crop stratejisi).
* Fark piksellerinden bounding box çıkarıp ilgili DOM seçicisiyle eşleştirme.

### Gün 4: `capture_element`, Hata Yönetimi ve Test
* `capture_element` aracının eklenmesi.
* Kendi React/Next.js projende (ör. localhost üzerinde kasıtlı CSS taşması ve kayma oluşturarak) Claude Code ve Cursor ile uçtan uca test.
* README için 15 saniyelik demo GIF kaydı (ajanın hatayı bulup kendi kendine düzeltme döngüsü).

### Gün 5: Paketleme ve Lansman
* `npm publish` ile paketin yayına alınması.
* README'ye Claude Code, Cursor ve Claude Desktop için kopyala-yapıştır kurulum bloklarının eklenmesi.
* `awesome-mcp-servers`, Smithery.ai, Glama.ai ve `r/ClaudeAI` + `r/cursor` paylaşımları.

---

## 5. Lansman Başlığı Örneği (Reddit / Show HN)
> **Show HN / r/ClaudeAI:** *Built a 100% local Visual Diff & UI Auditor MCP so AI coding agents can actually "see" CSS overflows, broken layouts, and pixel shifts—without burning tokens or paying for Percy.*