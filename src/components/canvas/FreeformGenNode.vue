<script setup lang="ts">
import { projectImageProfileId, getImageConfig } from '@/services/ai/runtime'
import { nearestVideoDuration, videoDurationCapability } from '@/services/ai/capabilities/video'
import { isLtxTask, isLtxDesktop } from '@/services/ai/ltxDesktopOptions'
import { isLtxProfile, LTX_DEFAULT_MODEL } from '@/services/ai/ltxOptions'
import { t as localized } from '@/i18n'
import { confirmAction } from '@/utils/confirmAction'
import { t as translate } from '@/i18n'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useCanvasToolbarMenu } from '@/composables/useCanvasToolbarMenu'
import { Handle, Position, useVueFlow } from '@vue-flow/core'
import { useAssetsStore, useLibraryStore, useProjectStore, useSettingsStore, useToastStore } from '@/stores'
import { runCanvasNode, stopLtxNodeWait, optimizeFreeformVideoPrompt, canStopDrawThingsNodeWait, stopDrawThingsNodeWait } from '@/services/canvas/runner'
import { DRAW_THINGS_PROVIDER, drawThingsInputError, drawThingsReferenceCapability, isDrawThingsGrpc } from '@/services/ai/drawThingsOptions'
import { applyShotVideoModel, applyShotVideoProfile } from '@/services/canvas/videoModel'
import { isNodeRunning } from '@/services/canvas/jobs'
import { friendlyAiError, shouldToastAiError } from '@/services/ai/abort'
import { cssAspectRatio } from '@/services/canvas/layout'
import { openLightbox } from '@/composables/useLightbox'
import NodeBusyOverlay from '@/components/canvas/NodeBusyOverlay.vue'
import AssetPicker from '@/components/common/AssetPicker.vue'
import SentMediaPrompts from './SentMediaPrompts.vue'
import ImageModelSelect from '@/components/settings/ImageModelSelect.vue'
import VideoModelSelect from '@/components/settings/VideoModelSelect.vue'
import H3GenModeSelect from '@/components/settings/H3GenModeSelect.vue'
import DrawThingsReferenceHint from '@/components/canvas/DrawThingsReferenceHint.vue'
import FramePairSlots from '@/components/canvas/FramePairSlots.vue'
import CanvasToolbarIcon from '@/components/canvas/CanvasToolbarIcon.vue'
import NodeLinkPlus from '@/components/canvas/NodeLinkPlus.vue'
import AspectRatioSeg from '@/components/common/AspectRatioSeg.vue'
import ImageResolutionSeg from '@/components/common/ImageResolutionSeg.vue'
import VideoSettingsPopover from '@/components/canvas/VideoSettingsPopover.vue'
import { pickDocImageResolution, pickDocVideoResolution, videoResolutionChoices, type DocImageResolution } from '@/services/ai/modelOptions'
import { selectCanvasNode } from '@/services/canvas/canvasBridge'
import { pickLocalFiles } from '@/utils/pickLocalFiles'
import {
  canvasNodeOutputAssetId,
  resolvedCanvasReferenceAssetIds
} from '@/services/canvas/references'
import type { AspectRatio, CanvasNodeType, H3VideoGenMode, ID, VideoGenModel, VideoResolution } from '@/types'
import {
  normalizeH3GenMode,
  normalizeVideoGenModel,

} from '@/types'

const props = defineProps<{
  id: string
  selected?: boolean
  data: {
    label?: string
    prompt?: string
    referenceAssetIds?: string[]
    referenceSourceNodeIds?: string[]
    outputAssetId?: string
    duration?: number
    aspectRatio?: AspectRatio
    videoModel?: VideoGenModel
    nodeType?: CanvasNodeType
  }
}>()

const project = useProjectStore()
const assets = useAssetsStore()
const library = useLibraryStore()
const toast = useToastStore()
const mediaUrl = ref('')
const posterUrl = ref('')
const frameRatio = ref('')
const pickerOpen = ref(false)
const pickerMode = ref<'ref' | 'output'>('ref')
const panelOpen = ref(false)
const { toolbar, moreOpen } = useCanvasToolbarMenu()
const busyLabel = ref('')
const optimizingPrompt = ref(false)
let mediaSeq = 0

const { updateNodeData } = useVueFlow()

const type = computed(() => (props.data.nodeType === 'videoGen' ? 'videoGen' : 'imageGen'))
const isVideo = computed(() => type.value === 'videoGen')
const node = computed(() => project.current?.canvas?.nodes.find((n) => n.id === props.id))
const isCapture = computed(() => Boolean(node.value?.data.captureId))
const boundRefs = computed(() => {
  const p = project.current
  const n = node.value
  if (!p || !n) return []
  return (n.data.referenceSourceNodeIds ?? [])
    .map((id) => canvasNodeOutputAssetId(p, p.canvas?.nodes.find((item) => item.id === id)))
    .filter((id): id is ID => Boolean(id))
})
const refs = computed(() => {
  const p = project.current
  return p && node.value ? resolvedCanvasReferenceAssetIds(p, node.value) : []
})
const outputId = computed(() => node.value?.data.outputAssetId || props.data.outputAssetId)
const hasAsset = computed(() => Boolean(outputId.value))
const generating = computed(() => isNodeRunning(props.id))
const title = computed(() => {
  const shotId = node.value?.data.shotId
  const shot = shotId ? project.current?.shots.find((item) => item.id === shotId) : undefined
  if (isVideo.value && shot?.title) return shot.title
  return node.value?.data.label || (isVideo.value ? localized('mediaNodes.videoLabel') : localized('mediaNodes.image'))
})
const prompt = computed({
  get: () => node.value?.data.prompt ?? '',
  set: (v: string) => project.setCanvasNodePrompt(props.id, v)
})
function rememberFrame(width?: number, height?: number) {
  if (!width || !height || width < 16 || height < 16) return
  frameRatio.value = `${Math.round(width)} / ${Math.round(height)}`
}

