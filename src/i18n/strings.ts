// Bilingual (English + Turkish) string tables for the renderer.
// Placeholders use positional {0}, {1}, ... substitution (see i18n/index.tsx `t`).

export const tr: Record<string, string> = {
  // App.tsx — header
  'main.subtitle': 'Aynı ağdaki cihazlara hızlı aktarım',
  'header.settingsAriaLabel': 'Alım ayarları',

  // App.tsx — settings panel
  'settings.title': 'Alım Ayarları',
  'settings.autoAccept.label': 'Gelen aktarımları otomatik kabul et',
  'settings.defaultDir.label': 'Varsayılan klasör',
  'settings.defaultDir.default': 'İndirilenler/QuickShare',
  'settings.reset': 'Sıfırla',
  'settings.change': 'Değiştir',
  'settings.language.label': 'Dil / Language',
  'settings.language.system': 'Sistem',
  'settings.language.tr': 'Türkçe',
  'settings.language.en': 'English',

  // App.tsx — drop zone / selection
  'dropzone.title': 'Dosya veya klasör seç',
  'dropzone.subtitle': 'Belge, fotoğraf, video ve klasörler — ya da buraya sürükle',
  'chip.removeAriaLabel': 'Kaldır',
  'total.label': 'Toplam:',
  'total.filesAndApps': '{0} dosya · {1} uygulama',
  'total.items': '{0} öğe',

  // App.tsx — apps card
  'apps.title': 'Uygulama Aktar',
  'apps.loading': 'Uygulamalar yükleniyor…',
  'apps.table.name': 'Uygulama',
  'apps.table.data': 'Verileriyle',
  'apps.row.transferAriaLabel': '{0} verileriyle aktar',

  // App.tsx — devices
  'devices.title': 'Cihazlar',
  'devices.filter.trusted': 'Güvenilir',
  'devices.filter.new': 'Yeni',
  'devices.filter.all': 'Tümü',
  'devices.empty': 'Ağda başka bir QuickShare cihazı bulunamadı',
  'devices.divider.new': 'Yeni cihazlar',
  'devices.status.online': 'Çevrimiçi',
  'devices.status.offline': 'Çevrimdışı',
  'devices.status.newFound': 'Yeni bulundu',
  'devices.badge.paired': 'Eşleşmiş',
  'devices.badge.new': 'Yeni',

  // App.tsx — ongoing / footer
  'ongoing.title': 'İşlemler',
  'footer.transfer': 'Aktar',

  // Common
  'common.back': 'Geri',

  // TransferView.tsx — session state labels (main window)
  'state.idle': 'Boşta',
  'state.connecting': 'Bağlanıyor…',
  'state.reconnecting': 'Yeniden bağlanılıyor…',
  'state.awaitingConfirmation': 'Kod onayı bekleniyor',
  'state.incomingRequest': 'İstek bekliyor',
  'state.sending': 'Gönderiliyor',
  'state.receiving': 'Alınıyor',
  'state.failed': 'Başarısız',
  'state.closed': 'Tamamlandı',

  // TransferView.tsx — destination row
  'dest.label': 'Kaydedilecek yer',

  // TransferView.tsx — request line
  'request.apps': 'Uygulama aktarımı: {0}',
  'request.itemsWithNames': '{0} öğe · {1}',

  // TransferView.tsx — incoming request screen
  'incoming.title': 'Gelen Aktarım İsteği',
  'incoming.trustedBadge': 'Güvenilir',
  'incoming.appsNote': 'Uygulamalar ve verileri sistem konumlarına kurulacak.',
  'incoming.reject': 'Reddet',
  'incoming.accept': 'Kabul Et',

  // TransferView.tsx — pairing screen
  'pairing.title': 'Eşleşme Onayı',
  'pairing.question.line1': 'Her iki cihazda da aynı',
  'pairing.question.line2': 'kod görünüyor mu?',
  'pairing.subtitle.line1': 'Aynı kodu görüyorsanız cihazlarınızı',
  'pairing.subtitle.line2': 'güvenle eşleştirebilirsiniz.',
  'pairing.thisDevice': 'Bu cihaz',
  'pairing.role.sender': 'Gönderici',
  'pairing.role.receiver': 'Alıcı',
  'pairing.securityNote': 'İlk eşleşmeden sonra bu cihaz güvenilir olarak kaydedilir.',
  'pairing.confirm': 'Eşleşiyor, Onayla',

  // TransferView.tsx — progress screen
  'transfer.title': 'Aktarım',
  'transfer.inProgress': 'Devam ediyor',
  'transfer.percentComplete': '%{0} tamamlandı',
  'transfer.fileProgress': 'Dosya {0} / {1}',
  'stat.total': 'Toplam',
  'stat.speed': 'Hız',
  'stat.remaining': 'Kalan süre',
  'stat.destination': 'Hedef',
  'transfer.channelsTitle': 'Paralel TCP Kanalları ({0})',
  'transfer.channelLabel': 'Kanal {0}',
  'transfer.shaTitle': 'SHA-256 doğrulama',
  'transfer.shaSubtitle': 'Aktarım sonunda yapılacak',
  'transfer.cancel': 'İptal Et',

  // TransferView.tsx — summary screen
  'summary.title': 'Özet',
  'summary.success': 'Aktarım tamamlandı',
  'summary.failed': 'Aktarım tamamlanamadı',
  'summary.partial': 'Aktarım sorunlu tamamlandı',
  'summary.successDesc': 'Tüm dosyalar başarıyla aktarıldı.',
  'summary.errorsDesc': '{0} dosyada sorun oluştu.',
  'summary.interruptedDesc': 'Aktarım yarıda kesildi.',
  'stat.files': 'dosya',
  'stat.duration': 'Süre',
  'stat.avgSpeed': 'Ort. hız',
  'checksum.ok': 'Checksum doğrulandı',
  'checksum.bad': 'Checksum doğrulanamadı',
  'problems.title': 'Sorunlar',
  'problems.none.title': '0 sorun',
  'problems.none.subtitle': 'Sorun bulunamadı',
  'summary.newTransfer': 'Yeni aktarım',

  // TrayPanel.tsx
  'tray.empty': 'Aktif bağlantı yok',
  'trayState.idle': 'Boşta',
  'trayState.connecting': 'Bağlanıyor',
  'trayState.reconnecting': 'Yeniden bağlanılıyor',
  'trayState.awaitingConfirmation': 'Onay bekleniyor',
  'trayState.incomingRequest': 'İstek bekliyor',
  'trayState.sending': 'Gönderiliyor',
  'trayState.receiving': 'Alınıyor',
  'trayState.failed': 'Başarısız',
  'trayState.closed': 'Tamamlandı',
}

