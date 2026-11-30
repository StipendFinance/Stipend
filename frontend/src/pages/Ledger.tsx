import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, fmt, type CreditState, type FloorState } from '../api'
import { addrUrl, txUrl } from '../chain'
import { useSession } from '../session'
import { useReveal } from '../motion'

type L = { events: { kind: string; addr: string; tx: string; data: Record<string, string>; at: string }[]; rates: { rate: string; tx: string; at: string }[]; anchors: { hour: string; root: string; rows: number; tx: string | null }[] }
const h = (s?: string) => (s ? Number(BigInt(s)) / 1e18 : 0)

function eventSummary(e: { kind: string; data: Record<string, string> }) {
  if (e.kind === 'Deposited') return `${fmt.wei(e.data.kIn, 4)} kHYPE deposited`
  if (e.kind === 'Withdrawn') return `${fmt.wei(e.data.kOut, 4)} kHYPE withdrawn`
  if (e.kind === 'Harvested') return `${fmt.wei(e.data.hypeValue, 6)} HYPE yield harvested`
  if (e.kind === 'Advanced') return `${fmt.wei(e.data.hypeAmount, 6)} HYPE advanced`
  if (e.kind === 'LineOpened') return `Line #${e.data.lineId} · ${fmt.wei(e.data.limitHype, 4)} HYPE collateral`
  if (e.kind === 'CreditDrawn') return `Line #${e.data.lineId} · ${fmt.wei(e.data.amountHype, 4)} HYPE credit drawn`
  if (e.kind === 'CreditRepaid') return `Line #${e.data.lineId} · ${fmt.wei(e.data.principalHype, 4)} HYPE repaid`
  if (e.kind === 'DefaultSettled') return `Line #${e.data.lineId} · ${fmt.wei(e.data.slashedHype, 4)} HYPE slashed`
  if (e.kind === 'ReserveDeposited') return `${fmt.wei(e.data.amount, 4)} HYPE added to FloorTreasury`
  if (e.kind === 'Redeemed') return `${fmt.wei(e.data.hypeOut, 4)} HYPE floor redeemed`
  if (e.kind === 'TokenBound') return `FloorTreasury permanently bound to ${fmt.short(e.data.token || '')}`
  if (e.kind === 'CreditsBurned') return `${fmt.wei(e.data.tokenAmount, 0)} $STIPEND burned for AI credits`
  if (e.kind === 'Staked') return `${fmt.wei(e.data.amount, 0)} $STIPEND staked (tier ${e.data.tier})`
  if (e.kind === 'Unstaked') return `${fmt.wei(e.data.amount, 0)} $STIPEND unstaked`
  if (e.kind === 'RewardCredited') return `${fmt.wei(e.data.hypeAmount, 5)} HYPE staking reward routed to AI credits`
  return e.kind
}

