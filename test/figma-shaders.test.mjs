import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ShaderEffect } from '../dist/react/components/ShaderEffect.js'
import { ShaderFill } from '../dist/react/components/ShaderFill.js'

const shader = (id) => ({ ...(id && { id }), setup() {}, render() {}, params: {} })

test('ShaderFill marks its canvas only when the shader has an id', () => {
  assert.match(
    renderToStaticMarkup(createElement(ShaderFill, { shader: shader('a1') })),
    /^<canvas data-figma-shaders="fill:a1"/,
  )
  assert.doesNotMatch(
    renderToStaticMarkup(createElement(ShaderFill, { shader: shader() })),
    /data-figma-shaders/,
  )
})

test('ShaderEffect marks its canvas with one token per shader with an id, in stack order', () => {
  const markup = (shaders) =>
    renderToStaticMarkup(createElement(ShaderEffect, { shaders }, createElement('p', null, 'Hi')))

  assert.match(
    markup([shader('a1'), shader(), shader('b2')]),
    /^<canvas data-figma-shaders="effect:a1 effect:b2"/,
  )
  assert.doesNotMatch(markup([shader(), shader()]), /data-figma-shaders/)
})
