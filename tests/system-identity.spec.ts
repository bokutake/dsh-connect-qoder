/**
 * opt-in「中性化 system 身份声明」的全部行为。
 *
 * 这里钉住四件事：
 * 1. 纯函数只改那一整句，别的字节（含换行、后文、标点）原样；
 * 2. 默认（缺席 / false）下转换结果与这条功能不存在时逐字节相同；
 * 3. 真 `QoderUpstreamClient` + 假 fetch：只改出站 system，开关下一条请求生效，
 *    诊断日志只有固定文案与条数、绝不带原文；
 * 4. 配置默认关闭、只认真正的布尔 `true`，volatile 写入后 getter 立刻读到新值。
 *
 * 不发任何真实网络请求：假凭据 `pt-x` / `pt-TEST`，假 fetch。
 *
 * @module dsh-connect-qoder/tests/system-identity
 */
import { describe, expect, it } from 'vitest'
import { cosyDecode } from '../src/cosy.ts'
import { QoderUpstreamClient } from '../src/upstream.ts'
import {
  applyCacheControl,
  buildQoderMessages,
  countSystemIdentityClaims,
  convertIncomingMessage,
  neutralizeSystemIdentity,
  type QoderIncomingMessage,
} from '../src/messages.ts'
import { Config as QoderConfig, neutralizeSystemIdentityOf, unwrapVolatile } from '../src/index.ts'

const CLAIM = 'You are an AI agent powered by DeepSeek Harness.'
const NEUTRAL = 'You are an AI assistant.'

/** 一段带声明、前后文的真实形状 system 文本。 */
const PROMPT = [
  'You are a helpful coding assistant.',
  '',
  CLAIM,
  '',
  'Follow the user\'s instructions. 中文也要原样保留。',
  'Second line after a blank line.',
].join('\n')

describe('neutralizeSystemIdentity：只替换那一整句', () => {
  it('真实声明整句换成中性句，前后文逐字节保留', () => {
    const out = neutralizeSystemIdentity(PROMPT)
    expect(out).toBe(PROMPT.replace(CLAIM, NEUTRAL))
    expect(out).toContain(NEUTRAL)
    expect(out).not.toContain('DeepSeek Harness')
    // 其余行一个字节都不动。
    expect(out.split('\n').filter(l => l !== NEUTRAL)).toEqual(PROMPT.split('\n').filter(l => l !== CLAIM))
  })

  it('也接受 assistant 形态的同一个声明', () => {
    expect(neutralizeSystemIdentity('You are an AI assistant powered by Acme.'))
      .toBe(NEUTRAL)
  })

  it('不命中时原样返回同一个字符串', () => {
    for (const text of [
      '',
      'ordinary prompt',
      'You are an AI assistant.',
      // 普通 powered by，不是身份声明。
      'This tool is powered by DeepSeek Harness.',
      // 缺句号。
      'You are an AI agent powered by DeepSeek Harness',
      // 问号结尾不算声明。
      'You are an AI agent powered by DeepSeek Harness?',
    ]) {
      expect(neutralizeSystemIdentity(text)).toBe(text)
    }
  })

  it('不跨换行、不跨句号/问号/叹号、厂商名不超过 80 字符', () => {
    // 跨换行：不匹配。
    const broken = 'You are an AI agent powered by Deep\nSeek Harness.'
    expect(neutralizeSystemIdentity(broken)).toBe(broken)
    // 厂商名里出现句号：只该从第一个句号处停，句子被切成不完整的两半。
    const dot = 'You are an AI agent powered by Acme. Extra words.'
    expect(neutralizeSystemIdentity(dot)).toBe(`${NEUTRAL} Extra words.`)
    // 超过 80 字符的厂商名：不匹配。
    const long = `You are an AI agent powered by ${'a'.repeat(81)}.`
    expect(neutralizeSystemIdentity(long)).toBe(long)
    // 恰好 80 字符：匹配。
    const exact = `You are an AI agent powered by ${'a'.repeat(80)}.`
    expect(neutralizeSystemIdentity(exact)).toBe(NEUTRAL)
  })

  it('多句并排时每处各自替换，后文不丢', () => {
    const text = `${CLAIM}\nA note: ${CLAIM}\nYou are an AI assistant powered by Other.`
    const out = neutralizeSystemIdentity(text)
    expect(out).toBe(`${NEUTRAL}\nA note: ${NEUTRAL}\n${NEUTRAL}`)
    expect(out).not.toMatch(/powered by/)
  })

  it('幂等：再跑一遍不再变化', () => {
    const once = neutralizeSystemIdentity(PROMPT)
    expect(neutralizeSystemIdentity(once)).toBe(once)
    expect(neutralizeSystemIdentity('')).toBe('')
  })

  it('countSystemIdentityClaims 数得对：0 / 1 / 多 / 幂等', () => {
    expect(countSystemIdentityClaims('')).toBe(0)
    expect(countSystemIdentityClaims('no claim here')).toBe(0)
    expect(countSystemIdentityClaims(PROMPT)).toBe(1)
    expect(countSystemIdentityClaims(`${CLAIM} ${CLAIM}`)).toBe(2)
    expect(countSystemIdentityClaims('You are an AI agent powered by DeepSeek Harness')).toBe(0)
    expect(countSystemIdentityClaims(neutralizeSystemIdentity(PROMPT))).toBe(0)
  })
})

