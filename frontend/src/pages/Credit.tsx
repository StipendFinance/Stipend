import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { encodeFunctionData, parseUnits, type Hex } from 'viem'
import { api, fmt, type CreditRequest, type CreditState } from '../api'
import { addrUrl, creditPoolAbi, txUrl } from '../chain'
import { useReveal } from '../motion'
import { useSession } from '../session'
import { useWallet } from '../wallet-ctx'

export default function Credit() {
  const w = useWallet(); const s = useSession()
  const live = !!(w.address && s.me?.addr === w.address)
  const [credit, setCredit] = useState<CreditState | null>(null)
  const [reqs, setReqs] = useState<CreditRequest[]>([])
  const [amount, setAmount] = useState('0.25')
  const [feeBps, setFeeBps] = useState('250')
  const [days, setDays] = useState('14')
  const [purpose, setPurpose] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; t: string; tx?: string } | null>(null)

  const load = useCallback(() => {
    const q = w.address ? `?addr=${w.address}` : ''
    api<CreditState>('/credit' + q).then(setCredit).catch(() => {})
    api<{ requests: CreditRequest[] }>('/credit/requests').then((r) => setReqs(r.requests)).catch(() => {})
  }, [w.address])

  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t) }, [load])
  useReveal(!!credit)

  const boost = s.me?.tier?.sponsorBoost ?? false

  async function postRequest() {
    setMsg(null)
    if (!live) return setMsg({ ok: false, t: 'Sign in with your wallet to post a credit request.' })
    if (!purpose.trim()) return setMsg({ ok: false, t: 'Describe your agent or team AI workload.' })
    setBusy(true)
    try {
      await api('/credit/requests', {
        method: 'POST',
        body: JSON.stringify({ amountHype: Number(amount), feeBps: Number(feeBps), periodDays: Number(days), purpose }),
      })
      setPurpose('')
      setMsg({ ok: true, t: 'Credit request posted to the marketplace.' })
      load()
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } finally { setBusy(false) }
  }

  async function fundRequest(r: CreditRequest) {
    setMsg(null)
    if (!live || !s.cfg?.creditPool) return setMsg({ ok: false, t: 'Connect and sign in to sponsor a line.' })
    setBusy(true)
    try {
      const tx = await w.send({
        to: s.cfg.creditPool as Hex,
        value: parseUnits(String(r.amountHype), 18),
        data: encodeFunctionData({
          abi: creditPoolAbi,
          functionName: 'openLine',
          args: [r.borrower as Hex, r.feeBps, r.periodDays * 86400],
        }),
      })
      await api(`/credit/requests/${r.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'funded' }) }).catch(() => {})
      setMsg({ ok: true, t: `Sponsored ${r.amountHype} HYPE compute line for ${fmt.short(r.borrower)}.`, tx })
      setTimeout(load, 3500)
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } finally { setBusy(false) }
  }

  return (
    <div className="stack">
      <section className="card" data-r>
        <div className="card-h">
          <h2 className="serif">Sponsor credit marketplace</h2>
          <Link to="/token" className="btn ghost sm">{boost ? '40% Staker Boost Active' : 'Stake 250k $STIPEND for 40% cut'}</Link>
        </div>
        <p className="lead">Sponsors lock native HYPE as first-loss collateral behind agents and builders. Repayments build the borrower's on-chain credit score and route 75% of interest straight into the $STIPEND floor. Sponsors staking 250,000+ $STIPEND earn a protocol-funded rebate lifting effective sponsor yield from 25% to 40%.</p>
        <div className="live">
          <div><b>{fmt.wei(credit?.totalCollateralHype, 3)} HYPE</b><span>sponsor collateral locked</span></div>
          <div><b>{fmt.wei(credit?.totalDrawnHype, 3)} HYPE</b><span>actively drawn</span></div>
          <div><b>{fmt.wei(credit?.totalRepaidHype, 3)} HYPE</b><span>total repaid</span></div>
          <div><b>{boost ? '40%' : '25%'}</b><span>your sponsor interest share</span></div>
        </div>
      </section>

      <section className="card" data-r>
        <h3>Request a compute credit line</h3>
        <p className="hint">Need AI credits for an agent fleet or coding sprint without selling HYPE? Post terms for HYPE sponsors to underwrite.</p>
        <div className="mandate-grid">
          <label className="mfield"><span>Amount (HYPE)</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} /></label>
          <label className="mfield"><span>Fee offered (bps)</span><input inputMode="numeric" value={feeBps} onChange={(e) => setFeeBps(e.target.value.replace(/[^0-9]/g, ''))} /></label>
          <label className="mfield"><span>Term (days)</span><input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/[^0-9]/g, ''))} /></label>
        </div>
        <div className="form-row">
          <input placeholder="Workload (e.g. Claude Code coding agent + research MCP pipeline)" value={purpose} onChange={(e) => setPurpose(e.target.value)} maxLength={240} />
          <button className="btn" disabled={busy || !live} onClick={postRequest}>{live ? 'Post request' : 'Sign in to post'}</button>
        </div>
        {msg && <p className={'msg ' + (msg.ok ? 'ok' : 'bad')}>{msg.t} {msg.tx && <a href={txUrl(msg.tx)} target="_blank" rel="noreferrer">View tx</a>}</p>}
      </section>

      <section className="card" data-r>
        <h3>Open credit requests</h3>
        <div className="table">
          {reqs.map((r) => (
            <div className="tr" key={r.id}>
              <span className={'tag ' + (r.status === 'open' ? 'yield' : 'usage')}>{r.status}</span>
              <a href={addrUrl(r.borrower)} target="_blank" rel="noreferrer">{fmt.short(r.borrower)}</a>
              <span><b>{r.amountHype} HYPE</b> · {(r.feeBps / 100).toFixed(1)}% · {r.periodDays}d · {r.purpose}</span>
              <span className="at">score {(r.score.scoreBps / 100).toFixed(0)}% ({r.score.repaidCount} repaid)</span>
              {r.status === 'open' && (
                <button className="btn sm" disabled={busy || !live} onClick={() => fundRequest(r)}>Sponsor line</button>
              )}
            </div>
          ))}
          {reqs.length === 0 && <p className="empty">No open credit requests yet. Post one above or open a direct line on <Link to="/app">Vault</Link>.</p>}
        </div>
      </section>
    </div>
  )
}
