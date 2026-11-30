import { PrivyProvider, useConnectWallet, useWallets } from '@privy-io/react-auth'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { createWalletClient, custom, type Hex } from 'viem'
import { elysium, pub } from './chain'
import { WalletCtx, type TxReq } from './wallet-ctx'

const APP_ID = import.meta.env.VITE_PRIVY_APP_ID as string
const PICK = 'stipend.wallet'

function Bridge({ children }: { children: ReactNode }) {
  const { wallets, ready } = useWallets()
  const [picked, setPicked] = useState<string | null>(() => localStorage.getItem(PICK))
  const { connectWallet } = useConnectWallet({
    onSuccess: ({ wallet }) => { localStorage.setItem(PICK, wallet.address); setPicked(wallet.address) },
  })
  const w = useMemo(() => wallets.find((x) => x.address.toLowerCase() === picked?.toLowerCase()) || null, [wallets, picked])

  const client = useCallback(async () => {
    if (!w) throw new Error('Connect a wallet first')
    if (w.chainId !== `eip155:${elysium.id}`) await w.switchChain(elysium.id)
    const provider = await w.getEthereumProvider()
    return createWalletClient({ account: w.address as Hex, chain: elysium, transport: custom(provider) })
  }, [w])

  const send = useCallback(async (tx: TxReq) => {
    const c = await client()
    try {
      const h = await c.sendTransaction({ to: tx.to, data: tx.data, value: tx.value, gas: tx.gas, chain: elysium })
      const rc = await pub.waitForTransactionReceipt({ hash: h, timeout: 90_000 })
      if (rc.status !== 'success') throw new Error('Transaction reverted')
      return h
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e)
      if (/reject|denied|4001/i.test(m)) throw new Error('You declined in the wallet.')
      throw new Error(m.split('\n')[0].slice(0, 160))
    }
  }, [client])

  const sign = useCallback(async (msg: string) => {
    const c = await client()
    try { return await c.signMessage({ account: c.account!, message: msg }) } catch (e) {
      const m = e instanceof Error ? e.message : String(e)
      throw new Error(/reject|denied|4001/i.test(m) ? 'You declined in the wallet.' : m.split('\n')[0].slice(0, 160))
    }
  }, [client])

  useEffect(() => { if (ready && picked && wallets.length && !w) { /* wallet gone */ } }, [ready, picked, wallets, w])

  const api = useMemo(() => ({
    ready,
    address: w?.address.toLowerCase() ?? null,
    connect: () => connectWallet({ description: 'Connect the wallet that holds your kHYPE on Elysium.' } as never),
    disconnect: () => { localStorage.removeItem(PICK); setPicked(null); w?.disconnect?.() },
    send, sign,
  }), [ready, w, connectWallet, send, sign])
  return <WalletCtx.Provider value={api}>{children}</WalletCtx.Provider>
}

export default function PrivyRoot({ children, dark }: { children: ReactNode; dark: boolean }) {
  return (
    <PrivyProvider
      appId={APP_ID}
      config={{
        appearance: { theme: dark ? 'dark' : 'light', accentColor: '#1f45e0', landingHeader: 'Connect to Stipend', walletChainType: 'ethereum-only', showWalletLoginFirst: true },
        supportedChains: [elysium],
        defaultChain: elysium,
        embeddedWallets: { ethereum: { createOnLogin: 'off' } },
      }}
    >
      <Bridge>{children}</Bridge>
    </PrivyProvider>
  )
}
