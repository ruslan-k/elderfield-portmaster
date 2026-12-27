#!/usr/bin/env bash
# Build and assemble a native ARM64 PortMaster package for Welcome to Elderfield (v1.0.5+)
# using bbbreaddd/pmjs (Node.js V8 + native C++20 GLES3/Skia/Effekseer, zero Box64/Chromium).
#
# Usage:
#   ./build.sh --game <path-to-Welcome-to-Elderfield-dir> [--out <dir>] [--pmjs-tar <file>]
#   ./build.sh --runtime-only [--out <dir>] [--pmjs-tar <file>] [--release [tag]]
set -euo pipefail

ROOT="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
GAME_SRC=""
OUT_DIR="$ROOT/out/portmaster"
PMJS_TAG="v2026.12.15-065756.25.1"
PMJS_ARCHIVE_NAME="pmjs-linux-arm64-5569021.tar.gz"
PMJS_URL="https://github.com/bbbreaddd/pmjs/releases/download/${PMJS_TAG}/${PMJS_ARCHIVE_NAME}"
PMJS_SHA256="0395b4d926740196659fcf3f84788dde4ef8cbd13843afc89ec8c8677a280a46"
PMJS_TAR=""
RUNTIME_ONLY=0
MAKE_RELEASE=0
RELEASE_TAG="v1.0.0"

while [ $# -gt 0 ]; do
  case "$1" in
    --game)         GAME_SRC="$2"; shift 2 ;;
    --out)          OUT_DIR="$2"; shift 2 ;;
    --pmjs-tar)     PMJS_TAR="$2"; shift 2 ;;
    --runtime-only) RUNTIME_ONLY=1; shift ;;
    --release)
      MAKE_RELEASE=1
      if [ $# -ge 2 ] && [[ "$2" != --* ]]; then
        RELEASE_TAG="$2"; shift 2
      else
        shift
      fi
      ;;
    -h|--help)      sed -n '2,8p' "$0"; exit 0 ;;
    *)              echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

if [ "$RUNTIME_ONLY" -eq 0 ] && [ "$MAKE_RELEASE" -eq 0 ]; then
  if [ -z "$GAME_SRC" ] || [ ! -d "$GAME_SRC" ]; then
    echo "Error: specify --game <path-to-Welcome-to-Elderfield-dir> (or --runtime-only)." >&2
    exit 2
  fi
fi

for cmd in tar patch python3; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "Error: '$cmd' is required." >&2; exit 1; }
done
if [ "$MAKE_RELEASE" -eq 1 ]; then
  command -v zip >/dev/null 2>&1 || { echo "Error: 'zip' is required for --release." >&2; exit 1; }
fi

mkdir -p "$ROOT/work"

# 1. Locate or download verified PMJS ARM64 runtime
if [ -z "$PMJS_TAR" ]; then
  if [ -f "$ROOT/work/$PMJS_ARCHIVE_NAME" ]; then
    PMJS_TAR="$ROOT/work/$PMJS_ARCHIVE_NAME"
  elif [ -f "$ROOT/work/pmjs-linux-arm64.tar.gz" ]; then
    PMJS_TAR="$ROOT/work/pmjs-linux-arm64.tar.gz"
  else
    command -v curl >/dev/null 2>&1 || { echo "Error: 'curl' is required to download PMJS." >&2; exit 1; }
    PMJS_TAR="$ROOT/work/$PMJS_ARCHIVE_NAME"
    echo "[1/4] Downloading PMJS ARM64 runtime ($PMJS_TAG)..."
    curl -fL --retry 3 -o "$PMJS_TAR.part" "$PMJS_URL"
    mv -f "$PMJS_TAR.part" "$PMJS_TAR"
  fi
fi

actual_sha="$(sha256sum "$PMJS_TAR" | awk '{print $1}')"
if [ "$actual_sha" != "$PMJS_SHA256" ]; then
  echo "Error: SHA-256 mismatch for $PMJS_TAR" >&2
  echo "  expected: $PMJS_SHA256" >&2
  echo "  actual:   $actual_sha" >&2
  exit 1
