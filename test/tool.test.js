import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { apply, inject, name } from '../index.js'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const cordis = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')

function registerTool() {
  let tool
  apply({ tools: { register(value) { tool = value } } })
  return tool
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

test('exports the plugin name and inject list', () => {
  assert.equal(name, 'sympy-calculate')
  assert.deepEqual(inject, ['tools'])
})

test('registers the expected tool metadata', () => {
  const tool = registerTool()
  assert.equal(tool.name, 'sympy_calculate')
  assert.equal(tool.timeoutMs, 120000)
  assert.equal(tool.parameters.type, 'object')
  assert.deepEqual(tool.parameters.required, ['code'])
  assert.equal(tool.parameters.additionalProperties, false)
  assert.deepEqual(tool.output.schema, { type: 'string' })
})

test('keeps the security wording in the tool description', () => {
  const tool = registerTool()
  assert.match(tool.description, /unsandboxed/i)
  assert.match(tool.description, /fresh Python process/i)
  assert.doesNotMatch(tool.description, /stateless/i)
})

test('renders values as text output', () => {
  const tool = registerTool()
  assert.deepEqual(tool.output.render(null, 42), [{ type: 'text', text: '42' }])
})

for (const [label, args] of [
  ['missing code', {}],
  ['empty code', { code: '' }],
  ['whitespace code', { code: '   ' }],
  ['non-string code', { code: 42 }],
]) {
  test(`rejects ${label}`, async () => {
    const tool = registerTool()
    await assert.rejects(tool.execute(args, {}), /code must be a non-empty string/)
  })
}

test('keeps the cordis tool name in sync with the package name', () => {
  assert.match(cordis, new RegExp(`name: '${escapeRegex(pkg.name)}'`))
})

test('keeps the README package reference in sync with the package version', () => {
  assert.match(readme, new RegExp(`${escapeRegex(pkg.name)}@${pkg.version}`))
})

test('keeps every packaged file present', () => {
  for (const file of pkg.files) {
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file)
  }
})

test('keeps the configured cordis patch present', () => {
  assert.ok(existsSync(new URL(`../${pkg.dsh.bundle.patch.replace('./', '')}`, import.meta.url)))
})
