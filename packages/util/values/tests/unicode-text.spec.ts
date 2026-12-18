import { describe, expect, it } from 'vitest'
import { measureUnicodeText, readTextSizeLimits, textSizeIssue } from '../src/unicode-text.ts'

describe('explicit Unicode text sizes', () => {
  it.each([
    ['', 0, 0], ['ASCII', 5, 5], ['中文', 2, 6], ['😀', 1, 4], ['A中😀', 3, 8],
    ['e\u0301', 2, 3], ['é', 1, 2], ['\r\n', 2, 2], ['👩‍💻', 3, 11],
  ] as const)('measures %j without normalization', (text, characters, bytes) => {
    expect(measureUnicodeText(text)).toEqual({ characters, bytes })
    expect(textSizeIssue(text, { max_unicode_characters: characters || 1, max_utf8_bytes: bytes || 1 })).toBeUndefined()
    if (characters > 1) expect(textSizeIssue(text, { max_unicode_characters: characters - 1 })).toBe('limit')
    if (bytes > 1) expect(textSizeIssue(text, { max_utf8_bytes: bytes - 1 })).toBe('limit')
  })
  it.each(['\ud800', '\udfff', 'valid\ud800tail', '\udc00\ud800'])('rejects unpaired surrogates %j', (text) => {
    const original = text
    expect(measureUnicodeText(text)).toBeNull()
    expect(textSizeIssue(text, { max_unicode_characters: 1000 })).toBe('invalid')
    expect(text).toBe(original)
  })
  it('keeps the two units independent and returns detached limits', () => {
    const input = { max_unicode_characters: 3, max_utf8_bytes: 8 }
    const limits = readTextSizeLimits(input)
    expect(limits).toEqual(input); expect(limits).not.toBe(input)
    expect(textSizeIssue('A中😀', input)).toBeUndefined()
    expect(textSizeIssue('A中😀', { max_utf8_bytes: 7 })).toBe('limit')
    expect(textSizeIssue('A中😀', { max_unicode_characters: 2 })).toBe('limit')
    expect(readTextSizeLimits({})).toEqual({})
  })
  it.each([null, undefined, [], 3, '3', { max_utf8_bytes: 0 }, { max_unicode_characters: -1 },
    { max_utf8_bytes: 1.5 }, { max_utf8_bytes: Number.NaN }, { max_utf8_bytes: Infinity },
    { max_utf8_bytes: Number.MAX_SAFE_INTEGER + 1 }, { max_utf8_bytes: '8' },
    { max_utf8_bytes: undefined }, { max_length: 8 }, { max_utf8_bytes: 8, unit: 'bytes' },
  ])('rejects unsupported limit metadata %j', (value) => { expect(readTextSizeLimits(value)).toBeNull() })
})
