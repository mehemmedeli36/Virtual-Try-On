# Try-On Lab

Virtual try-on AI modellərini yoxlamaq üçün test meydançası. Öz şəklini və geyimin şəklini yükləyirsən, bir neçə AI modelini birdən işə salırsan, nəticələri yan-yana görüb qiymətləndirirsən. "Nəticələr" səhifəsi hansı modelin nə qədər yaxşı, sürətli və baha olduğunu göstərir.

## Tələblər

- Node.js 20+ (22 tövsiyə olunur)
- MongoDB (lokal və ya Atlas). İstəsən, bunu boş da saxlaya bilərsən: onda məlumatlar yaddaşda qalır və server dayananda silinir.
- Heç bir açar olmadan da işləyir: **pulsuz** Hugging Face modelləri (IDM-VTON, Leffa) avtomatik aktivdir.
- İstəyə görə: Hugging Face token (pulsuz, GPU limitini artırır) və fal.ai API açarı (pullu modellər üçün).

## Başlamaq

```bash
npm install
cp .env.example .env      # sonra .env-i doldur
npm run dev               # http://localhost:3000
```

`.env`:

| Dəyişən | Nə üçün |
|---|---|
| `MONGODB_URI` | MongoDB bağlantısı. Boş olsa, yaddaşda saxlanır. |
| `GEMINI_API_KEY` | Kombin rejimi üçün. aistudio.google.com → Get API key |
| `OUTFIT_DRESSER` | `auto` (Gemini → pulsuz Qwen), `gemini`, `free`, `free-first` |
| `GEMINI_TEXT_MODEL` / `GEMINI_IMAGE_MODEL` | Kombin rejiminin modelləri (default: `gemini-3.5-flash-lite`, `gemini-3.1-flash-image`) |
| `HF_TOKEN` | https://huggingface.co/settings/tokens ("Read" tipli). Boş da ola bilər, amma token pulsuz GPU limitini artırır. |
| `ENABLE_HF_SPACES` | Pulsuz Hugging Face modellərini açır/söndürür (default `true`) |
| `FAL_KEY` | https://fal.ai/dashboard/keys ünvanından alınır. Boş olsa, pullu fal.ai modelləri görünmür. |
| `UPLOAD_DIR` | Şəkillərin saxlandığı qovluq (default `./uploads`) |
| `MOCK_DELAY_MS` | Mock provayderin saxta gözləmə vaxtı |
| `TRYON_TIMEOUT_MS` | Bir sınaq üçün maksimum gözləmə (default 5 dəq., pulsuz modellərdə növbə ola bilər) |

MongoDB-ni Docker ilə qaldırmaq üçün: `docker run -d -p 27017:27017 --name mongo mongo:7`

## Kombin rejimi (`/outfit`)

Öz şəklini və **istənilən sayda əşyanı** (kofta, şalvar, papaq, ayaqqabı və s., 8-ə qədər) yükləyirsən. AI:
1. **Əşyaları tanıyır:** hər şəkil üçün tip, ad, rəng və təsvir. Model: Gemini 3.5 Flash-Lite.
2. **Geyindirir:** bütün əşyaları birdən şəkil modelinə verir. Model: Gemini Flash Image ("Nano Banana").
3. **Məsləhət verir:** 1–10 arası bal, yaxşı tərəflər və təkliflər.

2-ci və 3-cü addımlar paralel işləyir. Biri xəta versə, digərinin nəticəsi yenə göstərilir.

Lazım olanlar:
- `GEMINI_API_KEY`: aistudio.google.com → **Get API key** (pulsuz, kart tələb etmir).
- Tanıma və məsləhət pulsuz tarifdə işləyir.
- **Geyindirmə:** default olaraq (`OUTFIT_DRESSER=auto`) əvvəl Gemini şəkil modeli yoxlanılır. O, billing tələb edir, çünki Google şəkil modelləri üçün pulsuz tarif vermir. Alınmasa, avtomatik olaraq **pulsuz Qwen-Image-Edit-2509** (Hugging Face, bir neçə şəkli birdən qəbul edir) işə düşür. Qwen daha yavaşdır (1–3 dəq.) və gündəlik pulsuz GPU limiti var, `HF_TOKEN` limiti artırır.
- Yalnız pulsuz modelin işləməsini istəsən: `OUTFIT_DRESSER=free`. Billing qoşandan sonra yalnız Gemini işləsin istəsən: `OUTFIT_DRESSER=gemini`.

