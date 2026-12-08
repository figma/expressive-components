import type { Shader, ShaderType } from './types.js'

export const htmlInCanvasAttributes = { layoutsubtree: '', content: 'drawable' }
export const drawableAttributes = { drawable: '' }

export function getFigmaShadersAttribute(
  type: ShaderType,
  shaders: readonly Shader[],
): string | undefined {
  const shadersWithIds = shaders.filter((shader) => shader.id)
  if (shadersWithIds.length === 0) {
    return undefined
  }

  return shadersWithIds.map((shader) => `${type}:${shader.id}`).join(' ')
}
