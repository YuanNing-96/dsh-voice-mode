/**
 * OpenAI 兼容非流式转写：WAV 编码与失败回退。
 * 运行：node test/asr-openai.test.mjs
 */
import assert from 'node:assert/strict'
import { encodePcm16Wav, transcribeOpenAi } from '../src/asr-openai.ts'

let passed = 0
const t = async (name, fn) => {
  await fn()
  passed++
  console.log(`  ✓ ${name}`)
}

console.log('OpenAI ASR')

await t('PCM16 WAV：头、长度、声道与样本编码', () => {
  const wav = encodePcm16Wav([Float32Array.from([0, 1, -1, 0.5])])
  assert.equal(wav.subarray(0, 4).toString(), 'RIFF')
  assert.equal(wav.readUInt32LE(4), 44)
  assert.equal(wav.subarray(8, 12).toString(), 'WAVE')
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt16LE(34), 16)
  assert.equal(wav.readUInt32LE(40), 8)
  assert.equal(wav.readInt16LE(44), 0)
  assert.equal(wav.readInt16LE(46), 0x7fff)
  assert.equal(wav.readInt16LE(48), -0x8000)
  assert.equal(wav.readInt16LE(50), Math.trunc(0.5 * 0x7fff))
})

await t('空输入/未配置/空样本不发起请求', async () => {
  let calls = 0
  const orig = globalThis.fetch
  globalThis.fetch = async () => { calls++; throw new Error('should not call') }
  try {
    assert.equal(await transcribeOpenAi([], { baseUrl: 'https://x/v1', apiKey: '', model: 'm' }), null)
    assert.equal(await transcribeOpenAi([Float32Array.from([0.1])], { baseUrl: '', apiKey: '', model: 'm' }), null)
    assert.equal(await transcribeOpenAi([Float32Array.from([0.1])], { baseUrl: 'https://x/v1', apiKey: '', model: '' }), null)
    assert.equal(await transcribeOpenAi([new Float32Array(0)], { baseUrl: 'https://x/v1', apiKey: '', model: 'm' }), null)
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = orig
  }
})

await t('成功：multipart 请求、Bearer key、解析 JSON text', async () => {
  let captured = null
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    captured = { url, init }
    return new Response(JSON.stringify({ text: ' 你好世界 ' }), { status: 200 })
  }
  try {
    const text = await transcribeOpenAi([Float32Array.from([0.1, 0.2])], {
      baseUrl: 'https://asr.example/v1/',
      apiKey: 'sk-test',
      model: 'sensevoice',
    })
    assert.equal(text, '你好世界')
    assert.equal(captured.url, 'https://asr.example/v1/audio/transcriptions')
    assert.equal(captured.init.method, 'POST')
    assert.equal(captured.init.headers.Authorization, 'Bearer sk-test')
    assert.ok(captured.init.body instanceof FormData)
    assert.equal(captured.init.body.get('model'), 'sensevoice')
    assert.equal(captured.init.body.get('response_format'), 'json')
    assert.ok(captured.init.body.get('file') instanceof Blob)
  } finally {
    globalThis.fetch = orig
  }
})

await t('HTTP 失败 / 空结果 / 异常均返回 null（调用方回退）', async () => {
  const orig = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response('nope', { status: 401 })
    assert.equal(await transcribeOpenAi([Float32Array.from([0.1])], { baseUrl: 'https://x/v1', apiKey: '', model: 'm' }), null)
    globalThis.fetch = async () => new Response(JSON.stringify({ text: '   ' }), { status: 200 })
    assert.equal(await transcribeOpenAi([Float32Array.from([0.1])], { baseUrl: 'https://x/v1', apiKey: '', model: 'm' }), null)
    globalThis.fetch = async () => { throw new TypeError('network down') }
    assert.equal(await transcribeOpenAi([Float32Array.from([0.1])], { baseUrl: 'https://x/v1', apiKey: '', model: 'm' }), null)
  } finally {
    globalThis.fetch = orig
  }
})

await t('response_format=text 兼容：非 JSON 纯文本也接受', async () => {
  const orig = globalThis.fetch
  globalThis.fetch = async () => new Response('纯文本结果', { status: 200 })
  try {
    assert.equal(await transcribeOpenAi([Float32Array.from([0.1])], { baseUrl: 'https://x/v1', apiKey: '', model: 'm' }), '纯文本结果')
  } finally {
    globalThis.fetch = orig
  }
})

console.log(`\nasr-openai：${passed} 项通过`)