Təxmini xərc (1 şəxs + 4 əşya): `gemini-3.1-flash-image` ilə ~$0.07, `gemini-2.5-flash-image` ilə ~$0.04. Tanıma və məsləhət demək olar ki, pulsuzdur. Modeli `.env`-də `GEMINI_IMAGE_MODEL` ilə dəyişmək olar. Model az referans qəbul edirsə, əşyalar avtomatik bir kollaja birləşdirilir.

## Pulsuz AI modelləri (Hugging Face)

| ID | Model | Kateqoriyalar | Qeyd |
|---|---|---|---|
| `hf-idm-vton` | IDM-VTON | yalnız üst geyim | Space: yisol/IDM-VTON |
| `hf-leffa` | Leffa | üst, alt, don | Space: franciszzj/Leffa |

Bunlar Hugging Face-in pulsuz paylaşılan GPU-larında (ZeroGPU) işləyir. Bir neçə şeyi nəzərə al:
- Növbə ola bilər, bir sınaq 1–3 dəqiqə çəkə bilər.
- Gündəlik pulsuz GPU limiti var. Limit bitəndə "GPU quota" xətası çıxır, ertəsi gün yenilənir. `HF_TOKEN` əlavə etsən, limit böyüyür.
- Space bəzən yatır və ya müəllif onu dəyişə bilər. O zaman xəta verəcək.
- Hər iki modelin lisenziyası fərqlidir (IDM-VTON: qeyri-kommersiya). Test üçün problem yoxdur, məhsulda istifadə etməzdən əvvəl yoxla.

Kolors Virtual Try-On əlavə olunmayıb, çünki onun API-si bağlıdır.

Yeni Space əlavə etmək üçün `src/lib/providers/hf/spaces.ts` faylına bir obyekt əlavə et. Space-in parametrlərini `https://<space>.hf.space/gradio_api/info` (Gradio 4 üçün `/info`) ünvanında görə bilərsən.

## Pullu AI modelləri (fal.ai vasitəsilə, `FAL_KEY` lazımdır)

Pulu təsadüfən xərcləməmək üçün bunlar UI-da default olaraq seçilmir.

| ID | Model | Təxmini qiymət |
|---|---|---|
| `fal-fashn-v1.6` | FASHN v1.6 | $0.075 |
| `fal-flux-vto` | FLUX Virtual Try-On Pro | ~$0.05 |
| `fal-image-apps-v2` | Image Apps v2 Try-On | $0.04 |
| `mock` | Saxta, pulsuz | $0 |

Qiymətlər fal.ai səhifələrindən götürülüb (dekabr 2026). Dəqiq hesabı fal.ai panelində yoxla. fal.ai-də hesab açıb kredit almaq lazımdır.

Yeni model əlavə etmək üçün `src/lib/providers/fal/models.ts` faylına bir obyekt əlavə et, başqa heç nəyi dəyişməyə ehtiyac yoxdur.

## Necə işləyir

1. Şəkil yüklənəndə yoxlanılır (JPG/PNG/WebP, ≤10 MB, ən kiçik tərəf ≥256px), uzun tərəfi 1024px-ə kiçildilir və JPEG-ə çevrilir.
2. "Sına" düyməsi hər seçilmiş model üçün bir `tryons` qeydi yaradır (`pending`), sonra hamısı paralel işə düşür.
3. Server fal.ai növbəsinə sorğu göndərir, hazır olana qədər statusu yoxlayır, sonra nəticəni yükləyib saxlayır.
4. UI hər 2 saniyədən bir statusu soruşur. Nəticə hazır olanda 1–5 arası qiymət və istəyə görə 5 meyar üzrə qiymət verilir.

## Testlər

```bash
npm test                 # bütün testlər (MongoDB lazım deyil)
npm run typecheck
TEST_MONGODB_URI=mongodb://localhost:27017 npm test   # MongoDB repository testləri də daxil
```

Testlər real fal.ai-ə müraciət etmir və pul xərcləmir: HTTP sorğuları saxta `fetch` ilə yoxlanılır.

## Struktur

```
src/
  app/                      səhifələr (/, /results) və API route-ları
  lib/
    domain.ts               tiplər, kateqoriyalar, meyarlar
    images/process.ts       şəkil validasiyası və emalı (sharp)
    storage/                fayl saxlama (lokal disk / yaddaş)
    repo/                   MongoDB və yaddaş repository-ləri
    providers/              Mock + fal.ai provayderləri
    services/               try-on axını və statistika
    validation.ts           zod sxemləri
  server/                   HTTP handler-lər və asılılıqların qurulması
tests/                      unit + integration testlər
```
