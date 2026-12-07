// Brain & Pen — settings drawer tab + "last plan" viewer.

const ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 4.5A3 3 0 0 0 9 20a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/><path d="m14 20 6.5-6.5a1.8 1.8 0 0 0-2.5-2.5L11.5 17.5 11 20z"/><path d="M16.5 12.5l2.5 2.5"/></svg>'

const CSS = `
.bp { padding: 14px; display: flex; flex-direction: column; gap: 14px; color: var(--lumiverse-text); font-size: calc(14px * var(--lumiverse-font-scale, 1)); }
.bp-card { padding: 12px; border-radius: 14px; border: 1px solid var(--lumiverse-border); background: var(--lumiverse-fill-subtle, rgba(255,255,255,.04)); display: flex; flex-direction: column; gap: 10px; }
.bp-card h3 { margin: 0; font-size: .78em; letter-spacing: .14em; text-transform: uppercase; color: var(--lumiverse-text-muted); }
.bp-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.bp-row > span { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.bp-row small, .bp-hint { color: var(--lumiverse-text-muted); font-size: .85em; line-height: 1.4; }
.bp select, .bp input[type=number], .bp textarea {
  width: 100%; padding: 9px 10px; border-radius: 10px; border: 1px solid var(--lumiverse-border);
  background: var(--lumiverse-fill, rgba(0,0,0,.2)); color: var(--lumiverse-text); font: inherit;
}
.bp-row select, .bp-row input[type=number] { width: auto; min-width: 120px; max-width: 58%; }
.bp textarea { min-height: 220px; resize: vertical; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: .85em; line-height: 1.45; }
.bp-switch { position: relative; width: 46px; height: 26px; flex: none; }
.bp-switch input { opacity: 0; width: 0; height: 0; }
.bp-switch i { position: absolute; inset: 0; border-radius: 13px; background: var(--lumiverse-fill-hover, rgba(255,255,255,.15)); transition: .15s; cursor: pointer; }
.bp-switch i::after { content: ''; position: absolute; left: 3px; top: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: .15s; }
.bp-switch input:checked + i { background: var(--lumiverse-primary, #9b5de5); }
.bp-switch input:checked + i::after { transform: translateX(20px); }
.bp-btn { padding: 9px 14px; border-radius: 10px; border: 1px solid var(--lumiverse-border); background: var(--lumiverse-fill-subtle, rgba(255,255,255,.06)); color: var(--lumiverse-text); font: inherit; font-weight: 600; cursor: pointer; }
.bp-btn.primary { background: var(--lumiverse-primary, #9b5de5); border-color: transparent; color: #fff; }
.bp-hero { display: flex; align-items: center; gap: 12px; }
.bp-hero b { font-size: 1.1em; }
.bp-flow { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: .9em; }
.bp-flow span { padding: 4px 10px; border-radius: 999px; background: var(--lumiverse-fill-hover, rgba(255,255,255,.1)); }
.bp-plan { white-space: pre-wrap; line-height: 1.5; font-size: .92em; max-height: 360px; overflow: auto; padding: 10px; border-radius: 10px; background: rgba(0,0,0,.25); }
.bp-meta { display: flex; flex-wrap: wrap; gap: 6px; font-size: .82em; color: var(--lumiverse-text-muted); }
.bp-meta span { padding: 3px 8px; border-radius: 8px; background: rgba(255,255,255,.06); }
.bp-err { color: var(--lumiverse-danger, #ff8080); }
.bp-status { font-size: .85em; color: var(--lumiverse-text-muted); min-height: 1.2em; }
.bp details summary { cursor: pointer; font-weight: 600; }
`

const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

