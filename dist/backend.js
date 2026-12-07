// Brain & Pen — backend worker.
// The planner ("brain") reads the fully assembled, preset-built prompt and writes a
// short plan; the plan is slipped into the prompt and the main model ("pen") writes
// the reply with its own thinking turned down.

const SETTINGS_FILE = 'settings.json'

const DEFAULT_PLANNER_PROMPT = `[PLANNING PASS — you are the planner, not the writer]
Do NOT write the reply. A separate writer model will write the next response using your plan. Read everything above (the system/preset rules, character info, lore, persona and the latest messages) and output a compact plan:

1. Situation — where we are, who is present, and what the user just did or said (1–2 lines).
2. Continuity — facts the writer must keep straight: positions, clothing, injuries, items, relationships, secrets, promises, time of day, tracked stats.
3. Beats — 3 to 6 bullet points for the next response, in order, starting with how the character(s) react to the user's last message. Never decide the user's actions, words, thoughts or feelings.
4. Tone & pacing — mood, emotional target, roughly how long, and where to stop so the user has room to act.
5. Avoid — anything that would break the preset's rules, repeat recent phrasing or openings, or contradict the lore.

Plain bullet points only. No prose, no dialogue lines. Keep it under about 250 words.`

const DEFAULT_WRITER_NOTE = `## Reply plan (private planning notes)
Use this plan as the outline for the response you are about to write. Follow its beats and continuity notes, but write naturally in your own voice and follow the preset's style and rules. Never mention, quote or reveal the plan.`

const DEFAULTS = {
  enabled: false,
  plannerConnectionId: '',
  plannerThinking: 'inherit', // inherit | off | low | high
  plannerMaxTokens: 1200,
  plannerTemperature: 0.5,
  plannerContext: 'full', // full | recent
  recentMessages: 30,
  writerThinking: 'minimal', // leave | none | minimal | low
  injectAs: 'auto', // auto | system | user_append
  skipContinue: true,
  skipImpersonate: true,
  plannerPrompt: DEFAULT_PLANNER_PROMPT,
  writerNote: DEFAULT_WRITER_NOTE,
}

const settingsCache = new Map() // userId -> settings
const lastRuns = new Map() // userId -> last run info
const connCache = new Map() // connectionId -> { provider, model, name, at }

async function getSettings(userId) {
  const key = userId || '_'
  if (settingsCache.has(key)) return settingsCache.get(key)
  let stored = {}
  try {
    stored = await spindle.userStorage.getJson(SETTINGS_FILE, { fallback: {}, userId })
  } catch {
    try { stored = await spindle.storage.getJson(SETTINGS_FILE, { fallback: {} }) } catch { stored = {} }
  }
  const merged = { ...DEFAULTS, ...(stored || {}) }
  settingsCache.set(key, merged)
  return merged
}

async function saveSettings(userId, patch) {
  const current = await getSettings(userId)
  const next = { ...current }
  for (const k of Object.keys(DEFAULTS)) if (patch && k in patch) next[k] = patch[k]
  next.plannerMaxTokens = clampInt(next.plannerMaxTokens, 200, 8000, DEFAULTS.plannerMaxTokens)
  next.recentMessages = clampInt(next.recentMessages, 4, 400, DEFAULTS.recentMessages)
  next.plannerTemperature = clampNum(next.plannerTemperature, 0, 2, DEFAULTS.plannerTemperature)
  if (!String(next.plannerPrompt || '').trim()) next.plannerPrompt = DEFAULT_PLANNER_PROMPT
  if (!String(next.writerNote || '').trim()) next.writerNote = DEFAULT_WRITER_NOTE
  // Drop every cached copy so the interceptor (whose context may carry a
  // different or missing userId) re-reads the saved file next time.
  settingsCache.clear()
  settingsCache.set(userId || '_', next)
  try {
    await spindle.userStorage.setJson(SETTINGS_FILE, next, { indent: 2, userId })
  } catch {
    await spindle.storage.setJson(SETTINGS_FILE, next, { indent: 2 })
  }
  return next
}

function clampInt(v, lo, hi, d) { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d }
function clampNum(v, lo, hi, d) { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d }

async function getConnection(id, userId) {
  if (!id) return null
  const hit = connCache.get(id)
  if (hit && Date.now() - hit.at < 60000) return hit
  try {
    const c = await spindle.connections.get(id, userId)
    if (!c) return null
    const v = { id: c.id, provider: c.provider, model: c.model, name: c.name, at: Date.now() }
    connCache.set(id, v)
    return v
  } catch {
    return null
  }
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((p) => (p && p.type === 'text' ? p.text : p && p.type === 'tool_result' ? p.content : '')).filter(Boolean).join('\n')
}

