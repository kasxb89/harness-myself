/** Private disk formats from Yunshu 0.2.1-alpha.2, independent of the implementation under test. */
import { createHash } from 'node:crypto'

function sha(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * Produce a local login and the released records for its backend, account and login epoch.
 * @param backend - Loopback API root of the isolated fixture.
 * @param id - Numeric test account ID.
 * @param token - Synthetic login epoch.
 * @returns Released relative paths and exact records below plugin-data/credits.
 */
export function previousAccount(backend: string, id: string, token: string) {
  const expiresAt = '9999-01-01T00:00:00.000Z'
  const session = {
    token, backendBaseUrl: backend, expiresAt, account: { id, phone: '***' + id },
    upstream: { token: 'fixture-access-' + id, refresh: 'fixture-refresh-' + id, expiresAt },
    relay: { key: 'fixture-relay-' + id, id: Number(id) },
  }
  const owner = id + ':' + sha(token)
  const accountOwner = sha(JSON.stringify([backend, backend, id, token]))
  const scope = sha(JSON.stringify([backend, id]))
  const legacy = {
    schema_version: 1, scope, image: { model: 'image-' + id, parameters: { size: '1024x1024' } },
    video: { model: 'video-' + id, parameters: { seconds: 5 } },
  }
  const video = {
    model: 'native-video-' + id,
    parameters: {},
    native: { schema_version: 1, model_version: 'v1', intent: 'text', parameters: { seconds: 15, ratio: '16:9' } },
  }
  const successor = { ...legacy, schema_version: 2, video }
  const preference = 'media-preferences/' + scope
  const directory = 'media-v2/' + sha(backend + '\n' + owner)
  const operations = ['accepted', 'submitting', 'unknown'].map((state, index) => {
    const operation = '6b801091-ecf1-470f-a967-2b2ad4a9381' + String(index)
    const request = {
      client_operation_id: operation, model: video.model, model_version: 'v1', intent: 'text',
      parameters: { prompt: '离线测试 ' + id, seconds: 15, ratio: '16:9' }, assets: {},
    }
    const quote = {
      ...request, quote_id: 'fixture-' + operation, request_sha256: sha(JSON.stringify(request)),
      retail_cny: '0.30', credits: 300, credits_per_yuan: 1000, expires_at: 1782000600, operation_state: 'quoted',
    }
    const task = { id: 'fixture-task-' + id, model: request.model, kind: 'video', status: 'pending',
      is_final: false, created_at: 1782000000, updated_at: 1782000000, artifacts: [] }
    return { version: 1, state, owner, updated_at: 1782000000002 - index, request, quote,
      ...(state === 'accepted' ? { task } : {}) }
  })
  const files = new Map<string, string>()
  files.set(preference + '.json', JSON.stringify(legacy) + '\n')
  files.set(preference + '.v2.json', JSON.stringify(successor) + '\n')
  for (const row of operations) files.set(directory + '/' + row.request.client_operation_id + '.json', JSON.stringify(row) + '\n')
  return { session, accountOwner, scope, legacy, successor, preference, directory, operations, files }
}
