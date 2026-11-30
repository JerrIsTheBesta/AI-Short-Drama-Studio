import type { TaskStatus } from './pipeline'
// VideoStillMode is declared below and used on CanvasNode.data

export type CanvasNodeType =
  | 'captureText'
  | 'script'
  | 'subject'
  | 'prop'
  | 'subjectProps'
  | 'scene'
  | 'sceneProps'
  | 'shotBoard'
  | 'shotImage'
  | 'shotFrames'
  | 'shotVideo'
  | 'audio'
  | 'export'
  | 'final'
  | 'groupFrame'
  | 'imageGen'
  | 'videoGen'
  | 'audioGen'
  | 'compose'

/** 이미지에서 영상을 만드는 노드 모델. H3 기본은 15초, h3-v5는 10초와 1080p 옵션을 지원하며 완샹은 Model Studio 키를 쓴다. */
export type VideoGenModel = 'h3' | 'h3-v5' | 'wan-prime'

export type VideoResolution = '270p' | '360p' | '540p' | '480p' | '720p' | '768p' | '1080p'

/** H3 영상 생성 방식. reference는 다중 이미지 참조, fl2va는 시작·끝 프레임 방식이다. */
export type H3VideoGenMode = 'reference' | 'fl2va'

/**
 * 영상 생성 전 모델에 맞는 참조 이미지 방식. 캔버스의 키프레임 배치도 이 설정을 따른다.
 * identity는 H3 기본값으로 캐릭터와 배경 이미지만 사용해 인물 추가를 줄인다.
 * keyframe은 캐릭터, 배경, 4컷 키프레임을 참조한다. 완샹 등에서 사용한다.
 * storyboard는 캐릭터, 배경, 스토리 개요판을 참조한다. 숏드라마와 영화 챕터에서 선택할 수 있다.
 */
export type VideoStillMode = 'identity' | 'keyframe' | 'storyboard'

export const DEFAULT_VIDEO_GEN_MODEL: VideoGenModel = 'h3'
export const DEFAULT_H3_GEN_MODE: H3VideoGenMode = 'reference'
export const DEFAULT_VIDEO_STILL_MODE: VideoStillMode = 'identity'

export function normalizeVideoStillMode(value: unknown): VideoStillMode {
  if (value === 'keyframe' || value === 'storyboard') return value
  return 'identity'
}

export function videoStillNeedsCanvas(mode: VideoStillMode): boolean {
  return mode !== 'identity'
}

/** 내장 H3는 캐릭터와 배경, 완샹은 키프레임을 사용한다. 사용자 지정 연결은 profile.stillMode 또는 워크플로를 따른다. */
export function stillModeForVideoModel(
  model: VideoGenModel,
  profile?: { stillMode?: unknown; workflowId?: string; provider?: string } | null
): VideoStillMode {
  if (model === 'wan-prime') return 'keyframe'
  if (model === 'h3-v5') return 'identity'
  const raw = profile?.stillMode
  if (raw === 'identity' || raw === 'keyframe' || raw === 'storyboard') return raw
  const workflow = String(profile?.workflowId || '').toLowerCase()
  const provider = String(profile?.provider || '').toLowerCase()
  if (provider === 'dashscope' || workflow.includes('wan')) return 'keyframe'
  return 'identity'
}

export function normalizeVideoGenModel(value: unknown): VideoGenModel {
  if (value === 'wan-prime') return 'wan-prime'
  if (value === 'h3-v5') return 'h3-v5'
  return 'h3'
}

export function isH3VideoFamily(model: VideoGenModel): boolean {
  return model !== 'wan-prime'
}

export { videoMinSeconds, videoMaxSeconds, videoMaxRefImages, videoDurationOptions } from '../services/ai/capabilities/index'

export function videoAllows1080p(model: VideoGenModel): boolean {
  return model === 'h3-v5'
}

