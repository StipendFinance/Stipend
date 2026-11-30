import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, fmt, type TeamWorkspace } from '../api'
import { addrUrl } from '../chain'
import { useReveal } from '../motion'
import { useSession } from '../session'
import { useWallet } from '../wallet-ctx'

export default function Teams() {
  const w = useWallet(); const s = useSession()
  const live = !!(w.address && s.me?.addr === w.address)
  const [data, setData] = useState<{ teams: TeamWorkspace[]; eligible: boolean; staked: number; requiredStake: number } | null>(null)
  const [name, setName] = useState('')
  const [memberAddr, setMemberAddr] = useState<Record<number, string>>({})
  const [seatName, setSeatName] = useState<Record<number, string>>({})
  const [seatCap, setSeatCap] = useState<Record<number, string>>({})
  const [freshKey, setFreshKey] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null)

  const load = useCallback(() => {
    if (live) api<{ teams: TeamWorkspace[]; eligible: boolean; staked: number; requiredStake: number }>('/teams').then(setData).catch(() => {})
  }, [live])

  useEffect(load, [load])
  useReveal(true)

  async function createTeam() {
    setMsg(null)
    try {
      await api('/teams', { method: 'POST', body: JSON.stringify({ name }) })
      setName(''); setMsg({ ok: true, t: 'Team workspace created.' }); load()
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) }
  }

  async function addMember(tid: number) {
    setMsg(null)
    try {
      await api(`/teams/${tid}/members`, { method: 'POST', body: JSON.stringify({ addr: memberAddr[tid] || '' }) })
      setMemberAddr((m) => ({ ...m, [tid]: '' })); load()
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) }
  }

  async function issueSeatKey(tid: number) {
    setMsg(null)
    try {
      const r = await api<{ key: string }>(`/teams/${tid}/keys`, {
        method: 'POST',
        body: JSON.stringify({ name: seatName[tid] || 'member-seat', dailyCapUsd: Number(seatCap[tid] || 10) }),
      })
      setFreshKey(r.key)
      setSeatName((m) => ({ ...m, [tid]: '' }))
      load()
    } catch (e) { setMsg({ ok: false, t: (e as Error).message }) }
  }

  return (
    <div className="stack">
      <section className="card" data-r>
        <div className="card-h">
          <h2 className="serif">Team &amp; DAO Stipend workspaces</h2>
          <Link to="/token" className="btn ghost sm">Stake $STIPEND</Link>
        </div>
        <p className="lead">Run an entire engineering team, trading desk, or DAO off one pooled kHYPE vault. Stake 1,000,000 $STIPEND to unlock shared workspaces, issue per-seat and per-bot API keys with individual daily caps, and revoke any seat instantly.</p>
        {!live ? (
          <div className="row"><button className="btn" onClick={w.address ? s.signIn : w.connect}>{w.address ? 'Sign in to open workspaces' : 'Connect wallet'}</button></div>
        ) : (
          <>
            <div className="live compact">
              <div><b>{fmt.num(data?.staked ?? 0, 0)}</b><span>your staked $STIPEND</span></div>
              <div><b>{fmt.num(data?.requiredStake ?? 1_000_000, 0)}</b><span>required stake to create</span></div>
              <div><b>{data?.eligible ? 'Unlocked' : 'Locked'}</b><span>workspace gate status</span></div>
            </div>
            <div className="form-row">
              <input placeholder="Workspace name (e.g. Hyperliquid Desk AI)" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} />
              <button className="btn" disabled={!data?.eligible || !name.trim()} onClick={createTeam}>Create workspace</button>
            </div>
            {!data?.eligible && <p className="fine">Stake 1,000,000 $STIPEND in StipendStake on <Link to="/token">/token</Link> to create a workspace and also earn streaming HYPE rewards + 3x day-one advances.</p>}
          </>
        )}
        {freshKey && <div className="fresh"><code>{freshKey}</code><span>Seat key shown once. Copy and send to your teammate or agent.</span></div>}
        {msg && <p className={'msg ' + (msg.ok ? 'ok' : 'bad')}>{msg.t}</p>}
      </section>

      {(data?.teams || []).map((tm) => (
        <section className="card" key={tm.id} data-r>
          <div className="card-h">
            <h3>{tm.name}</h3>
            <span className="tag yield">Pool balance {fmt.usd(tm.poolBalanceUsd, 2)}</span>
          </div>
          <div className="two">
            <div>
              <h4>Members ({tm.members.length})</h4>
              <div className="table">
                {tm.members.map((m) => (
                  <div className="tr" key={m.addr}>
                    <span className="tag">{m.role}</span>
                    <a href={addrUrl(m.addr)} target="_blank" rel="noreferrer">{fmt.short(m.addr)}</a>
                    <span />
                  </div>
                ))}
              </div>
              {tm.owner === s.me?.addr && (
                <div className="form-row">
                  <input placeholder="Member wallet 0x…" value={memberAddr[tm.id] || ''} onChange={(e) => setMemberAddr((x) => ({ ...x, [tm.id]: e.target.value }))} />
                  <button className="btn ghost sm" onClick={() => addMember(tm.id)}>Add member</button>
                </div>
              )}
            </div>
            <div>
              <h4>Seat &amp; agent keys ({tm.keys.length})</h4>
              <div className="table">
                {tm.keys.map((k) => (
                  <div className="tr" key={k.id}>
                    <b>{k.name}</b>
                    <code>{k.prefix}…</code>
                    <span>{k.calls} calls · {fmt.usd(k.spent30, 3)} / 30d</span>
                  </div>
                ))}
                {tm.keys.length === 0 && <p className="empty">No seat keys issued yet.</p>}
              </div>
              {tm.owner === s.me?.addr && (
                <div className="form-row">
                  <input placeholder="Seat label" value={seatName[tm.id] || ''} onChange={(e) => setSeatName((x) => ({ ...x, [tm.id]: e.target.value }))} />
                  <input style={{ maxWidth: 110 }} placeholder="$/day" value={seatCap[tm.id] || '10'} onChange={(e) => setSeatCap((x) => ({ ...x, [tm.id]: e.target.value.replace(/[^0-9.]/g, '') }))} />
                  <button className="btn sm" onClick={() => issueSeatKey(tm.id)}>Issue seat key</button>
                </div>
              )}
            </div>
          </div>
        </section>
      ))}
    </div>
  )
}