describe('convertIncomingMessage：默认路径完全不变，opt-in 只动 system', () => {
  const incoming: Array<Record<string, unknown>> = [
    { role: 'system', content: PROMPT },
    { role: 'user', content: `User text with ${CLAIM}` },
    { role: 'assistant', content: `Assistant text with ${CLAIM}` },
    { role: 'tool', name: 't', tool_call_id: 'c1', content: `Tool text with ${CLAIM}` },
  ]

  it('默认 / undefined / false 与「不传参」深等且 JSON 字节相同', () => {
    for (const message of incoming) {
      const bare = convertIncomingMessage(message, true, false)
      const omitted = convertIncomingMessage(message, true, false, undefined)
      const off = convertIncomingMessage(message, true, false, false)
      expect(off).toEqual(bare)
      expect(JSON.stringify(off)).toBe(JSON.stringify(bare))
      expect(omitted).toEqual(bare)
      expect(JSON.stringify(omitted)).toBe(JSON.stringify(bare))
    }
    // 默认下声明原样留在出站 system。
    const sys = convertIncomingMessage(incoming[0]!, true, false)!
    expect(sys.content).toBe(PROMPT)
  })

  it('打开后只有 system 被改写；user / assistant / tool 两态深等', () => {
    const on = incoming.map(m => convertIncomingMessage(m, true, false, true))
    expect(on[0]!.content).toBe(PROMPT.replace(CLAIM, NEUTRAL))
    for (const i of [1, 2, 3]) {
      expect(on[i]).toEqual(convertIncomingMessage(incoming[i]!, true, false, false))
      expect(JSON.stringify(on[i])).toBe(JSON.stringify(convertIncomingMessage(incoming[i]!, true, false, false)))
    }
  })

  it('user 的 parts 与图片不受影响（字符串和 parts 数组两种来源）', () => {
    const partsUser: Record<string, unknown> = {
      role: 'user',
      content: [
        { type: 'text', text: `User parts with ${CLAIM}` },
        { type: 'image_url', image_url: { url: 'https://example.invalid/x.png' } },
      ],
    }
    const on = convertIncomingMessage(partsUser, true, false, true)!
    const off = convertIncomingMessage(partsUser, true, false, false)!
    expect(on).toEqual(off)
    expect(JSON.stringify(on)).toBe(JSON.stringify(off))
    expect(on.role).toBe('user')
    expect(JSON.stringify(on)).toContain('DeepSeek Harness')
    // images 被提取为 contents 里的 image_url part，文本仍是原文。
    expect(JSON.stringify(on)).toContain('example.invalid/x.png')
  })

  it('tool 角色在 toolsEnabled=true 与 false 两条路径都不改', () => {
    for (const toolsEnabled of [true, false]) {
      const message = incoming[3]!
      expect(convertIncomingMessage(message, toolsEnabled, false, true))
        .toEqual(convertIncomingMessage(message, toolsEnabled, false, false))
    }
  })

  it('assistant 携带结构化 tool_calls 的早退分支也不改', () => {
    const message: Record<string, unknown> = {
      role: 'assistant',
      content: `Claim in assistant: ${CLAIM}`,
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }],
    }
    const on = convertIncomingMessage(message, true, true, true)
    const off = convertIncomingMessage(message, true, true, false)
    expect(on).toEqual(off)
    expect(JSON.stringify(on)).toBe(JSON.stringify(off))
  })

  it('system 的 parts 数组输入也会被改写', () => {
    const message: Record<string, unknown> = {
      role: 'system',
      content: [{ type: 'text', text: `prefix ${CLAIM} suffix` }],
    }
    const on = convertIncomingMessage(message, true, false, true)!
    expect(on.content).toBe(`prefix ${NEUTRAL} suffix`)
    expect(on.role).toBe('system')
  })

  it('纯空白 system 仍被丢弃；空 incoming 时 prompt 作为 user 原样保留', () => {
    expect(convertIncomingMessage({ role: 'system', content: '  \n ' }, true, false, true)).toBeNull()
    const out = buildQoderMessages([], `fallback ${CLAIM}`, false, true)
    expect(out).toHaveLength(1)
    expect(out[0]!.role).toBe('user')
    expect(JSON.stringify(out)).toContain(CLAIM)
  })

  it('on / off 的 buildQoderMessages 只差 system 那一句，其他条目不动', () => {
    const on = buildQoderMessages(incoming, 'latest user prompt', true, true)
    const off = buildQoderMessages(incoming, 'latest user prompt', true, false)
    expect(on).toHaveLength(off.length)
    expect(on[0]!.content).toBe((off[0]!.content as string).replace(CLAIM, NEUTRAL))
    for (let i = 1; i < on.length; i += 1) {
      expect(JSON.stringify(on[i])).toBe(JSON.stringify(off[i]))
    }
    // 输入对象（含嵌套数组）没被 mutate。
    expect(JSON.stringify(incoming)).toContain(CLAIM)
    expect(incoming.every(m => typeof m.content !== 'object' || JSON.stringify(m.content).includes(CLAIM))).toBe(true)
  })

  it('改写后 cache_control 仍能共存：system 变成 parts，最后一块带标记', () => {
    const built = buildQoderMessages(incoming, 'latest', true, true)
    const out = applyCacheControl(built, { type: 'ephemeral' })
    const sys = out[0]!
    expect(Array.isArray(sys.content)).toBe(true)
    const parts = sys.content as Array<{ type: string; text: string; cache_control?: unknown }>
    expect(parts.map(p => p.text).join('')).toBe(PROMPT.replace(CLAIM, NEUTRAL))
    expect(parts.at(-1)!.cache_control).toEqual({ type: 'ephemeral' })
    // 其他消息没被标记。
    expect(JSON.stringify(out.slice(1))).not.toContain('cache_control')
    // 原来那份不因 applyCacheControl 被改写。
    expect(built[0]!.content).toBe(PROMPT.replace(CLAIM, NEUTRAL))
  })
})

