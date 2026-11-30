<script setup lang="ts">
import { t as translate } from '@/i18n'

/**
 * 리소스 라이브러리의 이미지와 영상을 선택한다.
 */
import { ref, computed, watch } from 'vue'
import { useAssetsStore, useLibraryStore, useProjectStore, LIBRARY_PUBLIC_ID } from '@/stores'
import type { Asset, AssetKind, ID } from '@/types'
import { assetContext } from '@/utils/assetLabel'
import GradientButton from '@/components/common/GradientButton.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import Tag from '@/components/common/Tag.vue'
import { openLightbox } from '@/composables/useLightbox'
import GalleryTemplates from '@/components/common/GalleryTemplates.vue'
import { galleryTemplates } from '@/utils/galleryTemplates'

const props = defineProps<{
  open: boolean
  kind?: AssetKind | 'all'
  multiple?: boolean
  allowUpload?: boolean
  title?: string
  selectedIds?: ID[]
  /** 현재 페이지에서 이미지→영상에 사용할 수 있는 이미지 ID. */
  pageIds?: ID[]
  showLibrary?: boolean
  /** 처음 표시할 탭. 지정하지 않으면 현재 페이지 이미지가 있을 때 해당 탭을, 없으면 에셋 라이브러리를 연다. */
  defaultTab?: 'page' | 'library'
}>()

const emit = defineEmits<{
  close: []
  confirm: [ids: ID[]]
}>()

const assets = useAssetsStore()
const library = useLibraryStore()
const project = useProjectStore()
const picked = ref<Set<ID>>(new Set())
const urls = ref<Record<string, string>>({})
const loading = ref(false)
const importing = ref(false)
const uploadInput = ref<HTMLInputElement>()
const importError = ref('')
const tab = ref<'page' | 'library' | 'templates'>('page')
const libraryFolder = ref(LIBRARY_PUBLIC_ID)

const kind = computed(() => props.kind ?? 'image')
const showTabs = computed(() => Boolean(props.showLibrary) && kind.value !== 'video' && kind.value !== 'audio')

const list = computed(() => {
  if (tab.value === 'library' && showTabs.value) {
    return library
      .inFolder(libraryFolder.value)
      .filter((a) => kind.value === 'all' || a.kind === kind.value)
  }
  const items =
    kind.value === 'all'
      ? assets.all
      : assets.all.filter((a) => a.kind === kind.value)
  if ((kind.value === 'video' || kind.value === 'audio') && !props.pageIds?.length) {
    const have = new Set(items.map((item) => item.id))
    const fromLib = library.all.filter((item) => item.kind === kind.value && !have.has(item.id))
    return [...items, ...fromLib]
  }
  if (props.pageIds?.length) {
    const allow = new Set(props.pageIds)
    const fromProject = items.filter((a) => allow.has(a.id))
    const have = new Set(fromProject.map((a) => a.id))
    const fromLib = showTabs.value
      ? library.all.filter(
          (a) =>
            allow.has(a.id) &&
            !have.has(a.id) &&
            (kind.value === 'all' || a.kind === kind.value)
        )
      : []
    return [...fromProject, ...fromLib]
  }
  return items
})

const pageTabLabel = computed(() => (props.pageIds?.length ? translate('assetPicker.pageImages') : translate('assetPicker.projectImages')))
const pickerHint = computed(() => {
  if (!showTabs.value) return translate('assetPicker.allAssets')
  return props.pageIds?.length
    ? translate('assetPicker.pageSelection')
    : translate('assetPicker.projectSelection')
})

const emptyTitle = computed(() => {
  if (tab.value === 'library') {
    if (libraryFolder.value === LIBRARY_PUBLIC_ID) return translate('assetPicker.noPublicAssets')
    return translate('assetPicker.emptyFolder', { p0: library.folderName(libraryFolder.value) })
  }
  if (kind.value === 'video') return translate('assetPicker.noProjectVideos')
  return props.pageIds?.length ? translate('assetPicker.noPageImages') : translate('assetPicker.noProjectImages')
})

