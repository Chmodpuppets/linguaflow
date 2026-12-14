# Changelog

All notable changes to LinguaFlow are documented here. This project adheres to
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Offline dictionary, four languages** (2026-11-10): browser packs (`public/dict/<lang>/`,
  57k en / 22k ja / 4k ko / 19k es words, ~3 MB total) install into IndexedDB from
  Model Settings, with a server-side SQLite fallback (`/dict/lookup?w=&lang=&alt=`,
  725k entries in total). Word lookups in the reading studio, vocabulary auto-fill and
  word selection no longer spend an AI call. Japanese verb/adjective inflections,
  Korean particles and Spanish accent/plural forms are normalized before lookup;
  the client sends candidates via `alt=` so the server keeps a single source of truth.
  `services/dictLang.ts` unifies three language-code conventions (the `Language` enum,
  BCP-47, and pack short codes) and fixes an old silent bug where English lookups
  received `Language.English` and fell through to a Latin-script fallback by accident.
  Source licenses and attribution ship in `public/dict/LICENSES.md`.
- **Word Atlas real-voice recordings** (2026-11-18): English `playWord()` now prefers
  human recordings from the same CC BY 4.0 word atlas the Reader uses (7,298 words /
  14,596 examples, index mirrored to `public/atlas/index.json`, audio from the project's
  own OSS), falling back to Youdao `dictvoice` when the word is not in the atlas.
  Japanese word playback uses the free Azure Neural voice (`ja-JP-NanamiNeural`) via
  `/tts/edge` first, then Web Speech. A stale in-flight pronunciation request can no
  longer overwrite a newer one.
- **Read-time repair for legacy vocabulary** (2026-11-11): words saved before the
  dictionary shipped had empty `definition` / `partOfSpeech` and rendered as a blank
  card with a "词性" placeholder. Entering the Vocabulary view now fills only the
  empty fields from the dictionary — **zero AI calls**, idempotent, bounded (40 items,
  4 concurrent), with a manual retry for words the dictionary doesn't have.
- **Built-in Japanese song for typing practice** (2026-11-27): the viral
  《あなたと私の絶対ルール》 (Chickwarp) ships as a built-in Song Lab pack — the
  15 most usable "rule" lines with LRC timestamps, Chinese translations and
  offline-generated romaji (no AI, no API key). Japanese daily tasks now include
  a "跟打《…》" item that opens the lyrics directly in TypingView with
  translation/phonetic guides, and the Daily view has a one-click shortcut. The
  pack seeds idempotently by stable id and rebuilds when the lyric version
  changes; user-imported songs are never touched.
- **Per-line romaji in TypingView** (2026-11-27): when a phonetic guide has the
  same number of lines as the text (the built-in song does), each line's romaji
  now sits directly above that line instead of one long paragraph at the top.
  Guides that are a single block (older library items, AI-generated text) keep
  the previous top-of-card display. Lines are joined with `\n`, never spaces —
  Japanese IME treats Space as candidate confirm and froze the cursor between
  sentences. The song's romaji is now hand-verified (word gaps, particles as
  pronounced) instead of machine-assembled, and `kanaToRomaji` no longer turns
  いっしょ into "ishsho" or チェック into "chiekku". The built-in pack is
  versioned by a content fingerprint: the old "same line count means up to
  date" check left users on stale lyrics after an edit. Typing a wrong space
  now keeps the target character visible instead of blanking it.
- **Pathmora sentence practice hand-off** (unreleased): `?reader_practice=<uuid>` on the
  online origin renders a standalone rewrite / re-rewrite exercise backed by the
  Pathmora account API, with self-assessment and review-task routing.
- **Pathmora linked training** (2026-12-08): `?typing_task=` / `?dictation_task=` /
  `?writing_task=` / `?vocabulary_task=` / `?dialogue_task=` open a standalone practice
  page for a Pathmora plan item (typing, dictation, short writing, vocabulary recall,
  three-turn guided dialogue), with an optional English UI (`&ui=en`), drafts kept in
  `sessionStorage`, an explicit retry when a save is not confirmed, and optional AI
  feedback on the submitted answer.
