import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api, fmt } from '../api'

type FlowResp = {
  h24: { calls: number; tokens: number; spendUsd: number; routerSavedUsd: number; cacheSavedUsd: number; zdrCalls: number }
  allTime: { calls: number; tokens: number; spendUsd: number; routerSavedUsd: number; cacheSavedUsd: number; zdrCalls: number }
  burn: { configured: boolean; totalBurnedTokens: number; burnBonusBps: number }
  floor: { reserveHype: number; backingPerM: number; totalBurned: number; hypeUsd: number }
  topModels: { model: string; calls: number; tokens: number; spendUsd: number; avgMs: number | null }[]
  tape: { id: number; model: string; modality: string; tokens: number; costUsd: number; savedUsd: number; zdr: boolean; markupBps: number; latencyMs: number | null; at: string }[]
  chainEvents: { block: number; tx: string; kind: string; addr: string; at: string }[]
}

type TapeResp = {
  elysiumBlock: number | null; hyperevmRate: number | null; oracleRate: number | null
  oracleUpdatedAt: string | null; oracleDropped: boolean; gapBps: number; hypeUsd: number
  nextHarvestSec: number; oracleAddr: string; vaultAddr: string
  lastAnchor: { hour: string; root: string; rows: number; tx: string | null } | null
  posts: { id: number; rate: number; tx: string | null; at: string }[]
}

