import { useEffect, useState, type ChangeEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, fmt } from '../api'

type AutoRule = {
  autoCreditStake: boolean; autoCreditMinUsd: number
  autoSweepSurplus: boolean; surplusCapUsd: number
  lowBalanceUsd: number; lowBalanceWebhook: string
}

type ImportResp = {
  lineCount: number
  items: { model: string; monthlyUsd: number }[]
  currentMonthlyUsd: number
  optimizedMonthlyUsd: number
  monthlySavingsUsd: number
  hypeUsd: number
  plans: {
    base: { netMonthlyUsd: number; khypeNeeded: number; markup: string }
    wholesale500k: { netMonthlyUsd: number; khypeNeeded: number; freeStipendMonthly: number; markup: string }
    patron2m: { netMonthlyUsd: number; khypeNeeded: number; freeStipendMonthly: number; markup: string }
  }
}

export function AutoPilotCard({ live }: { live: boolean }) {
  const [rule, setRule] = useState<AutoRule>({
    autoCreditStake: true, autoCreditMinUsd: 1,
    autoSweepSurplus: false, surplusCapUsd: 25,
    lowBalanceUsd: 2, lowBalanceWebhook: '',
  })
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!live) return
    api<{ signedIn: boolean; rule: AutoRule | null }>('/autopilot').then((d) => {
      if (d.rule) setRule(d.rule)
    }).catch(() => {})
  }, [live])

  async function save() {
    setBusy(true); setMsg('')
    try {
      await api('/autopilot', { method: 'PUT', body: JSON.stringify(rule) })
      setMsg('Auto-Pilot rules saved.')
    } catch (e: unknown) {
      setMsg((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card" data-r>
      <div className="card-h">
        <h3>Auto-Pilot vault rules</h3>
        <span className="pill-tag">RUNS WHILE YOU SLEEP</span>
      </div>
      <p className="hint">Keep full custody while Stipend monitors your balance, staking rewards, and surplus thresholds automatically.</p>
      <div className="form-col gap-10 mt-10">
        <label className="chk-row">
          <input type="checkbox" checked={rule.autoCreditStake} onChange={(e) => setRule({ ...rule, autoCreditStake: e.target.checked })} />
          <span>Auto-route StipendStake rewards to AI credits once pending &gt;=</span>
          <input className="in xs" type="number" step="0.5" value={rule.autoCreditMinUsd} onChange={(e) => setRule({ ...rule, autoCreditMinUsd: Number(e.target.value) })} />
          <span className="muted tiny">USD</span>
        </label>
        <label className="chk-row">
          <input type="checkbox" checked={rule.autoSweepSurplus} onChange={(e) => setRule({ ...rule, autoSweepSurplus: e.target.checked })} />
          <span>Flag surplus credits above</span>
          <input className="in xs" type="number" step="5" value={rule.surplusCapUsd} onChange={(e) => setRule({ ...rule, surplusCapUsd: Number(e.target.value) })} />
          <span className="muted tiny">USD for Team pool or $STIPEND burn</span>
        </label>
        <div className="row gap-8 wrap">
          <label className="lbl flex-1">
            <span>Low-balance alert guard (USD)</span>
            <input className="in sm" type="number" step="0.5" value={rule.lowBalanceUsd} onChange={(e) => setRule({ ...rule, lowBalanceUsd: Number(e.target.value) })} />
          </label>
          <label className="lbl flex-2">
            <span>Webhook URL (Discord / Telegram / HTTPS)</span>
            <input className="in sm" placeholder="https://discord.com/api/webhooks/..." value={rule.lowBalanceWebhook} onChange={(e) => setRule({ ...rule, lowBalanceWebhook: e.target.value })} />
          </label>
        </div>
        <div className="row between wrap gap-8">
          <button className="btn sm" disabled={!live || busy} onClick={save}>
            {!live ? 'Sign in to save Auto-Pilot' : busy ? 'Saving...' : 'Save Auto-Pilot rules'}
          </button>
          {msg && <span className="ok tiny">{msg}</span>}
        </div>
      </div>
    </section>
  )
}

export function BillImporterCard() {
  const [csv, setCsv] = useState('')
  const [monthly, setMonthly] = useState('120')
  const [res, setRes] = useState<ImportResp | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    if (!f) return
    const r = new FileReader()
    r.onload = () => setCsv(String(r.result || '').slice(0, 60000))
    r.readAsText(f)
    e.target.value = ''
  }

  async function analyze() {
    setBusy(true); setErr('')
    try {
      const d = await api<ImportResp>('/planner/import-bill', {
        method: 'POST',
        body: JSON.stringify({ csv: csv.trim() || undefined, monthlyUsd: Number(monthly) || 0 }),
      })
      setRes(d)
    } catch (e: unknown) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card" data-r>
      <div className="card-h">
        <h3>Paste your AI bill (CSV / invoice importer)</h3>
        <label className="btn ghost sm" style={{ cursor: 'pointer' }}>
          Upload CSV
          <input type="file" hidden accept=".csv,.txt" onChange={onFile} />
        </label>
      </div>
      <p className="hint">Upload an OpenAI, Anthropic, or OpenRouter usage CSV or enter your monthly spend to replay against Stipend smart routing, caching, and 0% $STIPEND wholesale pricing.</p>
      <div className="form-col gap-10 mt-10">
        <textarea
          className="in sm"
          rows={3}
          placeholder={`Optional CSV (e.g.\nmodel,cost_usd\nclaude-sonnet-4-5,84.20\ngpt-4o,35.80)`}
          value={csv}
          onChange={(e) => setCsv(e.target.value)}
        />
        <div className="row gap-10 wrap">
          <label className="lbl flex-1">
            <span>Or enter monthly AI bill (USD)</span>
            <input className="in sm" type="number" min="1" value={monthly} onChange={(e) => setMonthly(e.target.value)} />
          </label>
          <button className="btn sm" style={{ alignSelf: 'flex-end' }} disabled={busy} onClick={analyze}>
            {busy ? 'Calculating...' : 'Replay my AI bill'}
          </button>
        </div>
        {err && <div className="warn tiny">{err}</div>}
      </div>

      {res && (
        <div className="import-out mt-14">
          <div className="stat-strip-3">
            <div><span className="muted tiny">Current bill</span><b>{fmt.usd(res.currentMonthlyUsd)}/mo</b></div>
            <div><span className="muted tiny">After routing + cache</span><b className="ok">{fmt.usd(res.optimizedMonthlyUsd)}/mo</b></div>
            <div><span className="muted tiny">Monthly savings</span><b className="ok">-{fmt.usd(res.monthlySavingsUsd)}/mo</b></div>
          </div>
          <div className="grid-3 mt-12">
            <div className="plan-box">
              <span className="muted tiny">Base (8% fee)</span>
              <b>{fmt.num(res.plans.base.khypeNeeded, 1)} kHYPE</b>
              <span className="muted tiny">Net {fmt.usd(res.plans.base.netMonthlyUsd)}/mo</span>
            </div>
            <div className="plan-box hi">
              <span className="ok tiny">500k $STIPEND (0% fee)</span>
              <b>{fmt.num(res.plans.wholesale500k.khypeNeeded, 1)} kHYPE</b>
              <span className="muted tiny">Includes $7.50/mo free frontier</span>
            </div>
            <div className="plan-box">
              <span className="ok tiny">2M $STIPEND (0% fee)</span>
              <b>{fmt.num(res.plans.patron2m.khypeNeeded, 1)} kHYPE</b>
              <span className="muted tiny">Includes $30/mo free frontier</span>
            </div>
          </div>
          <div className="row gap-8 mt-10">
            <Link className="btn ghost sm" to="/token">Get $STIPEND tier</Link>
            <Link className="btn ghost sm" to="/models">Inspect model prices</Link>
          </div>
        </div>
      )}
    </section>
  )
}
