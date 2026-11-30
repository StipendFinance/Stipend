import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { encodeFunctionData, isAddress, maxUint256, parseUnits, type Hex } from 'viem'
import { api, fmt, type CreditState } from '../api'
import { addrUrl, creditPoolAbi, erc20, KHYPE, txUrl, vaultAbi } from '../chain'
import * as P from '../practice'
import { useSession } from '../session'
import { useWallet } from '../wallet-ctx'
import { useReveal } from '../motion'

type Tab = 'deposit' | 'advance' | 'withdraw'
const n = (s?: string) => (s ? Number(BigInt(s)) / 1e18 : 0)

function Bars({ daily }: { daily: { day: string; earned: number; spent: number }[] }) {
  const days = useMemo(() => {
    const out: { day: string; earned: number; spent: number }[] = []
    for (let i = 29; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10)
      out.push(daily.find((x) => x.day === d) || { day: d, earned: 0, spent: 0 })
    }
    return out
  }, [daily])
  const max = Math.max(0.0001, ...days.map((d) => Math.max(d.earned, d.spent)))
  return (
    <div className="bars" aria-label="Credits earned and spent over 30 days">
      {days.map((d) => (
        <div key={d.day} className="bar" title={`${d.day}: +${fmt.usd(d.earned, 4)} / -${fmt.usd(d.spent, 4)}`}>
          <i className="e" style={{ height: `${(d.earned / max) * 100}%` }} />
          <i className="s" style={{ height: `${(d.spent / max) * 100}%` }} />
        </div>
      ))}
    </div>
  )
}

