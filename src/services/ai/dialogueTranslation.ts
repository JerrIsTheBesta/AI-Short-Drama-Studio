import type { Shot } from '@/types'
import { DIALOGUE_LANGUAGES, type DialogueLanguage } from '@/utils/dialogueLanguage'
import { parseJsonRobust } from '@/utils/jsonRepair'
import { callLLM } from './client'

const speakerPrefix = /^([^：:\n]{1,32})[：:]\s*/

export async function translateShotDialogue(
  shots: Pick<Shot, 'id' | 'voiceover'>[],
  language: DialogueLanguage
): Promise<Map<string, string>> {
  const translated = new Map<string, string>()
  for (let offset = 0; offset < shots.length; offset += 20) {
    const batch = shots.slice(offset, offset + 20)
    const reply = await callLLM({
      messages: [
        {
          role: 'system',
          content: `Translate each voiceover into ${DIALOGUE_LANGUAGES[language]}. Translate only spoken dialogue, keeping speaker labels, line breaks, meaning and order. Return a JSON object with a shots array containing the same id and a translated voiceover for each input.`
        },
        { role: 'user', content: JSON.stringify(batch) }
      ],
      jsonMode: true
    })
    const result = parseJsonRobust(reply.content) as { shots?: Array<{ id: string; voiceover: string }> }
    if (!Array.isArray(result.shots) || result.shots.length !== batch.length) throw new Error('Invalid dialogue translation')
    const byId = new Map(result.shots.map(({ id, voiceover }) => [id, voiceover]))
    for (const shot of batch) {
      const next = byId.get(shot.id)
      if (typeof next !== 'string' || !next.trim()) throw new Error('Invalid translated dialogue')
      const sourceLines = shot.voiceover.split(/\r?\n/)
      const translatedLines = next.split(/\r?\n/)
      if (sourceLines.length !== translatedLines.length || sourceLines.some((line, index) =>
        line.match(speakerPrefix)?.[1]?.trim() !== translatedLines[index].match(speakerPrefix)?.[1]?.trim())) {
        throw new Error('Invalid translated speaker labels')
      }
      translated.set(shot.id, next)
    }
  }
  return translated
}
