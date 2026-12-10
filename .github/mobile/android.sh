#!/usr/bin/env bash
set -euo pipefail
adb devices
# Google APIs images are debuggable, unlike production Play Store images.
adb root
adb wait-for-device
adb shell pm path com.android.chrome | grep '^package:'
adb shell dumpsys package com.android.chrome | grep 'versionName='
adb shell svc power stayon true
adb shell input keyevent KEYCODE_WAKEUP
adb shell wm dismiss-keyguard
cd .github/mobile
npm run mobile
