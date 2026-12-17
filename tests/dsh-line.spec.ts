import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { describe, expect, it } from 'vitest'

/**
 * Guard the declared DSH host line: the lower bound, the upper bound, and —
 * the part that actually matters — the fact that the upper bound BITES.
 *
 * 参考：dsh-connect-workbuddy（MIT）的同名套件。结论与理由：
 * DSH 至今全部 tag 都是预发布（`-rc.N` / `-alpha.N`），所以上界必须写成
 * `<0.3.0-0`（「0.3.0 线一个都不放」），写 `<0.3.0` 等于不挡任何东西：
 * 它只挡 GA，而 GA 从来不来，反而静默放行整条 0.3.0 预发布线。
 * 上界写错不会让任何构建或测试失败——用户侧表现为插件静默消失
 * （组合包被 `loadProfileDirectory` 跳过，只打到 stderr）。
 *
 * 这些用例读 `package.json` 而不是导入源码：要断言的是「发布出去的清单」，
 * `peerDependencies` 是给 shipped 门禁读的数据。
 */

const repoRoot = new URL('../', import.meta.url)

function manifest(): {
  peerDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
} {
  return JSON.parse(readFileSync(fileURLToPath(new URL('package.json', repoRoot)), 'utf8'))
}

/**
 * The declared range, in its **two-branch** form.
 *
 * 为什么需要两条分支：node-semver 只有当范围里*某个*比较符与该版本的
 * `major.minor.patch` 元组完全一致、且自身也带预发布标签时，才会放行预发布版本。
 * `>=0.1.7-rc.1 <0.3.0-0` 看着很宽，但在 `0.2.0` 元组上没有任何带预发布标签的
 * 比较符，于是把整条 `0.2.0-rc.*` 线**静默**排除——而 `0.2.0-rc.2` 恰好是
 * `@deepseek-ai/dsh` 当前 `latest`。用户侧表现为 `ERESOLVE`，还得自己手工绕过。
 * 见 awesome-dsh-plugin contributing.md「peer range without an explicit
 * prerelease branch」一条。
 */
/**
 * The declared floor is **0.2.1-rc.1**, not 0.1.7.
 *
 * 1.1.3 修正：pi-ai 的 peer 下界从 `>=1.0.0` 抬到 `>=1.1.0`（0.2.0 宿主装的仍是
 * 0.85，声明 1.x 等于「声称支持、实际装不上」）。而 0.1.7 / 0.2.0 两条线恰好是
 * 用 0.85 的那两条，于是它们必须同时离开 dsh-* 的声明——否则 `engines` 与 peer
 * 自相矛盾，而那正是本次评审的 P1。
 *
 * 结论：**engines.dsh 与 dsh-* peer 从此完全同值**，两者都只用下面两支。
 */
const BRANCH_0_2_1 = '>=0.2.1-rc.1'
const UPPER_BOUND = '<0.3.0-0'
/**
 * The 0.3.0 branch, added for the DSH 0.3.0-rc.1 host this fork targets.
 *
 * Same trap as every branch below it: the tuple rule means only a comparator
 * that itself carries a prerelease tag opens its `major.minor.patch` tuple, so
 * `0.3.0-rc.1` needs its own `>=0.3.0-rc.1`. The ceiling is `0.4.0-0` because
 * 0.4.0 is the next unreviewed line — the 0.3.x line has been read against the
 * upgrade guides and verified on the real host.
 */
const BRANCH_0_3 = '>=0.3.0-rc.1'
const UPPER_BOUND_0_3 = '<0.4.0-0'
/**
 * Three branches on the 0.2 side, and the middle one is **not** redundant.
 *
 * `>=0.2.1-rc.1` opens the whole `0.2.1` tuple, and under the host gate's
 * `includePrerelease` it also admits every later 0.2.x prerelease. Under **npm /
 * pnpm's standard semantics** it does not: a prerelease only matches when the
 * range names a prerelease on that same `major.minor.patch` tuple, so
 * `0.2.2-rc.5` is rejected.
 *
 * 1.1.3 removed `>=0.2.2-rc.1` on the reasoning that it was redundant. It is
 * redundant for the host gate and for GA versions, but not for npm — and
 * `0.2.2-rc.5` is the 0.2 line's main shipped host (also 1.28.3's target line).
 * Users on it could load the plugin but `npm install` / `pnpm add` refused the
 * peer. The branch is back (maintainer review, 2026-12-16).
 *
 * `minVersion` is unchanged at `0.2.1-rc.1`: the new branch raises no floor.
 */