export default function AppPage() {
  const w = useWallet(); const s = useSession()
  const live = !!(w.address && s.me?.addr === w.address)
  const rate = s.stats?.rate ? n(s.stats.rate) : 1.0289
  const px = s.stats?.hypeUsd ?? 0
  const [tab, setTab] = useState<Tab>('deposit')
  const [amt, setAmt] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; t: string; tx?: string } | null>(null)
  const [p, setP] = useState<P.P>(() => P.load(rate))
  const [credit, setCredit] = useState<CreditState | null>(null)
  const [borrowerInput, setBorrowerInput] = useState('')
  const [lineLimit, setLineLimit] = useState('0.1')
  const [lineFeeBps, setLineFeeBps] = useState('200')
  const [lineDays, setLineDays] = useState('14')
  const [creditMsg, setCreditMsg] = useState<{ ok: boolean; t: string; tx?: string } | null>(null)
  const [creditBusy, setCreditBusy] = useState(false)

  const loadCredit = useCallback(() => {
    const q = w.address ? `?addr=${w.address}` : ''
    api<CreditState>('/credit' + q).then(setCredit).catch(() => {})
  }, [w.address])

  useEffect(() => { loadCredit(); const t = setInterval(loadCredit, 25000); return () => clearInterval(t) }, [loadCredit])
  useEffect(() => { if (!live) P.save(p) }, [p, live])
  useEffect(() => { setAmt(''); setMsg(null) }, [tab])
  useReveal(live)

  const acc = live ? {
    credits: s.me?.balanceUsd ?? 0, principal: n(s.me?.principal), kBal: n(s.me?.kBal), debt: n(s.me?.debt),
    wallet: n(s.me?.wallet), maxAdv: n(s.me?.maxAdvance), withdrawable: n(s.me?.withdrawable),
  } : {
    credits: p.credits, principal: p.principal, kBal: p.kBal, debt: p.debt, wallet: p.wallet,
    maxAdv: Math.max(0, p.principal * 0.01 - p.debt), withdrawable: Math.max(0, p.kBal - P.surplus(p) - p.debt / p.rate),
  }
  const pending = Math.max(0, acc.kBal * (live ? rate : p.rate) - acc.principal)
  const perMonth = acc.principal * P.APR / 12 * px * 0.9
  const max = tab === 'deposit' ? acc.wallet : tab === 'advance' ? acc.maxAdv : acc.withdrawable
  const unit = tab === 'advance' ? 'HYPE' : 'kHYPE'
  const val = Number(amt) || 0

  async function run() {
    setMsg(null)
    if (val <= 0) return setMsg({ ok: false, t: 'Enter an amount.' })
    if (val > max + 1e-12) return setMsg({ ok: false, t: `That is more than the ${fmt.num(max, 4)} ${unit} available.` })
    if (!live) {
      let q = { ...p }
      if (tab === 'deposit') q = { ...q, wallet: q.wallet - val, kBal: q.kBal + val, principal: q.principal + val * q.rate, log: [{ t: 'deposit', d: `Deposited ${val} kHYPE`, v: 0 }, ...q.log] }
      if (tab === 'advance') q = { ...q, debt: q.debt + val, credits: q.credits + val * px * 0.9, log: [{ t: 'advance', d: `Advanced ${val} HYPE`, v: val * px * 0.9 }, ...q.log] }
      if (tab === 'withdraw') {
        q = P.harvest(q, px)
        const debtK = q.debt / q.rate
        const out = Math.min(val, q.kBal - debtK)
        q = { ...q, kBal: q.kBal - debtK - out, principal: Math.max(0, q.principal - q.debt) * (1 - out / Math.max(1e-18, q.kBal - debtK)), debt: 0, wallet: q.wallet + out, log: [{ t: 'withdraw', d: `Withdrew ${out.toFixed(4)} kHYPE`, v: 0 }, ...q.log] }
      }
      setP(q); setAmt(''); setMsg({ ok: true, t: 'Done in your practice account.' }); return
    }
    const vault = s.cfg?.vault as Hex
    try {
      if (tab === 'deposit') {
        const wei = parseUnits(amt, 18)
        if (BigInt(s.me?.allowance || '0') < wei) {
          setBusy('Approve kHYPE in your wallet…')
          await w.send({ to: KHYPE, data: encodeFunctionData({ abi: erc20, functionName: 'approve', args: [vault, maxUint256] }) })
        }
        setBusy('Confirm the deposit…')
        const h = await w.send({ to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: 'deposit', args: [wei] }) })
        setMsg({ ok: true, t: `Deposited ${amt} kHYPE.`, tx: h })
      } else if (tab === 'advance') {
        setBusy('Confirm the advance…')
        const h = await w.send({ to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: 'advance', args: [parseUnits(amt, 18)] }) })
        setMsg({ ok: true, t: `Advance recorded. About ${fmt.usd(val * px * 0.9)} in credits lands within a minute.`, tx: h })
      } else {
        setBusy('Confirm the withdrawal…')
        const all = Math.abs(val - max) < 1e-9
        const h = await w.send({ to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: 'withdraw', args: [all ? maxUint256 : parseUnits(amt, 18)] }) })
        setMsg({ ok: true, t: `Withdrew ${all ? 'everything' : amt + ' kHYPE'}.`, tx: h })
      }
      setAmt('')
      for (const d of [2000, 8000, 20000, 40000]) setTimeout(s.refresh, d)
    } catch (e) {
      setMsg({ ok: false, t: e instanceof Error ? e.message : String(e) })
    } finally { setBusy('') }
  }

  async function openSponsorLine() {
    setCreditMsg(null)
    if (!live || !s.cfg?.creditPool) return setCreditMsg({ ok: false, t: 'Connect and sign in to open an on-chain sponsor line.' })
    if (!isAddress(borrowerInput)) return setCreditMsg({ ok: false, t: 'Enter a valid Elysium borrower address (0x…).' })
    const lim = Number(lineLimit)
    if (!(lim > 0)) return setCreditMsg({ ok: false, t: 'Enter a HYPE collateral limit.' })
    setCreditBusy(true)
    try {
      const h = await w.send({
        to: s.cfg.creditPool as Hex,
        value: parseUnits(lineLimit, 18),
        data: encodeFunctionData({
          abi: creditPoolAbi,
          functionName: 'openLine',
          args: [borrowerInput as Hex, Number(lineFeeBps) || 200, (Number(lineDays) || 14) * 86400],
        }),
      })
      setCreditMsg({ ok: true, t: `Sponsored ${lineLimit} HYPE credit line opened.`, tx: h })
      setBorrowerInput('')
      setTimeout(loadCredit, 3000)
    } catch (e) {
      setCreditMsg({ ok: false, t: e instanceof Error ? e.message : String(e) })
    } finally { setCreditBusy(false) }
  }

  async function drawLine(id: number, availWei: bigint) {
    if (!live || !s.cfg?.creditPool) return
    setCreditBusy(true); setCreditMsg(null)
    try {
      const h = await w.send({
        to: s.cfg.creditPool as Hex,
        data: encodeFunctionData({ abi: creditPoolAbi, functionName: 'draw', args: [BigInt(id), availWei] }),
      })
      setCreditMsg({ ok: true, t: `Drew credit on line #${id}. Credits land within a minute.`, tx: h })
      setTimeout(() => { loadCredit(); s.refresh() }, 4000)
    } catch (e) {
      setCreditMsg({ ok: false, t: e instanceof Error ? e.message : String(e) })
    } finally { setCreditBusy(false) }
  }

  async function repayLine(id: number, owedWei: bigint) {
    if (!live || !s.cfg?.creditPool) return
    setCreditBusy(true); setCreditMsg(null)
    try {
      const h = await w.send({
        to: s.cfg.creditPool as Hex,
        value: owedWei,
        data: encodeFunctionData({ abi: creditPoolAbi, functionName: 'repay', args: [BigInt(id)] }),
      })
      setCreditMsg({ ok: true, t: `Line #${id} repaid on-chain. Credit score updated.`, tx: h })
      setTimeout(loadCredit, 4000)
    } catch (e) {
      setCreditMsg({ ok: false, t: e instanceof Error ? e.message : String(e) })
    } finally { setCreditBusy(false) }
  }

  const skip = () => {
    const days = 30
    const q = { ...p, rate: p.rate * (1 + P.APR * days / 365), days: p.days + days }
    setP(P.harvest(q, px))
  }

  const ledger = live ? (s.me?.ledger || []).map((l) => ({ t: l.kind, d: describe(l), v: l.usd, at: l.at, tx: (l.meta as { tx?: string }).tx }))
    : p.log.map((l) => ({ ...l, at: '', tx: undefined as string | undefined }))

  return (
    <div className="app-grid">
      {!live && (
        <div className="banner" data-r>
          <span><b>Practice account.</b> 25 kHYPE that lives in this browser, priced at the live rate. {w.address ? 'Sign in to use your real wallet.' : 'Connect a wallet to use real kHYPE.'}</span>
          <span className="row">
            <button className="btn ghost sm" onClick={skip}>Skip 30 days</button>
            <button className="btn ghost sm" onClick={() => setP(P.reset(rate))}>Reset</button>
            {w.address ? <button className="btn sm" onClick={s.signIn} disabled={s.signing}>{s.signing ? 'Check wallet…' : 'Sign in'}</button>
              : <button className="btn sm" onClick={w.connect} disabled={!w.ready}>Connect wallet</button>}
          </span>
        </div>
      )}
      {s.err && <div className="banner err">{s.err}</div>}

      <section className="card account" data-r>
        <div className="big">
          <span>Credits</span>
          <b>{fmt.usd(acc.credits, acc.credits < 10 ? 4 : 2)}</b>
          <em>{perMonth > 0 ? `about ${fmt.usd(perMonth)} more each month` : 'deposit kHYPE or draw a credit line'}</em>
        </div>
        <dl>
          <div><dt>Deposit value</dt><dd>{fmt.num(acc.principal, 4)} HYPE</dd></div>
          <div><dt>kHYPE in the vault</dt><dd>{fmt.num(acc.kBal, 4)}</dd></div>
          <div><dt>Yield not harvested yet</dt><dd>{fmt.num(pending, 6)} HYPE</dd></div>
          <div><dt>Advance owed</dt><dd>{fmt.num(acc.debt, 6)} HYPE</dd></div>
          <div><dt>kHYPE in wallet</dt><dd>{fmt.num(acc.wallet, 4)}</dd></div>
        </dl>
        <div className="row">
          <Link to="/chat" className="btn">Use credits in chat</Link>
          <Link to="/keys" className="btn ghost">Mandates &amp; API</Link>
        </div>
      </section>

      <section className="card action" data-r>
        <div className="tabs" role="tablist">
          {(['deposit', 'advance', 'withdraw'] as Tab[]).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
          ))}
        </div>
        <p className="hint">
          {tab === 'deposit' && 'Your kHYPE goes into the vault. Its value in HYPE today is what you can always take back.'}
          {tab === 'advance' && 'Take future yield as credits now, up to 1% of your deposit value (about six months). Your own yield repays it.'}
          {tab === 'withdraw' && 'Take your kHYPE back at any time. An open advance is settled from it first.'}
        </p>
        <div className="amount">
          <input inputMode="decimal" placeholder="0.0" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ''))} aria-label={`Amount in ${unit}`} />
          <span className="unit">{unit}</span>
          <button className="max" onClick={() => setAmt(String(Math.floor(max * 1e6) / 1e6))}>Max</button>
        </div>
        <div className="quote">
          <span>Available</span><b>{fmt.num(max, 4)} {unit}</b>
          {tab === 'deposit' && <><span>Value today</span><b>{fmt.num(val * (live ? rate : p.rate), 4)} HYPE · {fmt.usd(val * (live ? rate : p.rate) * px)}</b></>}
          {tab === 'deposit' && <><span>Credits a month</span><b>{fmt.usd(val * rate * P.APR / 12 * px * 0.9)}</b></>}
          {tab === 'advance' && <><span>Credits now</span><b>{fmt.usd(val * px * 0.9)}</b></>}
          {tab === 'withdraw' && acc.debt > 0 && <><span>Settles advance</span><b>{fmt.num(acc.debt / rate, 6)} kHYPE</b></>}
        </div>
        <button className="btn wide" onClick={run} disabled={!!busy || (live && !s.cfg?.vault)}>
          {busy || (tab === 'deposit' ? 'Deposit' : tab === 'advance' ? 'Take advance' : 'Withdraw')}
        </button>
        {msg && <p className={'msg ' + (msg.ok ? 'ok' : 'bad')}>{msg.t} {msg.tx && <a href={txUrl(msg.tx)} target="_blank" rel="noreferrer">View transaction</a>}</p>}
        {tab === 'deposit' && live && acc.wallet === 0 && <p className="fine">No kHYPE in this wallet on Elysium. Stake HYPE on <a href="https://kinetiq.xyz" target="_blank" rel="noreferrer">Kinetiq</a> and bridge it, or swap HYPE for kHYPE on an Elysium DEX.</p>}
      </section>

      <section className="card credit-card" data-r>
        <div className="card-h">
          <h3>Sponsored compute credit lines</h3>
          {credit?.address && <a href={addrUrl(credit.address)} target="_blank" rel="noreferrer">SponsorCreditPool</a>}
        </div>
        <p className="hint">Sponsors lock HYPE as first-loss collateral to underwrite compute lines for agents or traders. Every repayment builds an on-chain credit score and sends 75% of interest into FloorTreasury.</p>
        <div className="mandate-grid">
          <label className="mfield"><span>Borrower address</span><input value={borrowerInput} onChange={(e) => setBorrowerInput(e.target.value)} placeholder="0x…" /></label>
          <label className="mfield"><span>Collateral (HYPE)</span><input inputMode="decimal" value={lineLimit} onChange={(e) => setLineLimit(e.target.value.replace(/[^0-9.]/g, ''))} /></label>
          <label className="mfield"><span>Fee (bps)</span><input inputMode="numeric" value={lineFeeBps} onChange={(e) => setLineFeeBps(e.target.value.replace(/[^0-9]/g, ''))} /></label>
          <label className="mfield"><span>Term (days)</span><input inputMode="numeric" value={lineDays} onChange={(e) => setLineDays(e.target.value.replace(/[^0-9]/g, ''))} /></label>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn sm" disabled={creditBusy || !live} onClick={openSponsorLine}>
            {creditBusy ? 'Working…' : live ? 'Sponsor credit line' : 'Sign in to sponsor'}
          </button>
          {credit?.score && (
            <span className="fine">Your credit score: <b>{(credit.score.scoreBps / 100).toFixed(0)}%</b> ({credit.score.repaidCount} repaid, {credit.score.defaultCount} defaults)</span>
          )}
        </div>
        {creditMsg && <p className={'msg ' + (creditMsg.ok ? 'ok' : 'bad')}>{creditMsg.t} {creditMsg.tx && <a href={txUrl(creditMsg.tx)} target="_blank" rel="noreferrer">tx</a>}</p>}
        <div className="table" style={{ marginTop: 12 }}>
          {(credit?.lines || []).map((ln) => {
            const avail = BigInt(ln.limitHype) - BigInt(ln.drawnHype)
            const owed = BigInt(ln.drawnHype) + BigInt(ln.feeDueHype)
            const isBorrower = live && w.address?.toLowerCase() === ln.borrower
            return (
              <div className="tr" key={ln.id}>
                <span className={'tag ' + (ln.active ? 'yield' : 'usage')}>#{ln.id} {ln.active ? 'active' : 'closed'}</span>
                <span>borrower <a href={addrUrl(ln.borrower)} target="_blank" rel="noreferrer">{fmt.short(ln.borrower)}</a></span>
                <span>{fmt.wei(ln.drawnHype, 4)} / {fmt.wei(ln.limitHype, 4)} HYPE · {(ln.feeBps / 100).toFixed(1)}%</span>
                <span>score {(ln.borrowerScore.scoreBps / 100).toFixed(0)}%</span>
                {isBorrower && ln.active && avail > 0n && (
                  <button className="btn ghost sm" disabled={creditBusy} onClick={() => drawLine(ln.id, avail)}>Draw</button>
                )}
                {isBorrower && ln.active && owed > 0n && (
                  <button className="btn sm" disabled={creditBusy} onClick={() => repayLine(ln.id, owed)}>Repay</button>
                )}
              </div>
            )
          })}
          {credit && credit.lines.length === 0 && <p className="empty">No active sponsor lines yet.</p>}
        </div>
      </section>

      <section className="card chart" data-r>
        <div className="card-h"><h3>Last 30 days</h3><span className="legend"><i className="e" />earned <i className="s" />spent</span></div>
        <Bars daily={live ? s.me?.daily || [] : []} />
      </section>

      <section className="card activity" data-r>
        <div className="card-h"><h3>Activity</h3>{live && <Link to="/ledger">Public ledger</Link>}</div>
        {ledger.length === 0 && <p className="empty">Nothing yet.</p>}
        <ul>
          {ledger.slice(0, 14).map((l, i) => (
            <li key={i}>
              <span className={'tag ' + l.t}>{l.t}</span>
              <span className="d">{l.d}{l.tx && <> · <a href={txUrl(l.tx)} target="_blank" rel="noreferrer">tx</a></>}</span>
              <span className={'v ' + (l.v >= 0 ? 'pos' : 'neg')}>{l.v ? (l.v > 0 ? '+' : '−') + fmt.usd(Math.abs(l.v), Math.abs(l.v) < 0.001 ? 6 : 4) : ''}</span>
              {l.at && <span className="at">{fmt.ago(l.at)}</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

function describe(l: { kind: string; meta: Record<string, unknown> }) {
  const m = l.meta as { hype?: string; model?: string; in?: number; out?: number; saved_micro?: number; lineId?: string }
  if (l.kind === 'yield') return `${fmt.wei(m.hype, 6)} HYPE of staking yield`
  if (l.kind === 'advance') return `Advance of ${fmt.wei(m.hype, 6)} HYPE`
  if (l.kind === 'credit_draw') return `Sponsor credit draw on line #${m.lineId || '?'} (${fmt.wei(m.hype, 4)} HYPE)`
  if (l.kind === 'usage') {
    const saved = m.saved_micro && m.saved_micro > 0 ? ` · saved ${fmt.usd(m.saved_micro / 1e6, 5)}` : ''
    return `${(m.model || '').split('/').pop()}${m.in != null ? ` · ${m.in + (m.out || 0)} tokens` : ''}${saved}`
  }
  return l.kind
}
