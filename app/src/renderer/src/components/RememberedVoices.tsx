import { useEffect, useState } from 'react'
import { t } from '../../../shared/i18n'

/**
 * The voices Remember voices has kept (main/voices/memory.ts): each can be forgotten, or all of them at once. Shown
 * under the setting while there are any, even with it off, so what is kept can always be removed.
 */
export function RememberedVoices({ on }: { on: boolean }) {
  const [voices, setVoices] = useState<Array<{ name: string; meetings: number }>>([])
  const [busy, setBusy] = useState(false)
  const load = () => window.yogurt.voiceModel.remembered().then(setVoices, () => setVoices([]))
  useEffect(() => { void load() }, [on])
  const act = async (fn: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try { await fn() } finally { setBusy(false); void load() }
  }
  if (!voices.length) return null
  return (
    <div className="settings-row" data-testid="remembered-voices">
      <ul className="settings-row-copy flex flex-col gap-1" aria-label={t('Remember voices')}>
        {voices.map(v => (
          <li key={v.name} data-testid="remembered-voice" className="flex items-center justify-between gap-3">
            <span className="settings-label truncate">{v.name}</span>
            <button className="ghost-btn" disabled={busy} onClick={() => void act(() => window.yogurt.voiceModel.forget(v.name))}>{t('Forget')}</button>
          </li>
        ))}
      </ul>
      {voices.length > 1 && <button data-testid="remembered-voices-forget-all" className="ghost-btn" disabled={busy} onClick={() => void act(() => window.yogurt.voiceModel.forgetAll())}>{t('Forget all')}</button>}
    </div>
  )
}
