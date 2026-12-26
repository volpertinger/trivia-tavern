#!/usr/bin/env bash
set -euo pipefail
adb devices
# Google APIs images are debuggable, unlike production Play Store images.
# Restarting adbd can close the transport before "adb root" gets its reply.
# Verify the new shell even when the restart command reported a disconnect.
ensure_root() {
  local attempt
  for attempt in 1 2 3; do
    if timeout 20s adb wait-for-device; then
      timeout 15s adb root || echo "Checking adbd after interrupted root request" >&2
      if timeout 20s adb wait-for-device && [[ $(timeout 10s adb shell id -u) == 0 ]]; then
        return 0
      fi
    fi
    echo "Root shell unavailable (attempt $attempt/3)" >&2
    if (( attempt < 3 )); then sleep 2; fi
  done
  return 1
}
ensure_root
adb shell pm path com.android.chrome | grep '^package:'
adb shell dumpsys package com.android.chrome | grep 'versionName='
adb shell svc power stayon true
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
cd .github/mobile
npm run mobile
