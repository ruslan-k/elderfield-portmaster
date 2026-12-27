# Third-Party Licenses & Notices

This repository contains only original PortMaster launcher scripts, compatibility/performance patches, font tools, and configuration files (licensed under the [MIT License](LICENSE)). **No copyrighted Welcome to Elderfield game files are included in this repository or its releases.**

## Bundled / Downloaded Open-Source Runtime Components

The prebuilt runtime release archive (`Welcome-to-Elderfield-PortMaster-*.zip`) and `./build.sh` bundle the open-source ARM64 Linux runtime from **[`bbbreaddd/pmjs`](https://github.com/bbbreaddd/pmjs)** (`v2026.12.15-065756.25.1`, commit `556902136ceb457992b041a8aae513c371ba30b2`) with the MIT-licensed scene-encoding patch [`tools/patches/pmjs-scene-perf.patch`](tools/patches/pmjs-scene-perf.patch) applied.

All upstream license files and notices are preserved verbatim inside `elderfield/pmjs/` (`LICENSE`, `THIRD_PARTY_NOTICES.md`, `build-info.json`, and `share/pmjs/notices/`), including:

- **PMJS** — MIT License ([`bbbreaddd/pmjs`](https://github.com/bbbreaddd/pmjs))
- **Node.js / V8** — MIT / BSD-3-Clause (`elderfield/pmjs/share/pmjs/notices/`)
- **Skia65, FreeType (FTL), HarfBuzz, ICU, Effekseer, LZString, LZ4, Arm ASTC Encoder, zlib-ng, libpng, libjpeg-turbo** — BSD / MIT / Apache-2.0 / FTL / SIL-OFL-1.1 (see `elderfield/pmjs/THIRD_PARTY_NOTICES.md`)
- **Zig compiler runtime & LLVM libc++/libc++abi/libunwind** — MIT / Apache-2.0 with LLVM Exception (`elderfield/pmjs/share/pmjs/notices/compiler/`)
- **Debian `libatomic1` (`8.3.0-6`)** — GPL-3.0-or-later with GCC Runtime Library Exception 3.1 (`elderfield/pmjs/share/pmjs/notices/dependencies/libatomic/` and `gcc-runtime.LICENSE`)
- **FFmpeg (`avcodec`, `avformat`, `avutil`, `swresample`, `swscale`)** — corresponding upstream source archive provided by PMJS:
  - [`pmjs-ffmpeg-sources-5569021.tar.gz`](https://github.com/bbbreaddd/pmjs/releases/download/v2026.12.15-065756.25.1/pmjs-ffmpeg-sources-5569021.tar.gz)
  - SHA-256: `4507c563c899429219e8af8e12fdfe8b4b3f5ce02cbf84951b557724217902b0`

## Game Assets

- **Welcome to Elderfield** is © its original developer/publisher ([Steam](https://store.steampowered.com/app/3195440/Welcome_to_Elderfield/)). Users must supply their own legitimately purchased copy of the game.
