/** Actual UI plugin configuration remains in the Client compiler program. */
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import * as Account from '@deepseek-ai/dsh-client-ui-settings-account'
import * as Models from '@deepseek-ai/dsh-client-ui-settings-models'
import { expect, it, onTestFinished } from 'vitest'

it('omits official account activation and publishes the product automatic-key setting through the Loader', async () => {
  const patches = parseEntryYaml(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as PatchOptions[]
  const rows = patches.flatMap(patch => patch.insert ?? [])
  const entry = (id: string) => {
    const row = rows.find(candidate => candidate.id === id)
    if (row === undefined) throw new Error(`missing inserted entry: ${id}`)
    return row
  }
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.baseUrl = 'file:///'
  await ctx.plugin(Loader).await()
  ctx.loader.builtins.account = Account
  ctx.loader.builtins.models = Models
  await ctx.loader.root.update([
    { ...entry('ui-settings-account'), name: 'cordis:account' },
    { ...entry('ui-settings-models'), name: 'cordis:models' },
  ])
  await ctx.loader.await()
  expect(ctx.loader.resolve('ui-settings-account').disabled).toBe(true)
  expect(ctx.loader.resolve('ui-settings-account').fiber).toBeUndefined()
  const models = ctx.loader.resolve('ui-settings-models')
  expect(models.fiber).toBeDefined()
  expect(Models.Config(models.options.config).credentialOnboarding.get()).toBe(false)
  await ctx.loader.root.update([])
  await ctx.loader.await()
  expect([...ctx.loader.entries()].some(entry => entry.options.id === 'ui-settings-models')).toBe(false)
})