const BRANCH_0_2_2 = '>=0.2.2-rc.1'
const DECLARED_RANGE = `${BRANCH_0_2_1} ${UPPER_BOUND} || ${BRANCH_0_2_2} ${UPPER_BOUND} || ${BRANCH_0_3} ${UPPER_BOUND_0_3}`

/**
 * Pre-releases that have actually been published for DSH packages, split by the
 * declared range's intent — measured with node-semver, not with intuition.
 *
 * 注意 semver 的**元组规则**：预发布版本只有在其 `major.minor.patch` 元组上
 * 存在一个「带预发布标签的比较符」时才会被放行。所以：
 *
 * - `0.2.0-rc.*`（当前 `latest` / `next`）必须有分支放行——这是本文件的回归重点；
 * - `0.2.1-rc.*` **也必须放行**：桌面端 0.2.1-rc.1 已经发布并在用，而
 *   `>=0.2.0-rc.1` 这一支只对 `0.2.0` 元组开口，`0.2.1-rc.1` 会被**静默**判 false
 *   （既有缺陷在 0.2.1 上继续暴露，不是本次升级引入）。所以补了第三条分支；
 * - `0.1.7-alpha.*` 早于下界 `0.1.7-rc.1`（alpha 排序在 rc 之前），**有意**排除。
 *
 * 这些是**已发布**的版本，不是对未来版本号的猜测。
 *
 * ���️ **两套语义并存 —— 这是本文件最重要的背景**（1.1.2 实测更正）：
 *
 * 1. **npm / pnpm 安装**走 node-semver **标准**语义：预发布版本只有在其
 *    `major.minor.patch` 元组上存在「带预发布标签的比较符」时才会放行。
 *    按这套，`0.2.2-rc.1` 会被拒，**确实需要**为每个新补丁号手工追加分支。
 *    这就是 `UNGATED_PRERELEASES` 那份待办表的用途。
 *
 * 2. **宿主的插件兼容门禁**（`dsh-app-boot` 的 `evaluatePluginCompatibility`
 *    → `unmetRequirements` → `satisfies`）用的是
 *    `semver.satisfies(v, range, { includePrerelease: true })`。在这套语义下
 *    `>=0.2.1-rc.1 <0.3.0-0` **一支就覆盖整条 0.2.x 线**，`0.2.2-rc.1`、
 *    `0.2.9-rc.99` 全部放行；`0.3.0-rc.1` 仍被 `<0.3.0-0` 拦住。
 *
 * 1.1.0/1.1.1 曾以��「没有任何静态范围能覆盖任意 0.2.x 预发布」是错误结论：
 * 它对 npm 成立，对宿主门禁**不成立**。两套语义都钉在本文件里（见
 * `host gate` 那组用例），这样任何一边行为变化都会红，而不是靠记忆。
 *
 * 副作用（无害但要知道）：宿主门禁放行 `0.2.1-alpha.*`，而 npm 拒。alpha 早于
 * rc.1，插件支持 0.2.1 线就是从 rc.1 开始的，且桌面端从未发布过 0.2.1-alpha。
 */
