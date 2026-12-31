/**
 * 助手回复正文的“当前朗读句”高亮。
 *
 * 不改造正文 DOM：用 CSS Custom Highlight API 把当前 TTS 句子对应成一个
 * Range。浏览器不支持 `CSS.highlights` 时直接不显示，不回落字幕。
 *
 * 消息是边流式生成边朗读的；因此除了句子变化，还要用 MutationObserver
 * 在正文 DOM 变化时重新定位（只观察会话流容器，避免整页观察）。
 */

export type HighlightColorScheme = 'light' | 'dark'

interface TextNodeRef {
  node: Text
  offset: number
}

const HIGHLIGHT_KEY = 'dshvm-speaking-sentence'
const STYLE_ID = 'dshvm-speaking-sentence-style'
const RESPONSE_SELECTOR = '[data-chat-flow-kind="assistant-step"][data-chat-group-part="response"]'
const MARKDOWN_SELECTOR = '[data-text-interaction-source]'

function supportsHighlight(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    'highlights' in CSS &&
    typeof Highlight === 'function' &&
    typeof Range !== 'undefined'
  )
}

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

/**
 * 按文档顺序收集可朗读文本，返回拼接文本及“字符 → 文本节点”映射。
 * 跳过代码块、表格、隐藏元素；块元素之间补一个空格，防止句子跨段落误拼。
 */
function collectText(root: Element): { text: string; map: Array<TextNodeRef | null> } {
  const chars: string[] = []
  const map: Array<TextNodeRef | null> = []
  const push = (char: string, ref: TextNodeRef | null): void => {
    chars.push(char)
    map.push(ref)
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node): number {
      const el = (node as Text).parentElement
      if (!el || !node.textContent) return NodeFilter.FILTER_REJECT
      if (el.closest('pre, table, script, style, svg, [aria-hidden="true"]')) return NodeFilter.FILTER_REJECT
      if (!el.getClientRects().length) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })
  let lastBlock: Element | null = null
  let node: Node | null
  while ((node = walker.nextNode())) {
    const textNode = node as Text
    const el = textNode.parentElement
    if (!el) continue
    const block = el.closest('p, li, h1, h2, h3, h4, h5, h6, blockquote, tr, dt, dd, div')
    if (lastBlock !== null && block !== lastBlock && chars.length > 0 && chars[chars.length - 1] !== ' ') {
      push(' ', null)
    }
    lastBlock = block
    const text = textNode.textContent ?? ''
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!
      if (/\s/.test(ch)) {
        if (chars.length > 0 && chars[chars.length - 1] !== ' ') push(' ', null)
      } else {
        push(ch, { node: textNode, offset: i })
      }
    }
  }
  while (chars.length > 0 && chars[chars.length - 1] === ' ') {
    chars.pop()
    map.pop()
  }
  return { text: chars.join(''), map }
}

function rangeForSentence(root: Element, caption: string): Range | null {
  const target = normalize(caption)
  if (!target) return null
  const { text, map } = collectText(root)
  const index = text.indexOf(target)
  if (index < 0) return null
  let start = index
  let end = index + target.length - 1
  while (start < end && map[start] === null) start += 1
  while (end > start && map[end] === null) end -= 1
  const a = map[start]
  const b = map[end]
  if (!a || !b) return null
  const range = document.createRange()
  try {
    range.setStart(a.node, a.offset)
    range.setEnd(b.node, b.offset + 1)
  } catch {
    return null
  }
  return range
}

function findRange(caption: string, turn: number | undefined): Range | null {
  const all = [...document.querySelectorAll(RESPONSE_SELECTOR)]
  const ordered = turn === undefined
    ? all
    : [
        ...all.filter((el) => el.getAttribute('data-chat-turn') === String(turn)),
        ...all.filter((el) => el.getAttribute('data-chat-turn') !== String(turn)),
      ]
  // 同一回合可能有多条 assistant-step；倒序通常先命中最终回复。
  for (let i = ordered.length - 1; i >= 0; i--) {
    const el = ordered[i]!
    const root = el.querySelector(MARKDOWN_SELECTOR) ?? el.querySelector('[class*="markdown"]')
    if (!root) continue
    const range = rangeForSentence(root, caption)
    if (range) return range
  }
  return null
}

/** 取当前最后一条助手回复的可朗读文本（纯朗读模式先读当前回复）。 */
export function latestAssistantReplyText(): string | null {
  const all = [...document.querySelectorAll(RESPONSE_SELECTOR)]
  for (let i = all.length - 1; i >= 0; i--) {
    const root = all[i]!.querySelector(MARKDOWN_SELECTOR) ?? all[i]!.querySelector('[class*="markdown"]')
    if (!root) continue
    const text = collectText(root).text.trim()
    if (text) return text
  }
  return null
}

export interface BodyHighlighter {
  /** 播放状态/句文本/回合变化时调用；force 由 DOM 变动触发。 */
  sync: (playing: boolean, caption: string | null, turn?: number, enabled?: boolean, force?: boolean) => void
  dispose: () => void
}

export function createBodyHighlighter(options: { colorScheme: () => HighlightColorScheme }): BodyHighlighter {
  if (!supportsHighlight()) {
    return { sync: () => undefined, dispose: () => undefined }
  }
  let observer: MutationObserver | null = null
  let observedRoot: Element | null = null
  let raf = 0
  let lastKey = ''
  let lastArgs: { playing: boolean; caption: string | null; turn?: number; enabled: boolean } = {
    playing: false,
    caption: null,
    enabled: false,
  }

  const ensureStyle = (): void => {
    let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null
    if (!style) {
      style = document.createElement('style')
      style.id = STYLE_ID
      document.head.append(style)
    }
    // 只改背景，文字颜色继承正文；低透明度暖黄在浅/深主题下都不抢眼。
    style.textContent =
      options.colorScheme() === 'dark'
        ? `::highlight(${HIGHLIGHT_KEY}) { background-color: rgba(245, 200, 100, 0.14); }`
        : `::highlight(${HIGHLIGHT_KEY}) { background-color: rgba(245, 200, 100, 0.22); }`
  }

  const clear = (): void => {
    CSS.highlights.delete(HIGHLIGHT_KEY)
  }

  const disconnectObserver = (): void => {
    observer?.disconnect()
    observer = null
    observedRoot = null
  }

  const connectObserver = (): void => {
    const root = document.querySelector('[data-chat-flow]') ?? document.body
    if (observer && observedRoot === root) return
    disconnectObserver()
    observer = new MutationObserver(() => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        sync(lastArgs.playing, lastArgs.caption, lastArgs.turn, lastArgs.enabled, true)
      })
    })
    observedRoot = root
    observer.observe(root, { childList: true, subtree: true, characterData: true })
  }

  function sync(playing: boolean, caption: string | null, turn?: number, enabled = true, force = false): void {
    lastArgs = { playing, caption, turn, enabled }
    if (!enabled || !playing || !caption || !caption.trim()) {
      clear()
      lastKey = ''
      disconnectObserver()
      return
    }
    const key = `${turn ?? ''}\u0000${caption}`
    if (!force && key === lastKey) return
    lastKey = key
    ensureStyle()
    const range = findRange(caption, turn)
    if (!range) {
      clear()
      connectObserver()
      return
    }
    CSS.highlights.set(HIGHLIGHT_KEY, new Highlight(range))
    connectObserver()
  }

  return {
    sync,
    dispose: () => {
      if (raf) cancelAnimationFrame(raf)
      disconnectObserver()
      clear()
      document.getElementById(STYLE_ID)?.remove()
    },
  }
}
