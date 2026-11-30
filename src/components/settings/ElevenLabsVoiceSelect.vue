<script setup lang="ts">
import { t as translate } from '@/i18n'
import { confirmAction } from '@/utils/confirmAction'
import { dialogueLanguage } from '@/utils/dialogueLanguage'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useProjectStore, useSettingsStore } from '@/stores'
import { elevenLabsRequest } from '@/services/ai/elevenLabsDesktop'
import { recommendElevenLabsVoice, type ElevenLabsVoice } from '@/services/ai/elevenLabsTts'

const props = defineProps<{
  modelValue: string
  name?: string
  subjectId?: string
  description?: string
  usedVoiceIds?: string[]
}>()
const emit = defineEmits<{ 'update:modelValue': [id: string] }>()
const settings = useSettingsStore()
const project = useProjectStore()
const language = computed(() => dialogueLanguage(project.current?.settings.dialogueLanguage))
const key = computed(() => settings.config.tts.encryptedElevenLabsKey)
const expanded = ref(false)
const search = ref('')
const source = ref<'account' | 'library'>('account')
const results = ref<ElevenLabsVoice[]>([])
const next = ref<string>()
const busy = ref(false)
const adding = ref(false)
const error = ref('')
let controller: AbortController | undefined

const recommendationPreview = ref<string>()
const recommended = computed(() => {
  const taken = new Set(props.usedVoiceIds)
  for (const subject of project.current?.subjects ?? []) {
    if (subject.id === props.subjectId) break
    if (subject.kind !== 'person' || subject.elevenLabsVoiceId) continue
    const candidate = recommendElevenLabsVoice(
      [subject.voicePrompt, subject.description, subject.role].filter(Boolean).join(' '), results.value, taken, language.value
    )
    if (candidate) taken.add(candidate.id)
  }
  return recommendElevenLabsVoice(props.description, results.value, taken, language.value)
})
const options = computed(() => {
  const items = new Map(results.value.map((voice) => [voice.id, voice]))
  if (props.modelValue && !items.has(props.modelValue)) {
    items.set(props.modelValue, { id: props.modelValue, name: props.modelValue })
  }
  return [...items.values()]
})

async function load(cursor?: string) {
  controller?.abort()
  const request = new AbortController()
  controller = request
  busy.value = true
  error.value = ''
  recommendationPreview.value = undefined
  if (!cursor) {
    results.value = []
    next.value = undefined
  }
  try {
    const reply = await elevenLabsRequest(key.value, {
      kind: 'voices', source: source.value, search: search.value.trim(), cursor, language: language.value
    }, request.signal)
    results.value = cursor ? [...results.value, ...reply.voices] : reply.voices
    next.value = reply.next
  } catch (cause) {
    if (!request.signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (controller === request) busy.value = false
  }
}

async function selectVoice(id: string) {
  const voice = options.value.find((voice) => voice.id === id)
  if (!voice?.publicUserId || id === props.modelValue) {
    emit('update:modelValue', id)
    return
  }
  if (!await confirmAction(translate('productionChanges.confirmSharedVoice', { voice: voice.name }))) return
  adding.value = true
  error.value = ''
  try {
    const reply = await elevenLabsRequest(key.value, {
      kind: 'addVoice', voice: voice.id, publicUserId: voice.publicUserId, name: voice.name
    })
    emit('update:modelValue', reply.voice)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    adding.value = false
  }
}

function onSelect(event: Event) {
  const select = event.target as HTMLSelectElement
  const id = select.value
  select.value = props.modelValue
  void selectVoice(id)
}

function toggle() {
  expanded.value = !expanded.value
  if (expanded.value && key.value) void load()
  else controller?.abort()
}
watch([key, source, language], () => {
  if (expanded.value) void load()
})
onBeforeUnmount(() => controller?.abort())
</script>

<template>
  <div class="eleven-voice nodrag nowheel">
    <label>
      {{ $t(name !== undefined ? 'productionChanges.elevenLabsVoice' : 'common.voice') }}
      <select :value="modelValue" :disabled="adding" @change="onSelect">
        <option value="">
          {{ $t('openAiTts.automaticVoice') }}
        </option>
        <option v-for="voice in options" :key="voice.id" :value="voice.id">{{ voice.name }}</option>
      </select>
    </label>
    <button type="button" @click="toggle">{{ $t(expanded ? 'common.hide' : 'elevenLabs.browse') }}</button>
    <template v-if="expanded">
      <p v-if="!key">{{ $t('elevenLabs.missingKey') }}</p>
      <template v-else>
        <select v-model="source" :disabled="adding" :aria-label="$t('elevenLabs.source')">
          <option value="library">{{ $t('productionChanges.voiceLibrary', { language: $t(`dialogueLanguage.${language}`) }) }}</option>
          <option value="account">{{ $t('elevenLabs.account') }}</option>
        </select>
        <p v-if="source === 'library'">{{ $t('elevenLabs.sharedVoiceHint') }}</p>
        <form class="search" @submit.prevent="load()">
          <input v-model="search" :aria-label="$t('elevenLabs.search')" :placeholder="$t('elevenLabs.searchPlaceholder')" />
          <button type="submit" :disabled="busy">{{ $t('elevenLabs.search') }}</button>
        </form>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-else-if="busy" role="status">{{ $t('elevenLabs.loading') }}</p>
        <p v-else-if="!results.length">{{ $t('elevenLabs.empty') }}</p>
        <button
          v-if="name !== undefined && recommended && recommended.id !== modelValue"
          type="button"
          :disabled="adding"
          @click="recommendationPreview = recommended.id"
        >{{ $t('elevenLabs.useRecommendation', { voice: recommended.name }) }}</button>
        <button v-if="recommended && recommendationPreview === recommended.id" type="button" :disabled="adding"
          @click="selectVoice(recommended.id)">
          {{ $t('productionChanges.confirmRecommendation', { voice: recommended.name }) }}
        </button>
        <button v-if="next" type="button" :disabled="busy" @click="load(next)">{{ $t('elevenLabs.more') }}</button>
      </template>
    </template>
  </div>
</template>

<style scoped>
.eleven-voice, label { display: grid; gap: 6px; }
.search { display: flex; gap: 6px; }
input, select { min-width: 0; width: 100%; }
input, select, button {
  color: var(--color-text-1);
  background: var(--color-bg-2);
  border: 1px solid var(--color-border);
  border-radius: 4px;
  padding: 6px;
  font: inherit;
}
button { cursor: pointer; }
p { margin: 0; overflow-wrap: anywhere; }
</style>
