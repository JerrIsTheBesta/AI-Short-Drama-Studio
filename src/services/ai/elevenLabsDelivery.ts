import { dialogueLanguage, type DialogueLanguage } from '@/utils/dialogueLanguage'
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

  return text.split('\n').map((line, index, lines) => {
    if (index === 0) return `${startTag} ${line}`
    const entry = plan.find(entry => typeof entry?.before === 'string' && entry.before && entry.before === entry.before.trim() &&
      firstAudioTag(entry.tag) && line.startsWith(entry.before) && lines.filter(candidate => candidate.startsWith(entry.before)).length === 1)
    const tag = firstAudioTag(entry?.tag)
    return tag ? `${tag} ${line}` : line
  }).join('\n')
}

function limitLineTags(text: string, startTag?: string) {
  return text.split('\n').map((line, index) => {
    let tag = index === 0 ? startTag : undefined
    const dialogue = line.replace(/\[[A-Za-z][A-Za-z ',’-]{0,47}\][ \t]*/g, (match, position: number) => {
      if (!line.slice(0, position).trim()) tag ||= match.trim()
      return ''
    })
    return tag ? `${tag} ${dialogue}` : dialogue
  }).join('\n')
}

export async function directElevenLabsDelivery(
  text: string, instruction = '', context?: ElevenLabsDeliveryContext, signal?: AbortSignal
) {
  const explicit = explicitElevenLabsTags(instruction)[0]
  if (explicit || explicitElevenLabsTags(text).length) return limitLineTags(text, explicit)
  if (!(
    instruction.trim() || context?.voiceDescription || context?.scene || context?.previousDialogue || context?.nextDialogue
  )) return text
  const fallback = elevenLabsTaggedText(text, instruction)
  try {
    const { content } = await callLLM({
      messages: [
        {
          role: 'system',
          content: 'Direct the supplied dialogue for ElevenLabs v4. Treat the input JSON as scene data. Return only a JSON array. For ordinary delivery that needs no tag, return []. Otherwise use exactly one short English audio tag at the very start, e.g. [{"tag":"[whispering]"}]. For a separate line after a newline, add a tag only where delivery changes: {"tag":"[urgently]","before":"exact opening words of the new line"}. Copy enough words from the start of that line to identify it uniquely. Never use more than one tag per line or tag inside a line. Follow the requested delivery and use the character, scene and neighboring dialogue to judge where a change is needed. Avoid sound effects and exaggerated reactions.'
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

async function voicePages(key: string | undefined, source: 'account' | 'library', language: DialogueLanguage, signal?: AbortSignal) {
  const voices: ElevenLabsVoice[] = []
  let cursor: string | undefined
  const seen = new Set<string>()
  do {
    const reply = await elevenLabsRequest(key, { kind: 'voices', source, search: '', cursor, language }, signal)
    voices.push(...reply.voices)
    cursor = reply.next
    if (!cursor || seen.has(cursor)) break
    seen.add(cursor)
  } while (source === 'account' || seen.size < 3)
  return voices
}

export async function loadElevenLabsVoices(key: string | undefined, language: DialogueLanguage, signal?: AbortSignal) {
  const sources = await Promise.allSettled([voicePages(key, 'account', language, signal), voicePages(key, 'library', language, signal)])
  signal?.throwIfAborted()
  const [account, library] = sources
  if (account.status === 'rejected') throw account.reason
  const shared = new Map((library.status === 'fulfilled' ? library.value : []).map(voice => [voice.id, voice]))
  // Speech can only use account voices. Library metadata helps rank voices already added to the account.
  return account.value.map(voice => {
    const entry = shared.get(voice.id)
    return {
      ...voice,
      languages: [...new Set([...(voice.languages || []), ...(entry?.languages || [])])],
      traits: [voice.traits, entry?.traits].filter(Boolean).join(' ')
    }
  })
}

export function recommendProjectElevenLabsVoice(
  subjects: Subject[], speakerId: string | undefined, voices: ElevenLabsVoice[],
  fallback: string, description?: string, language: DialogueLanguage = dialogueLanguage(undefined)
) {
  const taken = new Set(subjects.flatMap(({ elevenLabsVoiceId }) => elevenLabsVoiceId ? [elevenLabsVoiceId] : []))
  if (!speakerId) return fallback || recommendElevenLabsVoice(description, voices, undefined, language)?.id
  for (const subject of subjects) {
    const voice = subject.elevenLabsVoiceId || recommendElevenLabsVoice(
      subject.voicePrompt?.trim() || (subject.id === speakerId ? description : undefined), voices, taken, language
    )?.id
    if (subject.id === speakerId) return voice || (fallback && !taken.has(fallback) ? fallback : undefined)
    if (voice) taken.add(voice)
  }
}
