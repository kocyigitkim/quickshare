import React from 'react'
import { View, Text, StyleSheet } from 'react-native'
import Icon from '@react-native-vector-icons/ionicons'

/** Colored rounded-square file-type icon like the reference chips (PDF red, ZIP violet, video blue…). */
export default function FileTypeTile({ name, size = 36 }: { name: string; size?: number }) {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  let bg = '#5B6470'
  let icon = 'document-outline'
  let label: string | null = null
  if (ext === 'pdf') {
    bg = '#E5484D'
    icon = 'download-outline'
    label = 'PDF'
  } else if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) {
    bg = '#8B7CF6'
    icon = 'file-tray-full-outline'
    label = 'ZIP'
  } else if (['mov', 'mp4', 'mkv', 'avi', 'webm'].includes(ext)) {
    bg = '#3B82F6'
    icon = 'play'
  } else if (['jpg', 'jpeg', 'png', 'heic', 'gif', 'webp'].includes(ext)) {
    bg = '#34B379'
    icon = 'image-outline'
  } else if (['mp3', 'wav', 'flac', 'm4a', 'aac'].includes(ext)) {
    bg = '#F59E0B'
    icon = 'musical-notes-outline'
  }

  return (
    <View style={[styles.tile, { width: size, height: size, borderRadius: size * 0.3, backgroundColor: bg }]}>
      {label ? (
        <>
          <Icon name={icon as any} size={size * 0.36} color="#fff" />
          <Text style={styles.label}>{label}</Text>
        </>
      ) : (
        <Icon name={icon as any} size={size * 0.5} color="#fff" />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  tile: { alignItems: 'center', justifyContent: 'center' },
  label: { color: '#fff', fontSize: 7, fontWeight: '700', marginTop: -1 },
})
