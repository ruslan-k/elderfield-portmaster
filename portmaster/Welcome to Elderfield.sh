#!/bin/bash
# PORTMASTER: elderfield.zip, Welcome to Elderfield.sh

XDG_DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}

if [ -d "/opt/system/Tools/PortMaster/" ]; then
  controlfolder="/opt/system/Tools/PortMaster"
elif [ -d "/opt/tools/PortMaster/" ]; then
  controlfolder="/opt/tools/PortMaster"
elif [ -d "$HOME/.config/PortMaster/" ]; then
  controlfolder="$HOME/.config/PortMaster"
elif [ -d "$XDG_DATA_HOME/PortMaster/" ]; then
  controlfolder="$XDG_DATA_HOME/PortMaster"
elif [ -d "/mnt/SDCARD/Persistent/portmaster/PortMaster/" ]; then
  controlfolder="/mnt/SDCARD/Persistent/portmaster/PortMaster"
else
  controlfolder="/roms/ports/PortMaster"
fi

[ -f "$controlfolder/control.txt" ] && source "$controlfolder/control.txt"
[ -f "${controlfolder}/mod_${CFW_NAME}.txt" ] && source "${controlfolder}/mod_${CFW_NAME}.txt"
type get_controls >/dev/null 2>&1 && get_controls

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
if [ -d "$SCRIPT_DIR/elderfield" ]; then
  GAMEDIR="$SCRIPT_DIR/elderfield"
else
  GAMEDIR="/${directory:-roms}/ports/elderfield"
fi
cd "$GAMEDIR" || exit 1
mv -f "$GAMEDIR/log.txt" "$GAMEDIR/log.prev.txt" 2>/dev/null
> "$GAMEDIR/log.txt" && exec > >(tee "$GAMEDIR/log.txt") 2>&1

MEM_MB=$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)
echo "Elderfield: ${CFW_NAME:-linux} on ${DEVICE_NAME:-$(uname -n)} (${DEVICE_ARCH:-$(uname -m)}), ${DISPLAY_WIDTH:-?}x${DISPLAY_HEIGHT:-?}, RAM ${MEM_MB} MB"

if [ "$(uname -m)" != aarch64 ]; then
  type pm_message >/dev/null 2>&1 && pm_message "Welcome to Elderfield requires a 64-bit ARM (aarch64) system (this one: $(uname -m))."
  sleep 8
  type pm_finish >/dev/null 2>&1 && pm_finish
  exit 1
fi

if [ ! -f "$GAMEDIR/gamedata/js/rmmz_core.js" ] || [ ! -x "$GAMEDIR/pmjs/bin/node" ]; then
  type pm_message >/dev/null 2>&1 && pm_message "Welcome to Elderfield game data or PMJS runtime missing in $GAMEDIR."
  sleep 8
  type pm_finish >/dev/null 2>&1 && pm_finish
  exit 1
fi

mkdir -p "$GAMEDIR/saves" "$GAMEDIR/cache/state" "$GAMEDIR/cache/assets" "$GAMEDIR/logs"

# Wayland / Sway defaults (ROCKNIX on RG Vita PRO)
for _wsock in /var/run/0-runtime-dir/wayland-1 /var/run/0-runtime-dir/wayland-0; do
  if [ -S "$_wsock" ]; then
    export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/var/run/0-runtime-dir}"
    export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-$(basename "$_wsock")}"
    export SDL_VIDEODRIVER="${SDL_VIDEODRIVER:-wayland}"
    export SDL_AUDIODRIVER="${SDL_AUDIODRIVER:-pulseaudio}"
    export MALI_WAYLAND_AFBC="${MALI_WAYLAND_AFBC:-0}"
    command -v swaymsg >/dev/null 2>&1 && swaymsg "seat * hide_cursor 1000" >/dev/null 2>&1 || true
    break
  fi
done

