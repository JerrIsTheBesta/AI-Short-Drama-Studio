import type { VideoGenModel } from '@/types/canvas'
import { LTX_DESKTOP_MODELS, LTX_DESKTOP_WORKFLOW, ltxDurationOptions, videoDurationOptions } from './index'
import { VIDEO_FL2VA_WORKFLOW_ID } from '../env'
import { autodlWorkflowById } from '../autodl'
import { zealmanWorkflowById } from '../zealman'
import { isLtxProfile, LTX_DEFAULT_MODEL, LTX_MODELS } from '../ltxOptions'
import { isLtxDesktop } from '../ltxDesktopOptions'

export type VideoVoiceSupport = 'supported' | 'unsupported'

export type VideoDurationProfile = {
  provider?: string
  workflowId?: string
  baseUrl?: string
  options?: { videoAudio?: boolean }
}

export type CutStrategy = 'sequence' | 'coverage'

export interface VideoCutProfile {
  durations: number[]
  min: number
  max: number
  multiCut: boolean
  maxInternalCuts: number
  nativeDialogue: 'none' | 'single' | 'multi'
  lipSyncSpeakers: 0 | 1
  sweetSpot: [number, number]
  strategy: CutStrategy
}

const CUT_PROFILES = {
  h3: { multiCut: true, maxInternalCuts: 4, nativeDialogue: 'multi', lipSyncSpeakers: 1, sweetSpot: [8, 15], strategy: 'sequence' },
  h3v5: { multiCut: true, maxInternalCuts: 3, nativeDialogue: 'multi', lipSyncSpeakers: 1, sweetSpot: [6, 10], strategy: 'sequence' },
  fl2va: { multiCut: false, maxInternalCuts: 1, nativeDialogue: 'none', lipSyncSpeakers: 1, sweetSpot: [3, 8], strategy: 'coverage' },
  ltx: { multiCut: false, maxInternalCuts: 1, nativeDialogue: 'single', lipSyncSpeakers: 1, sweetSpot: [3, 8], strategy: 'coverage' },
  other: { multiCut: false, maxInternalCuts: 1, nativeDialogue: 'single', lipSyncSpeakers: 1, sweetSpot: [4, 10], strategy: 'coverage' }
} satisfies Record<string, Omit<VideoCutProfile, 'durations' | 'min' | 'max'>>

export function videoDurationCapability(input: {
  model?: VideoGenModel
  profile?: VideoDurationProfile | null
  resolution?: string
  durationLimit?: number
  startEndFrames?: boolean
} = {}) {
  const { model = 'h3', profile, resolution, durationLimit } = input
  const workflowId = profile?.workflowId || ''
  const autoDl = Boolean(profile && (profile.provider === 'autodl' || /(?:^|\/)autodl\.art(?=[:/]|$)/i.test(profile.baseUrl || '') ||
    autodlWorkflowById(workflowId)))
  const id = autoDl && input.startEndFrames ? VIDEO_FL2VA_WORKFLOW_ID : workflowId
  let durations = videoDurationOptions(model)
  if (model === 'h3') {
    const workflow = autodlWorkflowById(id) || zealmanWorkflowById(id)
    if (isLtxProfile(profile ?? undefined)) {
      const desktop = isLtxDesktop(profile ?? undefined)
      const fallback = desktop ? LTX_DESKTOP_WORKFLOW : LTX_DEFAULT_MODEL
      const models = desktop ? LTX_DESKTOP_MODELS : LTX_MODELS
      durations = ltxDurationOptions(models.includes(id) ? id : fallback, resolution)
    } else if (/grok-imagine-1\.5/i.test(id)) {
      durations = durations.filter((seconds) => seconds >= 6)
    } else if (durationLimit === 30 && /seedance[\s._-]*2[._-]*5|wan[\s._-]*3[._-]*0/i.test(id)) {
      durations = Array.from({ length: 25 }, (_, i) => i + 6)
    } else if (workflow) {
      durations = durations.filter((seconds) => seconds <= workflow.maxDuration)
    }
  }
  let voice: VideoVoiceSupport = 'unsupported'
  if (model === 'h3-v5' || model === 'wan-prime') voice = 'supported'
  else if (profile?.options?.videoAudio === false) voice = 'unsupported'
  else if (profile?.provider === 'ltx' || profile?.provider === 'ltx-desktop') voice = 'supported'
  else if (profile?.options?.videoAudio === true || autoDl || zealmanWorkflowById(workflowId) ||
    /grok-imagine-1\.5/i.test(workflowId)) voice = 'supported'
  const audioToVideo = model === 'h3' && isLtxDesktop(profile ?? undefined) &&
    (!workflowId || LTX_DESKTOP_MODELS.includes(workflowId))
  const max = durations[durations.length - 1]
  const min = durations[0]
  const cut = model === 'wan-prime' || /grok-imagine-1\.5|seedance[\s._-]*2[._-]*5|wan[\s._-]*3[._-]*0/i.test(id)
    ? CUT_PROFILES.other
    : isLtxProfile(profile ?? undefined) ? CUT_PROFILES.ltx
    : input.startEndFrames || id === VIDEO_FL2VA_WORKFLOW_ID ? CUT_PROFILES.fl2va
    : model === 'h3-v5' ? CUT_PROFILES.h3v5 : CUT_PROFILES.h3
  const cutProfile: VideoCutProfile = {
    ...cut, durations, min, max,
    nativeDialogue: voice === 'supported' ? cut.nativeDialogue : 'none',
    sweetSpot: [Math.max(min, Math.min(max, cut.sweetSpot[0])), Math.min(max, cut.sweetSpot[1])]
  }
  return { durations, max, voice, audioToVideo, cutProfile }
}

export function nearestVideoDuration(raw: number, durations: number[]): number {
  return durations.reduce((best, seconds) =>
    Math.abs(seconds - raw) < Math.abs(best - raw) ? seconds : best
  )
}

export function shotDurationWarning(duration: number | undefined, max: number) {
  return duration !== undefined && duration > max
}