export function normalizeVideoResolution(value: unknown, model: VideoGenModel): VideoResolution {
  const raw = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s/g, '')
  if (raw === '270p' || raw === '360p' || raw === '540p') return raw
  if (raw === '480p' || raw === '480') return '480p'
  if (raw === '720p' || raw === '720') return '720p'
  if (raw === '1080p' || raw === '1080') return '1080p'
  if (raw === '768p' || raw === '768') return '768p'
  if (model === 'wan-prime') return '720p'
  if (model === 'h3-v5') return '1080p'
  return '768p'
}

export function normalizeH3GenMode(value: unknown): H3VideoGenMode {
  return value === 'fl2va' ? 'fl2va' : 'reference'
}

export interface CanvasNode {
  id: string
  type: CanvasNodeType
  position: { x: number; y: number }
  data: {
    subjectId?: string
    propId?: string
    sceneId?: string
    shotId?: string
    label?: string
    width?: number
    height?: number
    /** 캔버스에 표시하는 노드 크기의 비율이다. 모델 해상도에 영향을 주지 않는다. */
    canvasScale?: number
    kind?: string
    prompt?: string
    sentMediaPrompts?: string[]
    /** 연속 촬영 전용 노드는 독립 대기열에서 실행한다. */
    captureId?: string
    /** 연속 촬영 계획을 실행할 JSON이다. 노드에서 원시 JSON을 직접 표시하지 않는다. */
    captureJson?: string
    /** 제출 뒤 작업 ID를 받지 못하면 중복 과금을 피하도록 자동 요청을 중단한다. */
    captureSubmissionPending?: boolean
    referenceAssetIds?: string[]
    /** 캔버스 연결에서 참조 이미지를 가져오는 상위 노드. 배열 순서대로 이미지 번호를 붙인다. */
    referenceSourceNodeIds?: string[]
    outputAssetId?: string
    duration?: number
    /** 노드별 화면 비율. 비어 있으면 프로젝트 기본값을 상속한다. */
    aspectRatioOverride?: boolean
    aspectRatio?: import('./project').AspectRatio
    videoModel?: VideoGenModel
    /** 현재 노드에서 사용할 영상 모델 연결. 다른 공급업체 설정의 혼용을 방지한다. */
    videoProfileId?: string
    /** 영상 참조 방식. 모델을 바꿀 때 저장하며 키프레임 배치를 결정한다. */
    videoStillMode?: VideoStillMode
    /** 이 샷의 영상 해상도다. Wan은 480P, 720P, 1080P, H3 v5는 768p와 1080p를 지원한다. */
    videoResolution?: VideoResolution
    /** 노드에서 선택하는 이미지 해상도. 모델 문서에 따라 1K, 2K, 4K를 사용한다. */
    imageResolution?: '1k' | '2k' | '4k'
    /** 음성 켜기 옵션을 지원하는 모델에서 유음 또는 무음을 지정한다. */
    generateAudio?: boolean
    /** H3에서 참조 이미지 또는 시작·끝 프레임을 사용한다. */
    h3GenMode?: H3VideoGenMode
    firstFrameAssetId?: string
    lastFrameAssetId?: string
    /** 진행 중인 AutoDL 또는 완샹 작업. 재시도 시 기존 결과를 먼저 조회한다. */
    videoTaskId?: string
    /** 오디오 노드에서 선택한 TTS 모델이다. 음색 복제 모델만 참조 오디오를 사용한다. */
    ttsModel?: string
    referenceAudioAssetId?: string
    clonedVoiceId?: string
    clonedVoiceModel?: string
  }
  status?: TaskStatus
  error?: string
  parentGroupId?: string
}

export interface CanvasEdge {
  id: string
  source: string
  target: string
  sourceHandle?: string
  targetHandle?: string
}

export interface CanvasGroup {
  id: string
  label: string
  nodeIds: string[]
}

export interface CanvasViewport {
  x: number
  y: number
  zoom: number
}

export interface CanvasGraph {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  groups: CanvasGroup[]
  viewport: CanvasViewport
}

export function emptyCanvas(): CanvasGraph {
  return {
    nodes: [],
    edges: [],
    groups: [],
    viewport: { x: 0, y: 0, zoom: 0.85 }
  }
}
