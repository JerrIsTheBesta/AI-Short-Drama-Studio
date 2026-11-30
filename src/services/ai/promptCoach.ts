/**
 * 원문의 이야기와 형식을 유지하며 이미지→영상 노드의 화면 묘사를 보완한다.
 */
import { callLLM, getAIMode } from './client'
import { parseJsonRobust, stripModelWrappers } from '@/utils/jsonRepair'

export type PromptCoachKind = 'image' | 'video'

export interface OptimizeNodePromptInput {
  kind: PromptCoachKind
  nodeLabel: string
  currentPrompt: string
  userHint?: string
  script?: string
  duration?: number
  signal?: AbortSignal
}

export interface OptimizeNodePromptResult {
  prompt: string
  note: string
}

const H3_HEADINGS =
  /(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music|\bdialogue)\s*:/i

function unique(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

/** 그대로 유지해야 하는 원문의 제목, 구간 및 참조 */
export function extractFormatAnchors(text: string): string[] {
  const t = String(text || '')
  const anchors: string[] = []
  for (const m of t.matchAll(
    /(?:^|\n)\s*(subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music|dialogue)\s*:/gi
  )) {
    anchors.push(`${m[1]}:`)
  }
  for (const m of t.matchAll(/(?:^|\n)\s*(画面|镜头|声音|对白|台词|运镜|参考图)[：:]/g)) {
    anchors.push(m[1])
  }
  for (const m of t.matchAll(/\[Shot\s*[^\]]+\]/gi)) anchors.push(m[0])
  for (const m of t.matchAll(/\d+\.\d{2}\s*[-–—to]+\s*\d+\.\d{2}/gi)) anchors.push(m[0])
  for (const m of t.matchAll(/图\s*\d+\s*=/g)) anchors.push(m[0].replace(/\s+/g, ''))
  return unique(anchors)
}

function normalizeForAnchor(text: string): string {
  return text.replace(/\s+/g, '').replace(/[–—−]/g, '-').toLowerCase()
}

function hasAnchor(text: string, anchor: string): boolean {
  if (normalizeForAnchor(text).includes(normalizeForAnchor(anchor))) return true
  const escaped = anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')
  return new RegExp(escaped, 'i').test(text)
}

function formatBreakReason(original: string, next: string): string | null {
  const origAnchors = extractFormatAnchors(original)
  if (!origAnchors.length) {
    if (H3_HEADINGS.test(next) && !H3_HEADINGS.test(original)) {
      return '프롬프트를 확장하면서 원문의 섹션 구조가 바뀌었습니다.'
    }
    return null
  }
  const missing = origAnchors.filter((anchor) => !hasAnchor(next, anchor))
  if (missing.length) return `프롬프트 확장 중 원문의 표식이 사라졌습니다. ${missing.slice(0, 8).join('、')}`
  return null
}

function isReasoningDump(text: string): boolean {
  const t = String(text || '')
  if (t.length < 40) return false
  const hits = [
    /需要判断/,
    /需要输出\s*JSON/,
    /需要遵守输出JSON/,
    /系统规则/,
    /需要权衡/,
    /我们应保留/,
    /用户当前提示词是/,
    /用户原文若已是/,
    /只输出 JSON/,
    /评估者/,
    /这里用户当前提示词/
  ].filter((re) => re.test(t)).length
  return hits >= 2
}

function mockExpand(input: OptimizeNodePromptInput): OptimizeNodePromptResult {
  const base = input.currentPrompt.trim()
  if (!base) {
    return {
      prompt: input.kind === 'video' ? 'One continuous shot. Specify who does what and where the light comes from.' : 'A still frame with clearly visible subjects and lighting.',
      note: '데모 모드입니다. 원문이 비어 있어 임시 문구를 넣었습니다.'
    }
  }
  return { prompt: base, note: '데모 모드입니다. 원문과 형식을 그대로 유지했습니다.' }
}

