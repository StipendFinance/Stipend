// A browser-only account for trying Stipend without a wallet. Uses the live rate and HYPE price.
export type P = { wallet: number; kBal: number; principal: number; debt: number; credits: number; rate: number; days: number; log: { t: string; d: string; v: number }[] }
const KEY = 'stipend.practice'
export const APR = 0.02
export function load(rate: number): P {
  try { const p = JSON.parse(localStorage.getItem(KEY) || ''); if (p && typeof p.kBal === 'number') return p } catch { /* fresh */ }
  return { wallet: 25, kBal: 0, principal: 0, debt: 0, credits: 0, rate, days: 0, log: [] }
}
export function save(p: P) { localStorage.setItem(KEY, JSON.stringify(p)) }
export function reset(rate: number) { localStorage.removeItem(KEY); return load(rate) }
export function surplus(p: P) { const need = p.principal / p.rate; return Math.max(0, p.kBal - need) }
export function harvest(p: P, hypeUsd: number, share = 0.9): P {
  const s = surplus(p); if (s <= 0) return p
  const v = s * p.rate; const repaid = Math.min(v, p.debt); const net = v - repaid
  return { ...p, kBal: p.kBal - s, debt: p.debt - repaid, credits: p.credits + net * hypeUsd * share,
    log: [{ t: 'yield', d: `${v.toFixed(5)} HYPE harvested${repaid ? `, ${repaid.toFixed(5)} repaid advance` : ''}`, v: net * hypeUsd * share }, ...p.log].slice(0, 30) }
}
