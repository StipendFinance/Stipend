import { useCallback, useEffect, useState } from 'react'
import { encodeFunctionData, type Hex } from 'viem'
import { api, fmt, type KeeperBoard } from '../api'
import { addrUrl, creditPoolAbi, txUrl, vaultAbi } from '../chain'
import { useReveal } from '../motion'
import { useWallet } from '../wallet-ctx'

export default function Keepers() {
  const w = useWallet()
  const [b, setB] = useState<KeeperBoard | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; t: string; tx?: string } | null>(null)

  const load = useCallback(() => {
    api<KeeperBoard>('/keepers').then(setB).catch(() => {})
  }, [])
  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t) }, [load])
  useReveal(!!b)

  async function harvestAll() {
    if (!b?.vault || !b.harvestable.length) return
    if (!w.address) return w.connect()
    setBusy('harvest'); setMsg(null)
    try {
      const addrs = b.harvestable.slice(0, 30).map((x) => x.addr as Hex)
      const tx = await w.send({ to: b.vault as Hex, data: encodeFunctionData({ abi: vaultAbi, functionName: 'harvest', args: [addrs] }) })
      setMsg({ ok: true, t: `Harvested ${addrs.length} accounts. 90% credited to depositors, 10% routed toward the $STIPEND floor.`, tx })
      setTimeout(load, 3500)
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } finally { setBusy('') }
  }

  async function settleDefault(id: number) {
    if (!b?.creditPool) return
    if (!w.address) return w.connect()
    setBusy(`settle-${id}`); setMsg(null)
    try {
      const tx = await w.send({ to: b.creditPool as Hex, data: encodeFunctionData({ abi: creditPoolAbi, functionName: 'settleDefault', args: [BigInt(id)] }) })
      setMsg({ ok: true, t: `Settled overdue line #${id} and claimed 1% HYPE keeper bounty.`, tx })
      setTimeout(load, 3500)
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } finally { setBusy('') }
  }

  const minsLeft = b ? Math.max(0, Math.round((b.nextEpochAt * 1000 - Date.now()) / 60000)) : 0

  return (
    <div className="stack">
      <section className="card" data-r>
        <h2 className="serif">Browser keeper console</h2>
        <p className="lead">Stipend vault harvests and overdue credit-line settlements are permissionless. Run a harvest batch directly from your browser wallet to feed the $STIPEND floor, or settle overdue sponsor lines to claim the 1% HYPE keeper bounty (up to 0.05 HYPE).</p>
        <div className="live">
          <div><b>{b?.harvestable.length ?? 0}</b><span>accounts with ready yield</span></div>
          <div><b>{b?.activeCreditLines.filter((x) => x.isOverdue).length ?? 0}</b><span>overdue bounty lines</span></div>
          <div><b>{fmt.wei(b?.epochRemainingHype, 4)} HYPE</b><span>floor redemption open this hour</span></div>
          <div><b>{minsLeft} min</b><span>until next floor epoch reset</span></div>
        </div>
        {msg && <p className={'msg ' + (msg.ok ? 'ok' : 'bad')}>{msg.t} {msg.tx && <a href={txUrl(msg.tx)} target="_blank" rel="noreferrer">View tx</a>}</p>}
      </section>

      <div className="two">
        <section className="card" data-r>
          <div className="card-h">
            <h3>Ready vault harvests</h3>
            <button className="btn sm" disabled={!!busy || !(b?.harvestable.length)} onClick={harvestAll}>
              {busy === 'harvest' ? 'Harvesting…' : `Harvest batch (${b?.harvestable.length ?? 0})`}
            </button>
          </div>
          <div className="table">
            {(b?.harvestable ?? []).map((x) => (
              <div className="tr" key={x.addr}>
                <a href={addrUrl(x.addr)} target="_blank" rel="noreferrer">{fmt.short(x.addr)}</a>
                <span>{fmt.wei(x.surplusK, 6)} kHYPE</span>
                <b>{fmt.wei(x.surplusHype, 6)} HYPE</b>
              </div>
            ))}
            {b && b.harvestable.length === 0 && <p className="empty">All vault depositors are freshly harvested at the current kHYPE rate.</p>}
          </div>
        </section>

        <section className="card" data-r>
          <h3>Sponsor credit lines &amp; bounties</h3>
          <div className="table">
            {(b?.activeCreditLines ?? []).map((ln) => (
              <div className="tr" key={ln.id}>
                <span className={'tag ' + (ln.isOverdue ? 'usage' : 'yield')}>#{ln.id} {ln.isOverdue ? 'overdue' : 'active'}</span>
                <span>{fmt.wei(ln.drawnHype, 4)} HYPE drawn</span>
                <span className="at">bounty {fmt.wei(ln.bountyHype, 5)} HYPE</span>
                {ln.isOverdue && (
                  <button className="btn sm" disabled={!!busy} onClick={() => settleDefault(ln.id)}>Claim bounty</button>
                )}
              </div>
            ))}
            {b && b.activeCreditLines.length === 0 && <p className="empty">No drawn sponsor credit lines active right now.</p>}
          </div>
        </section>
      </div>
    </div>
  )
}