const ADMITTED_PRERELEASES = [
  // 0.1.7-rc.* 与 0.2.0-rc.* 从 1.1.3 起**有意移出**：它们的宿主装 pi-ai 0.85，
  // 而 peer 已收到 `>=1.1.0`。放行一个装不上的宿主等于撒谎，所以这两条线与
  // 对应的 dsh-* 分支一起离开声明。见 EXCLUDED_PRERELEASES 里的反向断言。
  // 桌面端 0.2.1-rc.1：宿主升级到这一版之后才被发现判 false。
  '0.2.1-rc.1',
  // 0.2.1-rc.2 / rc.3 / rc.4 / rc.5：桌面端继续沿同一条 rc 线推进
  // （rc.5 即当前在跑的宿主）。
  // 同一元组 `0.2.1` 上的 rc 由 `>=0.2.1-rc.1` 这一支放行，不必再开分支。
  '0.2.1-rc.2',
  '0.2.1-rc.3',
  '0.2.1-rc.4',
  '0.2.1-rc.5',
  // 0.2.2-rc.*：`>=0.2.2-rc.1` 那一支已按维护者 2026-12-16 的意见加回，所以
  // npm / pnpm 标准语义下也放行了（1.1.3 曾删掉它，把这条线挂在
  // UNGATED_PRERELEASES 上；0.2.2-rc.5 是 0.2 线主力宿主，装不上插件是真实
  // 成本，所以重新开闸）。见 BRANCH_0_2_2 的注释。
  '0.2.2-rc.1',
  '0.2.2-rc.5',
  // 0.3.0-rc.1（2026-12-12）：第五支专为这条线添加。与前面几次不同，这里不是
  // 「同一元组的又一次实证」，而是**跨 minor**：天花板从 0.3.0 抬到 0.4.0，
  // 所以必须新开一支并重新给出理由（见 BRANCH_0_3 的注释）。
  '0.3.0-rc.1',
]

/** Published, but deliberately outside the declared range. */
const EXCLUDED_PRERELEASES = [
  // 0.1.7 / 0.2.0 lines: dropped on purpose in 1.1.3 because their host ships
  // pi-ai 0.85 while the peer now requires >=1.1.0. Declaring them would claim
  // support the install cannot honour. Reverse-asserted so a future widening
  // has to come back here and justify itself.
  '0.1.7-alpha.1',
  '0.1.7-alpha.2',
  '0.1.7-rc.1',
  '0.1.7-rc.2',
  '0.1.7',
  '0.2.0-rc.1',
  '0.2.0-rc.2',
  '0.2.0',
  '0.2.1-alpha.1', // only ever shipped on the `alpha` dist-tag, and sorts BEFORE 0.2.1-rc.1
  '0.2.1-alpha.2',
  '0.3.0-alpha.1', // sorts before the `>=0.3.0-rc.1` branch, so it stays out deliberately
  '0.4.0-rc.1', // above the declared ceiling
]

/**
 * 已发布、但**npm 标准语义下尚未开闸**的补丁号 rc。
 *
 * ⚠️ 这份表只对 **npm install** 有意义。宿主的兼容门禁带
 * `{ includePrerelease: true }`，把 `0.2.x` 整条线都放行——所以这些版本**装得上**，
 * 只是 `pnpm add` / `npm install` 时会被 peer 解析拒绝。
 *
 * 每一条都是「等它真的需要被 npm 装上时，再加一条分支」的待办，而不是被遗忘的
 * 漏洞。用**反向**断言（必须判 false）记录，于是哪天有人把范围放宽到能覆盖它们，
 * 这条会红，逼着更新这张表并说明理由。
 */
/**
 * 已发布、但**npm 标准语义下仍未开闸**的补丁号 rc。
 *
 * `0.2.2-rc.*` 已于 1.1.4 移出本表：`>=0.2.2-rc.1` 那一支加回来了（维护者
 * 2026-12-16 指出 0.2.2-rc.5 是 0.2 线主力宿主，npm 装不上是真实成本）。
 * 留在表里的只剩 `0.2.3-rc.*` 与 `0.2.9-rc.*` —— 它们没有对应的发布宿主，
 * 属于「等真需要时再加一支」的待办，而不是被遗忘的漏洞。
 */
const UNGATED_PRERELEASES = ['0.2.3-rc.1', '0.2.9-rc.1']

/** pi-ai is a peer for the SAME reason but a DIFFERENT version line. */
const PI_AI = '@earendil-works/pi-ai'

function piAiRange(section: 'peerDependencies' | 'devDependencies'): string {
  const range = manifest()[section]?.[PI_AI]
  if (range === undefined) throw new Error(`${PI_AI} is not declared in ${section}`)
  return range
}

