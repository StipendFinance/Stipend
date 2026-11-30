import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api, fmt } from '../api'

type UpdateItem = { id: number; wave: number; date: string; title: string; route: string; summary: string; tx?: string; contract?: string }
type StatusResp = { healthy: boolean; checkedAt: string; checks: { name: string; ok: boolean; ms?: number; detail?: string }[] }

export default function Updates() {
  const loc = useLocation()
  const [tab, setTab] = useState<'updates' | 'status'>(loc.pathname === '/status' ? 'status' : 'updates')
  const [log, setLog] = useState<{ total: number; repo: string; explorer: string; updates: UpdateItem[] } | null>(null)
  const [status, setStatus] = useState<StatusResp | null>(null)
  const [wave, setWave] = useState<'all' | '2' | '1'>('all')

  useEffect(() => {
    setTab(loc.pathname === '/status' ? 'status' : 'updates')
  }, [loc.pathname])

  useEffect(() => {
    api<{ total: number; repo: string; explorer: string; updates: UpdateItem[] }>('/updates').then(setLog).catch(() => {})
    api<StatusResp>('/status').then(setStatus).catch(() => {})
  }, [])

  const rows = (log?.updates ?? []).filter((u) => wave === 'all' || String(u.wave) === wave)

  return (
    <div className="wrap narrow-wide">
      <div className="glass panel-hero">
        <div className="row between wrap gap-12">
          <div>
            <span className="pill-tag">BUILT IN THE OPEN · {log?.total ?? 30} SHIPPED UPDATES</span>
            <h1 className="h1-tight">{tab === 'updates' ? 'Engineering updates' : 'Live system status'}</h1>
            <p className="muted max-600">
              {tab === 'updates'
                ? 'Dated release log of every contract, API lane, and workspace shipped on Stipend, linked directly to live routes, Elysium contracts, and GitHub.'
                : 'Real-time checks across Postgres, Elysium RPC, HyperEVM Kinetiq rate feed, OpenRouter inference gateway, model price indexer, and Merkle anchoring.'}
            </p>
          </div>
          <div className="tabs">
            <Link className={'tab-a' + (tab === 'updates' ? ' on' : '')} to="/updates">Changelog ({log?.total ?? 30})</Link>
            <Link className={'tab-a' + (tab === 'status' ? ' on' : '')} to="/status">System status</Link>
            <a className="tab-a" href="/skill.md" target="_blank" rel="noreferrer">skill.md</a>
          </div>
        </div>
      </div>

      {tab === 'updates' && (
        <div className="glass pad-20 mt-16">
          <div className="row between wrap gap-10 mb-14">
            <div className="chip-row">
              <button className={'chip' + (wave === 'all' ? ' on' : '')} onClick={() => setWave('all')}>All ({log?.total ?? 30})</button>
              <button className={'chip' + (wave === '2' ? ' on' : '')} onClick={() => setWave('2')}>Wave 2 (16 to 30)</button>
              <button className={'chip' + (wave === '1' ? ' on' : '')} onClick={() => setWave('1')}>Wave 1 (1 to 15)</button>
            </div>
            <div className="row gap-8">
              <a className="btn ghost sm" href={log?.repo || 'https://github.com/StipendFinance/Stipend'} target="_blank" rel="noreferrer">GitHub repo</a>
              <a className="btn ghost sm" href="/api/public/models" target="_blank" rel="noreferrer">Public JSON API</a>
            </div>
          </div>

          <div className="stack-list">
            {rows.map((u) => (
              <div key={u.id} className="item-row">
                <div className="row between wrap gap-8">
                  <div className="row gap-8 wrap">
                    <span className="pill-tag">#{u.id} · Wave {u.wave}</span>
                    <b>{u.title}</b>
                  </div>
                  <div className="row gap-8">
                    <span className="muted tiny">{u.date}</span>
                    <Link className="btn ghost sm" to={u.route}>Open {u.route}</Link>
                  </div>
                </div>
                <p className="muted tiny mt-6">{u.summary}</p>
                {(u.contract || u.tx) && (
                  <div className="row gap-12 mt-6 tiny">
                    {u.contract && <a href={`https://elysium.kinetiq.xyz/address/${u.contract}`} target="_blank" rel="noreferrer">Contract {fmt.short(u.contract)}</a>}
                    {u.tx && <a href={`https://elysium.kinetiq.xyz/tx/${u.tx}`} target="_blank" rel="noreferrer">Deploy tx {fmt.short(u.tx)}</a>}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'status' && (
        <div className="glass pad-20 mt-16">
          <div className="row between mb-14">
            <div className="row gap-8">
              <span className={status?.healthy ? 'pill-zdr' : 'pill-tag'}>
                {status?.healthy ? 'ALL CORE SYSTEMS OPERATIONAL' : 'CHECKING SYSTEMS'}
              </span>
              <span className="muted tiny">{status?.checkedAt ? new Date(status.checkedAt).toLocaleString() : ''}</span>
            </div>
            <button className="btn ghost sm" onClick={() => api<StatusResp>('/status').then(setStatus)}>Re-check</button>
          </div>
          <div className="stack-list">
            {(status?.checks ?? []).map((c) => (
              <div key={c.name} className="row between item-row">
                <div>
                  <b>{c.name}</b>
                  {c.detail && <div className="muted tiny">{c.detail}</div>}
                </div>
                <div className="row gap-10">
                  {c.ms !== undefined && <span className="muted tiny">{c.ms} ms</span>}
                  <span className={c.ok ? 'ok' : 'warn'}>{c.ok ? 'Operational' : 'Degraded'}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-20">
            <h3 className="h3-tight mb-8">Public telemetry JSON endpoints</h3>
            <div className="row gap-8 wrap">
              <a className="btn ghost sm" href="/api/public/models" target="_blank" rel="noreferrer">GET /api/public/models</a>
              <a className="btn ghost sm" href="/api/public/movers" target="_blank" rel="noreferrer">GET /api/public/movers</a>
              <a className="btn ghost sm" href="/api/public/flow" target="_blank" rel="noreferrer">GET /api/public/flow</a>
              <a className="btn ghost sm" href="/api/tape" target="_blank" rel="noreferrer">GET /api/tape</a>
              <a className="btn ghost sm" href="/skill.md" target="_blank" rel="noreferrer">GET /skill.md</a>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