[ -n "${sdl_controllerconfig:-}" ] && export SDL_GAMECONTROLLERCONFIG="${SDL_GAMECONTROLLERCONFIG:-$sdl_controllerconfig}"
if [ -f "$controlfolder/gamecontrollerdb.txt" ]; then
  if [ -z "${SDL_GAMECONTROLLERCONFIG_FILE:-}" ] || ! grep -q "platform:Linux" "$SDL_GAMECONTROLLERCONFIG_FILE" 2>/dev/null; then
    export SDL_GAMECONTROLLERCONFIG_FILE="$controlfolder/gamecontrollerdb.txt"
  fi
fi

# Keep all PMJS cache, saves, and logs strictly inside $GAMEDIR (zero $HOME leaks)
export XDG_CACHE_HOME="$GAMEDIR/cache"
export XDG_DATA_HOME="$GAMEDIR/saves"
export PMJS_LOG_DIR="$GAMEDIR/logs"
export PMJS_SCREEN_WIDTH="${PMJS_SCREEN_WIDTH:-${DISPLAY_WIDTH:-1280}}"
export PMJS_SCREEN_HEIGHT="${PMJS_SCREEN_HEIGHT:-${DISPLAY_HEIGHT:-720}}"
export LD_LIBRARY_PATH="$GAMEDIR/pmjs/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"

# Select low-memory profile on 1 GB handhelds (e.g., R36S)
if [ "${MEM_MB:-2048}" -lt 1800 ]; then
  CONFIG_FILE="$GAMEDIR/config-lowmem.json"
else
  CONFIG_FILE="$GAMEDIR/config.json"
fi
export PMJS_RENDER_HZ="${PMJS_RENDER_HZ:-60}"

# Optional per-device runtime overrides
[ -f "$GAMEDIR/port.env" ] && source "$GAMEDIR/port.env"

# spruceOS ALSA guard (e.g. TrimUI Smart Pro S): if default speaker PCM points to an undefined
# "Playback" alias (missing /etc/asound.conf), route SDL2 ALSA directly to plughw:0,0 without
# interfering with Bluetooth (spruce_bt) or USB audio (spruce_usb).
if [ -z "${AUDIODEV:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ] && [ -f "${HOME:-}/.asoundrc" ]; then
  if grep -q 'pcm\.!default.*"spruce_speaker"' "$HOME/.asoundrc" 2>/dev/null \
     && grep -q 'playback\.pcm "Playback"' "$HOME/.asoundrc" 2>/dev/null \
     && ! grep -qs 'pcm\.Playback' /etc/asound.conf /usr/etc/asound.conf "$HOME/.asoundrc" 2>/dev/null; then
    export AUDIODEV="plughw:0,0"
  fi
fi

chmod +x "$GAMEDIR/pmjs/bin/node" "$GAMEDIR/pmjs/bin/pmjs" 2>/dev/null || true

# First-launch WOFF -> TTF font decompression so FreeType/Skia loads VCR.woff and other game fonts
if [ -f "$GAMEDIR/tools/woff2ttf.cjs" ] && [ -d "$GAMEDIR/gamedata/fonts" ]; then
  "$GAMEDIR/pmjs/bin/node" "$GAMEDIR/tools/woff2ttf.cjs" "$GAMEDIR/gamedata/fonts" || true
fi

if [ -n "${GPTOKEYB2:-}" ]; then
  $GPTOKEYB2 "node" -c "$GAMEDIR/gamepad.ini" &
elif [ -n "${GPTOKEYB:-}" ]; then
  $GPTOKEYB "node" &
fi
type pm_platform_helper >/dev/null 2>&1 && pm_platform_helper "$GAMEDIR/pmjs/bin/node"

"$GAMEDIR/pmjs/bin/pmjs" run \
  --game "$GAMEDIR/gamedata" \
  --config "$CONFIG_FILE" \
  --patch "$GAMEDIR/patches/elderfield.js" \
  --state "$GAMEDIR/cache/state" \
  --save-root "$GAMEDIR/saves" \
  --asset-cache-root "$GAMEDIR/cache/assets"
rc=$?
echo "Elderfield exited ($rc)"
pkill -TERM -f "$GAMEDIR/pmjs/share/pmjs/runner/session.cjs" 2>/dev/null || true

type pm_finish >/dev/null 2>&1 && pm_finish
exit $rc
