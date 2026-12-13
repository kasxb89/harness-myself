/** Detached writable logs for synchronous media tool and replay fixtures. */
import { Context } from '@deepseek-ai/cordis'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session } from '@deepseek-ai/dsh-session-store'

/** Replay borrowed events through the current log validator and real Session surface. */
export function mediaSession(id: SessionId, seed: readonly SessionEvent[] = [], header?: SessionHeader): Session {
  const log = checkSessionLog(id, header ?? buildSessionHeader(id), seed, undefined, 'snapshot')
  const data = new ArraySessionData(log, new MemorySessionDataService(new Context()))
  return Session.fromData(data, { mode: 'create' })
}
