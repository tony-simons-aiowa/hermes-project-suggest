import * as sdk from '@hermes/plugin-sdk'
import { useMemo, useSyncExternalStore } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const { host } = sdk
const LIMIT = 50
const WATCHED = [
  'activeSessionId', 'focusedSessionId', 'focusedStoredSessionId', 'focusedSessionOwner',
  'focusedSessionProfile', 'profile', 'gatewayProfile', 'connectionId', 'cwd', 'gateway',
  'busy', 'awaitingResponse', 'busyBySession',
]
// Folder names that hold other work rather than one project. Offering to save one of
// them would make every folder inside it resolve to that Project as an ancestor.
const CONTAINERS = new Set([
  '3d objects', 'application data', 'applications', 'appdata', 'apps', 'bitbucket', 'checkouts', 'clients',
  'clones', 'code', 'codebases', 'contacts', 'desktop', 'dev', 'developer', 'development', 'documents',
  'downloads', 'dropbox', 'favorites', 'git', 'github', 'gitlab', 'library', 'links', 'movies', 'music',
  'onedrive', 'pictures', 'projects', 'public', 'repos', 'repositories', 'saved games', 'searches',
  'sites', 'source', 'src', 'templates', 'videos', 'work', 'workspace', 'workspaces',
])
// Any path component with one of these names is working state, never a project.
const SKIPPED = new Set(['appdata', 'application data', 'local settings', 'appdat~1', 'applic~1', 'locals~1', 'cache', 'caches', 'node_modules', 'scratch', 'snap', 'temp', 'temporaryitems', 'tmp'])
const validId = id => typeof id === 'string' && id !== 'new' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(id)
const validProfile = profile => typeof profile === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(profile)
const validPart = part => part.length > 0 && part.length <= 255 && part.trim() === part &&
  !part.startsWith('.') && !part.startsWith('-') && !/[\x00-\x1f\x7f]/.test(part)
