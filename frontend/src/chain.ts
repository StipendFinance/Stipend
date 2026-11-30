import { createPublicClient, defineChain, http, parseAbi } from 'viem'

export const elysium = defineChain({
  id: 99901,
  name: 'Elysium',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.elysium.kinetiq.xyz'] } },
  blockExplorers: { default: { name: 'Elysium Explorer', url: 'https://elysium.kinetiq.xyz' } },
})
export const pub = createPublicClient({ chain: elysium, transport: http() })
export const KHYPE = '0x248888D396A546A69A188f3Deb476964e581E9d0' as const
export const erc20 = parseAbi([
  'function approve(address s, uint256 a) returns (bool)',
  'function allowance(address o, address s) view returns (uint256)',
  'function balanceOf(address a) view returns (uint256)',
])
export const vaultAbi = parseAbi([
  'function deposit(uint256 kIn)',
  'function withdraw(uint256 kOut)',
  'function advance(uint256 hypeAmount)',
])
export const creditPoolAbi = parseAbi([
  'function openLine(address borrower, uint16 feeBps, uint32 periodSec) payable returns (uint256)',
  'function closeLine(uint256 lineId)',
  'function draw(uint256 lineId, uint256 amountHype)',
  'function repay(uint256 lineId) payable',
  'function settleDefault(uint256 lineId)',
])
export const mandateRegistryAbi = parseAbi([
  'function setMandate(bytes32 keyHash, address successor, uint64 perCallMicro, uint64 dailyMicro, uint64 monthlyMicro, uint64 expiresAt, bytes32 modelSetHash)',
  'function revokeMandate(bytes32 keyHash)',
])
export const floorAbi = parseAbi([
  'function depositReserve() payable',
  'function redeem(uint256 tokenAmount, uint256 minHypeOut) returns (uint256)',
])
export const txUrl = (h: string) => `https://elysium.kinetiq.xyz/tx/${h}`
export const addrUrl = (a: string) => `https://elysium.kinetiq.xyz/address/${a}`
