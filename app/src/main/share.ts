import { app, clipboard, ClipboardItem, dialog, ipcMain, ShareMenu, type BrowserWindow } from 'electron'
import { copyFile, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { fileNameFor, slideHref, toClipboard, toMarkdownFile, toPlainText, transcriptClipboard, withHead, type SlideLink } from '../shared/exportNotes'
import type { Store } from './store'
import { isFake } from './paths'
import { t } from '../shared/i18n'
import { projectWebsite } from '../shared/project'
import { readClean } from '../shared/cleanRead'

/** the notes on the side shown, falling back to the person's own when the enhanced ones are not there */
function notesOf(store: Pick<Store, 'notes'>, id: string, side: unknown) {
  const { mine, enhanced } = store.notes(id)
  return side === 'enhanced' && enhanced != null ? { md: enhanced, summary: true } : { md: mine, summary: false }
}

/** "<file name>_slides": the folder beside an exported file that holds its slides */
export const slidesFolderFor = (mdPath: string): string => `${basename(mdPath, extname(mdPath)) || 'notes'}_slides`

/**
 * Copy and export. The window only says which meeting and which side; the text is built here from what is saved,
 * and the file goes where the save dialog says, never to a path the window made up.
 */
export function hookShare(d: { store: Pick<Store, 'meeting' | 'notes' | 'segments'>; window: () => BrowserWindow | undefined; includeRecordingCredit: () => boolean
  /** the meeting's slides, in the order shown: meeting time and the picture's file (main/slides.ts) */
  slides?: (id: string) => Array<{ ms: number; path: string }> }) {
  const transcript = (id: string) => { const lines = d.store.segments(id); return readClean(lines) }
  ipcMain.handle('share:app-link', (event, x: unknown, y: unknown) => {
    const win = d.window()
    if (process.platform !== 'darwin' || !win || win.isDestroyed() || win.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) return false
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return false
    const zoom = event.sender.getZoomFactor()
    const [width, height] = win.getContentSize()
    new ShareMenu({ urls: [projectWebsite] }).popup({
      window: win,
      x: Math.max(0, Math.min(width - 1, Math.round(x * zoom))),
      y: Math.max(0, Math.min(height - 1, Math.round(y * zoom))),
    })
    return true
  })
  ipcMain.handle('share:copy', async (_e, id: unknown, what: unknown, side: unknown): Promise<'copied' | 'nothing' | 'failed'> => {
    if (typeof id !== 'string' || (what !== 'notes' && what !== 'transcript')) return 'nothing'
    const notes = what === 'notes' ? notesOf(d.store, id, side) : null
    const meeting = d.store.meeting(id)
    const data = notes
      ? toClipboard(notes.summary && meeting && toPlainText(notes.md).trim() ? withHead(meeting, notes.md) : notes.md, notes.summary && d.includeRecordingCredit())
      : transcriptClipboard(transcript(id))
    if (!data.text.trim()) return 'nothing'
    try {
      await clipboard.write([new ClipboardItem({ 'text/plain': data.text, 'text/html': data.html })])
      return 'copied'
    } catch (err) {
      console.error('copy failed', err)
      return 'failed'
    }
  })
  ipcMain.handle('share:save', async (_e, id: unknown, _side: unknown): Promise<'saved' | 'cancelled' | 'failed'> => {
    const m = typeof id === 'string' ? d.store.meeting(id) : undefined
    if (!m) return 'failed'
    // tests name the file themselves; people get the Mac's save panel
    let path: string | undefined = isFake() ? process.env.YOGURT_EXPORT_PATH : undefined
    if (!path) {
      const opts = { title: t('Save as file'), defaultPath: join(app.getPath('documents'), fileNameFor(m.title, m.startedAt)), filters: [{ name: t('Text file'), extensions: ['md'] }] }
      const win = d.window()
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      if (r.canceled || !r.filePath) return 'cancelled'
      path = r.filePath
    }
    let staging: string | undefined
    try {
      // Stage on the destination's filesystem: a failed write must not truncate an earlier export.
      staging = await mkdtemp(join(dirname(path), '.yogurt-export-'))
      const file = join(staging, 'notes.md')
      // slides go in a folder beside the file, numbered in the order shown, so the file's links work wherever both go
      const slides = d.slides?.(m.id) ?? []
      const folder = slidesFolderFor(path)
      const links: SlideLink[] = []
      if (slides.length) {
        await mkdir(join(staging, folder))
        for (const [i, s] of slides.entries()) {
          const name = `slide-${String(i + 1).padStart(3, '0')}${extname(s.path) || '.jpg'}`
          await copyFile(s.path, join(staging, folder, name))
          links.push({ ms: s.ms, href: slideHref(folder, name) })
        }
      }
      const notes = d.store.notes(m.id)
      await writeFile(file, toMarkdownFile(m, notes.enhanced ?? notes.mine, transcript(m.id), d.includeRecordingCredit(), notes.enhanced != null ? notes.mine : '', '', links), 'utf8')
      if (slides.length) {
        // an earlier export's slides under the same name are replaced, never mixed with these; nothing else there is touched
        const dest = join(dirname(path), folder)
        await mkdir(dest, { recursive: true })
        for (const old of await readdir(dest)) if (/^slide-\d+\.(jpg|png)$/.test(old)) await rm(join(dest, old), { force: true })
        for (const name of await readdir(join(staging, folder))) await rename(join(staging, folder, name), join(dest, name))
      }
      await rename(file, path)
      return 'saved'
    } catch (err) {
      console.error('export failed', err)
      return 'failed'
    } finally {
      if (staging) await rm(staging, { recursive: true, force: true }).catch((err) => console.warn('export cleanup failed', err))
    }
  })
}
