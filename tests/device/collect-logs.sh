#!/usr/bin/env bash
# Cihaz üzerindeki QuickShare log dosyalarını tests/.artifacts altına çeker.
set -euo pipefail
cd "$(dirname "$0")/../.."
ART="tests/.artifacts"; mkdir -p "$ART"
PLATFORM="${1:-}"

case "$PLATFORM" in
  android)
    PKG="${2:-com.quicksharemobile}"
    echo "== $PKG cache/quickshare-logs =="
    adb exec-out run-as "$PKG" tar c cache/quickshare-logs 2>/dev/null | tar x -C "$ART" \
      || echo "UYARI: run-as başarısız (release derlemesi olabilir). Uygulama içinden __qs.logs.dumpLogs() kullanın."
    ;;
  ios)
    BUNDLE="${2:-org.reactjs.native.example.QuickShareMobile}"
    CONTAINER=$(xcrun simctl get_app_container booted "$BUNDLE" data)
    echo "== $CONTAINER/Library/Caches/quickshare-logs =="
    cp -R "$CONTAINER/Library/Caches/quickshare-logs" "$ART/ios-logs" 2>/dev/null \
      || echo "UYARI: log dizini bulunamadı; uygulama en az bir kez çalıştırılmalı."
    ;;
  *)
    echo "Kullanım: $0 <android|ios> [paket-adı]" >&2
    exit 1
    ;;
esac
echo "Toplandı: $ART"
