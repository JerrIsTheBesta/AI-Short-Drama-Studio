<script setup lang="ts">
import { isLtxProfile } from '@/services/ai/ltxOptions'
import { isElevenLabsTts } from '@/services/ai/elevenLabsTts'
import { t as translate } from '@/i18n'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Handle, Position, useVueFlow } from '@vue-flow/core'
import { useAssetsStore, useProjectStore, useSettingsStore, useToastStore } from '@/stores'
import { runCanvasNode } from '@/services/canvas/runner'
import { isNodeRunning } from '@/services/canvas/jobs'
import { needsPlayReview } from '@/services/canvas/playGate'
import { inspectCanvasNode } from '@/services/canvas/canvasBridge'
import NodeBusyOverlay from '@/components/canvas/NodeBusyOverlay.vue'
import NodeLinkPlus from '@/components/canvas/NodeLinkPlus.vue'
import TtsModelSelect from '@/components/settings/TtsModelSelect.vue'
import { isVideoVoiceMode, effectiveShotAudioMode, needsExternalTts, shotLipSyncDuration } from '@/utils/shot'
import { normalizeVideoGenModel } from '@/types/canvas'
import type { ShotAudioMode } from '@/types'

const props = defineProps<{
  id: string
  selected?: boolean
  data: {
    shotId?: string
    label?: string
  }
}>()

const AUDIO_MODES: { id: ShotAudioMode; label: string }[] = [
  { id: 'h3-dialogue', get label() { return translate('audioNode.h3Dialogue') } },
  { id: 'h3-voiceover', get label() { return translate('audioNode.h3Offscreen') } },
  { id: 'ltx-lip-sync', get label() { return translate('lipSync.mode') } },
  { id: 'tts', get label() { return translate('common.postTts') } },
  { id: 'none', get label() { return translate('common.noNarration') } }
]

const project = useProjectStore()
const assets = useAssetsStore()
const toast = useToastStore()
const settings = useSettingsStore()
const { findNode, removeSelectedNodes } = useVueFlow()

const panelOpen = ref(false)
const elevenLabsRequest = ref<AbortController>()
const playing = ref(false)
const audioEl = ref<HTMLAudioElement | null>(null)
const mediaUrl = ref('')

const shot = computed(() =>
  props.data.shotId ? project.current?.shots.find((s) => s.id === props.data.shotId) : undefined
)
const ltxVoice = computed(() => {
  const video = project.current?.canvas?.nodes.find((node) => node.type === 'shotVideo' && node.data.shotId === shot.value?.id)
  const profileId = video?.data.videoProfileId || shot.value?.videoProfileId
  const profile = profileId ? settings.config.videos.find((item) => item.id === profileId) : settings.config.video
  return normalizeVideoGenModel(video?.data.videoModel ?? settings.config.defaultVideoModel) === 'h3' && isLtxProfile(profile)
})

function modeLabel(mode: ShotAudioMode) {
  if (ltxVoice.value && mode === 'h3-dialogue') return translate('productionChanges.ltxDialogue')
  if (ltxVoice.value && mode === 'h3-voiceover') return translate('productionChanges.ltxVoiceover')
  return AUDIO_MODES.find((item) => item.id === mode)?.label
}
const nodeMeta = computed(() => project.current?.canvas?.nodes.find((n) => n.id === props.id))
const status = computed(() => nodeMeta.value?.status ?? 'idle')
const generating = computed(() => isNodeRunning(props.id))
const mode = computed(() => (shot.value ? effectiveShotAudioMode(shot.value) : 'none'))
const supportsVideoVoice = computed(() => !shot.value || project.shotSupportsVideoVoice(shot.value))
const canTts = computed(() => Boolean(shot.value && needsExternalTts(shot.value, project.current)))
const gateBlocked = computed(() => needsPlayReview(project.current))
const title = computed(() =>
  shot.value ? `${shot.value.index + 1}. ${shot.value.title}` : props.data.label || translate('audioNode.narration')
)
const previewLine = computed(() => {
  const t = shot.value?.voiceover?.trim()
  if (t) return t
  if (mode.value === 'none') return translate('audioNode.noNarration')
  if (mode.value === 'tts') return translate('audioNode.emptyNarration')
  return translate('audioNode.audioFromVideo')
})

watch(
  () => props.selected,
  (on) => {
    panelOpen.value = Boolean(on)
    if (on && shot.value) void project.checkShotLipSync(shot.value)
  },
  { immediate: true }
)