const mediaBoxRatio = computed(() => {
  if (!isVideo.value && mediaUrl.value) return undefined
  if (isVideo.value && frameRatio.value) return frameRatio.value
  return cssAspectRatio(aspectRatio.value)
})

function onFrameLoad(event: Event) {
  const img = event.target as HTMLImageElement
  rememberFrame(img.naturalWidth, img.naturalHeight)
}

const aspectRatio = computed({
  get: () => node.value?.data.aspectRatio ?? project.current?.settings.aspectRatio ?? '16:9',
  set: (v: AspectRatio) => project.patchCanvasNode(props.id, { aspectRatio: v, aspectRatioOverride: true, outputAssetId: undefined, videoTaskId: undefined })
})
const h3GenMode = computed({
  get: () => normalizeH3GenMode(node.value?.data.h3GenMode),
  set: (v: H3VideoGenMode) => {
    const patch: {
      h3GenMode: H3VideoGenMode
      firstFrameAssetId?: ID
      lastFrameAssetId?: ID
    } = { h3GenMode: v }
    if (v === 'fl2va') {
      if (!node.value?.data.firstFrameAssetId && refs.value[0]) patch.firstFrameAssetId = refs.value[0]
      if (!node.value?.data.lastFrameAssetId && refs.value[1]) patch.lastFrameAssetId = refs.value[1]
    }
    project.patchCanvasNode(props.id, patch)
  }
})
const firstFrameId = computed({
  get: () => node.value?.data.firstFrameAssetId,
  set: (v: ID | undefined) => project.patchCanvasNode(props.id, { firstFrameAssetId: v })
})
const lastFrameId = computed({
  get: () => node.value?.data.lastFrameAssetId,
  set: (v: ID | undefined) => project.patchCanvasNode(props.id, { lastFrameAssetId: v })
})
const videoModel = computed({
  get: () => normalizeVideoGenModel(node.value?.data.videoModel),
  set: (v: VideoGenModel) => applyShotVideoModel(props.id, v)
})
const resolutionChoices = computed(() =>
  videoResolutionChoices({
    model: videoModel.value,
    profile: videoModel.value !== 'h3' && effectiveVideoProfile.value?.provider === 'ltx' || videoModel.value === 'wan-prime' ? null : effectiveVideoProfile.value
  })
)
const videoResolution = computed({
  get: () => {
    const choices = resolutionChoices.value
    if (choices.length) return pickDocVideoResolution(node.value?.data.videoResolution ?? project.current?.settings.defaultVideoResolution, choices) || choices[0]
    return '768p' as VideoResolution
  },
  set: (v: VideoResolution) => project.patchCanvasNode(props.id, { videoResolution: v })
})
const isH3Video = computed(() => isVideo.value && !ltxProfile.value && videoModel.value !== 'wan-prime')

/* 노드에 선택한 영상 연결이 우선한다. 선택하지 않았으면 현재 전역 연결을 쓴다. */
const settings = useSettingsStore()
const drawThingsImage = computed(() => !isVideo.value && getImageConfig().provider === DRAW_THINGS_PROVIDER)
const referenceCapability = computed(() => {
  if (!drawThingsImage.value || isCapture.value) return undefined
  const { model, baseUrl } = getImageConfig()
  return drawThingsReferenceCapability(model, isDrawThingsGrpc(baseUrl))
})
const drawThingsProblem = computed(() => {
  if (!drawThingsImage.value || isCapture.value) return ''
  const { model, baseUrl } = getImageConfig()
  const problem = drawThingsInputError(model, refs.value.length, isDrawThingsGrpc(baseUrl))
  return problem ? translate(problem === 'drawThings.referenceRequired' ? 'drawThings.referenceNeededHint' : problem) : ''
})
const VIDEO_PROFILES = computed(() => settings.config.videos ?? [])
const effectiveVideoProfile = computed(() => {
  const list = VIDEO_PROFILES.value
  const own = node.value?.data.videoProfileId
    ? list.find((p) => p.id === node.value?.data.videoProfileId)
    : undefined
  if (own) return own
  return list.find((p) => p.id === settings.config.activeVideoId) || undefined
})
const imageResolutionChoices = computed(
  () =>
    settings.config.images.find((item) => item.id === projectImageProfileId())?.options?.imageResolutions ||
    []
)
const imageResolution = computed({
  get: () => pickDocImageResolution(node.value?.data.imageResolution, imageResolutionChoices.value) || '2k',
  set: (v: DocImageResolution) => project.patchCanvasNode(props.id, { imageResolution: v })
})
const showVideoAudio = computed(() => Boolean(ltxProfile.value) || effectiveVideoProfile.value?.options?.videoAudio === true)
const lastFrameRequired = computed(() => effectiveVideoProfile.value?.options?.lastFrameRequired === true)
const generateAudio = computed({
  get: () => node.value?.data.generateAudio ?? Boolean(ltxProfile.value),
  set: (v: boolean) => project.patchCanvasNode(props.id, { generateAudio: v })
})
const ltxResume = computed(() => isLtxTask(node.value?.data.videoTaskId))
const videoKindLabel = computed(() => (isVideo.value ? '' : localized('mediaNodes.imageGeneration')))
const isH3Fl2va = computed(() => isH3Video.value && h3GenMode.value === 'fl2va')
const ltxProfile = computed(() => isVideo.value && videoModel.value === 'h3' && isLtxProfile(effectiveVideoProfile.value)
  ? effectiveVideoProfile.value : undefined)