- **Server-side TTS proxy + OSS persistence** (`GET/POST {COMMUNITY_URL}/tts/audio`).
  Qwen's audio CDN answers `ACAO: null`, so the browser could play an audio URL but
  never read its bytes — the cache could only remember a 24-hour presigned link and
  re-synthesize once it expired. The relay fixes both halves: the client gets a real
  Blob (cached forever in IndexedDB) and the server PUTs the audio into an Aliyun OSS
  bucket. Object keys are content-addressed (`sha256("v1|<voice>|<text>")`), so the
  same word resolves to the same address on every device without any coordination.
  SSRF-guarded by an upstream host allowlist; authenticated and rate-limited per IP.
  **Editions are hard-separated**: the open-source server ships with
  `TTS_PROXY_ENABLED=0` (endpoints answer 503) so a fork can never write into someone
  else's bucket — self-hosters opt in with their *own* OSS. No bucket name or
  credential exists anywhere in the repo. On the web side `COMMUNITY_URL` is empty in
  open-source builds, which constant-folds the whole server path into dead code that
  the bundler tree-shakes away — the open-source bundle contains **zero** occurrences
  of `/tts/audio`.
- **`services/serverBridge.ts`**: single source of truth for "is the online relay
  usable" (`COMMUNITY_URL` + sync token). Previously duplicated inline, where a
  missed check silently degraded AI calls to browser-direct and got blocked by CORS.

### Changed
- **Server sources are back in the repository** (2026-12-14). `server/src` had drifted
  from what the production host actually runs: Pathmora identity bridging
  (`pathmoraIdp.ts`), learning events (`learn.ts`), sentence translation
  (`translate.ts`) and the matching `db.ts` / `index.ts` / `tts.ts` changes existed only
  on the server, so deploying from the repo would have silently removed them. The six
  files were merged back; `server/.env.example` documents the new variables.
- `fetchQwenTtsUrl` now tries the shared server cache before calling Qwen, and the
  API-key check moved below the cache lookups — cached audio still plays for a user
  who has no Qwen key configured.
- **Reading studio 「意群 & 难词」 no longer calls AI on its own.** The panel used to
  fire a request the moment a page rendered, and silently pre-fetched the next page.
  Now each page needs an explicit click ("用 AI 提取本页意群与难词"); turning the page
  neither calls nor pre-fetches, so a book costs zero tokens until the reader asks.
  Per-page results are still cached in memory, so revisiting a page costs nothing, and
  a "先看本地生词候选（不联网）" escape hatch keeps the panel usable without any AI.
- **Reading assist picks a fast model by *model name*, not provider slot.** It used to
  look for a slot literally named `deepseek` and otherwise fall back to the `fast` tier
  (GLM hard-coded first) — so a DeepSeek model hosted on DashScope and configured in the
  *Qwen* slot was invisible to it, and the panel landed on reasoning models like
  `GLM-4.7-Flash` (measured ~26s + a 1.9K-char thinking trace for a one-line JSON task,
  vs ~1.6s for `glm-4-flash`, plus frequent `1305` congestion). Resolution now prefers the
  official DeepSeek slot, then any slot whose model matches a fast pattern
  (`deepseek*flash` / `glm-4-flash` / `qwen*-(turbo|flash)`), and avoids reasoning models
  (`glm-4.5+`, `deepseek-reasoner`, `qwq`/`thinking`). When only a reasoning model is
  available the panel says so and warns it will be slow.
- **`noThinking` now actually reaches GLM and DashScope.** Previously only the official
  DeepSeek endpoint got `thinking:{type:'disabled'}`. GLM-4.5+ reasoning models and
  DashScope-hosted DeepSeek now get it too, and DashScope `qwen3`/`qwq` gets
  `enable_thinking:false` (measured: `deepseek-v4.1-flash` thinking trace 60→0 chars).
  The `/llm/chat` relay whitelist forwards both `thinking` and `enable_thinking`.

### Fixed
- **Cloud sync no longer uploads every 30 seconds** (2026-12-14). The "only push when
  something changed" check hashed the whole backup, including `exportedAt`, which is
  regenerated on every export — so the hash never matched and a signed-in user uploaded
  the full snapshot twice a minute. The hash now ignores the export timestamp.
- **API keys are no longer uploaded with the cloud snapshot** (2026-12-14). The backup
  includes the model settings, so user-entered provider keys were stored in plain text in
  the server's `sync_data` table. Keys are stripped before upload and the local keys are
  restored after a pull, so nothing has to be re-entered.
