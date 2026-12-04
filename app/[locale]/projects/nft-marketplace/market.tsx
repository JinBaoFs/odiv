'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { BaseError, formatEther, isAddress, parseEther, parseEventLogs, zeroAddress, type Hash } from 'viem'
import { useAccount, useWriteContract } from 'wagmi'
import { sepolia } from 'wagmi/chains'
import { useTranslations } from 'next-intl'
import projectStyles from '@/components/project-list.module.scss'
import { WalletButton } from './wallet'
import styles from './market.module.scss'
import { deployment, loadAssets, loadMarket, marketAbi, nftAbi, publicClient, type TokenCard } from './chain'
import { resourceUrls, uploadPublicFile } from './ipfs'

const views = ['market', 'assets', 'mint'] as const
type View = (typeof views)[number]

function shortAddress(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof BaseError) return error.shortMessage
  return error instanceof Error && error.message ? error.message : fallback
}

export function Market() {
  const t = useTranslations('NftMarket')
  const [view, setView] = useState<View>('market')
  const [busy, setBusy] = useState(false)
  const operationInProgress = useRef(false)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean; hash?: Hash }>()
  const { address, chainId } = useAccount()
  const { writeContractAsync } = useWriteContract()
  const cache = useQueryClient()
  const onNetwork = chainId === sepolia.id

  const collection = useQuery({
    queryKey: ['collection'],
    enabled: Boolean(deployment),
    queryFn: async () => {
      if (!deployment) throw new Error(t('missingDeployment'))
      const [owner, marketNft] = await Promise.all([
        publicClient.readContract({ address: deployment.nftAddress, abi: nftAbi, functionName: 'owner' }),
        publicClient.readContract({ address: deployment.marketAddress, abi: marketAbi, functionName: 'nft' }),
      ])
      if (marketNft.toLowerCase() !== deployment.nftAddress.toLowerCase()) throw new Error(t('collectionMismatch'))
      return owner
    },
  })
  const market = useQuery({ queryKey: ['market'], queryFn: loadMarket, enabled: collection.isSuccess && view === 'market' })
  const assets = useQuery({
    queryKey: ['assets', address],
    queryFn: () => address ? loadAssets(address) : [],
    enabled: collection.isSuccess && Boolean(address) && view === 'assets',
  })
  const isOwner = Boolean(address && collection.data && address.toLowerCase() === collection.data.toLowerCase())
  const canWrite = Boolean(deployment && address && onNetwork && collection.isSuccess)

  async function transact(label: string, write: () => Promise<Hash>) {
    setFeedback({ message: t('signing', {action: label}) })
    const hash = await write()
    setFeedback({ message: t('confirming', {action: label}), hash })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== 'success') throw new Error(t('reverted', {action: label}))
    return receipt
  }

  async function run(action: () => Promise<void>) {
    if (operationInProgress.current) return
    operationInProgress.current = true
    setBusy(true)
    setFeedback(undefined)
    try {
      await action()
    } catch (error) {
      setFeedback(previous => ({ message: errorMessage(error, t('failed')), error: true, hash: previous?.hash }))
    } finally {
      operationInProgress.current = false
      setBusy(false)
    }
  }

  async function refresh() {
    await Promise.all([cache.invalidateQueries({ queryKey: ['market'] }), cache.invalidateQueries({ queryKey: ['assets'] })])
  }

  async function list(tokenId: bigint, amount: string) {
    if (!deployment || !address || !canWrite) return
    const { nftAddress, marketAddress } = deployment
    await run(async () => {
      if (!/^\d+(?:\.\d{1,18})?$/.test(amount)) throw new Error(t('invalidPrice'))
      const price = parseEther(amount)
      if (price <= BigInt(0)) throw new Error(t('invalidPrice'))
      const [approved, operator] = await Promise.all([
        publicClient.readContract({ address: nftAddress, abi: nftAbi, functionName: 'getApproved', args: [tokenId] }),
        publicClient.readContract({ address: nftAddress, abi: nftAbi, functionName: 'isApprovedForAll', args: [address, marketAddress] }),
      ])
      if (approved.toLowerCase() !== marketAddress.toLowerCase() && !operator) {
        await transact(t('approve'), () => writeContractAsync({ account: address, chainId: sepolia.id, address: nftAddress, abi: nftAbi, functionName: 'approve', args: [marketAddress, tokenId] }))
      }
      const receipt = await transact(t('list'), () => writeContractAsync({ account: address, chainId: sepolia.id, address: marketAddress, abi: marketAbi, functionName: 'list', args: [tokenId, price] }))
      setFeedback({ message: t('listSuccess'), hash: receipt.transactionHash })
      await refresh()
    })
  }

  async function act(order: NonNullable<TokenCard['order']>, action: 'buy' | 'cancel') {
    if (!deployment || !address || !canWrite) return
    const { marketAddress } = deployment
    const label = action === 'buy' ? t('buy') : t('cancel')
    await run(async () => {
      const common = { account: address, chainId: sepolia.id, address: marketAddress, abi: marketAbi, args: [order.id] as const }
      const receipt = await transact(label, () => action === 'buy'
        ? writeContractAsync({ ...common, functionName: 'buy', value: order.price })
        : writeContractAsync({ ...common, functionName: 'cancel' }))
      setFeedback({ message: t('confirmed', {action: label}), hash: receipt.transactionHash })
      await refresh()
    })
  }

  async function mint(recipient: string, uri: string) {
    if (!deployment || !address || !canWrite || !isOwner) return
    if (!isAddress(recipient) || recipient === zeroAddress) throw new Error(t('invalidAddress'))
    const { nftAddress } = deployment
    const receipt = await transact(t('mint'), () => writeContractAsync({
      account: address, chainId: sepolia.id, address: nftAddress, abi: nftAbi,
      functionName: 'safeMint', args: [recipient, uri],
    }))
    const token = parseEventLogs({ abi: nftAbi, logs: receipt.logs, eventName: 'Transfer' })
      .find(log => log.address.toLowerCase() === nftAddress.toLowerCase() && log.args.from === zeroAddress)
    setFeedback({ message: token ? t('minted', {id: String(token.args.tokenId)}) : t('mintSuccess'), hash: receipt.transactionHash })
    await refresh()
  }

  const current = view === 'market' ? market : assets

  return (
    <section className={styles.shell}>
      <div className={styles.top}>
        <span className={styles.network}>Sepolia</span>
        <WalletButton />
      </div>
      <nav aria-label={t('title')}>
        {views.map(tab => <button key={tab} className="button" aria-pressed={view === tab} disabled={busy} onClick={() => setView(tab)}>{t(tab)}</button>)}
      </nav>
      <section className={styles.heading}>
        <h2 className="o-title-text-h2">{t(view)}</h2>
        {collection.isError && <button className="button" onClick={() => collection.refetch()} disabled={collection.isFetching}>{t('refresh')}</button>}
        {view !== 'mint' && collection.isSuccess && (view === 'market' || address) && <button className="button" onClick={() => current.refetch()} disabled={current.isFetching}>{t('refresh')}</button>}
      </section>
      {!deployment && <p className={styles.notice}>{t('missingDeployment')}</p>}
      {collection.isFetching && collection.isPending && <p className={styles.empty} role="status">{t('loading')}</p>}
      {collection.error && <p className={styles.error} role="alert">{errorMessage(collection.error, t('failed'))}</p>}
      {feedback && <p className={feedback.error ? styles.error : styles.notice} role={feedback.error ? 'alert' : 'status'}>
        {feedback.message}
        {feedback.hash && <> <a href={`https://sepolia.etherscan.io/tx/${feedback.hash}`} target="_blank" rel="noreferrer">{t('transaction')}</a></>}
      </p>}
      {view === 'mint' && <MintForm account={address} allowed={canWrite && isOwner} busy={busy} run={run} mint={mint} setFeedback={message => setFeedback({ message })} />}
      {view === 'assets' && !address && <p className={styles.empty}>{t('connectAssets')}</p>}
      {view !== 'mint' && collection.isSuccess && (view === 'market' || address) && <>
        {current.isPending && <p className={styles.empty} role="status">{t('loading')}</p>}
        {current.error && <p className={styles.error} role="alert">{errorMessage(current.error, t('failed'))}</p>}
        {current.data?.length === 0 && <p className={styles.empty}>{view === 'market' ? t('emptyMarket') : t('emptyAssets')}</p>}
        <div className={projectStyles.list}>{current.data?.map(card => {
          const order = card.order
          const ownOrder = Boolean(order && address && order.seller.toLowerCase() === address.toLowerCase())
          return <article className={styles.card} key={String(card.tokenId)}>
            <NftArtwork key={card.metadata.image} uri={card.metadata.image} name={card.metadata.name} />
            <div className={styles.cardBody}>
              <span className={styles.muted}>#{String(card.tokenId)}</span>
              <h3>{card.metadata.name || `oDiv #${card.tokenId}`}</h3>
              {card.metadata.description && (
                <p className={styles.description} title={card.metadata.description}>{card.metadata.description}</p>
              )}
              {order && <p><strong>{formatEther(order.price)} ETH</strong> <span className={styles.muted}>{view === 'market' ? shortAddress(order.seller) : order.available ? t('listed') : t('unavailable')}</span></p>}
              {view === 'market' && order && <button className="button primary" disabled={!canWrite || busy || ownOrder} onClick={() => void act(order, 'buy')}>{ownOrder ? t('ownOrder') : t('buy')}</button>}
              {view === 'assets' && ownOrder && order && (
                <button
                  type="button"
                  className={`${projectStyles.action} ${styles.cancelButton}`}
                  disabled={!canWrite || busy}
                  onClick={() => void act(order, 'cancel')}
                >
                  {t('cancel')}
                </button>
              )}
              {view === 'assets' && !ownOrder && <ListForm disabled={!canWrite || busy} onList={amount => list(card.tokenId, amount)} />}
            </div>
          </article>
        })}</div>
      </>}
    </section>
  )
}

