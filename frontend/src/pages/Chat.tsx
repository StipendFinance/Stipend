import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, fmt, streamChat, type Community, type Model } from '../api'
import { useDrops } from '../drops'
import { useSession } from '../session'
import { useWallet } from '../wallet-ctx'

type ReplyMeta = {
  content: string; model?: string; cost?: number; saved?: number; cacheSaved?: number
  escrowChecked?: boolean; markup?: number; freeStipend?: boolean; ms?: number; err?: boolean
  zdr?: boolean; webSearch?: boolean
}
type Attachment = { name: string; kind: 'image' | 'text'; data: string }
type Msg = {
  role: 'user' | 'assistant'; content: string; cost?: number; saved?: number; cacheSaved?: number
  model?: string; escrowChecked?: boolean; markup?: number; freeStipend?: boolean; ms?: number
  err?: boolean; zdr?: boolean; webSearch?: boolean; attachName?: string; compare?: ReplyMeta[]
}
type Thread = { id: string; title: string; updatedAt: number; msgs: Msg[] }

const THREADS_KEY = 'stipend.threads.v2'

function CodeBlock({ code, lang, onPreview }: { code: string; lang: string; onPreview?: (html: string) => void }) {
  const [ok, setOk] = useState(false)
  const canPreview = onPreview && (lang === 'html' || lang === 'svg' || code.trim().startsWith('<svg') || code.trim().startsWith('<!doctype') || code.trim().startsWith('<html'))
  return (
    <div className="code-wrap">
      <div className="code-actions">
        {canPreview && (
          <button type="button" className="code-copy" onClick={() => onPreview(lang === 'svg' || code.trim().startsWith('<svg') ? `<!doctype html><html><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#0b1224">${code}</body></html>` : code)}>
            Live Preview
          </button>
        )}
        <button type="button" className="code-copy" onClick={() => { navigator.clipboard?.writeText(code); setOk(true); setTimeout(() => setOk(false), 1200) }}>{ok ? 'Copied' : 'Copy'}</button>
      </div>
      <pre className="code sm">{code}</pre>
    </div>
  )
}

