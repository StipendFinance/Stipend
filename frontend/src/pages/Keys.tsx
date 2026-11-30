import { useCallback, useEffect, useState } from 'react'
import { encodeFunctionData, keccak256, toHex, zeroAddress, type Hex } from 'viem'
import { api, fmt, type Model } from '../api'
import { mandateRegistryAbi, txUrl } from '../chain'
import { useSession } from '../session'
import { useWallet } from '../wallet-ctx'
import { useReveal } from '../motion'

type K = {
  id: number; name: string; prefix: string; keyHash: string
  perCallCapUsd: number | null; dailyCapUsd: number | null; monthlyCapUsd: number | null
  allowedModels: string[]; successorAddr: string | null; expiresAt: string | null; mandateTx: string | null
  routingPolicy: string; fallbackModels: string[]; cacheTtlSec: number
  maxRpm: number | null; max5mUsd: number | null; webhookUrl: string | null; autoPausedReason: string | null
  paused: boolean; created: string; lastUsed: string | null; spent24: number; spent30: number; cacheSaved30: number; calls: number
}

function Copy({ text }: { text: string }) {
  const [ok, setOk] = useState(false)
  return <button className="btn ghost sm" onClick={() => { navigator.clipboard.writeText(text); setOk(true); setTimeout(() => setOk(false), 1200) }}>{ok ? 'Copied' : 'Copy'}</button>
}

