/**
 * Guards for "which account should pay for the first request?".
 *
 * The decision used to live only inside the plugin closure, with no test. So a
 * pool that ranked a funded account first could still bill the first request
 * to the first vault entry (usually the oldest, already-spent account) — the
 * request worked, only after a wasted "out of credits" attempt.
 *
 * Three priorities are pinned here:
 *
 *   1. An explicit selection beats everything, including the pool ranking.
 *   2. With the pool open and no selection, the first request uses the pool
 *      ranking — even when settings/env also configured a PAT.
 *   3. With the pool closed, the old path is used: the store resolves
 *      settings → env → vault.
 */
import { describe, expect, it, vi } from 'vitest'
import { servingChoice, type QoderServingChoice } from '../src/index.ts'

/** An account carrying a PAT; `id` tells us who was chosen. */
function account(id: string, source: QoderServingChoice['source'] = 'vault'): QoderServingChoice {
  return { id, pat: `pat-for-${id}`, accountName: id.toUpperCase(), source }
}

/** Records how many times each callback ran, to check laziness. */
function harness(options: {
  selectedAccountId?: string | undefined
  poolOpen: boolean
  poolPick?: () => Promise<QoderServingChoice | undefined>
  resolveSelected?: (id: string | undefined) => Promise<QoderServingChoice | undefined>
}) {
  const poolPick = vi.fn(options.poolPick ?? (async () => account('pool-first')))
  const resolveSelected = vi.fn(options.resolveSelected ?? (async (id: string | undefined) => account(id ?? 'vault-first')))
  const call = () => servingChoice({
    selectedAccountId: options.selectedAccountId,
    poolOpen: options.poolOpen,
    poolPick,
    resolveSelected,
  })
  return { call, poolPick, resolveSelected }
}

describe('servingChoice', () => {
  it('uses the pool ranking for the first request when the pool is open and no account is selected', async () => {
    const h = harness({ poolOpen: true })

    const chosen = await h.call()

    expect(chosen?.id).toBe('pool-first')
    // The pool already answered; re-reading the store would be wasted IO.
    expect(h.resolveSelected).not.toHaveBeenCalled()
  })

  it('honors an explicit selection even when the pool is open', async () => {
    const h = harness({ selectedAccountId: 'picked-by-user', poolOpen: true })

    const chosen = await h.call()

    expect(chosen?.id).toBe('picked-by-user')
    // The user picked an account: the ranking must not cut in.
    expect(h.poolPick).not.toHaveBeenCalled()
  })

  it('honors an explicit selection that is backed by a settings PAT while the pool is open', async () => {
    // Selected ids come from the settings/env list too, not only the vault.
    const h = harness({
      selectedAccountId: 'settings-id',
      poolOpen: true,
      resolveSelected: async id => id === 'settings-id' ? account('settings-id', 'settings') : undefined,
    })

    const chosen = await h.call()

    expect(chosen?.id).toBe('settings-id')
    expect(chosen?.source).toBe('settings')
    expect(h.poolPick).not.toHaveBeenCalled()
  })

  it('lets the pool ranking outrank a settings PAT when the pool is open and nothing is selected', async () => {
    // This is the intended behavior change: opening the pool means "use the
    // pool ranking", so the first request no longer goes to the settings PAT
    // just because settings is first in the fallback order.
    const h = harness({
      poolOpen: true,
      resolveSelected: async () => account('settings-pat', 'settings'),
    })

    const chosen = await h.call()

    expect(chosen?.id).toBe('pool-first')
    expect(h.resolveSelected).not.toHaveBeenCalled()
  })

  it('lets the pool ranking outrank an env PAT when the pool is open and nothing is selected', async () => {
    const h = harness({
      poolOpen: true,
      resolveSelected: async () => account('env-pat', 'env'),
    })

    expect((await h.call())?.id).toBe('pool-first')
    expect(h.resolveSelected).not.toHaveBeenCalled()
  })

  it('falls back to the store (settings → env → vault) when the pool is closed', async () => {
    const h = harness({ poolOpen: false })

    const chosen = await h.call()

    expect(chosen?.id).toBe('vault-first')
    // A closed pool means the old behavior: don't even ask for a ranking.
    expect(h.poolPick).not.toHaveBeenCalled()
    expect(h.resolveSelected).toHaveBeenCalledWith(undefined)
  })

  it('falls back to the store when the pool is open but has no usable member', async () => {
    const h = harness({ poolOpen: true, poolPick: async () => undefined })

    const chosen = await h.call()

    expect(chosen?.id).toBe('vault-first')
    expect(h.resolveSelected).toHaveBeenCalledWith(undefined)
  })

  it('treats an undefined selection as "no selection" so the pool still ranks', async () => {
    // `accountId: ""` is the config default for "automatic"; selectedAccountId()
    // normalizes it to undefined before calling in. Treating it as explicit
    // would keep every default config away from the pool ranking.
    const h = harness({ selectedAccountId: undefined, poolOpen: true })

    expect((await h.call())?.id).toBe('pool-first')
  })

  it('returns undefined when neither the pool nor the store can name an account', async () => {
    const h = harness({
      poolOpen: true,
      poolPick: async () => undefined,
      resolveSelected: async () => undefined,
    })

    expect(await h.call()).toBeUndefined()
  })
})