export const en: Record<string, string> = {
  // App.tsx — header
  'main.subtitle': 'Fast transfer to devices on the same network',
  'header.settingsAriaLabel': 'Receive settings',

  // App.tsx — settings panel
  'settings.title': 'Receive Settings',
  'settings.autoAccept.label': 'Automatically accept incoming transfers',
  'settings.defaultDir.label': 'Default folder',
  'settings.defaultDir.default': 'Downloads/QuickShare',
  'settings.reset': 'Reset',
  'settings.change': 'Change',
  'settings.language.label': 'Dil / Language',
  'settings.language.system': 'System',
  'settings.language.tr': 'Türkçe',
  'settings.language.en': 'English',

  // App.tsx — drop zone / selection
  'dropzone.title': 'Choose file or folder',
  'dropzone.subtitle': 'Documents, photos, videos and folders — or drag them here',
  'chip.removeAriaLabel': 'Remove',
  'total.label': 'Total:',
  'total.filesAndApps': '{0} files · {1} apps',
  'total.items': '{0} items',

  // App.tsx — apps card
  'apps.title': 'Transfer Apps',
  'apps.loading': 'Loading apps…',
  'apps.table.name': 'App',
  'apps.table.data': 'With data',
  'apps.row.transferAriaLabel': 'Transfer {0} with data',

  // App.tsx — devices
  'devices.title': 'Devices',
  'devices.filter.trusted': 'Trusted',
  'devices.filter.new': 'New',
  'devices.filter.all': 'All',
  'devices.empty': 'No other QuickShare device found on the network',
  'devices.divider.new': 'New devices',
  'devices.status.online': 'Online',
  'devices.status.offline': 'Offline',
  'devices.status.newFound': 'Newly found',
  'devices.badge.paired': 'Paired',
  'devices.badge.new': 'New',

  // App.tsx — ongoing / footer
  'ongoing.title': 'Transfers',
  'footer.transfer': 'Transfer',

  // Common
  'common.back': 'Back',

  // TransferView.tsx — session state labels (main window)
  'state.idle': 'Idle',
  'state.connecting': 'Connecting…',
  'state.reconnecting': 'Reconnecting…',
  'state.awaitingConfirmation': 'Waiting for code confirmation',
  'state.incomingRequest': 'Waiting for request',
  'state.sending': 'Sending',
  'state.receiving': 'Receiving',
  'state.failed': 'Failed',
  'state.closed': 'Completed',

  // TransferView.tsx — destination row
  'dest.label': 'Save location',

  // TransferView.tsx — request line
  'request.apps': 'App transfer: {0}',
  'request.itemsWithNames': '{0} items · {1}',

  // TransferView.tsx — incoming request screen
  'incoming.title': 'Incoming Transfer Request',
  'incoming.trustedBadge': 'Trusted',
  'incoming.appsNote': 'Apps and their data will be installed to system locations.',
  'incoming.reject': 'Reject',
  'incoming.accept': 'Accept',

  // TransferView.tsx — pairing screen
  'pairing.title': 'Pairing Confirmation',
  'pairing.question.line1': 'Does the same code appear',
  'pairing.question.line2': 'on both devices?',
  'pairing.subtitle.line1': 'If you see the same code, you can',
  'pairing.subtitle.line2': 'safely pair your devices.',
  'pairing.thisDevice': 'This device',
  'pairing.role.sender': 'Sender',
  'pairing.role.receiver': 'Receiver',
  'pairing.securityNote': 'After the first pairing, this device is saved as trusted.',
  'pairing.confirm': 'It matches, Confirm',

  // TransferView.tsx — progress screen
  'transfer.title': 'Transfer',
  'transfer.inProgress': 'In progress',
  'transfer.percentComplete': '{0}% completed',
  'transfer.fileProgress': 'File {0} / {1}',
  'stat.total': 'Total',
  'stat.speed': 'Speed',
  'stat.remaining': 'Time remaining',
  'stat.destination': 'Destination',
  'transfer.channelsTitle': 'Parallel TCP Channels ({0})',
  'transfer.channelLabel': 'Channel {0}',
  'transfer.shaTitle': 'SHA-256 verification',
  'transfer.shaSubtitle': 'Will be done at the end of the transfer',
  'transfer.cancel': 'Cancel',

  // TransferView.tsx — summary screen
  'summary.title': 'Summary',
  'summary.success': 'Transfer completed',
  'summary.failed': 'Transfer could not be completed',
  'summary.partial': 'Transfer completed with issues',
  'summary.successDesc': 'All files were transferred successfully.',
  'summary.errorsDesc': 'An issue occurred with {0} file(s).',
  'summary.interruptedDesc': 'Transfer was interrupted.',
  'stat.files': 'files',
  'stat.duration': 'Duration',
  'stat.avgSpeed': 'Avg. speed',
  'checksum.ok': 'Checksum verified',
  'checksum.bad': 'Checksum could not be verified',
  'problems.title': 'Issues',
  'problems.none.title': '0 issues',
  'problems.none.subtitle': 'No issues found',
  'summary.newTransfer': 'New transfer',

  // TrayPanel.tsx
  'tray.empty': 'No active connection',
  'trayState.idle': 'Idle',
  'trayState.connecting': 'Connecting',
  'trayState.reconnecting': 'Reconnecting',
  'trayState.awaitingConfirmation': 'Waiting for confirmation',
  'trayState.incomingRequest': 'Waiting for request',
  'trayState.sending': 'Sending',
  'trayState.receiving': 'Receiving',
  'trayState.failed': 'Failed',
  'trayState.closed': 'Completed',
}