- **Signing in no longer silently overwrites local data** (2026-12-14). When the cloud
  and the device hold different snapshots, the app now asks which one to keep and pauses
  automatic pushing until the choice is made (previously the cloud copy always won).
- **Error and chat logs no longer carry token fragments** (2026-12-14). Crash reports sent
  the first 32 characters of the sync token as the user id and chat logs sent the first
  12; both now send an anonymous id.
- **Account check works on older browsers** (2026-12-14). `PathmoraAccountGate` used
  `AbortSignal.any`, missing in Safari < 17.4 and Firefox < 124, which left the whole
  online app stuck on "could not verify your account". A request timeout now ends in a
  retryable state instead of an endless loading screen.
- **Vocabulary review cards can now pronounce the revealed answer** (2026-11-12).
- **DeepSeek default model was a retired name.** `deepseek-chat` / `deepseek-reasoner`
  were shut down on 2026-07-24, so any DeepSeek call from a fresh install 400'd. The
  default is now `deepseek-flash`, and saved configs are migrated on read
  (`deepseek-chat` / `deepseek-reasoner` / `deepseek-v4-flash` → `deepseek-flash`).
- **Reading assist error messages and the result footer name the model that actually
  answered** (after a quota fallback), not the global first provider. The per-page cache
  key now includes native language and CEFR level, so switching either no longer serves a
  stale gloss. A result that arrives after the 90s UI timeout is still cached (and shown
  if the reader is still on that page) instead of being thrown away.
- **Local word candidates no longer silently return nothing for CJK pages** (an honest
  note is shown instead) and pick up shorter difficult words — minimum length 8→5 with an
  expanded common-word stoplist, so literary words like *privy* / *bores* / *griefs* qualify.

## [0.2.0] - 2026-11-09

Largest update since `0.1.0`: production deployment, the reading studio,
full multi-language account support, an explicit AI consent gate, first-run
learning content, and a persistent TTS cache.

### Added
- **Production deployment**: `https://linguaflow.pathmora.cn` on a single origin —
  Caddy serves the SPA and reverse-proxies `/api/*` to the local Hono + SQLite
  service. Let's Encrypt certificate, automated atomic web deploys.
- **Two editions, one repo**: `npm run build` (open-source, no community URL) and
  `npm run build:online` (reads `.env.online`, injects `COMMUNITY_URL` / `APP_EDITION`).
  Optional light backend provides cloud sync, an authenticated LLM relay with an
  upstream host allowlist, and compliance chat logging. **No API key is embedded
  in any production build**; all providers (GLM / Qwen / OpenRouter / DeepSeek /
  custom) are configured by the user in-app.
- **Reading Studio (book mode)**: right-hand rail with Bilibili companion video
  (float / drag / resize), AI-extracted sense groups & difficult words with IPA,
  one-tap vocab & sentence collection, adjustable and collapsible rail, and
  cross-day book vocabulary. Book pagination now splits on sentence boundaries
  (~550 chars/page) with a versioned migration for existing books.
- **Language switcher**: one-click switching from the sidebar header (plus
  collapsed and mobile variants). Only languages already started are listed;
  "Add language" jumps straight to settings. Switching remounts the view with the
  new language.
- **AI consent gate**: a one-time disclosure dialog plus a persistent toggle in
  Model Settings. Enforced at the single AI network boundary (`callProvider`,
  `callProviderStream`, `fetchQwenTtsUrl`) so **automatically triggered** calls
  are covered too. The dialog names the triggering feature and model, and discloses
  key ownership, data sent, the online relay, and the 180-day chat log. Granting
  resumes the pending call automatically; denying falls back to local content.
- **First-run content**: one-click A1 starter vocabulary (Japanese / Korean derived
  from built-in study books, plus an English list), and a Japanese kana typing
  specialty with 8 drills built from the shared romaji table — **zero AI calls,
  zero API key**. Daily tasks are now reconciled against actually available
  content, so an empty vocabulary no longer produces "review 10 words" tasks.