const durationCapability = computed(() => videoDurationCapability({
  model: videoModel.value, profile: effectiveVideoProfile.value, resolution: videoResolution.value
}))
const durationOptions = computed(() => durationCapability.value.durations)
const duration = computed({
  get() {
    const raw = Math.round(Number(node.value?.data.duration) || 8)
    if (isCapture.value) return raw
    return nearestVideoDuration(raw, durationOptions.value)
  },
  set(v: number) {
    project.patchCanvasNode(props.id, { duration: nearestVideoDuration(v, durationOptions.value) })
  }
})
const durOpen = ref<'' | 'bar' | 'foot'>('')

function pickDuration(n: number) {
  duration.value = n
  durOpen.value = ''
}
const genLabel = computed(() => (hasAsset.value ? translate('freeformGenNode.redraw') : isVideo.value ? translate('freeformGenNode.generateVideo') : translate('freeformGenNode.generateImage')))
const failMsg = computed(() =>
  node.value?.status === 'failed' ? node.value.error || translate('freeformGenNode.failed') : ''
)

const pageImageIds = computed(() => {
  const ids: ID[] = []
  const p = project.current
  if (!p) return ids
  for (const n of p.canvas?.nodes ?? []) {
    if (n.type === 'imageGen' && n.data.outputAssetId) ids.push(n.data.outputAssetId)
    for (const id of resolvedCanvasReferenceAssetIds(p, n)) ids.push(id)
  }
  return [...new Set(ids)]
})

const refUrls = ref<Record<string, string>>({})

async function loadMedia() {
  const id = outputId.value
  const seq = ++mediaSeq
  frameRatio.value = ''
  if (!id) {
    mediaUrl.value = ''
    posterUrl.value = ''
    return
  }
  const meta = assets.getMeta(id)
  if (meta && 'width' in meta) rememberFrame(meta.width, meta.height)
  const url = (await assets.getUrl(id)) || (await library.getUrl(id)) || ''
  if (seq !== mediaSeq) return
  mediaUrl.value = url
  if (isVideo.value && url) {
    const thumb = await assets.ensureThumb(id).catch(() => '')
    if (seq !== mediaSeq) return
    posterUrl.value = thumb || ''
  } else {
    posterUrl.value = ''
  }
}

watch(
  () => outputId.value,
  () => {
    loadMedia().catch(() => {})
  },
  { immediate: true }
)

watch(
  () => generating.value,
  (on, was) => {
    if (was && !on) loadMedia().catch(() => {})
  }
)

watch(
  () => refs.value.join(','),
  async () => {
    const next: Record<string, string> = {}
    for (const id of refs.value) {
      next[id] = (await assets.getUrl(id)) || (await library.getUrl(id)) || ''
    }
    refUrls.value = next
  },
  { immediate: true }
)

watch(
  () => props.selected,
  (on) => {
    panelOpen.value = Boolean(on)
    if (!on) {
      moreOpen.value = false
      durOpen.value = ''
    }
  },
  { immediate: true }
)

onMounted(() => {
  document.querySelectorAll('body > input[type="file"]').forEach((el) => el.remove())
})

onBeforeUnmount(() => {
  mediaSeq += 1
  mediaUrl.value = ''
  posterUrl.value = ''
})

function setRefs(ids: ID[]) {
  const max = videoModel.value === 'wan-prime' ? 10 : 9
  const inherited = new Set(boundRefs.value)
  const manual = [...new Set(ids)].filter((id) => !inherited.has(id))
  const next = manual.slice(0, Math.max(0, max - inherited.size))
  project.patchCanvasNode(props.id, {
    referenceAssetIds: next
  })
  updateNodeData(props.id, {
    ...props.data,
    referenceAssetIds: next,
    nodeType: type.value
  })
}

function previewRef(id: ID) {
  const url = refUrls.value[id]
  if (url) openLightbox(url, 'image')
}

