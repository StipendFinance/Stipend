import { useEffect, useState } from 'react'
import { concatHex, keccak256, toHex, type Hex } from 'viem'
import { api, fmt, type VerifyProof } from '../api'
import { pub, txUrl } from '../chain'
import { useReveal } from '../motion'

type Row = { id: number; addr: string; kind: string; usd: number; ref: string; at: string }

function recomputeRoot(leafHash: Hex, proof: Hex[]): Hex {
  let cur: Hex = leafHash
  for (const sib of proof) {
    const a = cur.toLowerCase() < sib.toLowerCase() ? cur : sib
    const b = cur.toLowerCase() < sib.toLowerCase() ? sib : cur
    cur = keccak256(concatHex([a, b]))
  }
  return cur
}

export default function Verify() {
  const [recent, setRecent] = useState<Row[]>([])
  const [idInput, setIdInput] = useState('')
  const [proof, setProof] = useState<VerifyProof | null>(null)
  const [check, setCheck] = useState<{ ok: boolean; detail: string } | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    api<{ rows: Row[] }>('/verify/recent').then((r) => setRecent(r.rows)).catch(() => {})
  }, [])
  useReveal(true)

  async function inspect(id: number) {
    setErr(''); setCheck(null); setIdInput(String(id))
    try {
      const p = await api<VerifyProof>(`/verify/${id}`)
      setProof(p)
      const localLeaf = keccak256(toHex(p.leaf))
      const localRoot = recomputeRoot(localLeaf, p.proof as Hex[])
      if (localRoot.toLowerCase() !== p.computedRoot.toLowerCase()) {
        setCheck({ ok: false, detail: 'Local Merkle recomputation did not match.' })
        return
      }
      if (p.anchorTx) {
        const tx = await pub.getTransaction({ hash: p.anchorTx as Hex })
        const rootHex = localRoot.slice(2).toLowerCase()
        const onChainOk = tx.input.toLowerCase().includes(rootHex)
        setCheck({
          ok: onChainOk,
          detail: onChainOk
            ? `Verified in browser: keccak256 root ${localRoot.slice(0, 14)}… matches Elysium tx calldata.`
            : 'Transaction calldata did not contain this root.',
        })
      } else {
        setCheck({ ok: true, detail: `Merkle proof valid locally (${localRoot.slice(0, 14)}…). Current hour anchors on Elysium at the top of the hour.` })
      }
    } catch (e) { setErr((e as Error).message) }
  }

  return (
    <div className="stack">
      <section className="card" data-r>
        <h2 className="serif">Verify any ledger receipt</h2>
        <p className="lead">Every credit, yield harvest, $STIPEND burn, and AI call is sealed hourly into a sorted-pair keccak256 Merkle tree anchored on Elysium. Pick any ledger row below or enter an ID to recompute and check the inclusion proof directly against Elysium RPC in your browser.</p>
        <div className="form-row">
          <input inputMode="numeric" placeholder="Ledger ID (e.g. 12)" value={idInput} onChange={(e) => setIdInput(e.target.value.replace(/[^0-9]/g, ''))} />
          <button className="btn" disabled={!idInput} onClick={() => inspect(Number(idInput))}>Verify proof</button>
        </div>
        {err && <p className="msg bad">{err}</p>}
        {check && <p className={'msg ' + (check.ok ? 'ok' : 'bad')}>{check.detail}</p>}
      </section>

      {proof && (
        <section className="card" data-r>
          <div className="card-h">
            <h3>Receipt #{proof.id} ({proof.kind})</h3>
            {proof.anchorTx && <a href={txUrl(proof.anchorTx)} target="_blank" rel="noreferrer">Elysium anchor tx</a>}
          </div>
          <div className="quote">
            <span>Leaf preimage</span><code>{proof.leaf}</code>
            <span>Leaf keccak256</span><code>{proof.leafHash}</code>
            <span>Computed root</span><code>{proof.computedRoot}</code>
            <span>Proof depth</span><b>{proof.proof.length} siblings ({proof.totalLeaves} rows in hour)</b>
          </div>
          {proof.proof.length > 0 && (
            <pre className="code sm">{JSON.stringify(proof.proof, null, 2)}</pre>
          )}
        </section>
      )}

      <section className="card" data-r>
        <h3>Recent ledger receipts</h3>
        <div className="table">
          {recent.map((r) => (
            <div className="tr" key={r.id}>
              <span className={'tag ' + r.kind}>{r.kind}</span>
              <code>#{r.id}</code>
              <span>{fmt.short(r.addr)} · {r.usd >= 0 ? '+' : '−'}{fmt.usd(Math.abs(r.usd), 5)}</span>
              <span className="at">{fmt.ago(r.at)}</span>
              <button className="btn ghost sm" onClick={() => inspect(r.id)}>Verify</button>
            </div>
          ))}
          {recent.length === 0 && <p className="empty">No ledger rows yet.</p>}
        </div>
      </section>
    </div>
  )
}
