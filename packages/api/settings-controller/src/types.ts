/**
 * Browser-safe failure vocabulary and model catalog values of the configuration
 * surfaces this package serves. The redacted views live with their seam in
 * `@deepseek-ai/dsh-settings/types`, whose Cordis event declarations already
 * register that file for the Client compilation face.
 *
 * @module @deepseek-ai/dsh-api-settings-controller/types
 */

import type { LlmModelBadge, LlmModelInfo, LlmModelLimits, LlmTextCapabilities } from '@deepseek-ai/dsh-llm/types'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /**
     * Every seam refusal that is not a stale write: an unregistered or malformed
     * namespace, a read-only provider, schema validation, storage.
     */
    'settings/rejected': { readonly ns: string }
    /**
     * The stored revision moved after the caller read it. Its own outcome rather
     * than an invalid request: the caller must re-read and re-apply.
     */
    'settings/conflict': { readonly ns: string; readonly expected: number; readonly actual: number }
    /**
     * The provider refused a valid credential write, for example because the
     * stored document no longer parses. The details name only the reference,
     * never the value.
     */
    'credential/rejected': { readonly ref: string }
    /** Default-model initialization cannot inspect configured provider API keys. */
    'models/provider-credentials-unavailable': Record<string, never>
    /** The account provider lists no model to save as the default. */
    'models/provider-models-unavailable': { readonly provider: string }
  }
}

/** Confirmation that the settings document was handed to the native editor. */
export interface SettingsDocumentOpenValue {
  readonly opened: true
}

/** One adapter-owned reasoning effort for an exact model route. */
export interface ModelReasoningEffort {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** Selectable reasoning metadata for one exact model route. */
export interface ModelReasoning {
  readonly efforts: readonly ModelReasoningEffort[]
  readonly defaultEffort?: string
}

/** Effective admission controls, separately projected from capability verification facts. */
export interface ModelExecutionCapabilities {
  readonly tools?: boolean
  readonly vision?: boolean
  /** Feature-level operational refusal, independent of vision verification facts. */
  readonly visionUnavailable?: boolean
  readonly visionUnavailableReason?: string
  readonly reasoning?: boolean
  readonly available: boolean
}

/** One model displayed inside its provider group. */
export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  readonly description?: string
  /** Display-only deployment text; omitted fields inherit, while empty strings suppress the inherited text. */
  readonly presentation?: {
    readonly description?: string
    readonly badge?: string
  }
  readonly reasoning?: ModelReasoning
  /** Provider-authored label shown beside the name; display data only. */
  readonly badge?: LlmModelBadge
  /** Explicit adapter input modalities; omission retains legacy intake behavior. */
  readonly inputModalities?: LlmModelInfo['inputModalities']
  /** Effective declared text execution controls, independent of display text. */
  readonly textCapabilities?: LlmTextCapabilities
  /** Normalized execution controls; unverified facts do not become negative booleans. */
  readonly executionCapabilities?: ModelExecutionCapabilities
  /** Effective capacities and separately retained platform ceilings and user choices. */
  readonly limits?: LlmModelLimits
  /** Existing settings owner for explicit limits; published only for the active managed scope. */
  readonly limitSettings?: { readonly settingsNs: string; readonly settingsPath: readonly string[] }
}

/** One provider and its successfully loaded model catalog. */
export interface ModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogModel[]
}

/** One provider whose model catalog lookup failed. */
export interface ModelCatalogFailure {
  readonly id: string
  readonly name: string
  readonly message: string
}

/** Exact model route saved as the deployment default. */
export interface ModelCatalogSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** Host-generation model catalog and the default used by unconfigured Sessions. */
export interface ModelCatalog {
  readonly default: ModelCatalogSelection
  /** Deployment recommendation, independent of any user-saved default. */
  readonly policyDefault?: ModelCatalogSelection
  /** Provider routes with at least one currently available catalog model. */
  readonly routableProviders: readonly string[]
  readonly groups: readonly ModelProviderGroup[]
  readonly failures: readonly ModelCatalogFailure[]
}