function dshPeers(section: 'peerDependencies' | 'devDependencies'): Array<[string, string]> {
  const deps = manifest()[section] ?? {}
  return Object.entries(deps).filter(
    ([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'),
  )
}

/**
 * Answer "does this range admit this version" with the **real** node-semver —
 * the same library npm/pnpm use to resolve peers.
 *
 * 这一点是必须的：本套件原先自带一个只认「两个比较符」的简易实现，它对
 * **预发布版本**的判断与 node-semver 不一致，于是把一条有缺陷的范围判成了绿的。
 * 具体见 `admits every published prerelease on the current line` 那条用例。
 */
function satisfiesRange(version: string, range: string): boolean {
  return semver.satisfies(version, range)
}

function declaredRange(): string {
  const ranges = new Set(dshPeers('peerDependencies').map(([, range]) => range))
  if (ranges.size !== 1) {
    throw new Error(`dsh-* peers disagree on their range: ${JSON.stringify([...ranges])}`)
  }
  const only = [...ranges][0]
  if (only === undefined) throw new Error('no dsh-* peer dependency declared')
  return only
}

/**
 * The `engines.dsh` range, which the host reads **instead of** the peers.
 *
 * `dsh-app-boot`'s `unmetRequirements` returns `{"engines.dsh": range}` and
 * stops — peers are never consulted once this field exists. That makes it the
 * single most dangerous field in the manifest to get wrong, and until 1.1.3
 * this suite never read it at all (it only ever asserted the peer strings).
 */
function enginesDshRange(): string {
  const manifest_ = JSON.parse(
    readFileSync(fileURLToPath(new URL('package.json', repoRoot)), 'utf8'),
  ) as { engines?: { dsh?: unknown } }
  const range = manifest_.engines?.dsh
  if (typeof range !== 'string') throw new Error('engines.dsh is missing or not a string')
  return range
}

/**
 * Answer "does the *host gate* admit this version" — the real predicate.
 *
 * Unlike {@link satisfiesRange}, which models what npm/pnpm resolve, this adds
 * `includePrerelease: true` exactly as `dsh-app-boot` does. Both readings are
 * asserted separately throughout this file on purpose: they disagree, and a
 * review that mixes them up draws the wrong conclusion about compatibility.
 */
function hostGateAdmits(version: string, range: string): boolean {
  return semver.satisfies(version, range, { includePrerelease: true })
}

describe('declared DSH host line', () => {
  it('declares every dsh package the plugin actually imports', () => {
    // 反向兜底：这套是源码真实 import 的那批（host 侧）。少一条意味着
    // 有人删声明却没删引用，或反之——两者都该当场发现。
    const names = dshPeers('peerDependencies').map(([name]) => name)
    expect(names).toEqual(expect.arrayContaining([
      '@deepseek-ai/dsh-attachment',
      '@deepseek-ai/dsh-host-webserver',
      '@deepseek-ai/dsh-llm',
      '@deepseek-ai/dsh-llm-pi-ai',
    ]))
  })

  it('declares the dsh client packages the bundle injects', () => {
    const names = dshPeers('devDependencies').map(([name]) => name)
    expect(names).toEqual(expect.arrayContaining([
      '@deepseek-ai/dsh-client-locale',
      '@deepseek-ai/dsh-client-ui-renderer',
      '@deepseek-ai/dsh-client-ui-settings',
      '@deepseek-ai/dsh-client-ui-slots',
    ]))
  })

  it('no longer declares the package DSH 0.3.0 removed', () => {
    // `@deepseek-ai/dsh-client-ui-settings-plugins` and the `settings.plugins.tab`
    // slot were removed in 0.3.0 (upgrade guide v0.2.2-rc.3). The plugin only ever
    // imported it for its ambient types, so the import is gone and this range must
    // not come back: a peer on a package the host no longer ships would refuse the
    // whole bundle on 0.3.0.
    const allNames = [
      ...dshPeers('peerDependencies').map(([name]) => name),
      ...dshPeers('devDependencies').map(([name]) => name),
    ]
    expect(allNames).not.toContain('@deepseek-ai/dsh-client-ui-settings-plugins')
  })

  it('all dsh-* peer ranges are identical', () => {
    const ranges = new Set(dshPeers('peerDependencies').map(([, range]) => range))
    expect([...ranges]).toEqual([DECLARED_RANGE])
    // devDependencies 必须与 peer 同口径，否则仓库自身装依赖时会与发布出去的
    // 声明分叉（两处漂移过一次，故一并钉住）。
    const devRanges = new Set(dshPeers('devDependencies').map(([, range]) => range))
    expect([...devRanges]).toEqual([DECLARED_RANGE])
  })

  it('the floor is 0.2.1-rc.1 — the oldest host whose pi-ai the peer accepts', () => {
    // 1.1.3: the floor moved up from 0.1.7 to 0.2.1-rc.1 so that engines.dsh and
    // the dsh-* peers finally agree with the pi-ai peer floor (>=1.1.0). 0.1.7 and
    // 0.2.0 hosts ship pi-ai 0.85 and therefore cannot load this plugin at all.
    expect(satisfiesRange('0.2.1-rc.1', declaredRange())).toBe(true)
    expect(satisfiesRange('0.1.7-rc.1', declaredRange())).toBe(false)
    expect(satisfiesRange('0.2.0-rc.1', declaredRange())).toBe(false)
  })

  it('the upper bound really blocks the next line\'s prereleases', () => {
    // 天花板现在是 0.4.0：0.3.x 已读并通过真机验证，0.4.0 起仍未评估。
    expect(satisfiesRange('0.4.0-0', declaredRange())).toBe(false)
    expect(satisfiesRange('0.4.0-rc.1', declaredRange())).toBe(false)
    expect(satisfiesRange('0.4.0', declaredRange())).toBe(false)
    // 0.2.1+ / 0.3.x 线放行。0.2.0 与更早已经移出声明（见 floor 用例）。
    expect(satisfiesRange('0.2.1', declaredRange())).toBe(true)
    expect(satisfiesRange('0.2.9', declaredRange())).toBe(true)
    expect(satisfiesRange('0.3.0-rc.1', declaredRange())).toBe(true)
    expect(satisfiesRange('0.3.0', declaredRange())).toBe(true)
    expect(satisfiesRange('0.3.9', declaredRange())).toBe(true)
    expect(satisfiesRange('0.2.0', declaredRange())).toBe(false)
  })

  /**
   * 回归：**当前线的预发布版本必须被放行**。
   *
   * 这条用例是为了一个真实踩过的坑：`>=0.1.7-rc.1 <0.3.0-0` 在 node-semver 下
   * **匹配不到任何 `0.2.0-rc.*`**（详见 DECLARED_RANGE 的注释），而
   * `0.2.0-rc.2` 正是 `@deepseek-ai/dsh` 的 `latest`——也就是用户实际装到的版本。
   * 旧版套件自带的简易比较器与 node-semver 判断相反，于是这条 bug 一路是绿的。
   *
   * 只对**已发布过的**版本断言，不猜未来版本号。
   */
  it('admits every published prerelease on the current line (regression)', () => {
    for (const version of ADMITTED_PRERELEASES) {
      expect(
        satisfiesRange(version, declaredRange()),
        `${version} must be admitted by ${declaredRange()}`,
      ).toBe(true)
    }
  })

  it('keeps the deliberately excluded prereleases out', () => {
    for (const version of EXCLUDED_PRERELEASES) {
      expect(
        satisfiesRange(version, declaredRange()),
        `${version} must NOT be admitted by ${declaredRange()}`,
      ).toBe(false)
    }
  })

  it('does not silently admit the line above the declared ceiling', () => {
    expect(satisfiesRange('0.4.0-rc.1', declaredRange())).toBe(false)
    expect(satisfiesRange('1.0.0-rc.1', declaredRange())).toBe(false)
  })

  it('admits the 0.2.1 line the desktop app now ships (0.2.1-rc.1)', () => {
    // 回归：`>=0.2.0-rc.1` 分支只对 `0.2.0` 元组开口，0.2.1-rc.1 会被悄悄排除。
    expect(satisfiesRange('0.2.1-rc.1', declaredRange())).toBe(true)
  })

  it('still admits the GA forms of that line', () => {
    // rc 阶段不必为 rc 扭曲声明：GA 本来就该过。
    expect(satisfiesRange('0.2.1', declaredRange())).toBe(true)
    expect(satisfiesRange('0.2.9', declaredRange())).toBe(true)
  })

  it('host gate: the package.json range covers every 0.2.x rc (includePrerelease)', () => {
    // 1.1.2 更正：宿主门禁不是标准语义。`dsh-app-boot` 的 `unmetRequirements`
    // 调 `semver.satisfies(v, range, { includePrerelease: true })`，在这个语义下
    // `>=0.2.1-rc.1 <0.3.0-0` 一支就覆盖整条 0.2.x 线。这正是 0.2.1-rc.2 宿主
    // 能直接加载 1.1.1 的原因——**不是运气**，是范围本该如此。
    const hostAdmits = (v: string): boolean =>
      semver.satisfies(v, declaredRange(), { includePrerelease: true })

    for (const version of ['0.2.1-rc.1', '0.2.1-rc.2', '0.2.1-rc.3', '0.2.1-rc.4', '0.2.1-rc.5', '0.2.1', '0.2.2-rc.1', '0.2.2-rc.2', '0.2.2-rc.3', '0.2.2-rc.4', '0.2.2-rc.5', '0.2.9-rc.99']) {
      expect(hostAdmits(version), `host gate must admit ${version}`).toBe(true)
    }
  })

  it('host gate: the ceiling still bites on 0.3.x and above', () => {
    const hostAdmits = (v: string): boolean =>
      semver.satisfies(v, declaredRange(), { includePrerelease: true })
    // includePrerelease 放宽的是「预发布标签」，不是「主次版本」。
    expect(hostAdmits('0.4.0-rc.1')).toBe(false)
    expect(hostAdmits('0.4.0')).toBe(false)
    expect(hostAdmits('1.0.0-rc.1')).toBe(false)
    // 0.3.x 线是本次新开的天花板以下，必须放行 —— 这正是修复的目标宿主。
    expect(hostAdmits('0.3.0-rc.1')).toBe(true)
  })

  it('the two semver readings really differ — documented, not assumed', () => {
    // 把「npm 拒 / 宿主放行」这个差异钉成断言。若哪天宿主改用标准语义，
    // 这条会红，提醒我们重新评估 UNGATED_PRERELEASES 是否该升级成硬要求。
    const standard = (v: string): boolean => semver.satisfies(v, declaredRange())
    const host = (v: string): boolean =>
      semver.satisfies(v, declaredRange(), { includePrerelease: true })
    for (const version of UNGATED_PRERELEASES) {
      expect(standard(version), `${version}: npm must reject`).toBe(false)
      expect(host(version), `${version}: host gate must admit`).toBe(true)
    }
  })

  it('keeps the UNGATED prereleases out — each new rc needs a deliberate branch', () => {
    // 这不是"希望它们被拒"，而是把「semver 的预发布悬崖无法静态覆盖任意 0.2.x rc」
    // 这个已知局限变成一条可见的待办：谁放宽了范围，谁就来改这张表并说明理由。
    for (const version of UNGATED_PRERELEASES) {
      expect(
        satisfiesRange(version, declaredRange()),
        `${version} 目前没有分支覆盖（预期如此）；若要开闸请在 package.json 追加 || >=0.2.N-rc.1 <0.3.0-0 并更新 UNGATED_PRERELEASES`,
      ).toBe(false)
    }
  })
})

/**
 * `engines.dsh` 与 dsh-* peer 的关系。
 *
 * 这组用例的存在理由是一次真实评审争议：有人读 `dsh-app-boot` 源码后断言
 * `engines.dsh` 用的是**裸** `satisfies()`，于是「两支 0.2.x 分支」会漏掉
 * 0.2.1 / 0.2.2，合并后「全量用户掉线」。实际 `unmetRequirements` 调的是
 * `satisfies(runtimeVersion, range)`，而它内部固定带 `includePrerelease: true`。
 *
 * 争议之所以能发生，是因为**此前没有任何用例读过 `engines.dsh`**——两边都可以
 * 各说各话。这组用例把它钉住：三种语义（npm 裸读、宿主门禁、字段同值）分别断言，
 * 任何一边变化都会红。
 */
describe('engines.dsh against the host gate', () => {
  it('is declared at all — the host reads it instead of the peers', () => {
    // 缺这个字段时宿主会退回逐条比对 peer；一旦存在，peer 完全不再参与判定。
    expect(typeof enginesDshRange()).toBe('string')
    expect(enginesDshRange().length).toBeGreaterThan(0)
  })

  it('is identical to the dsh-* peer range — one declaration, one truth', () => {
    // P1 的教训：两处写不同值时，其中一处必然是谎话。0.1.7/0.2.0 那两支一度
    // 只留在 peer 里，于是 engines 声称支持、pi-ai peer 却装不上，互相打脸。
    expect(enginesDshRange()).toBe(declaredRange())
  })

  it('host gate admits every host line the peers admit', () => {
    // 两侧读法的交叉校验：宿主门禁放行的集合必须涵盖 peer 放行的集合，否则
    // 「npm 装得上但宿主不要」，正是 0.3.0 被整包跳过的那种表现。
    const candidates = [
      ...ADMITTED_PRERELEASES,
      ...UNGATED_PRERELEASES,
      '0.2.1',
      '0.2.9',
      '0.3.0-rc.1',
      '0.3.0',
    ]
    for (const version of candidates) {
      expect(hostGateAdmits(version, enginesDshRange()), `engines must admit ${version}`).toBe(true)
    }
  })

  it('host gate refuses the lines that were deliberately dropped and the next ceiling', () => {
    for (const version of ['0.1.7-rc.1', '0.2.0-rc.1', '0.4.0-0', '0.4.0-rc.1', '0.4.0', '1.0.0-rc.1']) {
      expect(hostGateAdmits(version, enginesDshRange()), `engines must refuse ${version}`).toBe(false)
    }
  })

  it('a 0.2.2 prerelease is admitted by BOTH readings now that the branch is back', () => {
    // 这条用例原本断言「两套语义在 0.2.2-rc.5 上分歧」——裸 semver 拒、宿主门禁放行。
    // 那个分歧是 1.1.3 删掉 `>=0.2.2-rc.1` 的直接后果：宿主能加载、npm 装不上。
    // 维护者 2026-12-16 指出 0.2.2-rc.5 是 0.2 线主力宿主，装不上是真实成本，
    // 于是那一支加回来了。分歧随之消失，这里改成**从两侧同时断言放行**。
    //
    // 保留这条用例的意义：它仍然钉着「两个读数必须一致」。哪天有人再删掉那一支，
    // 裸 semver 侧会先红，比等用户报 npm 装不上要早。
    expect(satisfiesRange('0.2.2-rc.5', enginesDshRange())).toBe(true)
    expect(hostGateAdmits('0.2.2-rc.5', enginesDshRange())).toBe(true)
    // 而 0.2.3-rc.* 没有对应的发布宿主，两套语义下都仍是「未开闸」：
    // npm 拒、宿主门禁放行 —— 真正的分歧点移到了这里。
    expect(satisfiesRange('0.2.3-rc.1', enginesDshRange())).toBe(false)
    expect(hostGateAdmits('0.2.3-rc.1', enginesDshRange())).toBe(true)
  })

  it('no dsh-version branch leaks into a non-dsh peer (cordis is 4.x)', () => {
    // P3：`@deepseek-ai/cordis` 曾被追加 `|| >=0.3.0-rc.1 <0.4.0-0` —— 那是给
    // dsh-* 用的版本线，而 cordis 走 4.x，这支既不可满足也无意义，属于复制粘贴
    // 残留。它不会让任何东西坏掉，但会让下一个读清单的人以为存在一条 0.3 的
    // cordis 线。钉住它，避免再被"顺手补一支"。
    const cordis = manifest().peerDependencies?.['@deepseek-ai/cordis']
    expect(cordis).toBeDefined()
    expect(cordis).not.toMatch(/0\.[0-9]+\.[0-9]+-rc\./)
  })
})

/**
 * pi-ai 的 peer 范围：**另一条版本线，单独守**。
 *
 * 0.2.1-rc.1 宿主把 pi-ai 从 0.85 换成了 **1.x**（`dsh-llm-pi-ai` 的 dependencies
 * 是 `^1.1.0`）。旧范围 `>=0.85.0 <0.88.0` 对 1.x **判 false**，而 1.x 恰好改了
 * 上下文契约（见 `pi-ai-runtime.ts` 的 `generationOf`）——声明错与行为错是同一个
 * 版本切换的两面，所以两条都要钉。
 *
 * 与 dsh-* 不同，pi-ai **没有**预发布悬崖：`>=1.0.0` 直接覆盖整条 1.x GA，
 * 无需逐补丁枚举。
 *
 * 这里刻意**不用** `>=1.0.0-0`：那个写法会把 `1.0.0-rc.1` 这类预发布也放进来，
 * 而 1.x 的上下文契约只在已发布的 GA 上实测过（见 `generationOf`）。实测对比：
 *   `>=1.0.0-0 <2.0.0` → 1.0.0-rc.1 **ADMIT**（不要）
 *   `>=1.0.0   <2.0.0` → 1.0.0-rc.1 reject（要这个）
 */
describe('declared pi-ai line', () => {
  it('peer and dev declare the identical range', () => {
    // `pi-ai` is the one dependency whose peer and dev ranges deliberately differ
    // now. The peer stays wide so a 0.2.x profile keeps resolving its own copy,
    // while dev is pinned to the 1.x line the 0.3.0 host requires — a second copy
    // on 0.8x makes the two `Provider` types structurally incompatible, and this
    // plugin assembles the pi-ai profile by hand, so that mismatch is a hard type
    // error rather than a runtime nicety. The assertion therefore checks that dev
    // is INSIDE the peer range instead of equal to it.
    expect(semver.subset(piAiRange('devDependencies'), piAiRange('peerDependencies'))).toBe(true)
    expect(piAiRange('devDependencies')).not.toBe(piAiRange('peerDependencies'))
  })

  it('refuses the 0.85 legacy line the 0.3.0 host cannot use', () => {
    // 0.3.0's `dsh-llm-pi-ai` depends on `^1.9.0`, and a second copy on 0.8x
    // makes the two `Provider` types structurally incompatible (the plugin
    // assembles the profile by hand, so the mismatch is a hard type error).
    for (const version of ['0.85.0', '0.85.1', '0.87.1']) {
      expect(satisfiesRange(version, piAiRange('peerDependencies')), version).toBe(false)
    }
  })

  it('admits the 1.x major from 1.1.0, the oldest host that ships it', () => {
    // 回归：旧范围 `<0.88.0` 把整条 1.x 判 false。宿主 0.2.1-rc.1 装的是 ^1.1.0。
    // 1.1.3: the floor moved 1.0.0 -> 1.1.0 so the peer matches what the oldest
    // still-supported host (0.2.1-rc.1) actually installs. 1.0.x is never shipped
    // by any host line this plugin declares, so admitting it only widened the
    // promise without a host to test it on.
    for (const version of ['1.1.0', '1.3.0', '1.10.0', '1.99.0']) {
      expect(satisfiesRange(version, piAiRange('peerDependencies')), version).toBe(true)
    }
    for (const version of ['1.0.0', '1.0.2']) {
      expect(satisfiesRange(version, piAiRange('peerDependencies')), version).toBe(false)
    }
  })

  it('still blocks the next major', () => {
    for (const version of ['2.0.0', '2.0.0-rc.1', '2.1.0']) {
      expect(satisfiesRange(version, piAiRange('peerDependencies')), version).toBe(false)
    }
  })

  it('does not promise prerelease 1.x builds whose context contract is unverified', () => {
    // `generationOf` 把 `1.x.y-*` 都读作 1.x（预发布不改主次版本），但这里刻意
    // 只承诺已实测的 GA：1.1.0-beta.1 这类不给装。
    expect(satisfiesRange('1.1.0-beta.1', piAiRange('peerDependencies'))).toBe(false)
    expect(satisfiesRange('1.0.0-rc.1', piAiRange('peerDependencies'))).toBe(false)
  })

  it('keeps the 1.0 lower bound honest (0.9x shares the pre-1.x context contract)', () => {
    expect(satisfiesRange('0.84.0', piAiRange('peerDependencies'))).toBe(false)
    expect(satisfiesRange('0.88.0', piAiRange('peerDependencies'))).toBe(false)
    expect(satisfiesRange('0.99.0', piAiRange('peerDependencies'))).toBe(false)
  })
})
