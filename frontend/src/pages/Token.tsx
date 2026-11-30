import { useCallback, useEffect, useState } from 'react'
import { encodeFunctionData, formatUnits, maxUint256, parseEther, parseUnits, type Hex } from 'viem'
import { api, fmt, type BurnStats, type FloorPoint, type FloorState, type StakeState, type TierState, type TokenPage } from '../api'
import { addrUrl, burnCreditAbi, erc20, floorAbi, pub, stakeVaultAbi, txUrl } from '../chain'
import { useDrops } from '../drops'
import { useReveal } from '../motion'
import { useSession } from '../session'
import { useWallet } from '../wallet-ctx'
import { RebatePotCard } from '../components/RebatePotCard'

type Msg = { ok: boolean; t: string; tx?: string } | null
const hype = (s?: string) => (s ? Number(BigInt(s)) / 1e18 : 0)

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <button className="btn ghost sm" onClick={() => { navigator.clipboard?.writeText(text); setDone(true); setTimeout(() => setDone(false), 1400) }}>
      {done ? 'Copied' : 'Copy'}
    </button>
  )
}

function FloorChart({ points }: { points: FloorPoint[] }) {
  if (!points.length) return <p className="empty">Hourly floor snapshots accumulate here automatically.</p>
  const max = Math.max(0.000001, ...points.map((p) => p.backingPerM))
  return (
    <div className="bars" aria-label="Floor backing per 1M $STIPEND over time">
      {points.slice(-48).map((p) => (
        <div key={p.hour} className="bar" title={`${p.hour.slice(5, 16)}: ${p.backingPerM.toFixed(6)} HYPE / 1M · reserve ${p.reserveHype.toFixed(4)} HYPE`}>
          <i className="e" style={{ height: `${Math.max(8, (p.backingPerM / max) * 100)}%` }} />
        </div>
      ))}
    </div>
  )
}

