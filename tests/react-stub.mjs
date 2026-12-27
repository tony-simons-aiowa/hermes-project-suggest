let current
export const jsx = (type, props) => ({ type, props })
export const jsxs = jsx
export function useMemo(make, deps) {
  const { hooks } = current
  const index = current.index++
  const old = hooks[index]
  if (!old || deps.some((value, i) => value !== old.deps[i])) hooks[index] = { deps, value: make() }
  return hooks[index].value
}
export function useSyncExternalStore(subscribe, getSnapshot) {
  const { hooks, notify } = current
  const index = current.index++
  const hook = hooks[index]
  if (!hook || hook.subscribe !== subscribe) {
    hook?.off?.()
    hooks[index] = { subscribe, off: subscribe(notify) }
  }
  return getSnapshot()
}
// Like React, a mounted view renders once and only draws again when the store it
// subscribed to notifies. A component that stops notifying stays visually stale.
export function mount(render) {
  const hooks = []
  let element, dirty = false, mounted = true
  const notify = () => { dirty = true }
  const draw = () => {
    current = { hooks, index: 0, notify }
    try { element = render() } finally { current = undefined }
  }
  draw()
  const view = () => {
    if (dirty && mounted) { dirty = false; draw() }
    return element
  }
  view.unmount = () => {
    mounted = false
    dirty = false
    hooks.forEach(hook => hook.off?.())
  }
  return view
}
