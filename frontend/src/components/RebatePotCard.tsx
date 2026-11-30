import { useEffect, useState } from 'react'
import { api, fmt } from '../api'

type RebateResp = {
  weekStart: string; potUsd: number; marginUsd: number
  shareOfNonHolderMarginPct: number; nextPayoutAt: string; countdownSec: number
  user: { signedIn: boolean; weeklySpendUsd: number; stakedTokens: number; estimatedRebateUsd: number }
  epochs: { weekStart: string; potUsd: number; marginUsd: number; distributed: boolean }[]
}

export function RebatePotCard() {
  const [r, setR] = useState<RebateResp | null>(null)
  useEffect(() => {
    api<RebateResp>('/rebate').then(setR).catch(() => {})
  }, [])
  if (!r) return null
  const days = Math.floor(r.countdownSec / 86400)
  const hrs = Math.floor((r.countdownSec % 86400) / 3600)

  return (
    <section className="card" data-r>
      <div className="card-h">
        <h3>Weekly AI Bill Rebate Pot</h3>
        <span className="pill-tag">{r.shareOfNonHolderMarginPct}% OF NON-HOLDER MARGIN</span>
      </div>
      <p className="hint">
        Every Sunday 00:00 UTC, 25% of non-holder 8% gateway margin rebates active $STIPEND stakers pro-rata by StipendStake lock weight (1x / 1.5x / 2.5x) and verified compute usage, capped at 100% of your weekly AI bill.
      </p>
      <div className="live mt-10">
        <div><b>{fmt.usd(r.potUsd, 4)}</b><span>this week's rebate pot</span></div>
        <div><b>{days}d {hrs}h</b><span>until Sunday settlement</span></div>
        <div><b>{fmt.usd(r.user.weeklySpendUsd, 4)}</b><span>your weekly AI spend</span></div>
        <div><b>{fmt.usd(r.user.estimatedRebateUsd, 4)}</b><span>your projected rebate</span></div>
      </div>
    </section>
  )
}
