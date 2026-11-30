import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, fmt, type Model, type Stats } from '../api'
import { useReveal, Words } from '../motion'
import { CountUp, Pop, useParallax } from '../art'
import { GITHUB_URL, GitHubIcon, XIcon, X_HANDLE, X_URL } from '../social'
import { useDrops } from '../drops'

const APR = 0.02

function Ticker({ s }: { s: Stats | null }) {
  const rate = s?.rate ? Number(BigInt(s.rate)) / 1e18 : null
  const items = [
    rate ? `kHYPE ${rate.toFixed(6)} HYPE` : 'kHYPE rate loading',
    s ? `HYPE ${fmt.usd(s.hypeUsd)}` : '',
    'Staking yield about 2% a year',
    '90% of yield becomes your credits',
    s?.requests ? `${fmt.num(s.requests)} AI request${s.requests === 1 ? '' : 's'} served` : '',
    s?.totalK && s.totalK !== '0' ? `${fmt.wei(s.totalK, 2)} kHYPE in the vault` : '',
    'Claude · GPT · Gemini · Grok · DeepSeek · Kimi · Qwen',
  ].filter(Boolean)
  const row = items.map((t, i) => <span key={i}>{t}<i>✶</i></span>)
  return <div className="ticker" aria-label={items.join(', ')}><div className="track">{row}{row}</div></div>
}

function Calculator({ s, models }: { s: Stats | null; models: Model[] }) {
  const [k, setK] = useState(500)
  const rate = s?.rate ? Number(BigInt(s.rate)) / 1e18 : 1.0289
  const px = s?.hypeUsd ?? 62
  const yearHype = k * rate * APR
  const yearUsd = yearHype * px * 0.9
  const month = yearUsd / 12
  const advance = k * rate * 0.01 * px * 0.9
  const sonnet = models.find((m) => m.id.includes('sonnet'))
  const perMsg = sonnet ? (2000 * sonnet.in_per_m + 600 * sonnet.out_per_m) / 1e6 : 0.01
  return (
    <div className="calc" data-r>
      <div className="calc-in">
        <label htmlFor="k">Deposit</label>
        <div className="calc-k"><b>{fmt.num(k)}</b> kHYPE <span>≈ {fmt.usd(k * rate * px, 0)}</span></div>
        <input id="k" type="range" min={10} max={5000} step={10} value={k} onChange={(e) => setK(+e.target.value)} />
      </div>
      <div className="calc-out">
        <div><span>Credits a month</span><b>{fmt.usd(month)}</b></div>
        <div><span>Credits a year</span><b>{fmt.usd(yearUsd)}</b></div>
        <div><span>Advance on day one</span><b>{fmt.usd(advance)}</b></div>
        <div><span>Sonnet messages a month</span><b>{fmt.num(Math.floor(month / perMsg))}</b></div>
      </div>
      <p className="fine">At the live kHYPE rate and HYPE price, with staking at about 2% a year after Kinetiq's fee. A message here is 2,000 tokens in and 600 out.</p>
    </div>
  )
}

function CaStrip() {
  const d = useDrops()
  const [done, setDone] = useState(false)
  if (!d.live(0)) return null
  const ca = d.token?.address
  return (
    <div className="ca-strip">
      <span className="ca-k">CA</span>
      <code>{ca ? fmt.short(ca) : '(CA)'}</code>
      {ca && <button onClick={() => { navigator.clipboard?.writeText(ca); setDone(true); setTimeout(() => setDone(false), 1400) }}>{done ? 'Copied' : 'Copy'}</button>}
      <Link to="/token">{d.ticker} →</Link>
    </div>
  )
}

