import sharp from "sharp"

export const MAX_IMAGE_DIMENSION = 2000

const FORMAT_BY_MIME = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/jpg": "jpeg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/tiff": "tiff",
} as const

type SupportedMime = keyof typeof FORMAT_BY_MIME

type FileLikePart = {
  type: string
  mime?: string
  url?: string
}

function parseDataUrl(url: string) {
  const match = url.match(/^data:([^;]+);base64,(.+)$/s)
  if (!match) return null
  return {
    mime: match[1],
    base64: match[2],
  }
}

export async function downscaleImageDataUrl(url: string, mime: string) {
  const format = FORMAT_BY_MIME[mime as SupportedMime]
  const parsed = parseDataUrl(url)
  if (!format || !parsed || parsed.mime !== mime) return url

  try {
    const input = Buffer.from(parsed.base64, "base64")
    const metadata = await sharp(input, { animated: false }).metadata()
    if ((metadata.pages ?? 1) > 1) {
      return url
    }

    const orientationSwapsDimensions = [5, 6, 7, 8].includes(metadata.orientation ?? 1)
    const width = orientationSwapsDimensions ? (metadata.height ?? 0) : (metadata.width ?? 0)
    const height = orientationSwapsDimensions ? (metadata.width ?? 0) : (metadata.height ?? 0)

    if (!width || !height || Math.max(width, height) <= MAX_IMAGE_DIMENSION) {
      return url
    }

    const resized = await sharp(input, { animated: false })
      .rotate()
      .resize({
        width: MAX_IMAGE_DIMENSION,
        height: MAX_IMAGE_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .toFormat(format)
      .toBuffer()

    return `data:${mime};base64,${resized.toString("base64")}`
  } catch {
    return url
  }
}

export async function rewriteMessageParts<T extends FileLikePart>(parts: T[]) {
  return Promise.all(
    parts.map(async (part) => {
      if (part.type !== "file") return part
      if (!part.mime?.startsWith("image/")) return part
      if (!part.url) return part

      const url = await downscaleImageDataUrl(part.url, part.mime)
      if (url === part.url) return part

      return {
        ...part,
        url,
      }
    }),
  )
}

// OpenCode 2: the session `context` hook hands over model messages
// (`@opencode-ai/ai` Message). Images are `media` parts whose `data` is a
// data URL, raw base64 or bytes, or `file` items inside a tool result.

type ContentPartLike = {
  type?: string
  mediaType?: string
  data?: unknown
  result?: { type?: string; value?: unknown }
}

type ToolFileLike = { type?: string; mime?: string; uri?: unknown }

function base64Of(dataUrl: string) {
  return dataUrl.slice(dataUrl.indexOf(",") + 1)
}

export async function downscaleMediaData(data: unknown, mime: string): Promise<unknown> {
  if (data instanceof Uint8Array) {
    const url = `data:${mime};base64,${Buffer.from(data).toString("base64")}`
    const resized = await downscaleImageDataUrl(url, mime)
    return resized === url ? data : new Uint8Array(Buffer.from(base64Of(resized), "base64"))
  }
  if (typeof data !== "string") return data
  if (data.startsWith("data:")) return downscaleImageDataUrl(data, mime)
  // http(s):, file: and other URLs are left to the provider.
  if (/^[a-z][a-z0-9+.-]*:/i.test(data)) return data
  const url = `data:${mime};base64,${data}`
  const resized = await downscaleImageDataUrl(url, mime)
  return resized === url ? data : base64Of(resized)
}

async function rewriteToolFile(item: ToolFileLike) {
  if (item?.type !== "file" || !item.mime?.startsWith("image/")) return item
  const uri = await downscaleMediaData(item.uri, item.mime)
  return uri === item.uri ? item : { ...item, uri }
}

export async function rewriteContentPart<T extends ContentPartLike>(part: T): Promise<T> {
  if (part?.type === "media" && part.mediaType?.startsWith("image/")) {
    const data = await downscaleMediaData(part.data, part.mediaType)
    return data === part.data ? part : { ...part, data }
  }
  if (part?.type === "tool-result" && part.result?.type === "content" && Array.isArray(part.result.value)) {
    const value = await Promise.all(part.result.value.map(rewriteToolFile))
    const changed = value.some((item, index) => item !== (part.result!.value as unknown[])[index])
    return changed ? { ...part, result: { ...part.result, value } } : part
  }
  return part
}

export async function rewriteContextMessages(messages: Array<{ content?: unknown }>) {
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    message.content = await Promise.all(message.content.map(rewriteContentPart))
  }
}