function formatRules(input: OptimizeNodePromptInput, current: string): string {
  const kindLabel = input.kind === 'video' ? 'image-to-video' : 'text-to-image / image-to-image'
  const duration = input.kind === 'video' ? Math.max(1, Math.round(input.duration || 8)) : 0
  const anchors = extractFormatAnchors(current)
  const anchorLine = anchors.length
    ? `Required source markers: ${anchors.join('、')}`
    : 'The source has no section headings. Do not add the MiniMax six-section format or any other template.'

  const shotBlock =
    input.kind === 'video'
      ? `Target a total of ${duration} seconds. Preserve every existing cut, timestamp, and model-specific marker. For each beat, specify shot size, camera position, opening framing, focus, the direction and speed of camera movement, and final framing. Add continuous actions, prop or environmental reactions, synchronized sound, and the ending pose. Preserve continuous moves and existing hard cuts. Keep on-screen text verbatim and specify its position, timing, duration, and how it stays clear of the subject. Do not compress concrete shots into a plot summary.`
      : 'This is a still frame. Enrich the visible details without describing the passage of time.'

  return `Improve the visual details already present in the prompt. Preserve its format.
Task type: ${kindLabel}.
Required format rules
- ${anchorLine}
- Preserve the names and order of headings, sections, [Shot], legacy numbered picture labels, and ranges such as 0.00-2.00.
- Do not convert free-form prose to six sections, delete or combine existing sections, or rename them.
- Within existing sections, make eyebrows, eyes, mouth, hands, body, light, materials, and sound more concrete.
- Preserve dialogue, names, wardrobe, scene constraints, and reference image identifiers.
- Write the final generation prompt in English. Keep dialogue, narration, and explicitly requested on-screen text verbatim in their original language. Retain existing format markers.
${shotBlock}
Required content rules
- Do not invent plot details absent from the source.
- Avoid boilerplate and reasoning. The prompt field must contain only the complete prompt for the generation model.
Explain what changed in natural Korean using 해요체 (polite informal), not 합니다체. Return JSON only: {"prompt":"Complete refined generation prompt in English","note":"One or two user-facing sentences in Korean explaining what changed"}.`
}

async function askOnce(
  input: OptimizeNodePromptInput,
  current: string,
  hint: string,
  script: string,
  extra = ''
) {
  return callLLM({
    jsonMode: true,
    temperature: extra ? 0.2 : 0.35,
    maxTokens: 5000,
    signal: input.signal,
    messages: [
      { role: 'system', content: formatRules(input, current) },
      {
        role: 'user',
        content: `Node ${input.nodeLabel}

Current prompt
${current || '(empty)'}

Additional user request
${hint || '(None. Keep the format and make the visuals more vivid.)'}

Story reference
${script ? script.slice(0, 6000) : '(none)'}
${extra}

Return the full expanded prompt. Preserve the format of the current prompt.`
      }
    ]
  })
}

function readPrompt(content: string): { prompt: string; note: string } | null {
  try {
    const parsed = parseJsonRobust(content) as {
      prompt?: string
      optimizedPrompt?: string
      note?: string
    }
    const prompt = String(parsed.prompt || parsed.optimizedPrompt || '').trim()
    if (prompt.length >= 8 && !isReasoningDump(prompt)) {
      return { prompt, note: String(parsed.note || '원문 형식에 맞춰 화면 묘사를 구체화했습니다.').trim() }
    }
  } catch {
    /* ignore */
  }
  const fallback = stripModelWrappers(content).trim()
  if (fallback.length >= 8 && !isReasoningDump(fallback) && fallback[0] !== '{') {
    return { prompt: fallback, note: '모델이 JSON을 반환하지 않아 확장한 프롬프트 본문을 가능한 한 보존했습니다.' }
  }
  return null
}

export async function optimizeNodePrompt(
  input: OptimizeNodePromptInput,
  onProgress?: (msg: string) => void
): Promise<OptimizeNodePromptResult> {
  const current = input.currentPrompt.trim()
  const hint = input.userHint?.trim() || ''
  const script = input.script?.trim() || ''
  if (!current && !hint && !script) {
    throw new Error('먼저 노드에 생성할 내용을 한 문장으로 쓰거나 이야기 참조 자료를 붙여 넣으십시오.')
  }
  if (getAIMode() === 'mock') return mockExpand(input)
  if (!current) {
    throw new Error('먼저 노드에 프롬프트를 작성해 주세요. 원문의 형식을 유지한 채 기존 내용을 구체화합니다.')
  }

  onProgress?.('원문의 형식에 맞춰 프롬프트를 구체화하는 중…')
  const first = await askOnce(input, current, hint, script)
  let result = readPrompt(first.content)
  let breakReason = result ? formatBreakReason(current, result.prompt) : '사용 가능한 프롬프트를 얻지 못했습니다.'

  if (result && !breakReason) return result

  onProgress?.('이전 응답의 형식이 바뀌어 원문의 구조로 다시 작성하는 중…')
  const retry = await askOnce(
    input,
    current,
    hint,
    script,
    `\nThe previous response failed the format check. Keep the original headings and sections exactly as written and elaborate only on their content. Use the original format.`
  )
  result = readPrompt(retry.content)
  if (!result || isReasoningDump(result.prompt)) {
    throw new Error('모델이 프롬프트 대신 분석 과정을 반환했습니다. 다른 모델을 선택하거나 다시 시도해 주세요.')
  }
  breakReason = formatBreakReason(current, result.prompt)
  if (breakReason) {
    throw new Error(`${breakReason} 원문의 형식을 유지해 다시 시도해 주세요.`)
  }
  return result
}
