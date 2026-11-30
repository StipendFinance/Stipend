import { useEffect, useState } from 'react'
import { api, fmt } from '../api'
import { useSession } from '../session'
import { useWallet } from '../wallet-ctx'

type StudioModel = { id: string; name: string; lab: string; estUsd: number }
type RenderRow = { id: number; model: string; prompt: string; aspect: string; imageUrl: string; costUsd: number; at: string; latencyMs?: number; freeStipend?: boolean }

export default function Studio() {
  const s = useSession()
  const w = useWallet()
  const [models, setModels] = useState<StudioModel[]>([])
  const [modelA, setModelA] = useState('google/gemini-2.5-flash-image-preview')
  const [modelB, setModelB] = useState('openai/gpt-5-image-mini')
  const [compare, setCompare] = useState(false)
  const [aspect, setAspect] = useState('16:9')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [renders, setRenders] = useState<RenderRow[]>([])
  const [latest, setLatest] = useState<RenderRow[]>([])

  useEffect(() => {
    api<{ models: StudioModel[] }>('/studio/models').then((d) => {
      setModels(d.models)
      if (d.models[0]) setModelA(d.models[0].id)
      if (d.models[1]) setModelB(d.models[1].id)
    }).catch(() => {})
  }, [])

  useEffect(() => {
    if (!s.me?.addr) return
    api<{ renders: RenderRow[] }>('/studio/history').then((d) => setRenders(d.renders)).catch(() => {})
  }, [s.me?.addr])

  async function generate() {
    if (!prompt.trim() || busy) return
    setBusy(true); setErr('')
    try {
      const targets = compare ? [modelA, modelB] : [modelA]
      const out = await Promise.all(
        targets.map((m) =>
          api<RenderRow>('/studio/generate', {
            method: 'POST',
            body: JSON.stringify({ prompt: prompt.trim(), model: m, aspect }),
          }),
        ),
      )
      setLatest(out)
      setRenders((prev) => [...out, ...prev])
      s.refresh()
    } catch (e: unknown) {
      setErr((e as Error).message || 'Generation failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="wrap narrow-wide">
      <div className="glass panel-hero">
        <div className="row between wrap gap-12">
          <div>
            <span className="pill-tag">IMAGE &amp; VISUAL STUDIO · ONE BALANCE</span>
            <h1 className="h1-tight">Stipend Studio</h1>
            <p className="muted max-600">
              Spend the exact same kHYPE yield or $STIPEND credits on frontier image generation. Compare two image models side-by-side or call POST /api/v1/images/generations with any sk-stp- key.
            </p>
          </div>
          <div className="row gap-8">
            {s.me?.tier && (
              <span className="pill-tag">{s.me.tier.tierName} · {(s.me.tier.bps / 100).toFixed(0)}% fee</span>
            )}
          </div>
        </div>
      </div>

      <div className="glass pad-20 mt-16">
        <div className="form-col gap-12">
          <textarea
            className="in"
            rows={3}
            placeholder="Describe the visual you want to render (e.g. minimalist glass vault glowing in alpine daylight, studio lighting, crisp architectural photography)..."
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="row between wrap gap-10">
            <div className="row gap-8 wrap">
              <select className="in sm" value={modelA} onChange={(e) => setModelA(e.target.value)}>
                {models.map((m) => <option key={m.id} value={m.id}>{m.name} (~${m.estUsd.toFixed(3)})</option>)}
              </select>
              {compare && (
                <select className="in sm" value={modelB} onChange={(e) => setModelB(e.target.value)}>
                  {models.map((m) => <option key={m.id} value={m.id}>{m.name} (~${m.estUsd.toFixed(3)})</option>)}
                </select>
              )}
              <select className="in sm" value={aspect} onChange={(e) => setAspect(e.target.value)}>
                <option value="16:9">16:9 Wide</option>
                <option value="1:1">1:1 Square</option>
                <option value="4:3">4:3 Deck</option>
                <option value="9:16">9:16 Vertical</option>
              </select>
              <label className="chk-pill">
                <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />
                <span>Compare 2 models</span>
              </label>
            </div>
            {s.me?.addr ? (
              <button className="btn" disabled={busy || !prompt.trim()} onClick={generate}>
                {busy ? 'Rendering...' : compare ? 'Render side-by-side' : 'Generate image'}
              </button>
            ) : (
              <button className="btn" onClick={w.address ? s.signIn : w.connect}>
                {w.address ? 'Sign in to render' : 'Connect wallet to render'}
              </button>
            )}
          </div>
          {err && <div className="warn tiny">{err}</div>}
        </div>

        {latest.length > 0 && (
          <div className={latest.length > 1 ? 'grid-2 mt-16' : 'mt-16'}>
            {latest.map((r) => (
              <div key={r.id} className="studio-card">
                <img src={r.imageUrl} alt={r.prompt} className="studio-img" />
                <div className="row between tiny mt-8">
                  <b>{r.model}</b>
                  <span className="ok">
                    {r.freeStipend ? '$0.00 (Free $STIPEND stipend)' : `$${r.costUsd.toFixed(4)}`}
                    {r.latencyMs ? ` · ${(r.latencyMs / 1000).toFixed(1)}s` : ''}
                  </span>
                </div>
                <div className="row between mt-6">
                  <span className="muted tiny">{r.aspect}</span>
                  <a href={r.imageUrl} download={`stipend-${r.id}.png`} className="btn ghost sm">Download PNG</a>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid-2 mt-16">
        <div className="glass pad-20">
          <h2 className="h2-tight mb-10">OpenAI-compatible Image API</h2>
          <pre className="code-box">{`curl https://stipend.finance/api/v1/images/generations \\
  -H "Authorization: Bearer sk-stp-..." \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "google/gemini-2.5-flash-image-preview",
    "prompt": "Minimalist glass vault in morning light",
    "size": "1536x1024"
  }'`}</pre>
        </div>

        <div className="glass pad-20">
          <h2 className="h2-tight mb-10">Recent renders ({renders.length})</h2>
          {renders.length === 0 ? (
            <p className="muted tiny">Your rendered images and exact dollar receipts appear here.</p>
          ) : (
            <div className="studio-thumbs">
              {renders.slice(0, 6).map((r) => (
                <a key={r.id} href={r.imageUrl} download={`stipend-${r.id}.png`} className="studio-thumb" title={`${r.model} · $${r.costUsd.toFixed(4)}`}>
                  <img src={r.imageUrl} alt={r.prompt} />
                  <span>{fmt.usd(r.costUsd)}</span>
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
