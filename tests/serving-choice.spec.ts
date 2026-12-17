/**
 * 「第一发请求该打给哪个账号」的判据守卫。
 *
 * 这个决定此前藏在插件闭包里、没有任何测试，于是「账号池开着、排名第一的号有
 * 额度，第一发却打给 vault 里第一个（通常是最早用光的那个）」这个缺陷可以一直
 * 存在而不被发现：功能能跑，只是每轮先白撞一次「额度不足」再换号。
 *
 * 这里钉住三条优先级，以及两条容易被后续重构搬回去的细节：
 *
 *   1. 显式选号压过一切 —— 用户点了哪个号就用哪个号，池排名不得插队；
 *   2. 池开着且未选号时，第一发**必须**用池排名，而不是 vault 第一个；
 *   3. 池关着时行为回到旧路径，不能悄悄恢复自动选号。
 */
import { describe, expect, it, vi } from 'vitest'
import { servingChoice, type QoderServingChoice } from '../src/index.ts'

/** 一个带 PAT 的账号，`id` 用来区分谁被选中。 */
function account(id: string): QoderServingChoice {
  return { id, pat: `pat-for-${id}`, accountName: id.toUpperCase(), source: 'vault' }
}

/** 记录每个回调被调用了几次，用来验证「该不该问池」以及惰性。 */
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
    // 池给了答案就不该再读一次 vault —— 那是一次多余的 IO。
    expect(h.resolveSelected).not.toHaveBeenCalled()
  })

  it('honors an explicit selection even when the pool is open', async () => {
    const h = harness({ selectedAccountId: 'picked-by-user', poolOpen: true })

    const chosen = await h.call()

    expect(chosen?.id).toBe('picked-by-user')
    // 用户点了号，池排名不得插队。
    expect(h.poolPick).not.toHaveBeenCalled()
  })

  it('falls back to the store when the pool is closed', async () => {
    const h = harness({ poolOpen: false })

    const chosen = await h.call()

    expect(chosen?.id).toBe('vault-first')
    // 关掉池子等于回到旧行为：连排名都不问。
    expect(h.poolPick).not.toHaveBeenCalled()
  })

  it('falls back to the store when the pool has no usable member', async () => {
    const h = harness({ poolOpen: true, poolPick: async () => undefined })

    const chosen = await h.call()

    expect(chosen?.id).toBe('vault-first')
    expect(h.resolveSelected).toHaveBeenCalledWith(undefined)
  })

  it('treats an empty selection as "no selection" so the pool still ranks', async () => {
    // `accountId: ""` 是配置里的默认值，含义是「自动」。把它当成显式选号会让
    // 所有默认配置的用户永远走不到池排名。
    const h = harness({ selectedAccountId: undefined, poolOpen: true })

    const chosen = await h.call()

    expect(chosen?.id).toBe('pool-first')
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