export function setup(ctx) {
  const cleanups = []
  cleanups.push(ctx.dom.addStyle(CSS))

  const tab = ctx.ui.registerDrawerTab({
    id: 'brain-and-pen',
    title: 'Brain & Pen',
    shortName: 'Brain&Pen',
    description: 'Cheap model plans, main model writes',
    keywords: ['planner', 'thinking', 'reasoning', 'deepseek', 'gemini', 'writer', 'cost'],
    iconSvg: ICON,
  })
  cleanups.push(() => { try { tab.destroy() } catch { /* gone */ } })

  const root = document.createElement('div')
  root.className = 'bp'
  root.innerHTML = '<div class="bp-hint">Loading…</div>'
  tab.root.appendChild(root)

  let state = null // { settings, defaults, connections, last }
  let saveTimer = 0

  function field(name) { return root.querySelector(`[data-k="${name}"]`) }

  function collect() {
    const s = { ...state.settings }
    root.querySelectorAll('[data-k]').forEach((el) => {
      const k = el.dataset.k
      if (el.type === 'checkbox') s[k] = el.checked
      else if (el.type === 'number') s[k] = Number(el.value)
      else s[k] = el.value
    })
    return s
  }

  function save(immediate) {
    clearTimeout(saveTimer)
    const run = () => {
      state.settings = collect()
      ctx.sendToBackend({ type: 'bp_save', settings: state.settings })
      setStatus('Saving…')
      renderFlow()
    }
    if (immediate) run(); else saveTimer = setTimeout(run, 600)
  }

  function setStatus(t, isErr) {
    const el = root.querySelector('[data-status]')
    if (el) { el.textContent = t; el.classList.toggle('bp-err', !!isErr) }
  }

  function connLabel(id) {
    const c = state.connections.find((x) => x.id === id)
    return c ? c.name : 'not set'
  }

  function renderFlow() {
    const el = root.querySelector('[data-flow]')
    if (!el) return
    const s = state.settings
    el.innerHTML = `<span>🧠 ${esc(connLabel(s.plannerConnectionId))}</span> → <span>✍️ your active connection</span>${s.writerThinking !== 'leave' ? ` <span>writer thinking: ${esc(s.writerThinking)}</span>` : ''}`
  }

  function renderLast() {
    const el = root.querySelector('[data-last]')
    if (!el) return
    const l = state.last
    if (!l) { el.innerHTML = '<div class="bp-hint">No plan yet. Send a message with Brain &amp; Pen on and the plan shows up here.</div>'; return }
    const u = l.usage || {}
    const inTok = u.prompt_tokens ?? u.input_tokens
    const outTok = u.completion_tokens ?? u.output_tokens
    el.innerHTML = `
      <div class="bp-meta">
        <span>${esc(ago(l.at))}</span><span>${esc(l.generationType || '')}</span><span>${(l.ms / 1000).toFixed(1)}s planning</span>
        ${inTok != null ? `<span>planner in: ${esc(inTok)}</span>` : ''}${outTok != null ? `<span>planner out: ${esc(outTok)}</span>` : ''}
        <span>writer thinking: ${esc(l.writerThinking || '—')}</span>
      </div>
      <div class="bp-meta"><span>🧠 ${esc(l.planner)}</span><span>✍️ ${esc(l.writer)}</span></div>
      ${l.error ? `<div class="bp-err">Planner failed, so the writer went without a plan: ${esc(l.error)}</div>` : `<div class="bp-plan">${esc(l.plan)}</div>`}`
  }

  function render() {
    const s = state.settings
    const conns = state.connections
    const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(label)}</option>`
    root.innerHTML = `
      <div class="bp-card">
        <div class="bp-row">
          <span><b>Brain &amp; Pen</b><small>A cheap model plans the reply, your main model just writes it.</small></span>
          <label class="bp-switch"><input type="checkbox" data-k="enabled" ${s.enabled ? 'checked' : ''}><i></i></label>
        </div>
        <div class="bp-flow" data-flow></div>
        <div class="bp-status" data-status></div>
        <div class="bp-meta" data-activity><span>Last message: nothing yet — send one with this tab open.</span></div>
      </div>

      <div class="bp-card">
        <h3>🧠 Planner (brain)</h3>
        <label class="bp-hint">Planner connection
          <select data-k="plannerConnectionId">
            ${opt('', '— pick a cheap model —', s.plannerConnectionId)}
            ${conns.map((c) => opt(c.id, `${c.name} · ${c.model || c.provider}`, s.plannerConnectionId)).join('')}
          </select>
        </label>
        <div class="bp-row"><span>Planner thinking<small>DeepSeek thinking is cheap and often helps the plan.</small></span>
          <select data-k="plannerThinking">${[['inherit', 'Use connection setting'], ['off', 'Off'], ['low', 'Low'], ['high', 'High']].map(([v, l]) => opt(v, l, s.plannerThinking)).join('')}</select></div>
        <div class="bp-row"><span>What the planner reads<small>"Full" is cheaper than it looks: the planner's prompt cache keeps hitting. "Recent" shifts every turn and misses the cache.</small></span>
          <select data-k="plannerContext">${[['full', 'Full prompt'], ['recent', 'Recent messages only']].map(([v, l]) => opt(v, l, s.plannerContext)).join('')}</select></div>
        <div class="bp-row"><span>Recent message count</span><input type="number" min="4" max="400" data-k="recentMessages" value="${esc(s.recentMessages)}"></div>
        <div class="bp-row"><span>Max plan tokens</span><input type="number" min="200" max="8000" step="100" data-k="plannerMaxTokens" value="${esc(s.plannerMaxTokens)}"></div>
        <div class="bp-row"><span>Planner temperature</span><input type="number" min="0" max="2" step="0.05" data-k="plannerTemperature" value="${esc(s.plannerTemperature)}"></div>
      </div>

      <div class="bp-card">
        <h3>✍️ Writer (pen)</h3>
        <div class="bp-row"><span>Writer thinking<small>Applied to your active connection while a plan is attached. Works for OpenRouter and Google Gemini. Gemini can't go below “minimal”.</small></span>
          <select data-k="writerThinking">${[['leave', 'Leave as is'], ['none', 'None'], ['minimal', 'Minimal'], ['low', 'Low']].map(([v, l]) => opt(v, l, s.writerThinking)).join('')}</select></div>
        <div class="bp-row"><span>Where the plan goes<small>Auto keeps the plan at the very end of the prompt so prompt caching keeps working.</small></span>
          <select data-k="injectAs">${[['auto', 'Auto (cache-safe)'], ['system', 'System note at the end'], ['user_append', 'Appended to last user message']].map(([v, l]) => opt(v, l, s.injectAs)).join('')}</select></div>
        <div class="bp-row"><span>Skip on Continue</span><label class="bp-switch"><input type="checkbox" data-k="skipContinue" ${s.skipContinue ? 'checked' : ''}><i></i></label></div>
        <div class="bp-row"><span>Skip on Impersonate</span><label class="bp-switch"><input type="checkbox" data-k="skipImpersonate" ${s.skipImpersonate ? 'checked' : ''}><i></i></label></div>
      </div>

      <div class="bp-card">
        <h3>Last plan</h3>
        <div data-last></div>
        <button class="bp-btn" data-act="refresh">Refresh</button>
      </div>

      <div class="bp-card">
        <details>
          <summary>Planner prompt</summary>
          <p class="bp-hint">Added after your full prompt as the final instruction to the planner.</p>
          <textarea data-k="plannerPrompt">${esc(s.plannerPrompt)}</textarea>
          <button class="bp-btn" data-act="reset-planner">Reset to default</button>
        </details>
        <details>
          <summary>Note shown to the writer</summary>
          <p class="bp-hint">Goes right above the plan in the writer's prompt.</p>
          <textarea data-k="writerNote" style="min-height:120px">${esc(s.writerNote)}</textarea>
          <button class="bp-btn" data-act="reset-writer">Reset to default</button>
        </details>
      </div>`
    renderFlow()
    renderLast()
  }

  root.addEventListener('change', (e) => {
    if (!state || !e.target.dataset.k) return
    save(true)
  })
  root.addEventListener('input', (e) => {
    if (!state || !e.target.dataset.k) return
    if (e.target.tagName === 'TEXTAREA' || e.target.type === 'number') save(false)
  })
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]')
    if (!b || !state) return
    if (b.dataset.act === 'refresh') ctx.sendToBackend({ type: 'bp_get' })
    if (b.dataset.act === 'reset-planner') { field('plannerPrompt').value = state.defaults.plannerPrompt; save(true) }
    if (b.dataset.act === 'reset-writer') { field('writerNote').value = state.defaults.writerNote; save(true) }
  })

  const unsub = ctx.onBackendMessage((msg) => {
    if (!msg || typeof msg.type !== 'string') return
    if (msg.type === 'bp_state') {
      const focused = document.activeElement && root.contains(document.activeElement)
      state = { settings: msg.settings, defaults: msg.defaults, connections: msg.connections || [], last: msg.last }
      if (focused && root.querySelector('[data-last]')) { renderLast(); return } // don't wipe what the user is typing
      render()
    } else if (msg.type === 'bp_saved') {
      if (state) state.settings = msg.settings
      setStatus('Saved ✓')
      setTimeout(() => setStatus(''), 1500)
    } else if (msg.type === 'bp_last') {
      if (state) { state.last = msg.last; renderLast() }
    } else if (msg.type === 'bp_activity') {
      const el = root.querySelector('[data-activity]')
      if (el) el.innerHTML = `<span>${esc(new Date(msg.at).toLocaleTimeString())}</span><span>${esc(msg.text)}</span>`
    } else if (msg.type === 'bp_error') {
      setStatus(msg.error, true)
    }
  })
  cleanups.push(unsub)

  ctx.sendToBackend({ type: 'bp_get' })

  return () => {
    clearTimeout(saveTimer)
    for (const fn of cleanups.reverse()) { try { fn() } catch { /* ignore */ } }
  }
}
