import { pick, keepLocalCopy } from '@react-native-documents/picker'

export interface PickedFile {
  path: string
  name: string
  size: number
}

function toPlainPath(uri: string): string {
  return uri.startsWith('file://') ? uri.slice('file://'.length) : uri
}

export async function pickFiles(): Promise<PickedFile[]> {
  const results = await pick({ allowMultiSelection: true }).catch(() => [])
  if (results.length === 0) return []

  const copies = await keepLocalCopy({
    files: results.map((r) => ({ uri: r.uri, fileName: r.name ?? 'file' })) as [
      { uri: string; fileName: string },
      ...{ uri: string; fileName: string }[],
    ],
    destination: 'cachesDirectory',
  })

  const picked: PickedFile[] = []
  copies.forEach((copy, i) => {
    if (copy.status === 'success') picked.push({ path: toPlainPath(copy.localUri), name: results[i].name ?? 'file', size: results[i].size ?? 0 })
  })
  return picked
}
