/**
 * 多段流式中间结果累积（纯函数，便于单测）。
 *
 * 上游草稿只保留一个临时尾：第一段定稿还在路上时，第二段的流式文本会把第一段
 * 的临时文字顶掉。这里按识别 epoch 保存尚未定稿的段，草稿 = 已定稿基线 +
 * 各段按 epoch 拼起来的中间结果；定稿/丢弃只替换或移除对应 epoch。
 */

export interface VoiceDraftState {
  /** 尚未定稿的各段中间结果，key 为识别 epoch。 */
  pending: Map<number, string>
  /** 上一次写进草稿的中间结果拼接文本。 */
  shown: string
  /** 已经落定的最大 epoch；更旧的迟到事件直接忽略。 */
  floor: number
}

export function makeVoiceDraftState(): VoiceDraftState {
  return { pending: new Map(), shown: '', floor: -1 }
}

function voiceOverlayText(pending: Map<number, string>): string {
  return [...pending.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, text]) => String(text ?? '').trim())
    .filter(Boolean)
    .join(' ')
}

/** 草稿被用户清空（发送/全选删除）时，丢弃所有尚未定稿的旧段，防止迟到文字重新插回。 */
export function voiceReconcile(state: VoiceDraftState, draft: string): void {
  if (state.shown !== '' && String(draft ?? '') === '') {
    let max = state.floor
    for (const epoch of state.pending.keys()) if (epoch > max) max = epoch
    state.floor = max
    state.pending.clear()
    state.shown = ''
  }
}

function voiceBaseText(draft: string, shown: string): string {
  let base = String(draft ?? '')
  if (shown) {
    if (base.endsWith(shown)) {
      base = base.slice(0, base.length - shown.length)
    } else {
      const idx = base.lastIndexOf(shown)
      if (idx >= 0) base = base.slice(0, idx) + base.slice(idx + shown.length)
    }
  }
  return base.replace(/\s+$/, '')
}

function voiceRender(state: VoiceDraftState, draft: string, finalText: string): string {
  const base = voiceBaseText(draft, state.shown)
  const overlay = voiceOverlayText(state.pending)
  state.shown = overlay
  return [base, String(finalText ?? '').trim(), overlay].filter(Boolean).join(' ')
}

export function voiceApplyPartial(state: VoiceDraftState, draft: string, epoch: number, text: string): string {
  voiceReconcile(state, draft)
  if (!Number.isFinite(epoch) || epoch <= state.floor) return draft
  const clean = String(text ?? '').trim()
  if (clean) state.pending.set(epoch, clean)
  else state.pending.delete(epoch)
  return voiceRender(state, draft, '')
}

export function voiceApplyFinal(state: VoiceDraftState, draft: string, epoch: number, text: string): string {
  voiceReconcile(state, draft)
  if (!Number.isFinite(epoch) || epoch <= state.floor) return draft
  for (const key of [...state.pending.keys()]) if (key < epoch) state.pending.delete(key)
  state.pending.delete(epoch)
  const next = voiceRender(state, draft, text)
  state.floor = Math.max(state.floor, epoch)
  return next
}

export function voiceApplyDrop(state: VoiceDraftState, draft: string, epoch: number): string {
  voiceReconcile(state, draft)
  if (!Number.isFinite(epoch) || epoch <= state.floor) return draft
  for (const key of [...state.pending.keys()]) if (key <= epoch) state.pending.delete(key)
  const next = voiceRender(state, draft, '')
  state.floor = Math.max(state.floor, epoch)
  return next
}

export function voiceApplyDiscard(state: VoiceDraftState, draft: string, epoch: number): string {
  voiceReconcile(state, draft)
  if (!Number.isFinite(epoch) || epoch <= state.floor) return draft
  if (!state.pending.has(epoch)) return draft
  state.pending.delete(epoch)
  return voiceRender(state, draft, '')
}

export function voiceApplyClearPending(state: VoiceDraftState, draft: string): string {
  voiceReconcile(state, draft)
  if (state.pending.size === 0 && state.shown === '') return draft
  let max = state.floor
  for (const key of state.pending.keys()) if (key > max) max = key
  state.floor = max
  state.pending.clear()
  return voiceRender(state, draft, '')
}
