import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, fmt, type AgentsBoard } from '../api'
import { txUrl } from '../chain'
import { useReveal } from '../motion'

const SNIPS = {
  'OpenAI SDK': `from openai import OpenAI

client = OpenAI(base_url="https://stipend.finance/api/v1", api_key="sk-stp-…")
r = client.chat.completions.create(model="auto", messages=[{"role": "user", "content": "gm"}])`,
  'Claude Code (MCP)': `claude mcp add --transport http stipend https://stipend.finance/api/mcp \\
  --header "Authorization: Bearer sk-stp-…"`,
  'Cursor (MCP)': `{
  "mcpServers": {
    "stipend": {
      "url": "https://stipend.finance/api/mcp",
      "headers": { "Authorization": "Bearer sk-stp-…" }
    }
  }
}`,
  curl: `curl https://stipend.finance/api/v1/chat/completions \\
  -H "Authorization: Bearer sk-stp-…" -H "content-type: application/json" \\
  -d '{"model":"auto","messages":[{"role":"user","content":"gm"}]}'`,
}

export default function Agents() {
  const [b, setB] = useState<AgentsBoard | null>(null)
  const [tab, setTab] = useState<keyof typeof SNIPS>('OpenAI SDK')
  const [copied, setCopied] = useState(false)
  useEffect(() => { const f = () => api<AgentsBoard>('/agents').then(setB).catch(() => {}); f(); const t = setInterval(f, 20000); return () => clearInterval(t) }, [])
  useReveal(!!b)
  return (
    <div className="stack">
      <section className="card" data-r>
        <h2 className="serif">Agents that live on staking yield.</h2>
        <p className="lead">Make a key, set its caps, paste one line. The agent spends your kHYPE yield on any model and never touches the deposit. Anchor the key's mandate on Elysium and anyone can check its limits.</p>
        <div className="live">
          <div><b>{fmt.num(b?.calls24 ?? 0)}</b><span>agent requests, 24h</span></div>
          <div><b>{fmt.usd(b?.spend24Usd ?? 0, 4)}</b><span>spent from yield, 24h</span></div>
          <div><b>{fmt.num(b?.keys ?? 0)}</b><span>keys made</span></div>
          <div><b>{fmt.num(b?.anchored ?? 0)}</b><span>mandates on chain</span></div>
        </div>
      </section>

      <section className="card" data-r>
        <div className="card-h"><h3>Set up in one paste</h3><Link to="/keys">Make a key</Link></div>
        <div className="tabs small">
          {(Object.keys(SNIPS) as (keyof typeof SNIPS)[]).map((k) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{k}</button>)}
          <span className="grow" />
          <button onClick={() => { navigator.clipboard?.writeText(SNIPS[tab]); setCopied(true); setTimeout(() => setCopied(false), 1400) }}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
        <pre className="code">{SNIPS[tab]}</pre>
        <p className="fine">Tools over MCP: ask (any model, or auto), balance, models. Failed or empty replies are refunded automatically.</p>
      </section>

      <div className="two">
        <section className="card" data-r>
          <h3>Keys at work</h3>
          <div className="table">
            {(b?.rows ?? []).filter((r) => r.calls > 0).map((r, i) => (
              <div className="tr" key={i}>
                <code>{r.key}</code>
                <span>{r.model?.split('/').pop() ?? ''}</span>
                <span>{fmt.num(r.calls24)} today · {fmt.usd(r.spend24Usd, 4)}</span>
                {r.mandateTx ? <a href={txUrl(r.mandateTx)} target="_blank" rel="noreferrer">mandate</a> : <span className="at">{r.lastUsed ? fmt.ago(r.lastUsed) : ''}</span>}
              </div>
            ))}
            {b && !b.rows.some((r) => r.calls > 0) && <p className="empty">Each key that makes a call shows up here with its spend. <Link to="/keys">Make the first one.</Link></p>}
          </div>
        </section>
        <section className="card" data-r>
          <h3>What agents run on, 7 days</h3>
          <div className="table">
            {(b?.models ?? []).map((m) => (
              <div className="tr" key={m.model}><span>{m.model.split('/').pop()}</span><span /><span>{fmt.num(m.calls)} calls</span><b>{fmt.usd(m.usd, 4)}</b></div>
            ))}
            {b && b.models.length === 0 && <p className="empty">Model mix appears with the first agent calls.</p>}
          </div>
        </section>
      </div>
    </div>
  )
}