export default function Keys() {
  const w = useWallet(); const s = useSession()
  const live = !!(w.address && s.me?.addr === w.address)
  const [keys, setKeys] = useState<K[]>([])
  const [models, setModels] = useState<Model[]>([])
  const [name, setName] = useState('')
  const [perCall, setPerCall] = useState('0.50')
  const [cap, setCap] = useState('5')
  const [monthly, setMonthly] = useState('50')
  const [successor, setSuccessor] = useState('')
  const [expDays, setExpDays] = useState('30')
  const [policy, setPolicy] = useState('balanced')
  const [cacheTtl, setCacheTtl] = useState('300')
  const [maxRpm, setMaxRpm] = useState('30')
  const [max5m, setMax5m] = useState('2')
  const [webhook, setWebhook] = useState('')
  const [allowList, setAllowList] = useState<string[]>([])
  const [fresh, setFresh] = useState('')
  const [busyId, setBusyId] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')

  const load = useCallback(() => { if (live) api<{ data: K[] }>('/keys').then((r) => setKeys(r.data)).catch((e) => setErr(e.message)) }, [live])
  useEffect(load, [load])
  useEffect(() => { api<{ data: Model[] }>('/models').then((r) => setModels(r.data)).catch(() => {}) }, [])
  useReveal(live)

  const key = fresh || 'sk-stp-…'
  const origin = location.origin
  const base = origin + '/api/v1'
  const snippets = {
    claudeCode: `# Run Claude Code directly on your kHYPE yield + 0% $STIPEND markup
export ANTHROPIC_BASE_URL="${origin}/api"
export ANTHROPIC_API_KEY="${key}"
claude`,
    cursor: `// Cursor / Cline / Continue custom OpenAI provider
Base URL: ${base}
API Key:  ${key}
Model:    auto   # or anthropic/claude-sonnet-5.5`,
    python: `from openai import OpenAI
client = OpenAI(base_url="${base}", api_key="${key}")
r = client.chat.completions.create(
    model="auto",  # balanced/economy/frontier router + failover + cache
    messages=[{"role": "user", "content": "gm"}],
)
print(r.choices[0].message.content)`,
    mcp: `claude mcp add --transport http stipend ${origin}/api/mcp \\
  --header "Authorization: Bearer ${key}"`,
    x402: `# Autonomous agent x402 burn-proof refill:
# 1) Hit HTTP 402 -> inspect x402.burnCredit & x402.suggestedBurnTokens
# 2) Call BurnCredit.burnForCredits(amount) on Elysium
# 3) Retry with X-Payment-Proof: <txHash> for 1-block instant top-up (+10% bonus)
curl ${base}/chat/completions \\
  -H "Authorization: Bearer ${key}" \\
  -H "X-Payment-Proof: 0xYOUR_BURN_TX_HASH" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"auto","messages":[{"role":"user","content":"gm"}]}'`,
    curl: `curl ${origin}/api/v1/messages \\
  -H "x-api-key: ${key}" \\
  -H "anthropic-version: 2023-06-01" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"claude-sonnet-4-5","max_tokens":512,"messages":[{"role":"user","content":"gm"}]}'`,
    search: `# Live Web Search + citations (or add "zdr": true for Zero-Data-Retention privacy)
curl ${origin}/api/v1/search \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"query":"Latest Elysium kHYPE staking rate and updates"}'`,
    voice: `# Voice STT & TTS on the exact same Stipend balance
curl ${origin}/api/v1/audio/speech \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"input":"Stipend pays your AI bills from staked HYPE.","voice":"alloy"}' --output out.wav`,
  }
  const [tab, setTab] = useState<keyof typeof snippets>('claudeCode')

  const toggleModel = (id: string) => setAllowList((cur) => cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id])

  async function create() {
    setErr(''); setNote('')
    try {
      const expiresAt = expDays && Number(expDays) > 0 ? new Date(Date.now() + Number(expDays) * 86400_000).toISOString() : null
      const r = await api<{ key: string }>('/keys', {
        method: 'POST',
        body: JSON.stringify({
          name: name || 'agent',
          perCallCapUsd: perCall === '' ? null : Number(perCall),
          dailyCapUsd: cap === '' ? null : Number(cap),
          monthlyCapUsd: monthly === '' ? null : Number(monthly),
          allowedModels: allowList,
          successorAddr: successor.trim() || null,
          expiresAt,
          routingPolicy: policy,
          cacheTtlSec: Number(cacheTtl) || 0,
          maxRpm: maxRpm === '' ? null : Number(maxRpm),
          max5mUsd: max5m === '' ? null : Number(max5m),
          webhookUrl: webhook.trim() || null,
        }),
      })
      setFresh(r.key); setName(''); setAllowList([]); load()
    } catch (e) { setErr((e as Error).message) }
  }

  async function anchorOnChain(k: K) {
    if (!s.cfg?.mandateRegistry) return
    setErr(''); setBusyId(k.id)
    try {
      const modelHash = keccak256(toHex(JSON.stringify([...k.allowedModels].sort())))
      const expSec = k.expiresAt ? BigInt(Math.floor(Date.parse(k.expiresAt) / 1000)) : 0n
      const toMicro = (v: number | null) => v != null ? BigInt(Math.round(v * 1_000_000)) : 0n
      const h = await w.send({
        to: s.cfg.mandateRegistry as Hex,
        data: encodeFunctionData({
          abi: mandateRegistryAbi,
          functionName: 'setMandate',
          args: [k.keyHash as Hex, (k.successorAddr || zeroAddress) as Hex, toMicro(k.perCallCapUsd), toMicro(k.dailyCapUsd), toMicro(k.monthlyCapUsd), expSec, modelHash],
        }),
      })
      await api(`/keys/${k.id}`, { method: 'PATCH', body: JSON.stringify({ mandateTx: h }) })
      load()
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setBusyId(null) }
  }

  async function testHook(id: number) {
    setErr(''); setNote('')
    try {
      const r = await api<{ ok: boolean; status: number }>(`/keys/${id}/test-webhook`, { method: 'POST' })
      setNote(r.ok ? `Webhook delivered (HTTP ${r.status}).` : `Webhook returned HTTP ${r.status}.`)
    } catch (e) { setErr((e as Error).message) }
  }

  const patch = async (id: number, body: object) => { await api(`/keys/${id}`, { method: 'PATCH', body: JSON.stringify(body) }); load() }
  const del = async (id: number) => { await api(`/keys/${id}`, { method: 'DELETE' }); load() }
  const tier = s.me?.tier

  return (
    <div className="stack">
      <section className="card" data-r>
        <div className="card-h">
          <h2 className="serif">API keys, routing &amp; guardrails</h2>
          {tier && <span className="tag yield">{tier.tierName} · {tier.bps / 100}% markup · up to {tier.maxKeys} keys</span>}
        </div>
        <p className="lead">Hand Claude Code, Cursor, or an autonomous agent a guarded key instead of a blank credit card. Configure caps, smart-routing policies with automatic failover, $0 exact-response caching, runaway circuit breakers, and Discord/Telegram spend webhooks.</p>
        {!live ? (
          <div className="row"><button className="btn" onClick={w.address ? s.signIn : w.connect} disabled={!w.ready}>{w.address ? 'Sign in to create keys' : 'Connect a wallet'}</button></div>
        ) : (
          <>
            <div className="mandate-grid">
              <label className="mfield"><span>Key name</span><input placeholder="claude-code" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></label>
              <label className="mfield"><span>Per-call cap ($)</span><input inputMode="decimal" value={perCall} onChange={(e) => setPerCall(e.target.value.replace(/[^0-9.]/g, ''))} /></label>
              <label className="mfield"><span>Daily cap ($)</span><input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value.replace(/[^0-9.]/g, ''))} /></label>
              <label className="mfield"><span>30-day cap ($)</span><input inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value.replace(/[^0-9.]/g, ''))} /></label>
              <label className="mfield"><span>Routing policy</span>
                <select value={policy} onChange={(e) => setPolicy(e.target.value)}>
                  <option value="balanced">Balanced (fast vs frontier + failover)</option>
                  <option value="economy">Economy (lowest cost)</option>
                  <option value="frontier">Frontier (top model + failover)</option>
                  {tier?.customRouting && <option value="custom">Custom holder fallback chain</option>}
                </select>
              </label>
              <label className="mfield"><span>Response cache TTL</span>
                <select value={cacheTtl} onChange={(e) => setCacheTtl(e.target.value)}>
                  <option value="0">Off</option>
                  <option value="300">5 min ($0 on exact hit)</option>
                  <option value="3600">1 hour ($0 on exact hit)</option>
                  <option value="86400">24 hours ($0 on exact hit)</option>
                </select>
              </label>
              <label className="mfield"><span>Circuit breaker (req/min)</span><input inputMode="numeric" value={maxRpm} onChange={(e) => setMaxRpm(e.target.value.replace(/[^0-9]/g, ''))} placeholder="30" /></label>
              <label className="mfield"><span>Auto-pause ($/5 min)</span><input inputMode="decimal" value={max5m} onChange={(e) => setMax5m(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="2" /></label>
              <label className="mfield"><span>Expires in (days)</span><input inputMode="numeric" value={expDays} onChange={(e) => setExpDays(e.target.value.replace(/[^0-9]/g, ''))} /></label>
              <label className="mfield"><span>Successor wallet (optional)</span><input value={successor} onChange={(e) => setSuccessor(e.target.value)} placeholder="0x…" /></label>
              <label className="mfield" style={{ gridColumn: 'span 2' }}><span>Alert webhook URL (Discord / Slack / HTTPS, fires at 50%, 80%, 100%, or circuit break)</span><input value={webhook} onChange={(e) => setWebhook(e.target.value)} placeholder="https://discord.com/api/webhooks/…" /></label>
            </div>
            {models.length > 0 && (
              <div className="allow-wrap">
                <span className="fine">Model allowlist (leave empty to allow all + auto router):</span>
                <div className="allow-chips">
                  {['auto', ...models.slice(0, 8).map((m) => m.id)].map((id) => (
                    <button type="button" key={id} className={'chip' + (allowList.includes(id) ? ' on' : '')} onClick={() => toggleModel(id)}>
                      {id === 'auto' ? 'auto router' : id.split('/').pop()}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn" onClick={create}>Create mandate key</button>
            </div>
            {fresh && <div className="fresh"><code>{fresh}</code><Copy text={fresh} /><span>Shown once. Store it now.</span></div>}
            {note && <p className="msg ok">{note}</p>}
            {err && <p className="msg bad">{err}</p>}
            <ul className="keys">
              {keys.map((k) => (
                <li key={k.id} className={k.paused ? 'paused' : ''}>
                  <div className="key-head">
                    <b>{k.name}</b><code>{k.prefix}…</code>
                    <span className="tag">{k.routingPolicy}</span>
                    {k.cacheTtlSec > 0 && <span className="tag yield">cache {k.cacheTtlSec}s</span>}
                    {k.autoPausedReason && <span className="tag usage">{k.autoPausedReason}</span>}
                    <span className="at">{k.lastUsed ? 'used ' + fmt.ago(k.lastUsed) : 'never used'}</span>
                  </div>
                  <div className="key-meta">
                    <span>{k.calls} calls · {fmt.usd(k.spent24, 4)} today{k.dailyCapUsd != null ? ` / ${fmt.usd(k.dailyCapUsd)}` : ''}</span>
                    {k.cacheSaved30 > 0 && <span>cache saved {fmt.usd(k.cacheSaved30, 4)}</span>}
                    {k.maxRpm != null && <span>max {k.maxRpm} rpm</span>}
                    {k.max5mUsd != null && <span>breaker ${k.max5mUsd}/5m</span>}
                    {k.mandateTx && <a href={txUrl(k.mandateTx)} target="_blank" rel="noreferrer">anchored tx</a>}
                  </div>
                  <div className="row">
                    {s.cfg?.mandateRegistry && !k.mandateTx && (
                      <button className="btn ghost sm" disabled={busyId === k.id} onClick={() => anchorOnChain(k)}>
                        {busyId === k.id ? 'Anchoring…' : 'Anchor on Elysium'}
                      </button>
                    )}
                    {k.webhookUrl && <button className="btn ghost sm" onClick={() => testHook(k.id)}>Test webhook</button>}
                    <button className="btn ghost sm" onClick={() => patch(k.id, { paused: !k.paused })}>{k.paused ? 'Resume' : 'Kill switch'}</button>
                    <button className="btn ghost sm danger" onClick={() => del(k.id)}>Delete</button>
                  </div>
                </li>
              ))}
              {keys.length === 0 && <li className="empty">No mandate keys yet.</li>}
            </ul>
          </>
        )}
      </section>

      <section className="card" data-r>
        <div className="tabs small">
          {(Object.keys(snippets) as (keyof typeof snippets)[]).map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {t === 'claudeCode' ? 'Claude Code (Anthropic)' : t === 'cursor' ? 'Cursor / Cline' : t === 'mcp' ? 'MCP' : t === 'x402' ? 'x402 Auto-Burn' : t === 'curl' ? 'Anthropic curl' : t === 'search' ? 'Web Search' : t === 'voice' ? 'Voice STT / TTS' : 'OpenAI Python'}
            </button>
          ))}
          <span className="grow" /><Copy text={snippets[tab]} />
        </div>
        <pre className="code">{snippets[tab]}</pre>
        <p className="fine">OpenAI base URL: <code>{base}</code> · Native Anthropic base URL: <code>{origin}/api</code> (supports <code>/api/v1/messages</code> for Claude Code). Every response includes <code>X-Stipend-Model</code>, <code>X-Stipend-Cost-Usd</code>, and <code>X-Stipend-Markup-Bps</code>.</p>
      </section>
    </div>
  )
}
