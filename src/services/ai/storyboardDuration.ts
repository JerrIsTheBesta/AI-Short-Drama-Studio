import type { Shot, ShotAudioMode } from '@/types'
import type { DialogueLanguage } from '@/utils/dialogueLanguage'
import { directorTimelineIssue } from '@/utils/shotPrompt'
import { t } from '@/i18n'
import type { VideoCutProfile } from './capabilities/video'

export function storyboardDurationInstruction(durations: number[]) {
  const max = durations.at(-1)
  return `The active video connection allows at most ${max} seconds per shot. Use only these shot durations in seconds: ${durations.join(', ')}. Split longer action, dialogue, and narration into consecutive shots before writing the JSON. Fit all original spoken words within each shot at a natural pace (about four non-space characters per second), preserving speaker, words, and order.`
}

function splitSpeech(text: string, limit: number): string[] {
  const chunks: string[] = []
  for (const line of text.split('\n').filter((line) => line.trim())) {
    const prefix = line.match(/^[^:：\n]{1,20}[:：]\s*/)?.[0] ?? ''
    let remaining = Array.from(line.slice(prefix.length).trim())
    while (remaining.length) {
      let count = 0
      let end = 0
      let boundary = 0
      while (end < remaining.length && count < limit) {
        const char = remaining[end++]
        if (!/\s/u.test(char)) count++
        if (/[\s.!?。！？,，]/u.test(char)) boundary = end
      }
      if (end < remaining.length && boundary >= end / 2) end = boundary
      chunks.push(prefix + remaining.slice(0, end).join('').trim())
      remaining = remaining.slice(end)
      while (remaining.length && /\s/u.test(remaining[0])) remaining.shift()
    }
  }
  return chunks
}

export function splitStoryboardDuration<T extends { title: string; duration: number; voiceover: string; videoPrompt?: string }>(
  shot: T,
  durations: number[]
): T[] {
  const max = durations.at(-1)!
  const speechSize = (text: string) => Array.from(text.replace(/^[^:：\n]{1,20}[:：]\s*/gm, '').replace(/\s/gu, '')).length
  const min = durations.find((seconds) => seconds >= 5) ?? durations[0]
  const wanted = Math.max(shot.duration, Math.ceil(speechSize(shot.voiceover) / 4))
  if (wanted <= max) {
    const duration = durations.find((seconds) => seconds >= Math.max(min, wanted)) ?? max
    return [{ ...shot, duration }]
  }
  const speech = speechSize(shot.voiceover) > max * 4
    ? splitSpeech(shot.voiceover, max * 4) : [shot.voiceover]
  const count = Math.max(speech.length, Math.ceil(wanted / max))
  return Array.from({ length: count }, (_, index) => {
    const voiceover = speech[index] ?? ''
    const wantedPart = Math.max(min, Math.ceil(wanted / count), Math.ceil(speechSize(voiceover) / 4))
    return {
      ...shot,
      title: `${shot.title} (${index + 1}/${count})`,
      duration: durations.find((seconds) => seconds >= wantedPart) ?? max,
      voiceover,
      videoPrompt: `${(shot.videoPrompt || '').replace(/<d(?:\s[^>]*)?>[\s\S]*?<\/d>/gi, '').trim()}\nShow only segment ${index + 1} of ${count} of this continuous action. Preserve continuity and use only the supplied dialogue for this segment.`
    }
  })
}

const SPEAKING_RATE = { ko: 5, ja: 6.5, en: 2.5 }
const DIALOGUE_LABEL = /^[^:：\n]{1,24}[:：]\s*/
const DIALOGUE_TAG = /<d(?:\s[^>]*)?>[\s\S]*?<\/d>/gi
const TIMED_BEAT = /(?:\bBeat\s+\d+\s*\()?\b(\d+(?:\.\d+)?)\s*s?\s*[-–—~]\s*(\d+(?:\.\d+)?)s\)?\s*:/gi
const SEGMENT_NOTE = /\n?Show only segment \d+ of \d+[^\n]*/gi

