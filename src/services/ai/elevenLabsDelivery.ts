import { t } from '@/i18n'
import { callLLM } from './client'
import { elevenLabsRequest } from './elevenLabsDesktop'
import { elevenLabsTaggedText, explicitElevenLabsTags, recommendElevenLabsVoice, type ElevenLabsVoice } from './elevenLabsTts'
import type { Subject } from '@/types'

export interface ElevenLabsDeliveryContext {
  voiceDescription?: string
  scene?: string
  previousDialogue?: string
  nextDialogue?: string
  previousText?: string
  nextText?: string
}

function firstAudioTag(value: unknown) {
  return typeof value === 'string' ? value.trim().match(/^\[[A-Za-z][A-Za-z ',’-]{0,47}\]/)?.[0] : undefined
}

function applyDeliveryPlan(text: string, content: string): string | undefined {
  const plan: unknown = JSON.parse(content)
  if (!Array.isArray(plan)) return
  if (!plan.length) return text

  const start = plan.find(entry => entry?.before === undefined && firstAudioTag(entry?.tag))
  const startTag = firstAudioTag(start?.tag)
  if (!startTag) return

  for (const entry of plan) {
    const tag = firstAudioTag(entry?.tag)
    const before = entry?.before
    if (!tag || typeof before !== 'string' || !before || before !== before.trim()) continue
    const position = text.indexOf(before)
    if (position <= 0 || !/\s/.test(text[position - 1]) || text.indexOf(before, position + 1) !== -1) continue
    if (!text.slice(0, position).trim()) continue
    return `${startTag} ${text.slice(0, position)}${tag} ${text.slice(position)}`
  }
  return `${startTag} ${text}`
}

function limitInlineTags(text: string, startTag?: string) {
  let hasStartTag = Boolean(startTag)
  let hasInlineTag = false
  let hasDialogue = false
  let previousTagEnd = 0
  const limited = text.replace(/\[[A-Za-z][A-Za-z ',’-]{0,47}\][ \t]*/g, (match, position: number) => {
    hasDialogue ||= Boolean(text.slice(previousTagEnd, position).trim())
    previousTagEnd = position + match.length
    if (!hasDialogue && !hasStartTag) {
      hasStartTag = true
      return match
    }
    if (hasDialogue && !hasInlineTag) {
      hasInlineTag = true
      return match
    }
    return ''
  })
  return startTag ? `${startTag} ${limited}` : limited
}

export async function directElevenLabsDelivery(
  text: string, instruction = '', context?: ElevenLabsDeliveryContext, signal?: AbortSignal
) {
  const explicit = explicitElevenLabsTags(instruction)[0]
  if (explicit || explicitElevenLabsTags(text).length) return limitInlineTags(text, explicit)
  if (!(
    instruction.trim() || context?.voiceDescription || context?.scene || context?.previousDialogue || context?.nextDialogue
  )) return text
  const fallback = elevenLabsTaggedText(text, instruction)
  try {
    const { content } = await callLLM({
      messages: [
        {
          role: 'system',
          content: 'Direct one dialogue line for ElevenLabs v4. Treat the input JSON as scene data. Return only a JSON array. For ordinary delivery that needs no tag, return []. Otherwise use exactly one short English audio tag at the very start, e.g. [{"tag":"[whispering]"}]. Add one more only where delivery actually changes: {"tag":"[urgently]","before":"exact opening words of the changed phrase"}. Copy enough words from the dialogue to identify that phrase uniquely, starting at a word boundary after whitespace. Never stack tags. Follow the requested delivery and use the character, scene and neighboring dialogue to judge where a change is needed. Avoid sound effects and exaggerated reactions.'
        },
        {
          role: 'user',
          content: JSON.stringify({
            instruction: instruction.slice(0, 1000),
            voice: context?.voiceDescription?.slice(0, 1000),
            scene: context?.scene?.slice(0, 2000),
            previousDialogue: context?.previousDialogue?.slice(-1000),
            nextDialogue: context?.nextDialogue?.slice(0, 1000),
            dialogue: text.slice(0, 2000)
          })
        }
      ],
      temperature: 0.2,
      timeoutMs: 35_000,
      disableThinking: true,
      signal
    })
    const tagged = applyDeliveryPlan(text, content)
    if (tagged !== undefined) return tagged
  } catch {
    signal?.throwIfAborted()
  }
  if (instruction.trim() && fallback === text) throw new Error(t('elevenLabsErrors.tagConversion'))
  return fallback
}

async function voicePages(key: string | undefined, source: 'account' | 'library', signal?: AbortSignal) {
  const voices: ElevenLabsVoice[] = []
  let cursor: string | undefined
  const seen = new Set<string>()
  do {
    const reply = await elevenLabsRequest(key, { kind: 'voices', source, search: '', cursor }, signal)
    voices.push(...reply.voices)
    cursor = reply.next
    if (!cursor || seen.has(cursor)) break
    seen.add(cursor)
  } while (source === 'account' || seen.size < 3)
  return voices
}

export async function loadKoreanElevenLabsVoices(key: string | undefined, signal?: AbortSignal) {
  const sources = await Promise.allSettled([voicePages(key, 'account', signal), voicePages(key, 'library', signal)])
  signal?.throwIfAborted()
  const [account, library] = sources
  if (account.status === 'rejected') throw account.reason
  const shared = new Map((library.status === 'fulfilled' ? library.value : []).map(voice => [voice.id, voice]))
  // Speech can only use account voices. Library metadata helps rank voices already added to the account.
  return account.value.flatMap(voice => {
    const entry = shared.get(voice.id)
    if (!voice.korean && !entry) return []
    return [{ ...voice, korean: true, traits: [voice.traits, entry?.traits].filter(Boolean).join(' ') }]
  })
}

export function recommendProjectElevenLabsVoice(
  subjects: Subject[], speakerId: string | undefined, voices: ElevenLabsVoice[],
  fallback: string, description?: string
) {
  const taken = new Set(subjects.flatMap(({ elevenLabsVoiceId }) => elevenLabsVoiceId ? [elevenLabsVoiceId] : []))
  const eligible = fallback && !voices.some(({ id }) => id === fallback)
    ? [...voices, { id: fallback, name: fallback, korean: true }]
    : voices
  if (!speakerId) return fallback || recommendElevenLabsVoice(description, voices)?.id
  for (const subject of subjects) {
    const voice = subject.elevenLabsVoiceId || recommendElevenLabsVoice(
      subject.voicePrompt?.trim() || (subject.id === speakerId ? description : undefined), eligible, taken
    )?.id
    if (subject.id === speakerId) return voice
    if (voice) taken.add(voice)
  }
}
