import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { SOURCES } from '../dist/source.generated.js'

test('published editable sources retain legacy paths and compile together', () => {
  assert.deepEqual(Object.keys(SOURCES), Object.keys(SOURCES).sort())
  for (const [path, name] of Object.entries({
    'components/ShaderEffect.tsx': 'ShaderEffect',
    'components/ShaderFill.tsx': 'ShaderFill',
    'useShaderRuntime.ts': 'useShaderRuntime',
    'webgpu.ts': 'useWebGPUDevice',
    'mask.ts': 'useProcessMaskUrl',
  })) {
    assert.equal(typeof SOURCES[path], 'string', `${path} must remain available`)
    const parsed = ts.createSourceFile(path, SOURCES[path], ts.ScriptTarget.Latest)
    assert.ok(parsed.statements.some((statement) =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === name && statement.body,
    ), `${path} must contain the editable implementation`)
  }

  const repo = fileURLToPath(new URL('..', import.meta.url))
  const directory = mkdtempSync(join(tmpdir(), 'expressive-source-'))
  try {
    symlinkSync(join(repo, 'node_modules'), join(directory, 'node_modules'), 'dir')
    writeFileSync(join(directory, 'package.json'), '{"type":"module"}')
    for (const [path, source] of Object.entries(SOURCES)) {
      const destination = join(directory, path)
      mkdirSync(dirname(destination), { recursive: true })
      writeFileSync(destination, source)
    }
    const config = JSON.parse(readFileSync(join(repo, 'tsconfig.json'), 'utf8'))
    const { options } = ts.parseJsonConfigFileContent(config, ts.sys, directory)
    const program = ts.createProgram([join(directory, 'index.tsx')], { ...options, noEmit: true })
    const diagnostics = ts.getPreEmitDiagnostics(program)
    assert.deepEqual(diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')), [])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
