/**
 * OpenAI 兼容非流式转写（/audio/transcriptions）。
 *
 * 语音输入的非流式定稿可选用。输入音频是 host 侧已经累积的 16 kHz 单声道
 * Float32 PCM；这里编码成 PCM16 WAV 后做 multipart 请求。key/端点只从 host
 * 设置读取，不经过浏览器。
 */

export interface OpenAiAsrOptions {
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs?: number
}

const SAMPLE_RATE = 16000

export function encodePcm16Wav(samples: Float32Array[], sampleRate = SAMPLE_RATE): Buffer {
  const total = samples.reduce((n, chunk) => n + chunk.length, 0)
  const pcm = Buffer.alloc(total * 2)
  let off = 0
  for (const chunk of samples) {
    for (let i = 0; i < chunk.length; i++) {
      const s = Math.max(-1, Math.min(1, chunk[i]!))
      pcm.writeInt16LE(s < 0 ? s * 0x8000 : s * 0x7fff, off)
      off += 2
    }
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

const trim = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/**
 * 转写一段完整语音。失败/超时/空结果返回 null，调用方负责回退；
 * 不抛出，避免阻断客户端定稿。
 */
export async function transcribeOpenAi(
  samples: Float32Array[],
  options: OpenAiAsrOptions,
): Promise<string | null> {
  const base = trim(options.baseUrl).replace(/\/+$/, '')
  const model = trim(options.model)
  if (!base || !model || samples.length === 0) return null
  try {
    const wav = encodePcm16Wav(samples)
    if (wav.length <= 44) return null
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'audio.wav')
    form.append('model', model)
    form.append('response_format', 'json')
    const timeoutMs = Math.max(1000, Math.min(120000, Number(options.timeoutMs) || 30000))
    const res = await fetch(`${base}/audio/transcriptions`, {
      method: 'POST',
      headers: options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {},
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return null
    const text = (await res.text()).trim()
    if (!text) return null
    try {
      const parsed = JSON.parse(text) as { text?: unknown }
      return typeof parsed.text === 'string' && parsed.text.trim() ? parsed.text.trim() : null
    } catch {
      // 有的兼容服务允许 response_format=text；JSON 解析失败时按纯文本接受。
      return text
    }
  } catch {
    return null
  }
}
