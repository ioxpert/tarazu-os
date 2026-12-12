import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { recordExport } from '../export/audit'
import { createBackup, verifyBackup, type BackupCheck } from '../export/backup'
import { csvBundle, excelBundle } from '../export/bundle'
import { saveFile } from '../export/save'
import { useApp } from './app'
import { Banner, Button } from './components'
import { ApprovalModal } from './common'

type Action = 'export_csv' | 'export_excel' | 'backup'
const stamp = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)

/** Settings > Data: export for the accountant and a device backup. Each one needs the owner PIN and is audited. */
export function DataSettings() {
  const { t } = useTranslation()
  const app = useApp()
  const [asking, setAsking] = useState<Action | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [check, setCheck] = useState<BackupCheck | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const run = async (action: Action, approval: { approverUserId: string; reason: string }) => {
    if (!app.db || !app.rt) return
    setBusy(true)
    setMsg(null)
    try {
      const name = `tarazu-${action === 'backup' ? 'backup' : 'export'}-${stamp()}`
      let rowCount: number
      let result: Awaited<ReturnType<typeof saveFile>>
      let checksum: string | undefined
      let schemaVersion: number | undefined
      if (action === 'backup') {
        const b = await createBackup(app.db)
        result = await saveFile(`${name}.tarazu-backup`, b.blob, 'application/x-ndjson', '.tarazu-backup')
        rowCount = b.rowCount
        checksum = b.checksum
        schemaVersion = b.schemaVersion
      } else if (action === 'export_csv') {
        const b = await csvBundle(app.db)
        result = await saveFile(`${name}.zip`, new Blob([b.bytes as BlobPart], { type: 'application/zip' }), 'application/zip', '.zip')
        rowCount = b.rowCount
      } else {
        const b = await excelBundle(app.db)
        result = await saveFile(`${name}.xlsx`, new Blob([b.bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx')
        rowCount = b.rowCount
      }
      if (result === 'cancelled') return
      await recordExport(app.rt.writer, { kind: action, scope: 'all', rowCount, checksum, schemaVersion, approval, actorUserId: app.rt.config.actorUserId ?? null, now: Date.now() })
      void app.rt.refresh()
      setMsg({ kind: 'ok', text: t(`data.done.${action}`, { rows: rowCount }) })
    } catch {
      setMsg({ kind: 'error', text: t('data.failed') })
    } finally {
      setBusy(false)
    }
  }

  const verify = async (file: File | undefined) => {
    if (!file) return
    setCheck(await verifyBackup(new Uint8Array(await file.arrayBuffer())))
  }

  return (
    <section className="field" data-testid="data-settings">
      <span className="label">{t('data.title')}</span>
      <span className="hint">{t('data.hint')}</span>
      {msg && <Banner kind={msg.kind}>{msg.text}</Banner>}
      <div className="tender-row">
        {(['export_csv', 'export_excel', 'backup'] as const).map((a) => (
          <Button key={a} disabled={busy || !app.rt} onClick={() => setAsking(a)} data-testid={`data-${a}`}>{t(`data.${a}`)}</Button>
        ))}
      </div>
      <Button onClick={() => fileRef.current?.click()} data-testid="data-verify">{t('data.verify')}</Button>
      <input ref={fileRef} type="file" hidden onChange={(e) => void verify(e.target.files?.[0])} data-testid="data-verify-file" />
      {check && (
        <Banner kind={check.valid ? 'ok' : 'error'}>
          <span data-testid="data-verify-result">
            {check.valid ? t('data.valid', { schema: check.schemaVersion, ops: check.operations }) : t(`data.invalid.${check.reason}`)}
          </span>
        </Banner>
      )}
      <span className="hint">{t('data.restoreLater')}</span>
      {asking && app.db && (
        <ApprovalModal
          db={app.db}
          title={t(`data.pin.${asking}`)}
          defaultReason={t('data.defaultReason')}
          onCancel={() => setAsking(null)}
          onApproved={(a) => {
            const action = asking
            setAsking(null)
            void run(action, a)
          }}
        />
      )}
    </section>
  )
}
