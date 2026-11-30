import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, fmt } from '../api'

type ModelRow = {
  id: string; name: string; lab: string; contextLen: number
  promptPerM: number; completionPerM: number; blendedPerM: number
  modality: string; latencyMs: number | null; zdr: boolean
  change24hPct: number | null; sparkline: number[]
  cost1kPrompts: { base8: number; holder4: number; wholesale0: number }
}

type HistoryResp = {
  id: string; name: string; lab: string; contextLen: number; modality: string; zdr: boolean
  low: number; high: number; observations: number
  points: { at: string; promptPerM: number; completionPerM: number; blendedPerM: number; latencyMs: number | null }[]
  peers: { id: string; name: string; lab: string; promptPerM: number; completionPerM: number; blendedPerM: number; contextLen: number; latencyMs: number | null }[]
}

type MoversResp = {
  updatedAt: string | null; baselineAt: string | null
  movers: { id: string; name: string; lab: string; baselinePerM: number; latestPerM: number; changePct: number; baselineAt: string | null; latestAt: string | null }[]
  cheapestLongContext: { id: string; name: string; lab: string; contextLen: number; promptPerM: number; completionPerM: number }[]
}

type AlertsResp = {
  maxRules: number; webhooksAllowed: boolean
  rules: { id: number; kind: string; target: string; op: string; threshold: number; webhookUrl: string | null; active: boolean; lastFired: string | null; created: string }[]
  inbox: { id: number; ruleId: number | null; title: string; detail: string; metricVal: number | null; read: boolean; at: string }[]
}

function getClientId() {
  let cid = localStorage.getItem('stipend.cid')
  if (!cid) {
    cid = Math.random().toString(36).slice(2) + Date.now().toString(36)
    localStorage.setItem('stipend.cid', cid)
  }
  return cid
}

