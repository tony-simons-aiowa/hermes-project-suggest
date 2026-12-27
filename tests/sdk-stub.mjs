export const cwd = '/Users/tony/projects/example'
export const COMPOSER_AREAS = { top: 'composer.top' }
export let scope
let epoch
export const gatewayActivationEpoch = () => epoch
export const useGatewayActivationEpoch = () => epoch
export const useComposerSession = () => scope
function atom(value) {
  const listeners = new Set()
  return {
    get: () => value,
    // Real nanostores call listeners with (newValue, oldValue); a listener that
    // takes an argument must not be handed one it did not ask for.
    set(next) { const old = value; value = next; for (const fn of listeners) fn(next, old) },
    listen(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    count: () => listeners.size,
  }
}
export const host = {}
export function reset() {
  epoch = 1
  scope = { sessionId: 'runtime-1', storedSessionId: 'stored-1' }
  host.state = Object.fromEntries(Object.entries({
    activeSessionId: scope.sessionId, focusedSessionId: scope.sessionId, focusedStoredSessionId: scope.storedSessionId,
    focusedSessionOwner: { connectionId: 'local', profile: 'default' }, focusedSessionProfile: 'default',
    gatewayProfile: 'default', profile: 'default', connectionId: 'local', cwd, gateway: 'open', busy: false,
    awaitingResponse: false, busyBySession: { 'runtime-1': false },
  }).map(([key, value]) => [key, atom(value)]))
  host.listenerCount = () => Object.values(host.state).reduce((total, a) => total + a.count(), 0)
  host.activeConnectionId = () => host.state.connectionId.get()
  host.servedByHermesCloud = () => false
  const calls = []
  const fixture = { calls, rows: [{ id: 'stored-1', cwd }, { id: 'stored-older', cwd }], project: null, draft: 'keep this draft' }
  host.request = async (method, params) => {
    calls.push([method, params])
    if (fixture.override) {
      const result = fixture.override(method, params)
      if (result !== undefined) return result
    }
    if (method === 'session.list') return { sessions: fixture.rows.map(({ id }) => ({ id })) }
    if (method === 'projects.for_cwd') return { cwd: params.cwd, project: fixture.project, branch: 'main' }
    if (method === 'projects.create') {
      fixture.project = { id: 'p-1', primary_path: params.primary_path, folders: params.folders.map(path => ({ path })) }
      return { project: fixture.project }
    }
    throw Error(`Unexpected request ${method}`)
  }
  host.listPersistedSessions = async (route, options) => {
    calls.push(['persisted', route, options])
    if (fixture.persisted !== undefined) return fixture.persisted
    return { sessions: fixture.rows }
  }
  host.composer = new Proxy({}, { get() { throw Error('Composer accessed') } })
  return fixture
}
export const setScope = value => { scope = value }
export const bumpEpoch = () => ++epoch
