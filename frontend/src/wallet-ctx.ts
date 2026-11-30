import { createContext, useContext } from 'react'
import type { Hex } from 'viem'

export type TxReq = { to: Hex; data: Hex; value?: bigint; gas?: bigint }
export type WalletApi = {
  ready: boolean
  address: string | null
  connect: () => void
  disconnect: () => void
  send: (tx: TxReq) => Promise<Hex>
  sign: (msg: string) => Promise<Hex>
}
const noop = async () => { throw new Error('Wallet not loaded') }
export const WalletCtx = createContext<WalletApi>({ ready: false, address: null, connect: () => {}, disconnect: () => {}, send: noop, sign: noop })
export const useWallet = () => useContext(WalletCtx)