function render(text: string, onPreview?: (html: string) => void): ReactNode {
  const parts = text.split(/```/)
  return parts.map((p, i) => {
    if (i % 2) {
      const m = p.match(/^([a-z0-9+-]*)\n/i)
      const lang = (m?.[1] || '').toLowerCase()
      return <CodeBlock key={i} lang={lang} code={p.replace(/^[a-z0-9+-]*\n/i, '')} onPreview={onPreview} />
    }
    return p.split(/\n{2,}/).map((para, j) => {
      const lines = para.trim().split('\n')
      if (lines.length >= 2 && lines[0].includes('|') && /^\s*\|?[\s:-]+\|/.test(lines[1])) {
        const parseRow = (l: string) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
        const head = parseRow(lines[0])
        const body = lines.slice(2).map(parseRow)
        return (
          <div key={`${i}-${j}`} className="md-table-wrap">
            <table className="md-table">
              <thead><tr>{head.map((h, k) => <th key={k}>{h}</th>)}</tr></thead>
              <tbody>{body.map((r, ri) => <tr key={ri}>{r.map((c, ci) => <td key={ci}>{c}</td>)}</tr>)}</tbody>
            </table>
          </div>
        )
      }
      return (
        <p key={`${i}-${j}`}>{para.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((t, k) =>
          t.startsWith('`') && t.endsWith('`') ? <code key={k}>{t.slice(1, -1)}</code>
            : t.startsWith('**') && t.endsWith('**') ? <b key={k}>{t.slice(2, -2)}</b> : t)}</p>
      )
    })
  })
}

function CommunityCredits({ live, onClaim }: { live: boolean; onClaim: () => void }) {
  const [c, setC] = useState<Community | null>(null)
  const [busy, setBusy] = useState(0)
  const [note, setNote] = useState('')
  const load = () => api<Community>('/community').then(setC).catch(() => {})
  useEffect(() => { load() }, [live])
  if (!c || !c.pools.length) return null
  async function claim(id: number) {
    setBusy(id); setNote('')
    try { const r = await api<{ usd: number }>(`/community/${id}/claim`, { method: 'POST' }); setNote(`${fmt.usd(r.usd)} added to your credits.`); onClaim(); load() }
    catch (e) { setNote((e as Error).message) } finally { setBusy(0) }
  }
  return (
    <div className="community card">
      {c.pools.map((p) => (
        <div className="cp" key={p.id}>
          <span><b>Free AI for ${p.symbol.toUpperCase()} holders</b> · {fmt.usd(p.dailyUsd)} a day, funded by {p.name}</span>
          {!live ? <span className="fine" style={{ margin: 0 }}>Sign in with a wallet holding {fmt.num(p.minBalance)}+</span>
            : p.claimedToday ? <span className="fine" style={{ margin: 0 }}>Claimed today</span>
              : p.eligible ? <button className="btn sm" disabled={!!busy} onClick={() => claim(p.id)}>{busy === p.id ? 'Claiming…' : "Claim today's"}</button>
                : <span className="fine" style={{ margin: 0 }}>Hold {fmt.num(p.minBalance)}+ ${p.symbol.toUpperCase()} to claim</span>}
        </div>
      ))}
      {note && <p className="msg ok" style={{ margin: 0 }}>{note}</p>}
    </div>
  )
}

function loadThreads(): Thread[] {
  try {
    const raw = localStorage.getItem(THREADS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.length) return parsed
    }
    const legacy = localStorage.getItem('stipend.chat')
    if (legacy) {
      const msgs = JSON.parse(legacy)
      if (Array.isArray(msgs) && msgs.length) return [{ id: 't1', title: msgs[0]?.content?.slice(0, 36) || 'Chat', updatedAt: Date.now(), msgs }]
    }
  } catch { /* ignore */ }
  return [{ id: 't-' + Date.now(), title: 'New thread', updatedAt: Date.now(), msgs: [] }]
}

export default function Chat() {
  const w = useWallet(); const s = useSession()
  const live = !!(w.address && s.me?.addr === w.address)
  const drops = useDrops()
  const [searchParams] = useSearchParams()
  const [models, setModels] = useState<Model[]>([])
  const [model, setModel] = useState(() => searchParams.get('model') || localStorage.getItem('stipend.model') || 'auto')
  const [compare, setCompare] = useState(false)
  const [modelB, setModelB] = useState('openai/gpt-6.2-astra')
  const [webSearch, setWebSearch] = useState(false)
  const [zdr, setZdr] = useState(false)
  const [attach, setAttach] = useState<Attachment | null>(null)
  const [artifactHtml, setArtifactHtml] = useState<string | null>(null)
  const [listening, setListening] = useState(false)
  const [threads, setThreads] = useState<Thread[]>(loadThreads)
  const [activeId, setActiveId] = useState(() => threads[0].id)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const end = useRef<HTMLDivElement>(null)

  const curThread = threads.find((t) => t.id === activeId) ?? threads[0]
  const msgs = curThread.msgs

  useEffect(() => {
    const qm = searchParams.get('model')
    if (qm) setModel(qm)
  }, [searchParams])
  useEffect(() => { api<{ data: Model[] }>('/models').then((r) => setModels(r.data)).catch(() => {}) }, [])
  useEffect(() => { localStorage.setItem(THREADS_KEY, JSON.stringify(threads.slice(0, 25))) }, [threads])
  useEffect(() => { localStorage.setItem('stipend.model', model) }, [model])
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [msgs.length])

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    if (!f) return
    const reader = new FileReader()
    if (f.type.startsWith('image/')) {
      reader.onload = () => setAttach({ name: f.name, kind: 'image', data: String(reader.result || '') })
      reader.readAsDataURL(f)
    } else {
      reader.onload = () => setAttach({ name: f.name, kind: 'text', data: String(reader.result || '').slice(0, 16000) })
      reader.readAsText(f)
    }
    e.target.value = ''
  }

  function startMic() {
    const SR = (window as unknown as { SpeechRecognition?: new () => { lang: string; onresult: (e: { results: { [k: number]: { [k: number]: { transcript: string } } } }) => void; onend: () => void; start: () => void }; webkitSpeechRecognition?: new () => { lang: string; onresult: (e: { results: { [k: number]: { [k: number]: { transcript: string } } } }) => void; onend: () => void; start: () => void } }).SpeechRecognition
      || (window as unknown as { webkitSpeechRecognition?: new () => { lang: string; onresult: (e: { results: { [k: number]: { [k: number]: { transcript: string } } } }) => void; onend: () => void; start: () => void } }).webkitSpeechRecognition
    if (!SR) return
    const rec = new SR()
    rec.lang = 'en-US'
    setListening(true)
    rec.onresult = (ev) => {
      const tr = ev.results?.[0]?.[0]?.transcript || ''
      if (tr) setText((t) => (t ? t + ' ' : '') + tr)
    }
    rec.onend = () => setListening(false)
    rec.start()
  }

  function speakText(txt: string) {
    if (!('speechSynthesis' in window)) return
    window.speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(txt.replace(/```[\s\S]*?```/g, ' code block ').slice(0, 1200))
    window.speechSynthesis.speak(u)
  }

  function updateMsgs(fn: (prev: Msg[]) => Msg[]) {
    setThreads((ts) => ts.map((t) => {
      if (t.id !== curThread.id) return t
      const next = fn(t.msgs)
      const firstUser = next.find((m) => m.role === 'user')?.content
      return { ...t, msgs: next.slice(-50), title: firstUser ? firstUser.slice(0, 38) : t.title, updatedAt: Date.now() }
    }))
  }

  function newThread() {
    const id = 't-' + Date.now()
    setThreads((ts) => [{ id, title: 'New thread', updatedAt: Date.now(), msgs: [] }, ...ts])
    setActiveId(id)
    setSidebarOpen(false)
  }

  function delThread(id: string) {
    setThreads((ts) => {
      const rest = ts.filter((t) => t.id !== id)
      if (!rest.length) {
        const fresh = { id: 't-' + Date.now(), title: 'New thread', updatedAt: Date.now(), msgs: [] }
        setActiveId(fresh.id)
        return [fresh]
      }
      if (activeId === id) setActiveId(rest[0].id)
      return rest
    })
  }

  const cur = models.find((m) => m.id === model)
  const tier = s.me?.tier
  const freeLeft = tier && tier.freeDailyUsd > 0 ? Math.max(0, tier.freeDailyUsd - (s.me?.freeUsedTodayUsd ?? 0)) : 0

  async function send() {
    const q = text.trim(); if ((!q && !attach) || busy) return
    const curAttach = attach
    const displayQ = q || (curAttach ? `Analyze attached file: ${curAttach.name}` : '')
    const history: Msg[] = [...msgs.filter((m) => !m.err), { role: 'user', content: displayQ, attachName: curAttach?.name }]
    const cleanHistory: { role: string; content: unknown }[] = history.slice(-20).map(({ role, content }) => ({ role, content }))
    if (curAttach) {
      const lastIdx = cleanHistory.length - 1
      if (curAttach.kind === 'image') {
        cleanHistory[lastIdx] = {
          role: 'user',
          content: [
            { type: 'text', text: displayQ },
            { type: 'image_url', image_url: { url: curAttach.data } },
          ],
        }
      } else {
        cleanHistory[lastIdx] = {
          role: 'user',
          content: `${displayQ}\n\n--- Attached file (${curAttach.name}) ---\n${curAttach.data}`,
        }
      }
    }
    setText(''); setAttach(null); setBusy(true)
    abort.current = new AbortController()

    if (live && compare) {
      const mA = model === 'auto' ? 'anthropic/claude-sonnet-5.5' : model
      const mB = modelB === mA ? 'google/gemini-4-neon' : modelB
      updateMsgs(() => [...history, { role: 'assistant', content: '', compare: [{ content: '', model: mA }, { content: '', model: mB }] }])
      const runOne = async (idx: number, mid: string) => {
        const t0 = performance.now()
        try {
          const u = await streamChat('/chat', { model: mid, messages: cleanHistory, web_search: webSearch, zdr }, (d) => {
            updateMsgs((prev) => {
              const c = [...prev]; const last = { ...c[c.length - 1] }; const cmp = [...(last.compare || [])]
              cmp[idx] = { ...cmp[idx], content: (cmp[idx]?.content || '') + d }
              last.compare = cmp; c[c.length - 1] = last; return c
            })
          }, abort.current?.signal)
          const ms = Math.round(performance.now() - t0)
          updateMsgs((prev) => {
            const c = [...prev]; const last = { ...c[c.length - 1] }; const cmp = [...(last.compare || [])]
            cmp[idx] = {
              ...cmp[idx], cost: u?.cost_usd, saved: u?.saved_usd, cacheSaved: u?.cache_saved_usd,
              model: u?.routed_model || mid, escrowChecked: u?.escrow_checked, markup: u?.markup_bps,
              freeStipend: u?.free_stipend, zdr: u?.zdr_verified, webSearch: u?.web_search, ms,
            }
            last.compare = cmp; last.content = cmp[0]?.content || ''; c[c.length - 1] = last; return c
          })
        } catch (e) {
          if ((e as Error).name !== 'AbortError') {
            updateMsgs((prev) => {
              const c = [...prev]; const last = { ...c[c.length - 1] }; const cmp = [...(last.compare || [])]
              cmp[idx] = { ...cmp[idx], content: (e as Error).message, err: true }
              last.compare = cmp; c[c.length - 1] = last; return c
            })
          }
        }
      }
      await Promise.all([runOne(0, mA), runOne(1, mB)])
      s.refresh(); setBusy(false)
      return
    }

    updateMsgs(() => [...history, { role: 'assistant', content: '', model: live ? model : s.cfg?.practiceModel }])
    const t0 = performance.now()
    try {
      const body = { model, messages: cleanHistory, web_search: live ? webSearch : false, zdr: live ? zdr : false }
      const usage = await streamChat(live ? '/chat' : '/practice/chat', body, (d) => updateMsgs((m) => {
        const c = [...m]; c[c.length - 1] = { ...c[c.length - 1], content: c[c.length - 1].content + d }; return c
      }), abort.current.signal)
      const ms = Math.round(performance.now() - t0)
      updateMsgs((m) => {
        const c = [...m]
        c[c.length - 1] = {
          ...c[c.length - 1],
          cost: usage?.cost_usd, saved: usage?.saved_usd, cacheSaved: usage?.cache_saved_usd,
          model: usage?.routed_model || c[c.length - 1].model, escrowChecked: usage?.escrow_checked,
          markup: usage?.markup_bps, freeStipend: usage?.free_stipend, zdr: usage?.zdr_verified,
          webSearch: usage?.web_search, ms,
        }
        return c
      })
      if (live) s.refresh()
    } catch (e) {
      if ((e as Error).name !== 'AbortError') updateMsgs((m) => { const c = [...m]; c[c.length - 1] = { role: 'assistant', content: (e as Error).message, err: true }; return c })
    } finally { setBusy(false) }
  }

  const filteredThreads = threads.filter((t) => t.title.toLowerCase().includes(search.toLowerCase()))

  return (
    <div className="chat-shell">
      <aside className={'chat-side card' + (sidebarOpen ? ' open' : '')}>
        <div className="row" style={{ marginBottom: 10 }}>
          <button className="btn sm grow" onClick={newThread}>+ New thread</button>
        </div>
        <input className="side-search" placeholder="Search threads…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <ul className="thread-list">
          {filteredThreads.map((t) => (
            <li key={t.id} className={t.id === curThread.id ? 'on' : ''}>
              <button type="button" className="tl-go" onClick={() => { setActiveId(t.id); setSidebarOpen(false) }}>{t.title}</button>
              {threads.length > 1 && <button type="button" className="tl-del" onClick={() => delThread(t.id)} aria-label="Delete thread">×</button>}
            </li>
          ))}
        </ul>
      </aside>

      <div className="chat">
        <div className="chat-bar card">
          <button type="button" className="btn ghost sm side-toggle" onClick={() => setSidebarOpen(!sidebarOpen)}>Threads ({threads.length})</button>
          {live ? (
            <>
              <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model A">
                <option value="auto">Auto router (cheapest capable + savings receipt)</option>
                {models.map((m) => <option key={m.id} value={m.id}>{m.name.split(': ').pop()} · {fmt.usd(m.out_per_m)}/1M out</option>)}
              </select>
              <button type="button" className={'btn sm ' + (compare ? '' : 'ghost')} onClick={() => setCompare(!compare)}>
                {compare ? 'Compare: ON' : 'Compare'}
              </button>
              <button type="button" className={'btn sm ' + (webSearch ? '' : 'ghost')} onClick={() => setWebSearch(!webSearch)} title="Live web search with citations">
                {webSearch ? 'Web: ON' : 'Web'}
              </button>
              <button type="button" className={'btn sm ' + (zdr ? 'zdr-on' : 'ghost')} onClick={() => setZdr(!zdr)} title="Zero-Data-Retention private inference (Eclipse mode)">
                {zdr ? 'Private ZDR: ON' : 'Private ZDR'}
              </button>
              {compare && (
                <select value={modelB} onChange={(e) => setModelB(e.target.value)} aria-label="Model B">
                  {models.map((m) => <option key={m.id} value={m.id}>vs {m.name.split(': ').pop()}</option>)}
                </select>
              )}
            </>
          ) : <span className="practice-tag">Zero-wallet sandbox live (3 free prompts/day) · hold 500k $STIPEND for 0% frontier models</span>}
          <span className="grow" />
          {live ? (
            <span className="bal">
              {fmt.usd(s.me?.balanceUsd ?? 0, 4)}
              {freeLeft > 0 ? ` · +${fmt.usd(freeLeft, 2)} free today` : ''}
            </span>
          ) : <button className="btn sm" onClick={w.address ? s.signIn : w.connect}>{w.address ? 'Sign in' : 'Connect'} for every model</button>}
        </div>

        {drops.live(6) && <CommunityCredits live={live} onClaim={s.refresh} />}

        <div className="thread">
          {msgs.length === 0 && (
            <div className="empty-chat">
              <h2 className="serif">Ask anything.</h2>
              <p>{live
                ? (compare
                  ? 'Side-by-side Compare Mode streams two frontier models at once and logs exact latency and cost diff.'
                  : model === 'auto'
                    ? 'Auto router picks a fast model for quick prompts and frontier Claude for code or reasoning, logging exact savings on every reply.'
                    : `Paid from your credits${freeLeft > 0 ? ' (or your daily free $STIPEND holder allowance)' : ''}. ${cur ? `${cur.name.split(': ').pop()} costs ${fmt.usd(cur.in_per_m)} in and ${fmt.usd(cur.out_per_m)} out per 1M tokens.` : ''}`)
                : <>Try it here for free. Deposit kHYPE or hold 500k <Link to="/token">$STIPEND</Link> to unlock 0% wholesale Claude, GPT, and Gemini.</>}</p>
              <div className="chips">
                {['Compare ERC-4626 vs StipendVault principal accounting', 'Write a Python script using Stipend x402 auto-burn', 'Explain how 98.5% FloorTreasury burns raise backing'].map((c) => <button key={c} onClick={() => setText(c)}>{c}</button>)}
              </div>
            </div>
          )}
          {msgs.map((m, i) => (
            <div key={i} className={'msg-row ' + m.role + (m.err ? ' err' : '')}>
              {m.compare ? (
                <div className="compare-grid">
                  {m.compare.map((rm, ci) => (
                    <div key={ci} className={'compare-col' + (rm.err ? ' err' : '')}>
                      <div className="compare-head"><b>{rm.model?.split('/').pop()}</b>{rm.ms ? <span>{(rm.ms / 1000).toFixed(2)}s</span> : null}</div>
                      <div className="bubble">{rm.content ? render(rm.content, setArtifactHtml) : <span className="dots"><i /><i /><i /></span>}</div>
                      {rm.cost != null && (
                        <span className="cost">
                          {rm.freeStipend ? 'free holder stipend' : fmt.usd(rm.cost, 5)}
                          {rm.markup === 0 ? ' · 0% markup' : ''}
                          {rm.zdr ? ' · ZDR private' : ''}
                          {rm.cacheSaved ? ` · cache saved ${fmt.usd(rm.cacheSaved, 5)}` : ''}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  {m.attachName && <span className="pill-tag mb-4">Attached: {m.attachName}</span>}
                  <div className="bubble">{m.content ? render(m.content, setArtifactHtml) : <span className="dots"><i /><i /><i /></span>}</div>
                  {m.role === 'assistant' && m.cost != null && (
                    <span className="cost">
                      {m.model?.split('/').pop()} · {m.freeStipend ? 'free $STIPEND holder stipend' : fmt.usd(m.cost, 5)}
                      {m.ms ? ` · ${(m.ms / 1000).toFixed(2)}s` : ''}
                      {m.zdr ? ' · ZDR private (zero storage)' : ''}
                      {m.webSearch ? ' · web search' : ''}
                      {m.saved != null && m.saved > 0 ? ` · router saved ${fmt.usd(m.saved, 5)}` : ''}
                      {m.cacheSaved != null && m.cacheSaved > 0 ? ` · cache saved ${fmt.usd(m.cacheSaved, 5)}` : ''}
                      {m.escrowChecked ? ' · output verified' : ''}
                      {drops.live(2) && m.markup != null && m.markup < (s.cfg?.markupBps ?? 800) ? ` · holder rate ${m.markup / 100}%` : ''}
                      <button type="button" className="speak-btn" onClick={() => speakText(m.content)}>Listen</button>
                    </span>
                  )}
                </>
              )}
            </div>
          ))}
          <div ref={end} />
        </div>

        {attach && (
          <div className="attach-bar card">
            <span>Attached: <b>{attach.name}</b> ({attach.kind})</span>
            <button type="button" className="btn ghost sm" onClick={() => setAttach(null)}>Remove</button>
          </div>
        )}

        <form className="composer card" onSubmit={(e) => { e.preventDefault(); send() }}>
          <input ref={fileRef} type="file" hidden accept=".png,.jpg,.jpeg,.webp,.txt,.md,.csv,.json,.py,.ts,.tsx,.sol,.js" onChange={onFile} />
          <button type="button" className="btn ghost sm" onClick={() => fileRef.current?.click()} title="Attach image, CSV, or code file">Attach</button>
          <button type="button" className={'btn ghost sm' + (listening ? ' on' : '')} onClick={startMic} title="Voice input">{listening ? 'Listening...' : 'Mic'}</button>
          <textarea value={text} rows={1} placeholder={compare ? 'Compare two models side-by-side...' : (zdr ? 'Private ZDR message (zero storage)...' : 'Message, paste URL, or ask for an HTML/SVG artifact...')} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } }} />
          {busy ? <button type="button" className="btn" onClick={() => abort.current?.abort()}>Stop</button>
            : <button className="btn" disabled={!text.trim() && !attach}>Send</button>}
        </form>
      </div>

      {artifactHtml && (
        <div className="artifact-modal" role="dialog" aria-label="Live artifact preview">
          <div className="artifact-sheet glass">
            <div className="row between pad-12">
              <b>Live Sandboxed Artifact Preview</b>
              <button type="button" className="btn ghost sm" onClick={() => setArtifactHtml(null)}>Close</button>
            </div>
            <iframe className="artifact-frame" sandbox="allow-scripts" srcDoc={artifactHtml} title="Artifact preview" />
          </div>
        </div>
      )}
    </div>
  )
}
