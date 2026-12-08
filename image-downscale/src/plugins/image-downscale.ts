import { rewriteContextMessages } from "../lib/image-downscale"

// OpenCode 2 plugin: a default definition with `id` and `setup`.
// The session `context` hook runs before every model request, so oversized
// images are downscaled before they reach the provider.
type Registration = { dispose(): Promise<void> | void }

type Context = {
  session: {
    hook(
      name: "context",
      callback: (event: { messages: Array<{ content?: unknown }> }) => Promise<void> | void,
    ): Promise<Registration>
  }
}

export const ImageDownscalePlugin = {
  id: "image-downscale",
  async setup(ctx: Context) {
    const registration = await ctx.session.hook("context", async (event) => {
      await rewriteContextMessages(event.messages)
    })
    return () => registration.dispose()
  },
}

export default ImageDownscalePlugin
