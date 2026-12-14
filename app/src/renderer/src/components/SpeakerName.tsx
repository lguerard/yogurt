import { useState, type ReactNode } from 'react'
import { t } from '../../../shared/i18n'

/**
 * The name heading a speaker's turn in a finished meeting, which the person can change: every line with that name
 * (Them: the other side's lines with no name) takes the new one, and with Remember voices on the voice is remembered
 * for later meetings (main/voices). While a meeting records the name is only shown.
 */
export function SpeakerName({ id, speaker, editable, className, children, ...rest }: { id: string; speaker: string | null; editable: boolean; className: string; children: ReactNode; 'data-testid'?: string; 'data-color'?: number; 'data-folder-color'?: string }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  if (!editable) return <span className={className} {...rest}>{children}</span>
  if (editing) {
    const done = (save: boolean) => {
      setEditing(false)
      const name = value.trim()
      if (save && name && name !== speaker) void window.yogurt.transcript.nameSpeaker(id, speaker, name)
    }
    return <input data-testid="transcript-who-input" autoFocus aria-label={t('Name this speaker')} className={`${className} speaker-name-input`} value={value} maxLength={60}
      onChange={e => setValue(e.target.value)} onBlur={() => done(false)}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); done(true) } else if (e.key === 'Escape') { e.preventDefault(); done(false) } }} />
  }
  return <button type="button" title={t('Name this speaker')} className={`${className} speaker-name-button`} {...rest}
    onClick={() => { setValue(speaker ?? ''); setEditing(true) }}>{children}</button>
}