const emptyDesc = computed(() => {
  if (tab.value === 'library') {
    if (libraryFolder.value === LIBRARY_PUBLIC_ID) {
      return translate('assetPicker.addPublicAssets')
    }
    return translate('assetPicker.createFolderFirst')
  }
  if (kind.value === 'video') return translate('assetPicker.noVideosHint')
  return props.pageIds?.length
    ? translate('assetPicker.noPageImagesHint')
    : translate('assetPicker.noProjectImagesHint')
})

watch(
  () => props.open,
  async (open) => {
    if (!open) return
    importError.value = ''
    picked.value = new Set(props.selectedIds ?? [])
    tab.value =
      props.defaultTab ?? (props.pageIds?.length || !showTabs.value ? 'page' : 'library')
    libraryFolder.value = LIBRARY_PUBLIC_ID
    loading.value = true
    try {
      await assets.refresh()
      if (showTabs.value || kind.value === 'video' || kind.value === 'audio') await library.refresh()
      await loadUrls()
    } finally {
      loading.value = false
    }
  }
)

watch([tab, libraryFolder], () => {
  if (props.open) loadUrls()
})

async function loadUrls() {
  if (tab.value === 'templates') return
  const next: Record<string, string> = { ...urls.value }
  for (const a of list.value) {
    if (next[a.id]) continue
    if (a.kind === 'video') {
      const u = await assets.ensureThumb(a.id)
      if (u) next[a.id] = u
    } else {
      const u = (await assets.getUrl(a.id)) || (await library.getUrl(a.id))
      if (u) next[a.id] = u
    }
  }
  urls.value = next
}

function toggle(id: ID) {
  if (props.multiple) {
    const next = new Set(picked.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    picked.value = next
  } else {
    picked.value = new Set([id])
  }
}

async function uploadImage(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !props.open || importing.value) return
  importing.value = true
  importError.value = ''
  try {
    if (!file.type.startsWith('image/')) throw new Error(translate('common.uploadFailed'))
    const projectId = project.current?.id
    const asset = await assets.add(file, 'image', 'uploaded', { filename: file.name, projectId })
    if (!props.open || project.current?.id !== projectId) return
    picked.value = new Set([asset.id])
    tab.value = 'page'
    await loadUrls()
  } catch (error) {
    importError.value = error instanceof Error ? error.message : translate('common.uploadFailed')
  } finally {
    importing.value = false
  }
}

async function confirm() {
  if (importing.value) return
  importing.value = true
  importError.value = ''
  try {
    const ids: ID[] = []
    for (const id of picked.value) {
      const template = galleryTemplates.find(item => item.id === id)
      if (!template) { ids.push(id); continue }
      const filename = translate('mediaNodes.galleryFilename', { name: template.title })
      const existing = assets.all.find(asset => asset.kind === 'image' && asset.filename === filename && asset.prompt === template.id && asset.projectId === project.current?.id)
      if (existing) { ids.push(existing.id); continue }
      const response = await fetch(template.url)
      if (!response.ok) throw new Error(translate('mediaNodes.galleryReadError', { name: template.title }))
      const blob = await response.blob()
      if (!blob.type.startsWith('image/')) throw new Error(translate('mediaNodes.galleryInvalidImage', { name: template.title }))
      const asset = await assets.add(blob, 'image', 'uploaded', { filename, prompt: template.id, projectId: project.current?.id })
      ids.push(asset.id)
    }
    emit('confirm', ids)
    emit('close')
  } catch (error) {
    importError.value = error instanceof Error ? error.message : translate('mediaNodes.galleryImportFailed')
  } finally {
    importing.value = false
  }
}

function fmtSize(bytes: number) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB']
  let i = 0
  let b = bytes
  while (b >= 1024 && i < units.length - 1) {
    b /= 1024
    i++
  }
  return `${b.toFixed(1)} ${units[i]}`
}

