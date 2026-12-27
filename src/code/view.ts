import { readProject, SourceError, type Parameter, type Span } from '../project/read.ts'
import type { Session } from '../session/session.ts'
import { button, create, get, pad, pressed } from '../studio/dom.ts'
import { communityPlan } from '../studio/community.ts'
import { showStrudel } from '../studio/import.ts'
import { palette } from '../studio/timeline.ts'
import type { mountEditor } from './monaco.ts'

interface Actions {
  enter(): Parameter | undefined
  leave(): void
  view(): void
  download(draft?: boolean): void
}

const load = () => import('./monaco.ts')

export function mountCode(session: Session, actions: Actions) {
  const studio = get('studio')
  const panel = get('code')
  const studioTab = get('studio-tab')
  const codeTab = get<HTMLButtonElement>('code-tab')
  const tracks = get('source-tracks')
  const message = get('diagnostic')
  const loading = get('loading')
  const guard = get('draft-guard')
  const apply = get<HTMLButtonElement>('apply')
  const revert = get<HTMLButtonElement>('revert')
  const download = get<HTMLButtonElement>('export-draft')
  let editor: ReturnType<typeof mountEditor> | undefined
  let pending = false
  let parameter: Parameter | undefined
  // A range from Studio, such as one bar of notes, to select on the next visit.
  let target: Span | undefined
  let buttons: HTMLButtonElement[] = []

  function status(text: string, state = 'applied') {
    message.textContent = text
    message.dataset.state = state
  }

  function controls() {
    const dirty = session.dirty
    apply.disabled = !dirty || !editor
    revert.disabled = download.disabled = !dirty
    for (const jump of buttons) jump.disabled = dirty
    codeTab.classList.toggle('dirty', dirty)
    if (dirty) status('Unapplied draft. Playback uses the last applied version.', 'draft')
    else {
      const count = session.project.tracks.length
      status(`Applied · ${count} ${count === 1 ? 'track' : 'tracks'} · ${session.project.length} cycles`)
    }
  }

  function highlight(index: number) {
    session.select(index)
    buttons.forEach((item, i) => pressed(item, i === session.selected))
  }

  function reveal(index: number, key?: Parameter) {
    if (session.dirty || !editor) return
    const track = session.project.tracks[index]
    highlight(index)
    const range = target ?? (key && track.controls[key]) ?? track.controls.lpf ?? track.literal
    target = undefined
    editor.reveal(range)
  }

  function sync(keepView = false) {
    const { title, tracks: voices } = session.project
    get('filename').textContent = title + '.strudel'
    get('source-count').textContent = pad(voices.length)
    buttons = voices.map((track, i) => {
      const item = button('', 'Go to ' + track.name, () => reveal(i))
      item.style.setProperty('--tint', palette[i % palette.length])
      item.append(create('small', '', pad(i + 1)), create('span', '', track.name), create('code', '', track.synth))
      return item
    })
    tracks.replaceChildren(...buttons)
    editor!.sync(session.draft, keepView)
    controls()
    highlight(session.selected)
  }

  function tab(code: boolean) {
    guard.hidden = true
    panel.hidden = !code
    studio.hidden = code
    document.body.classList.toggle('coding', code)
    pressed(codeTab, code)
    pressed(studioTab, !code)
    actions.view()
  }

  function leave() {
    if (panel.hidden) return
    if (session.dirty) {
      guard.hidden = false
      apply.focus()
      return
    }
    tab(false)
    studioTab.focus()
    actions.leave()
  }

  // The background reader only knows native projects. A community draft
  // needs an explicit Apply to check whether it can be converted.
  function draftIssue(text: string) {
    if (/(?:^|[\s;(,])(?:[\w$]+\s*:|(?:s|sound|n|chord|setcps|arrange)\s*\()|\.(?:sound|scale|bank)\s*\(/m.test(session.draft)) {
      editor?.mark()
      status('Strudel draft. Press Apply to check for a conversion to editable steps.', 'draft')
    } else status(text, 'error')
  }

  let request = 0
  async function resolve(commit: boolean) {
    const current = ++request
    if (!session.dirty) return
    if (!editor) {
      if (!commit) {
        session.revert()
        controls()
        leave()
      }
      return
    }
    const offset = editor.offset()
    if (commit) {
      try {
        session.applyDraft(offset)
      } catch (error) {
        const { draft, project } = session
        const fresh = () => current === request && session.draft === draft && session.project === project
        try {
          editor.mark()
          status('Checking Strudel pattern…', 'loading')
          const plan = await communityPlan(draft, project.title, error)
          if (!fresh()) return
          status('Apply to review the conversion to editable steps.', 'draft')
          showStrudel(plan, true, () => actions.download(true), converted => {
            if (!fresh()) return
            session.applyDraft(undefined, converted.source)
            sync()
            if (!guard.hidden) leave()
          })
        } catch (issue) {
          if (!fresh()) return
          const problem = issue instanceof SourceError ? issue :
            new SourceError(issue instanceof Error ? issue.message : 'Could not apply this pattern.', { start: offset, end: offset + 1 })
          status(`${editor.mark(problem)} · ${problem.message}`, 'error')
        }
        return
      }
    } else session.revert()
    sync(commit)
    if (!guard.hidden) leave()
    else if (!commit) reveal(session.selected, parameter)
  }

  async function enter(draftLabel = 'Recovered draft') {
    if (!panel.hidden) return
    parameter = actions.enter()
    get('filename').textContent = session.project.title + '.strudel'
    tab(true)
    controls()
    if (pending) return
    if (!editor) {
      pending = true
      loading.hidden = false
      loading.textContent = 'Loading Monaco…'
      status('Opening Code…', 'loading')
      try {
        const { mountEditor } = await load()
        if (panel.hidden) return
        editor = mountEditor(get('editor'), session.draft, {
          edit(text) {
            request++
            session.setDraft(text)
            editor?.mark()
            guard.hidden = true
            controls()
          },
          issue(text) { if (session.dirty) draftIssue(text) },
          cursor(offset, label) {
            get('caret').textContent = label
            if (session.dirty) return
            const index = session.project.tracks.findIndex(t => offset >= t.start && offset <= t.end)
            if (index >= 0 && index !== session.selected) highlight(index)
          },
          apply: () => resolve(true),
          leaveEditor: () => codeTab.focus(),
          download: () => actions.download(),
        })
        loading.hidden = true
      } catch {
        loading.textContent = session.dirty ? 'Monaco could not load. Export or revert the recovered draft.'
          : 'Monaco could not load. Return to Studio to keep working.'
        status('Your applied project is still available from the gear menu.', 'error')
        return
      } finally {
        pending = false
      }
    }
    sync()
    if (!session.dirty) return reveal(session.selected, parameter)
    status(draftLabel + '. Playback uses the last applied version.', 'draft')
    try {
      readProject(session.draft)
    } catch (error) {
      if (error instanceof SourceError) {
        draftIssue(`${draftLabel} · ${editor.mark(error)} · ${error.message}`)
      }
    }
  }

  studioTab.onclick = leave
  // Like Play, the tab waits until the project is open. Before that a click on it would do nothing.
  codeTab.onclick = () => enter()
  // Monaco is large, so a visit that stays in Studio never loads it. It starts loading when the pointer or the focus
  // reaches the tab. A failure here stays quiet, because opening Code tries again and reports it.
  codeTab.onpointerenter = codeTab.onfocus = () => { load().catch(() => {}) }
  codeTab.disabled = false
  apply.onclick = () => resolve(true)
  revert.onclick = () => resolve(false)
  download.onclick = () => actions.download(true)
  return {
    get open() { return !panel.hidden },
    reset(open: boolean, draftLabel?: string) {
      tab(false)
      controls()
      get('caret').textContent = ''
      if (open || session.dirty) void enter(draftLabel)
    },
    refresh() { if (editor && !panel.hidden) sync() },
    edit(range: Span) {
      if (!panel.hidden) return
      target = range
      void enter()
    },
  }
}