fi
echo "[1/4] Verified PMJS runtime archive: $(basename "$PMJS_TAR")"

# 2. Assemble PortMaster shell + patched PMJS runtime
echo "[2/4] Assembling PortMaster launcher, patches, and PMJS runtime into $OUT_DIR..."
mkdir -p "$OUT_DIR"
rm -rf "$OUT_DIR/Welcome to Elderfield.sh" "$OUT_DIR/elderfield/patches" \
       "$OUT_DIR/elderfield/tools" "$OUT_DIR/elderfield/pmjs"
mkdir -p "$OUT_DIR/elderfield"

cp -a "$ROOT/portmaster/Welcome to Elderfield.sh" "$OUT_DIR/"
cp -a "$ROOT/portmaster/elderfield/." "$OUT_DIR/elderfield/"
chmod +x "$OUT_DIR/Welcome to Elderfield.sh"

PMJS_STAGE="$(mktemp -d "$ROOT/work/pmjs-extract.XXXXXX")"
trap 'rm -rf "$PMJS_STAGE"' EXIT
tar -xzf "$PMJS_TAR" -C "$PMJS_STAGE"

if [ -d "$PMJS_STAGE/pmjs-linux-arm64" ]; then
  mv "$PMJS_STAGE/pmjs-linux-arm64" "$OUT_DIR/elderfield/pmjs"
elif [ -d "$PMJS_STAGE/bin" ]; then
  mv "$PMJS_STAGE" "$OUT_DIR/elderfield/pmjs"
else
  first_dir="$(find "$PMJS_STAGE" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  [ -n "$first_dir" ] || { echo "Error: unexpected PMJS archive structure." >&2; exit 1; }
  mv "$first_dir" "$OUT_DIR/elderfield/pmjs"
fi

if [ -f "$ROOT/tools/patches/pmjs-scene-perf.patch" ]; then
  echo "      Applying tools/patches/pmjs-scene-perf.patch..."
  patch -d "$OUT_DIR/elderfield/pmjs" -p1 -s < "$ROOT/tools/patches/pmjs-scene-perf.patch"
fi
chmod +x "$OUT_DIR/elderfield/pmjs/bin/node" "$OUT_DIR/elderfield/pmjs/bin/pmjs"
mkdir -p "$OUT_DIR/elderfield/licenses"
[ -f "$OUT_DIR/elderfield/pmjs/LICENSE" ] && cp -f "$OUT_DIR/elderfield/pmjs/LICENSE" "$OUT_DIR/elderfield/licenses/LICENSE.pmjs"
[ -f "$OUT_DIR/elderfield/pmjs/THIRD_PARTY_NOTICES.md" ] && cp -f "$OUT_DIR/elderfield/pmjs/THIRD_PARTY_NOTICES.md" "$OUT_DIR/elderfield/licenses/THIRD_PARTY_NOTICES.pmjs.md"

# 3. Optional open-source runtime release archive (zero game assets)
if [ "$MAKE_RELEASE" -eq 1 ]; then
  RELEASE_STAGE="$(mktemp -d "$ROOT/work/release-stage.XXXXXX")"
  trap 'rm -rf "$PMJS_STAGE" "$RELEASE_STAGE"' EXIT
  cp -a "$OUT_DIR/Welcome to Elderfield.sh" "$RELEASE_STAGE/"
  mkdir -p "$RELEASE_STAGE/elderfield/gamedata"
  for item in config.json config-lowmem.json gameinfo.xml gamepad.ini licenses patches pmjs port.json screenshot.jpg tools; do
    [ -e "$OUT_DIR/elderfield/$item" ] && cp -a "$OUT_DIR/elderfield/$item" "$RELEASE_STAGE/elderfield/"
  done
  cat > "$RELEASE_STAGE/elderfield/gamedata/README_PUT_GAME_FILES_HERE.txt" <<'EOF'