function removeRef(id: ID, ev?: Event) {
  ev?.preventDefault()
  ev?.stopPropagation()
  project.removeCanvasNodeRef(props.id, id)
  const n = project.current?.canvas?.nodes.find((item) => item.id === props.id)
  updateNodeData(props.id, {
    ...props.data,
    referenceSourceNodeIds: n?.data.referenceSourceNodeIds ?? [],
    referenceAssetIds: n?.data.referenceAssetIds ?? [],
    nodeType: type.value
  })
  toast.success(translate('common.referenceRemoved'))
}

async function onPickerConfirm(ids: ID[]) {
  pickerOpen.value = false
  if (!ids.length) return
  try {
    if (pickerMode.value === 'output') {
      const kind = isVideo.value ? 'video' : 'image'
      const asset = await assets.adopt(ids[0], kind, { projectId: project.current?.id })
      project.assignCanvasNodeAsset(props.id, asset.id)
      updateNodeData(props.id, {
        ...props.data,
        outputAssetId: asset.id,
        nodeType: type.value
      })
      await loadMedia()
      toast.success(isVideo.value ? translate('freeformGenNode.appliedVideo') : translate('common.imageSelected'))
      return
    }
    const resolved: ID[] = []
    for (const id of ids) {
      try {
        const copied = await assets.adopt(id, 'image', { projectId: project.current?.id })
        resolved.push(copied.id)
      } catch {
        resolved.push(id)
      }
    }
    setRefs([...refs.value, ...resolved])
  } catch (e: any) {
    toast.error(e?.message || translate('common.useFailed'))
  }
}

function openRefPicker() {
  pickerMode.value = 'ref'
  pickerOpen.value = true
}

function openOutputPicker() {
  pickerMode.value = 'output'
  pickerOpen.value = true
}

function onEmptyClick() {
  if (generating.value) return
  if (props.selected && panelOpen.value) openOutputPicker()
}

function uploadRefs() {
  void pickAndAddRefs()
}

async function pickAndAddRefs() {
  let files: File[]
  try {
    files = await pickLocalFiles({ kind: 'image', multiple: true })
  } catch (err: any) {
    toast.error(err?.message || translate('common.referenceReadFailed'))
    return
  }
  const added: ID[] = []
  for (const file of files) {
    if (!file.type.startsWith('image/')) continue
    const asset = await assets.add(file, 'image', 'uploaded', {
      filename: file.name,
      projectId: project.current?.id
    })
    added.push(asset.id)
  }
  if (added.length) setRefs([...refs.value, ...added])
}

function togglePlay() {
  previewFull()
}

function previewFull() {
  if (!mediaUrl.value) return
  selectCanvasNode(props.id)
  openLightbox(mediaUrl.value, isVideo.value ? 'video' : 'image', title.value)
}

async function generate() {
  if (generating.value) return
  if (drawThingsProblem.value) {
    toast.warn(drawThingsProblem.value)
    return
  }
  if (!ltxResume.value && !prompt.value.trim()) {
    toast.warn(translate('common.enterPromptFirst'))
    return
  }
  if (isVideo.value && !isCapture.value && !ltxResume.value) {
    if (isH3Fl2va.value) {
      if (!firstFrameId.value && !refs.value[0]) {
        toast.warn(translate('freeformGenNode.requireFirstFrame'))
        return
      }
      if (lastFrameRequired.value && !lastFrameId.value && !refs.value[1]) {
        toast.warn(translate('freeformGenNode.requireLastFrame'))
        return
      }
    } else if (!refs.value.length && !(ltxProfile.value && node.value?.data.firstFrameAssetId)) {
      toast.warn(translate('freeformGenNode.requireReference'))
      return
    }
  }
  moreOpen.value = false
  durOpen.value = ''
  busyLabel.value = isVideo.value ? translate('freeformGenNode.generatingVideo') : translate('freeformGenNode.generatingImage')
  try {
    await runCanvasNode(props.id, (_id, msg) => {
      busyLabel.value = msg
    })
    if (outputId.value) {
      const n = project.current?.canvas?.nodes.find((item) => item.id === props.id)
      updateNodeData(props.id, {
        ...(n?.data ?? props.data),
        outputAssetId: outputId.value,
        nodeType: type.value
      })
    }
    await loadMedia()
    if (isVideo.value && !outputId.value) {
      toast.error(translate('freeformGenNode.videoNotSaved'), 10000)
    } else {
      toast.success(isVideo.value ? translate('common.videoGenerated') : translate('common.imageGenerated'))
    }
  } catch (e: unknown) {
    if (shouldToastAiError(e)) toast.error(friendlyAiError(e) || translate('common.generateFailed'), 10000)
    else if (node.value?.status === 'idle' && node.value.error) {
      toast.info(node.value.error)
    }
  } finally {
    busyLabel.value = ''
  }
}

async function publish() {
  if (!outputId.value) return
  moreOpen.value = false
  try {
    await library.publishFrom(outputId.value, {
      filename: title.value,
      prompt: prompt.value
    })
    toast.success(translate('common.addedToPublicAssets'))
  } catch (e: any) {
    toast.error(e?.message || translate('common.libraryAddFailed'))
  }
}