export default function Ledger() {
  const { stats, cfg } = useSession()
  const [l, setL] = useState<L | null>(null)
  const [floor, setFloor] = useState<FloorState | null>(null)
  const [credit, setCredit] = useState<CreditState | null>(null)
  useEffect(() => {
    const f = () => {
      api<L>('/ledger?limit=100').then(setL).catch(() => {})
      api<FloorState>('/floor').then(setFloor).catch(() => {})
      api<CreditState>('/credit').then(setCredit).catch(() => {})
    }
    f(); const t = setInterval(f, 20000); return () => clearInterval(t)
  }, [])
  useReveal(!!l)
  return (
    <div className="stack">
      <section className="card" data-r>
        <div className="card-h">
          <h2 className="serif">Public ledger</h2>
          <span className="row">
            <Link to="/verify" className="btn ghost sm">Verify Merkle receipt</Link>
            <Link to="/keepers" className="btn ghost sm">Browser keepers</Link>
          </span>
        </div>
        <p className="lead">Every vault action, sponsor credit draw, floor reserve deposit, and hourly Merkle anchor is read straight from Elysium. Router savings and output-checked escrow refunds are tracked alongside spend.</p>
        <div className="live">
          <div><b>{stats?.totalK ? fmt.wei(stats.totalK, 3) : '0'}</b><span>kHYPE in vault</span></div>
          <div><b>{fmt.num(h(stats?.harvestedHype), 5)}</b><span>HYPE harvested</span></div>
          <div><b>{fmt.usd(stats?.earnedUsd ?? 0)}</b><span>credits earned</span></div>
          <div><b>{fmt.usd(stats?.spentUsd ?? 0, 5)}</b><span>credits spent</span></div>
          <div><b>{fmt.usd(stats?.savedUsd ?? 0, 5)}</b><span>router saved</span></div>
          <div><b>{stats?.refundedCalls ?? 0}</b><span>escrow refunds</span></div>
        </div>
        {cfg?.vault && (
          <p className="fine">
            Vault <a href={addrUrl(cfg.vault)} target="_blank" rel="noreferrer">{fmt.short(cfg.vault)}</a>
            {' · '}Oracle <a href={addrUrl(cfg.oracle)} target="_blank" rel="noreferrer">{fmt.short(cfg.oracle)}</a>
            {cfg.floor && <> · Floor <a href={addrUrl(cfg.floor)} target="_blank" rel="noreferrer">{fmt.short(cfg.floor)}</a></>}
            {cfg.creditPool && <> · Credit <a href={addrUrl(cfg.creditPool)} target="_blank" rel="noreferrer">{fmt.short(cfg.creditPool)}</a></>}
            {cfg.mandateRegistry && <> · Mandates <a href={addrUrl(cfg.mandateRegistry)} target="_blank" rel="noreferrer">{fmt.short(cfg.mandateRegistry)}</a></>}
            {stats?.rateAt ? ` · rate posted ${fmt.ago(stats.rateAt)}` : ''}
          </p>
        )}
      </section>

      <div className="two">
        <section className="card" data-r>
          <h3>Redemption floor (FloorTreasury)</h3>
          <div className="live compact">
            <div><b>{fmt.wei(floor?.reserveHype, 4)} HYPE</b><span>liquid reserve ({fmt.usd(floor?.reserveUsd ?? 0)})</span></div>
            <div><b>{((floor?.redeemBps ?? 9850) / 100).toFixed(1)}%</b><span>immutable burn payout</span></div>
            <div><b>{fmt.wei(floor?.epochRemainingHype, 4)} HYPE</b><span>available this 1h epoch</span></div>
          </div>
          <p className="fine">
            No admin withdraw and no pause. Every burn destroys 100% of redeemed tokens for 98.5% of backing HYPE, strictly raising backing per remaining token.
            {floor?.address && <> Contract: <a href={addrUrl(floor.address)} target="_blank" rel="noreferrer">{fmt.short(floor.address)}</a>.</>}
          </p>
        </section>

        <section className="card" data-r>
          <h3>Sponsor credit pool</h3>
          <div className="live compact">
            <div><b>{fmt.wei(credit?.totalCollateralHype, 4)} HYPE</b><span>sponsor collateral locked</span></div>
            <div><b>{fmt.wei(credit?.totalDrawnHype, 4)} HYPE</b><span>currently drawn</span></div>
            <div><b>{credit?.lines.filter((x) => x.active).length ?? 0}</b><span>active lines ({fmt.wei(credit?.totalRepaidHype, 4)} repaid)</span></div>
          </div>
          <p className="fine">
            First-loss sponsor collateral underwrites compute credit lines for agents and traders. Overdue lines settle permissionlessly with a 1% keeper bounty.
            {credit?.address && <> Contract: <a href={addrUrl(credit.address)} target="_blank" rel="noreferrer">{fmt.short(credit.address)}</a>.</>}
          </p>
        </section>
      </div>

      <section className="card" data-r>
        <h3>On-chain events</h3>
        <div className="table">
          {(l?.events || []).map((e, i) => (
            <div className="tr" key={i}>
              <span className={'tag ' + e.kind.toLowerCase()}>{e.kind}</span>
              <a href={addrUrl(e.addr)} target="_blank" rel="noreferrer">{fmt.short(e.addr)}</a>
              <span>{eventSummary(e)}</span>
              <span className="at">{fmt.ago(e.at)}</span>
              <a href={txUrl(e.tx)} target="_blank" rel="noreferrer">tx</a>
            </div>
          ))}
          {l && l.events.length === 0 && <p className="empty">No on-chain events yet.</p>}
        </div>
      </section>
      <div className="two">
        <section className="card" data-r>
          <h3>kHYPE rate posts</h3>
          <div className="table">
            {(l?.rates || []).map((r, i) => <div className="tr" key={i}><span>{Number(r.rate).toFixed(9)}</span><span className="at">{fmt.ago(r.at)}</span>{r.tx && <a href={txUrl(r.tx)} target="_blank" rel="noreferrer">tx</a>}</div>)}
          </div>
          <p className="fine">Read from Kinetiq's StakingAccountant on HyperEVM and posted to Elysium. A rate below the last one stops harvests until it is reviewed.</p>
        </section>
        <section className="card" data-r>
          <h3>Hourly anchors</h3>
          <div className="table">
            {(l?.anchors || []).map((a, i) => <div className="tr" key={i}><span>{new Date(a.hour).toISOString().slice(5, 13).replace('T', ' ')}h</span><span>{a.rows} rows</span><code>{a.root.slice(0, 10)}…</code>{a.tx ? <a href={txUrl(a.tx)} target="_blank" rel="noreferrer">tx</a> : <span className="at">empty</span>}</div>)}
          </div>
        </section>
      </div>
    </div>
  )
}
