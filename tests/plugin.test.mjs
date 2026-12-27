import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { host, cwd, reset, setScope, bumpEpoch } from './sdk-stub.mjs'
import { mount } from './react-stub.mjs'
const aliases = { '@hermes/plugin-sdk': './sdk-stub.mjs', react: './react-stub.mjs', 'react/jsx-runtime': './react-stub.mjs' }
registerHooks({ resolve(specifier, context, next) {
  return aliases[specifier] ? { url: new URL(aliases[specifier], import.meta.url).href, shortCircuit: true } : next(specifier, context)
} })
const { default: plugin } = await import('../desktop/plugin.js')
const tick = () => new Promise(resolve => setImmediate(resolve))
const writes = f => f.calls.filter(([method]) => method === 'projects.create')
const dismissalKey = `dismissed:${JSON.stringify(['local', 'default', 'stored-1', cwd])}`
function setup(storage = new Map()) {
  const fixture = reset(), registrations = []
  const ctx = { register: registration => registrations.push(registration), storage: { get: (k, fallback) => storage.get(k) ?? fallback, set: (k, v) => storage.set(k, v) } }
  plugin.register(ctx)
  const open = () => mount(() => registrations[0].render().type())
  return Object.assign(fixture, { registrations, open, ctx, storage })
}
function find(node, predicate) {
  if (Array.isArray(node)) return node.map(child => find(child, predicate)).find(Boolean)
  if (!node || typeof node !== 'object') return undefined
  return predicate(node) ? node : find(node.props?.children, predicate)
}
const button = (view, label = 'Save as Project') => find(view(), node => node.type === 'button' && node.props.children === label)
const status = view => find(view(), node => node.props?.role === 'status')?.props.children
const deferred = () => {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
const offerFor = async path => {
  const f = setup()
  host.state.cwd.set(path)
  f.rows = [{ id: 'stored-1', cwd: path }, { id: 'stored-older', cwd: path }]
  const view = f.open()
  await tick()
  return Object.assign(f, { view })
}

test('opt-in composer top, bounded native reads corroborated by persisted cwd; stable rerenders do not reread', async () => {
  const f = setup(); assert.equal(plugin.id, 'project-suggest'); assert.equal(plugin.defaultEnabled, false)
  assert.equal(f.registrations[0].area, 'composer.top')
  const view = f.open(); await tick(); assert.ok(button(view)); view(); await tick()
  assert.deepEqual(f.calls, [['session.list', { limit: 50, profile: 'default' }], ['persisted', { connectionId: 'local', mode: 'local', profile: 'default', targetProfile: 'default' }, { limit: 50, profile: 'default' }], ['projects.for_cwd', { cwd, profile: 'default' }]])
  view.unmount()
})
test('ordinary turns do not recheck a settled offer or non-offer', async () => {
  for (const kind of ['first visit', 'saved folder', 'repeat visit']) {
    const f = setup()
    if (kind === 'first visit') f.rows = [{ id: 'stored-1', cwd }]
    if (kind === 'saved folder') f.project = { id: 'ancestor', primary_path: '/Users/tony/projects' }
    const view = f.open()
    await tick()
    const count = f.calls.length
    assert.ok(count >= 2, kind)
    assert.equal(Boolean(button(view)), kind === 'repeat visit', kind)
    for (let turn = 0; turn < 5; turn++) {
      host.state.busy.set(true)
      assert.equal(view(), null, kind)
      host.state.busy.set(false)
      await tick()
    }
    assert.equal(f.calls.length, count, kind)
    assert.equal(Boolean(button(view)), kind === 'repeat visit', kind)
    view.unmount()
  }
})

test('offers ordinary folders, including punctuation and non-ASCII names, under a user home', async () => {
  for (const path of [
    cwd, '/Users/tony/projects/cache-service', '/Users/tony/projects/temp-monitor', '/Users/tony/projects/app (copy)',
    '/Users/tony/projects/@scope', '/Users/tony/projects/café', '/Users/tony/projects/c++', '/Users/tony/projects/_site',
    '/Users/tony/Documents/design-review',
  ]) {
    const f = await offerFor(path)
    assert.ok(button(f.view), path)
    f.view.unmount()
  }
})
test('containers, hidden and scratch paths, and foreign paths never offer and never read', async () => {
  for (const path of [
    '/Users/tony/Developer', '/Users/tony/dev', '/Users/tony/src', '/Users/tony/repos', '/Users/tony/work',
    '/Users/tony/workspace', '/Users/tony/GitHub', '/Users/tony/Documents/GitHub', '/Users/tony/Pictures',
    '/Users/tony/Music', '/Users/tony/Public', '/Users/tony/projects', '/Users/tony/Documents', '/Users/tony',
    '/Users/tony/Documents/Codex/task', '/Users/tony/Library/Preferences/thing', '/Users/Shared/app/thing',
    '/Users/tony/projects/scratch/app', '/Users/tony/projects/tmp', '/Users/tony/projects/node_modules',
    '/Users/tony/git', '/Users/tony/Dropbox', '/Users/tony/OneDrive', '/Users/tony/apps', '/Users/tony/Clients',
    '/Users/tony/projects/.hidden', '/Users/tony/projects/-dash', '/Users/tony/projects/example/',
    '/Volumes/Work/app',
  ]) {
    const f = await offerFor(path)
    assert.equal(f.view(), null, path)
    assert.deepEqual(f.calls, [], path)
    f.view.unmount()
  }
})

test('offers Linux and Windows user-home folders and names the Project from the folder basename', async () => {
  const accepted = [
    ['/home/tony/project-suggest-live', 'project-suggest-live'],
    ['/home/tony/projects/cache-service', 'cache-service'],
    ['/home/tony/Documents/design-review', 'design-review'],
    [String.raw`C:\Users\tony\project-suggest-live`, 'project-suggest-live'],
    [String.raw`D:\Users\Tony\My App`, 'My App'],
    [String.raw`c:\users\tony\Projects\repo`, 'repo'],
    [String.raw`/home/tony/weird\name`, String.raw`weird\name`],
  ]
  for (const [path, name] of accepted) {
    const f = await offerFor(path)
    assert.ok(button(f.view), path)
    const label = find(f.view(), node => node.type === 'span' && typeof node.props?.children === 'string' && node.props.children.startsWith('Save '))
    assert.equal(label.props.children, `Save ${name} as a Project?`, path)
    await button(f.view).props.onClick()
    assert.equal(writes(f).length, 1, path)
    assert.deepEqual(writes(f)[0][1], { name, folders: [path], primary_path: path, profile: 'default', use: false }, path)
    assert.equal(status(f.view), 'Saved as a Project.', path)
    f.view.unmount()
  }
})
test('Linux and Windows home-lookalikes, system profiles, AppData and malformed Windows paths never offer and never read', async () => {
  const rejected = [
    '/home/tony', '/home/tony/Documents', '/home/tony/projects', '/home/tony/scratch/app', '/home/tony/.config/app',
    '/home/tony/Documents/Codex/task', '/home/tony/Library/Preferences/thing', '/home/shared/app', '/root/app',
    '/home/tony/snap/app', '/mnt/c/Users/asimo/app',
    '/home/tony/OneDrive - Contoso', 'D:/Users/Tony/My App',
    String.raw`C:\Users\tony`, String.raw`C:\Users`, 'C:\\', String.raw`C:\Users\Public\app`,
    String.raw`C:\Users\Default\app`, String.raw`C:\Users\Default User\app`, String.raw`C:\Users\All Users\app`,
    String.raw`C:\Users\tony\AppData\Local\app`, 'C:/Users/tony/AppData/Roaming/app', String.raw`C:\Users\tony\Work`,
    String.raw`C:\Users\tony\projects`, String.raw`C:\Users\tony\foo` + '\\', String.raw`C:\Users\tony\\app`,
    String.raw`\Users\tony\app`, String.raw`\\server\share\app`, String.raw`\\wsl.localhost\Ubuntu\home\tony\app`,
    String.raw`C:Users\tony\app`, String.raw`C:\Users\tony\foo:bar`, String.raw`C:\Users\tony\foo\bar.`,
    String.raw`C:\Users\tony\scratch\app`, String.raw`C:\Users\tony\node_modules\app`,
    String.raw`C:\Users\tony\Documents\Codex\task`,
    String.raw`C:\ProgramData\app`, String.raw`D:\work\app`, String.raw`C:\Windows\System32\app`,
    String.raw`C:\Users\tony\OneDrive - Contoso`, String.raw`C:\Users\tony\OneDrive - Personal`,
    String.raw`C:\Users\tony\Application Data\app`, String.raw`C:\Users\tony\Local Settings\app`,
    String.raw`C:\Users\tony\APPDAT~1\Local\app`,
    String.raw`C:\Users\tony\APPLIC~1\app`, String.raw`C:\Users\tony\LOCALS~1\app`,
    'C:\\Users\\' + 'a'.repeat(256) + '\\app', String.raw`C:\Users\tony\app` + 'x'.repeat(513),
  ]
  for (const path of rejected) {
    const f = await offerFor(path)
    assert.equal(f.view(), null, path)
    assert.deepEqual(f.calls, [], path)
    f.view.unmount()
  }
})
test('first visit, unrelated cwd, or stored cwd mismatch suppresses', async () => {
  for (const rows of [[{ id: 'stored-1', cwd }], [{ id: 'stored-1', cwd }, { id: 'older', cwd: cwd + '-other' }], [{ id: 'stored-1', cwd: cwd + '-other' }, { id: 'older', cwd }], [{ id: 'older', cwd }, { id: 'stored-1', cwd }]]) {
    const f = setup(); f.rows = rows; const view = f.open(); await tick(); assert.equal(view(), null); assert.equal(writes(f).length, 0); view.unmount()
  }
})
test('existing ancestor or unresolved directory suppresses', async () => {
  const f = setup(); f.project = { id: 'ancestor', primary_path: '/Users/tony/projects' }; const view = f.open(); await tick(); assert.equal(view(), null); view.unmount()
  const g = setup(); g.override = method => method === 'projects.for_cwd' ? { cwd: '/Users/tony', project: null } : undefined
  const other = g.open(); await tick(); assert.equal(other(), null); other.unmount()
})
test('every local, profile, gateway, owner, session and idle gate suppresses without any read', async () => {
  const changes = [
    ['state connection remote', () => host.state.connectionId.set('remote')],
    ['active connection remote', () => { host.activeConnectionId = () => 'remote' }],
    ['served by Hermes cloud', () => { host.servedByHermesCloud = () => true }],
    ['gateway profile', () => host.state.gatewayProfile.set('other')],
    ['gateway closed', () => host.state.gateway.set('closed')],
    ['profile', () => host.state.profile.set('other')],
    ['owner connection', () => host.state.focusedSessionOwner.set({ connectionId: 'remote', profile: 'default' })],
    ['owner profile', () => host.state.focusedSessionOwner.set({ connectionId: 'local', profile: 'other' })],
    ['owner missing', () => host.state.focusedSessionOwner.set(null)],
    ['busy', () => host.state.busy.set(true)],
    ['awaiting response', () => host.state.awaitingResponse.set(true)],
    ['per-session busy', () => host.state.busyBySession.set({ 'runtime-1': true })],
    ['active session', () => host.state.activeSessionId.set('runtime-2')],
    ['focused session', () => host.state.focusedSessionId.set('runtime-2')],
    ['stored session null', () => host.state.focusedStoredSessionId.set(null)],
    ['new session id', () => host.state.focusedStoredSessionId.set('new')],
    ['pane scope', () => setScope({ sessionId: 'tile', storedSessionId: 'stored-1' })],
    ['stored scope', () => setScope({ sessionId: 'runtime-1', storedSessionId: 'other' })],
  ]
  for (const [label, change] of changes) {
    const f = setup(); change()
    const view = f.open(); await tick()
    assert.equal(view(), null, label)
    assert.deepEqual(f.calls, [], label)
    view.unmount()
  }
})
test('failing or malformed persisted, native and project evidence suppresses', async () => {
  const rows = [{ id: 'stored-1', cwd }, { id: 'stored-older', cwd }]
  for (const persisted of [
    { sessions: undefined }, { sessions: 5 },
    { sessions: rows, errors: ['storage unavailable'] }, { sessions: rows, storage: { default: { error: 'corrupt' } } },
    { sessions: [{ id: 'stored-1', cwd: undefined }, { id: 'stored-older', cwd }] },
    { sessions: [{ id: 'stored-1', cwd }, { id: 'stored-1', cwd }, { id: 'stored-older', cwd }] },
    { sessions: [{ id: 'stored-1', cwd }, { id: 'stored-older' }] },
  ]) {
    const f = setup(); f.persisted = persisted
    const view = f.open(); await tick(); assert.equal(view(), null, JSON.stringify(persisted)); view.unmount()
  }
  for (const bad of [
    null, {}, { sessions: [null, 1] },
    { sessions: Array.from({ length: 51 }, (_, i) => ({ id: `s-${i}` })) },
    { sessions: [{ id: 'stored-1' }, { id: 'stored-older' }, ...Array.from({ length: 49 }, (_, i) => ({ id: `s-${i}` }))] },
  ]) {
    const f = setup(); f.override = method => method === 'session.list' ? bad : undefined
    const view = f.open(); await tick(); assert.equal(view(), null, JSON.stringify(bad)); view.unmount()
  }
  for (const native of [
    { sessions: [{ id: 'other-only' }, { id: 'stored-older' }] },
    { sessions: [{ id: 'stored-1' }, { id: 'stored-1' }, { id: 'stored-older' }] },
    { sessions: [{ id: 'stored-1' }, { id: 'stored-older', cwd: '/Users/tony/projects/elsewhere' }] },
  ]) {
    const f = setup(); f.override = method => method === 'session.list' ? native : undefined
    const view = f.open(); await tick(); assert.equal(view(), null, JSON.stringify(native)); view.unmount()
  }
  for (const bad of [null, { cwd }, { cwd, project: {} }, { cwd, project: { id: 'bad id' } }]) {
    const f = setup(); f.override = method => method === 'projects.for_cwd' ? bad : undefined
    const view = f.open(); await tick(); assert.equal(view(), null, JSON.stringify(bad)); view.unmount()
  }
})
test('dismiss persists to plugin storage and hides across remount and a fresh registration', async () => {
  const f = setup(); const view = f.open(); await tick(); button(view, 'Not now').props.onClick(); assert.equal(view(), null)
  assert.equal(f.storage.get(dismissalKey), true)
  view.unmount()
  const count = f.calls.length; const remount = f.open(); await tick(); assert.equal(remount(), null); assert.equal(f.calls.length, count); assert.equal(writes(f).length, 0); remount.unmount()
  const registrations = []
  plugin.register({ register: r => registrations.push(r), storage: { get: (k, d) => f.storage.get(k) ?? d, set: (k, v) => f.storage.set(k, v) } })
  const fresh = mount(() => registrations[0].render().type()); await tick()
  assert.equal(fresh(), null); assert.equal(writes(f).length, 0); fresh.unmount()
})
test('throwing storage fails closed on read and still dismisses in memory on write', async () => {
  const unreadable = []
  plugin.register({ register: r => unreadable.push(r), storage: { get() { throw Error('x') }, set() { throw Error('x') } } })
  const hidden = mount(() => unreadable[0].render().type()); await tick(); assert.equal(hidden(), null); hidden.unmount()
  const f = setup(), regs = []
  plugin.register({ register: r => regs.push(r), storage: { get: (k, d) => d, set() { throw Error('quota') } } })
  const view = mount(() => regs[0].render().type()); await tick(); assert.ok(button(view))
  button(view, 'Not now').props.onClick(); assert.equal(view(), null); view.unmount()
  const again = mount(() => regs[0].render().type()); await tick(); assert.equal(again(), null); again.unmount()
})
test('subscribes to watched atoms, re-renders on store notification, and detaches on unmount', async () => {
  const f = setup(); const view = f.open(); await tick()
  assert.equal(host.listenerCount(), 13)
  host.state.busy.set(true)
  assert.equal(view(), null)
  host.state.busy.set(false); await tick(); assert.ok(button(view))
  view.unmount(); assert.equal(host.listenerCount(), 0)
})
test('save revalidates, writes once with the exact payload, verifies read-back and preserves the draft', async () => {
  const f = setup(); const view = f.open(); await tick(); const click = button(view).props.onClick
  assert.equal(host.listenerCount(), 13)
  await Promise.all([click(), click()]); assert.equal(writes(f).length, 1)
  assert.deepEqual(writes(f)[0], ['projects.create', { name: 'example', folders: [cwd], primary_path: cwd, profile: 'default', use: false }]); assert.equal(f.calls.at(-1)[0], 'projects.for_cwd'); assert.equal(status(view), 'Saved as a Project.'); assert.equal(f.draft, 'keep this draft'); view.unmount()
})
test('stale read and stale click cannot write', async () => {
  const f = setup(), wait = deferred(); f.override = method => method === 'session.list' ? wait.promise : undefined; const view = f.open(); host.state.cwd.set(cwd + '-other'); wait.resolve({ sessions: [{ id: 'stored-1' }, { id: 'stored-older' }] }); await tick(); assert.equal(view(), null); assert.equal(writes(f).length, 0); view.unmount()
  const g = setup(); const other = g.open(); await tick(); const click = button(other).props.onClick; bumpEpoch(); await click(); assert.equal(writes(g).length, 0); other.unmount()
})
test('project appearing on click prevents create and reports it', async () => {
  const f = setup(), view = f.open(); await tick(); f.project = { id: 'ancestor', primary_path: '/Users/tony/projects' }; await button(view).props.onClick(); assert.equal(writes(f).length, 0); assert.equal(status(view), 'This folder already belongs to a project.'); view.unmount()
})
test('a failed re-check on click writes nothing and brings the offer back with a notice', async () => {
  const f = setup(), view = f.open(); await tick()
  f.override = method => method === 'session.list' ? { sessions: [{ id: 'stored-1' }] } : undefined
  await button(view).props.onClick()
  assert.equal(writes(f).length, 0); assert.equal(status(view), 'Could not reverify this chat and folder.'); assert.ok(button(view)); view.unmount()
})
test('a definite create failure returns the offer with a notice and allows a manual retry', async () => {
  const f = setup(), view = f.open(); await tick(); let attempts = 0
  f.override = method => method !== 'projects.create' ? undefined : (++attempts === 1 ? Promise.reject(Error('disk full')) : undefined)
  await button(view).props.onClick()
  assert.equal(writes(f).length, 1); assert.equal(status(view), 'Could not create the Project.'); assert.ok(button(view))
  await button(view).props.onClick()
  assert.equal(writes(f).length, 2); assert.equal(status(view), 'Saved as a Project.'); view.unmount()
})
test('a duplicate or timeout that shows a project is reported as uncertain and never retried', async () => {
  const f = setup(), view = f.open(); await tick()
  f.override = method => {
    if (method !== 'projects.create') return undefined
    f.project = { id: 'p-race', primary_path: cwd, folders: [{ path: cwd }] }
    return Promise.reject(Error('duplicate'))
  }
  await button(view).props.onClick()
  assert.equal(status(view), 'A project exists for this folder. Could not confirm this save. Check Projects.')
  const count = f.calls.length; view.unmount()
  const other = f.open(); await tick(); assert.equal(other(), null); assert.equal(writes(f).length, 1); assert.equal(f.calls.length, count); other.unmount()
})
test('a failed read-back after dispatch is uncertain, keeps the reservation and stays hidden on remount', async () => {
  const f = setup(), view = f.open(); await tick(); let lookups = 0
  f.override = method => {
    if (method === 'projects.create') return Promise.reject(Error('timeout'))
    if (method === 'projects.for_cwd' && ++lookups > 1) throw Error('gateway closed')
    return undefined
  }
  await button(view).props.onClick()
  assert.equal(status(view), 'Could not confirm the project was saved. Check Projects.')
  const count = f.calls.length; view.unmount()
  const again = f.open(); await tick(); assert.equal(again(), null); assert.equal(writes(f).length, 1); assert.equal(f.calls.length, count); again.unmount()
})
test('a read-back whose primary folder or folders do not match never reports success', async () => {
  for (const project of [
    { id: 'p-1', primary_path: '/Users/tony/projects/elsewhere', folders: [{ path: cwd }] },
    { id: 'p-1', primary_path: cwd, folders: [{ path: '/Users/tony/projects/elsewhere' }] },
    { id: 'p-1', primary_path: cwd },
  ]) {
    const f = setup(), view = f.open(); await tick()
    f.override = method => {
      if (method !== 'projects.create') return undefined
      f.project = project
      return { project }
    }
    await button(view).props.onClick()
    assert.equal(status(view), 'Could not confirm the project was saved. Check Projects.', JSON.stringify(project))
    view.unmount()
  }
})
test('change away and back during click preflight cancels the write', async () => {
  const f = setup(), view = f.open(); await tick(); const wait = deferred(); f.override = method => method === 'session.list' ? wait.promise : undefined
  const pending = button(view).props.onClick(); host.state.cwd.set(cwd + '-other'); host.state.cwd.set(cwd); wait.resolve({ sessions: [{ id: 'stored-1' }, { id: 'stored-older' }] }); await pending; assert.equal(writes(f).length, 0); view.unmount()
})
test('a turn that starts and ends during the click pre-check cancels the write and brings the offer back', async () => {
  const f = setup(), view = f.open(); await tick(); const wait = deferred()
  f.override = method => method === 'session.list' ? wait.promise : undefined
  const pending = button(view).props.onClick()
  await tick()
  host.state.busy.set(true); host.state.busy.set(false)
  f.override = undefined
  wait.resolve({ sessions: [{ id: 'stored-1' }] })
  await pending
  assert.equal(writes(f).length, 0); assert.ok(button(view)); view.unmount()
})
test('a previously rendered click cannot save a different eligible folder', async () => {
  const f = setup(), view = f.open(); await tick(); const oldClick = button(view).props.onClick
  const otherCwd = cwd + '-other'; f.rows = [{ id: 'stored-1', cwd: otherCwd }, { id: 'other-old', cwd: otherCwd }]
  host.state.cwd.set(otherCwd); await tick(); assert.ok(button(view)); await oldClick(); assert.equal(writes(f).length, 0); view.unmount()
})
test('conflicting create response and readback never show success', async () => {
  const f = setup(), view = f.open(); await tick()
  f.override = method => {
    if (method !== 'projects.create') return undefined
    f.project = { id: 'p-other', primary_path: cwd, folders: [{ path: cwd }] }
    return { project: { id: 'p-created', primary_path: cwd, folders: [{ path: cwd }] } }
  }
  await button(view).props.onClick(); assert.equal(writes(f).length, 1); assert.equal(status(view), 'A project exists for this folder. Could not confirm this save. Check Projects.'); view.unmount()
})
test('route switch during dispatched create suppresses stale success and readback', async () => {
  const f = setup(), view = f.open(); await tick(); const wait = deferred()
  f.override = method => method === 'projects.create' ? wait.promise : undefined
  const pending = button(view).props.onClick(); await tick(); assert.equal(writes(f).length, 1)
  host.state.connectionId.set('remote'); wait.resolve({ project: { id: 'p-created', primary_path: cwd, folders: [{ path: cwd }] } }); await pending
  assert.equal(view(), null); assert.equal(f.calls.at(-1)[0], 'projects.create'); view.unmount()
})
test('a turn starting while the save is pending keeps its result on screen', async () => {
  const f = setup(), view = f.open(); await tick(); const create = deferred()
  f.override = method => method === 'projects.create' ? create.promise : undefined
  const pending = button(view).props.onClick(); await tick()
  assert.equal(writes(f).length, 1); await button(view).props.onClick(); assert.equal(writes(f).length, 1)
  host.state.busy.set(true); assert.equal(view(), null)
  const project = { id: 'p-1', primary_path: cwd, folders: [{ path: cwd }] }
  f.project = project; create.resolve({ project }); await pending
  assert.equal(status(view), 'Saved as a Project.')
  host.state.busy.set(false); await tick(); assert.equal(status(view), 'Saved as a Project.')
  host.state.busy.set(true); assert.equal(view(), null)
  view.unmount()
})
test('a definite create failure that lands during a turn restores the offer once idle', async () => {
  const f = setup(), view = f.open(); await tick(); const create = deferred()
  f.override = method => method === 'projects.create' ? create.promise : undefined
  const pending = button(view).props.onClick(); await tick()
  host.state.busy.set(true)
  create.reject(Error('disk full')); await pending
  assert.equal(view(), null)
  host.state.busy.set(false); await tick()
  assert.ok(button(view)); assert.equal(status(view), 'Could not create the Project.'); assert.equal(writes(f).length, 1); view.unmount()
})
test('a folder change away and back while the create is pending still reports in that folder', async () => {
  const f = setup(), view = f.open(); await tick(); const create = deferred()
  const otherCwd = cwd + '-other'
  f.rows = [...f.rows, { id: 'other-old', cwd: otherCwd }]
  f.override = method => method === 'projects.create' ? create.promise : undefined
  const pending = button(view).props.onClick(); await tick()
  host.state.cwd.set(otherCwd); host.state.cwd.set(cwd)
  const project = { id: 'p-1', primary_path: cwd, folders: [{ path: cwd }] }
  f.project = project; create.resolve({ project }); await pending
  assert.equal(status(view), 'Saved as a Project.'); assert.equal(writes(f).length, 1); view.unmount()
})
test('activity in another chat never cancels, duplicates or erases the current chat', async () => {
  const background = () => host.state.busyBySession.set({ 'runtime-1': false, 'runtime-other': true })
  // during the initial check: one bounded read pair, offer still shown
  const initial = setup(); const view = initial.open()
  for (let i = 0; i < 5; i++) background()
  await tick()
  assert.ok(button(view)); assert.equal(initial.calls.length, 3); view.unmount()
  // during the click pre-check: the write still happens
  const f = setup(), v = f.open(); await tick(); const wait = deferred()
  f.override = method => method === 'session.list' ? wait.promise : undefined
  const pending = button(v).props.onClick(); await tick()
  background(); background()
  f.override = undefined
  wait.resolve({ sessions: [{ id: 'stored-1' }, { id: 'stored-older' }] })
  await pending
  assert.equal(writes(f).length, 1); assert.equal(status(v), 'Saved as a Project.'); v.unmount()
  // after a definite failure: the notice survives other chats' updates
  const g = setup(), w = g.open(); await tick()
  g.override = method => method === 'projects.create' ? Promise.reject(Error('disk full')) : undefined
  await button(w).props.onClick()
  background(); await tick()
  assert.equal(status(w), 'Could not create the Project.'); assert.ok(button(w)); assert.equal(writes(g).length, 1); w.unmount()
})
test('unmounting during the click pre-check does not strand a remounted banner or read from the unmounted view', async () => {
  const f = setup(), view = f.open(); await tick(); const wait = deferred()
  f.override = method => method === 'session.list' ? wait.promise : undefined
  const pending = button(view).props.onClick(); await tick()
  view.unmount()
  const before = f.calls.length
  const again = f.open(); await tick()
  assert.equal(f.calls.length, before) // no reads while the old reservation is held
  f.override = undefined
  const lists = f.calls.filter(([m]) => m === 'session.list').length
  wait.resolve({ sessions: [{ id: 'stored-1' }, { id: 'stored-older' }] })
  await pending; await tick()
  assert.equal(writes(f).length, 0)
  assert.ok(button(again))
  assert.equal(f.calls.filter(([m]) => m === 'session.list').length, lists + 1)
  again.unmount()
})
test('a context change while the click pre-flight lookup is pending prevents the create', async () => {
  const f = setup(), view = f.open(); await tick(); const wait = deferred()
  f.override = method => method === 'projects.for_cwd' ? wait.promise : undefined
  const pending = button(view).props.onClick(); await tick()
  host.state.connectionId.set('remote')
  wait.resolve({ cwd, project: null, branch: 'main' })
  await pending
  assert.equal(writes(f).length, 0); view.unmount()
})
test('a context change while the save read-back is pending suppresses the result', async () => {
  const f = setup(), view = f.open(); await tick(); const readback = deferred(); let lookups = 0
  const project = { id: 'p-1', primary_path: cwd, folders: [{ path: cwd }] }
  f.override = method => {
    if (method === 'projects.create') { f.project = project; return { project } }
    if (method === 'projects.for_cwd') return ++lookups === 2 ? readback.promise : undefined // click pre-check lookup is 1, read-back is 2
    return undefined
  }
  const pending = button(view).props.onClick(); await tick()
  host.state.cwd.set(cwd + '-other')
  readback.resolve({ cwd, project, branch: 'main' })
  await pending
  assert.equal(writes(f).length, 1); assert.equal(view(), null); view.unmount()
})
test('switching to another chat re-checks eligibility and drops the old chat notice', async () => {
  const f = setup(), view = f.open(); await tick()
  f.override = method => method === 'projects.create' ? Promise.reject(Error('disk full')) : undefined
  await button(view).props.onClick()
  assert.equal(status(view), 'Could not create the Project.')
  // same folder, a chat that has never been visited in a separate older session
  setScope({ sessionId: 'runtime-2', storedSessionId: 'stored-2' })
  host.state.activeSessionId.set('runtime-2'); host.state.focusedSessionId.set('runtime-2')
  host.state.focusedStoredSessionId.set('stored-2'); host.state.busyBySession.set({ 'runtime-2': false })
  await tick()
  assert.equal(view(), null)
  // and a chat that is eligible again gets a clean offer without the old notice
  setScope({ sessionId: 'runtime-1', storedSessionId: 'stored-1' })
  host.state.activeSessionId.set('runtime-1'); host.state.focusedSessionId.set('runtime-1')
  host.state.focusedStoredSessionId.set('stored-1'); host.state.busyBySession.set({ 'runtime-1': false })
  view(); await tick()
  assert.ok(button(view)); assert.equal(status(view), undefined)
  view.unmount()
})
test('an eligibility break and return re-checks and clears the old notice', async () => {
  const f = setup(), view = f.open(); await tick()
  f.override = method => method === 'projects.create' ? Promise.reject(Error('disk full')) : undefined
  await button(view).props.onClick()
  assert.equal(status(view), 'Could not create the Project.')
  const before = f.calls.length
  host.state.connectionId.set('remote'); await tick()
  assert.equal(view(), null)
  host.state.connectionId.set('local'); await tick()
  assert.ok(button(view)); assert.equal(status(view), undefined); assert.ok(f.calls.length > before)
  view.unmount()
})
test('releasing one chat\'s cancelled save does not disturb another chat\'s pending save', async () => {
  const f = setup()
  f.rows = ['stored-2', 'stored-1', 'stored-older'].map(id => ({ id, cwd }))
  const view = f.open(); await tick()
  assert.ok(button(view))
  const stall1 = deferred()
  f.override = method => method === 'session.list' ? stall1.promise : undefined
  const save1 = button(view).props.onClick(); await tick()
  f.override = undefined
  setScope({ sessionId: 'runtime-2', storedSessionId: 'stored-2' })
  host.state.busyBySession.set({ 'runtime-1': false, 'runtime-2': false })
  host.state.activeSessionId.set('runtime-2'); host.state.focusedSessionId.set('runtime-2')
  host.state.focusedStoredSessionId.set('stored-2')
  view(); await tick()
  assert.ok(button(view))
  const stall2 = deferred()
  f.override = method => method === 'session.list' ? stall2.promise : undefined
  const save2 = button(view).props.onClick(); await tick()
  f.override = undefined
  stall1.resolve({ sessions: [] })
  await save1; await tick()
  assert.equal(writes(f).length, 0)
  stall2.resolve({ sessions: f.rows.map(({ id }) => ({ id })) })
  await save2
  assert.equal(writes(f).length, 1); assert.equal(status(view), 'Saved as a Project.')
  view.unmount()
})
test('a context change while a failed create read-back is pending never readies the new folder', async () => {
  const f = setup(), view = f.open(); await tick(); const readback = deferred(); let lookups = 0
  f.override = method => {
    if (method === 'projects.create') return Promise.reject(Error('disk full'))
    if (method === 'projects.for_cwd') return ++lookups === 2 ? readback.promise : undefined
    return undefined
  }
  const pending = button(view).props.onClick(); await tick()
  host.state.cwd.set(cwd + '-other')
  readback.resolve({ cwd, project: null, branch: 'main' })
  await pending
  host.state.busy.set(true); host.state.busy.set(false)
  assert.equal(view(), null)
  view.unmount()
})