function stripThinking(s) {
  return String(s || '')
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
    .replace(/^[\s\S]*?<\/think(?:ing)?>/i, '') // unterminated opening tag cut off upstream
    .trim()
}

function buildPlannerMessages(messages, settings) {
  // Drop a trailing assistant prefill: the planner must not continue it.
  let msgs = messages.slice()
  while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop()

  if (settings.plannerContext === 'recent') {
    const keep = settings.recentMessages
    const historyIdx = []
    msgs.forEach((m, i) => { if (m.__isChatHistory) historyIdx.push(i) })
    if (historyIdx.length > keep) {
      const drop = new Set(historyIdx.slice(0, historyIdx.length - keep))
      msgs = msgs.filter((_, i) => !drop.has(i))
    }
  }

  const out = []
  for (const m of msgs) {
    const text = textOf(m.content)
    if (!text.trim()) continue
    out.push({ role: m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user', content: text })
  }
  out.push({ role: 'user', content: settings.plannerPrompt })
  return out
}

function plannerReasoning(mode) {
  if (mode === 'off') return { source: 'off' }
  if (mode === 'low' || mode === 'high') return { source: 'custom', apiReasoning: true, effort: mode }
  return undefined // inherit the planner connection's own reasoning binding
}

function writerParameters(mode, provider) {
  if (!mode || mode === 'leave' || !provider) return undefined
  if (provider === 'openrouter') return { reasoning: { effort: mode } }
  if (provider === 'google' || provider === 'google_vertex') {
    // Gemini thinkingLevel has no "none"; minimal is the floor.
    return { thinkingConfig: { thinkingLevel: mode === 'none' ? 'minimal' : mode } }
  }
  if (provider === 'nanogpt') return { reasoning: { effort: mode === 'none' ? 'none' : mode } }
  return undefined
}

function injectPlan(messages, planMessage, injectAs) {
  const out = messages.slice()
  // Insert before any trailing assistant prefill so the prefill stays last.
  let at = out.length
  while (at > 0 && out[at - 1].role === 'assistant') at--

  if (injectAs === 'user_append') {
    for (let i = at - 1; i >= 0; i--) {
      if (out[i].role === 'user') {
        const base = out[i]
        const extra = `\n\n${planMessage.content}`
        out[i] = {
          ...base,
          content: typeof base.content === 'string'
            ? base.content + extra
            : [...(Array.isArray(base.content) ? base.content : []), { type: 'text', text: extra }],
        }
        return { messages: out, index: i }
      }
    }
  }
  out.splice(at, 0, planMessage)
  return { messages: out, index: at }
}

function activity(userId, text) {
  spindle.log.info(`[Brain & Pen] ${text}`)
  try { spindle.sendToFrontend({ type: 'bp_activity', text, at: Date.now() }, userId) } catch { /* no frontend */ }
}

function report(userId, run) {
  lastRuns.set(userId || '_', run)
  try { spindle.sendToFrontend({ type: 'bp_last', last: run }, userId) } catch { /* no frontend open */ }
}

spindle.registerInterceptor(async (messages, context) => {
  const ctx = context || {}
  const userId = ctx.userId
  const settings = await getSettings(userId)

  if (ctx.isDryRun || ctx.dryRun) return messages
  // The active (writer) connection comes from the main dispatch descriptor.
  const dispatch = (ctx.mainDispatch && ctx.mainDispatch.descriptor) || null
  const writerId = ctx.connectionId || (dispatch && dispatch.connectionId) || ''
  const type = ctx.generationType || 'normal'
  if (type === 'quiet') return messages
  if (!settings.enabled) { activity(userId, 'Skipped: Brain & Pen is switched off.'); return messages }
  if (!settings.plannerConnectionId) { activity(userId, 'Skipped: no planner connection picked.'); return messages }
  if (type === 'continue' && settings.skipContinue) { activity(userId, 'Skipped: Continue (turn off "Skip on Continue" to plan these).'); return messages }
  if (type === 'impersonate' && settings.skipImpersonate) { activity(userId, 'Skipped: Impersonate.'); return messages }
  if (writerId && writerId === settings.plannerConnectionId) { activity(userId, 'Skipped: your active connection IS the planner. Switch your chat to Gemini.'); return messages }
  activity(userId, `Planning (${type})…`)

  const started = Date.now()
  const planner = await getConnection(settings.plannerConnectionId, userId)
  const writer = dispatch && dispatch.provider
    ? { id: dispatch.connectionId, provider: dispatch.provider, model: dispatch.model, name: dispatch.connectionName }
    : await getConnection(writerId, userId)
  const base = {
    at: started,
    chatId: ctx.chatId,
    generationType: type,
    planner: planner ? `${planner.name} · ${planner.model}` : settings.plannerConnectionId,
    writer: writer ? `${writer.name} · ${writer.model}` : (writerId || 'active connection'),
  }

  let plan = ''
  let usage = null
  try {
    if (ctx.signal && ctx.signal.aborted) return messages
    // generate.raw takes the provider and key from connection_id but the model
    // only from `model`, so pass the planner connection's model explicitly.
    if (!planner) throw new Error('Could not load the planner connection. Pick it again in the Brain & Pen tab.')
    if (!planner.model) throw new Error(`The planner connection "${planner.name}" has no model set.`)
    const result = await spindle.generate.raw({
      messages: buildPlannerMessages(messages, settings),
      connection_id: settings.plannerConnectionId,
      model: planner.model,
      parameters: { max_tokens: settings.plannerMaxTokens, temperature: settings.plannerTemperature },
      reasoning: plannerReasoning(settings.plannerThinking),
      signal: ctx.signal,
      userId, // required when the extension is installed operator-scoped
    })
    plan = stripThinking(result && result.content)
    usage = (result && result.usage) || null
    if (!plan) throw new Error(`Planner returned an empty plan${result && result.finish_reason ? ` (finish: ${result.finish_reason})` : ''}`)
  } catch (err) {
    const aborted = err && (err.name === 'AbortError' || /abort/i.test(String(err.message)))
    if (!aborted) {
      spindle.log.warn(`Planner failed, writing without a plan: ${err && err.message}`)
      activity(userId, `Planner failed: ${(err && err.message) || err}`)
      report(userId, { ...base, ms: Date.now() - started, error: String((err && err.message) || err) })
    }
    return messages
  }

  const planMessage = { role: 'system', content: `${settings.writerNote}\n\n${plan}` }
  // "auto": direct Google keeps a late system note in place (as user-role content),
  // but other routes (e.g. OpenRouter) may hoist system notes to the top of the
  // prompt, which would break prompt caching every turn. Appending to the last
  // user message keeps the plan at the tail everywhere.
  let mode = settings.injectAs
  if (mode === 'auto') mode = writer && (writer.provider === 'google' || writer.provider === 'google_vertex') ? 'system' : 'user_append'
  const injected = injectPlan(messages, planMessage, mode)
  const params = writerParameters(settings.writerThinking, writer && writer.provider)

  activity(userId, `Planned in ${((Date.now() - started) / 1000).toFixed(1)}s, handed to the writer.`)
  report(userId, {
    ...base,
    ms: Date.now() - started,
    plan,
    usage,
    writerThinking: params ? settings.writerThinking : 'unchanged',
    writerProvider: writer && writer.provider,
  })

  const out = { messages: injected.messages, breakdown: [{ messageIndex: injected.index, name: 'Brain & Pen plan' }] }
  if (params) out.parameters = params
  return out
}, 900) // run late so the planner sees what other interceptors added

spindle.onFrontendMessage(async (payload, userId) => {
  if (!payload || typeof payload.type !== 'string' || !payload.type.startsWith('bp_')) return
  const send = (data) => spindle.sendToFrontend(data, userId)
  try {
    if (payload.type === 'bp_get') {
      const [settings, connections] = await Promise.all([
        getSettings(userId),
        spindle.connections.list(userId).catch(() => []),
      ])
      send({
        type: 'bp_state',
        settings,
        defaults: { plannerPrompt: DEFAULT_PLANNER_PROMPT, writerNote: DEFAULT_WRITER_NOTE },
        connections: (connections || []).map((c) => ({ id: c.id, name: c.name, provider: c.provider, model: c.model, is_default: !!c.is_default })),
        last: lastRuns.get(userId || '_') || null,
      })
    } else if (payload.type === 'bp_save') {
      const settings = await saveSettings(userId, payload.settings || {})
      send({ type: 'bp_saved', settings })
    }
  } catch (err) {
    send({ type: 'bp_error', error: String((err && err.message) || err) })
  }
})

spindle.log.info('Brain & Pen ready')