export default function Flow() {
  const loc = useLocation()
  const [tab, setTab] = useState<'flow' | 'tape'>(loc.pathname === '/tape' ? 'tape' : 'flow')
  const [flow, setFlow] = useState<FlowResp | null>(null)
  const [tape, setTape] = useState<TapeResp | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    setTab(loc.pathname === '/tape' ? 'tape' : 'flow')
  }, [loc.pathname])

  useEffect(() => {
    const load = () => {
      api<FlowResp>('/flow').then(setFlow).catch(() => {})
      api<TapeResp>('/tape').then(setTape).catch(() => {})
    }
    load()
    const t = setInterval(load, 15000)
    const c = setInterval(() => setTick((x) => x + 1), 1000)
    return () => { clearInterval(t); clearInterval(c) }
  }, [])

  const rem = Math.max(0, (tape?.nextHarvestSec ?? 0) - (tick % 15))
  const mm = Math.floor(rem / 60), ss = rem % 60

  return (
    <div className="wrap narrow-wide">
      <div className="glass panel-hero">
        <div className="row between wrap gap-12">
          <div>
            <span className="pill-tag">LIVE PROTOCOL THROUGHPUT &amp; ORACLE TAPE</span>
            <h1 className="h1-tight">{tab === 'flow' ? 'Protocol flow' : 'Kinetiq rate tape'}</h1>
            <p className="muted max-600">
              {tab === 'flow'
                ? 'Every token served, dollar saved by routing and caching, $STIPEND burned, and Elysium chain event read live from the gateway and contracts.'
                : 'HyperEVM Kinetiq StakingAccountant rate next to Elysium RateOracle posts, step/drop guard state, and live harvest countdown.'}
            </p>
          </div>
          <div className="tabs">
            <Link className={'tab-a' + (tab === 'flow' ? ' on' : '')} to="/flow">Protocol flow</Link>
            <Link className={'tab-a' + (tab === 'tape' ? ' on' : '')} to="/tape">Rate tape</Link>
            <Link className="tab-a" to="/keepers">Keepers</Link>
            <Link className="tab-a" to="/verify">Merkle verify</Link>
          </div>
        </div>
      </div>

      {tab === 'flow' && (
        <>
          <div className="stat-strip-4 mt-16">
            <div className="glass pad-16">
              <span className="muted tiny">Tokens served (all-time)</span>
              <b className="big-num">{fmt.num(flow?.allTime.tokens ?? 0)}</b>
              <span className="muted tiny">24h: {fmt.num(flow?.h24.tokens ?? 0)}</span>
            </div>
            <div className="glass pad-16">
              <span className="muted tiny">Inference settled</span>
              <b className="big-num">{fmt.usd(flow?.allTime.spendUsd ?? 0)}</b>
              <span className="ok tiny">Saved: {fmt.usd((flow?.allTime.routerSavedUsd ?? 0) + (flow?.allTime.cacheSavedUsd ?? 0))}</span>
            </div>
            <div className="glass pad-16">
              <span className="muted tiny">FloorTreasury reserve</span>
              <b className="big-num">{(flow?.floor.reserveHype ?? 0).toFixed(4)} HYPE</b>
              <span className="muted tiny">{(flow?.floor.backingPerM ?? 0).toFixed(6)} HYPE / 1M $STIPEND</span>
            </div>
            <div className="glass pad-16">
              <span className="muted tiny">Private ZDR calls</span>
              <b className="big-num">{fmt.num(flow?.allTime.zdrCalls ?? 0)}</b>
              <span className="muted tiny">BurnCredit: {fmt.num(Math.round(flow?.burn.totalBurnedTokens ?? 0))} $STIPEND</span>
            </div>
          </div>

          <div className="grid-2 mt-16">
            <div className="glass pad-20">
              <h2 className="h2-tight mb-12">Live routed inference tape</h2>
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>Model</th><th>Lane</th><th>Tokens</th><th>Cost</th><th>Fee tier</th><th>Latency</th></tr></thead>
                  <tbody>
                    {(flow?.tape ?? []).map((r) => (
                      <tr key={r.id}>
                        <td className="mono tiny">{r.model}</td>
                        <td>{r.zdr ? <span className="pill-zdr">ZDR</span> : r.modality}</td>
                        <td>{fmt.num(r.tokens)}</td>
                        <td>${r.costUsd.toFixed(4)}</td>
                        <td>{(r.markupBps / 100).toFixed(0)}%</td>
                        <td>{r.latencyMs ? `${r.latencyMs}ms` : '...'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="glass pad-20">
              <h2 className="h2-tight mb-12">Latest Elysium chain events</h2>
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>Event</th><th>Wallet</th><th>Block</th><th>Tx</th></tr></thead>
                  <tbody>
                    {(flow?.chainEvents ?? []).map((e, i) => (
                      <tr key={`${e.tx}-${i}`}>
                        <td><span className="pill-tag">{e.kind}</span></td>
                        <td className="mono tiny">{fmt.short(e.addr)}</td>
                        <td>{fmt.num(e.block)}</td>
                        <td><a href={`https://elysium.kinetiq.xyz/tx/${e.tx}`} target="_blank" rel="noreferrer">{fmt.short(e.tx)}</a></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}

      {tab === 'tape' && (
        <>
          <div className="stat-strip-4 mt-16">
            <div className="glass pad-16">
              <span className="muted tiny">HyperEVM Kinetiq rate</span>
              <b className="big-num">{tape?.hyperevmRate ? tape.hyperevmRate.toFixed(6) : '...'}</b>
              <span className="muted tiny">StakingAccountant live</span>
            </div>
            <div className="glass pad-16">
              <span className="muted tiny">Elysium RateOracle</span>
              <b className="big-num">{tape?.oracleRate ? tape.oracleRate.toFixed(6) : '...'}</b>
              <span className={tape?.oracleDropped ? 'warn tiny' : 'ok tiny'}>
                {tape?.oracleDropped ? 'Drop guard active' : `Guard clear · gap ${tape?.gapBps ?? 0} bps`}
              </span>
            </div>
            <div className="glass pad-16">
              <span className="muted tiny">Next hourly harvest</span>
              <b className="big-num">{mm}m {String(ss).padStart(2, '0')}s</b>
              <span className="muted tiny">Elysium block {fmt.num(tape?.elysiumBlock ?? 0)}</span>
            </div>
            <div className="glass pad-16">
              <span className="muted tiny">Last Merkle anchor</span>
              <b className="big-num">{tape?.lastAnchor ? `${tape.lastAnchor.rows} rows` : '...'}</b>
              <span className="muted tiny">
                {tape?.lastAnchor?.tx
                  ? <a href={`https://elysium.kinetiq.xyz/tx/${tape.lastAnchor.tx}`} target="_blank" rel="noreferrer">{fmt.short(tape.lastAnchor.tx)}</a>
                  : 'Hourly root posted on Elysium'}
              </span>
            </div>
          </div>

          <div className="glass pad-20 mt-16">
            <div className="row between mb-12">
              <h2 className="h2-tight">RateOracle post history</h2>
              <a className="tiny" href={`https://elysium.kinetiq.xyz/address/${tape?.oracleAddr || ''}`} target="_blank" rel="noreferrer">View RateOracle on explorer</a>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead><tr><th>#</th><th>UTC Time</th><th>Posted Rate (HYPE / kHYPE)</th><th>Elysium Tx</th></tr></thead>
                <tbody>
                  {(tape?.posts ?? []).map((p) => (
                    <tr key={p.id}>
                      <td>#{p.id}</td>
                      <td>{new Date(p.at).toLocaleString()}</td>
                      <td className="mono"><b>{p.rate.toFixed(6)}</b></td>
                      <td>{p.tx ? <a href={`https://elysium.kinetiq.xyz/tx/${p.tx}`} target="_blank" rel="noreferrer">{fmt.short(p.tx)}</a> : '...'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
