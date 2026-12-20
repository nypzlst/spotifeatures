# SpotiFeatures (`spotify-quick-add`)

Suite of Spicetify extensions + native Windows tray global-hotkey agent for Spotify Desktop (`1.3.14.3042`, Spicetify `v2.46.7`).
GitHub repo: `https://github.com/nypzlst/spotifeatures` (branch `main`).

## Architecture & Files

### Spicetify Extensions (`extension/`)
Installed to `%APPDATA%\spicetify\Extensions\` and enabled in `%APPDATA%\spicetify\config-xpui.ini`:
- `sfCore.js` — Shared core loaded by every extension (`window.SFCore`; extensions wait for it in their startup guard): Pathfinder GraphQL search with live hashes from `/xpui-routes-search.js` + fallbacks (`gql.search/searchPlaylists/hashes/defFrom`), `MetadataExtensionsAPI` batching with fallback (`meta.fetch`, `meta.EXT`, `meta.waveformMetrics`), shared audio-analysis cache (`audio.analysis`), and compatibility self-check (`health.run/list/report`) that notifies once per Spotify version and feeds the «Совместимость со Spotify» card in Settings Center. Put new shared Spotify-API helpers here instead of copying them between extensions.
- `quickAddPlaylist.js` — Quick Add current track to target playlist (`sqa:targetPlaylistUri`, default «Солянка») via playbar button or Tray Agent WebSocket/HTTP bridge (`127.0.0.1:29741`). Handles global `quick_add`, `next_track`, `prev_track`, `toggle_play`, and prefetches next 4 queue cover thumbnails (64×64) for instant HUD display.
- `myWave.js` — «Моя волна» (Yandex Music style endless adaptive wave): Canvas animated orb, 6 filter axes (mood, familiarity, BPM, texture/duration, vocal, taste source), manual apply button, player controls + quick add to target playlist. Uses Spotify internal `https://spclient.wg.spotify.com/inspiredby-mix/v2/seed_to_playlist/<uri>?response-format=json` + `MetadataExtensionsAPI` + ephemeral `PlayerAPI.play({ uri: "spotify:internal:spotifeatures-wave:...", pages: [{ items }] })`. Fast start: `buildWaveBatch(settings, n, { quickCount: QUICK_START_COUNT })` verifies only the first 6 tracks by audio analysis, starts playback, then `batch.continueInBackground()` verifies the rest of the same candidates and `appendWaveBatch` adds them (guarded by `waveState.startToken`).
- `lyricsVisual.js` — Modern Cinema Mode & `/lyrics` visual: floating album artwork card on the left, shifted lyrics column (`padding-left` + `overflow: clip`), active/passed/upcoming line depth & glow (`.J4_kkGYm5hjbZlztykxr`, `.SOT5gG00YqnGQ4uR7PwQ`, `.y45YX8smwP4lW13IQulz`, `.l_p6nU70V4sJ7XaycCp3`), native Spotify `--lyrics-color-background` mirrored onto `.Root__cinema-view` (zero seam), fullscreen `100vw × 100vh` fill, and unlocked `[data-testid="lyrics-button"]` for tracks without lyrics (opens native Cinema Cover View).
- `themeStudio.js` — Custom wallpaper & theme studio (IndexedDB gallery, `Ctrl+V`, Drag & Drop, GIF/MP4, auto accent, Turbo FPS mode without `backdrop-filter`, semi-transparent left/right sidebars, transparent Home filter chips).
- `searchDropdown.js` — MS Store style instant search dropdown using Pathfinder GraphQL with dynamic hash extraction from `/xpui-routes-search.js`.
- `smartSplitter.js` — Vibe & BPM playlist splitter using `MetadataExtensionsAPI` (`AUDIO_ATTRIBUTES_V2=222`, `THREEBAND_WAVEFORMS=237`, `VOCAL_ACTIVITY=218`, etc.) + instant ephemeral pool playback.
- `smartDeduplicator.js` — Exact + hidden single/album/remaster duplicate cleaner via `PlaylistAPI.remove` by `uid`.
- `focusDj.js` — Pomodoro Focus DJ with smooth volume crossfade (`window.__sfVolumeCrossfading` lock) and phase resume memory.
- `genreExplorer.js` — Interactive ~120-genre map opened from dedicated Topbar compass button (Home strip disabled by default via `ge:rowEnabled_v2`).
- `volumeSaver.js` — Dual-storage (`localStorage` + `IndexedDB`) volume & mute persistence across reloads/updates (respects `window.__sfVolumeCrossfading`).
- `uiTweaks.js` — Hides onboarding checklist («2 из 5» / «С чего начать») via native flags + enables Listening Activity & `/recents`.
- `listeningStats.js` — Local listening stats («Моя статистика», topbar button): records real listened time per track into IndexedDB `spotifeatures_stats_db` (counted ≥30 s or half a short track, skips, pending track survives restart via `sf:statsPending_v1`), periods today/7d/30d/year/all, charts, tops, streak, top-50 → playlist; «Забытые любимые» (`computeForgotten`: ≥3 plays, not played ≥30 days; fallback = Liked Songs added ≥180 days ago and never heard, until history reaches 30 days); `window.__sfStats.exportAll/importAll` used by Settings Center backup.
- `autoSkip.js` — Auto-skip by rules (`sf:autoSkip_v1`): sped up/slowed/nightcore, karaoke/«in the style of», optional live/remix, tracks < 45 s, artist & title-word blacklists; scope all / noAlbums (default) / recsOnly (wave, radio, autoplay); loop guard (6 skips / 15 s → 60 s pause), «back» to a skipped track lets it play. `window.__sfAutoSkip.shouldExclude(track)` filters My Wave candidates, `willSkip(uri)` keeps the tray HUD quiet.
- `buttonHub.js` — Experimental button group (`sf:buttonHub_v1` = `{enabled, pinned[]}`): one Topbar button opens a grouped popover (music / playlists / look / settings). Extensions register via `(window.__sfHub = window.__sfHub || []).push({ id, title, desc, group, order, icon, open, button })` right after creating their `Spicetify.Topbar.Button` (menu-only features omit `button`); the hub drains the queue, hides non-pinned buttons with `element.style.display` (Spicetify 2.46 Topbar.Button has no deregister) and restores them when disabled. Add new topbar features this way. `window.__sfButtonHub.setEnabled/isEnabled/togglePin`.
- `settingsCenter.js` — Unified «⚙️ Центр управления SpotiFeatures» modal in profile menu + «Совместимость со Spotify» health card + JSON backup export/import (schema v2: settings keys incl. My Wave taste/presets, plus Theme Studio wallpaper IndexedDB as base64; v1 files accepted). Add new persistent keys to `ALLOWED_KEYS`.

