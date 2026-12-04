import { createPublicClient, getAddress, http, isAddress, parseAbi, zeroAddress, type Address } from 'viem'
import { sepolia } from 'viem/chains'
import { readMetadata, type Metadata } from './ipfs'

export const rpcUrl = process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com'
export const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) })

function configuredAddress(value?: string) {
  return value && isAddress(value) ? getAddress(value) : undefined
}

const nftAddress = configuredAddress(process.env.NEXT_PUBLIC_NFT_ADDRESS ?? '0xa6abf98ac685e4b427fd26804b4dfec29428d79f')
const marketAddress = configuredAddress(process.env.NEXT_PUBLIC_MARKET_ADDRESS ?? '0xcb313530a35b0d3ef2ebdeab7964b35d3fcdf43d')

export const deployment = nftAddress && marketAddress && nftAddress !== zeroAddress && marketAddress !== zeroAddress
  ? { nftAddress, marketAddress }
  : undefined

export const nftAbi = parseAbi([
  'function owner() view returns (address)',
  'function nextTokenId() view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'function getApproved(uint256 tokenId) view returns (address)',
  'function isApprovedForAll(address owner, address operator) view returns (bool)',
  'function approve(address operator, uint256 tokenId)',
  'function safeMint(address to, string uri) returns (uint256)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
])

export const marketAbi = parseAbi([
  'function nft() view returns (address)',
  'function nextListingId() view returns (uint256)',
  'function activeListingId(uint256 tokenId) view returns (uint256)',
  'function listings(uint256 id) view returns (uint256 tokenId, address seller, uint256 price, uint8 status, uint256 transferVersion)',
  'function isPurchasable(uint256 id) view returns (bool)',
  'function list(uint256 tokenId, uint256 price) returns (uint256)',
  'function cancel(uint256 id)',
  'function buy(uint256 id) payable',
  'error InvalidPrice()',
  'error NotTokenOwner()',
  'error MissingApproval()',
  'error AlreadyListed()',
  'error InactiveListing()',
  'error NotSeller()',
  'error InvalidPayment(uint256 expected, uint256 actual)',
  'error ListingUnavailable()',
  'error PaymentFailed()',
])

export type Order = { id: bigint; tokenId: bigint; seller: Address; price: bigint; available: boolean }
export type TokenCard = { tokenId: bigint; metadata: Metadata; order?: Order }

const nftContract = nftAddress && { address: nftAddress, abi: nftAbi }
const marketContract = marketAddress && { address: marketAddress, abi: marketAbi }

function chunks<T>(values: T[], size: number) {
  const result: T[][] = []
  for (let start = 0; start < values.length; start += size) result.push(values.slice(start, start + size))
  return result
}

async function loadOrders(ids: bigint[]): Promise<Order[]> {
  if (!marketContract) return []
  const market = marketContract
  const orders: Order[] = []
  for (const group of chunks(ids, 50)) {
    const [records, availability] = await Promise.all([
      publicClient.multicall({
        allowFailure: false,
        contracts: group.map(id => ({ ...market, functionName: 'listings' as const, args: [id] as const })),
      }),
      publicClient.multicall({
        allowFailure: false,
        contracts: group.map(id => ({ ...market, functionName: 'isPurchasable' as const, args: [id] as const })),
      }),
    ])
    records.forEach(([tokenId, seller, price, status], index) => {
      if (status === 1) orders.push({ id: group[index], tokenId, seller, price, available: availability[index] })
    })
  }
  return orders
}

async function loadMetadata(ids: bigint[]) {
  const result = new Map<bigint, Metadata>()
  if (!nftContract) return result
  const nft = nftContract
  for (const group of chunks(ids, 12)) {
    const uris = await publicClient.multicall({
      contracts: group.map(id => ({ ...nft, functionName: 'tokenURI' as const, args: [id] as const })),
    })
    await Promise.all(uris.map(async (uri, index) => {
      result.set(group[index], uri.status === 'success' ? await readMetadata(uri.result) : {})
    }))
  }
  return result
}

export async function loadMarket() {
  if (!marketContract) return []
  const nextId = await publicClient.readContract({ ...marketContract, functionName: 'nextListingId' })
  const orders: Order[] = []
  for (let id = nextId - BigInt(1); id > BigInt(0);) {
    const group: bigint[] = []
    while (id > BigInt(0) && group.length < 50) group.push(id--)
    orders.push(...(await loadOrders(group)).filter(order => order.available))
  }
  const metadata = await loadMetadata(orders.map(order => order.tokenId))
  return orders.map(order => ({ tokenId: order.tokenId, order, metadata: metadata.get(order.tokenId) ?? {} }))
}

export async function loadAssets(account: Address) {
  if (!nftContract || !marketContract) return []
  const nft = nftContract
  const market = marketContract
  const nextId = await publicClient.readContract({ ...nft, functionName: 'nextTokenId' })
  const owned: bigint[] = []
  const batchSize = BigInt(50)
  for (let start = BigInt(1); start < nextId; start += batchSize) {
    const group: bigint[] = []
    for (let id = start; id < start + batchSize && id < nextId; id++) group.push(id)
    const owners = await publicClient.multicall({
      contracts: group.map(id => ({ ...nft, functionName: 'ownerOf' as const, args: [id] as const })),
    })
    owners.forEach((owner, index) => {
      if (owner.status === 'success' && owner.result.toLowerCase() === account.toLowerCase()) owned.push(group[index])
    })
  }
  const orderIds: bigint[] = []
  for (const group of chunks(owned, 50)) {
    const ids = await publicClient.multicall({
      allowFailure: false,
      contracts: group.map(id => ({ ...market, functionName: 'activeListingId' as const, args: [id] as const })),
    })
    orderIds.push(...ids.filter(id => id > BigInt(0)))
  }
  const [orders, metadata] = await Promise.all([loadOrders(orderIds), loadMetadata(owned)])
  const ordersByToken = new Map(orders.map(order => [order.tokenId, order]))
  return owned.reverse().map(tokenId => ({ tokenId, metadata: metadata.get(tokenId) ?? {}, order: ordersByToken.get(tokenId) }))
}
