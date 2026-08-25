#!/usr/bin/env bash
# iOS simülatör/cihazda QuickShare'i kurar, başlatır ve logları
# tests/.artifacts/ios.log dosyasına akıtır.
set -euo pipefail
cd "$(dirname "$0")/../.."
ART="tests/.artifacts"; mkdir -p "$ART"

echo "== Simülatör durumu =="
xcrun simctl list devices booted

echo "== Kurulum ve başlatma =="
( cd mobile && npx react-native run-ios )

echo "== Log akışı: $ART/ios.log =="
# Hermes console.log çıktısı OS_ACTIVITY üzerinden akar.
xcrun simctl spawn booted log stream --style compact --level debug \
  --predicate 'processImagePath CONTAINS "QuickShare"' \
  | tee "$ART/ios.log"
