// Bundle runtime sources for tools that embed editable components in generated projects.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, posix, relative, sep } from 'node:path'
import ts from 'typescript'

const srcDir = join(import.meta.dirname, 'src')
const output = join(srcDir, 'source.generated.ts')

function collectSources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return collectSources(path)
    }
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name) && path !== output
      ? [path]
      : []
  })
}

// Keep the React implementations at their original paths in editable projects.
function sourcePath(path) {
  return path.replace(/^react\//, '')
}

function sourceEntry(path) {
  const original = relative(srcDir, path).split(sep).join('/')
  const published = sourcePath(original)
  let source = readFileSync(path, 'utf8')
  const parsed = ts.createSourceFile(original, source, ts.ScriptTarget.Latest)
  for (const { moduleSpecifier } of parsed.statements.toReversed()) {
    if (
      !moduleSpecifier || !ts.isStringLiteral(moduleSpecifier) || !moduleSpecifier.text.startsWith('.')
    ) {
      continue
    }
    const target = sourcePath(posix.join(posix.dirname(original), moduleSpecifier.text))
    const importPath = posix.relative(posix.dirname(published), target)
    const replacement = importPath.startsWith('../') ? importPath : `./${importPath}`
    const start = moduleSpecifier.getStart(parsed) + 1
    source = source.slice(0, start) + replacement + source.slice(moduleSpecifier.end - 1)
  }
  return [published, source]
}

const entries = collectSources(srcDir).map(sourceEntry)
entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
const sources = Object.fromEntries(entries)
writeFileSync(output,
  '// @generated from runtime sources. DO NOT EDIT.\n' +
  `export const SOURCES: Record<string, string> = ${JSON.stringify(sources, null, 2)}\n`,
)
