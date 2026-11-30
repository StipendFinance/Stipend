import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { isAddress } from 'viem'
import { api, fmt, type WalletYield, type YieldBoard } from '../api'
import { CountUp } from '../art'
import { useReveal } from '../motion'
import { useWallet } from '../wallet-ctx'

const model = (m: string) => m.split('/').pop()?.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) ?? m

function Lookup({ initial }: { initial?: string }) {
  const nav = useNavigate(); const w = useWallet()
  const [v, setV] = useState(initial || '')
  const [err, setErr] = useState('')
  const go = (a: string) => { if (!isAddress(a)) return setErr('That is not a wallet address.'); setErr(''); nav('/w/' + a) }
  return (
    <form className="form-row" onSubmit={(e) => { e.preventDefault(); go(v.trim()) }}>
      <input value={v} onChange={(e) => setV(e.target.value)} placeholder="Paste any wallet, 0x…" aria-label="Wallet address" spellCheck={false} />
      <button className="btn">Check</button>
      {w.address && <button type="button" className="btn ghost" onClick={() => go(w.address!)}>My wallet</button>}
      {err && <span className="msg bad">{err}</span>}
    </form>
  )
}

function WalletCard({ addr }: { addr: string }) {
  const [r, setR] = useState<WalletYield | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => { setR(null); setErr(''); api<WalletYield>('/w/' + addr).then(setR).catch((e) => setErr(e.message)) }, [addr])
  if (err) return <section className="card"><p className="msg bad">{err}</p></section>
  if (!r) return <section className="card"><p className="empty">Reading {fmt.short(addr)} on Elysium…</p></section>
  const total = r.khype + r.inStipend
  return (
    <section className="card wallet-card">
      <div className="card-h"><h3>{r.label || fmt.short(r.addr)}</h3><a href={`https://elysium.kinetiq.xyz/address/${r.addr}`} target="_blank" rel="noreferrer">explorer</a></div>
      {total > 0 ? (
        <>
          <p className="wc-line serif">
            This wallet's kHYPE made <b>{fmt.usd(r.earned24Usd, r.earned24Usd < 1 ? 4 : 2)}</b> in the last 24 hours.
            That pays for <b>{fmt.num(r.chats24)}</b> {model(r.chatModel)} chats a day.
          </p>
          <div className="live">
            <div><b>{fmt.num(total, 2)}</b><span>kHYPE{r.inStipend > 0 ? ` (${fmt.num(r.inStipend, 2)} in Stipend)` : ''}</span></div>
            <div><b>{fmt.usd(r.earned30Usd)}</b><span>yield, last 30 days</span></div>
            <div><b>{fmt.usd(r.yearUsd)}</b><span>yield a year at today's rate</span></div>
            <div><b>{fmt.num(r.chats30)}</b><span>chats a month it pays for</span></div>
          </div>
          <div className="row" style={{ marginTop: 18 }}>
            {r.khype > 0 ? <Link to="/app" className="btn">Put it to work</Link> : <Link to="/chat" className="btn">Spend the credits</Link>}
            {r.creditsUsd > 0 && <span className="bal">{fmt.usd(r.creditsUsd, 4)} in Stipend credits</span>}
          </div>
        </>
      ) : (
        <>
          <p className="wc-line serif">No kHYPE in this wallet yet. {r.hype > 0 ? <>It holds <b>{fmt.num(r.hype, 3)} HYPE</b>: deposit it and the yield pays for AI from this hour.</> : 'Deposit kHYPE or HYPE and the yield pays for AI from this hour.'}</p>
          <Link to="/app" className="btn">Deposit</Link>
        </>
      )}
    </section>
  )
}

export default function Yield() {
  const { addr } = useParams()
  const [b, setB] = useState<YieldBoard | null>(null)
  useEffect(() => { const f = () => api<YieldBoard>('/yield').then(setB).catch(() => {}); f(); const t = setInterval(f, 60000); return () => clearInterval(t) }, [])
  useReveal(!!b)
  return (
    <div className="stack">
      <section className="card" data-r>
        <h2 className="serif">Every kHYPE bag on Elysium earns. Almost none of it buys anything.</h2>
        <div className="live">
          <div>{b ? <CountUp value={b.earned24Usd} format={(v) => fmt.usd(v)} /> : <b>·</b>}<span>kHYPE yield on Elysium, 24h</span></div>
          <div>{b ? <CountUp value={b.chats24} format={(v) => fmt.num(Math.round(v))} /> : <b>·</b>}<span>{b ? model(b.chatModel) : 'AI'} chats that pays for</span></div>
          <div>{b ? <CountUp value={b.khypeSupply} format={(v) => fmt.num(v, 0)} /> : <b>·</b>}<span>kHYPE on Elysium</span></div>
          <div>{b ? <CountUp value={b.holders} format={(v) => fmt.num(Math.round(v))} /> : <b>·</b>}<span>wallets holding it</span></div>
        </div>
        <Lookup initial={addr} />
        <p className="fine">Read from every kHYPE transfer on Elysium and the kHYPE rate posted each hour. No wallet connection needed.</p>
      </section>

      {addr && <WalletCard addr={addr} />}

      <section className="card" data-r>
        <h3>Biggest bags today</h3>
        <div className="table board">
          <div className="tr th"><span>#</span><span>Wallet</span><span>kHYPE</span><span>Yield 24h</span><span>Chats a day</span></div>
          {(b?.top ?? []).slice(0, 15).map((r, i) => (
            <Link to={'/w/' + r.addr} className="tr" key={r.addr}>
              <span>{i + 1}</span><span>{r.label || fmt.short(r.addr)}</span><span>{fmt.num(r.khype, 2)}</span>
              <span>{fmt.usd(r.earned24Usd)}</span><span>{fmt.num(r.chats24)}</span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  )
}
