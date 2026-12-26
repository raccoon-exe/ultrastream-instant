# UltraStream Instant (v4.1.0)

Zero-settings, instant-start audio and download extension for **Revera** / **Myspoti**.

## Design
- **Pure single mode, zero settings:** No settings page, no dead or auth-gated FLAC mirrors, no undocumented race query fields.
- **Exact 5 network hosts only:** `www.youtube.com`, `youtubei.googleapis.com`, `*.googlevideo.com`, `www.jiosaavn.com`, `*.saavncdn.com`.
- **2-lane native racing (`myspoti.sources.race`):** Races only the two live zero-config engines (`youtube` and `jiosaavn`) and returns the first verified playable stream.
- **Global & CJK/Mandopop official matching:**
  - Handles pipe-separated (`|` / `｜`), `' l '` lyric-channel, and bracketed (`[...]`, `《...》`, `【...】`) titles — fixing misses like *All about you* (`閻奕格 Janice Yan`) and *欲落未落* (`DIOR 大穎`) as well as Bollywood/VEVO titles like *Kesariya*.
  - Matches reversed or unspaced bilingual CJK + Latin artists (`閻奕格 Janice Yan` ↔ `Janice Yan閻奕格`), strips CJK noise suffixes (`歌詞版`, `動態歌詞`, `高音質`), and rejects slowed, reverb, nightcore, cover, remix, karaoke, live, and fancam uploads.
  - Title-only artist matches on unverified, non-label channels require an exact cleaned title, duration within `5.2s`, and take a `-30` score penalty inside YouTube's pick list.
- **Faster cold taps & reliable retries:**
  - Silently pre-warms/refreshes expired YouTube `visitorData` inside the `status` hook (still returns `{ live: true }`) with a `1.5s` target and `5 min` failure backoff **scoped to `status` only** so transient blips never poison live song taps into `LOGIN_REQUIRED`.
  - Races `VISIONOS`, `IOS`, and `ANDROID_VR` in parallel when a single candidate matches, and retries the #1 candidate on a secondary client if the primary batch returns no playable stream.
  - Positive cache hits return in `0ms`; manual taps never hit a negative miss cache.
- **Reliability fixes:**
  - `httpBatch` returns `[]` without duplicating requests if `myspoti.http.all` throws after dispatch.
  - Both `audio-source` and `download-source` safety nets call `clearCircuit` via `healthyLanes()` before retrying.
  - `download-source` only calls `sources.race` when `rawTrack.quality === 'small'`, keeping sequential resolution for `cd`/`hi-res` so Revera's lossless race validator never discards a valid M4A/AAC file.
  - `memPrefetchMiss` is pruned and capped at 48 entries.

## Why FLAC Mirrors Were Removed
Public zero-config lossless mirrors tested in Dec 2026 were down or auth-gated (`monochrome.st` HTTP `401`, `gdstudio.xyz` HTTP `521`, `kouzu.in` HTTP `402`). Removing them eliminates wasted race workers and extra permissions. If a working lossless mirror or personal account is used later, keep it as a separate lossless extension rather than slowing down Instant playback.

## Credits & License
GPL-3.0. Built on ideas and patterns from `Melzo-Extension` / `melzo--upgrade`, `Melzo-JioSaavn-Extension`, and `lossless-flac-myspoti`.
