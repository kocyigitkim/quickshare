#!/usr/bin/env bash
# Android cihaz/emülatörde QuickShare'i kurar, başlatır ve yapılandırılmış
# logları tests/.artifacts/android.log dosyasına akıtır.
set -euo pipefail
cd "$(dirname "$0")/../.."
ART="tests/.artifacts"; mkdir -p "$ART"

if ! adb devices | grep -qE "device$"; then
  echo "HATA: adb bağlı bir cihaz görmüyor. 'adb devices' çıktısını kontrol edin." >&2
  exit 1
fi

echo "== Cihaz bilgisi =="
adb shell getprop ro.product.model
adb shell getprop ro.build.version.release
echo "== Boş depolama =="
adb shell df -h /data | tail -1

echo "== Kurulum ve başlatma =="
( cd mobile && npx react-native run-android )

echo "== Log akışı: $ART/android.log =="
adb logcat -c
# ReactNativeJS satırları QuickShare'in yapılandırılmış log çıktısını taşır.
adb logcat -s ReactNativeJS:V ReactNative:V AndroidRuntime:E \
  | tee "$ART/android.log"
