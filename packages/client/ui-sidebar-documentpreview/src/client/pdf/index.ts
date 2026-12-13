/** Builtin PDF registration through document metadata and the keyed body slot. */
import type { Context } from '@deepseek-ai/cordis'
import { retainDocumentTabs } from '../document/tab-lifetime.ts'
import type {} from '../index.ts'
import type { DocumentPreviewDefinition } from '../document/registry.ts'
import type { PdfBodyInjected } from './pdf.tsx'
import { LazyPdfBody } from './LazyPdfBody.tsx'
import { LazyArtifactPdfBody } from './LazyArtifactPdfBody.tsx'
import type {} from '@deepseek-ai/dsh-client-ui-artifacts/client'
import { PDF_DEFAULTS } from '../../defaults.ts'
import type { BoundActions } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createPdfStore, type PdfStore } from './store.ts'
import { ZoomViewport, zoomSurfaceClass } from '../zoom/ZoomViewport.tsx'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'

/** PDF metadata and keyed body share this package-local implementation identity. */
export const PDF_BODY_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/pdf'

/** Global artifact reader identity; its PDF implementation remains owned by this package. */
export const ARTIFACT_PDF_BODY_ID = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/artifact-pdf'

/**
 * Describe the builtin PDF renderer independently from its keyed body slot.
 * @param title - locale-owned implementation name.
 * @returns the complete-file PDF registration.
 */
export function pdfBodyDefinition(title: () => string): DocumentPreviewDefinition {
  return { id: PDF_BODY_ID, extensions: ['pdf'], binaryExtensions: ['pdf'], priority: 'builtin', title, loading: 'bytes-complete', wrap: false }
}

/** @param ctx - context carrying the locale, document registry, and slot registry. @param config - PDF source limits. */
export function apply(ctx: Context, config: typeof PDF_DEFAULTS = PDF_DEFAULTS): void {
  ctx.effect(() => ctx.locale.register('sidebarPdf', { zh, en, ja, es, fr, de, ru, pt }))
  const t = ctx.locale.bind('sidebarPdf')
  ctx.effect(() => ctx.documentPreviews.register(pdfBodyDefinition(() => t('title'))))
  const presentation = pdfBodyRegistration(ctx)
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
    name: 'sidebar.right.tab.document', key: PDF_BODY_ID, locale: 'sidebarPdf', ...presentation,
  }, LazyPdfBody)))
  ctx.effect(() => ctx.slots.inject('artifacts.preview.pdf', () => ctx.slots.register({
    name: 'artifacts.preview.pdf', key: ARTIFACT_PDF_BODY_ID, locale: 'sidebarPdf',
    inject: () => ({ maxBytes: config.maxBytes, ZoomViewport, zoomSurfaceClass }),
  }, LazyArtifactPdfBody)))
}

/**
 * Retain PDF viewing state for a document entry's tab lifetime.
 * @param ctx - owning registration context.
 * @returns the store and injection shared by ordinary and Office PDF registrations.
 */
export function pdfBodyRegistration(ctx: Context): {
  store: PdfStore
  inject: (sessionId: SessionId, actions: BoundActions<PdfStore>) => PdfBodyInjected
} {
  const store = createPdfStore()
  const retainTab = retainDocumentTabs(ctx)
  return {
    store,
    inject: (_sessionId, actions): PdfBodyInjected => ({
      retainTab: (tabId, signal) => { retainTab(tabId, signal, actions.forget) },
      ZoomViewport,
      zoomSurfaceClass,
    }),
  }
}
