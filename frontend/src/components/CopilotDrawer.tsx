import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api } from '../api'

type Msg = { role: 'user' | 'assistant'; content: string; actions?: { label: string; to: string }[] }

const STARTERS: Record<string, string[]> = {
  '/models': [
    'Which coding model gives the best value under $2/1M right now?',
    'How much do I save on 10M tokens/mo with 500k $STIPEND?',
  ],
  '/keys': [
    'Suggest a 3-model failover chain for Claude Code.',
    'What 5-minute circuit breaker cap should I set for a coding agent?',
  ],
  '/app': [
    'I spend $100/mo on Claude Code + Cursor. What kHYPE + $STIPEND mix covers it?',
    'How does the 3x day-one advance work with StipendStake?',
  ],
  '/token': [
    'Compare BurnCredit 110% credits vs 90d StipendStake.',
    'How does FloorTreasury redemption raise backing per token?',
  ],
}

export default function CopilotDrawer() {
  const loc = useLocation()
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)

  const starters = STARTERS[loc.pathname] || STARTERS['/models']

  async function ask(q: string) {
    const text = q.trim()
    if (!text || busy) return
    const history = msgs.map((m) => ({ role: m.role, content: m.content }))
    setMsgs((m) => [...m, { role: 'user', content: text }])
    setInput('')
    setBusy(true)
    try {
      const r = await api<{ answer: string; actions?: { label: string; to: string }[] }>('/copilot/ask', {
        method: 'POST',
        body: JSON.stringify({ route: loc.pathname, question: text, history }),
      })
      setMsgs((m) => [...m, { role: 'assistant', content: r.answer, actions: r.actions }])
    } catch (e: unknown) {
      setMsgs((m) => [...m, { role: 'assistant', content: (e as Error).message || 'Copilot request failed.' }])
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className="copilot-fab"
        onClick={() => setOpen((v) => !v)}
        aria-label="Open Stipend Copilot"
      >
        {open ? 'Close Copilot' : 'Copilot'}
      </button>

      {open && (
        <aside className="copilot-drawer glass" aria-label="Stipend Copilot">
          <div className="row between copilot-head">
            <div>
              <b>Stipend Copilot</b>
              <div className="muted tiny">Context: {loc.pathname}</div>
            </div>
            <button type="button" className="btn ghost sm" onClick={() => setOpen(false)}>Close</button>
          </div>

          <div className="copilot-body">
            {msgs.length === 0 ? (
              <div className="form-col gap-8">
                <p className="muted tiny">Ask about live model prices, failover chains, or sizing your kHYPE + $STIPEND stack.</p>
                {starters.map((st) => (
                  <button key={st} type="button" className="starter-btn" onClick={() => ask(st)}>{st}</button>
                ))}
              </div>
            ) : (
              msgs.map((m, i) => (
                <div key={i} className={'cop-msg ' + m.role}>
                  <div className="cop-bubble">{m.content}</div>
                  {m.actions && m.actions.length > 0 && (
                    <div className="row gap-6 wrap mt-6">
                      {m.actions.map((a) => (
                        <Link key={a.label} to={a.to} className="btn ghost sm" onClick={() => setOpen(false)}>{a.label}</Link>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
            {busy && <div className="muted tiny">Thinking with live context...</div>}
          </div>

          <form
            className="copilot-foot"
            onSubmit={(e) => { e.preventDefault(); ask(input) }}
          >
            <input
              className="in sm flex-1"
              placeholder="Ask Copilot..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            <button className="btn sm" type="submit" disabled={busy || !input.trim()}>Send</button>
          </form>
        </aside>
      )}
    </>
  )
}
