import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, fmt, streamChat, type Model } from '../api'
import { useSession } from '../session'
import { useWallet } from '../wallet-ctx'

type Msg = { role: 'user' | 'assistant'; content: string; cost?: number; saved?: number; model?: string; escrowChecked?: boolean; err?: boolean }
const KEY = 'stipend.chat'

function render(text: string): ReactNode {
  const parts = text.split(/```/)
  return parts.map((p, i) => i % 2
    ? <pre key={i} className="code sm">{p.replace(/^[a-z0-9+-]*\n/i, '')}</pre>
    : p.split(/\n{2,}/).map((para, j) => <p key={`${i}-${j}`}>{para.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((t, k) =>
      t.startsWith('`') && t.endsWith('`') ? <code key={k}>{t.slice(1, -1)}</code>
        : t.startsWith('**') && t.endsWith('**') ? <b key={k}>{t.slice(2, -2)}</b> : t)}</p>))
}

export default function Chat() {
  const w = useWallet(); const s = useSession()
  const live = !!(w.address && s.me?.addr === w.address)
  const [models, setModels] = useState<Model[]>([])
  const [model, setModel] = useState(() => localStorage.getItem('stipend.model') || 'auto')
  const [msgs, setMsgs] = useState<Msg[]>(() => { try { return JSON.parse(localStorage.getItem(KEY) || '[]') } catch { return [] } })
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => { api<{ data: Model[] }>('/models').then((r) => setModels(r.data)).catch(() => {}) }, [])
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(msgs.slice(-40))) }, [msgs])
  useEffect(() => { localStorage.setItem('stipend.model', model) }, [model])
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [msgs])
  const cur = models.find((m) => m.id === model)

  async function send() {
    const q = text.trim(); if (!q || busy) return
    const history: Msg[] = [...msgs.filter((m) => !m.err), { role: 'user', content: q }]
    setMsgs([...history, { role: 'assistant', content: '', model: live ? model : s.cfg?.practiceModel }])
    setText(''); setBusy(true)
    abort.current = new AbortController()
    try {
      const body = { model, messages: history.slice(-20).map(({ role, content }) => ({ role, content })) }
      const usage = await streamChat(live ? '/chat' : '/practice/chat', body, (d) => setMsgs((m) => {
        const c = [...m]; c[c.length - 1] = { ...c[c.length - 1], content: c[c.length - 1].content + d }; return c
      }), abort.current.signal)
      setMsgs((m) => {
        const c = [...m]
        c[c.length - 1] = {
          ...c[c.length - 1],
          cost: usage?.cost_usd,
          saved: usage?.saved_usd,
          model: usage?.routed_model || c[c.length - 1].model,
          escrowChecked: usage?.escrow_checked,
        }
        return c
      })
      if (live) s.refresh()
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setMsgs((m) => { const c = [...m]; c[c.length - 1] = { role: 'assistant', content: (e as Error).message, err: true }; return c })
    } finally { setBusy(false) }
  }

  return (
    <div className="chat">
      <div className="chat-bar card">
        {live ? (
          <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model">
            <option value="auto">Auto router (cheapest capable model + savings receipt)</option>
            {models.map((m) => <option key={m.id} value={m.id}>{m.name.split(': ').pop()} · {fmt.usd(m.out_per_m)}/1M out</option>)}
          </select>
        ) : <span className="practice-tag">Free practice on {s.cfg?.practiceModel.split('/').pop() || 'a small model'} · a few cents a day</span>}
        <span className="grow" />
        {live ? <span className="bal">{fmt.usd(s.me?.balanceUsd ?? 0, 4)} left</span>
          : <button className="btn sm" onClick={w.address ? s.signIn : w.connect}>{w.address ? 'Sign in' : 'Connect'} for every model</button>}
        <button className="btn ghost sm" onClick={() => setMsgs([])} disabled={busy || !msgs.length}>New chat</button>
      </div>

      <div className="thread">
        {msgs.length === 0 && (
          <div className="empty-chat">
            <h2 className="serif">Ask anything.</h2>
            <p>{live
              ? (model === 'auto'
                ? 'Auto router picks a fast model for quick prompts and frontier Claude for deep or code prompts, logging your exact savings on every reply.'
                : `Paid from your credits. ${cur ? `${cur.name.split(': ').pop()} costs ${fmt.usd(cur.in_per_m)} in and ${fmt.usd(cur.out_per_m)} out per million tokens.` : ''}`)
              : <>Try it here for free. With a deposit or sponsored credit line, the same chat runs Claude, GPT, Gemini and the rest on your yield. <Link to="/app">Open the vault</Link>.</>}</p>
            <div className="chips">
              {['Explain kHYPE staking in two sentences', 'How do sponsor credit lines protect lenders?', 'What can an AI agent do with a spend mandate?'].map((c) => <button key={c} onClick={() => setText(c)}>{c}</button>)}
            </div>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={'msg-row ' + m.role + (m.err ? ' err' : '')}>
            <div className="bubble">{m.content ? render(m.content) : <span className="dots"><i /><i /><i /></span>}</div>
            {m.role === 'assistant' && m.cost != null && (
              <span className="cost">
                {m.model?.split('/').pop()} · {fmt.usd(m.cost, 5)}
                {m.saved != null && m.saved > 0 ? ` · saved ${fmt.usd(m.saved, 5)}` : ''}
                {m.escrowChecked ? ' · output verified' : ''}
              </span>
            )}
          </div>
        ))}
        <div ref={end} />
      </div>

      <form className="composer card" onSubmit={(e) => { e.preventDefault(); send() }}>
        <textarea value={text} rows={1} placeholder="Message" onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
        {busy ? <button type="button" className="btn" onClick={() => abort.current?.abort()}>Stop</button>
          : <button className="btn" disabled={!text.trim()}>Send</button>}
      </form>
    </div>
  )
}
