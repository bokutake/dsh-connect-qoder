import { describe, expect, it } from 'vitest'
import {
  buildQoderMessages,
  convertIncomingMessage,
  extractLatestUserPrompt,
  neutralizeSystemIdentity,
  normalizeMessageText,
  parseToolCallsText,
  createChatBodyTemplate,
  applyModelKey,
  type QoderIncomingMessage,
} from '../src/messages.ts'

describe('message text normalization', () => {
  it('handles string, array, and missing content', () => {
    expect(normalizeMessageText({ role: 'user', content: 'hi' })).toBe('hi')
    expect(normalizeMessageText({ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] })).toBe('ab')
    expect(normalizeMessageText({ role: 'user' })).toBe('')
  })
})

describe('convertIncomingMessage', () => {
  it('converts plain user text to contents-part shape', () => {
    const out = convertIncomingMessage({ role: 'user', content: 'hello' }, false, false)
    expect(out?.role).toBe('user')
    expect(out?.content).toBe('')
    expect((out as QoderIncomingMessage).contents?.[0]).toMatchObject({ type: 'text', text: 'hello' })
  })

  it('carries image_url parts', () => {
    const out = convertIncomingMessage({
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
        { type: 'text', text: 'what is this' },
      ],
    }, false, false)
    const contents = (out as QoderIncomingMessage).contents ?? []
    expect(contents[0]).toMatchObject({ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } })
    expect(contents[1]).toMatchObject({ type: 'text', text: 'what is this' })
  })

  it('renders tool result as user text when tools are disabled', () => {
    const out = convertIncomingMessage({ role: 'tool', name: 'bash', tool_call_id: 'call_1', content: '42' }, false, false)
    expect(out?.role).toBe('user')
    expect(out?.content).toContain('Tool result')
    expect(out?.content).toContain('bash')
  })

  it('keeps tool role with name and id when tools are enabled', () => {
    const out = convertIncomingMessage({ role: 'tool', name: 'bash', tool_call_id: 'call_1', content: '42' }, true, false)
    expect(out?.role).toBe('tool')
    expect(out?.name).toBe('bash')
    expect(out?.tool_call_id).toBe('call_1')
  })

  it('structured assistant tool_calls survive', () => {
    const calls = [{ id: 'call_1', type: 'function', function: { name: 'bash', arguments: '{}' } }]
    const out = convertIncomingMessage({ role: 'assistant', content: '', tool_calls: calls }, true, true)
    expect(out?.tool_calls).toEqual(calls)
  })
})

describe('parseToolCallsText', () => {
  it('parses the "Tool calls:" JSON fallback', () => {
    const text = 'Let me run that.\nTool calls:\n[{"id":"c1","name":"bash","input":{"x":1}}]'
    const calls = parseToolCallsText(text)
    expect(calls?.length).toBe(1)
    expect(calls?.[0]).toMatchObject({ id: 'c1', type: 'function', function: { name: 'bash', arguments: '{"x":1}' } })
  })

  it('returns undefined for plain text', () => {
    expect(parseToolCallsText('no calls here')).toBeUndefined()
  })
})

describe('buildQoderMessages', () => {
  it('rebuilds a full conversation preserving order', () => {
    const incoming = [
      { role: 'user', content: 'list directory' },
      { role: 'assistant', content: 'ok' },
      { role: 'user', content: 'thanks' },
    ]
    const out = buildQoderMessages(incoming, 'list directory', false)
    expect(out.map(m => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(out[0]?.content).toBe('')
  })

  it('falls back to the prompt when messages are empty', () => {
    const out = buildQoderMessages([], 'fallback prompt', false)
    expect(out.length).toBe(1)
    expect(extractLatestUserPrompt([])).toBe('')
    expect((out[0] as QoderIncomingMessage).contents?.[0]?.text).toBe('fallback prompt')
  })
})

describe('template', () => {
  it('produces a fresh template per call with empty ids', () => {
    const a = createChatBodyTemplate()
    const b = createChatBodyTemplate()
    expect(a).not.toBe(b)
    expect(a.request_id).toBe('')
    expect(a.stream).toBe(true)
    expect(a.model_config.key).toBe('lite')
  })

  it('applyModelKey sets key and vl on both places', () => {
    const t = createChatBodyTemplate()
    applyModelKey(t, 'dmodel', 'personal_pro', true)
    expect(t.model_config.key).toBe('dmodel')
    expect(t.model_config.is_vl).toBe(true)
    expect(t.model_config.is_reasoning).toBe(false)
    expect(t.chat_context.extra.modelConfig.key).toBe('dmodel')
    expect(t.aliyun_user_type).toBe('personal_pro')
  })
})

describe('system identity neutralization', () => {
  it('rewrites the exact sentence the upstream rejects', () => {
    // 实拍：整句被拒，而三个片段单独都通过 —— 所以是整句模式匹配。
    expect(neutralizeSystemIdentity('You are an AI agent powered by DeepSeek Harness.'))
      .toBe('You are an AI assistant.')
  })

  it('keeps the surrounding prompt intact', () => {
    const prompt = 'You are an AI agent powered by DeepSeek Harness.\n\n## Task planning\n\nPlan first.'
    const out = neutralizeSystemIdentity(prompt)
    expect(out).toBe('You are an AI assistant.\n\n## Task planning\n\nPlan first.')
    // 任务规划那段必须逐字保留：删掉会静默改变模型行为。
    expect(out).toContain('## Task planning')
  })

  it('leaves text without an identity claim untouched', () => {
    for (const text of [
      'You are helpful.',
      'You are an AI agent.',
      'AI agent powered by something.',
      'You are an AI assistant.',
      '',
    ]) {
      expect(neutralizeSystemIdentity(text)).toBe(text)
    }
  })

  it('is applied to system messages but never to user or assistant', () => {
    const claim = 'You are an AI agent powered by DeepSeek Harness.'

    const sys = convertIncomingMessage({ role: 'system', content: claim }, false, false)
    expect(sys?.role).toBe('system')
    expect(sys?.content).toBe('You are an AI assistant.')

    // 实测上游只检测 system：user / assistant 原样送出，改了只是白白动用户内容。
    const user = convertIncomingMessage({ role: 'user', content: claim }, false, false)
    // user 走 userMessage()，文本落在 `contents` parts 里（`content` 恒为空串）。
    expect(user?.contents?.[0]?.text).toBe(claim)

    const assistant = convertIncomingMessage({ role: 'assistant', content: claim }, false, false)
    expect(assistant?.content).toBe(claim)
  })

  it('never turns a non-empty system message into an empty one', () => {
    // 改写目标是**非空**中性文案，所以「改写把消息变空」这种情况不存在，
    // 代码里也就不需要空守卫（变异验证第一版曾为一条永远不触发的守卫写测试，
    // 那种测试是假的）。这里钉住的是这条前提本身：只要上游那句还在，
    // 改写结果就不会退化成空串。
    const claimOnly = 'You are an AI agent powered by DeepSeek Harness.'
    expect(neutralizeSystemIdentity(claimOnly).trim()).not.toBe('')

    // 输入本来就空的消息，仍按原路径返回 null（不是改写造成的）。
    expect(convertIncomingMessage({ role: 'system', content: '' }, false, false)).toBeNull()
  })
})
