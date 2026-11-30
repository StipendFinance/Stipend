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
  paused: boolean; created: string; lastUsed: string | null; spent24: number; spent30: number; calls: number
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
  const [allowList, setAllowList] = useState<string[]>([])
  const [fresh, setFresh] = useState('')
  const [busyId, setBusyId] = useState<number | null>(null)
  const [err, setErr] = useState('')
  const load = useCallback(() => { if (live) api<{ data: K[] }>('/keys').then((r) => setKeys(r.data)).catch((e) => setErr(e.message)) }, [live])
  useEffect(load, [load])
  useEffect(() => { api<{ data: Model[] }>('/models').then((r) => setModels(r.data)).catch(() => {}) }, [])
  useReveal(live)
  const key = fresh || 'sk-stp-…'
  const base = location.origin + '/api/v1'
  const snippets = {
    python: `from openai import OpenAI\nclient = OpenAI(base_url="${base}", api_key="${key}")\nprint(client.chat.completions.create(\n    model="auto",  # smart router: fast vs frontier with savings receipt\n    messages=[{"role": "user", "content": "gm"}],\n).choices[0].message.content)`,
    curl: `curl ${base}/chat/completions \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"auto","messages":[{"role":"user","content":"gm"}]}'`,
    mcp: `claude mcp add --transport http stipend ${location.origin}/api/mcp \\\n  --header "Authorization: Bearer ${key}"`,
    x402: `curl -X POST ${location.origin}/api/x402/quote \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"auto","messages":[{"role":"user","content":"summarize block 13153577"}]}'`,
  }
  const [tab, setTab] = useState<keyof typeof snippets>('python')

  const toggleModel = (id: string) => setAllowList((cur) => cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id])

  async function create() {
    setErr('')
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
          args: [
            k.keyHash as Hex,
            (k.successorAddr || zeroAddress) as Hex,
            toMicro(k.perCallCapUsd),
            toMicro(k.dailyCapUsd),
            toMicro(k.monthlyCapUsd),
            expSec,
            modelHash,
          ],
        }),
      })
      await api(`/keys/${k.id}`, { method: 'PATCH', body: JSON.stringify({ mandateTx: h }) })
      load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally { setBusyId(null) }
  }

  const patch = async (id: number, body: object) => { await api(`/keys/${id}`, { method: 'PATCH', body: JSON.stringify(body) }); load() }
  const del = async (id: number) => { await api(`/keys/${id}`, { method: 'DELETE' }); load() }

  return (
    <div className="stack">
      <section className="card" data-r>
        <h2 className="serif">API keys &amp; spend mandates</h2>
        <p className="lead">Hand an agent a spend envelope instead of a blank key. Set per-call, daily, and 30-day caps, model allowlists, expiry, a successor kill-switch address, and optionally anchor the mandate hash on Elysium.</p>
        {!live ? (
          <div className="row"><button className="btn" onClick={w.address ? s.signIn : w.connect} disabled={!w.ready}>{w.address ? 'Sign in to create mandates' : 'Connect a wallet'}</button></div>
        ) : (
          <>
            <div className="mandate-grid">
              <label className="mfield"><span>Key name</span><input placeholder="research agent" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} /></label>
              <label className="mfield"><span>Per-call cap ($)</span><input inputMode="decimal" value={perCall} onChange={(e) => setPerCall(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0.50" /></label>
              <label className="mfield"><span>Daily cap ($)</span><input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="5" /></label>
              <label className="mfield"><span>30-day cap ($)</span><input inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="50" /></label>
              <label className="mfield"><span>Expires in (days)</span><input inputMode="numeric" value={expDays} onChange={(e) => setExpDays(e.target.value.replace(/[^0-9]/g, ''))} placeholder="30" /></label>
              <label className="mfield"><span>Successor wallet (optional)</span><input value={successor} onChange={(e) => setSuccessor(e.target.value)} placeholder="0x…" /></label>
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
            {err && <p className="msg bad">{err}</p>}
            <ul className="keys">
              {keys.map((k) => (
                <li key={k.id} className={k.paused ? 'paused' : ''}>
                  <div className="key-head">
                    <b>{k.name}</b><code>{k.prefix}…</code>
                    <span className="at">{k.lastUsed ? 'used ' + fmt.ago(k.lastUsed) : 'never used'}</span>
                  </div>
                  <div className="key-meta">
                    <span>{k.calls} calls · {fmt.usd(k.spent24, 4)} today{k.dailyCapUsd != null ? ` / ${fmt.usd(k.dailyCapUsd)}` : ''}</span>
                    {k.perCallCapUsd != null && <span>max {fmt.usd(k.perCallCapUsd)}/call</span>}
                    {k.monthlyCapUsd != null && <span>{fmt.usd(k.spent30, 2)} / {fmt.usd(k.monthlyCapUsd)} 30d</span>}
                    {k.allowedModels.length > 0 && <span>models: {k.allowedModels.map((m) => m.split('/').pop()).join(', ')}</span>}
                    {k.expiresAt && <span>exp {k.expiresAt.slice(0, 10)}</span>}
                    {k.mandateTx && <a href={txUrl(k.mandateTx)} target="_blank" rel="noreferrer">anchored tx</a>}
                  </div>
                  <div className="row">
                    {s.cfg?.mandateRegistry && !k.mandateTx && (
                      <button className="btn ghost sm" disabled={busyId === k.id} onClick={() => anchorOnChain(k)}>
                        {busyId === k.id ? 'Anchoring…' : 'Anchor on Elysium'}
                      </button>
                    )}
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
              {t === 'mcp' ? 'Claude Code (MCP)' : t === 'x402' ? 'x402 Quote' : t === 'curl' ? 'curl' : 'Python'}
            </button>
          ))}
          <span className="grow" /><Copy text={snippets[tab]} />
        </div>
        <pre className="code">{snippets[tab]}</pre>
        <p className="fine">Base URL <code>{base}</code>. Pass <code>"model": "auto"</code> for smart routing with savings receipts. Low-balance calls return HTTP 402 with <code>X-Payment-Required: x402</code> headers and Elysium contract pointers.</p>
      </section>
    </div>
  )
}