watch(
  () => shot.value?.audioAssetId,
  async (id) => {
    playing.value = false
    if (!id) {
      mediaUrl.value = ''
      return
    }
    mediaUrl.value = (await assets.getUrl(id)) || ''
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  elevenLabsRequest.value?.abort()
  audioEl.value?.pause()
})

function setMode(next: ShotAudioMode) {
  if (!shot.value) return
  project.setShotAudioMode(shot.value.id, next)
}

function setVoiceover(v: string) {
  if (!shot.value) return
  project.updateShot(shot.value.id, { voiceover: v })
}

async function togglePlay(ev?: Event) {
  ev?.stopPropagation()
  const el = audioEl.value
  if (!el || !mediaUrl.value) return
  if (el.paused) {
    await el.play().catch(() => {})
    playing.value = true
  } else {
    el.pause()
    playing.value = false
  }
}

async function generateThis(ev?: Event) {
  ev?.stopPropagation()
  if (generating.value || gateBlocked.value) return
  if (!canTts.value) {
    toast.info(translate('audioNode.h3Hint'))
    return
  }
  panelOpen.value = false
  const n = findNode(props.id)
  if (n) removeSelectedNodes([n])
  if (isElevenLabsTts(settings.config.tts)) elevenLabsRequest.value = new AbortController()
  try {
    await runCanvasNode(props.id, undefined, elevenLabsRequest.value?.signal)
  } catch {
    /* 노드에서 오류를 표시한다. */
  } finally {
    elevenLabsRequest.value = undefined
  }
}

function openDetail() {
  inspectCanvasNode(props.id)
}
</script>

<template>
  <div class="anode" :class="[`st-${status}`, { on: selected && panelOpen, busy: generating }]">
    <NodeLinkPlus :node-id="id" />
    <Handle id="in" type="target" :position="Position.Left" class="hndl" />

    <div class="anode-top">
      <span class="kind">{{ $t('common.narration') }}</span>
      <span class="name" :title="title">{{ title }}</span>
      <span class="mode">{{ modeLabel(mode) }}</span>
    </div>

    <p class="line">{{ previewLine }}</p>

    <div class="anode-foot">
      <audio
        v-if="mediaUrl"
        ref="audioEl"
        class="nodrag nowheel"
        :src="mediaUrl"
        preload="auto"
        @play="playing = true"
        @pause="playing = false"
        @ended="playing = false"
      />
      <button
        v-if="mediaUrl"
        class="play nodrag"
        type="button"
        @click.stop="togglePlay"
        @mousedown.stop
      >
        {{ playing ? '❚❚' : '▶' }}
      </button>
      <span v-else-if="mode === 'ltx-lip-sync'" class="hint">{{ $t(shotLipSyncDuration(shot) !== undefined ? 'lipSync.embedded' : 'lipSync.pending') }}</span>
      <span v-else class="hint">{{ canTts ? $t('audioNode.pendingTts') : mode === 'none' ? $t('common.noNarration') : $t('audioNode.embedded') }}</span>
    </div>
    <NodeBusyOverlay v-if="generating" :label="$t('audioNode.composing')" />
    <button v-if="elevenLabsRequest" type="button" class="cancel-tts nodrag" @click.stop="elevenLabsRequest.abort()">
      {{ $t('common.cancel') }}
    </button>

    <transition name="float-down">
      <div v-if="selected && panelOpen" class="panel nodrag nowheel" @mousedown.stop @click.stop>
        <div class="modes">
          <button
            v-for="m in AUDIO_MODES"
            :key="m.id"
            type="button"
            :class="{ on: mode === m.id }"
            :disabled="(!supportsVideoVoice && isVideoVoiceMode(m.id)) || (m.id === 'ltx-lip-sync' && (!shot || !project.shotSupportsLipSync(shot)))"
            @click="setMode(m.id)"
          >
            {{ modeLabel(m.id) }}
          </button>
        </div>
        <p v-if="!supportsVideoVoice" class="hint">{{ $t('common.videoVoiceUnsupported') }}</p>
        <textarea
          rows="4"
          :value="shot?.voiceover || ''"
          :placeholder="$t('audioNode.dialogue')"
          @input="setVoiceover(($event.target as HTMLTextAreaElement).value)"
        />
        <details v-if="shot?.originalVoiceover">
          <summary>{{ $t('productionChanges.originalDialogue') }}</summary>
          <pre>{{ shot.originalVoiceover }}</pre>
        </details>
        <p v-if="mode === 'tts' && shotLipSyncDuration(shot) !== undefined" class="hint">{{ $t('lipSync.postTtsReplacement') }}</p>
        <div class="panel-foot">
          <TtsModelSelect v-if="canTts" />
          <span v-else>{{ ltxVoice && isVideoVoiceMode(mode) ? modeLabel(mode) : $t('audioNode.h3VideoVoice') }}</span>
          <button type="button" class="ghost" @click="openDetail">{{ $t('audioNode.details') }}</button>
          <button
            v-if="canTts"
            type="button"
            class="go"
            :disabled="generating || gateBlocked"
            @click="generateThis"
          >
            ↑
          </button>
        </div>
      </div>
    </transition>

    <Handle id="out" type="source" :position="Position.Right" class="hndl" />
  </div>
