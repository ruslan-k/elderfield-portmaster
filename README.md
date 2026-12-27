# Welcome to Elderfield — Native ARM64 PortMaster Port

Native 64-bit ARM (`aarch64`) Linux PortMaster port of **Welcome to Elderfield** (`v1.0.5+`, RPG Maker MZ + FOSSIL `v1.0.12` + 382 active plugins) powered by **[`bbbreaddd/pmjs`](https://github.com/bbbreaddd/pmjs)** (Node.js v26 / V8 JIT + native C++20 OpenGL ES 3 / Skia / Effekseer — **zero Chromium / NW.js and zero Box64**).

Targeted and QA-verified on **both**:
- **Anbernic RG Vita PRO** (physical RK3576 + Mali-G52, 1920×1080 60 Hz OLED, 4 GB RAM, ROCKNIX Wayland/Sway) — **35.9–60.0 FPS measured on real hardware**
- **R36S** (RK3326 + Mali-G31, 640×480 4:3 letterboxed to 16:9, 1 GB RAM, Arch-R) — **258–302 MB RSS, 0 OOM** *(note: dense option tables are small on a 3.5" 480p screen, while dialogues and core menus remain sharp)*

> **No game assets are included in this repository or its releases.**
> You must supply your own legitimately purchased copy of **Welcome to Elderfield** (`v1.0.5+`, [Steam](https://store.steampowered.com/app/3195440/Welcome_to_Elderfield/)).

---

## Highlights & Technical Notes

All compatibility bridges and performance optimizations live in clean external patches without modifying original game scripts:

- **Native ARM64 `pmjs` Runtime (No NW.js / No Box64):**
  - Replaces the ~350 MB x86_64 NW.js/Chromium bundle with native `aarch64` `pmjs` (`v2026.12.15-065756.25.1`, commit `5569021`) + native GLES3 / Skia / Effekseer rendering and SDL2 `GameController` input.
- **WOFF 1.0 → TTF Decompression & Multilingual Font Fallback (`portmaster/elderfield/tools/woff2ttf.cjs`, `elderfield.js`):**
  - FreeType/Skia inside `pmjs` does not natively read WOFF 1.0 containers (`VCR.woff`, `chinesemsyh.woff`, and 8 other bundled fonts). `woff2ttf.cjs` (pure Node.js `zlib`, zero deps) transparently decompresses all `.woff` files to `.ttf` on build or first boot, and `elderfield.js` registers Cyrillic/CJK fallbacks (`NotoSemi.ttf`, `chinesemsyh.ttf`) so English, Russian, French, and Chinese render with zero missing glyphs.
- **FOSSIL `v1.0.12` Synchronous Loader Bridge (`elderfield.js`):**
  - Intercepts `FOSSIL.js` before its browser `FOSSILindex.html`/`Main.js` redirect, executes `fossilStaticFixes` / `fossilDynamicFixes` / `Fossil.finalFixes` inside `pmjs`'s synchronous plugin pipeline, preserves `WTE_MasterDamage.js.js`, and skips `.js.off` disabled plugins cleanly.
  - Adds missing Web DOM shims (`HTMLMediaElement`, `HTMLElement`, `FontFace`, `document.fonts`, UI event constructors) needed by `SafeMediaPatch`, `Hendrix_Localization_Core`, `VisuMZ_1_ItemsEquipsCore`, and `CGMZ_GameInfo`.
- **Full v1.0.5 Visual Parity (`WTE_UMC_GPU_Core`, Oversized Atlases, PixiJS 5 Blend Modes):**
  - Safely delegates `PIXI.Renderer.prototype.render.call(renderer, ...)` to `pmjs`'s `NativeRenderer.render`, enabling native `WTE_UMC_GPU_Core` dynamic flashlight & ambient lighting.
  - Clamps oversized tileset atlases > `1024 px` (`Tileset 7` / `Town Bottom.png_` `128×8144`, used on 282 maps) via a cached `1024×1024` canvas crop — verified artifact-free across `Town 1/2/3` and `Mall_1`.
  - Normalizes PixiJS 5 `blendMode > 3` (`HARD_LIGHT` = `10` on 529 parallax layers and the `tv_top` CRT frame in `WTE_CharacterCustomizer`) to `NORMAL (0)`, restoring all parallax & UI overlays.
- **Visually Lossless 3×–5× Performance Optimizations (`elderfield.js` + `tools/patches/pmjs-scene-perf.patch`):**
  - **O(1) Dirty-Cached `Tilemap.Layer` Render Contract** with pinpoint animated autotile tracking (`Simple_AntiLag`) and direct `Float32Array` writes (eliminates per-frame vertex array rebuilds).
  - **`WindowLayer` Render Contract** accepting `VisuMZ_0_CoreEngine.render` (restores overlapping window clipping and removes per-frame `RenderingGap` exceptions).
  - **Lazy-Attach Particle Pools:** `WTE_Geysers` (1,000 invisible `Container + Sprite` pairs = 2,000 nodes) and `WTE_EventChain` (30 indicators) attach to `Tilemap.children` only while active, shrinking `Tilemap.children` **28×** (`1,068 → 38` nodes).
  - **`SRD_Equip_New_Indicator` Sprite-Pulse Optimization (`pmjs-elderfield.fast-equip-new-badge`):** Replaces the stock plugin's 60 Hz full `Window_EquipSlot.refresh()` redraw loop (which dropped `Scene_Equip` to `4.7 FPS` whenever a `"New!"` badge was pulsing) with pooled child `Sprite` badges pulsing `opacity` in `O(1)` (`4.7 FPS → 60.0 FPS` on RG Vita PRO).
  - **Closed/Hidden Window, Empty `Sprite_Picture`, & `ShowUiOnMap=false` Fast Paths + Indexed Core Loops** (`WindowLayer.update` **5.6×** faster; 95–100 empty picture slots **25×** faster).
  - **Fractional 60.0 Hz Logic-Tick Accumulator (`SceneManager.determineRepeatNumber`)** eliminating RMMZ's `Math.round(_smoothDeltaTime)` 2-tick hysteresis trap while preserving exact `60.0 TPS` simulation speed.
  - **Zero-Alloc `pmjs-pixi5/scene.js` Patch (`tools/patches/pmjs-scene-perf.patch`):** Prototype-cached `findRenderContract`, allocation-free `activeFilters`/`clipRecord`/`writePreparedNode`/`TilingSprite` encoding (total `pixiScr` cut **~12–16×**, from `53.8–74.7 ms → 2.0–4.6 ms`).
- **Adaptive Launcher (`portmaster/Welcome to Elderfield.sh`):**
  - Automatically selects `config-lowmem.json` (`memoryReducer: true`, `imagePalettization: true`, 8 MB warm cache) when `MemTotal < 1800 MB` (R36S) and `config.json` (32 MB warm cache) on 2–4 GB devices (RG Vita PRO).
  - Auto-hides the Wayland/Sway idle mouse cursor (`swaymsg "seat * hide_cursor 1000"`), keeps all saves/caches/logs inside `$GAMEDIR/` (**0 `$HOME` leaks**), and cleans up child `session.cjs` cleanly on exit.

---

## Verified Real Hardware & Bench QA Metrics

### Physical Anbernic RG Vita PRO (`RK3576` + `Mali-G52`, 1920×1080, ROCKNIX `7.3.5`)

Measured directly on real physical hardware across 7 representative scenes (6 s each, with heatsink; **0 errors**, **0 compat warnings**, **0 visual artifacts** across all 6 captured 1080p `grim` screenshots):

| Scene / Heavy Location | Real RG Vita PRO FPS (`5% low`) | Logic TPS | JS `update + render` | RAM Used (`3923 MB`) | Peak Temp (`package` / `gpu`) |
| --- | ---: | ---: | --- | --- | --- |
| **`Scene_Title`** (animated WebP flipbook) | **`56.8 FPS`** (`26.8`) | `59.9` | `1.07 + 1.10 ms` | `1074 MB` | `49.9°C` / `50.8°C` |
| **`Map183 "The Old Woods"`** (rain + dynamic lights) | **`39.1 FPS`** (`32.1`) | `60.0` | `3.97 + 2.01 ms` | `1234 MB` | `51.8°C` / `54.5°C` |
| **`Scene_Equip`** (with pulsing `"New!"` badge fix) | **`60.0 FPS`** (`50.7`) | `60.0` | `2.19 + 5.73 ms` | `1236 MB` | `50.8°C` / `52.7°C` |
| **`Map001 "Town 1"`** (395 events, 4 layers) | **`44.7 FPS`** (`29.7`) | `60.1` | `6.79 + 2.27 ms` | `1351 MB` | `54.5°C` / `57.3°C` |
| **`Map166 "Catacombs MINES"`** (534 events, 98 lights) | **`35.9 FPS`** (`24.4`) | `60.0` | `9.88 + 3.31 ms` | `1438 MB` | `55.5°C` / `58.2°C` |
| **`Map238 "Deep Catacombs"`** (`150×150`, 72,980 A1 tiles) | **`46.3 FPS`** (`33.4`) | `60.0` | `6.97 + 2.33 ms` | `1520 MB` | `55.5°C` / `58.2°C` |
| **`Scene_Battle`** (2 enemies: `Client + Rat v2`) | **`60.0 FPS`** (`51.7`) | `60.0` | `4.49 + 4.41 ms` | `1506 MB` | `53.6°C` / `54.5°C` |

### Cross-Device QA Summary (`portmaster-bench` + Real Hardware)

| Metric | Anbernic RG Vita PRO (`rgvitapro-rocknix`) | R36S (`r36s-archr`, 1 GB RAM) |
| --- | --- | --- |
| Display / Resolution | `1920×1080` (`1248×720` scaled, `viewport_warning: null`) | `640×480` (`[0,55,640,424]` 16:9 letterbox, `viewport_warning: null`) |
| Active Plugins | **382 / 382** loaded cleanly, **0 errors** | **382 / 382** loaded cleanly, **0 errors** |
| Shader Validation (`malioc`) | `Mali-G52`: **68/68 OK, 0 errors**, 0 heavy/spilling, `1080p_risk: false` | `Mali-G31`: **68/68 OK, 0 errors**, 0 heavy/spilling |
| Memory Footprint | `1.07–1.52 GB` system total (`2.4+ GB` free, **0 OOM**) | **`258–302 MB` RSS** (`155–216 MB` free, **0 OOM** even on `150×150` Catacombs) |
| Audio (ALSA / WAV PCM) | `44.1/48 kHz`, `-25.5` to `-31.0 dBFS`, **0 dropouts** | `48 kHz`, `-25.5` to `-35.8 dBFS`, **0 dropouts** |
| Saves & Exit | `saves/{config,global,file0}.rmmzsave` in `$GAMEDIR`, **0 `$HOME` leaks**, `Select+Start` clean exit | Same (`0 $HOME leaks`, relaunch + `CONTINUE` verified) |

---

## Installation

### Option A — Quick Install (Prebuilt Open-Source Runtime Release, No Build Needed)

1. Download **`Welcome-to-Elderfield-PortMaster-v1.0.0.zip`** (~48 MB, open-source runtime & patches only — **no game assets**) from the [GitHub Releases](https://github.com/ruslan-k/elderfield-portmaster/releases) page.
2. Extract it into your handheld's `ports/` folder (e.g. `/storage/roms/ports/` on ROCKNIX or `/roms/ports/` on Arch-R) so you have:
   - `ports/Welcome to Elderfield.sh`
   - `ports/elderfield/`
3. Copy your legitimately purchased **Welcome to Elderfield (`v1.0.5+`)** game folders and files into `ports/elderfield/gamedata/`:
   - Directories: `Tables/`, `audio/`, `css/`, `data/`, `effects/`, `fonts/`, `icon/`, `img/`, `js/`, `media/`, `mods/`
   - Root files: `index.html`, `package.json`, `ExportedFish.csv`, `game_messages.csv`, `game_messages_NEW.csv`
   - *(Skip Windows NW.js binaries like `Game.exe`, `nw.dll`, `*.dll`, `*.pak`, `icudtl.dat`, `steam_settings/`, and `save/`.)*
4. Launch **Welcome to Elderfield** from EmulationStation / PortMaster. On the very first boot, `woff2ttf.cjs` automatically decompresses the game's `.woff` fonts (~2 s, once only).

### Option B — Build & Sanitize Locally with `./build.sh`

Requires a Linux host with `bash`, `curl`, `tar`, `patch`, `python3` (and optionally `node` to pre-convert `.woff` fonts during build):

```bash
git clone https://github.com/ruslan-k/elderfield-portmaster.git
cd elderfield-portmaster
./build.sh --game "/path/to/Welcome to Elderfield"
```

`build.sh` automatically downloads and SHA-256 verifies `pmjs-linux-arm64-5569021.tar.gz`, applies `tools/patches/pmjs-scene-perf.patch`, copies and sanitizes only the required game assets (stripping NW.js/Steam binaries and normalizing CRLF), and outputs a ready-to-copy PortMaster package in `out/portmaster/`.

---

## Controls

All gameplay inputs are handled natively by `pmjs` SDL2 `GameController` (`gptokeyb2` handles only the `Select + Start` exit hotkey):

| Action | Xbox Layout (RG Vita PRO) | Nintendo Layout (R36S) |
| --- | --- | --- |
| Move / Menu Navigation | D-Pad / Left Stick | D-Pad / Left Stick |
| Confirm / Interact (`OK`) | `A` (South) | `B` (South) |
| Cancel / Menu | `B` (East) | `A` (East) |
| Sprint / Dash | `X` (West) | `Y` (West) |
| Page Up / Down (Menus) | `LB` / `RB` (`L1` / `R1`) | `L1` / `R1` |
| Exit Port (`gptokeyb2`) | `Select + Start` | `Select + Start` |

---

## Runtime Configuration

- **Automatic Memory Profile Selection:** `Welcome to Elderfield.sh` checks `/proc/meminfo`:
  - `>= 1800 MB` RAM → `elderfield/config.json` (32 MB image warm cache, 16 MB frame cache, 8 MiB V8 semi-space).
  - `< 1800 MB` RAM (R36S / 1 GB handhelds) → `elderfield/config-lowmem.json` (`memoryReducer: true`, `imagePalettization: true`, 8 MB caches, 4 MiB V8 semi-space).
- **Optional `elderfield/port.env`:** Create `elderfield/port.env` to override runtime variables without editing the launch script (e.g., `PMJS_RENDER_HZ=30` for extra battery life, or `MALI_WAYLAND_AFBC=1`).

---

## License & Credits

- Port scripts, `elderfield.js`, `woff2ttf.cjs`, `build.sh`, and `tools/patches/pmjs-scene-perf.patch` are licensed under the **MIT License** (see [LICENSE](LICENSE)).
- Powered by [`bbbreaddd/pmjs`](https://github.com/bbbreaddd/pmjs) — see [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for bundled open-source notices and FFmpeg corresponding source links.
- **Welcome to Elderfield** is © its respective developer and publisher. All game assets remain the property of their respective owners.