async function downloadAsset() {
  if (!outputId.value) return
  const blob = await assets.getBlob(outputId.value)
  if (!blob) {
    toast.error(translate('common.assetReadFailed'))
    return
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${title.value}.${isVideo.value ? 'mp4' : 'png'}`
  a.click()
  URL.revokeObjectURL(url)
}

function copyPrompt() {
  const t = prompt.value.trim()
  if (!t) {
    toast.warn(translate('common.noPrompt'))
    return
  }
  navigator.clipboard.writeText(t).then(
    () => toast.success(translate('common.promptCopied')),
    () => toast.error(translate('common.copyFailed'))
  )
  moreOpen.value = false
}

async function optimizePrompt(ev?: Event) {
  ev?.stopPropagation()
  if (!isH3Video.value || optimizingPrompt.value || generating.value) return
  if (!prompt.value.trim()) {
    toast.warn(translate('common.enterPromptFirst'))
    return
  }
  optimizingPrompt.value = true
  try {
    await optimizeFreeformVideoPrompt(props.id)
    toast.success(translate('common.optimized'))
  } catch (e: unknown) {
    toast.error(friendlyAiError(e) || translate('common.optimizationFailed'))
  } finally {
    optimizingPrompt.value = false
  }
}

function duplicateSelf() {
  moreOpen.value = false
  durOpen.value = ''
  const nid = project.duplicateCanvasNode(props.id)
  if (!nid) {
    toast.warn(translate('common.copyFailed'))
    return
  }
  toast.success(translate('common.duplicateNode'))
  selectCanvasNode(nid)
}

async function removeSelf() {
  moreOpen.value = false
  if (!await confirmAction(translate('common.confirmDeleteNode'))) return
  project.removeCanvasNode(props.id)
}
</script>

<template>
  <div class="fnode" :class="[`kind-${type}`, { on: selected && panelOpen, empty: !hasAsset, busy: generating }]">
    <NodeLinkPlus :node-id="props.id" />
    <Handle id="in" type="target" :position="Position.Left" class="hndl" />

    <transition name="float-up">
      <div v-if="selected && panelOpen" class="toolbar-wrap nodrag nowheel" @mousedown.stop @click.stop>
        <div ref="toolbar" class="toolbar">
          <button type="button" :disabled="generating || optimizingPrompt || !!drawThingsProblem" :title="drawThingsProblem || undefined" @click="generate">
            <span>↺</span>{{ genLabel }}
          </button>
          <button
            v-if="isH3Video"
            type="button"
            :disabled="generating || optimizingPrompt"
            :title="$t('common.optimizeCurrent')"
            @click="optimizePrompt"
          >
            <span>✦</span>{{ optimizingPrompt ? $t('common.optimizing') : $t('common.optimizePrompt') }}
          </button>
          <button type="button" :disabled="generating" :title="$t('freeformGenNode.reuseAsset')" @click="openOutputPicker">
            <span>▣</span>{{ $t('common.useSelection') }}
          </button>
          <button type="button" @click="duplicateSelf">
            <span>❐</span>{{ $t('common.copy') }}
          </button>
          <div v-if="isVideo" class="dur-edit">
            <button type="button" class="dur-btn" @click="durOpen = durOpen === 'bar' ? '' : 'bar'">
              {{ duration }} {{ $t('common.seconds') }}
            </button>
            <div v-if="durOpen === 'bar'" class="dur-menu">
              <button
                v-for="n in durationOptions"
                :key="'bar-' + n"
                type="button"
                :class="{ on: n === duration }"
                @mousedown.prevent.stop
                @click.stop="pickDuration(n)"
              >
                {{ n }} {{ $t('common.seconds') }}
              </button>
            </div>
          </div>
          <button v-if="hasAsset" type="button" @click="downloadAsset">
            <span>⬇</span>{{ $t('common.download') }}
          </button>
          <button type="button" class="icon" :title="$t('common.more')" @click="moreOpen = !moreOpen"><CanvasToolbarIcon name="more" :size="17" /></button>
          <button v-if="hasAsset" type="button" class="icon" :title="$t('common.fullImage')" @click="previewFull"><CanvasToolbarIcon name="expand" :size="17" /></button>
          <div v-if="moreOpen" class="more">
            <button type="button" @click="copyPrompt">{{ $t('common.copyPrompt') }}</button>
            <button type="button" @click="duplicateSelf">{{ $t('common.copyNode') }}</button>
            <button v-if="!isVideo && hasAsset" type="button" @click="publish">{{ $t('common.addToPublicLibrary') }}</button>
            <button type="button" @click="removeSelf">{{ $t('common.deleteNode') }}</button>
          </div>
        </div>
      </div>
    </transition>

    <div class="media" :class="{ 'natural-image': !isVideo && mediaUrl }" :style="{ aspectRatio: mediaBoxRatio }">
      <template v-if="isVideo && mediaUrl">
        <img
          v-if="posterUrl"
          class="nowheel frame"
          :draggable="false"
          @dragstart.prevent
          :src="posterUrl"
          alt=""
          @load="onFrameLoad"
        />
        <div v-else class="ready">{{ $t($i18n.locale === 'ko' ? 'common.videoGeneratedHint' : 'common.videoGenerated') }}</div>
        <button
          class="play-btn nodrag"
          type="button"
          :title="$t('common.play')"
          @click.stop="previewFull"
          @mousedown.stop
        >
          ▶
        </button>
      </template>
      <img
        v-else-if="mediaUrl"
        class="nowheel"
        :draggable="false"
        @dragstart.prevent
        :src="mediaUrl"
        alt=""
      />
      <div
        v-else
        class="ph pick"
        :title="isVideo ? $t('common.useExistingVideo') : $t('common.useExistingImage')"
        @click="onEmptyClick"
      >
        {{ isVideo ? '▶' : '＋' }}
      </div>
      <span v-if="isVideo && duration" class="dur-tag">{{ duration }}s</span>
      <button v-if="canStopDrawThingsNodeWait(props.id)" type="button" class="ltx-stop nodrag" @click.stop="stopDrawThingsNodeWait(props.id)">{{ $t('drawThings.stopWaiting') }}</button>
      <button v-if="isVideo && (ltxProfile || ltxResume) && generating" type="button" class="ltx-stop nodrag" @click.stop="stopLtxNodeWait(props.id)">{{ $t(isLtxDesktop(ltxProfile) ? 'ltxDesktop.cancel' : 'ltx.stop') }}</button>
      <button v-else-if="isVideo && ltxResume" type="button" class="ltx-stop nodrag" @click.stop="generate">{{ $t('ltx.resume') }}</button>
      <NodeBusyOverlay v-if="generating" :label="busyLabel || (isVideo ? $t('freeformGenNode.generatingVideo') : $t('freeformGenNode.generatingImage'))" />
      <div v-if="failMsg && !generating" class="fail" :title="failMsg">{{ failMsg }}</div>
    </div>

    <div class="name">
      <span v-if="videoKindLabel" class="kind">{{ videoKindLabel }}</span>
      <span class="title">{{ title }}</span>
    </div>

    <transition name="float-down">
      <div
        v-if="selected && panelOpen"
        class="prompt nodrag nowheel"
        @pointerdown.stop
        @mousedown.stop
        @click.stop
      >
        <H3GenModeSelect v-if="isH3Video" v-model="h3GenMode" />
        <FramePairSlots
          v-if="isH3Fl2va || (ltxProfile && !isCapture)"
          v-model:first-id="firstFrameId"
          v-model:last-id="lastFrameId"
          :last-required="lastFrameRequired"
        />
        <div v-else class="refs">
          <span v-if="!isVideo" class="reference-caption">{{
            referenceCapability?.max
              ? $t(referenceCapability.min ? 'drawThings.referenceRequiredCount' : 'drawThings.referenceOptionalCount', { count: referenceCapability.max })
              : $t('common.referenceImageOptional')
          }}</span>
          <div v-for="id in refs" :key="id" class="thumb nodrag nopan nowheel">
            <button type="button" class="thumb-preview nodrag" :title="$t('common.fullImage')" @pointerdown.stop @click.stop="previewRef(id)">
              <img v-if="refUrls[id]" :src="refUrls[id]" alt="" />
            </button>
            <button
              type="button"
              class="thumb-del nodrag nopan nowheel"
              :title="$t('common.removeReference')"
              @pointerdown.stop.prevent="removeRef(id, $event)"
            >
              ×
            </button>
          </div>
          <button type="button" class="add nodrag" :title="$t('common.uploadReference')" @click="uploadRefs">＋</button>
          <button type="button" class="add nodrag" :title="$t('freeformGenNode.referenceSource')" @click="openRefPicker">{{ $t('common.assetPickerShort') }}</button>
          <DrawThingsReferenceHint v-if="drawThingsImage && !isCapture" :count="refs.length" />
        </div>
        <div v-if="isH3Video" class="prompt-tools">
          <button
            type="button"
            class="opt"
            :disabled="generating || optimizingPrompt"
            @click="optimizePrompt"
          >
            {{ optimizingPrompt ? $t('common.optimizing') : $t('common.optimizePrompt') }}
          </button>
        </div>
        <textarea
          v-model="prompt"
          rows="6"
          :placeholder="
            isVideo
              ? videoModel === 'wan-prime'
                ? $t('freeformGenNode.multiReferencePrompt')
                : $t('freeformGenNode.videoPlaceholder')
              : $t('freeformGenNode.imagePlaceholder')
          "
        />
        <SentMediaPrompts :prompts="node?.data.sentMediaPrompts" />
        <div class="prompt-foot">
          <ImageModelSelect v-if="!isVideo" />
          <VideoModelSelect
            v-else
            v-model="videoModel"
            :profile-id="node?.data.videoProfileId"
            @select-profile="(id) => applyShotVideoProfile(props.id, id)"
          />
          <AspectRatioSeg v-if="!isVideo" v-model="aspectRatio" compact />
          <ImageResolutionSeg
            v-if="!isVideo && !drawThingsImage && imageResolutionChoices.length"
            v-model="imageResolution"
            :choices="imageResolutionChoices"
          />
          <VideoSettingsPopover
            v-if="isVideo"
            :resolution="videoResolution"
            :resolutions="resolutionChoices"
            :aspect="aspectRatio"
            :duration="duration"
            :durations="durationOptions"
            :ltx-model="ltxProfile ? ltxProfile.workflowId || LTX_DEFAULT_MODEL : undefined"
            ltx-cinema
            :inherit-aspect="Boolean(node?.data.aspectRatio)"
            @reset:aspect="project.patchCanvasNode(props.id, { aspectRatio: undefined, aspectRatioOverride: undefined })"
            :ltx-desktop="isLtxDesktop(ltxProfile)"
            :show-audio="showVideoAudio"
            :audio="generateAudio"
            @update:resolution="videoResolution = $event"
            @update:aspect="aspectRatio = $event"
            @update:duration="duration = $event"
            @update:audio="generateAudio = $event"
          />
          <button class="go" type="button" :disabled="generating || optimizingPrompt || !!drawThingsProblem" :title="drawThingsProblem || genLabel" @click="generate">↑</button>
        </div>
      </div>
    </transition>

    <Handle id="out" type="source" :position="Position.Right" class="hndl" />

    <AssetPicker
      :open="pickerOpen"
      :kind="pickerMode === 'output' && isVideo ? 'video' : 'image'"
      :multiple="pickerMode === 'ref'"
      :title="
        pickerMode === 'output'
          ? isVideo
            ? $t('freeformGenNode.videoForNode')
            : $t('common.useImageForNode')
          : isVideo
            ? videoModel === 'wan-prime'
              ? $t('freeformGenNode.pickReferences')
              : $t('freeformGenNode.pickReferenceFromLibrary')
            : $t('common.selectReference')
      "
      :page-ids="pickerMode === 'ref' ? pageImageIds : undefined"
      :show-library="pickerMode === 'ref' || !isVideo"
      :default-tab="pickerMode === 'output' ? 'page' : undefined"
      :selected-ids="pickerMode === 'output' && outputId ? [outputId] : []"
      @close="pickerOpen = false"
      @confirm="onPickerConfirm"
    />
  </div>
</template>

<style scoped>
.reference-caption { flex-basis: 100%; font-size: 11px; color: var(--color-text-4); }
.ltx-stop { position: absolute; right: 8px; bottom: 8px; z-index: 10; }
.fnode {
  position: relative;
  width: 240px;
  background: color-mix(in srgb, var(--nb-bg-2) 62%, transparent);
  border: 1px solid var(--color-node-border);
  border-radius: 6px;
  overflow: visible;
  color: var(--color-text-1);
  box-shadow: var(--shadow-node);
}
.fnode.on {
  border-color: var(--color-text-1);
  box-shadow: 0 0 0 1px var(--color-text-1), var(--shadow-md);
  z-index: 4;
}
.fnode.busy {
  border-color: var(--color-accent);
  z-index: 5;
}
.toolbar-wrap {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 8px);
  transform: translateX(-50%);
  z-index: 6;
  transform-origin: 50% 100%;
}
.toolbar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: 10px;
  background: #2a2a32;
  color: var(--color-text-1);
  border: 1px solid var(--color-border);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
  white-space: nowrap;
}
.toolbar > button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin: 0;
  padding: 6px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--color-text-1);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.toolbar > button span {
  font-size: 11px;
  opacity: 0.7;
}
.toolbar > button:hover:not(:disabled) {
  background: var(--color-fill-hover);
}
.toolbar > button:disabled {
  opacity: 0.35;
  cursor: default;
}
.toolbar > button.icon {
  width: 30px;
  justify-content: center;
  padding: 6px 0;
}
.more {
  position: absolute;
  top: calc(100% + 4px);
  right: 4px;
  min-width: 148px;
  padding: 4px;
  border-radius: 8px;
  background: var(--color-bg-2);
  border: 1px solid var(--color-border);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45);
}
.more button {
  display: block;
  width: 100%;
  margin: 0;
  padding: 7px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  font-size: 12px;
  color: var(--color-text-1);
  cursor: pointer;
}
.more button:hover {
  background: var(--color-fill-hover);
}
.media {
  position: relative;
  width: 100%;
  background: var(--color-node-well);
  overflow: hidden;
  border-radius: inherit;
}
.media img,
.media video,
.media .frame {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.media .frame {
  object-fit: cover;
}
.media.natural-image > img { height: auto; }
.media img { user-select: none; -webkit-user-drag: none; cursor: grab; }
.media img:active { cursor: grabbing; }
.ready {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-3);
  font-size: 12px;
  font-weight: 650;
}
.fail {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 7;
  padding: 6px 8px;
  background: rgba(180, 40, 40, 0.92);
  color: #fff;
  font-size: 11px;
  line-height: 1.35;
  font-weight: 650;
  max-height: 46%;
  overflow: auto;
}
.play-btn {
  position: absolute;
  left: 50%;
  top: 50%;
  z-index: 2;
  width: 44px;
  height: 44px;
  margin: 0;
  padding: 0 0 2px 3px;
  border: none;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}
.play-btn:hover {
  background: var(--color-accent);
}
.ph {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-4);
  font-size: 18px;
}
.ph.pick {
  cursor: pointer;
}
.dur-tag {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 10px;
}
.name {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 10px;
}
.kind {
  font-size: 10px;
  font-weight: 700;
  color: var(--color-text-4);
  letter-spacing: 0.04em;
}
.title {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 650;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.prompt {
  position: absolute;
  left: 50%;
  top: calc(100% + 8px);
  z-index: 5;
  width: 520px;
  transform: translateX(-50%);
  transform-origin: 50% 0;
  overflow: visible;
  background: var(--color-bg-1);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  padding: 10px 12px;
  box-shadow: 0 16px 36px rgba(0, 0, 0, 0.4);
}
.refs {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 8px;
  margin: 0 0 8px;
  padding-top: 2px;
  overflow: visible;
}
.thumb {
  position: relative;
  width: 48px;
  height: 48px;
  flex-shrink: 0;
  z-index: 2;
  overflow: visible;
  pointer-events: auto;
}
.thumb-preview,
.add {
  width: 48px;
  height: 48px;
  margin: 0;
  padding: 0;
  border-radius: 8px;
  border: 1px solid var(--color-border);
  overflow: hidden;
  background: var(--color-bg-2);
  color: var(--color-text-3);
  cursor: pointer;
  pointer-events: auto;
}
.add {
  width: 36px;
  height: 36px;
  font-size: 16px;
  align-self: flex-start;
}
.thumb-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  pointer-events: none;
}
.thumb-del {
  position: absolute;
  top: -6px;
  right: -6px;
  z-index: 8;
  box-sizing: border-box;
  width: 20px;
  height: 20px;
  margin: 0;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1.5px solid #fff;
  border-radius: 50%;
  background: #e5484d;
  color: #fff !important;
  font-size: 14px;
  font-weight: 800;
  line-height: 1;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.55);
  cursor: pointer;
  pointer-events: auto;
}
.thumb-del:hover {
  background: #c63c41;
}
.prompt textarea {
  width: 100%;
  min-height: 240px;
  resize: vertical;
  border: none;
  outline: none;
  background: transparent;
  color: var(--color-text-1);
  font-size: 13px;
  line-height: 1.55;
  font-family: inherit;
}
.capture-panel > strong { font-size: 13px; color: var(--color-text-1); }
.capture-panel > p { margin: 8px 0; font-size: 11px; line-height: 1.6; color: var(--color-text-3); }
.capture-panel .prompt-foot button { border: 1px solid var(--color-border); border-radius: 7px; padding: 6px 10px; background: var(--color-bg-2); color: var(--color-text-1); font-size: 12px; cursor: pointer; }
.capture-panel .prompt-foot button:disabled { opacity: .5; cursor: default; }
.prompt-tools {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 4px;
}
.opt {
  margin: 0;
  padding: 0;
  border: none;
  background: none;
  color: var(--color-accent);
  font-size: 11px;
  font-weight: 650;
  cursor: pointer;
}
.opt:disabled {
  opacity: 0.4;
  cursor: default;
}
.prompt-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.prompt-foot > :deep(.psel) {
  flex: 1 1 min(100%, 180px);
}
.prompt-foot > .go {
  margin-left: auto;
}
.dur-edit {
  position: relative;
  flex: 0 0 auto;
}
.dur-btn {
  display: block;
  height: 28px;
  min-width: 76px;
  margin: 0;
  padding: 0 26px 0 10px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background-color: var(--color-bg-2);
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'><path d='M1.4 2.2L6 6.2l4.6-4' fill='none' stroke='%2394a3b8' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/></svg>");
  background-repeat: no-repeat;
  background-position: right 8px center;
  background-size: 10px;
  color: var(--color-text-1);
  font-size: 12px;
  font-weight: 650;
  cursor: pointer;
  outline: none;
  transition: border-color 0.15s, background-color 0.15s;
}
.dur-btn:hover {
  border-color: var(--color-text-4, #64748b);
  background-color: var(--color-bg-3);
}
.dur-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 4px);
  z-index: 8;
  min-width: 88px;
  max-height: 220px;
  overflow: auto;
  padding: 4px;
  border-radius: 8px;
  background: var(--color-bg-2);
  border: 1px solid var(--color-border);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45);
}
.dur-menu button {
  display: block;
  width: 100%;
  margin: 0;
  padding: 6px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  font-size: 12px;
  font-weight: 650;
  color: var(--color-text-1);
  cursor: pointer;
}
.dur-menu button:hover,
.dur-menu button.on {
  background: var(--color-fill-hover);
}
.dur-menu-down {
  bottom: auto;
  top: calc(100% + 4px);
}
.go {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  margin-left: auto;
  border: none;
  border-radius: 50%;
  background: #ececef;
  color: #111;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
}
.go:disabled {
  opacity: 0.4;
}
.hndl {
  width: 8px;
  height: 8px;
  background: var(--color-accent);
  border: 1px solid #fff;
}
.float-up-enter-active,
.float-up-leave-active,
.float-down-enter-active,
.float-down-leave-active {
  transition: opacity 0.2s ease, transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}
.float-up-enter-from,
.float-up-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(6px);
}
.float-down-enter-from,
.float-down-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(-6px);
}
</style>
