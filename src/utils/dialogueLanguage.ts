export const DIALOGUE_LANGUAGES = {
  ko: 'Korean',
  ja: 'Japanese',
  en: 'English'
} as const

export type DialogueLanguage = keyof typeof DIALOGUE_LANGUAGES

export function dialogueLanguage(value: unknown): DialogueLanguage {
  return typeof value === 'string' && Object.hasOwn(DIALOGUE_LANGUAGES, value)
    ? value as DialogueLanguage
    : 'ko'
}

export function dialogueLanguagePrompt(value: unknown): string {
  const language = DIALOGUE_LANGUAGES[dialogueLanguage(value)]
  return `Write newly authored spoken dialogue and narration in ${language}. Describe voices for natural speech in ${language} unless the original dialogue uses a different language. Keep supplied lines verbatim unless the user asks to rewrite or translate them. Write titles, speaker labels, stage directions, and user-facing explanations in natural Korean. Keep model-facing visual directions in English where required.`
}
