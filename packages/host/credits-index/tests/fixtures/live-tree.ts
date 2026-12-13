/** Live ownership fixtures. Durable fork lineage does not confer a running delegation. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

/**
 * Exercise the real AgentRegistry and provide only the runtime subagent roots used by these fixtures.
 * @param ctx - Isolated test Host.
 * @returns Agent entry with explicit parent relationships and exact Agent identities.
 */
export function liveTree(ctx: Context) {
  const roots = new WeakMap<Agent, Agent>()
  const rootOf = (agent: Agent): Agent => roots.get(agent) ?? agent
  ctx.provide('subagents', { rootOf })
  return (agent: Agent, parent?: Agent) => {
    if (parent !== undefined) roots.set(agent, rootOf(parent))
    const detach = ctx.agents.enter(agent)
    return () => {
      detach()
      roots.delete(agent)
    }
  }
}