### Native Windows Tray Agent (`tray-helper/SpotifyQuickAddTray.cs`)
- Compiled with .NET Framework 4.0 `csc.exe` (C# 5 syntax only — no `?.`, no `$""`, no `out var`!) to `SpotifyQuickAddTray.exe`, deployed to `%APPDATA%\spicetify\QuickAddTray\SpotifyQuickAddTray.exe`, autostarted via Task Scheduler (`SpotifyQuickAddTray`) + `HKCU\...\Run`.
- Local bridge `127.0.0.1:29741` strictly enforces `Origin: https://xpui.app.spotify.com` (HTTP + WebSocket, `403` otherwise, logged to `rejected.log`).
- Global hotkeys = `AppConfig.Hotkeys` list of `HotkeySlot` (id, config.ini prefix, title, bridge action; configurable from tray menu): `F7` quick_add, `Ctrl+Alt+→/←` next/prev, `Ctrl+Alt+↓` toggle_play, `Ctrl+Alt+=` wave_like («Больше такого»: My Wave feedback via `window.__sfMyWave.feedback`, else Liked Songs), `Ctrl+Alt+-` wave_dislike, `Ctrl+Alt+PgUp/PgDn` volume ±5%, `Ctrl+Alt+End` mute. Add a hotkey = new slot + `ID_*` + handler in `quickAddPlaylist.js` `handleIncomingCommand`.
- AIMP-style HUD `NowPlayingHudForm`: layered window (`UpdateLayeredWindow`, per-pixel alpha, rounded corners, shadow, fade/slide), non-activating + click-through; 96×96 cover (`CoverArtCache` 120×120 thumbs, TLS 1.2, `req.Proxy = null`), title/artist/album, live progress or volume bar, vector kind icons (GDI+ can't draw emoji on alpha). Bridge results carry `kind/header/title/artist/album/cover/durationMs/positionMs/playing/volume/muted`; `status: nowplaying` is sent by JS on songchange (suppressed after hotkey skips) and shown when `AutoHudEnabled` (skipped while Spotify is foreground if `AutoHudSkipWhenSpotifyFocused`). Corner via `HudCorner`.
- Spicetify auto-update watchdog + 1-click `spicetify backup apply` repair in tray menu.

### Scripts & Hooks
- `install.ps1` / `install.bat` / `uninstall.ps1` — keep `$allExtensionFiles` in sync when adding/removing extensions.
- `.githooks/pre-commit` (active via `core.hooksPath`) — checks forbidden files, conflict markers, secrets, `CORS *` regression, `IsAllowedOrigin`, C# compile (`csc.exe`), JS syntax (`node --check`), `// NAME:` header, and bans `eval`/`new Function`.
- `IDEAS.md` — saved roadmap of future feature ideas.

## Important Constraints & Gotchas
1. **Performance**: Avoid global CSS `:has(...)`, universal `*` rules, `backdrop-filter` on scrollable panels, or unthrottled `MutationObserver` on `document.body` (causes sidebar resize and profile menu lag).
2. **Spotify 1.3.14 APIs**: Public Web API `v1/search` and `v1/audio-features` are restricted; use Pathfinder GraphQL, `CosmosAsync` (`inspiredby-mix/v2/seed_to_playlist`), `MetadataExtensionsAPI`, and `Spicetify.Platform.*` APIs.
3. **Deploying changes locally**:
   - Copy modified `extension/*.js` to `C:\Users\nypzl\AppData\Roaming\spicetify\Extensions\`
   - Run `C:\Users\nypzl\AppData\Local\spicetify\spicetify.exe apply` (and `config extensions <file.js>` for new ones)
   - Relaunch Spotify via `Start-ScheduledTask -TaskName SpotifyClientRelaunch`
   - For C# changes: compile with `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`, stop `SpotifyQuickAddTray`, copy `.exe` to `%APPDATA%\spicetify\QuickAddTray\`, and run `Start-ScheduledTask -TaskName SpotifyQuickAddTray`.
