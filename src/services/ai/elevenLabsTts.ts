import { dialogueLanguage, type DialogueLanguage } from '../../utils/dialogueLanguage'
export const ELEVENLABS_BASE_URL = 'https://api.elevenlabs.io/v1'
export const ELEVENLABS_MODELS = ['eleven_v4', 'eleven_v4_turbo', 'eleven_v3']

export function isElevenLabsTts(endpoint: { provider?: string; baseUrl: string }): boolean {
  return endpoint.provider === 'elevenlabs' ||
    /^https:\/\/api\.elevenlabs\.io(?:\/v1)?\/?$/i.test(endpoint.baseUrl.trim())
}

export interface ElevenLabsVoice {
  id: string
  name: string
  languages?: string[]
  nativeLanguage?: string
  traits?: string
  publicUserId?: string
}

export function elevenLabsModel(model: string | undefined, fallback = ELEVENLABS_MODELS[0]) {
  return model && ELEVENLABS_MODELS.includes(model) ? model : fallback
}

const traits = [
  [/여성|여자|소녀|\b(?:female|woman|girl)\b/i, /\bfemale\b/i, 6],
  [/남성|남자|소년|\b(?:male|man|boy)\b/i, /\bmale\b/i, 6],
  [/젊|청년|소녀|소년|10대|십 대|teen|youth|\byoung\b/i, /teen|youth|\byoung\b/i, 5],
  [/중년|middle[ _-]aged/i, /middle[ _-]aged/i, 3],
  [/노년|고령|\bold\b/i, /\b(?:old|elderly)\b/i, 3],
  [/침착|차분|calm/i, /calm|soothing/i, 1],
  [/저음|낮은|deep/i, /deep|low/i, 1],
  [/소심|불안|nervous/i, /nervous|anxious/i, 1],
  [/밝|활발|명랑|친근|bright|cheerful|lively|friendly/i, /bright|cheerful|lively|friendly|approachable/i, 4],
  [/부드|soft/i, /soft|gentle/i, 1],
  [/명료|또렷|clear/i, /clear|articulate/i, 1]
] as const

export function recommendElevenLabsVoice(
  description = '', voices: ElevenLabsVoice[] = [], excluded: ReadonlySet<string> = new Set(),
  language: DialogueLanguage = dialogueLanguage(undefined)
): ElevenLabsVoice | undefined {
  const score = (voice: ElevenLabsVoice) => {
    const labels = `${voice.traits || ''} ${voice.name}`
    const genderMismatch = (traits[0][0].test(description) && traits[1][1].test(labels)) ||
      (traits[1][0].test(description) && traits[0][1].test(labels))
    const ageMismatch = traits[2][0].test(description) && (traits[3][1].test(labels) || traits[4][1].test(labels))
    return traits.reduce((total, [input, label, weight]) =>
      total + (input.test(description) && label.test(labels) ? weight : 0),
    (voice.nativeLanguage === language ? 20 : 0) - (genderMismatch ? 16 : 0) - (ageMismatch ? 8 : 0))
  }
  return voices.filter((voice) => voice.languages?.includes(language) &&
    (!voice.nativeLanguage || voice.nativeLanguage === language) && !excluded.has(voice.id))
    .reduce<ElevenLabsVoice | undefined>((best, voice) => !best || score(voice) > score(best) ? voice : best, undefined)
}

export function explicitElevenLabsTags(instruction = '') {
  return instruction.match(/\[[^\[\]\r\n]+\]/g) ?? []
}

const deliveryTags = [
  [/서울.*(?:말투|억양|표준어)|(?:표준어|억양).*서울|standard seoul/i, 'standard Seoul Korean accent'],
  [/자연스러|natural drama/i, 'natural conversational delivery'],
  [/속삭|whisper/i, 'whispering'],
  [/불안|초조|anxious|nervous/i, 'anxiously'],
  [/단호|firm/i, 'firmly'],
  [/침착|차분|calm/i, 'calmly'],
  [/긴박|다급|urgent/i, 'urgently'],
  [/낮은 목소리|저음|low voice/i, 'in a low voice'],
  [/천천히|slowly/i, 'slowly'],
  [/화가|분노|angry/i, 'angrily']
] as const

export function elevenLabsTaggedText(text: string, instruction = ''): string {
  const explicit = explicitElevenLabsTags(instruction)[0]
  const inferred = deliveryTags.find(([pattern]) => pattern.test(instruction))?.[1]
  const tag = explicit || (inferred && `[${inferred}]`)
  return tag ? `${tag} ${text}` : text
}

export interface ElevenLabsSpeechRequest {
  text: string
  model_id: string
  language_code: DialogueLanguage
  voice_settings: { stability: number; similarity_boost: number }
  previous_text?: string
  next_text?: string
}

export type ElevenLabsOperation =
  | { kind: 'connection'; model: string; language?: DialogueLanguage }
  | { kind: 'voices'; source: 'account' | 'library'; search: string; cursor?: string; language?: DialogueLanguage }
  | { kind: 'addVoice'; voice: string; publicUserId: string; name: string }
  | { kind: 'speech'; model: string; voice: string; text: string; language?: DialogueLanguage; previousText?: string; nextText?: string }

export interface ElevenLabsRequest {
  requestId: string
  encryptedKey: string
  operation: ElevenLabsOperation
}

export type ElevenLabsReply =
  | { kind: 'connection'; creditsRemaining?: number }
  | { kind: 'voices'; voices: ElevenLabsVoice[]; next?: string }
  | { kind: 'addVoice'; voice: string }
  | { kind: 'speech'; wav: Uint8Array; durationMs: number; credits?: number; request: ElevenLabsSpeechRequest }
  | { kind: 'http'; status: number }
  | { kind: 'cancelled' | 'timeout' | 'network' | 'unauthorized' | 'credits' | 'unsupportedLanguage'
      | 'invalidModel' | 'invalidVoice' | 'emptySpeech' | 'textLimit' | 'invalidRequest' | 'invalidResponse'
      | 'missingKey' | 'storedKey' }

export type ElevenLabsError = Exclude<ElevenLabsReply, { kind: ElevenLabsOperation['kind'] }>