export default function Token() {
  const d = useDrops(); const w = useWallet(); const s = useSession()
  const [t, setT] = useState<TokenPage | null>(null)
  const [floor, setFloor] = useState<FloorState | null>(null)
  const [tier, setTier] = useState<TierState | null>(null)
  const [burnStats, setBurnStats] = useState<BurnStats | null>(null)
  const [stake, setStake] = useState<StakeState | null>(null)
  const [history, setHistory] = useState<FloorPoint[]>([])
  const [held, setHeld] = useState<bigint>(0n)
  const [burnAmt, setBurnAmt] = useState('')
  const [burnQuote, setBurnQuote] = useState<bigint | null>(null)
  const [creditBurnAmt, setCreditBurnAmt] = useState('')
  const [stakeAmt, setStakeAmt] = useState('')
  const [stakeTier, setStakeTier] = useState<number>(1)
  const [feedAmt, setFeedAmt] = useState('')
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState<Msg>(null)
  const tok = t?.token
  const dec = tok?.decimals ?? 18

  const load = useCallback(() => {
    api<TokenPage>('/token').then(setT).catch(() => {})
    api<FloorState>('/floor').then(setFloor).catch(() => {})
    api<BurnStats>('/burn/stats').then(setBurnStats).catch(() => {})
    api<StakeState>('/stake' + (w.address ? '?addr=' + w.address : '')).then(setStake).catch(() => {})
    api<{ points: FloorPoint[] }>('/floor/history').then((r) => setHistory(r.points)).catch(() => {})
    if (w.address) api<TierState>('/tier?addr=' + w.address).then(setTier).catch(() => {})
  }, [w.address])

  useEffect(() => { load(); const i = setInterval(load, 20000); return () => clearInterval(i) }, [load])
  useEffect(() => {
    if (!tok || !w.address) return
    pub.readContract({ address: tok.address as Hex, abi: erc20, functionName: 'balanceOf', args: [w.address as Hex] }).then(setHeld).catch(() => {})
  }, [tok, w.address, msg])
  useEffect(() => {
    setBurnQuote(null)
    if (!floor?.address || !floor.tokenBound) return
    let amt: bigint
    try { amt = parseUnits(burnAmt || '0', dec) } catch { return }
    if (amt <= 0n) return
    const id = setTimeout(() => {
      pub.readContract({ address: floor.address as Hex, abi: floorAbi, functionName: 'quoteRedeem', args: [amt] })
        .then(([out]) => setBurnQuote(out)).catch(() => {})
    }, 250)
    return () => clearTimeout(id)
  }, [burnAmt, floor, dec])
  useReveal(!!t && d.ready)

  const px = s.stats?.hypeUsd ?? (floor?.reserveHype && floor.reserveHype !== '0' ? (floor.reserveUsd ?? 0) / hype(floor.reserveHype) : 0)
  const backing = floor?.backingPerToken ? Number(BigInt(floor.backingPerToken)) / 1e18 : 0
  const floorUsd = backing * px
  const mkt = t?.market
  const creditBurnVal = Number(creditBurnAmt) || 0
  const creditBurnUsd = creditBurnVal * (burnStats?.effectivePriceUsd ?? (mkt?.priceUsd ?? 0.000025) * 1.1)

  async function ensureApprove(spender: Hex, amt: bigint) {
    if (!tok || !w.address) return
    const allow = await pub.readContract({ address: tok.address as Hex, abi: erc20, functionName: 'allowance', args: [w.address as Hex, spender] })
    if (allow < amt) {
      await w.send({ to: tok.address as Hex, data: encodeFunctionData({ abi: erc20, functionName: 'approve', args: [spender, maxUint256] }) })
    }
  }

  async function burn() {
    if (!tok || !floor?.address) return
    setMsg(null)
    let amt: bigint
    try { amt = parseUnits(burnAmt || '0', dec) } catch { return setMsg({ ok: false, t: 'Enter an amount.' }) }
    if (amt <= 0n) return setMsg({ ok: false, t: 'Enter an amount.' })
    if (amt > held) return setMsg({ ok: false, t: `You hold ${fmt.num(Number(formatUnits(held, dec)), 2)} ${d.ticker}.` })
    if (!burnQuote) return setMsg({ ok: false, t: 'No HYPE available for that amount this hour.' })
    try {
      setBusy('burn')
      await ensureApprove(floor.address as Hex, amt)
      const tx = await w.send({ to: floor.address as Hex, data: encodeFunctionData({ abi: floorAbi, functionName: 'redeem', args: [amt, burnQuote * 99n / 100n] }) })
      setMsg({ ok: true, t: `Burned ${burnAmt} ${d.ticker} for ${fmt.wei(burnQuote.toString(), 5)} HYPE.`, tx }); setBurnAmt(''); load()
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } finally { setBusy('') }
  }

  async function burnForCredits() {
    if (!tok || !burnStats?.address) return
    setMsg(null)
    let amt: bigint
    try { amt = parseUnits(creditBurnAmt || '0', dec) } catch { return setMsg({ ok: false, t: 'Enter an amount.' }) }
    if (amt <= 0n) return setMsg({ ok: false, t: 'Enter an amount.' })
    if (amt > held) return setMsg({ ok: false, t: `You hold ${fmt.num(Number(formatUnits(held, dec)), 2)} ${d.ticker}.` })
    try {
      setBusy('burnCredit')
      await ensureApprove(burnStats.address as Hex, amt)
      const tx = await w.send({ to: burnStats.address as Hex, data: encodeFunctionData({ abi: burnCreditAbi, functionName: 'burnForCredits', args: [amt] }) })
      setMsg({ ok: true, t: `Burned ${creditBurnAmt} ${d.ticker} permanently. About ${fmt.usd(creditBurnUsd, 3)} in AI credits (110% bonus) lands within 20s.`, tx })
      setCreditBurnAmt('')
      setTimeout(() => { load(); s.refresh() }, 5000)
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } finally { setBusy('') }
  }

  async function stakeTokens() {
    if (!tok || !stake?.address) return
    setMsg(null)
    let amt: bigint
    try { amt = parseUnits(stakeAmt || '0', dec) } catch { return setMsg({ ok: false, t: 'Enter an amount.' }) }
    if (amt <= 0n) return setMsg({ ok: false, t: 'Enter an amount.' })
    if (amt > held) return setMsg({ ok: false, t: `You hold ${fmt.num(Number(formatUnits(held, dec)), 2)} ${d.ticker}.` })
    try {
      setBusy('stake')
      await ensureApprove(stake.address as Hex, amt)
      const tx = await w.send({ to: stake.address as Hex, data: encodeFunctionData({ abi: stakeVaultAbi, functionName: 'stake', args: [amt, stakeTier] }) })
      setMsg({ ok: true, t: `Staked ${stakeAmt} ${d.ticker}. Staked tokens count toward all holder tiers, 3x advances, and HYPE fee rewards.`, tx })
      setStakeAmt('')
      setTimeout(() => { load(); s.refresh() }, 4000)
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } finally { setBusy('') }
  }

  async function unstakePos(posId: number) {
    if (!stake?.address) return
    setBusy(`unstake-${posId}`); setMsg(null)
    try {
      const tx = await w.send({ to: stake.address as Hex, data: encodeFunctionData({ abi: stakeVaultAbi, functionName: 'unstake', args: [BigInt(posId)] }) })
      setMsg({ ok: true, t: `Unstaked lock position #${posId}.`, tx }); setTimeout(load, 4000)
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } finally { setBusy('') }
  }

  async function claimRewards(toCredits: boolean) {
    if (!stake?.address) return
    setBusy(toCredits ? 'claimCredits' : 'claimHype'); setMsg(null)
    try {
      const fn = toCredits ? 'claimToCredits' : 'claim'
      const tx = await w.send({ to: stake.address as Hex, data: encodeFunctionData({ abi: stakeVaultAbi, functionName: fn }) })
      setMsg({ ok: true, t: toCredits ? 'Staking rewards routed straight into your Stipend AI credits.' : 'Claimed HYPE staking rewards to your wallet.', tx })
      setTimeout(() => { load(); s.refresh() }, 4000)
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } finally { setBusy('') }
  }

  async function feed() {
    if (!floor?.address) return
    setMsg(null)
    let v: bigint
    try { v = parseEther(feedAmt || '0') } catch { return setMsg({ ok: false, t: 'Enter an amount of HYPE.' }) }
    if (v <= 0n) return setMsg({ ok: false, t: 'Enter an amount of HYPE.' })
    try {
      setBusy('feed')
      const tx = await w.send({ to: floor.address as Hex, data: encodeFunctionData({ abi: floorAbi, functionName: 'depositReserve' }), value: v })
      setMsg({ ok: true, t: `${feedAmt} HYPE added to the floor. It can never be withdrawn.`, tx }); setFeedAmt(''); load()
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) } finally { setBusy('') }
  }

  const needWallet = !w.address ? <button className="btn wide" onClick={w.connect}>Connect a wallet</button> : null
  const nowSec = Math.floor(Date.now() / 1000)

  return (
    <div className="stack">
      <section className="card token-hero" data-r>
        <div className="th-top">
          <div>
            <h2 className="serif">{d.ticker}</h2>
            <p className="lead">Hold for 0% wholesale AI and daily free frontier models. Burn for 110% instant AI credits or 98.5% of the HYPE floor. Stake for streaming HYPE fees, 3x day-one advances, and Team workspaces.</p>
          </div>
          <div className="row">
            {tok && <a className="btn ghost sm" href={`https://montramarkets.xyz/token/${tok.address}`} target="_blank" rel="noreferrer">Montra</a>}
            {mkt?.url && <a className="btn sm" href={mkt.url} target="_blank" rel="noreferrer">DexScreener</a>}
          </div>
        </div>
        {tok ? (
          <div className="ca">
            <span>CA</span><code>{tok.address}</code><Copy text={tok.address} />
            <a href={addrUrl(tok.address)} target="_blank" rel="noreferrer">explorer</a>
          </div>
        ) : <div className="ca"><span>CA</span><code>(CA)</code></div>}
        <div className="live">
          <div><b>{mkt?.priceUsd ? '$' + mkt.priceUsd.toPrecision(3) : '·'}</b><span>price{mkt?.change24 != null ? ` · ${mkt.change24 > 0 ? '+' : ''}${mkt.change24.toFixed(1)}% 24h` : ''}</span></div>
          <div><b>{mkt?.fdv ? fmt.usd(mkt.fdv, 0) : '·'}</b><span>FDV</span></div>
          <div><b>{fmt.wei(floor?.reserveHype, 3)}</b><span>HYPE in the floor ({fmt.usd(floor?.reserveUsd ?? 0)})</span></div>
          <div><b>{floorUsd ? fmt.usd(floorUsd * 1e6, floorUsd * 1e6 < 1 ? 4 : 2) : '·'}</b><span>floor per 1M {d.ticker}{mkt?.priceUsd && floorUsd ? ` · ${(floorUsd / mkt.priceUsd * 100).toFixed(2)}% of price` : ''}</span></div>
        </div>
      </section>

      {msg && <p className={'msg ' + (msg.ok ? 'ok' : 'bad')}>{msg.t} {msg.tx && <a href={txUrl(msg.tx)} target="_blank" rel="noreferrer">View tx</a>}</p>}

      <section className="card" data-r>
        <div className="card-h">
          <h3>{d.ticker} Holder Utility Tiers (wallet + staked combined)</h3>
          {tier && w.address && <span className="tag yield">{tier.tierName || `Tier ${tier.tier}`} · {tier.bps / 100}% markup</span>}
        </div>
        <div className="tiers four">
          <div className={'tier' + (tier && tier.tier === 0 ? ' on' : '')}>
            <b>8%</b><span>Base · &lt;100k</span><em>20 keys · 1x advance</em>
          </div>
          <div className={'tier' + (tier && tier.tier === 1 ? ' on' : '')}>
            <b>4%</b><span>Holder · 100k+</span><em>40 keys · 2x advance if staked</em>
          </div>
          <div className={'tier' + (tier && tier.tier === 2 ? ' on' : '')}>
            <b>0%</b><span>Wholesale · 500k+</span><em>$0.25/day free frontier · custom failover · 3x advance</em>
          </div>
          <div className={'tier' + (tier && tier.tier === 3 ? ' on' : '')}>
            <b>0%</b><span>Patron · 2M+</span><em>$1.00/day free frontier · 100 keys · Team gate at 1M staked</em>
          </div>
        </div>
        {tier && w.address && (
          <p className="fine">
            Combined balance: <b>{fmt.num(tier.held, 0)} {d.ticker}</b> ({fmt.num(tier.walletHeld ?? 0, 0)} wallet + {fmt.num(tier.stakedHeld ?? 0, 0)} staked).
            Saved {fmt.usd(tier.saved30Usd, 4)} in markup over the last 30 days.
          </p>
        )}
      </section>

      <div className="two">
        <section className="card" data-r>
          <div className="card-h">
            <h3>Burn {d.ticker} for 110% AI Credits</h3>
            {burnStats?.address && <a href={addrUrl(burnStats.address)} target="_blank" rel="noreferrer">BurnCredit</a>}
          </div>
          <p className="hint">No kHYPE? Permanently burn {d.ticker} to the dead address and receive 110% of spot USD value as instant credits for Claude, GPT, Gemini, and Claude Code.</p>
          <div className="amount">
            <input inputMode="decimal" placeholder="0" value={creditBurnAmt} onChange={(e) => setCreditBurnAmt(e.target.value.replace(/[^0-9.]/g, ''))} aria-label={`Burn ${d.ticker} for AI credits`} />
            <span className="unit">{d.ticker}</span>
            {held > 0n && <button className="max" onClick={() => setCreditBurnAmt(formatUnits(held, dec))}>Max</button>}
          </div>
          <div className="quote">
            <span>Instant AI credits (+10% bonus)</span><b>{creditBurnVal > 0 ? fmt.usd(creditBurnUsd, 4) : '·'}</b>
            <span>Total burned via BurnCredit</span><b>{fmt.wei(burnStats?.totalBurned, 0)} {d.ticker}</b>
            <span>Wallet balance</span><b>{fmt.num(Number(formatUnits(held, dec)), 0)} {d.ticker}</b>
          </div>
          {needWallet || <button className="btn wide" onClick={burnForCredits} disabled={!!busy || !burnStats?.configured}>{busy === 'burnCredit' ? 'Check wallet…' : `Burn ${d.ticker} for Credits`}</button>}
        </section>

        <section className="card" data-r>
          <div className="card-h">
            <h3>Burn {d.ticker} for Floor HYPE</h3>
            {floor?.address && <a href={addrUrl(floor.address)} target="_blank" rel="noreferrer">FloorTreasury</a>}
          </div>
          <p className="hint">Send {d.ticker} to the dead address and take 98.5% of its share of FloorTreasury in native HYPE. Every burn raises the backing of every token left.</p>
          <div className="amount">
            <input inputMode="decimal" placeholder="0" value={burnAmt} onChange={(e) => setBurnAmt(e.target.value.replace(/[^0-9.]/g, ''))} aria-label={`Burn ${d.ticker} for floor HYPE`} />
            <span className="unit">{d.ticker}</span>
            {held > 0n && <button className="max" onClick={() => setBurnAmt(formatUnits(held, dec))}>Max</button>}
          </div>
          <div className="quote">
            <span>You get</span><b>{burnQuote != null ? `${fmt.wei(burnQuote.toString(), 6)} HYPE` : '·'}</b>
            <span>Open this hour</span><b>{fmt.wei(floor?.epochRemainingHype, 4)} HYPE</b>
            <span>Wallet balance</span><b>{fmt.num(Number(formatUnits(held, dec)), 0)} {d.ticker}</b>
          </div>
          {needWallet || <button className="btn ghost wide" onClick={burn} disabled={!!busy || !floor?.tokenBound}>{busy === 'burn' ? 'Check wallet…' : 'Burn for Floor HYPE'}</button>}
        </section>
      </div>

      {stake?.configured && (
        <section className="card" data-r>
          <div className="card-h">
            <h3>Stake {d.ticker} (Non-Inflationary Fee Vault)</h3>
            {stake.address && <a href={addrUrl(stake.address)} target="_blank" rel="noreferrer">StipendStake</a>}
          </div>
          <p className="hint">Lock {d.ticker} for 7d (1.0x), 30d (1.5x), or 90d (2.5x) weight. Real protocol HYPE fees stream pro-rata to stakers. Claim as native HYPE or convert directly into AI credits. Staked tokens count toward all Holder Tiers, 2x to 3x day-one advances, 40% sponsor boost (250k+), and Team workspaces (1M+).</p>
          <div className="live compact">
            <div><b>{fmt.wei(stake.totalStaked, 0)}</b><span>total {d.ticker} staked ({fmt.usd(stake.totalStakedUsd ?? 0, 0)})</span></div>
            <div><b>{fmt.wei(stake.totalRewardsDistributedHype, 4)} HYPE</b><span>real fees distributed</span></div>
            <div><b>{stake.user ? `${(stake.user.advanceMultiplierBps / 100).toFixed(0)}x` : '1x'}</b><span>your advance cap multiplier</span></div>
          </div>
          <div className="two" style={{ marginTop: 14 }}>
            <div>
              <div className="tabs small">
                {(stake.tiers ?? []).map((x) => (
                  <button key={x.tier} className={stakeTier === x.tier ? 'on' : ''} onClick={() => setStakeTier(x.tier)}>
                    {x.days}d · {x.mult}
                  </button>
                ))}
              </div>
              <div className="amount">
                <input inputMode="decimal" placeholder="100000" value={stakeAmt} onChange={(e) => setStakeAmt(e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Stake amount" />
                <span className="unit">{d.ticker}</span>
                {held > 0n && <button className="max" onClick={() => setStakeAmt(formatUnits(held, dec))}>Max</button>}
              </div>
              <div style={{ height: 12 }} />
              {needWallet || <button className="btn wide" onClick={stakeTokens} disabled={!!busy}>{busy === 'stake' ? 'Check wallet…' : `Lock & Stake ${d.ticker}`}</button>}
            </div>
            <div>
              <div className="quote" style={{ marginTop: 0 }}>
                <span>Your staked balance</span><b>{fmt.wei(stake.user?.staked, 0)} {d.ticker}</b>
                <span>Pending HYPE rewards</span><b>{fmt.wei(stake.user?.pendingHype, 6)} HYPE ({fmt.usd(stake.user?.pendingUsd ?? 0, 3)})</b>
              </div>
              <div className="row">
                <button className="btn sm" disabled={!!busy || !stake.user || stake.user.pendingHype === '0'} onClick={() => claimRewards(true)}>Claim as AI Credits</button>
                <button className="btn ghost sm" disabled={!!busy || !stake.user || stake.user.pendingHype === '0'} onClick={() => claimRewards(false)}>Claim HYPE</button>
              </div>
              <div className="table" style={{ marginTop: 12 }}>
                {(stake.user?.positions ?? []).map((p) => {
                  const unlocked = nowSec >= p.unlockAt
                  return (
                    <div className="tr" key={p.id}>
                      <span className="tag yield">#{p.id} · {p.tier === 2 ? '90d' : p.tier === 1 ? '30d' : '7d'}</span>
                      <b>{fmt.wei(p.amount, 0)} {d.ticker}</b>
                      <span className="at">{unlocked ? 'Unlocked' : `unlocks ${new Date(p.unlockAt * 1000).toLocaleDateString()}`}</span>
                      {unlocked && <button className="btn ghost sm" disabled={!!busy} onClick={() => unstakePos(p.id)}>Unstake</button>}
                    </div>
                  )
                })}
                {stake.user && stake.user.positions.length === 0 && <p className="empty">No active lock positions yet.</p>}
              </div>
            </div>
          </div>
        </section>
      )}

      <div className="two">
        <section className="card" data-r>
          <div className="card-h"><h3>Floor backing per 1M {d.ticker}</h3><span className="fine" style={{ margin: 0 }}>hourly snapshots</span></div>
          <FloorChart points={history} />
        </section>

        {d.live(3) && (
          <section className="card" data-r>
            <h3>Feed the floor</h3>
            <p className="hint">Half of gateway markups, 10% of harvests, and 75% of sponsor interest feed FloorTreasury. Anyone can add HYPE directly too.</p>
            <div className="amount">
              <input inputMode="decimal" placeholder="0" value={feedAmt} onChange={(e) => setFeedAmt(e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Amount of HYPE" />
              <span className="unit">HYPE</span>
            </div>
            <div style={{ height: 12 }} />
            {needWallet || <button className="btn wide" onClick={feed} disabled={!!busy}>{busy === 'feed' ? 'Check wallet…' : 'Add HYPE to the floor'}</button>}
          </section>
        )}
      </div>

      <RebatePotCard />

      <section className="card" data-r>
        <h3>Floor &amp; Burn activity</h3>
        <div className="table">
          {[
            ...(t?.redemptions ?? []).map((r) => ({ at: r.at, tx: r.tx, kind: 'burn', text: `${fmt.num(Number(formatUnits(BigInt(r.burned || '0'), dec)), 0)} ${d.ticker} burned for ${fmt.wei(r.hype, 5)} HYPE` })),
            ...(burnStats?.recent ?? []).map((b) => ({ at: b.at, tx: b.tx, kind: 'burn', text: `${fmt.num(Number(formatUnits(BigInt(b.tokens || '0'), dec)), 0)} ${d.ticker} burned for ${fmt.usd(b.usd, 3)} AI credits` })),
            ...(t?.feeds ?? []).map((f) => ({ at: f.at, tx: f.tx, kind: 'feed', text: `${fmt.wei(f.hype, 5)} HYPE into the floor from ${fmt.short(f.from)}` })),
          ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 20).map((e, i) => (
            <div className="tr" key={i}><span className={'tag ' + (e.kind === 'burn' ? 'usage' : 'yield')}>{e.kind}</span><span /><span>{e.text}</span><span className="at">{fmt.ago(e.at)}</span><a href={txUrl(e.tx)} target="_blank" rel="noreferrer">tx</a></div>
          ))}
          {t && t.redemptions.length + t.feeds.length + (burnStats?.recent.length ?? 0) === 0 && <p className="empty">Burns and floor deposits land here as they happen on Elysium.</p>}
        </div>
      </section>
    </div>
  )
}
