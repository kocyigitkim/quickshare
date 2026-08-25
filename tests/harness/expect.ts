// Testlerde tekrar eden doğrulamalar. Her başarısızlık mesajı, ilgili eşin
// yapılandırılmış log dökümünü içerir — "neden" hep çıktının içinde olur.

import { expect } from 'vitest'
import { join } from 'node:path'
import type { Lab } from './scenario.js'
import { receiveRootFor } from './scenario.js'
import type { Peer, Summary } from './peer.js'
import { snapshotTree, diffTrees, describeDiff, isDiffEmpty, type TreeEntry } from './fixtures.js'

/** Aktarımın iki tarafta da hatasız bittiğini doğrular. */
export function expectClean(outcome: { senderSummary: Summary; receiverSummary: Summary }, lab: Lab): void {
  const errors = [...outcome.senderSummary.errors, ...outcome.receiverSummary.errors]
  expect(errors, `aktarım hatalarla bitti\n${lab.diagnostics()}`).toEqual([])
}

/** Kaynak ağacın hedefte birebir (checksum dahil) oluştuğunu doğrular. */
export async function expectTreeDelivered(
  srcRoot: string,
  lab: Lab,
  sender: Peer,
  receiver: Peer,
  options: { subdir?: string; ignoreSymlinks?: boolean; expected?: Map<string, TreeEntry> } = {},
): Promise<void> {
  const expected = options.expected ?? (await snapshotTree(srcRoot))
  const destRoot = options.subdir === undefined ? receiveRootFor(receiver, sender) : join(receiveRootFor(receiver, sender), options.subdir)
  const actual = await snapshotTree(destRoot)
  const diff = diffTrees(expected, actual, { ignoreSymlinks: options.ignoreSymlinks })
  expect(isDiffEmpty(diff), `hedef ağaç kaynakla eşleşmiyor (${destRoot}):\n${describeDiff(diff)}\n\n${lab.diagnostics()}`).toBe(true)
}

/** Belirli bir yapılandırılmış log olayının oluştuğunu doğrular — tel seviyesi kanıt. */
export function expectLogged(peer: Peer, event: string | RegExp, message = ''): void {
  const hits = peer.logsFor(event)
  expect(hits.length, `${peer.options.name}: '${String(event)}' olayı hiç kaydedilmedi. ${message}\n${peer.formatDiagnostics(40)}`).toBeGreaterThan(0)
}

export function expectNotLogged(peer: Peer, event: string | RegExp): void {
  const hits = peer.logsFor(event)
  expect(hits.length, `${peer.options.name}: beklenmeyen '${String(event)}' olayı:\n${hits.map((h) => JSON.stringify(h)).join('\n')}`).toBe(0)
}

/** Hiçbir eşte ERROR seviyesinde kayıt olmadığını doğrular (belirtilen olaylar hariç). */
export function expectNoErrorLogs(lab: Lab, allow: (string | RegExp)[] = []): void {
  for (const peer of lab.peers) {
    const unexpected = peer.errorLogs().filter((r) => !allow.some((a) => (typeof a === 'string' ? r.event === a : a.test(r.event))))
    expect(unexpected.length, `${peer.options.name}: beklenmeyen hata kayıtları:\n${unexpected.map((r) => JSON.stringify(r, null, 2)).join('\n')}`).toBe(0)
  }
}