function labelOf(a: Asset) {
  return assetContext(a, project.allProjects, project.current)
}
</script>

<template>
  <Teleport to="body">
    <transition name="fade">
      <div v-if="open" class="mask" @click.self="emit('close')">
        <div class="modal">
          <header class="head">
            <div>
              <h3>{{ title || $t('assetPicker.fromLibrary') }}</h3>
              <p>{{ pickerHint }}</p>
            </div>
            <button class="close" @click="emit('close')">×</button>
          </header>
          <div v-if="showTabs" class="tabs">
            <button type="button" :class="{ on: tab === 'page' }" @click="tab = 'page'">{{ pageTabLabel }}</button>
            <button type="button" :class="{ on: tab === 'library' }" @click="tab = 'library'">{{ $t('common.assetLibrary') }}</button>
            <button v-if="kind === 'image' || kind === 'all'" type="button" :class="{ on: tab === 'templates' }" @click="tab = 'templates'">{{ $t('upstreamHome.galleryTemplates') }}</button>
          </div>
          <div v-if="showTabs && tab === 'library'" class="folder-rail">
            <button
              type="button"
              :class="{ on: libraryFolder === LIBRARY_PUBLIC_ID }"
              @click="libraryFolder = LIBRARY_PUBLIC_ID"
            >
              {{ $t('common.publicAssets') }}
              <em>{{ library.folderCount(LIBRARY_PUBLIC_ID) }}</em>
            </button>
            <button
              v-for="f in library.folders"
              :key="f.id"
              type="button"
              :class="{ on: libraryFolder === f.id }"
              @click="libraryFolder = f.id"
            >
              {{ library.folderName(f.id) }}
              <em>{{ library.folderCount(f.id) }}</em>
            </button>
          </div>

          <div v-if="loading" class="loading">{{ $t('assetPicker.loading') }}</div>
          <GalleryTemplates v-else-if="tab === 'templates'" selectable :selected="picked" @pick="toggle" />
          <EmptyState
            v-else-if="list.length === 0"
            icon="📦"
            :title="emptyTitle"
            :description="emptyDesc"
          />
          <div v-else class="grid" :class="{ 'library-grid': tab === 'library' && kind === 'image' }">
            <button
              v-for="a in list"
              :key="a.id"
              class="card"
              :class="{ selected: picked.has(a.id) }"
              @click="toggle(a.id)"
            >
              <div class="thumb">
                <img v-if="urls[a.id] && a.kind === 'image'" :src="urls[a.id]" alt="" />
                <img v-else-if="urls[a.id] && a.kind === 'video'" :src="urls[a.id]" alt="" />
                <div v-else class="ph">{{ a.kind === 'video' ? '🎥' : '🖼' }}</div>
                <button
                  v-if="urls[a.id]"
                  class="zoom"
                  type="button"
                  :title="$t('common.fullImage')"
                  @click.stop="openLightbox(urls[a.id])"
                >
                  {{ $t('common.enlarge') }}
                </button>
              </div>
              <div class="meta">
                <div class="name" :title="labelOf(a).title">{{ labelOf(a).title }}</div>
                <div class="sub">
                  <Tag size="sm" :type="a.source === 'ai-generated' ? 'accent' : 'info'">
                    {{ a.library ? (a.folderId ? library.folderName(a.folderId) : $t('assetPicker.public')) : a.source === 'ai-generated' ? 'AI' : $t('common.upload') }}
                  </Tag>
                  {{ a.library ? library.folderName(a.folderId) : labelOf(a).projectName }}
                  · {{ fmtSize(a.size) }}
                </div>
              </div>
              <div v-if="picked.has(a.id)" class="check">✓</div>
            </button>
          </div>

          <footer class="foot">
            <GradientButton v-if="allowUpload" type="ghost" :disabled="importing" @click="uploadInput?.click()">{{ $t('common.upload') }}</GradientButton>
            <input v-if="allowUpload" ref="uploadInput" hidden type="file" accept="image/*" @change="uploadImage" />
            <span class="count">{{ $t('upstreamHome.selectedCount', { count: picked.size }) }}</span>
            <span v-if="importError" role="alert">{{ importError }}</span>
            <GradientButton type="ghost" :disabled="importing" @click="emit('close')">{{ $t('common.cancel') }}</GradientButton>
            <GradientButton :disabled="picked.size === 0 || importing" @click="confirm">
              {{ importing ? $t('mediaNodes.galleryImporting') : $t('common.useSelection') }}
            </GradientButton>
          </footer>
        </div>
      </div>
    </transition>
  </Teleport>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: 80;
  background: rgba(0, 0, 0, 0.62);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.modal {
  width: min(960px, 100%);
  max-height: min(86vh, 820px, calc(100dvh - 48px));
  background: var(--color-bg-1);
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-lg);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-shadow: var(--shadow-lg);
}
.head,
.tabs,
.folder-rail,
.foot {
  flex-shrink: 0;
}
.head {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 20px 12px;
  border-bottom: 1px solid var(--color-border);
}
.head h3 {
  margin: 0 0 4px;
  font-size: 16px;
}
.head p {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-3);
}
.close {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  font-size: 20px;
  color: var(--color-text-3);
}
.close:hover {
  background: var(--color-fill-hover);
  color: var(--color-text-1);
}
.tabs {
  display: flex;
  gap: 6px;
  padding: 10px 20px 0;
}
.tabs button {
  margin: 0;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text-3);
  font-size: 12px;
  cursor: pointer;
}
.tabs button.on {
  background: var(--color-fill-strong);
  color: var(--color-text-1);
  border-color: var(--color-border-strong);
}
.folder-rail {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 20px 0;
}
.folder-rail button {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 99px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text-3);
  font-size: 12px;
  cursor: pointer;
}
.folder-rail button em {
  font-style: normal;
  font-size: 10px;
  color: var(--color-text-4);
}
.folder-rail button.on {
  background: var(--color-fill-strong);
  color: var(--color-text-1);
  border-color: var(--color-border-strong);
}
.loading {
  padding: 48px;
  text-align: center;
  color: var(--color-text-3);
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  /* Constrain the scroll viewport, not the rows inside it. Auto rows can
     otherwise shrink their overflow-hidden button cards to thin strips. */
  grid-auto-rows: max-content;
  align-content: start;
  gap: 10px;
  padding: 16px 20px;
  overflow-y: auto;
  min-height: 0;
  flex: 1;
}
.library-grid {
  --library-preview-height: clamp(180px, 25vh, 248px);
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 190px), 1fr));
  grid-auto-rows: minmax(calc(var(--library-preview-height) + 44px), max-content);
}
.card {
  position: relative;
  display: block;
  min-width: 0;
  padding: 0;
  text-align: left;
  background: var(--color-bg-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  overflow: hidden;
  color: inherit;
  transition: border-color var(--duration-fast);
}
.card:hover {
  border-color: var(--color-border-strong);
}
.card.selected {
  border-color: var(--color-accent);
  box-shadow: 0 0 0 1px var(--color-accent);
}
.thumb {
  position: relative;
  aspect-ratio: 16/10;
  background: #000;
}
.thumb img,
.thumb video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.library-grid .thumb {
  aspect-ratio: auto;
  height: var(--library-preview-height);
}
.library-grid .thumb img {
  object-fit: contain;
}
.zoom {
  position: absolute;
  right: 6px;
  bottom: 6px;
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 99px;
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
}
.ph {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28px;
  opacity: 0.5;
}
.meta {
  padding: 8px 10px 10px;
}
.name {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sub {
  margin-top: 4px;
  font-size: 11px;
  color: var(--color-text-4);
  display: flex;
  align-items: center;
  gap: 6px;
}
.check {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--grad-primary);
  color: white;
  font-size: 12px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}
.foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--color-border);
}
.count {
  flex: 1;
  font-size: 12px;
  color: var(--color-text-3);
}
</style>