</template>

<style scoped>
.anode {
  position: relative;
  width: 240px;
  min-height: 128px;
  padding: 10px 12px 8px;
  background: color-mix(in srgb, var(--nb-bg-2) 62%, transparent);
  border: 1px solid var(--color-node-border);
  border-radius: 6px;
  color: var(--color-text-1);
  box-shadow: var(--shadow-node);
  overflow: visible;
}
.cancel-tts {
  position: absolute;
  bottom: 8px;
  right: 10px;
  z-index: 6;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-bg-2);
  color: var(--color-text-1);
  cursor: pointer;
}
.anode.on {
  border-color: var(--color-text-1);
  box-shadow: 0 0 0 1px var(--color-text-1), var(--shadow-md);
  z-index: 4;
}
.anode.st-running,
.anode.busy {
  border-color: var(--color-accent);
  box-shadow: 0 0 0 2px rgba(126, 180, 255, 0.28);
  animation: node-busy 1.35s ease-in-out infinite;
  z-index: 5;
}
@keyframes node-busy {
  0%,
  100% {
    box-shadow: 0 0 0 2px rgba(126, 180, 255, 0.22);
  }
  50% {
    box-shadow: 0 0 0 3px rgba(126, 180, 255, 0.4);
  }
}
.anode.st-failed {
  border-color: var(--color-error);
}
.anode-top {
  display: flex;
  align-items: center;
  gap: 6px;
}
.kind {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--color-text-4);
}
.name {
  min-width: 0;
  flex: 1;
  font-size: 12px;
  font-weight: 650;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mode {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--color-text-4);
}
.line {
  margin: 8px 0 0;
  min-height: 40px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--color-text-2);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.anode-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  min-height: 28px;
}
.play {
  width: 28px;
  height: 28px;
  margin: 0;
  padding: 0 0 1px 1px;
  border: none;
  border-radius: 50%;
  background: rgba(16, 185, 129, 0.9);
  color: #fff;
  font-size: 11px;
  cursor: pointer;
}
.hint {
  font-size: 11px;
  color: var(--color-text-4);
}
.panel {
  position: absolute;
  left: 50%;
  top: calc(100% + 8px);
  z-index: 5;
  width: 320px;
  transform: translateX(-50%);
  background: var(--color-bg-1);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  padding: 10px;
  box-shadow: var(--shadow-md);
}
.modes {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  margin-bottom: 8px;
}
.modes button {
  margin: 0;
  padding: 6px 0;
  border: none;
  border-radius: 7px;
  background: var(--color-fill);
  color: var(--color-text-1);
  font-size: 11px;
  cursor: pointer;
}
.modes button.on {
  background: #fff;
  color: #111;
  font-weight: 650;
}
.panel textarea {
  width: 100%;
  min-height: 72px;
  resize: vertical;
  border: none;
  outline: none;
  background: transparent;
  color: var(--color-text-1);
  font-size: 12px;
  line-height: 1.5;
  font-family: inherit;
}
.panel-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
.panel-foot span {
  flex: 1;
  font-size: 10px;
  color: var(--color-text-4);
}
.ghost {
  margin: 0;
  padding: 4px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-3);
  font-size: 11px;
  cursor: pointer;
}
.go {
  width: 28px;
  height: 28px;
  margin: 0;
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
  cursor: default;
}
.hndl {
  width: 8px;
  height: 8px;
  background: var(--color-accent);
  border: 1px solid #fff;
}
.float-down-enter-active,
.float-down-leave-active {
  transition: opacity 0.2s ease, transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}
.float-down-enter-from,
.float-down-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(-10px) scale(0.98);
}
</style>
