import assert from 'node:assert/strict'
import test from 'node:test'
import { OutboundMessageRenderer, splitSafeChunks } from './renderer.ts'

test('splitSafeChunks splits oversized content at paragraph boundaries', () => {
  const part1 = 'a'.repeat(60)
  const part2 = 'b'.repeat(60)
  const chunks = splitSafeChunks(`${part1}\n\n${part2}`, 80)
  assert.deepEqual(chunks, [part1, part2])
})

test('OutboundMessageRenderer renders markdown interactive card with @ mentions', () => {
  const renderer = new OutboundMessageRenderer()
  const out = renderer.render({
    kind: 'markdown',
    text: '## 结论\n任务已完成',
    url: '',
    atUserIds: ['ou_alice'],
    atAll: false,
  })
  assert.equal(out.length, 1)
  assert.equal(out[0]?.kind, 'message')
  if (out[0]?.kind === 'message') {
    assert.equal(out[0].msgType, 'interactive')
    const card = JSON.parse(out[0].content) as { schema: string; body: { elements: Array<{ content: string }> } }
    assert.equal(card.schema, '2.0')
    assert.match(card.body.elements[0]?.content ?? '', /^<at id=ou_alice><\/at>\n## 结论/)
  }
})

test('OutboundMessageRenderer renders text, link, and image instructions', () => {
  const renderer = new OutboundMessageRenderer()

  const textOut = renderer.render({ kind: 'text', text: '收到', url: '', atUserIds: [], atAll: true })
  assert.equal(textOut[0]?.kind, 'message')
  if (textOut[0]?.kind === 'message') {
    assert.equal(textOut[0].msgType, 'text')
    assert.match(textOut[0].content, /user_id=\\"all\\"/)
  }

  const linkOut = renderer.render({ kind: 'link', text: '文档', url: 'https://example.com', atUserIds: [], atAll: false })
  assert.equal(linkOut[0]?.kind, 'message')
  if (linkOut[0]?.kind === 'message') {
    assert.equal(linkOut[0].msgType, 'interactive')
    assert.match(linkOut[0].content, /\[文档\]\(https:\/\/example\.com\)/)
  }

  const imgOut = renderer.render({ kind: 'image', text: '截图', url: '/tmp/a.png', atUserIds: [], atAll: false })
  assert.deepEqual(imgOut, [{ kind: 'image', sourceUrl: '/tmp/a.png', fallbackCaption: '截图' }])
})