function speechSeconds(voiceover: string, language: DialogueLanguage): number {
  return voiceover.split('\n').reduce((sum, line) => {
    const body = line.replace(DIALOGUE_LABEL, '')
    const measure = language === 'en'
      ? (body.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length || 0)
      : (body.match(/[\p{L}\p{N}]/gu)?.length || 0) +
        (language === 'ja' ? (body.match(/\p{Script=Han}/gu)?.length || 0) : 0)
    return sum + measure / SPEAKING_RATE[language]
  }, 0)
}

function coverageTurns(voiceover: string, max: number, language: DialogueLanguage) {
  const turns: Array<{ speaker: string; lines: string[] }> = []
  for (const line of voiceover.split('\n').filter(line => line.trim())) {
    const prefix = line.match(DIALOGUE_LABEL)?.[0] || ''
    const speaker = prefix.replace(/[:：]\s*$/, '')
    const previous = turns.at(-1)
    if (previous?.speaker === speaker &&
      speechSeconds([...previous.lines, line].join('\n'), language) + 0.8 <= max) {
      previous.lines.push(line)
      continue
    }
    if (speechSeconds(line, language) + 0.8 <= max) {
      turns.push({ speaker, lines: [line] })
      continue
    }
    const text = line.slice(prefix.length)
    const units = language === 'en' ? (text.match(/\S+\s*/g) || []) : Array.from(text)
    let chunk = ''
    for (const unit of units) {
      if (chunk && speechSeconds(prefix + chunk + unit, language) + 0.8 > max) {
        turns.push({ speaker, lines: [prefix + chunk.trim()] })
        chunk = ''
      }
      chunk += unit
    }
    if (chunk.trim()) turns.push({ speaker, lines: [prefix + chunk.trim()] })
  }
  return turns
}

function retimeCoverageBeats(prompt: string, start: number, end: number, duration: number, framing: string, action: string) {
  const clean = prompt.replace(DIALOGUE_TAG, '').replace(SEGMENT_NOTE, '')
  const timeline = clean.split(/\n(?:Cast|Transition|등장|장면 전환|出场|转场)\s*[:：]/i)[0]
  const marks = [...timeline.matchAll(TIMED_BEAT)]
  const beats = marks.flatMap((mark, i) => {
    const left = Math.max(start, Number(mark[1]))
    const right = Math.min(end, Number(mark[2]))
    if (left >= right) return []
    const text = timeline.slice(mark.index! + mark[0].length, marks[i + 1]?.index ?? timeline.length).trim()
    const detail = framing
      ? text.split(/(?<=[.!?])\s+/).filter(sentence =>
        !/\b(?:camera|framing|cuts? to|two-shot|tracking shot|close-up|wide shot|reverse angle|pans? to)\b/i.test(sentence)
      ).join(' ')
      : text
    return [{ right, text: detail, literals: text.match(/【[^】\n]+】/g) || [] }]
  })
  const seconds = (value: number) => Math.round(value * 1000) / 1000
  let from = 0
  const timed = beats.map((beat, i) => {
    const to = i === beats.length - 1 ? duration : seconds((beat.right - start) * duration / (end - start))
    const line = `Beat ${i + 1} (${from}–${to}s): ${framing ? `${framing}. ` : ''}${beat.text}`
    from = to
    return line
  }).join('\n')
  if (timed && !directorTimelineIssue(timed, duration)) return timed
  const detail = beats.map(beat => beat.text).filter(Boolean).join(' ')
  const literal = beats.flatMap(beat => beat.literals).filter(text => !detail.includes(text))
  return `Beat 1 (0–${duration}s): ${framing ? `${framing}. ` : ''}${detail || action}${literal.length ? ` Preserve visible text ${literal.join(' ')}.` : ''}`
}

interface CoverageShot {
  title: string
  duration: number
  voiceover: string
  visualPrompt: string
  videoPrompt?: string
  shotSize?: string
  angle?: string
  cameraMovement?: Shot['cameraMovement']
  audioMode?: ShotAudioMode
  speakerHint?: string
  speakerVoice?: string
  propFocus?: string
}

