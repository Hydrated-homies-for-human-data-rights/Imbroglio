// The extension's Chrome Web Store address, from EXTENSION_STORE_URL, when it
// is a chromewebstore.google.com https link; null until it is set. Pages that
// use it are built ahead of time, so a change needs a redeploy.
export function storeUrl(): string | null {
  const raw = process.env.EXTENSION_STORE_URL?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    return url.protocol === "https:" && url.hostname === "chromewebstore.google.com" ? url.toString() : null
  } catch {
    return null
  }
}