type CaptureOptions = {
  cacheControl?: { type: 'ephemeral'; ttl?: '1h' }
  state?: { enabled: boolean }
}

/** 跑一次 chatStream，回解 cosy 编码的出站请求体；全程假 fetch、假凭据。 */
function capture(options: CaptureOptions = {}) {
  const bodies: Array<Record<string, unknown>> = []
  const logs: string[] = []
  const state = options.state ?? { enabled: false }
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url)
    if (u.includes('jobToken')) {
      return new Response(JSON.stringify({
        id: 'u',
        name: 'n',
        expireTime: Date.now() + 1_000_000,
        securityOauthToken: 'jt-TEST',
        refreshToken: 'r',
        userType: 'personal_standard',
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const encoded = typeof init?.body === 'string' ? init.body : ''
    bodies.push(JSON.parse(Buffer.from(cosyDecode(encoded)).toString('utf8')) as Record<string, unknown>)
    return new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as unknown as typeof fetch
  const client = new QoderUpstreamClient('cn', {
    fetch: fetchImpl,
    logger: (message: string) => { logs.push(message) },
    neutralizeSystemIdentity: () => state.enabled,
    ...(options.cacheControl === undefined ? {} : { cacheControl: options.cacheControl }),
  })
  return { bodies, logs, state, client }
}

/** 出站请求体里的 messages；取不到就当空数组（断言会直接失败）。 */
function messagesOf(body: Record<string, unknown> | undefined): Array<Record<string, unknown>> {
  return (body?.messages ?? []) as Array<Record<string, unknown>>
}

const DIAG = '已中性化本次发往 Qoder 的 system 身份声明'

describe('真 QoderUpstreamClient + 假 fetch：两态、切换、诊断脱敏', () => {
  it('关：system 原样发出，无本诊断日志', async () => {
    const { bodies, logs, client } = capture()
    await client.chatStream('pt-x', 'qfmodel', [
      { role: 'system', content: PROMPT },
      { role: 'user', content: 'hi' },
    ], { onDelta: () => {} })
    const messages = messagesOf(bodies[0])
    expect(messages[0]!.role).toBe('system')
    expect(messages[0]!.content).toBe(PROMPT)
    expect(logs.filter(l => l.includes(DIAG))).toEqual([])
  })

  it('开：只改出站 system；user/assistant 原文与业务名、prompt 都不用改', async () => {
    const state = { enabled: true }
    const { bodies, logs, client } = capture({ state })
    const userText = `user marker USER:${CLAIM}`
    await client.chatStream('pt-x', 'qfmodel', [
      { role: 'system', content: PROMPT },
      { role: 'user', content: userText },
      { role: 'assistant', content: `assistant echo ${CLAIM}` },
      { role: 'user', content: 'latest' },
    ], { onDelta: () => {} })
    const messages = messagesOf(bodies[0])
    const sys = messages.find(m => m.role === 'system')!
    expect(sys.content).toBe(PROMPT.replace(CLAIM, NEUTRAL))
    const userMessage = messages.find(m => m.role === 'user')!
    expect(JSON.stringify(userMessage)).toContain(`USER:${CLAIM}`)
    expect(messages.some(m => m.role === 'assistant' && JSON.stringify(m).includes(`assistant echo ${CLAIM}`))).toBe(true)
    // 业务信封不是身份文本，原样保留。
    expect((bodies[0]!.business as Record<string, unknown>).name).toBeDefined()
    // 诊断只有一处命中。
    const diag = logs.filter(l => l.includes(DIAG))
    expect(diag).toHaveLength(1)
    expect(diag[0]).toContain('（1 处）')
  })

  it('toggle：同一个 client 关 → 开 → 关，下一条请求即生效且互不串', async () => {
    const { bodies, logs, state, client } = capture()
    const msgs = [{ role: 'system', content: PROMPT }, { role: 'user', content: 'hi' }]
    const send = () => client.chatStream('pt-x', 'qfmodel', msgs, { onDelta: () => {} })

    await send()
    expect(messagesOf(bodies[0])[0]!.content).toBe(PROMPT)

    state.enabled = true
    await send()
    expect(messagesOf(bodies[1])[0]!.content).toBe(PROMPT.replace(CLAIM, NEUTRAL))
    expect(logs.filter(l => l.includes(DIAG))).toHaveLength(1)

    state.enabled = false
    await send()
    expect(messagesOf(bodies[2])[0]!.content).toBe(PROMPT)
    // 关的那次不记诊断。
    expect(logs.filter(l => l.includes(DIAG))).toHaveLength(1)
    // 调用方传入的数组在三次之后仍是原文。
    expect(JSON.stringify(msgs)).toContain(CLAIM)
  })

  it('开着但没有命中：请求原样，不记诊断', async () => {
    const state = { enabled: true }
    const { bodies, logs, client } = capture({ state })
    const plain = 'You are a helpful assistant with no framework claim.'
    await client.chatStream('pt-x', 'qfmodel', [
      { role: 'system', content: plain },
      { role: 'user', content: 'hi' },
    ], { onDelta: () => {} })
    expect(messagesOf(bodies[0])[0]!.content).toBe(plain)
    expect(logs.filter(l => l.includes(DIAG))).toEqual([])
  })

  it('诊断不带 system / prompt 原文，也不带未命中的 system 文本', async () => {
    const state = { enabled: true }
    const { logs, client } = capture({ state })
    const systemMarker = 'SECRET_SYSTEM_MARKER_7f3a'
    const userMarker = 'SECRET_USER_MARKER_9c2d'
    await client.chatStream('pt-x', 'qfmodel', [
      { role: 'system', content: `${systemMarker}\n${CLAIM}\n${CLAIM}` },
      { role: 'system', content: `quiet system ${userMarker}` },
      { role: 'user', content: `${userMarker} ${CLAIM}` },
    ], { onDelta: () => {} })
    const diag = logs.filter(l => l.includes(DIAG))
    expect(diag).toHaveLength(1)
    expect(diag[0]).toContain('（2 处）')
    for (const log of logs) {
      expect(log).not.toContain(systemMarker)
      expect(log).not.toContain(userMarker)
      expect(log).not.toContain('DeepSeek Harness')
      expect(log).not.toContain(CLAIM)
    }
  })

  it('改写与 cacheControl 共存：出站 system 是 parts，最后一块带 cache_control，文本是中性句', async () => {
    const state = { enabled: true }
    const { bodies, client } = capture({ state, cacheControl: { type: 'ephemeral' } })
    await client.chatStream('pt-x', 'qfmodel', [
      { role: 'system', content: PROMPT },
      { role: 'user', content: 'hi' },
    ], { onDelta: () => {} })
    const sys = messagesOf(bodies[0])[0]!
    expect(Array.isArray(sys.content)).toBe(true)
    const parts = sys.content as Array<{ type: string; text: string; cache_control?: unknown }>
    expect(parts.map(p => p.text).join('')).toBe(PROMPT.replace(CLAIM, NEUTRAL))
    expect(parts.at(-1)!.cache_control).toEqual({ type: 'ephemeral' })
  })
})

describe('配置项 neutralizeSystemIdentity：默认关闭、只认 true、volatile 现读', () => {
  it('schema 解析后默认 false；显式 true 保留为 true', () => {
    const dflt = QoderConfig({ regions: {} } as never) as unknown as { neutralizeSystemIdentity: unknown }
    expect(unwrapVolatile(dflt.neutralizeSystemIdentity as never)).toBe(false)
    expect(neutralizeSystemIdentityOf(dflt)).toBe(false)

    const truthy = QoderConfig({ regions: {}, neutralizeSystemIdentity: true } as never) as unknown as { neutralizeSystemIdentity: unknown }
    expect(unwrapVolatile(truthy.neutralizeSystemIdentity as never)).toBe(true)
    expect(neutralizeSystemIdentityOf(truthy)).toBe(true)
  })

  it('neutralizeSystemIdentityOf：缺席 / false / "true" / 1 都是关；只有真 true 才开', () => {
    expect(neutralizeSystemIdentityOf({})).toBe(false)
    expect(neutralizeSystemIdentityOf({ neutralizeSystemIdentity: false })).toBe(false)
    expect(neutralizeSystemIdentityOf({ neutralizeSystemIdentity: true })).toBe(true)
    expect(neutralizeSystemIdentityOf({ neutralizeSystemIdentity: 'true' })).toBe(false)
    expect(neutralizeSystemIdentityOf({ neutralizeSystemIdentity: 1 })).toBe(false)
    expect(neutralizeSystemIdentityOf({ neutralizeSystemIdentity: { get: () => true } })).toBe(true)
    expect(neutralizeSystemIdentityOf({ neutralizeSystemIdentity: { get: () => false } })).toBe(false)
    // `.get()` 返回包装值（volatile 的嵌套形态）。
    expect(neutralizeSystemIdentityOf({ neutralizeSystemIdentity: { get: () => ({ get: () => true }) } })).toBe(true)
  })
})
