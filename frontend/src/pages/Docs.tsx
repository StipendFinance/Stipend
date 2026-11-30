import { useSession } from '../session'
import { addrUrl } from '../chain'
import { useReveal } from '../motion'
import { GITHUB_URL, GitHubIcon, XIcon, X_HANDLE, X_URL } from '../social'

export default function Docs() {
  const { cfg, stats } = useSession()
  useReveal(!!cfg)
  return (
    <article className="card docs" data-r>
      <h2 className="serif">How Stipend works</h2>
      <h3>The vault</h3>
      <p>When you deposit kHYPE, the vault records its value in HYPE at Kinetiq's rate at that moment. That number is your principal. Whatever happens, a withdrawal gives you back kHYPE worth that much HYPE at the current rate, less any advance you still owe. Withdrawals cannot be paused.</p>
      <h3>Where the yield comes from</h3>
      <p>kHYPE is Kinetiq's staked HYPE. Staking rewards raise the kHYPE to HYPE rate over time (about 2% a year after Kinetiq's 10% fee). As the rate rises, your kHYPE is worth more HYPE than your principal. That difference is the yield.</p>
      <h3>Harvests and credits</h3>
      <p>The kHYPE rate lives on HyperEVM. A keeper reads it from Kinetiq's StakingAccountant and posts it to a rate oracle on Elysium. The oracle refuses jumps above 0.5% per post, and a rate below the last one stops harvests and advances until reviewed. Every hour the vault moves only the kHYPE above your principal to the treasury. 90% of its value becomes your credits at that hour's HYPE price; 10% backs the protocol floor.</p>
      <h3>Sponsor credit lines</h3>
      <p>Sponsors lock HYPE as first-loss collateral in SponsorCreditPool to open compute credit lines for active wallets or AI agents. Borrowers draw credits immediately and build an on-chain repayment score. Repayments return 25% of interest to the sponsor and route 75% into FloorTreasury; overdue draws are settled permissionlessly from sponsor collateral with a 1% keeper bounty.</p>
      <h3>Spend mandates and x402</h3>
      <p>Every API and MCP key carries a spend envelope: per-call cap, daily cap, monthly cap, allowed models, expiry date, optional successor address, and an instant kill switch. Key owners can anchor their mandate hash on-chain in MandateRegistry. Calls that exceed balance return an x402 payment challenge header so autonomous agents can quote and top up programmatically.</p>
      <h3>Smart routing and output-checked escrow</h3>
      <p>Setting model to auto routes simple prompts to a fast model and deep/code prompts to frontier models, recording exact cost savings on every receipt. Failed or empty upstream responses automatically refund the reserved credit hold to zero.</p>
      <h3>Redemption floor</h3>
      <p>FloorTreasury accumulates protocol reserves in native HYPE with no admin drain and no pause. Once the platform token is bound (one-shot, irreversible), holders can burn tokens for 98.5% of backing HYPE per token inside a 10% per-hour epoch capacity. Every redemption raises backing per remaining token.</p>
      <h3>Contracts on Elysium</h3>
      <ul className="addrs">
        {cfg?.vault && <li>StipendVault <a href={addrUrl(cfg.vault)} target="_blank" rel="noreferrer">{cfg.vault}</a></li>}
        {cfg?.oracle && <li>RateOracle <a href={addrUrl(cfg.oracle)} target="_blank" rel="noreferrer">{cfg.oracle}</a></li>}
        {cfg?.floor && <li>FloorTreasury <a href={addrUrl(cfg.floor)} target="_blank" rel="noreferrer">{cfg.floor}</a></li>}
        {cfg?.creditPool && <li>SponsorCreditPool <a href={addrUrl(cfg.creditPool)} target="_blank" rel="noreferrer">{cfg.creditPool}</a></li>}
        {cfg?.mandateRegistry && <li>MandateRegistry <a href={addrUrl(cfg.mandateRegistry)} target="_blank" rel="noreferrer">{cfg.mandateRegistry}</a></li>}
        <li>kHYPE <a href={addrUrl('0x248888d396a546a69a188f3deb476964e581e9d0')} target="_blank" rel="noreferrer">0x248888d396a546a69a188f3deb476964e581e9d0</a></li>
        <li>Rate source (HyperEVM) StakingAccountant 0x9209648Ec9D448EF57116B73A2f081835643dc7A</li>
        {stats?.userCap && <li>Vault deposit caps: {Number(BigInt(stats.userCap) / 10n ** 18n).toLocaleString()} kHYPE per wallet</li>}
      </ul>
      <h3>Links</h3>
      <ul className="addrs">
        <li>X <a href={X_URL} target="_blank" rel="noopener noreferrer" className="inline-x"><XIcon size={13} /> {X_HANDLE}</a></li>
        <li>GitHub <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="inline-x"><GitHubIcon size={14} /> StipendFinance/Stipend</a></li>
      </ul>
    </article>
  )
}
