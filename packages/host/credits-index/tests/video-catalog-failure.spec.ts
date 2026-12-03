/** Catalog reads retain safe causes without granting generation retries. */
import { expect, it } from 'vitest'
import { CreativeError } from '../src/creative-store.ts'
import { MediaCatalogReadError } from '../src/media-catalog-cache.ts'
import { MediaV2Error } from '../src/media-v2-client.ts'
import { MediaV2ProtocolError } from '../src/media-v2-protocol.ts'
import { canListLegacyVideoModels, videoCatalogFailure } from '../src/video-catalog-failure.ts'
import { VideoProjectError } from '../src/video-project.ts'

it.each([[401, 'AUTH'], [403, 'AUTH'], [429, 'RATE_LIMIT'], [408, 'HTTP_REQUEST_TIMEOUT'],
  [504, 'HTTP_REQUEST_TIMEOUT'], [503, 'SERVER']] as const)('reports native directory HTTP %s as %s', (status, code) => {
  expect(videoCatalogFailure(new MediaV2Error('operation_unknown', 'private-remote-body', status))).toMatchObject({ code })
  expect(videoCatalogFailure(new MediaCatalogReadError(`HTTP_${String(status)}`))).toMatchObject({ code })
  expect(videoCatalogFailure(new CreativeError(`HTTP_${String(status)}`, status, 'private-remote-body'))).toMatchObject({ code })
  expect(JSON.stringify(videoCatalogFailure(new MediaV2Error('operation_unknown', 'private-remote-body', status))))
    .not.toContain('private')
})

it.each([['ENOTFOUND', 'NETWORK_DNS'], ['CERT_HAS_EXPIRED', 'NETWORK_TLS'], ['ECONNRESET', 'TRANSPORT'],
  ['ETIMEDOUT', 'TIMEOUT']] as const)('keeps structured %s without exposing exception text', (code, expected) => {
  const failure = videoCatalogFailure(new TypeError('private-url-and-token', { cause: Object.assign(new Error('private'), { code }) }))
  expect(failure.code).toBe(expected)
  expect(failure.message).not.toContain('private')
  expect(canListLegacyVideoModels(failure)).toBe(true)
})

it.each([['network_unavailable', 'TRANSPORT'], ['network_dns', 'NETWORK_DNS'], ['network_tls', 'NETWORK_TLS'],
  ['request_timeout', 'TIMEOUT'], ['operation_cancelled', 'ABORTED'], ['request_unavailable', 'MODEL_CATALOG_UNAVAILABLE'],
  ['response_invalid', 'MODEL_CATALOG_INVALID'], ['receipt_invalid', 'MODEL_CATALOG_INVALID'],
  ['receipt_storage_unavailable', 'LOCAL_STATE_UNAVAILABLE'], ['auth_required', 'AUTH_REQUIRED'],
  ['account_changed', 'ACCOUNT_CHANGED']] as const)('retains local native %s without inventing an HTTP failure', (code, expected) => {
  const error = new MediaV2Error(code, 'private-local-detail', 0)
  const failure = videoCatalogFailure(error)
  expect(failure.code).toBe(expected)
  expect(failure.message).not.toContain('private')
  expect(error.status).toBe(0)
  if (['ABORTED', 'AUTH_REQUIRED', 'ACCOUNT_CHANGED', 'LOCAL_STATE_UNAVAILABLE'].includes(expected)) {
    expect(canListLegacyVideoModels(failure)).toBe(false)
  }
})

it('distinguishes invalid metadata, cancellation and owner changes from unavailable models', () => {
  expect(videoCatalogFailure(new MediaV2ProtocolError())).toMatchObject({ code: 'MODEL_CATALOG_INVALID' })
  expect(videoCatalogFailure(new MediaV2Error('operation_unknown', 'private-body', 200)))
    .toMatchObject({ code: 'MODEL_CATALOG_INVALID' })
  const cancelled = new AbortController()
  cancelled.abort()
  const stopped = videoCatalogFailure(new Error('private'), cancelled.signal)
  expect(stopped.code).toBe('ABORTED')
  expect(canListLegacyVideoModels(stopped)).toBe(false)
  for (const failure of [videoCatalogFailure(new VideoProjectError('VIDEO_ACCOUNT_CHANGED', '当前账号已变化')),
    videoCatalogFailure(new VideoProjectError('VIDEO_ACCOUNT_REQUIRED', '需要登录')),
    videoCatalogFailure(new MediaV2Error('account_changed', 'private-account-detail', 409)),
    videoCatalogFailure(new MediaV2Error('auth_required', 'private-auth-detail', 409)),
    videoCatalogFailure(new CreativeError('ACCOUNT_UNAVAILABLE', 409, '暂时不能验证账号'))]) {
    expect(canListLegacyVideoModels(failure)).toBe(false)
  }
  expect(videoCatalogFailure(new CreativeError('MODEL_CONFIG_CHANGED', 409, '配置已变化')))
    .toEqual({ code: 'MODEL_CONFIG_CHANGED', message: '配置已变化' })
})
