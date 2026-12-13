/** Shared projection of the live LLM registry into the browser model catalog. */

import { brandString } from '@deepseek-ai/dsh-brand'
import { cloneTextCapabilities, effectiveTextCapability, textCapabilityImageAvailable, textCapabilityRouteAvailable } from '@deepseek-ai/dsh-llm'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-settings'
import type { Context } from '@deepseek-ai/cordis'
import type {
  ModelCatalog, ModelCatalogSelection, ModelCatalogModel,
  ModelReasoning,
} from './types.ts'

/**
 * Build the browser model catalog without requiring a Session.
 * @param ctx - Host context carrying the live LLM registry.
 * @param defaultSelection - deployment default used before a Session selects a model.
 * @returns successful non-empty provider groups and isolated provider failures.
 */
export async function buildModelCatalog(
  ctx: Context,
  defaultSelection?: ModelCatalogSelection,
): Promise<ModelCatalog> {
  const providers = ctx.llm.listProviders()
  const configurable = new Map(ctx.llm.listConfigurableProviders().map(entry => [entry.provider, entry]))
  const catalog = await Promise.all(providers.map(async (provider) => {
    try {
      const models = await ctx.llm.listModels(provider.id)
      const entries = await Promise.all(models.map(async (model) => {
        const resolved = await ctx.llm.resolveModelInfo(provider.id, model.id)
        const limitSettings = resolved.limits?.managedScope === undefined ? undefined : configurable.get(provider.id)
        const presentation = ctx.waterfall('api-session/model-presentation', provider.id, model.id, () => undefined)
        const tools = effectiveTextCapability(resolved.textCapabilities, 'tools')
        const imageAvailable = textCapabilityImageAvailable(resolved.textCapabilities)
        const vision = imageAvailable ? effectiveTextCapability(resolved.textCapabilities, 'vision') : false
        const visionUnavailableReason = resolved.textCapabilities?.visionConfig?.operationalReason
        const reasoningAllowed = effectiveTextCapability(resolved.textCapabilities, 'reasoning')
        const capabilities = resolved.textCapabilities
        const alwaysOn = capabilities?.schemaVersion === 2 && capabilities.reasoningMode === 'always_on'
        const declaredEfforts = alwaysOn ? capabilities.reasoningControls?.properties.reasoning_effort?.enum ?? [] : undefined
        const allowedReasoningMode = capabilities?.schemaVersion !== 2 || capabilities.reasoningMode === 'configurable'
          || alwaysOn && declaredEfforts !== undefined && declaredEfforts.length > 0
        const efforts = reasoningAllowed === false || !allowedReasoningMode ? undefined
          : resolved.reasoning?.efforts.filter(effort => declaredEfforts === undefined || declaredEfforts.includes(effort.id))
        const defaultEffort = capabilities?.schemaVersion === 2 ? undefined : resolved.reasoning?.defaultEffort
        const reasoning: ModelReasoning | undefined = efforts === undefined || alwaysOn && efforts.length === 0 ? undefined : {
          efforts: efforts.map(effort => ({ id: effort.id, name: effort.name,
            ...effort.description === undefined ? {} : { description: effort.description },
          })),
          ...defaultEffort === undefined ? {} : { defaultEffort },
        }
        return {
          id: model.id,
          name: model.name,
          ...(model.badge === undefined ? {} : { badge: model.badge }),
          ...(model.description === undefined ? {} : { description: model.description }),
          ...presentation === undefined ? {} : { presentation: {
            ...presentation.description === undefined ? {} : { description: presentation.description },
            ...presentation.badge === undefined ? {} : { badge: presentation.badge },
          } },
          ...(reasoning === undefined ? {} : { reasoning }),
          ...resolved.limits === undefined ? {} : { limits: {
            ...resolved.limits,
            platform: { ...resolved.limits.platform },
            ...resolved.limits.override === undefined ? {} : { override: { ...resolved.limits.override } },
          } },
          ...limitSettings === undefined ? {} : { limitSettings: {
            settingsNs: limitSettings.settingsNs, settingsPath: [...limitSettings.settingsPath],
          } },
          ...resolved.inputModalities === undefined ? {} : { inputModalities: [...resolved.inputModalities] },
          ...resolved.textCapabilities === undefined ? {} : {
            textCapabilities: cloneTextCapabilities(resolved.textCapabilities),
            executionCapabilities: {
              available: textCapabilityRouteAvailable(resolved.textCapabilities),
              ...tools === undefined ? {} : { tools },
              ...vision === undefined ? {} : { vision },
              ...imageAvailable ? {} : {
                visionUnavailable: true,
                ...visionUnavailableReason === undefined ? {} : { visionUnavailableReason },
              },
              ...reasoningAllowed === undefined ? {} : { reasoning: reasoningAllowed },
            },
          },
        }
      }))
      return {
        kind: 'group' as const,
        group: { id: provider.id, name: provider.name, models: entries },
      }
    } catch (error) {
      return {
        kind: 'failure' as const,
        failure: {
          id: provider.id,
          name: provider.name,
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  }))
  const groups = catalog.flatMap(item => item.kind === 'group' ? [item.group] : [])
    .filter(group => group.models.length > 0)
  const policyDefault = ctx.get('agentDefaultModel')?.policySelection?.()
  return {
    default: { ...(defaultSelection ?? ctx.agentDefaultModel.currentSelection()) },
    ...policyDefault === undefined ? {} : { policyDefault },
    routableProviders: groups.map(group => group.id),
    groups,
    failures: catalog.flatMap(item => item.kind === 'failure' ? [item.failure] : []),
  }
}

/**
 * Check configured provider API-key references independently of model availability.
 * @param ctx - Host registry, settings, and credential services.
 * @returns whether any API-key provider has a configured credential.
 */
async function hasProviderApiKey(ctx: Context): Promise<boolean> {
  const settings = ctx.get('settings')
  const credentials = ctx.get('credentials')
  if (settings === undefined || credentials === undefined) {
    throw new RemoteError('models/provider-credentials-unavailable', 'provider credentials are unavailable', {})
  }
  const namespaces = settings.describe({ redactSecrets: true })
  for (const provider of ctx.llm.listConfigurableProviders()) {
    if (provider.provider === 'deepseek-account') continue
    let profile = namespaces.find(namespace => namespace.ns === provider.settingsNs)?.value
    for (const key of provider.settingsPath) {
      profile = typeof profile === 'object' && profile !== null ? Reflect.get(profile, key) : undefined
    }
    if (typeof profile !== 'object' || profile === null) continue
    const ref: unknown = Reflect.get(profile, 'apiKeyEnv')
    if (typeof ref === 'string' && ref.length > 0
      && (await credentials.describe(credentialRef(ref))).configured) return true
  }
  return false
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Supply display-only text for an already advertised exact provider/model row.
     * @mode waterfall
     * @param provider - Registered provider route owning the row.
     * @param model - Advertised model id; this event cannot add or rename a model.
     * @param next - Delegate to the remaining presentation providers.
     * @returns Optional plain text; undefined fields inherit and empty strings suppress inherited text.
     */
    'api-session/model-presentation'(
      provider: string, model: string, next: () => ModelCatalogModel['presentation'],
    ): ModelCatalogModel['presentation']
  }
  interface Context {
    /** Host model catalog and default-selection commands. */
    modelController: ModelController
  }
}

/** Global model selection API over the LLM registry and the configured Agent default. */
export class ModelController extends TypertRemoteService {
  static inject = ['llm', 'agentDefaultModel']

  /** @param ctx - Host context containing the model and configuration services. */
  constructor(ctx: Context) {
    super(ctx, 'modelController', { namespace: 'models' })
  }

  /**
   * Make the default an account model after login when no provider API key is configured.
   * A saved default naming a listed account model is retained with its reasoning effort.
   * @returns after saving the first available model or retaining the existing default.
   */
  @Remote
  async initializeDefaultModel(): Promise<void> {
    const provider = 'deepseek-account'
    if (await hasProviderApiKey(this.ctx)) return
    const catalog = await buildModelCatalog(this.ctx)
    const models = catalog.groups.find(group => group.id === provider)?.models ?? []
    const model = models[0]
    if (model === undefined) throw new RemoteError('models/provider-models-unavailable',
      `provider "${provider}" has no available models`, { provider })
    const saved = this.ctx.agentDefaultModel.currentSelection()
    if (saved.provider === provider && models.some(listed => listed.id === saved.model)) return
    const selection = { provider, model: model.id,
      ...model.reasoning?.defaultEffort === undefined ? {}
        : { reasoningEffort: brandString<ReasoningEffortId>(model.reasoning.defaultEffort) },
    }
    await this.ctx.agentDefaultModel.saveSelection(selection)
  }

  /**
   * Describe every currently routable model for Host-generation selectors.
   * @returns provider-grouped models, the deployment default, and isolated provider failures.
   */
  @Remote
  catalog(): Promise<ModelCatalog> {
    return buildModelCatalog(this.ctx)
  }
}
