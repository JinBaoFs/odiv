export type Metadata = { name?: string; description?: string; image?: string }

const gateways = [...new Set([
  process.env.NEXT_PUBLIC_IPFS_GATEWAY?.trim() || 'https://gateway.pinata.cloud',
  'https://gateway.pinata.cloud',
  'https://ipfs.io',
].map(gateway => gateway.replace(/\/+$/, '')))]

export function resourceUrls(uri: string) {
  const path = /^ipfs:\/\/(?:ipfs\/)?([a-zA-Z0-9]+(?:\/[^?#]*)?)$/.exec(uri)?.[1]
  if (path) return gateways.map(gateway => `${gateway}/ipfs/${path}`)
  try {
    const url = new URL(uri)
    if (url.protocol === 'https:') return [url.href]
  } catch {
    // Unknown URI schemes and malformed addresses cannot be displayed.
  }
  return []
}

export async function readMetadata(uri: string): Promise<Metadata> {
  for (const url of resourceUrls(uri)) {
    try {
      const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8_000) })
      if (!response.ok) continue
      const value: unknown = await response.json()
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const { name, description, image } = value as Record<string, unknown>
      return {
        name: typeof name === 'string' ? name : undefined,
        description: typeof description === 'string' ? description : undefined,
        image: typeof image === 'string' ? image : undefined,
      }
    } catch {
      // Try the next IPFS gateway.
    }
  }
  return {}
}

export async function uploadPublicFile(file: File, jwt: string) {
  const form = new FormData()
  form.append('file', file)
  form.append('network', 'public')
  const response = await fetch('https://uploads.pinata.cloud/v3/files', {
    method: 'POST',
    signal: AbortSignal.timeout(45_000),
    headers: { Authorization: `Bearer ${jwt}` },
    body: form,
  })
  if (!response.ok) throw new Error()
  const { data } = await response.json()
  if (typeof data?.cid !== 'string' || !/^[a-zA-Z0-9]+$/.test(data.cid)) {
    throw new Error()
  }
  return `ipfs://${data.cid}`
}
