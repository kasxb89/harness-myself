/** Explicit Unicode code-point and UTF-8 byte limits for unmodified text. */
export interface TextSizeLimits {
  readonly max_unicode_characters?: number
  readonly max_utf8_bytes?: number
}

/** Measurements of valid Unicode text, without normalization or replacement. */
export interface UnicodeTextSize { readonly characters: number; readonly bytes: number }

/**
 * Read optional positive integer text limits from JSON.
 * @param value - Limit object; unknown fields or invalid counts are unsupported.
 * @returns Detached limits, including an empty object, or null for malformed input.
 */
export function readTextSizeLimits(value: unknown): TextSizeLimits | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const result: { max_unicode_characters?: number; max_utf8_bytes?: number } = {}
  for (const key of Object.keys(row)) {
    if (key !== 'max_unicode_characters' && key !== 'max_utf8_bytes') return null
    const limit = row[key]
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) return null
    result[key] = limit
  }
  return result
}

/**
 * Count Unicode code points and UTF-8 bytes while preserving the supplied string.
 * @param text - Original text; unpaired UTF-16 surrogates cannot represent valid Unicode.
 * @returns Exact counts, or null instead of silently replacing an unpaired surrogate.
 */
export function measureUnicodeText(text: string): UnicodeTextSize | null {
  let characters = 0
  for (const character of text) {
    const unit = character.charCodeAt(0)
    if (character.length === 1 && unit >= 0xd800 && unit <= 0xdfff) return null
    characters++
  }
  return { characters, bytes: new TextEncoder().encode(text).byteLength }
}

/**
 * Check original text against explicitly declared units without rewriting it.
 * @param text - Original text to inspect.
 * @param limits - Previously decoded positive integer limits.
 * @returns Invalid Unicode or exceeded limits, otherwise undefined.
 */
export function textSizeIssue(text: string, limits: TextSizeLimits): 'invalid' | 'limit' | undefined {
  const size = measureUnicodeText(text)
  if (size === null) return 'invalid'
  if (limits.max_unicode_characters !== undefined && size.characters > limits.max_unicode_characters
    || limits.max_utf8_bytes !== undefined && size.bytes > limits.max_utf8_bytes) return 'limit'
  return undefined
}
