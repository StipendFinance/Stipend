#!/usr/bin/env node
/**
 * Stipend CLI — terminal companion for stipend.finance
 * Usage:
 *   stipend balance
 *   stipend tier <0xAddress>
 *   stipend floor
 *   stipend burn-quote <tokens>
 *   stipend ask "<prompt>" [--model auto]
 *   stipend verify <ledgerId>
 *   stipend setup claude-code
 */
const BASE = (process.env.STIPEND_URL || 'https://stipend.finance').replace(/\/+$/, '')
const KEY = process.env.STIPEND_API_KEY || ''
const [, , cmd, ...rest] = process.argv

async function req(path, opts = {}) {
  const headers = { 'content-type': 'application/json', ...(opts.headers || {}) }
  if (KEY) headers.Authorization = `Bearer ${KEY}`
  const r = await fetch(`${BASE}${path}`, { ...opts, headers })
  const txt = await r.text()
  let j
  try { j = JSON.parse(txt) } catch { j = txt }
  if (!r.ok) {
    console.error(`HTTP ${r.status}:`, typeof j === 'string' ? j : JSON.stringify(j, null, 2))
    process.exit(1)
  }
  return j
}

async function main() {
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(`Stipend CLI (${BASE})

Commands:
  balance                  Check USD credits for STIPEND_API_KEY
  tier <0xAddress>         Check $STIPEND holder tier, markup, and daily free frontier allowance
  floor                    Live FloorTreasury reserve, backing per 1M $STIPEND, and burn stats
  burn-quote <tokens>      Quote instant AI credits (+10% bonus) for burning $STIPEND
  ask "<prompt>"           Run a completion (optional --model <id>, defaults to auto)
  verify <ledgerId>        Fetch Merkle proof and anchor tx for a ledger receipt
  setup claude-code        Print shell exports to run Claude Code directly on Stipend`)
    return
  }

  if (cmd === 'balance') {
    if (!KEY) { console.error('Set STIPEND_API_KEY=sk-stp-...'); process.exit(1) }
    const d = await req('/api/v1/balance')
    console.log(`Wallet: ${d.addr}\nCredits: $${Number(d.balanceUsd).toFixed(4)}`)
  } else if (cmd === 'tier') {
    const addr = rest[0]
    if (!addr) { console.error('Usage: stipend tier <0xAddress>'); process.exit(1) }
    const d = await req(`/api/tier?addr=${encodeURIComponent(addr)}`)
    console.log(`Tier: ${d.tierName || d.tier} (${d.bps / 100}% markup)\nCombined $STIPEND: ${Number(d.held).toLocaleString()} (${Number(d.walletHeld || 0).toLocaleString()} wallet + ${Number(d.stakedHeld || 0).toLocaleString()} staked)\nDaily free frontier: $${Number(d.freeDailyUsd || 0).toFixed(2)}\nAdvance cap: ${(d.advanceCapBps || 100) / 100}%`)
  } else if (cmd === 'floor') {
    const [fl, burn, st] = await Promise.all([req('/api/floor'), req('/api/burn/stats'), req('/api/stake')])
    console.log(`FloorTreasury: ${fl.address}\nReserve: ${(Number(fl.reserveHype) / 1e18).toFixed(4)} HYPE ($${Number(fl.reserveUsd || 0).toFixed(2)})\nBurnCredit total burned: ${(Number(burn.totalBurned || 0) / 1e18).toLocaleString()} $STIPEND\nStipendStake total staked: ${(Number(st.totalStaked || 0) / 1e18).toLocaleString()} $STIPEND`)
  } else if (cmd === 'burn-quote') {
    const amt = Number(rest[0] || 0)
    if (!(amt > 0)) { console.error('Usage: stipend burn-quote <tokens>'); process.exit(1) }
    const d = await req(`/api/burn/quote?tokens=${amt}`)
    console.log(`Burn ${amt.toLocaleString()} $STIPEND -> $${d.creditsUsd.toFixed(4)} instant AI credits (110% bonus)\nBurnCredit contract: ${d.burnCredit}`)
  } else if (cmd === 'ask') {
    if (!KEY) { console.error('Set STIPEND_API_KEY=sk-stp-...'); process.exit(1) }
    const mIdx = rest.indexOf('--model')
    const model = mIdx >= 0 ? rest[mIdx + 1] : 'auto'
    const prompt = rest.filter((_, i) => i !== mIdx && i !== mIdx + 1).join(' ').trim()
    if (!prompt) { console.error('Usage: stipend ask "<prompt>" [--model auto]'); process.exit(1) }
    const d = await req('/api/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] }),
    })
    console.log(d.choices?.[0]?.message?.content || '')
    const u = d.usage || {}
    console.error(`\n[${u.routed_model || model} · $${Number(u.cost_usd || 0).toFixed(5)} · markup ${(u.markup_bps ?? 800) / 100}%${u.free_stipend ? ' · free holder stipend' : ''}]`)
  } else if (cmd === 'verify') {
    const id = rest[0]
    if (!id) { console.error('Usage: stipend verify <ledgerId>'); process.exit(1) }
    const d = await req(`/api/verify/${id}`)
    console.log(JSON.stringify(d, null, 2))
  } else if (cmd === 'setup' && rest[0] === 'claude-code') {
    console.log(`export ANTHROPIC_BASE_URL="${BASE}/api"\nexport ANTHROPIC_API_KEY="${KEY || 'sk-stp-YOUR_KEY'}"\nclaude`)
  } else {
    console.error(`Unknown command: ${cmd}. Run with --help.`)
    process.exit(1)
  }
}

main().catch((e) => { console.error(e.message); process.exit(1) })