- **Persistent TTS cache**: in-memory URL LRU plus IndexedDB audio storage
  (200 entries / 20 MB). Blob storage when the audio can be fetched, otherwise
  URL + official `expires_at` fallback (Qwen's OSS CDN sends no CORS header).
  The same word is synthesized once — and still hits cache after a page reload.
- **QA suite**: Playwright E2E and Node unit scripts covering consent, language
  switching, per-language task cache & flywheel, newcomer content, and both TTS
  persistence paths. Unit tests bundle the real TypeScript sources with esbuild.

### Changed
- Daily task cache and daily output flywheel are now keyed by **date × language**.
  Flywheel: the second language completed in a day grants XP again, while
  `commitDailyStreak` keeps the streak to one increment per day.
- `playWord` / `generateSpeech` prefer Qwen TTS for all languages and fall back to
  Web Speech; `reasoning_content` is used when a reasoning model returns empty
  `content`.
- LLM stream responses use `c.body()` so CORS headers survive the relay.
- `package.json` version bumped to `0.2.0`; README, setup, AI/voice docs and this
  changelog synchronized with the code.

### Fixed
- Switching language no longer shows the previous language's daily tasks or a
  completed flywheel from another language.
- `TtsAudioPlayer` cache-key mismatch that prevented stale audio URLs from being
  evicted (it used an undefined voice while the underlying writer used the
  effective one).
- STT / Paraformer removed from code and docs (the feature is intentionally not
  being restored).

[0.2.0]: https://github.com/Chmodpuppets/linguaflow/releases/tag/v0.2.0

## [0.1.1] - 2026-08-26

Documentation and licensing follow-up to the `0.1.0` milestone. No code /
behavior changes — purely project metadata and public-facing docs.

### Added
- **LICENSE**: the project was previously published without an explicit license
  file. Added `LICENSE` under **CC BY-NC 4.0** (Creative Commons
  Attribution-NonCommercial 4.0 International) with a supplementary
  "COMMERCIAL USE — SEPARATE LICENSE REQUIRED" notice: non-commercial use is
  free with attribution; **commercial use is prohibited unless a paid commercial
  license is obtained from the author**.
- **CHANGELOG.md** release-note discipline (this file), so every version is
  reviewable.

### Changed
- **README.md** synchronized with `0.1.0`:
  - Module count `19 -> 20`; added the **Books** module to the nav table and a
    dedicated section (renumbered core-feature sections `4-19 -> 5-20`).
  - Typing: documented the TypeLit refactor + Literata serif and the
    language-gated word pronunciation.
  - RPGView: documented one-click vocab add/remove and the default-hidden
    native-language translation toggle.
  - TTS: default model `sambert-zhide-v1 -> qwen3-tts-flash`; English words now
    route to Youdao dictvoice.
  - License section renamed `开源与贡献 -> 许可与贡献`, now states CC BY-NC 4.0
    and the commercial-licensing contact (GitHub @Chmodpuppets / repo issues).

### Changed
- `package.json` version bumped to `0.1.1` to anchor this patch tag.

## [0.1.0] - 2026-08-26

First feature milestone after the initial scaffold. This release focuses on two
new learning surfaces: a **Books** reader and a **Typing** trainer, plus the
infrastructure they depend on.

### Added
- **Books module**
  - Local book library with **EPUB** and **PDF** file import.
  - Cover rendering: EPUB `cover-image` and PDF first-page rasterization.
  - Storage upgraded to **IndexedDB**, removing the previous ~5MB `localStorage`
    ceiling so large books and libraries persist reliably.
- **Typing trainer (TypeLit-style)**
  - Non-blocking input with a smooth caret, paragraph/line-break handling, and
    space/blur fixes for a fluid typing experience.
  - Typing body now uses the **Literata** serif variable font for long-read
    comfort.
- **TTS / pronunciation** (shipped in earlier commits, summarized here)
  - Language-gated `playWord`: English → Youdao dictvoice, Chinese → Qwen TTS,
    Japanese → Web Speech; sentence-level playback retains Qwen + Web Speech.
  - RPGView vocabulary chips: one-click add/remove to vocab with emerald pop
    feedback, per-word speaker, and a default-hidden native-language translation
    toggle.

### Fixed
- Typing `RunSpan`: leading/trailing spaces now use `\u00A0` to prevent collapse
  and disappearance in the rendered line.

### Changed
- `package.json` version bumped to `0.1.0` to anchor this milestone tag.

[0.1.1]: https://github.com/Chmodpuppets/linguaflow/releases/tag/v0.1.1
[0.1.0]: https://github.com/Chmodpuppets/linguaflow/releases/tag/v0.1.0
