export type Stats = {
  hypeUsd: number; totalK?: string; harvestedHype?: string; advancedHype?: string; rate?: string; rateAt?: number
  rateDropped?: boolean; paused?: boolean; userCap?: string; totalCap?: string; maxAdvanceBps?: number
  floorReserveHype?: string; floorTokenBound?: boolean; floorEpochRemainingHype?: string
  creditCollateralHype?: string; creditDrawnHype?: string; creditRepaidHype?: string; creditLinesTotal?: number
  mandatesAnchored?: number
  depositors: number; earnedUsd: number; spentUsd: number; savedUsd?: number; refundedCalls?: number
  requests: number; tokens: number; requests24: number
  lastHarvest: string | null
}
export type Me = {
  addr: string | null; balanceUsd?: number; kBal?: string; principal?: string; debt?: string; maxAdvance?: string
  withdrawable?: string; wallet?: string; allowance?: string; hype?: string
  ledger?: { kind: string; usd: number; meta: Record<string, unknown>; at: string }[]
  daily?: { day: string; earned: number; spent: number }[]
}
export type Config = {
  chainId: number; rpc: string; explorer: string; vault: string; oracle: string
  floor?: string; creditPool?: string; mandateRegistry?: string
  khype: string; userShareBps: number; markupBps: number; practiceModel: string
}
export type Model = { id: string; name: string; context: number; in_per_m: number; out_per_m: number }
export type CreditLine = {
  id: number; sponsor: string; borrower: string; limitHype: string; collateralHype: string
  drawnHype: string; feeDueHype: string; feeBps: number; periodSec: number; dueAt: number; active: boolean
  borrowerScore: { repaidCount: number; repaidHype: string; defaultCount: number; scoreBps: number }
}
export type CreditState = {
  configured: boolean; address?: string; totalCollateralHype?: string; totalDrawnHype?: string
  totalRepaidHype?: string; totalFeesToTreasuryHype?: string; lines: CreditLine[]
  score?: { repaidCount: number; repaidHype: string; defaultCount: number; scoreBps: number } | null
}
export type FloorState = {
  configured: boolean; address?: string; reserveHype?: string; reserveUsd?: number
  redeemBps?: number; epochCapBps?: number; epochRemainingHype?: string; tokenBound?: boolean
  token?: string | null; backingPerToken?: string; totalDepositedHype?: string
  totalRedeemedHype?: string; totalBurnedTokens?: string
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch('/api' + path, { credentials: 'include', ...init, headers: { 'content-type': 'application/json', ...(init?.headers || {}) } })
  if (!r.ok) {
    let msg = r.statusText
    try { const j = await r.json(); msg = j.detail || j.error?.message || msg } catch { /* plain error */ }
    throw new Error(msg)
  }
  return r.json()
}

export const fmt = {
  usd: (v: number, d = 2) => '$' + v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }),
  num: (v: number, d = 0) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }),
  wei: (s: string | undefined, d = 4) => s ? (Number(BigInt(s) / 10n ** 10n) / 1e8).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) }) : '0',
  short: (a: string) => a.slice(0, 6) + '…' + a.slice(-4),
  ago: (iso: string | number) => {
    const t = typeof iso === 'number' ? iso * 1000 : Date.parse(iso)
    const s = Math.max(0, (Date.now() - t) / 1000)
    if (s < 60) return `${Math.round(s)} s ago`
    if (s < 3600) return `${Math.round(s / 60)} min ago`
    if (s < 86400) return `${Math.round(s / 3600)} h ago`
    return `${Math.round(s / 86400)} d ago`
  },
}

export type StreamUsage = {
  cost_usd?: number; saved_usd?: number; routed_model?: string; escrow_checked?: boolean
  prompt_tokens?: number; completion_tokens?: number
}

/** read an SSE chat stream from our API; calls onText for each delta, returns the final usage */
export async function streamChat(path: string, body: unknown, onText: (t: string) => void, signal?: AbortSignal) {
  const r = await fetch('/api' + path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal })
  if (!r.ok || !r.body) {
    let msg = r.statusText
    try { const j = await r.json(); msg = j.detail || j.error?.message || msg } catch { /* plain */ }
    throw new Error(msg)
  }
  const rd = r.body.getReader(); const dec = new TextDecoder()
  let buf = '', usage: StreamUsage | null = null
  for (;;) {
    const { value, done } = await rd.read(); if (done) break
    buf += dec.decode(value, { stream: true })
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 2)
      if (!line.startsWith('data:')) continue
      const p = line.slice(5).trim(); if (p === '[DONE]') continue
      try {
        const j = JSON.parse(p)
        if (j.error) throw new Error(j.error.message?.slice(0, 200) || 'model error')
        const d = j.choices?.[0]?.delta?.content; if (d) onText(d)
        if (j.usage) usage = j.usage
      } catch (e) { if (e instanceof Error && !(e instanceof SyntaxError)) throw e }
    }
  }
  return usage
}
