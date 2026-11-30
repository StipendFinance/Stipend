export type Stats = {
  hypeUsd: number; totalK?: string; harvestedHype?: string; advancedHype?: string; rate?: string; rateAt?: number
  rateDropped?: boolean; paused?: boolean; userCap?: string; totalCap?: string; maxAdvanceBps?: number
  floorReserveHype?: string; floorTokenBound?: boolean; floorEpochRemainingHype?: string
  creditCollateralHype?: string; creditDrawnHype?: string; creditRepaidHype?: string; creditLinesTotal?: number
  mandatesAnchored?: number
  depositors: number; earnedUsd: number; spentUsd: number; savedUsd?: number; refundedCalls?: number
  requests: number; tokens: number; requests24: number
  lastHarvest: string | null; block?: number
}
export type HolderProfile = {
  held: number; walletHeld: number; stakedHeld: number; bps: number; tier: number; tierName: string
  freeDailyUsd: number; freeDailyMicro: number; maxKeys: number; advanceCapBps: number
  customRouting: boolean; sponsorBoost: boolean; teamGate: boolean
}
export type Me = {
  addr: string | null; balanceUsd?: number; kBal?: string; principal?: string; debt?: string; maxAdvance?: string
  withdrawable?: string; wallet?: string; allowance?: string; hype?: string
  tier?: HolderProfile; freeUsedTodayUsd?: number; cacheSaved30Usd?: number
  ledger?: { id?: number; kind: string; usd: number; meta: Record<string, unknown>; at: string }[]
  daily?: { day: string; earned: number; spent: number }[]
}
export type Config = {
  chainId: number; rpc: string; explorer: string; vault: string; oracle: string
  floor?: string; creditPool?: string; mandateRegistry?: string; burnCredit?: string; stakeVault?: string
  khype: string; userShareBps: number; markupBps: number; burnBonusBps?: number; practiceModel: string
  token?: TokenMeta | null; ticker?: string; drops?: Record<string, string>; changelog?: ChangeItem[]
}
export type TokenMeta = { address: string; symbol: string; name: string; decimals: number; supply: string }
export type ChangeItem = { drop: number; slug: string; at: string; text: string }
export type Tier = { min: number; bps: number }
export type TokenPage = {
  token: TokenMeta | null; ticker: string; tiers: Tier[]; baseMarkupBps: number
  market: { priceUsd?: number | null; priceHype?: number | null; fdv?: number | null; liquidityUsd?: number | null; volume24?: number | null; change24?: number | null; url?: string | null } | null
  redemptions: { tx: string; burned: string; hype: string; at: string }[]
  feeds: { from: string; tx: string; hype: string; at: string }[]
  feeders: { addr: string; count: number; hype: string }[]
  markupFeeds: { day: string; markupUsd: number; hype: string; tx: string | null }[]
}
export type TierState = {
  held: number; walletHeld?: number; stakedHeld?: number; bps: number; tier: number; tierName?: string
  freeDailyUsd?: number; maxKeys?: number; advanceCapBps?: number; customRouting?: boolean
  sponsorBoost?: boolean; teamGate?: boolean
  live: boolean; tiers: Tier[]; baseBps: number; saved30Usd: number
}
export type BurnStats = {
  configured: boolean; address: string; token: string; bonusBps: number
  priceUsd: number; effectivePriceUsd: number; totalBurned: string; burnCount: number
  recent: { addr: string; tx: string; tokens: string; usd: number; at: string }[]
}
export type StakePosition = { id: number; amount: string; weight: string; unlockAt: number; tier: number; active: boolean }
export type StakeState = {
  configured: boolean; address?: string; token?: string; totalStaked?: string; totalStakedUsd?: number
  totalWeight?: string; totalRewardsDistributedHype?: string; totalRewardsDistributedUsd?: number; undistributedHype?: string
  tiers?: { tier: number; days: number; mult: string; multBps: number }[]
  user?: { staked: string; weight: string; pendingHype: string; pendingUsd: number; advanceMultiplierBps: number; positions: StakePosition[] }
}
export type CreditRequest = {
  id: number; borrower: string; amountHype: number; feeBps: number; periodDays: number
  purpose: string; status: string; lineId: number | null; created: string
  score: { repaidCount: number; defaultCount: number; scoreBps: number }
}
export type TeamWorkspace = {
  id: number; name: string; owner: string; poolBalanceUsd: number; created: string
  members: { addr: string; role: string; dailyCapUsd: number | null }[]
  keys: { id: number; name: string; prefix: string; paused: boolean; dailyCapUsd: number | null; spent30: number; calls: number }[]
}
export type FloorPoint = { hour: string; reserveHype: number; circulating: number; backingPerM: number; totalBurned: number; spotUsd: number | null; hypeUsd: number | null }
export type KeeperBoard = {
  vault: string | null; creditPool: string | null; rate: string; rateAt: number; rateDropped: boolean
  harvestable: { addr: string; surplusK: string; surplusHype: string }[]
  activeCreditLines: { id: number; sponsor: string; borrower: string; drawnHype: string; feeDueHype: string; dueAt: number; isOverdue: boolean; bountyHype: string }[]
  epochRemainingHype: string; nextEpochAt: number
}
export type VerifyProof = {
  id: number; addr: string; kind: string; usd: number; ref: string; at: string; hour: string; hourTimestamp: number
  leaf: string; leafHash: string; index: number; totalLeaves: number; proof: string[]; computedRoot: string
  anchored: boolean; anchorTx: string | null; anchoredRoot: string | null; matchesAnchor: boolean
}
export type YieldBoard = {
  khypeSupply: number; holders: number; hypeUsd: number; rate: number; earned24Usd: number; stipend24Usd: number
  chatUsd: number; chatModel: string; chats24: number; indexedTo?: number
  top: { addr: string; label: string | null; khype: number; earned24Usd: number; chats24: number }[]
}
export type WalletYield = {
  addr: string; label: string | null; khype: number; inStipend: number; hype: number
  earned24Usd: number; earned30Usd: number; yearUsd: number; chats24: number; chats30: number
  chatUsd: number; chatModel: string; creditsUsd: number; tier: { held: number; bps: number; tier: number } | null
}
export type SwapQuote = { to: string; value: string; data: string; out: string; minOut: string; impactBps: number; hook: string; slippageBps: number; tooBig: boolean }
export type AgentsBoard = {
  keys: number; active24: number; calls24: number; spend24Usd: number; calls: number; spendUsd: number; anchored: number
  rows: { key: string; anchored: boolean; mandateTx: string | null; lastUsed: string | null; calls24: number; spend24Usd: number; calls: number; spendUsd: number; model: string | null }[]
  models: { model: string; calls: number; usd: number }[]
}
export type Community = {
  live: boolean
  pools: { id: number; name: string; symbol: string; token: string; minBalance: number; dailyUsd: number; budgetLeftUsd: number; claimsToday: number; fundedTx: string | null; held?: number; eligible?: boolean; claimedToday?: boolean }[]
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
  prompt_tokens?: number; completion_tokens?: number; markup_bps?: number
  cached_tokens?: number; cache_saved_usd?: number; cache_hit?: boolean; free_stipend?: boolean
  zdr_verified?: boolean; web_search?: boolean; latency_ms?: number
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