// Windows file names also forbid these characters; a trailing dot is stripped by the OS.
const validWinPart = part => validPart(part) && !/[<>:"|?*]/.test(part) && !part.endsWith('.')
const SHARED_WINDOWS_USERS = new Set(['all users', 'default', 'default user', 'defaultuser0', 'public'])
const dirsAllowed = dirs => { const last = dirs.at(-1).toLowerCase(); return dirs.every(dir => !SKIPPED.has(dir.toLowerCase())) && !CONTAINERS.has(last) && !last.startsWith('onedrive - ') }
// The folder's own basename: Windows paths split on backslash, POSIX paths on slash.
const baseName = path => path.split(/^[A-Za-z]:\\/.test(path) ? '\\' : '/').at(-1)

function workspace(path) {
  if (typeof path !== 'string' || path.length > 512) return false
  // Windows: a folder beneath a drive's Users directory, backslash paths only, with no
  // empty parts, no AppData/working-state component and no Windows-shared profile.
  if (/^[A-Za-z]:\\/.test(path)) {
    const rest = path.slice(3).split('\\')
    if (rest.length < 3 || !rest.every(validWinPart) || rest[0].toLowerCase() !== 'users') return false
    const dirs = rest.slice(1)
    if (dirs[1].toLowerCase() === 'documents' && dirs[2]?.toLowerCase() === 'codex') return false
    return !SHARED_WINDOWS_USERS.has(dirs[0].toLowerCase()) && dirsAllowed(dirs)
  }
  const parts = path.split('/')
  // Conservative local POSIX workspaces: a named folder beneath a user home (macOS /Users, Linux /home).
  // No normalization or inferred path is used to qualify a suggestion.
  if (parts.length < 4 || parts[0] !== '' || (parts[1] !== 'Users' && parts[1] !== 'home')) return false
  const dirs = parts.slice(2)
  if (!dirs.every(validPart)) return false
  if (dirs[0].toLowerCase() === 'shared' || dirs[1].toLowerCase() === 'library') return false
  if (!dirsAllowed(dirs)) return false
  if (dirs[1].toLowerCase() === 'documents' && dirs[2]?.toLowerCase() === 'codex') return false
  return true
}

function contextFor(scope, requireIdle = true) {
  try {
    const s = host.state
    const runtime = s.focusedSessionId.get(), stored = s.focusedStoredSessionId.get()
    const owner = s.focusedSessionOwner.get(), profile = s.focusedSessionProfile.get()
    const cwd = s.cwd.get(), epoch = sdk.gatewayActivationEpoch()
    if (!validId(runtime) || !validId(stored) || scope.sessionId !== runtime || scope.storedSessionId !== stored ||
      s.activeSessionId.get() !== runtime || !workspace(cwd) || !Number.isFinite(epoch)) return null
    if (s.connectionId.get() !== 'local' || host.activeConnectionId() !== 'local' ||
      host.servedByHermesCloud() !== false || owner?.connectionId !== 'local' || owner.profile !== profile ||
      !validProfile(profile) || s.profile.get() !== profile || s.gatewayProfile.get() !== profile || s.gateway.get() !== 'open') return null
    if (requireIdle && (s.busy.get() !== false || s.awaitingResponse.get() !== false || s.busyBySession.get()?.[runtime] !== false)) return null
    return { runtime, stored, profile, cwd, epoch }
  } catch {
    return null
  }
}
const identity = value => JSON.stringify(value)
const sessionPath = ({ stored, profile, cwd }) => identity(['local', profile, stored, cwd])
const projectParams = ({ cwd, profile }) => ({ cwd, profile })

async function repeatWorkspace(context, current) {
  const { cwd, profile, stored } = context
  if (!current()) return false
  const native = await host.request('session.list', { limit: LIMIT, profile })
  if (!current() || !Array.isArray(native?.sessions) || native.sessions.length > LIMIT) return false
  const ids = native.sessions.map(row => ({ id: row?.id, cwd: row?.cwd }))
  if (ids.filter(row => row.id === stored).length !== 1) return false

  // The native compact list lacks cwd and orders by recent activity.
  // Join its exact IDs to the public SDK's bounded, creation-ordered rows.
  const persisted = await host.listPersistedSessions(
    { connectionId: 'local', mode: 'local', profile, targetProfile: profile }, { limit: LIMIT, profile })
  if (!current() || !Array.isArray(persisted?.sessions) || persisted.errors?.length || persisted.storage?.[profile]) return false
  const rows = persisted.sessions.slice(0, LIMIT).map(row => ({ id: row?.id, cwd: row?.cwd }))
  const index = rows.findIndex(row => row.id === stored)
  if (index < 0 || rows[index].cwd !== cwd || rows.filter(row => row.id === stored).length !== 1) return false
  const corroborated = id => {
    const matches = ids.filter(row => row.id === id)
    return matches.length === 1 && (matches[0].cwd === undefined || matches[0].cwd === cwd)
  }
  return corroborated(stored) && rows.slice(index + 1).some(row =>
    validId(row.id) && row.id !== stored && row.cwd === cwd &&
    rows.filter(other => other.id === row.id).length === 1 && corroborated(row.id))
}

async function lookup(context) {
  const result = await host.request('projects.for_cwd', projectParams(context))
  if (result?.cwd !== context.cwd || !Object.hasOwn(result, 'project') ||
    (result.project !== null && !validId(result.project?.id))) throw Error('Unverified workspace')
  return result.project
}

function exactProject(project, cwd) {
  return validId(project?.id) && project.primary_path === cwd &&
    Array.isArray(project.folders) && project.folders.some(folder => folder?.path === cwd)
}

const bannerStyle = {
  display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', padding: '8px 10px',
  border: '1px solid var(--border)', borderRadius: '8px', background: 'var(--card)', color: 'var(--foreground)',
  fontSize: '0.8125rem', lineHeight: 1.4, marginBottom: '6px',
}
const buttonStyle = {
  font: 'inherit', padding: '4px 8px', borderRadius: '6px', cursor: 'pointer',
  border: '1px solid var(--border)', background: 'var(--background)', color: 'var(--foreground)',
}

function controller(scope, ctx, dismissed, reservations, controllers) {
  let context = null, key = ''
  let chatKey = '', revision = 0
  let snapshot = null, listener = null
  let terminal = null, notice = null, wasIdle = false
  let settled = null
  let detach = []
  const publish = next => { snapshot = next; listener?.() }
  const ready = (expected, notice) => notice ? { kind: 'ready', context: expected, notice } : { kind: 'ready', context: expected }
  const isCurrent = (expected, version) => listener !== null && version === revision && identity(contextFor(scope)) === identity(expected)
  const wasDismissed = id => {
    try { return dismissed.has(id) || ctx.storage.get(`dismissed:${id}`, false) === true }
    catch { return true }
  }

  async function check(expected, version) {
    const current = () => isCurrent(expected, version)
    try {
      const repeat = await repeatWorkspace(expected, current)
      if (!current()) return
      if (!repeat) { settled = 'hidden'; return }
      const existing = await lookup(expected)
      if (!current()) return
      settled = existing === null ? 'ready' : 'hidden'
      if (settled === 'ready') publish(ready(expected, notice))
    } catch { /* Missing or ambiguous evidence suppresses the banner. */ }
  }

  function refresh(force = false) {
    if (listener === null) return
    // A chat turn changes actionability, not workspace identity. Keep the settled
    // display decision, but invalidate any in-flight click.
    const chat = contextFor(scope, false)
    const nextChatKey = identity(chat)
    if (nextChatKey !== chatKey) {
      chatKey = nextChatKey
      settled = null
      terminal = null
      notice = null
    }
    const next = contextFor(scope)
    if (wasIdle && !next && terminal) terminal = null
    wasIdle = Boolean(next)
    const nextKey = identity(next)
    if (!force && nextKey === key) return
    key = nextKey
    context = next
    const version = ++revision
    publish(terminal)
    if (!next) return
    const id = sessionPath(next)
    if (wasDismissed(id) || reservations.has(id)) return
    if (settled === 'ready') publish(ready(next, notice))
    else if (settled === null) void check(next, version)
  }

  function subscribe(notify) {
    listener = notify
    detach = WATCHED.map(name => host.state[name].listen(() => refresh()))
    // Woken only when a reservation for this exact chat, profile and folder is released,
    // never by another chat's save finishing.
    const wake = released => { if (context && sessionPath(context) === released) refresh(true) }
    controllers.add(wake)
    refresh()
    return () => {
      controllers.delete(wake)
      for (const off of detach) off()
      detach = []
      listener = null
      revision++
      key = ''
      chatKey = ''
      settled = null
      terminal = null
      notice = null
      wasIdle = false
      snapshot = null
    }
  }

  function dismiss(offer) {
    if (snapshot !== offer || snapshot?.kind !== 'ready' || !isCurrent(context, revision)) return
    const id = sessionPath(context)
    dismissed.add(id)
    try { ctx.storage.set(`dismissed:${id}`, true) } catch { /* The registration retains the dismissal. */ }
    publish(null)
  }

  async function save(offer) {
    if (snapshot !== offer || snapshot?.kind !== 'ready' || !isCurrent(context, revision)) return
    const expected = context, version = revision, id = sessionPath(expected)
    if (reservations.has(id) || wasDismissed(id)) return
    reservations.add(id)
    const current = () => isCurrent(expected, version)
    // Once the write is dispatched, a turn starting in the same chat must not hide its
    // result: only a change of chat, folder, profile, connection or epoch cancels it.
    const stillHere = () => listener !== null && identity(contextFor(scope, false)) === identity(expected)
    const status = message => {
      if (!stillHere()) return
      terminal = { kind: 'status', context: expected, message }
      publish(terminal)
    }
    const showNotice = message => {
      notice = message
      publish(ready(expected, message))
    }
    let sent = false, retryable = false
    notice = null
    publish({ kind: 'saving', context: expected })
    try {
      if (!await repeatWorkspace(expected, current) || !current()) {
        if (current()) showNotice('Could not reverify this chat and folder.')
        return
      }
      const existing = await lookup(expected)
      if (!current()) return
      if (existing !== null) {
        settled = 'hidden'
        status('This folder already belongs to a project.')
        return
      }
      const { cwd, profile } = expected
      sent = true
      let created = null
      try {
        const result = await host.request('projects.create', {
          name: baseName(cwd), folders: [cwd], primary_path: cwd, profile, use: false,
        })
        created = result?.project ?? null
      } catch { /* A timeout or duplicate could have committed. Read back once. */ }
      if (!stillHere()) return
      settled = 'hidden'
      let confirmed = null, readOk = false
      try { confirmed = await lookup(expected); readOk = true } catch { /* Read-back failed: uncertain. */ }
      if (!stillHere()) return
      if (exactProject(created, cwd) && exactProject(confirmed, cwd) && created.id === confirmed.id) {
        status('Saved as a Project.')
      } else if (readOk && exactProject(confirmed, cwd)) {
        status('A project exists for this folder. Could not confirm this save. Check Projects.')
      } else if (readOk && confirmed === null && created === null) {
        // The read-back confirms nothing was created. Offer a manual retry: the native
        // server rejects a second Project for the same primary folder, so a late commit
        // cannot be duplicated. Nothing retries without a click.
        retryable = true
        settled = 'ready'
        showNotice('Could not create the Project.')
      } else {
        status('Could not confirm the project was saved. Check Projects.')
      }
    } catch {
      if (sent) settled = 'hidden'
      if (sent) status('Could not confirm the project was saved. Check Projects.')
      else if (current()) showNotice('Could not reverify this chat and folder.')
    } finally {
      if (!sent || retryable) {
        reservations.delete(id)
        // Wake only a mounted copy waiting on this reservation for the same chat and folder.
        for (const wake of [...controllers]) wake(id)
      }
    }
  }

  return { subscribe, getSnapshot: () => snapshot, dismiss, save }
}

export default {
  id: 'project-suggest',
  name: 'Project Suggest',
  description: 'Offer to save a repeatedly used local chat folder as a Project.',
  defaultEnabled: false,
  register(ctx) {
    if (typeof sdk.useComposerSession !== 'function' || typeof sdk.useGatewayActivationEpoch !== 'function' ||
      typeof sdk.gatewayActivationEpoch !== 'function' || typeof host.listPersistedSessions !== 'function' ||
      typeof sdk.COMPOSER_AREAS?.top !== 'string' || !WATCHED.every(name => typeof host.state?.[name]?.listen === 'function') ||
      typeof ctx.storage?.get !== 'function' || typeof ctx.storage?.set !== 'function') return
    const dismissed = new Set(), reservations = new Set(), controllers = new Set()
    function Banner() {
      const scope = sdk.useComposerSession()
      const epoch = sdk.useGatewayActivationEpoch()
      const model = useMemo(() => controller(scope ?? {}, ctx, dismissed, reservations, controllers), [scope?.sessionId, scope?.storedSessionId, epoch])
      const value = useSyncExternalStore(model.subscribe, model.getSnapshot)
      const required = contextFor(scope ?? {}, value?.kind !== 'status')
      if (!value || identity(required) !== identity(value.context)) return null
      const name = baseName(value.context.cwd)
      if (value.kind === 'status') return jsx('div', { style: bannerStyle, role: 'status', children: value.message })
      const saving = value.kind === 'saving'
      return jsxs('div', {
        style: bannerStyle, role: 'group', 'aria-label': 'Project suggestion', 'aria-busy': saving,
        children: [
          jsx('span', { style: { flex: '1 1 160px', overflowWrap: 'anywhere' }, children: `Save ${name} as a Project?` }),
          jsx('button', { type: 'button', style: { ...buttonStyle, background: 'var(--primary)', color: 'var(--primary-foreground)' }, disabled: saving, onClick: () => model.save(value), children: 'Save as Project' }),
          jsx('button', { type: 'button', style: buttonStyle, disabled: saving, onClick: () => model.dismiss(value), children: 'Not now' }),
          saving ? jsx('span', { role: 'status', children: 'Saving…' }) : null,
          value.notice ? jsx('span', { role: 'status', style: { flexBasis: '100%' }, children: value.notice }) : null,
        ],
      })
    }
    ctx.register({ id: 'project-suggest-banner', area: sdk.COMPOSER_AREAS.top, render: () => jsx(Banner, {}) })
  },
}