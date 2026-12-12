/**
 * Load the DSH 0.3.0 slots **client bundle** in Node and hand back its real
 * `SlotCore`.
 *
 * DSH 0.3.0 turned `@deepseek-ai/dsh-client-ui-slots` into an `immediately`
 * Client package: the package root is an empty Host row (`apply` returns
 * nothing) and every symbol — `SlotCore` included — lives only in
 * `lib/client.js`, which is wrapped in a `window.__ModuleLoader__.load({...})`
 * envelope for the browser. Importing the `./client` subpath under Node
 * therefore throws `Cannot read properties of undefined (reading 'load')`.
 *
 * The envelope is a thin wrapper: it declares `module`/`exports` inside the
 * factory, runs it, and returns `module.exports`. Supplying a stub loader and
 * evaluating the file with `vm` yields the exact class the browser gets, so a
 * test that asserts host slot contracts still tests the host's contracts rather
 * than a hand-written imitation.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import vm from 'node:vm'

/** The subset of the client bundle this suite drives. */
export interface SlotsClientBundle {
  SlotCore: new () => unknown
}

let cached: SlotsClientBundle | undefined

/** Resolve the installed bundle path without depending on the package exports map. */
function bundlePath(): string {
  const require = createRequire(import.meta.url)
  const pkgJson = require.resolve('@deepseek-ai/dsh-client-ui-slots/package.json')
  return path.join(path.dirname(pkgJson), 'lib', 'client.js')
}

/**
 * Evaluate the client bundle once and return its exports.
 * @returns the bundle's `SlotCore`.
 */
export function slotsClientBundle(): SlotsClientBundle {
  if (cached !== undefined) return cached
  const code = readFileSync(bundlePath(), 'utf8')
  // The envelope declares its own `module` / `exports` inside the factory, so the
  // only way to reach the result is the loader call's return value.
  let produced: Record<string, unknown> | undefined
  // The bundle schedules its notification batches on `queueMicrotask`, a browser
  // global a bare vm context does not provide.
  const sandbox: Record<string, unknown> = {
    console,
    queueMicrotask: (fn: () => void) => queueMicrotask(fn),
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  }
  sandbox.window = {
    __ModuleLoader__: {
      load({ factory }: { factory: (req: (id: string) => unknown) => unknown }) {
        produced = factory(() => ({})) as Record<string, unknown>
      },
    },
  }
  const context = vm.createContext(sandbox)
  vm.runInContext(code, context, { filename: bundlePath() })
  const SlotCore = produced?.SlotCore as SlotsClientBundle['SlotCore'] | undefined
  if (typeof SlotCore !== 'function') {
    throw new Error('dsh-client-ui-slots/client did not export SlotCore')
  }
  cached = { SlotCore }
  return cached
}