function MiniSpark({ pts }: { pts: number[] }) {
  if (!pts.length) return <span className="muted">...</span>
  const lo = Math.min(...pts), hi = Math.max(...pts)
  const span = hi - lo || 1
  const d = pts.length === 1
    ? 'M2,12 L62,12'
    : pts.map((v, i) => `${i ? 'L' : 'M'}${2 + (i / (pts.length - 1)) * 60},${20 - ((v - lo) / span) * 16}`).join(' ')
  return (
    <svg viewBox="0 0 64 24" width="64" height="24" className="spark-svg" aria-hidden>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export default function Models() {
  const [params, setParams] = useSearchParams()
  const [catalog, setCatalog] = useState<{ updatedAt: string | null; count: number; labs: string[]; models: ModelRow[] } | null>(null)
  const [movers, setMovers] = useState<MoversResp | null>(null)
  const [selectedId, setSelectedId] = useState<string>('')
  const [history, setHistory] = useState<HistoryResp | null>(null)
  const [chartView, setChartView] = useState<'history' | 'peers'>('history')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [lab, setLab] = useState('All')
  const [modality, setModality] = useState('All')
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<'market' | 'movers' | 'alerts'>(() => (params.get('alerts') ? 'alerts' : 'market'))

  // Background alerts state
  const [alerts, setAlerts] = useState<AlertsResp | null>(null)
  const [aKind, setAKind] = useState('model_price')
  const [aTarget, setATarget] = useState('anthropic/claude-sonnet-5.5')
  const [aOp, setAOp] = useState<'lte' | 'gte'>('lte')
  const [aThreshold, setAThreshold] = useState('4.0')
  const [aWebhook, setAWebhook] = useState('')
  const [aMsg, setAMsg] = useState('')

  const cid = useMemo(getClientId, [])

  const loadAlerts = () =>
    fetch(`/api/alerts/rules?cid=${encodeURIComponent(cid)}`, { credentials: 'include', headers: { 'X-Client-Id': cid } })
      .then((r) => r.json())
      .then(setAlerts)
      .catch(() => {})

  useEffect(() => {
    api<{ updatedAt: string | null; count: number; labs: string[]; models: ModelRow[] }>('/models/catalog').then((d) => {
      setCatalog(d)
      if (!selectedId && d.models.length) {
        const pref = d.models.find((m) => m.id.includes('claude')) || d.models[0]
        setSelectedId(pref.id)
        setATarget(pref.id)
      }
    }).catch(() => {})
    api<MoversResp>('/models/movers').then(setMovers).catch(() => {})
    loadAlerts()
  }, [])

  useEffect(() => {
    if (params.get('alerts')) setTab('alerts')
  }, [params])

  useEffect(() => {
    if (!selectedId) return
    setHoverIdx(null)
    api<HistoryResp>(`/models/history/${encodeURIComponent(selectedId)}`).then(setHistory).catch(() => {})
  }, [selectedId])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (catalog?.models ?? []).filter((m) => {
      if (lab !== 'All' && m.lab !== lab) return false
      if (modality !== 'All' && m.modality !== modality) return false
      if (q && !`${m.id} ${m.name} ${m.lab}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [catalog, lab, modality, query])

  const selected = useMemo(
    () => (catalog?.models ?? []).find((m) => m.id === selectedId) || filtered[0] || null,
    [catalog, selectedId, filtered],
  )

  const unread = (alerts?.inbox ?? []).filter((i) => !i.read).length

  async function saveRule() {
    setAMsg('')
    const r = await fetch('/api/alerts/rules', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': cid },
      body: JSON.stringify({ kind: aKind, target: aTarget, op: aOp, threshold: Number(aThreshold), webhookUrl: aWebhook || undefined }),
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) {
      setAMsg(j.detail || 'Could not save rule.')
      return
    }
    setAMsg('Background alert saved. Server keeps checking while your tab is closed.')
    loadAlerts()
  }

  async function delRule(id: number) {
    await fetch(`/api/alerts/rules/${id}?cid=${encodeURIComponent(cid)}`, { method: 'DELETE', credentials: 'include', headers: { 'X-Client-Id': cid } })
    loadAlerts()
  }

  async function testRule(id: number) {
    await fetch(`/api/alerts/rules/${id}/test?cid=${encodeURIComponent(cid)}`, { method: 'POST', credentials: 'include', headers: { 'X-Client-Id': cid } })
    loadAlerts()
  }

  async function markRead() {
    await fetch(`/api/alerts/inbox/read?cid=${encodeURIComponent(cid)}`, { method: 'POST', credentials: 'include', headers: { 'X-Client-Id': cid } })
    loadAlerts()
  }

  const pts = history?.points ?? []
  const lo = history?.low ?? 0
  const hi = history?.high ?? 1
  const pad = Math.max((hi - lo) * 0.2, hi * 0.05, 0.01)
  const floorY = Math.max(0, lo - pad)
  const ceilY = hi + pad
  const px = (i: number) => 16 + (pts.length > 1 ? (i / (pts.length - 1)) * 540 : 270)
  const py = (v: number) => 176 - ((v - floorY) / (ceilY - floorY || 1)) * 148
  const pathD = pts.map((p, i) => `${i ? 'L' : 'M'}${px(i)},${py(p.blendedPerM)}`).join(' ')
  const activePt = hoverIdx != null && pts[hoverIdx] ? pts[hoverIdx] : pts[pts.length - 1]
  const activeIdx = hoverIdx != null && pts[hoverIdx] ? hoverIdx : Math.max(0, pts.length - 1)

  return (
    <div className="wrap narrow-wide">
      <div className="glass panel-hero">
        <div className="row between wrap gap-12">
          <div>
            <span className="pill-tag">LIVE AI MODEL MARKET · 15-MIN INDEX</span>
            <h1 className="h1-tight">Model pricing, latency &amp; alerts</h1>
            <p className="muted max-600">
              Live OpenRouter pricing indexed every 15 minutes across {catalog?.count ?? 0} frontier models. Compare exact prompt costs at 8% base vs 0% $STIPEND wholesale, inspect daily movers, and set tab-closed background alerts.
            </p>
          </div>
          <div className="tabs">
            <button className={tab === 'market' ? 'on' : ''} onClick={() => { setTab('market'); setParams({}) }}>Market &amp; charts</button>
            <button className={tab === 'movers' ? 'on' : ''} onClick={() => { setTab('movers'); setParams({}) }}>Daily movers</button>
            <button className={tab === 'alerts' ? 'on' : ''} onClick={() => { setTab('alerts'); setParams({ alerts: '1' }) }}>
              Alerts {unread > 0 && <span className="badge-dot">{unread}</span>}
            </button>
          </div>
        </div>
      </div>

      {tab === 'market' && (
        <>
          <div className="glass pad-16 mt-16">
            <div className="row between wrap gap-10">
              <div className="chip-row">
                {['All', ...(catalog?.labs ?? []).slice(0, 8)].map((l) => (
                  <button key={l} className={'chip' + (lab === l ? ' on' : '')} onClick={() => setLab(l)}>{l}</button>
                ))}
              </div>
              <div className="row gap-8 wrap">
                <select className="in sm" value={modality} onChange={(e) => setModality(e.target.value)} aria-label="Modality">
                  <option value="All">All lanes</option>
                  <option value="text">Text</option>
                  <option value="vision">Vision</option>
                  <option value="code">Code</option>
                  <option value="reasoning">Reasoning</option>
                  <option value="image">Image</option>
                </select>
                <input className="in sm" placeholder="Filter model or lab..." value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
            </div>
          </div>

          <div className="models-grid mt-16">
            <div className="glass pad-16 models-table-wrap">
              <div className="row between mb-10">
                <strong>Catalog ({filtered.length} models)</strong>
                <span className="muted tiny">{catalog?.updatedAt ? `Updated ${fmt.ago(catalog.updatedAt)}` : 'Indexing...'}</span>
              </div>
              <div className="models-list">
                {filtered.map((m) => (
                  <button
                    key={m.id}
                    className={'model-row' + (selected?.id === m.id ? ' on' : '')}
                    onClick={() => setSelectedId(m.id)}
                  >
                    <div className="mr-main">
                      <b>{m.name}</b>
                      <span className="muted tiny">
                        {m.lab} · {Math.round(m.contextLen / 1000)}k ctx · {m.modality}
                        {m.zdr && ' · ZDR'}
                      </span>
                    </div>
                    <div className="mr-num">
                      <b>${m.blendedPerM.toFixed(2)}</b>
                      <span className="muted tiny">/1M blend</span>
                    </div>
                    <div className="mr-num">
                      <span>${m.cost1kPrompts.wholesale0.toFixed(2)}</span>
                      <span className="ok tiny">0% tier / 1k</span>
                    </div>
                    <div className="mr-spark">
                      <MiniSpark pts={m.sparkline} />
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="glass pad-20 chart-panel">
              {selected ? (
                <>
                  <div className="row between wrap gap-10">
                    <div>
                      <span className="pill-tag">{selected.lab} · {selected.modality.toUpperCase()} {selected.zdr ? '· ZDR' : ''}</span>
                      <h2 className="h2-tight mt-6">{selected.name}</h2>
                      <div className="muted tiny mono">{selected.id}</div>
                    </div>
                    <div className="row gap-8">
                      <Link className="btn sm" to={`/chat?model=${encodeURIComponent(selected.id)}`}>Open in Chat</Link>
                      <Link className="btn ghost sm" to="/keys">Bind to Key</Link>
                    </div>
                  </div>

                  <div className="stat-strip-4 mt-14">
                    <div>
                      <span className="muted tiny">Input / 1M</span>
                      <b>${selected.promptPerM.toFixed(3)}</b>
                    </div>
                    <div>
                      <span className="muted tiny">Output / 1M</span>
                      <b>${selected.completionPerM.toFixed(3)}</b>
                    </div>
                    <div>
                      <span className="muted tiny">1k calls (Base 8%)</span>
                      <b>${selected.cost1kPrompts.base8.toFixed(2)}</b>
                    </div>
                    <div>
                      <span className="muted tiny">1k calls (0% $STIPEND)</span>
                      <b className="ok">${selected.cost1kPrompts.wholesale0.toFixed(2)}</b>
                    </div>
                  </div>

                  <div className="row between mt-16 mb-8">
                    <span className="muted tiny">
                      {chartView === 'history'
                        ? `Blended USD / 1M tokens · ${history?.observations ?? 0} observations`
                        : `Nearest peers by blended cost / 1M tokens`}
                    </span>
                    <div className="tabs sm">
                      <button className={chartView === 'history' ? 'on' : ''} onClick={() => setChartView('history')}>History</button>
                      <button className={chartView === 'peers' ? 'on' : ''} onClick={() => setChartView('peers')}>Peers</button>
                    </div>
                  </div>

                  {chartView === 'history' ? (
                    <div
                      className="silicon-chart"
                      onPointerMove={(e) => {
                        if (pts.length < 2) return
                        const rect = e.currentTarget.getBoundingClientRect()
                        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
                        setHoverIdx(Math.round(ratio * (pts.length - 1)))
                      }}
                      onPointerLeave={() => setHoverIdx(null)}
                    >
                      <svg viewBox="0 0 620 205" className="w-full" role="img" aria-label={`${selected.name} price history`}>
                        <defs>
                          <linearGradient id="stpArea" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor="var(--brand)" stopOpacity="0.24" />
                            <stop offset="100%" stopColor="var(--brand)" stopOpacity="0" />
                          </linearGradient>
                        </defs>
                        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
                          <g key={t} className="grid-l">
                            <line x1="16" x2="556" y1={28 + t * 148} y2={28 + t * 148} />
                            <text x="564" y={32 + t * 148}>${(ceilY - t * (ceilY - floorY)).toFixed(2)}</text>
                          </g>
                        ))}
                        {pts.length > 1 && <path d={`${pathD} L${px(pts.length - 1)},176 L${px(0)},176 Z`} fill="url(#stpArea)" />}
                        {pts.length > 1 && <path d={pathD} fill="none" stroke="var(--brand)" strokeWidth="2.4" strokeLinecap="round" />}
                        {activePt && (
                          <g>
                            <line x1={px(activeIdx)} x2={px(activeIdx)} y1="20" y2="180" stroke="var(--brand)" strokeDasharray="3 3" opacity="0.6" />
                            <circle cx={px(activeIdx)} cy={py(activePt.blendedPerM)} r="5" fill="var(--brand)" />
                          </g>
                        )}
                      </svg>
                      {activePt && (
                        <div className="row between tiny muted mt-6">
                          <span>Observed: {new Date(activePt.at).toLocaleString()}</span>
                          <span>Blended: <b>${activePt.blendedPerM.toFixed(4)}/1M</b> (in ${activePt.promptPerM.toFixed(3)} · out ${activePt.completionPerM.toFixed(3)})</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="peer-bars">
                      {(history?.peers ?? []).map((p) => {
                        const maxB = Math.max(...(history?.peers ?? []).map((x) => x.blendedPerM), 0.01)
                        return (
                          <button key={p.id} className={'peer-bar-row' + (p.id === selected.id ? ' on' : '')} onClick={() => setSelectedId(p.id)}>
                            <span className="pb-name">{p.name}</span>
                            <div className="pb-track"><i style={{ width: `${Math.max(4, (p.blendedPerM / maxB) * 100)}%` }} /></div>
                            <b className="pb-val">${p.blendedPerM.toFixed(3)}</b>
                          </button>
                        )
                      })}
                    </div>
                  )}

                  <div className="stat-strip-3 mt-14">
                    <div><span className="muted tiny">Period low</span><b>${lo.toFixed(4)}/1M</b></div>
                    <div><span className="muted tiny">Period high</span><b>${hi.toFixed(4)}/1M</b></div>
                    <div><span className="muted tiny">Context window</span><b>{fmt.num(selected.contextLen)} tok</b></div>
                  </div>
                </>
              ) : (
                <p className="muted">Loading live model catalog...</p>
              )}
            </div>
          </div>
        </>
      )}

      {tab === 'movers' && (
        <div className="glass pad-20 mt-16">
          <div className="row between wrap gap-10 mb-14">
            <div>
              <h2 className="h2-tight">Daily price movers &amp; cheapest long-context</h2>
              <p className="muted tiny">Every comparison links baseline and latest OpenRouter observations.</p>
            </div>
            <span className="muted tiny">{movers?.updatedAt ? `Latest snapshot ${fmt.ago(movers.updatedAt)}` : ''}</span>
          </div>

          {movers?.movers.length ? (
            <div className="table-wrap mb-20">
              <table className="tbl">
                <thead><tr><th>Model</th><th>Lab</th><th>Baseline / 1M</th><th>Latest / 1M</th><th>Change</th></tr></thead>
                <tbody>
                  {movers.movers.map((m) => (
                    <tr key={m.id}>
                      <td><button className="link-btn" onClick={() => { setSelectedId(m.id); setTab('market') }}>{m.name}</button></td>
                      <td>{m.lab}</td>
                      <td>${m.baselinePerM.toFixed(4)}</td>
                      <td>${m.latestPerM.toFixed(4)}</td>
                      <td className={m.changePct < 0 ? 'ok' : 'warn'}>{m.changePct > 0 ? '+' : ''}{m.changePct.toFixed(2)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted mb-16">All tracked model rates held steady across the latest observation window. Cheapest 128k+ context models right now:</p>
          )}

          <h3 className="h3-tight mb-10">Cheapest 128k+ context models right now</h3>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Model</th><th>Lab</th><th>Context</th><th>Input / 1M</th><th>Output / 1M</th><th>Action</th></tr></thead>
              <tbody>
                {(movers?.cheapestLongContext ?? []).map((m) => (
                  <tr key={m.id}>
                    <td><b>{m.name}</b></td>
                    <td>{m.lab}</td>
                    <td>{Math.round(m.contextLen / 1000)}k</td>
                    <td>${m.promptPerM.toFixed(3)}</td>
                    <td>${m.completionPerM.toFixed(3)}</td>
                    <td><Link className="btn ghost sm" to={`/chat?model=${encodeURIComponent(m.id)}`}>Use in Chat</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'alerts' && (
        <div className="grid-2 mt-16">
          <div className="glass pad-20">
            <div className="row between mb-10">
              <h2 className="h2-tight">Background alerts</h2>
              <span className="pill-tag">{alerts?.rules.length ?? 0} / {alerts?.maxRules ?? 5} rules</span>
            </div>
            <p className="muted tiny mb-14">
              Server keeps checking every 2 minutes after you close the tab. Hold 100k $STIPEND for 50 rules and Discord/Telegram webhook forwarding.
            </p>
            <div className="form-col gap-10">
              <label className="lbl">
                <span>Watch metric</span>
                <select className="in" value={aKind} onChange={(e) => setAKind(e.target.value)}>
                  <option value="model_price">Model blended price ($/1M tokens)</option>
                  <option value="model_latency">Model average latency (ms)</option>
                  <option value="floor_backing">$STIPEND floor backing (HYPE / 1M)</option>
                  <option value="khype_rate">kHYPE exchange rate</option>
                  <option value="balance_below">My credit balance ($ USD)</option>
                </select>
              </label>
              {(aKind === 'model_price' || aKind === 'model_latency') && (
                <label className="lbl">
                  <span>Model</span>
                  <select className="in" value={aTarget} onChange={(e) => setATarget(e.target.value)}>
                    {(catalog?.models ?? []).map((m) => <option key={m.id} value={m.id}>{m.name} (${m.blendedPerM.toFixed(2)}/1M)</option>)}
                  </select>
                </label>
              )}
              <div className="row gap-10">
                <label className="lbl flex-1">
                  <span>Condition</span>
                  <select className="in" value={aOp} onChange={(e) => setAOp(e.target.value as 'lte' | 'gte')}>
                    <option value="lte">Drops to or below</option>
                    <option value="gte">Rises to or above</option>
                  </select>
                </label>
                <label className="lbl flex-1">
                  <span>Threshold</span>
                  <input className="in" type="number" step="any" value={aThreshold} onChange={(e) => setAThreshold(e.target.value)} />
                </label>
              </div>
              <label className="lbl">
                <span>Optional webhook (100k+ $STIPEND)</span>
                <input className="in" placeholder="https://discord.com/api/webhooks/..." value={aWebhook} onChange={(e) => setAWebhook(e.target.value)} disabled={!alerts?.webhooksAllowed} />
              </label>
              <button className="btn" onClick={saveRule}>Save background alert</button>
              {aMsg && <div className="tiny muted">{aMsg}</div>}
            </div>

            <div className="mt-16">
              <strong className="tiny muted">ACTIVE RULES</strong>
              {(alerts?.rules ?? []).length === 0 ? (
                <p className="muted tiny mt-6">No alert rules saved yet.</p>
              ) : (
                <div className="stack-list mt-8">
                  {(alerts?.rules ?? []).map((r) => (
                    <div key={r.id} className="row between item-row">
                      <div>
                        <b>{r.kind}</b> · <span className="mono tiny">{r.target}</span>
                        <div className="muted tiny">{r.op === 'lte' ? '<=' : '>='} {r.threshold}</div>
                      </div>
                      <div className="row gap-6">
                        <button className="btn ghost sm" onClick={() => testRule(r.id)}>Test</button>
                        <button className="btn ghost sm" onClick={() => delRule(r.id)}>Delete</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="glass pad-20">
            <div className="row between mb-10">
              <h2 className="h2-tight">30-day alert inbox</h2>
              {unread > 0 && <button className="btn ghost sm" onClick={markRead}>Mark all read</button>}
            </div>
            {(alerts?.inbox ?? []).length === 0 ? (
              <p className="muted tiny">Triggered alerts appear here and stay for 30 days. Create a rule and hit Test to verify delivery.</p>
            ) : (
              <div className="stack-list">
                {(alerts?.inbox ?? []).map((i) => (
                  <div key={i.id} className={'item-row' + (!i.read ? ' unread' : '')}>
                    <div className="row between">
                      <b>{i.title}</b>
                      <span className="muted tiny">{fmt.ago(i.at)}</span>
                    </div>
                    <p className="muted tiny mt-4">{i.detail}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
