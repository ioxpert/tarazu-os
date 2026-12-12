import { uuidv7 } from '../sync/uuid7'
import { item, type OpLogWriter } from '../sync/oplog'

export interface ExportRecord {
  kind: 'export_csv' | 'export_excel' | 'backup'
  scope: string
  rowCount: number
  checksum?: string
  schemaVersion?: number
  approval: { approverUserId: string; reason: string }
  actorUserId: string | null
  now: number
}

/**
 * Records, as a normal sync operation, that an owner took data off this device. The file itself never syncs: the server
 * keeps only this audit row (who, when, what, how many rows), so the owner can see exports from every device.
 */
export async function recordExport(writer: OpLogWriter, r: ExportRecord): Promise<void> {
  await writer.writeAll([
    item({
      entityType: 'data_export',
      entityId: uuidv7(r.now),
      opType: 'create',
      payload: {
        kind: r.kind,
        scope: r.scope,
        rowCount: r.rowCount,
        ...(r.checksum ? { checksum: r.checksum } : {}),
        ...(r.schemaVersion !== undefined ? { schemaVersion: r.schemaVersion } : {}),
        approval: r.approval,
      },
      actorUserId: r.actorUserId,
    }),
  ])
}