function NftArtwork({ uri, name }: { uri?: string; name?: string }) {
  const t = useTranslations('NftMarket')
  const [attempt, setAttempt] = useState(0)
  const url = uri && resourceUrls(uri)[attempt]

  return (
    <div className={styles.art}>
      {url ? (
        <img
          key={url}
          src={url}
          alt={name || t('image')}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setAttempt(attempt + 1)}
        />
      ) : <span>{t('noImage')}</span>}
    </div>
  )
}

function ListForm({ disabled, onList }: { disabled: boolean; onList: (amount: string) => Promise<void> }) {
  const t = useTranslations('NftMarket')
  const [amount, setAmount] = useState('')
  return <form className={styles.listForm} onSubmit={event => { event.preventDefault(); void onList(amount.trim()) }}>
    <input className="input" aria-label={t('price')} placeholder={t('price')} inputMode="decimal" required value={amount} onChange={event => setAmount(event.target.value)} />
    <button className="button primary" disabled={disabled}>{t('list')}</button>
  </form>
}

type MintProps = {
  account?: string; allowed: boolean; busy: boolean; run: (action: () => Promise<void>) => Promise<void>
  mint: (recipient: string, uri: string) => Promise<void>; setFeedback: (message: string) => void
}

function MintForm({ account, allowed, busy, run, mint, setFeedback }: MintProps) {
  const t = useTranslations('NftMarket')
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState<string>()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [recipient, setRecipient] = useState('')
  const [jwt, setJwt] = useState('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySW5mb3JtYXRpb24iOnsiaWQiOiI5M2JhZGVkYi1iNmVlLTQ1NDQtODJjMi05YmMwMTM0NDRkYTQiLCJlbWFpbCI6ImppbmJhbzM1N0BnbWFpbC5jb20iLCJlbWFpbF92ZXJpZmllZCI6dHJ1ZSwicGluX3BvbGljeSI6eyJyZWdpb25zIjpbeyJkZXNpcmVkUmVwbGljYXRpb25Db3VudCI6MSwiaWQiOiJGUkExIn0seyJkZXNpcmVkUmVwbGljYXRpb25Db3VudCI6MSwiaWQiOiJOWUMxIn1dLCJ2ZXJzaW9uIjoxfSwibWZhX2VuYWJsZWQiOmZhbHNlLCJzdGF0dXMiOiJBQ1RJVkUifSwiYXV0aGVudGljYXRpb25UeXBlIjoic2NvcGVkS2V5Iiwic2NvcGVkS2V5S2V5IjoiNDU5MTNhMDAxNDdiNDkyNWQ3MzQiLCJzY29wZWRLZXlTZWNyZXQiOiJjYTkyNzM1ODRkZmFkYzgwNGIxOTI5NDFlM2EwNmIyOTZkN2Q1MTczNmI4MTk2M2RmNzliNzFmZDc0OGEzZGVhIiwiZXhwIjoxODI3OTEzOTAxfQ.73WaZSk8J2nptTmsdU-MRqcO5uwKFRv5FzdgVwiyUHQ')
  const [imageUri, setImageUri] = useState('')
  const [metadataUri, setMetadataUri] = useState('')

  useEffect(() => {
    if (!file) { setPreview(undefined); return }
    const objectUrl = URL.createObjectURL(file)
    setPreview(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [file])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!allowed) return
    void run(async () => {
      const to = recipient.trim() || account || ''
      if (!isAddress(to) || to === zeroAddress) throw new Error(t('invalidAddress'))
      let uri = metadataUri
      if (!uri) {
        if (!file || !name.trim() || !jwt.trim()) throw new Error(t('missingUpload'))
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 10 * 1024 * 1024) {
          throw new Error(t('invalidImage'))
        }
        setFeedback(t('uploading'))
        const upload = (value: File) => uploadPublicFile(value, jwt.trim()).catch(() => { throw new Error(t('uploadFailed')) })
        const image = imageUri || await upload(file)
        setImageUri(image)
        const json = JSON.stringify({ name: name.trim(), description: description.trim(), image })
        uri = await upload(new File([json], 'metadata.json', { type: 'application/json' }))
        setMetadataUri(uri)
        setJwt('')
      }
      if (!resourceUrls(uri).length) throw new Error(t('invalidUri'))
      await mint(to, uri)
    })
  }

  return <form className={styles.mintForm} onSubmit={submit}>
    {!allowed && <p className={styles.muted}>{t('ownerOnly')}</p>}
    {preview && <img className={styles.preview} alt={t('preview')} src={preview} />}
    <fieldset disabled={!allowed || busy}>
      <label>{t('image')}<input className="input" type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={event => { setFile(event.target.files?.[0]); setImageUri(''); setMetadataUri('') }} /></label>
      <label>{t('name')}<input className="input" value={name} onChange={event => { setName(event.target.value); setMetadataUri('') }} /></label>
      <label>{t('details')}<textarea className="input" value={description} onChange={event => { setDescription(event.target.value); setMetadataUri('') }} /></label>
      <label>{t('recipient')}<input className="input" value={recipient} placeholder={account || '0x…'} onChange={event => setRecipient(event.target.value)} /><small>{t('recipientHint')}</small></label>
      {file && !metadataUri && <label>{t('pinata')}<input disabled className="input" type="password" autoComplete="off" value={jwt} onChange={event => setJwt(event.target.value)} /></label>}
      <label>{t('metadataUri')}<input className="input" value={metadataUri} onChange={event => setMetadataUri(event.target.value.trim())} placeholder={t('uriHint')} /></label>
      <button className="button primary">{metadataUri ? t('mint') : t('uploadAndMint')}</button>
    </fieldset>
  </form>
}