export default function Home() {
  const heroRef = useParallax<HTMLElement>()
  const [s, setS] = useState<Stats | null>(null)
  const [models, setModels] = useState<Model[]>([])
  useEffect(() => {
    const f = () => api<Stats>('/stats').then(setS).catch(() => {})
    f(); api<{ data: Model[] }>('/models').then((r) => setModels(r.data)).catch(() => {})
    const t = setInterval(f, 20000); return () => clearInterval(t)
  }, [])
  useReveal(models.length)
  const top = useMemo(() => models.slice(0, 9), [models])
  return (
    <>
      <section className="hero" ref={heroRef}>
        <div className="hero-art" aria-hidden>
          <Pop src="/img/dove.webp" className="dove" delay={350} />
          <Pop src="/img/balloon.webp" className="balloon" delay={650} />
          <div className="strip"><i /><i /></div>
        </div>
        <div className="hero-copy">
          <h1 className="serif"><Words text="Your staked HYPE" /><br /><Words text="pays your AI bill." delay={160} /></h1>
        </div>
        <div className="hero-side">
          <p>Deposit kHYPE on Elysium. Its staking yield turns into credits for Claude, GPT, Gemini and every other major model. Your deposit stays yours and comes back whole.</p>
          <div className="row">
            <Link to="/app" className="btn">Open the app</Link>
            <Link to="/chat" className="btn ghost">Try the chat free</Link>
          </div>
          <CaStrip />
        </div>
        <Ticker s={s} />
      </section>

      <div className="sheet">
      <section className="band">
        <div className="wrap">
          <h2 className="serif" data-r>Deposit once. Keep using AI.</h2>
          <div className="steps">
            <article data-r>
              <span className="n">1</span>
              <h3>Deposit kHYPE</h3>
              <p>The vault records what your kHYPE is worth in HYPE when it goes in. That is what you can always take back, any time.</p>
            </article>
            <article data-r>
              <span className="n">2</span>
              <h3>Yield becomes credits</h3>
              <p>kHYPE grows against HYPE as staking rewards land. Every hour Stipend harvests only that growth, and 90% of it becomes your credits at the hour's HYPE price.</p>
            </article>
            <article data-r>
              <span className="n">3</span>
              <h3>Spend on any model</h3>
              <p>Chat here, use an API key with the OpenAI SDK, or plug the MCP server into your agent. Each call shows its cost.</p>
            </article>
          </div>
        </div>
      </section>

      <section className="band">
        <div className="wrap split">
          <div>
            <h2 className="serif" data-r>What your bag pays for</h2>
            <p className="lead" data-r>A bigger deposit means more credits. If you want them sooner, an advance gives you up to six months of expected yield on day one, repaid from your own yield.</p>
          </div>
          <Calculator s={s} models={models} />
        </div>
      </section>

      {top.length > 0 && (
        <section className="band">
          <div className="wrap">
            <h2 className="serif" data-r>Every major model, one balance</h2>
            <div className="models" data-r>
              <div className="mh"><span>Model</span><span>Input / 1M</span><span>Output / 1M</span></div>
              {top.map((m) => (
                <div className="mr" key={m.id}>
                  <span><b>{m.name.split(': ').pop()}</b><em>{m.id.split('/')[0]}</em></span>
                  <span>{fmt.usd(m.in_per_m)}</span><span>{fmt.usd(m.out_per_m)}</span>
                </div>
              ))}
            </div>
            <p className="fine" data-r>OpenRouter's price plus 8%. The API also takes any other model OpenRouter lists.</p>
          </div>
        </section>
      )}

      <section className="band">
        <div className="wrap split">
          <div>
            <h2 className="serif" data-r>Built for agents too</h2>
            <p className="lead" data-r>Give an agent a key with a daily cap. It spends your yield, never your deposit, and you can pause it at any time.</p>
            <Link to="/keys" className="btn" data-r>Create a key</Link>
          </div>
          <pre className="code" data-r>{`from openai import OpenAI

client = OpenAI(
    base_url="https://stipend.finance/api/v1",
    api_key="sk-stp-…",
)
r = client.chat.completions.create(
    model="anthropic/claude-sonnet-5.5",
    messages=[{"role": "user", "content": "gm"}],
)`}</pre>
        </div>
      </section>

      </div>

      <section className="meadow">
        <div className="meadow-card" data-r>
          <h2 className="serif">Let the bag work.</h2>
          <div className="live">
            <div><CountUp value={s?.totalK ? Number(BigInt(s.totalK)) / 1e18 : 0} format={(v) => fmt.num(v, 2)} /><span>kHYPE deposited</span></div>
            <div><CountUp value={s?.depositors ?? 0} format={(v) => fmt.num(Math.round(v))} /><span>depositors</span></div>
            <div><CountUp value={s?.earnedUsd ?? 0} format={(v) => fmt.usd(v)} /><span>credits earned</span></div>
            <div><CountUp value={s?.requests ?? 0} format={(v) => fmt.num(Math.round(v))} /><span>{s?.requests === 1 ? 'AI request served' : 'AI requests served'}</span></div>
          </div>
          <div className="row center">
            <Link to="/app" className="btn">Open the app</Link>
            <Link to="/ledger" className="btn ghost">Read the ledger</Link>
          </div>
        </div>
        <footer className="foot">
          <span>Stipend runs on Elysium. <a href="https://elysium.kinetiq.xyz/address/0xb8065d3894C6c0511458628c814acfC66758C562" target="_blank" rel="noreferrer">Verified vault</a></span>
          <span className="foot-links">
            <Link to="/docs">Docs</Link>
            <span aria-hidden="true">·</span>
            <Link to="/ledger">Ledger</Link>
            <span aria-hidden="true">·</span>
            <a href={X_URL} target="_blank" rel="noopener noreferrer" className="foot-x" aria-label={`Stipend on X (${X_HANDLE})`}>
              <XIcon size={13} />
              <span>{X_HANDLE}</span>
            </a>
            <span aria-hidden="true">·</span>
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="foot-x" aria-label="Stipend on GitHub">
              <GitHubIcon size={14} />
              <span>GitHub</span>
            </a>
          </span>
        </footer>
      </section>
    </>
  )
}