export function splitShotByCoverage<T extends CoverageShot>(shot: T, profile: VideoCutProfile, language: DialogueLanguage = 'ko'): T[] {
  const speech = speechSeconds(shot.voiceover, language)
  const wanted = Math.max(shot.duration, speech ? speech + 0.8 : 0)
  const durationFor = (seconds: number) => profile.durations.find(value => value >= seconds) ?? profile.max
  if (wanted <= profile.max) {
    const duration = durationFor(wanted)
    if (duration === shot.duration) return [shot]
    const videoPrompt = shot.videoPrompt && retimeCoverageBeats(shot.videoPrompt, 0, shot.duration, duration, '',
      'Hold the established camera framing as the visible action plays out.')
    return [{ ...shot, duration, videoPrompt }]
  }

  const turns = coverageTurns(shot.voiceover, profile.max, language)
  const count = Math.max(turns.length, Math.ceil(wanted / profile.max))
  const title = shot.title.replace(/\s*\(\d+\/\d+\)$/, '')
  const prop = shot.propFocus && !/^(?:none|없음|无)$/i.test(shot.propFocus.trim()) ? shot.propFocus.trim() : ''
  const weights = Array.from({ length: count }, (_, i) =>
    Math.max(wanted / count, speechSeconds(turns[i]?.lines.join('\n') || '', language) + 0.8))
  const totalWeight = weights.reduce((total, weight) => total + weight, 0)
  const sourceEnd = Number([...(shot.videoPrompt || '').matchAll(TIMED_BEAT)].at(-1)?.[2]) || shot.duration
  let start = 0
  let previousSize: string | undefined
  let speakerTurn = 0
  const titles = new Map<string, number>()
  return weights.map((weight, index) => {
    const turn = turns[index]
    const voiceover = turn?.lines.join('\n') || ''
    const speaker = turn?.speaker
    const duration = durationFor(Math.min(weight, profile.max))
    const proposed = index === 0 ? shot.shotSize || 'wide shot'
      : speaker ? (++speakerTurn % 2 ? 'over-the-shoulder shot' : 'close-up')
      : prop ? 'extreme close-up insert' : 'medium shot'
    const shotSize = index > 0 && proposed === previousSize ? (proposed === 'medium shot' ? 'wide shot' : 'medium shot') : proposed
    previousSize = shotSize
    const angle = index === 0 ? shot.angle : speaker ? (speakerTurn % 2 ? 'reverse angle' : 'eye-level') : prop ? 'detail angle' : 'profile'
    const framing = `${shotSize} camera framing${angle ? ` at ${angle}` : ''}${speaker ? ` on ${speaker}` : prop && index ? ` on ${prop}` : ''}`
    const sceneDetail = shot.visualPrompt.replace(/^[^.!?]+[.!?]\s*/, '').trim()
    const end = start + sourceEnd * weight / totalWeight
    const videoPrompt = retimeCoverageBeats(shot.videoPrompt || '', start, end, duration, framing,
      speaker ? `Hold the framing as ${speaker} delivers the assigned dialogue and settles into the following reaction.`
        : `Hold this framing while the visible movement resolves${prop ? ` on ${prop}` : ''}.`)
    start = end
    const suffix = speaker ? ` · ${speaker}` : prop && index ? ` · ${t('canvasRunner.coverageInsert')}` : angle ? ` · ${angle}` : ''
    const partTitle = `${title}${suffix}`
    const occurrence = (titles.get(partTitle) || 0) + 1
    titles.set(partTitle, occurrence)
    return {
      ...shot,
      title: occurrence > 1 ? `${partTitle} ${occurrence}` : partTitle,
      voiceover,
      duration,
      shotSize,
      angle,
      visualPrompt: `${framing}. ${sceneDetail}`.trim(),
      videoPrompt,
      cameraMovement: index === 0 ? shot.cameraMovement : 'static',
      audioMode: voiceover ? shot.audioMode : 'none',
      speakerHint: undefined,
      speakerVoice: undefined
    }
  })
}