Copy your legitimately purchased Welcome to Elderfield (v1.0.5+) game files here:
  audio/  css/  data/  effects/  fonts/  icon/  img/  js/  media/  mods/  Tables/
  index.html  package.json  ExportedFish.csv  game_messages.csv  game_messages_NEW.csv

Do NOT copy Windows NW.js binaries (*.exe, *.dll, *.pak, icudtl.dat) or old save/ folders.
EOF
  REL_ZIP="$ROOT/out/Welcome-to-Elderfield-PortMaster-${RELEASE_TAG}.zip"
  mkdir -p "$ROOT/out"
  rm -f "$REL_ZIP" "$REL_ZIP.sha256"
  echo "[3/4] Packing open-source runtime release archive: $REL_ZIP..."
  (cd "$RELEASE_STAGE" && zip -q -r -9 "$REL_ZIP" "Welcome to Elderfield.sh" "elderfield")
  (cd "$(dirname "$REL_ZIP")" && sha256sum "$(basename "$REL_ZIP")" > "$(basename "$REL_ZIP").sha256")
  ls -lh "$REL_ZIP"
fi

# 4. Copy & sanitize user-supplied Welcome to Elderfield game data
if [ -n "$GAME_SRC" ]; then
  DATA_ROOT="$GAME_SRC"
  if [ ! -f "$DATA_ROOT/js/rmmz_core.js" ] && [ -f "$DATA_ROOT/www/js/rmmz_core.js" ]; then
    DATA_ROOT="$DATA_ROOT/www"
  fi
  if [ ! -f "$DATA_ROOT/js/rmmz_core.js" ] || [ ! -f "$DATA_ROOT/index.html" ]; then
    echo "Error: '$GAME_SRC' does not look like a Welcome to Elderfield directory (missing js/rmmz_core.js or index.html)." >&2
    exit 1
  fi

  echo "[4/4] Copying and sanitizing game assets from $DATA_ROOT..."
  DST_DATA="$OUT_DIR/elderfield/gamedata"
  rm -rf "$DST_DATA"
  mkdir -p "$DST_DATA"

  for d in Tables audio css data effects fonts icon img js media mods; do
    if [ -d "$DATA_ROOT/$d" ]; then
      cp -a "$DATA_ROOT/$d" "$DST_DATA/"
    fi
  done
  for f in index.html package.json ExportedFish.csv game_messages.csv game_messages_NEW.csv; do
    if [ -f "$DATA_ROOT/$f" ]; then
      cp -a "$DATA_ROOT/$f" "$DST_DATA/"
    fi
  done

  # Remove OS junk & stray Windows files if any were nested inside asset folders
  find "$DST_DATA" \( -name 'Thumbs.db' -o -name '.DS_Store' -o -name 'desktop.ini' \) -delete

  # Normalize CRLF -> LF in text/JSON/CSV/JS files for clean PortMaster packaging
  python3 - "$DST_DATA" <<'PY'
import os, sys
root = sys.argv[1]
exts = {'.json', '.txt', '.js', '.css', '.html', '.csv', '.ini', '.xml'}
fixed = 0
for dirpath, _, filenames in os.walk(root):
    for fn in filenames:
        if os.path.splitext(fn)[1].lower() not in exts:
            continue
        p = os.path.join(dirpath, fn)
        with open(p, 'rb') as f:
            b = f.read()
        if b'\r\n' in b:
            with open(p, 'wb') as f:
                f.write(b.replace(b'\r\n', b'\n'))
            fixed += 1
print(f"      Normalized CRLF -> LF in {fixed} game text/JSON files.")
PY

  # Pre-decompress .woff -> .ttf if host Node.js is available (also runs automatically on first handheld boot)
  if command -v node >/dev/null 2>&1 && [ -d "$DST_DATA/fonts" ]; then
    node "$OUT_DIR/elderfield/tools/woff2ttf.cjs" "$DST_DATA/fonts"
  fi

  echo "Done! Copy '$OUT_DIR/Welcome to Elderfield.sh' and '$OUT_DIR/elderfield/' to your handheld's ports/ folder."
else
  echo "[4/4] --runtime-only complete (no game assets copied)."
fi
