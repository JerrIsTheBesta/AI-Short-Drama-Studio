<script setup lang="ts">
import { runEnterShortcut } from '@/utils/enterShortcut'
import { confirmAction } from '@/utils/confirmAction'
import { t as translate, uiPunctuation } from '@/i18n'
import { computed, defineComponent, h, markRaw, nextTick, onMounted, onUnmounted, reactive, ref, watch, type Component } from 'vue'
import { useRouter } from 'vue-router'
import { SelectionMode, VueFlow, useVueFlow, type Connection, type Edge, type Node, type NodeMouseEvent } from '@vue-flow/core'
import { Controls } from '@vue-flow/controls'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'
import '@vue-flow/controls/dist/style.css'
import { useProjectStore, useAssetsStore, useToastStore } from '@/stores'
import { rebuildCanvasGraph, NODE_W, measuredGroupRows, nextFreeformPosition, rescueStrandedFreeformNodes } from '@/services/canvas/layout'
import { setCanvasReveal, setCanvasInspect, setCanvasSelect, setCanvasLinkMenu } from '@/services/canvas/canvasBridge'
import { rebindShotScenes, optimizeShotVideoPrompt, optimizeFreeformVideoPrompt } from '@/services/canvas/runner'
import {
  appendCanvasReferenceSource,
  canvasNodeOutputAssetId,
  canvasNodeProducesImage,
  carryTextFromNode,
  nextCanvasLinks,
  prevCanvasLinks,
  type LinkCanvasKind
} from '@/services/canvas/references'
import { isDesktop, desktop } from '@/services/desktop'
import ThemeToggle from '@/components/common/ThemeToggle.vue'
import PipelineNode from '@/components/canvas/PipelineNode.vue'
import CaptureTextNode from '@/components/canvas/CaptureTextNode.vue'
import ResizableNode from '@/components/canvas/ResizableNode.vue'
import { normalizeNodeScale } from '@/utils/nodeResize'
import AudioNode from '@/components/canvas/AudioNode.vue'
import ScriptDocNode from '@/components/canvas/ScriptDocNode.vue'
import GroupFrame from '@/components/canvas/GroupFrame.vue'
import FreeformGenNode from '@/components/canvas/FreeformGenNode.vue'
import AudioGenNode from '@/components/canvas/AudioGenNode.vue'
import ComposeNode from '@/components/canvas/ComposeNode.vue'
import CtxMenuIcon from '@/components/canvas/CtxMenuIcon.vue'
import AgentChat from '@/components/canvas/AgentChat.vue'
import CanvasGuide from '@/components/canvas/CanvasGuide.vue'
import NodeInspector from '@/components/canvas/NodeInspector.vue'
import CanvasToolbarIcon from '@/components/canvas/CanvasToolbarIcon.vue'
import { normalizeVideoGenModel, type CanvasNode, type Shot } from '@/types'

const project = useProjectStore()
const assets = useAssetsStore()
const toast = useToastStore()
const router = useRouter()
const agentOpen = ref(true)
const GUIDE_KEY = 'aicut:guide:canvas'
const guideOpen = ref(localStorage.getItem(GUIDE_KEY) !== 'done')
function dismissGuide() {
  guideOpen.value = false
  try {
    localStorage.setItem(GUIDE_KEY, 'done')
  } catch {
    /* 로컬 스토리지를 쓸 수 없어도 현재 세션에는 다시 표시하지 않는다. */
  }
}

const agentWidth = ref(440)
const resizingAgent = ref(false)
const rightOpen = ref(false)
const optimizingAllVideos = ref(false)
const optimizeAllProgress = ref('')
// 자유 캔버스와 일반 제작을 같은 캔버스에서 처리한다.
// img2video는 이전 프로젝트를 위한 기록용 값이다.

const AGENT_WIDTH_KEY = 'aicut:agent-chat-width'
const AGENT_MIN_WIDTH = 300
const AGENT_MAX_WIDTH = 760
let resizeStartX = 0
let resizeStartWidth = 440
let previousBodyCursor = ''
let previousBodyUserSelect = ''

function maxAgentWidth() {
  const rightDock = rightOpen.value ? 300 : 0
  return Math.max(
    AGENT_MIN_WIDTH,
    Math.min(AGENT_MAX_WIDTH, window.innerWidth - rightDock - 360)
  )
}

function clampAgentWidth(value: number) {
  return Math.round(Math.max(AGENT_MIN_WIDTH, Math.min(maxAgentWidth(), value)))
}

function persistAgentWidth() {
  try {
    localStorage.setItem(AGENT_WIDTH_KEY, String(agentWidth.value))
  } catch {
    /* localStorage unavailable */
  }
}

function loadAgentWidth() {
  try {
    const saved = Number(localStorage.getItem(AGENT_WIDTH_KEY))
    if (Number.isFinite(saved) && saved > 0) agentWidth.value = clampAgentWidth(saved)
  } catch {
    agentWidth.value = clampAgentWidth(agentWidth.value)
  }
}

function onAgentResizeMove(event: PointerEvent) {
  if (!resizingAgent.value) return
  agentWidth.value = clampAgentWidth(resizeStartWidth + event.clientX - resizeStartX)
}

function stopAgentResize() {
  if (!resizingAgent.value) return
  resizingAgent.value = false
  window.removeEventListener('pointermove', onAgentResizeMove)
  window.removeEventListener('pointerup', stopAgentResize)
  window.removeEventListener('pointercancel', stopAgentResize)
  document.body.style.cursor = previousBodyCursor
  document.body.style.userSelect = previousBodyUserSelect
  persistAgentWidth()
}

function startAgentResize(event: PointerEvent) {
  if (event.button !== 0) return
  event.preventDefault()
  resizeStartX = event.clientX
  resizeStartWidth = agentWidth.value
  resizingAgent.value = true
  previousBodyCursor = document.body.style.cursor
  previousBodyUserSelect = document.body.style.userSelect
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  window.addEventListener('pointermove', onAgentResizeMove)
  window.addEventListener('pointerup', stopAgentResize)
  window.addEventListener('pointercancel', stopAgentResize)
}

function nudgeAgentWidth(delta: number) {
  agentWidth.value = clampAgentWidth(agentWidth.value + delta)
  persistAgentWidth()
}

function clampAgentToViewport() {
  const next = clampAgentWidth(agentWidth.value)
  if (next !== agentWidth.value) agentWidth.value = next
}

watch(rightOpen, clampAgentToViewport)

const rawNodeTypes = {
  captureText: CaptureTextNode,
  script: ScriptDocNode,
  subject: PipelineNode,
  prop: PipelineNode,
  subjectProps: PipelineNode,
  scene: PipelineNode,
  sceneProps: PipelineNode,
  shotBoard: PipelineNode,
  shotImage: PipelineNode,
  shotVideo: PipelineNode,
  audio: AudioNode,
  export: PipelineNode,
  final: PipelineNode,
  groupFrame: GroupFrame,
  imageGen: FreeformGenNode,
  videoGen: FreeformGenNode,
  audioGen: AudioGenNode,
  compose: ComposeNode
}
const measuredHeights = reactive(new Map<string, number>())
const nodeTypes = Object.fromEntries(Object.entries(rawNodeTypes).map(([type, renderer]) => [type, type === 'groupFrame' ? markRaw(renderer) : markRaw(defineComponent({
  inheritAttrs: false,
  setup(_, { attrs }) {
    return () => {
      const id = String(attrs.id)
      return h(ResizableNode, {
        ...attrs,
        id,
        data: attrs.data as any,
        renderer: markRaw(renderer as Component),
        onMeasuredHeight: (height: number | undefined) => {
          if (height === undefined) measuredHeights.delete(id)
          else measuredHeights.set(id, height)
        }
      })
    }
  }
}))]))

const { onConnect, onNodeDragStop, onMoveEnd, fitView, screenToFlowCoordinate, getSelectedNodes, removeSelectedNodes } = useVueFlow()

const ctxMenu = ref<{
  x: number
  y: number
  flow: { x: number; y: number }
  nodeId?: string
  onNode?: boolean
  linkOnly?: boolean
  linkSide?: 'prev' | 'next'
  links?: LinkCanvasKind[]
} | null>(null)

const groupRows = computed(() => measuredGroupRows(project.current?.canvas?.nodes ?? [], measuredHeights))

function groupHeight(node: CanvasNode) {
  return Math.max(node.data.height ?? 240, groupRows.value.groupHeights.get(node.id) ?? 0)
}

const flowNodes = computed<Node[]>(() => {
  const graph = project.current?.canvas
  if (!graph) return []
  return graph.nodes.map((n) => {
    if (n.type === 'groupFrame') {
      return {
        id: n.id,
        type: 'groupFrame',
        position: n.position,
        data: { ...n.data, nodeType: n.type },
        style: {
          width: `${n.data.width ?? 280}px`,
          height: `${groupHeight(n)}px`
        },
        draggable: true,
        selectable: false,
        zIndex: 0
      }
    }
    if (n.type === 'script') {
      return {
        id: n.id,
        type: 'script',
        position: n.position,
        data: { ...n.data, nodeType: n.type },
        style: {
          width: `${(n.data.width ?? 460) * normalizeNodeScale(n.data.canvasScale)}px`,
          height: `${(n.data.height ?? 720) * normalizeNodeScale(n.data.canvasScale)}px`
        },
        draggable: true,
        zIndex: 2
      }
    }
    const mapped: Node = {
      id: n.id,
      type: n.type,
      position: { x: n.position.x, y: n.position.y + (groupRows.value.offsets.get(n.id) ?? 0) },
      data: { ...n.data, nodeType: n.type },
      draggable: true,
      zIndex: n.type === 'imageGen' || n.type === 'videoGen' || n.type === 'audioGen' || n.type === 'compose' ? 12 : 1
    }
    if (n.parentGroupId) {
      mapped.parentNode = n.parentGroupId
      mapped.expandParent = false
    }
    return mapped
  })
})

const flowEdges = computed<Edge[]>(() => {
  const graph = project.current?.canvas
  if (!graph) return []
  return graph.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle,
    targetHandle: e.targetHandle,
    animated: false,
    interactionWidth: 28,
    class: 'pipe-edge',
    style: { stroke: 'var(--nb-edge)', strokeWidth: 1.4 }
  }))
})

const selected = computed<CanvasNode | null>(() => {
  const id = selectedId.value
  if (!id || !project.current?.canvas) return null
  return project.current.canvas.nodes.find((n) => n.id === id) ?? null
})
const selectedId = ref<string | null>(null)
const selectionIds = ref<string[]>([])
const selectionMenu = ref<{ x: number; y: number; actions: Array<{ id: string; label: string }> } | null>(null)
const REF_LIMIT = 9

function flowSelection(): CanvasNode[] {
  const nodes = project.current?.canvas?.nodes || []
  return getSelectedNodes.value
    .map((item) => nodes.find((node) => node.id === item.id))
    .filter((node): node is CanvasNode => Boolean(node))
}

function isPickText(node: CanvasNode) {
  return node.type === 'script' || node.type === 'captureText'
}

function isPickVideo(node: CanvasNode) {
  return node.type === 'videoGen' || node.type === 'shotVideo' || node.type === 'compose'
}

function byReadingOrder(nodes: CanvasNode[]) {
  return [...nodes].sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y)
}

function placeSelectionMenu(event: Event | undefined, actions: Array<{ id: string; label: string }>) {
  const point = event && 'clientX' in event ? (event as MouseEvent) : undefined
  selectionMenu.value = {
    x: point ? Math.max(8, Math.min(point.clientX, window.innerWidth - 216)) : 24,
    y: point ? Math.max(8, Math.min(point.clientY, window.innerHeight - 240)) : 24,
    actions
  }
}

function onBoxSelect(event?: MouseEvent) {
  const picked = flowSelection()
  if (picked.length < 2) {
    selectionIds.value = []
    selectionMenu.value = null
    return
  }
  const texts = picked.filter(isPickText)
  if (texts.length > 1) toast.info(translate('canvasContext.multiText'))
  selectionIds.value = picked.map((node) => node.id)
  const nodes = texts.length > 1
    ? picked.filter((node) => !texts.slice(1).some((text) => text.id === node.id))
    : picked
  const videos = byReadingOrder(nodes.filter(isPickVideo))
  const images = byReadingOrder(nodes.filter((node) => canvasNodeProducesImage(node)))
  const text = texts[0]
  const actions: Array<{ id: string; label: string }> = []
  if (videos.length >= 2 && !images.length) {
    actions.push({ id: 'compose', label: translate('canvasContext.composeVideo') }, { id: 'download', label: translate('canvasContext.downloadAll') })
  } else if (images.length && videos.length === 1) {
    actions.push({ id: 'attach', label: translate('canvasContext.attachReference') })
  } else if (images.length && !videos.length) {
    actions.push({ id: 'video', label: translate('canvasContext.addVideo') }, { id: 'image', label: translate('canvasContext.generateImage') })
  } else if (videos.length === 1 && text && !images.length) {
    actions.push({ id: 'attach', label: translate('canvasContext.attachText') })
  } else if (videos.length >= 2) {
    actions.push({ id: 'compose', label: translate('canvasContext.composeVideo') }, { id: 'download', label: translate('canvasContext.downloadAll') })
  }
  placeSelectionMenu(event, actions)
}

function selectionNodes() {
  const all = project.current?.canvas?.nodes || []
  const nodes = selectionIds.value
    .map((id) => all.find((node) => node.id === id))
    .filter((node): node is CanvasNode => Boolean(node))
  return {
    videos: byReadingOrder(nodes.filter(isPickVideo)),
    images: byReadingOrder(nodes.filter((node) => canvasNodeProducesImage(node))).slice(0, REF_LIMIT),
    text: nodes.find(isPickText)
  }
}

function connectNodes(pairs: Array<[string, string]>) {
  const canvas = project.current?.canvas
  if (!canvas || !pairs.length) return
  const edges = [...canvas.edges]
  for (const [source, target] of pairs) {
    const id = `e-${source}-${target}-in`
    if (!edges.some((edge) => edge.id === id || (edge.source === source && edge.target === target))) {
      edges.push({ id, source, target, sourceHandle: 'out', targetHandle: 'in' })
    }
  }
  project.setCanvas({ ...canvas, edges })
}

function composeSelection() {
  const { videos } = selectionNodes()
  if (videos.length < 2 || !project.current) return
  const last = videos[videos.length - 1]
  const id = `compose_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  project.addCanvasNode({
    id,
    type: 'compose',
    position: { x: last.position.x + 280, y: last.position.y },
    data: { label: translate('canvasContext.compose') },
    status: 'idle'
  })
  connectNodes(videos.map((node) => [node.id, id]))
  selectedId.value = id
  selectionMenu.value = null
  selectionIds.value = []
  toast.success(translate('canvasContext.clipsConnected', { count: videos.length }))
}

async function downloadSelection() {
  const { videos } = selectionNodes()
  let saved = 0
  for (const node of videos) {
    const assetId = project.current ? canvasNodeOutputAssetId(project.current, node) : undefined
    const blob = assetId ? await assets.getBlob(assetId) : undefined
    if (!blob) continue
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${(node.data.label || translate('comfySettings.video')).replace(/[\\/:*?"<>|]/g, ' ')}.mp4`
    link.click()
    URL.revokeObjectURL(url)
    saved += 1
    await new Promise((resolve) => setTimeout(resolve, 180))
  }
  toast[saved ? 'success' : 'warn'](saved ? translate('canvasContext.downloadStarted', { count: saved }) : translate('canvasContext.noOutput'))
}

function addFromSelection(type: 'imageGen' | 'videoGen') {
  if (!project.current) return
  const { images, text } = selectionNodes()
  if (!images.length) return
  const count = (project.current.canvas?.nodes ?? []).filter((node) => node.type === type).length + 1
  const id = `${type}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const anchor = images[images.length - 1]
  project.addCanvasNode({
    id,
    type,
    position: nextFreeformPosition(project.current.canvas?.nodes ?? [], { source: anchor, place: 'after' }),
    status: 'idle',
    data: {
      label: type === 'videoGen' ? translate('canvasContext.videoN', { count }) : translate('canvasContext.imageN', { count }),
      prompt: text ? carryTextFromNode(project.current, text) : '',
      referenceAssetIds: [],
      referenceSourceNodeIds: images.map((node) => node.id),
      aspectRatio: type === 'videoGen' ? undefined : project.current.settings.aspectRatio,
      ...(type === 'videoGen'
        ? { duration: 8, videoModel: 'h3' as const, videoResolution: project.current.settings.defaultVideoResolution || '768p' }
        : {})
    }
  })
  connectNodes([
    ...images.map((node) => [node.id, id] as [string, string]),
    ...(text ? [[text.id, id] as [string, string]] : [])
  ])
  selectedId.value = id
  selectionMenu.value = null
  selectionIds.value = []
  toast.success(type === 'videoGen' ? translate('canvasContext.videoReferencesAdded', { count: images.length }) : translate('canvasContext.imageReferencesAdded', { count: images.length }))
}

function attachSelection() {
  if (!project.current) return
  const { videos, images, text } = selectionNodes()
  const video = videos[0]
  if (!video || (!images.length && !text)) return
  const before = new Set(video.data.referenceSourceNodeIds || [])
  let added = 0
  for (const image of images) {
    if (appendCanvasReferenceSource(project.current, video.id, image.id) && !before.has(image.id)) added += 1
  }
  const prompt = text ? carryTextFromNode(project.current, text) : ''
  if (prompt) {
    const existing = video.data.prompt || ''
    project.setCanvasNodePrompt(video.id, existing.includes(prompt) ? existing : `${existing}\n${prompt}`.trim())
  }
  connectNodes([
    ...images.map((node) => [node.id, video.id] as [string, string]),
    ...(text ? [[text.id, video.id] as [string, string]] : [])
  ])
  project.patchCanvasNode(video.id, { referenceSourceNodeIds: [...(video.data.referenceSourceNodeIds || [])] })
  selectedId.value = video.id
  selectionMenu.value = null
  selectionIds.value = []
  toast.success(
    added && prompt
      ? translate('canvasContext.imagesAndTextAdded', { count: added })
      : added
        ? translate('canvasContext.imagesAdded', { count: added })
        : prompt
          ? translate('canvasContext.textAttached')
          : translate('canvasContext.referencesExist')
  )
}

function runSelectionAction(id: string) {
  if (id === 'compose') composeSelection()
  else if (id === 'download') void downloadSelection()
  else if (id === 'video') addFromSelection('videoGen')
  else if (id === 'image') addFromSelection('imageGen')
  else if (id === 'attach') attachSelection()
}

onMounted(async () => {
  if (!project.current) {
    toast.warn(translate('studio.openProjectFirst'))
    router.push('/')
    return
  }
  agentOpen.value = true
  loadAgentWidth()
  const hasPipeline =
    (project.current.subjects?.length || 0) > 0 ||
    (project.current.scenes?.length || 0) > 0 ||
    project.current.shots.length > 0 ||
    Boolean(project.current.canvas?.nodes.some((n) => n.type === 'groupFrame'))
  // 대본, 캐릭터, 배경, 샷이 없으면 빈 캔버스에서 시작한다. 에이전트 또는 우클릭으로 첫 노드를 만든다.
  const hasGroupFrame = project.current.canvas?.nodes.some((n) => n.type === 'groupFrame')
  if (hasPipeline || hasGroupFrame) {
    project.setCanvas(rebuildCanvasGraph(project.current, Boolean(hasGroupFrame)))
  }
  rebindShotScenes()
  pullStrandedFreeformIntoView()
  await assets.refresh()
  document.querySelectorAll('body > input[type="file"]').forEach((el) => el.remove())
  setCanvasReveal((nodeId) => {
    setTimeout(() => {
      if (nodeId) fitView({ nodes: [nodeId], padding: 0.28, duration: 450 })
      else fitView({ padding: 0.2, duration: 400 })
    }, 120)
  })
  setCanvasInspect((nodeId) => {
    selectedId.value = nodeId
    rightOpen.value = true
  })
  setCanvasSelect((nodeId) => {
    selectedId.value = nodeId
  })
  setCanvasLinkMenu((nodeId, x, y, side) => openNodeLinkMenu(nodeId, x, y, side))
  setTimeout(() => fitView({ padding: 0.2 }), 80)
  window.addEventListener('keydown', onDupKey)
  window.addEventListener('keydown', keepSpaceForSelection)
  window.addEventListener('resize', clampAgentToViewport)
})

onUnmounted(() => {
  stopAgentResize()
  window.removeEventListener('keydown', onDupKey)
  window.removeEventListener('keydown', keepSpaceForSelection)
  window.removeEventListener('resize', clampAgentToViewport)
  setCanvasReveal(null)
  setCanvasInspect(null)
  setCanvasSelect(null)
  setCanvasLinkMenu(null)
})

onConnect((c: Connection) => {
  if (!project.current?.canvas) return
  const source = project.current.canvas.nodes.find((node) => node.id === c.source)
  const target = project.current.canvas.nodes.find((node) => node.id === c.target)
  if (
    source &&
    target &&
    canvasNodeProducesImage(source) &&
    (target.type === 'imageGen' || target.type === 'videoGen') &&
    !appendCanvasReferenceSource(project.current, target.id, source.id)
  ) {
    toast.warn(translate('studio.referenceLimit'))
    return
  }
  const id = `e-${c.source}-${c.target}-${c.targetHandle || 'in'}`
  const edges = [
    ...project.current.canvas.edges.filter((e) => e.id !== id),
    {
      id,
      source: c.source,
      target: c.target,
      sourceHandle: c.sourceHandle || undefined,
      targetHandle: c.targetHandle || undefined
    }
  ]
  project.setCanvas({ ...project.current.canvas, edges })
})

onNodeDragStop(({ node }) => {
  if (!project.current?.canvas || !node) return
  if (node.type === 'groupFrame') {
    const nodes = project.current.canvas.nodes.map((n) =>
      n.id === node.id ? { ...n, position: { ...node.position } } : n
    )
    project.setCanvas({ ...project.current.canvas, nodes })
    return
  }
  const stored = project.current.canvas.nodes.find((n) => n.id === node.id)
  const parentId = stored?.parentGroupId
  let position = { ...node.position }
  let parentGroupId = parentId
  if (parentId) {
    const parent = project.current.canvas.nodes.find((n) => n.id === parentId)
    const pw = Number(parent?.data.width) || 0
    const ph = parent ? groupHeight(parent) : 0
    const cx = node.position.x + (node.dimensions?.width || NODE_W) / 2
    const cy = node.position.y + 48
    const inside = cx >= 0 && cy >= 0 && cx <= pw && cy <= ph
    if (!inside && parent) {
      position = {
        x: parent.position.x + node.position.x,
        y: parent.position.y + node.position.y
      }
      parentGroupId = undefined
    } else {
      position.y -= groupRows.value.offsets.get(node.id) ?? 0
    }
  }
  const nodes = project.current.canvas.nodes.map((n) =>
    n.id === node.id ? { ...n, position, parentGroupId } : n
  )
  project.setCanvas({ ...project.current.canvas, nodes })
})

onMoveEnd((ev) => {
  const vp = ev?.flowTransform
  if (!project.current?.canvas || !vp) return
  project.setCanvas({
    ...project.current.canvas,
    viewport: { x: vp.x, y: vp.y, zoom: vp.zoom }
  })
})

function onNodeClick(ev: { node: Node }) {
  if (ev.node.type === 'groupFrame') return
  selectedId.value = ev.node.id
  if (ev.node.type === 'export' || ev.node.type === 'final') rightOpen.value = true
}

function openSettings() {
  router.push('/settings')
}

async function relayout() {
  if (!project.current) return
  project.setCanvas(rebuildCanvasGraph(project.current, false))
  setTimeout(() => fitView({ padding: 0.2 }), 40)
}

async function optimizeAllVideoPrompts() {
  const p = project.current
  if (!p?.canvas || optimizingAllVideos.value) return
  const nodes = p.canvas.nodes
    .filter((node) =>
      (node.type === 'shotVideo' || node.type === 'videoGen') &&
      normalizeVideoGenModel(node.data.videoModel) !== 'wan-prime'
    )
    .sort((a, b) => {
      const ai = a.data.shotId ? p.shots.find((shot) => shot.id === a.data.shotId)?.index ?? 9999 : 9999
      const bi = b.data.shotId ? p.shots.find((shot) => shot.id === b.data.shotId)?.index ?? 9999 : 9999
      return ai - bi || a.position.y - b.position.y || a.position.x - b.position.x
    })
  if (!nodes.length) {
    toast.warn(translate('studio.noOptimizableNodes'))
    return
  }
  const message = translate('batch.optimize', { count: nodes.length })
  if (!await confirmAction(`${message}\n${translate('batch.providerUsage')}`) || project.current?.id !== p.id || optimizingAllVideos.value) return
  optimizingAllVideos.value = true
  const failed: string[] = []
  let processed = 0
  let stoppedByAuth = false
  const concurrency = 5
  try {
    for (let offset = 0; offset < nodes.length; offset += concurrency) {
      const batch = nodes.slice(offset, offset + concurrency)
      optimizeAllProgress.value = translate('studio.batchProgress', { p0: processed, p1: nodes.length, p2: batch.length })
      const results = await Promise.all(
        batch.map(async (node) => {
          try {
            if (node.type === 'shotVideo' && node.data.shotId) {
              const shot = project.current?.shots.find((item) => item.id === node.data.shotId)
              if (!shot) throw new Error(translate('studio.shotNotFound'))
              await optimizeShotVideoPrompt(shot)
            } else {
              await optimizeFreeformVideoPrompt(node.id)
            }
            return { node, ok: true as const, message: '' }
          } catch (error) {
            return {
              node,
              ok: false as const,
              message: error instanceof Error ? error.message : String(error)
            }
          }
        })
      )
      processed += batch.length
      optimizeAllProgress.value = `${processed}/${nodes.length}`
      for (const result of results) {
        if (result.ok) continue
        failed.push(`${result.node.data.label || result.node.id}${uiPunctuation.colon}${result.message}`)
        if (/401|鉴权失败|인증.*실패|Authentication Fail|invalid.*api.?key/i.test(result.message)) {
          stoppedByAuth = true
        }
      }
      if (stoppedByAuth) {
        const authMessage = results.find((result) => !result.ok && /401|鉴权失败|인증.*실패|Authentication Fail|invalid.*api.?key/i.test(result.message))?.message || ''
        toast.error(translate('studio.authFailed', { p0: authMessage }), 12000)
        break
      }
    }
    if (failed.length) {
      const succeeded = processed - failed.length
      const stopped = processed < nodes.length ? translate('studio.remainingStopped', { p0: nodes.length - processed }) : ''
      toast.warn(translate('studio.optimizeStatus', { p0: succeeded, p1: nodes.length, p2: failed.length, p3: stopped, p4: failed.slice(0, 2).join(uiPunctuation.semicolon) }), 10000)
    } else {
      toast.success(translate('studio.optimizedAll', { p0: concurrency, p1: nodes.length }))
    }
  } finally {
    optimizingAllVideos.value = false
    optimizeAllProgress.value = ''
  }
}

function eventFromCtx(
  ev: MouseEvent | TouchEvent | { event: MouseEvent | TouchEvent }
): MouseEvent | TouchEvent | null {
  if (ev instanceof MouseEvent || ev instanceof TouchEvent) return ev
  if (ev && typeof ev === 'object' && ev.event) return ev.event
  return null
}

function pointerClient(ev: MouseEvent | TouchEvent): { x: number; y: number } | null {
  if (ev instanceof MouseEvent) return { x: ev.clientX, y: ev.clientY }
  const t = ev.changedTouches[0] || ev.touches[0]
  if (!t) return null
  return { x: t.clientX, y: t.clientY }
}

function canDuplicate(id: string | null | undefined): boolean {
  if (!id) return false
  const n = project.current?.canvas?.nodes.find((x) => x.id === id)
  return n?.type === 'imageGen' || n?.type === 'videoGen' || n?.type === 'audioGen'
}

function canDeleteNode(id: string | null | undefined): boolean {
  if (!id) return false
  const n = project.current?.canvas?.nodes.find((x) => x.id === id)
  if (!n) return false
  return n.type !== 'groupFrame' && n.type !== 'export' && n.type !== 'final'
}

function duplicateNode(id: string | null | undefined) {
  if (!id) {
    toast.warn(translate('canvasContext.selectDuplicate'))
    return
  }
  const nid = project.duplicateCanvasNode(id)
  closeCtxMenu()
  if (!nid) {
    toast.warn(translate('canvasContext.duplicateKinds'))
    return
  }
  selectedId.value = nid
  toast.success(translate('common.duplicateNode'))
  nextTick(() => {
    fitView({ nodes: [nid], padding: 0.35, duration: 280 })
  })
}

async function deleteSelection() {
  const ids = selectionIds.value.filter((id) => canDeleteNode(id))
  if (!ids.length || !project.current) return
  const projectId = project.current.id
  if (!await confirmAction(translate('canvasContext.deleteCount', { count: ids.length }))) return
  if (project.current?.id !== projectId) return
  for (const id of ids) deleteCtxNode(id, { skipConfirm: true, quiet: true })
  if (selectedId.value && ids.includes(selectedId.value)) selectedId.value = null
  selectionMenu.value = null
  selectionIds.value = []
  removeSelectedNodes(getSelectedNodes.value.filter((node) => ids.includes(node.id)))
  toast.success(translate('canvasContext.deletedCount', { count: ids.length }))
}

async function deleteCtxNode(id: string | null | undefined, options?: { skipConfirm?: boolean; quiet?: boolean }) {
  if (!id || !project.current) return
  const n = project.current.canvas?.nodes.find((x) => x.id === id)
  if (!n || !canDeleteNode(id)) {
    closeCtxMenu()
    return
  }
  const projectId = project.current.id
  if (!options?.skipConfirm && !await confirmAction(translate('canvasContext.confirmDelete'))) {
    closeCtxMenu()
    return
  }
  const p = project.current
  if (!p || p.id !== projectId) return
  if (n.type === 'prop') {
    const pid = n.data.propId
    if (pid) {
      project.setProps((p.props ?? []).filter((item) => item.id !== pid))
      project.setCanvas(rebuildCanvasGraph(project.current, true))
    } else {
      project.removeCanvasNode(id)
    }
  } else if (n.type === 'subject' || n.type === 'subjectProps') {
    const sid = n.data.subjectId
    if (sid) {
      project.setSubjects((p.subjects ?? []).filter((s) => s.id !== sid))
      project.setShots(
        p.shots.map((shot) => ({
          ...shot,
          subjectIds: (shot.subjectIds ?? []).filter((item) => item !== sid)
        }))
      )
      project.setCanvas(rebuildCanvasGraph(project.current, true))
    } else {
      project.removeCanvasNode(id)
    }
  } else if (n.type === 'scene' || n.type === 'sceneProps') {
    const scid = n.data.sceneId
    if (scid) {
      project.setScenes((p.scenes ?? []).filter((s) => s.id !== scid))
      project.setShots(p.shots.map((shot) => (shot.sceneId === scid ? { ...shot, sceneId: undefined } : shot)))
      project.setCanvas(rebuildCanvasGraph(project.current, true))
    } else {
      project.removeCanvasNode(id)
    }
  } else if (n.type === 'shotImage' || n.type === 'shotBoard' || n.type === 'shotVideo' || n.type === 'audio') {
    const shotId = n.data.shotId
    if (shotId) {
      project.setShots(p.shots.filter((shot) => shot.id !== shotId).map((shot, index) => ({ ...shot, index })))
      project.setCanvas(rebuildCanvasGraph(project.current, true))
    } else {
      project.removeCanvasNode(id)
    }
  } else {
    project.removeCanvasNode(id)
  }
  if (selectedId.value === id) selectedId.value = null
  closeCtxMenu()
  if (!options?.quiet) toast.success(translate('canvasContext.nodeDeleted'))
}

function keepSpaceForSelection(e: KeyboardEvent) {
  if (e.code !== 'Space' || e.repeat) return
  const target = e.target as HTMLElement | null
  if (!target || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return
  e.preventDefault()
}

function onDupKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
    e.preventDefault()
    duplicateNode(selectedId.value)
  }
  if (e.key === 'Delete' && canDeleteNode(selectedId.value)) {
    e.preventDefault()
    deleteCtxNode(selectedId.value)
  }
}

function openNodeLinkMenu(nodeId: string, x: number, y: number, side: 'prev' | 'next') {
  const node = project.current?.canvas?.nodes.find((item) => item.id === nodeId)
  const links = side === 'prev' ? prevCanvasLinks(node) : nextCanvasLinks(node)
  if (!links.length) {
    toast.warn(side === 'prev' ? translate('canvasContext.noneBefore') : translate('canvasContext.noneAfter'))
    return
  }
  selectedId.value = nodeId
  const h = links.length * 36 + 16
  ctxMenu.value = {
    x: Math.max(8, Math.min(x, window.innerWidth - 216)),
    y: Math.max(8, Math.min(y, window.innerHeight - h - 8)),
    flow: screenToFlowCoordinate({ x, y }),
    nodeId,
    onNode: true,
    linkOnly: true,
    linkSide: side,
    links
  }
}

function openCtxMenu(ev: MouseEvent | NodeMouseEvent) {
  const event = eventFromCtx(ev)
  if (!event) return
  event.preventDefault()
  event.stopPropagation()
  const pt = pointerClient(event)
  if (!pt) return
  const flow = screenToFlowCoordinate({ x: pt.x, y: pt.y })
  const clickedId =
    'node' in ev && ev.node && ev.node.type !== 'groupFrame' ? String(ev.node.id) : undefined
  if (clickedId) selectedId.value = clickedId
  const nodeId = clickedId || selectedId.value || undefined
  const extra = (canDuplicate(clickedId) ? 36 : 0) + (clickedId && canDeleteNode(clickedId) ? 36 : 0)
  const w = 216
  const h = 8 * 36 + 16 + extra
  ctxMenu.value = {
    x: Math.max(8, Math.min(pt.x, window.innerWidth - w - 8)),
    y: Math.max(8, Math.min(pt.y, window.innerHeight - h - 8)),
    flow,
    nodeId,
    onNode: Boolean(clickedId)
  }
}

function closeCtxMenu() {
  ctxMenu.value = null
}

function pullStrandedFreeformIntoView() {
  const canvas = project.current?.canvas
  if (!canvas) return
  const rescued = rescueStrandedFreeformNodes(canvas.nodes)
  if (!rescued) return
  project.setCanvas({ ...canvas, nodes: rescued })
}

function addFreeform(type: 'imageGen' | 'videoGen' | 'audioGen') {
  if (!project.current) return
  pullStrandedFreeformIntoView()
  const all = project.current.canvas?.nodes ?? []
  const count = all.filter((n) => n.type === type).length + 1
  const id = `${type}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  const upstream = ctxMenu.value?.linkSide === 'prev'
  const anchorId = ctxMenu.value?.onNode ? ctxMenu.value.nodeId : undefined
  const anchor = anchorId ? all.find((node) => node.id === anchorId) : undefined
  const inheritsSource = !upstream && type !== 'audioGen' && canvasNodeProducesImage(anchor)
  const pos = nextFreeformPosition(all, {
    source: anchor,
    click: ctxMenu.value?.flow,
    place: upstream ? 'before' : 'after'
  })
  project.addCanvasNode({
    id,
    type,
    position: { x: pos.x, y: pos.y },
    data: {
      label: type === 'imageGen' ? translate('canvasContext.imageN', { count }) : type === 'audioGen' ? translate('canvasContext.audioN', { count }) : translate('canvasContext.videoN', { count }),
      prompt: anchor && project.current ? carryTextFromNode(project.current, anchor) : '',
      referenceAssetIds: [],
      referenceSourceNodeIds: inheritsSource && anchorId ? [anchorId] : [],
      duration: 8,
      aspectRatio: type === 'videoGen' ? undefined : project.current.settings.aspectRatio,
      ...(type === 'videoGen'
        ? {
            videoModel: 'h3' as const,
            videoResolution: project.current.settings.defaultVideoResolution || '768p'
          }
        : {})
    },
    status: 'idle'
  })
  if (upstream && anchorId && type === 'imageGen') {
    appendCanvasReferenceSource(project.current, anchorId, id)
  }
  if (anchorId && project.current.canvas) {
    const source = upstream ? id : anchorId
    const target = upstream ? anchorId : id
    const edge = {
      id: `e-${source}-${target}-in`,
      source,
      target,
      sourceHandle: 'out',
      targetHandle: 'in'
    }
    project.setCanvas({
      ...project.current.canvas,
      edges: [...project.current.canvas.edges.filter((item) => item.id !== edge.id), edge]
    })
  }
  selectedId.value = id
  closeCtxMenu()
  toast.success(type === 'videoGen' ? translate('canvasContext.videoAdded') : type === 'audioGen' ? translate('canvasContext.audioAdded') : translate('canvasContext.imageAdded'))
  nextTick(() => {
    fitView({ nodes: [id], padding: 0.35, duration: 280 })
  })
}

function addLinkedText() {
  if (!project.current) return
  const anchorId = ctxMenu.value?.onNode ? ctxMenu.value.nodeId : undefined
  const anchor = anchorId ? project.current.canvas?.nodes.find((node) => node.id === anchorId) : undefined
  const nodes = project.current.canvas?.nodes ?? []
  const pos = anchor
    ? nextFreeformPosition(nodes, { source: anchor, place: 'before', span: 460 })
    : (ctxMenu.value?.flow ?? { x: 120, y: 120 })
  const carried = anchor ? carryTextFromNode(project.current, anchor) : ''
  const script = project.current.script
  if (script && !script.content.trim() && carried) {
    project.setScript({ ...script, content: carried })
  } else if (
    anchor &&
    script?.content.trim() &&
    !carried &&
    (anchor.type === 'imageGen' || anchor.type === 'videoGen' || anchor.type === 'audioGen')
  ) {
    project.setCanvasNodePrompt(anchor.id, script.content.trim().slice(0, 8000))
  }
  const existing = nodes.find((node) => node.type === 'script')
  const scriptId = existing?.id || 'script'
  if (!existing) {
    project.addCanvasNode({
      id: scriptId,
      type: 'script',
      position: pos,
      data: {
        label: project.current.script?.topic || project.current.name || translate('studioUpdate.script'),
        width: 460,
        height: 720,
        kind: 'scriptDoc'
      },
      status: 'idle'
    })
  } else {
    existing.position = { x: pos.x, y: pos.y }
  }
  if (anchorId && project.current.canvas) {
    const edge = {
      id: `e-${scriptId}-${anchorId}-in`,
      source: scriptId,
      target: anchorId,
      sourceHandle: 'out',
      targetHandle: 'in'
    }
    const linked = project.current.canvas.edges.some((item) => item.source === scriptId && item.target === anchorId)
    project.setCanvas({
      ...project.current.canvas,
      edges: linked ? project.current.canvas.edges : [...project.current.canvas.edges, edge]
    })
  }
  selectedId.value = scriptId
  closeCtxMenu()
  toast.success(existing ? translate('canvasContext.textConnected') : translate('canvasContext.textAdded'))
  nextTick(() => fitView({ nodes: [scriptId], padding: 0.35, duration: 280 }))
}

function addCompose() {
  if (!project.current) return
  const anchorId = ctxMenu.value?.onNode ? ctxMenu.value.nodeId : undefined
  const anchor = anchorId ? project.current.canvas?.nodes.find((node) => node.id === anchorId) : undefined
  const nodes = project.current.canvas?.nodes ?? []
  let compose = [...nodes].reverse().find((node) => node.type === 'compose')
  const created = !compose
  if (!compose) {
    const pos = anchor
      ? nextFreeformPosition(nodes, { source: anchor, place: 'after' })
      : (ctxMenu.value?.flow ?? { x: 120, y: 120 })
    const id = `compose_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
    project.addCanvasNode({
      id,
      type: 'compose',
      position: pos,
      data: { label: translate('canvasContext.compose') },
      status: 'idle'
    })
    compose = project.current.canvas?.nodes.find((node) => node.id === id)
  }
  if (!compose) return
  if (anchorId && project.current.canvas) {
    const edge = {
      id: `e-${anchorId}-${compose.id}-in`,
      source: anchorId,
      target: compose.id,
      sourceHandle: 'out',
      targetHandle: 'in'
    }
    const linked = project.current.canvas.edges.some((item) => item.source === anchorId && item.target === compose?.id)
    if (!linked) {
      project.setCanvas({
        ...project.current.canvas,
        edges: [...project.current.canvas.edges, edge]
      })
    }
    toast.success(linked ? translate('canvasContext.videoInComposition') : created ? translate('canvasContext.compositionAdded') : translate('canvasContext.addedToComposition'))
  }
  selectedId.value = compose.id
  closeCtxMenu()
  const focusId = compose.id
  nextTick(() => fitView({ nodes: [focusId], padding: 0.35, duration: 280 }))
}

function addScriptNode() {
  if (!project.current) return
  const existing = project.current.canvas?.nodes.find((n) => n.type === 'script')
  if (existing) {
    selectedId.value = existing.id
    closeCtxMenu()
    toast.warn(translate('studio.scriptNodeExists'))
    return
  }
  const pos = ctxMenu.value?.flow ?? { x: 120, y: 120 }
  project.addCanvasNode({
    id: 'script',
    type: 'script',
    position: pos,
    data: {
      label: project.current.script?.topic || project.current.name || translate('common.scripts'),
      width: 460,
      height: 720,
      kind: 'scriptDoc'
    },
    status: 'idle'
  })
  selectedId.value = 'script'
  closeCtxMenu()
}

function addPipelineEntity(kind: 'subject' | 'scene' | 'shot' | 'prop') {
  if (!project.current) return
  const flow = ctxMenu.value?.flow ?? { x: 120, y: 120 }
  const before = new Set((project.current.canvas?.nodes ?? []).map((n) => n.id))
  const stamp = Date.now().toString(36)
  let selectId = ''
  if (kind === 'subject') {
    const n = (project.current.subjects ?? []).length + 1
    const id = `sub_${stamp}`
    project.setSubjects([
      ...(project.current.subjects ?? []),
      { id, name: translate('studio.characterName', { p0: n }), kind: 'person', description: '' }
    ])
    selectId = `subject:${id}`
  } else if (kind === 'prop') {
    const n = (project.current.props ?? []).length + 1
    const id = `prop_${stamp}`
    project.setProps([
      ...(project.current.props ?? []),
      { id, name: translate('studio.propName', { p0: n }), description: '' }
    ])
    selectId = `prop:${id}`
  } else if (kind === 'scene') {
    const n = (project.current.scenes ?? []).length + 1
    const id = `scn_${stamp}`
    project.setScenes([
      ...(project.current.scenes ?? []),
      { id, name: translate('studio.sceneName', { p0: n }), description: '' }
    ])
    selectId = `scene:${id}`
  } else {
    const shots = project.current.shots
    const n = shots.length + 1
    const id = `shot_${stamp}`
    const shot: Shot = {
      id,
      index: shots.length,
      title: translate('common.shotNumber', { p0: n }),
      visualPrompt: '',
      audioDescription: '',
      voiceover: '',
      duration: project.current.settings.defaultShotDuration || 5,
      cameraMovement: 'static',
      status: 'draft'
    }
    project.setShots([...shots, shot])
    selectId = `shotImage:${id}`
  }
  project.setCanvas(rebuildCanvasGraph(project.current, true))
  const groupId =
    kind === 'subject' ? 'group-subjects' : kind === 'prop' ? 'group-props' : kind === 'scene' ? 'group-scenes' : 'group-shots'
  if (project.current.canvas && !before.has(groupId)) {
    project.setCanvas({
      ...project.current.canvas,
      nodes: project.current.canvas.nodes.map((node) =>
        node.id === groupId ? { ...node, position: flow } : node
      )
    })
  }
  selectedId.value = selectId
  closeCtxMenu()
}

const creatingCanvas = ref(false)
const renaming = ref(false)
const nameInput = ref('')

function startRename() {
  renaming.value = true
  nameInput.value = project.current?.name || ''
}
function commitRename() {
  const name = nameInput.value.trim()
  if (project.current && name) {
    project.current.name = name
    project.current.updatedAt = Date.now()
    project.save()
  }
  renaming.value = false
}

async function newCanvas() {
  if (creatingCanvas.value) return
  creatingCanvas.value = true
  try {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const label = translate('canvasContext.newProjectName', { date: `${now.getMonth() + 1}-${now.getDate()} ${pad(now.getHours())}:${pad(now.getMinutes())}` })
    const p = await project.createNamed(label)
    p.pipelineMode = 'standard'
    p.script = {
      id: 's_' + Date.now().toString(36),
      topic: label,
      content: '',
      keywords: [],
      style: 'cinematic',
      aspectRatio: '16:9',
      shotDuration: 5,
      createdAt: Date.now()
    }
    project.setScript(p.script)
    project.setAspectRatio('16:9')
    await project.save()
    selectedId.value = null
    toast.success(translate('studioUpdate.canvasCreated'))
  } catch (e: any) {
    toast.error(e?.message || translate('studioUpdate.canvasCreateFailed'))
  } finally {
    creatingCanvas.value = false
  }
}

async function openFolder() {
  const dir = project.current?.folderPath
  if (dir && isDesktop()) await desktop().openPath(dir)
}

function goClassic() {
  router.push('/script')
}
</script>

<template>
  <div class="studio">
    <header class="bar">
      <button class="icon-btn" :title="$t('studio.backToProjects')" @click="router.push('/')">
        <CanvasToolbarIcon name="back" />
      </button>
      <input
        v-if="renaming"
        v-model="nameInput"
        class="name-input nodrag"
        @keydown.enter="runEnterShortcut($event, commitRename)"
        @keydown.escape="renaming = false"
        @blur="commitRename"
        autofocus
      />
      <button v-else class="project-name nodrag" type="button" :title="$t('canvasContext.rename')" @click="startRename">
        {{ project.current?.name || $t('canvasContext.canvas') }}
      </button>
      <span class="dim">{{
        $t('studio.counts', { p0: project.current?.shots.length || 0, p1: project.current?.canvas?.nodes.length || 0 })
      }}</span>
      <span v-if="project.current?.folderPath" class="dim path" :title="project.current.folderPath">
        {{ project.current.folderPath }}
      </span>
      <div class="spacer" />
      <button class="icon-btn" :title="$t('studio.guide')" @click="guideOpen = true">
        <span class="guide-mark">?</span>
      </button>
      <button
        class="bulk-optimize-btn"
        type="button"
        :disabled="optimizingAllVideos"
        :title="$t('studio.optimizeAllHint')"
        @click="optimizeAllVideoPrompts"
      >
        <CanvasToolbarIcon name="sparkles" :size="16" />
        {{ optimizingAllVideos ? $t('studio.optimizing', { p0: optimizeAllProgress }) : $t('studio.optimizeAll') }}
      </button>
      <button
        class="icon-btn"
        :class="{ on: agentOpen }"
        :title="agentOpen ? $t('studio.closeChat') : $t('studio.openAgent')"
        @click="agentOpen = !agentOpen"
      >
        <CanvasToolbarIcon name="assistant" />
      </button>
      <button class="icon-btn" :title="$t('studio.rearrange')" @click="relayout">
        <CanvasToolbarIcon name="layout" />
      </button>
      <button
        class="icon-btn"
        :class="{ on: rightOpen }"
        :title="rightOpen ? $t('studio.closeRightPanel') : $t('studio.openRightPanel')"
        @click="rightOpen = !rightOpen"
      >
        <CanvasToolbarIcon name="panel" />
      </button>
    </header>
    <div class="body">
      <nav class="side-rail" :aria-label="$t('studioUpdate.canvasNavigation')">
        <button type="button" :title="$t('studioUpdate.newCanvas')" :disabled="creatingCanvas" @click="newCanvas">
          <CanvasToolbarIcon name="newCanvas" :size="18" />
        </button>
        <button type="button" :title="$t('studioUpdate.script')" @click="router.push('/scripts')">
          <CanvasToolbarIcon name="script" :size="18" />
        </button>
        <button type="button" :title="$t('common.classicWorkflow')" @click="goClassic">
          <CanvasToolbarIcon name="steps" :size="18" />
        </button>
        <div class="rail-bottom">
          <button
            v-if="isDesktop()"
            type="button"
            :title="$t('common.openFolder')"
            :disabled="!project.current?.folderPath"
            @click="openFolder"
          >
            <CanvasToolbarIcon name="folder" :size="18" />
          </button>
          <ThemeToggle />
          <button type="button" :title="$t('studioUpdate.settings')" @click="openSettings">
            <CanvasToolbarIcon name="settings" :size="18" />
          </button>
        </div>
      </nav>
      <CanvasGuide
        v-if="guideOpen"
        :agent-open="agentOpen"
        :agent-width="agentWidth"
        :right-width="rightOpen ? 300 : 0"
        @done="dismissGuide"
      />
      <div
        v-if="agentOpen"
        class="agent-shell"
        :class="{ resizing: resizingAgent }"
        :style="{ width: `${agentWidth}px` }"
      >
        <AgentChat :selected-node="selected" />
        <div
          class="agent-resizer"
          role="separator"
          :aria-label="$t('studio.resizeAgent')"
          aria-orientation="vertical"
          :aria-valuemin="AGENT_MIN_WIDTH"
          :aria-valuemax="maxAgentWidth()"
          :aria-valuenow="agentWidth"
          tabindex="0"
          :title="$t('studio.dragResize')"
          @pointerdown="startAgentResize"
          @keydown.left.prevent="nudgeAgentWidth(-24)"
          @keydown.right.prevent="nudgeAgentWidth(24)"
          @dblclick="agentWidth = 440; persistAgentWidth()"
        />
      </div>
      <div class="flow-wrap">
        <VueFlow
          :nodes="flowNodes"
          :edges="flowEdges"
          :node-types="(nodeTypes as any)"
          :default-viewport="project.current?.canvas?.viewport"
          :min-zoom="0.2"
          :max-zoom="2"
          selection-key-code="Space"
          :selection-mode="SelectionMode.Partial"
          :pan-activation-key-code="null"
          fit-view-on-init
          @node-click="onNodeClick"
          @pane-click="selectionMenu = null; selectionIds = []"
          @selection-end="onBoxSelect"
          @pane-context-menu="openCtxMenu"
          @node-context-menu="openCtxMenu"
        >
          <Controls position="bottom-left" :show-interactive="false" />
        </VueFlow>
        <div v-if="!project.current?.canvas?.nodes.length" class="empty-hint">
          {{ $t('canvasContext.canvasIntro') }}
        </div>
      </div>
      <Teleport to="body">
        <div
          v-if="selectionMenu"
          class="ctx-mask"
          @click="selectionMenu = null"
          @contextmenu.prevent="selectionMenu = null"
        />
        <div
          v-if="selectionMenu"
          class="ctx-menu"
          :style="{ left: `${selectionMenu.x}px`, top: `${selectionMenu.y}px` }"
          @mousedown.stop
        >
          <button
            v-for="action in selectionMenu.actions"
            :key="action.id"
            type="button"
            @mousedown.prevent.stop="runSelectionAction(action.id)"
          >
            {{ action.label }}
          </button>
          <div v-if="selectionMenu.actions.length" class="ctx-sep" />
          <button type="button" class="danger" @mousedown.prevent.stop="deleteSelection">{{ $t('common.delete') }}</button>
        </div>
        <div
          v-if="ctxMenu"
          class="ctx-mask"
          @click="closeCtxMenu"
          @contextmenu.prevent="openCtxMenu"
        />
        <div
          v-if="ctxMenu"
          class="ctx-menu"
          :style="{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }"
          @mousedown.stop
        >
          <template v-if="ctxMenu.linkOnly">
            <button
              v-if="ctxMenu.links?.includes('script')"
              type="button"
              @mousedown.prevent.stop="addLinkedText"
            >
              <CtxMenuIcon name="script" />
              {{ $t('canvasContext.textNode') }}
            </button>
            <button
              v-if="ctxMenu.links?.includes('imageGen')"
              type="button"
              @mousedown.prevent.stop="addFreeform('imageGen')"
            >
              <CtxMenuIcon name="image" />
              {{ $t('canvasContext.imageNode') }}
            </button>
            <button
              v-if="ctxMenu.links?.includes('videoGen')"
              type="button"
              @mousedown.prevent.stop="addFreeform('videoGen')"
            >
              <CtxMenuIcon name="video" />
              {{ $t('canvasContext.videoNode') }}
            </button>
            <button
              v-if="ctxMenu.links?.includes('audioGen')"
              type="button"
              @mousedown.prevent.stop="addFreeform('audioGen')"
            >
              <CtxMenuIcon name="audio" />
              {{ $t('canvasContext.audioNode') }}
            </button>
            <button
              v-if="ctxMenu.links?.includes('compose')"
              type="button"
              @mousedown.prevent.stop="addCompose"
            >
              <CtxMenuIcon name="compose" />
              {{ $t('canvasContext.composeNode') }}
            </button>
          </template>
          <template v-else>
          <button type="button" @mousedown.prevent.stop="addFreeform('imageGen')">
            <CtxMenuIcon name="image" />
            {{ ctxMenu.nodeId ? $t('studio.appendImage') : $t('studio.addImage') }}
          </button>
          <button type="button" @mousedown.prevent.stop="addFreeform('videoGen')">
            <CtxMenuIcon name="video" />
            {{ ctxMenu.nodeId ? $t('studio.appendVideo') : $t('studio.addVideo') }}
          </button>
          <button type="button" @mousedown.prevent.stop="addFreeform('audioGen')">
            <CtxMenuIcon name="audio" />
            {{ ctxMenu.nodeId ? $t('canvasContext.appendAudio') : $t('canvasContext.addAudio') }}
          </button>
          <div class="ctx-sep" />
          <button type="button" @mousedown.prevent.stop="addScriptNode">
            <CtxMenuIcon name="script" />
            {{ ctxMenu.nodeId ? $t('studio.appendScript') : $t('studio.addScript') }}
          </button>
          <button type="button" @mousedown.prevent.stop="addPipelineEntity('subject')">
            <CtxMenuIcon name="character" />
            {{ ctxMenu.nodeId ? $t('studio.appendCharacter') : $t('studio.addCharacter') }}
          </button>
          <button type="button" @mousedown.prevent.stop="addPipelineEntity('prop')">
            <CtxMenuIcon name="prop" />
            {{ ctxMenu.nodeId ? $t('studio.appendProp') : $t('studio.addProp') }}
          </button>
          <button type="button" @mousedown.prevent.stop="addPipelineEntity('scene')">
            <CtxMenuIcon name="scene" />
            {{ ctxMenu.nodeId ? $t('studio.appendScene') : $t('studio.addScene') }}
          </button>
          <button type="button" @mousedown.prevent.stop="addPipelineEntity('shot')">
            <CtxMenuIcon name="shot" />
            {{ ctxMenu.nodeId ? $t('studio.appendStoryboard') : $t('studio.addStoryboard') }}
          </button>
          <template v-if="ctxMenu.onNode && (canDuplicate(ctxMenu.nodeId) || canDeleteNode(ctxMenu.nodeId))">
            <div class="ctx-sep" />
            <button
              v-if="canDuplicate(ctxMenu.nodeId)"
              type="button"
              @mousedown.prevent.stop="duplicateNode(ctxMenu.nodeId)"
            >
              <CtxMenuIcon name="duplicate" />
              {{ $t('studio.copyNode') }}
            </button>
            <button
              v-if="canDeleteNode(ctxMenu.nodeId)"
              type="button"
              class="danger"
              @mousedown.prevent.stop="deleteCtxNode(ctxMenu.nodeId)"
            >
              <CtxMenuIcon name="delete" />
              {{ $t('studio.deleteNode') }}
            </button>
          </template>
          </template>
        </div>
      </Teleport>
      <aside v-if="rightOpen" class="dock">
        <div class="dock-title">{{ $t('studio.node') }}</div>
        <NodeInspector :node="selected" />
      </aside>
    </div>
  </div>
</template>

<style scoped>
.studio {
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
  background: var(--color-bg-0);
  min-width: 0;
}
.bar {
  height: 46px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-bg-1);
  font-size: 13px;
  min-width: 0;
  -webkit-app-region: drag;
  app-region: drag;
}
.project-name, .name-input {
  -webkit-app-region: no-drag;
  app-region: no-drag;
  max-width: 280px;
  border: none;
  background: transparent;
  color: var(--color-text-1);
  font: inherit;
  font-weight: 650;
}
.project-name {
  padding: 4px 6px;
  border-radius: 4px;
  cursor: text;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.project-name:hover { background: rgba(255, 255, 255, 0.06); }
.name-input { width: 220px; padding: 4px 6px; border-radius: 6px; background: var(--nb-bg-inset); outline: 1px solid var(--nb-line-3); }
.bar .dim {
  color: var(--color-text-4);
  font-size: 11px;
}
.bar .path {
  max-width: 160px;
  min-width: 0;
  flex-shrink: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.spacer {
  flex: 1;
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--color-text-2);
  flex-shrink: 0;
  cursor: pointer;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}
.icon-btn svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.icon-btn:hover {
  background: var(--color-bg-3);
  color: var(--color-text-1);
}
.icon-btn.on {
  background: var(--color-bg-3);
  color: var(--color-accent);
}
.mode-switch-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border: 1px solid rgba(126, 180, 255, 0.42);
  border-radius: 7px;
  background: linear-gradient(135deg, rgba(126, 180, 255, 0.18), rgba(167, 139, 250, 0.14));
  color: #cbd8ff;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  -webkit-app-region: no-drag;
  app-region: no-drag;
  transition: all 0.15s;
}
.mode-switch-btn svg {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.mode-switch-btn em {
  font-style: normal;
  opacity: 0.7;
}
.mode-switch-btn:hover {
  border-color: rgba(126, 180, 255, 0.75);
  background: linear-gradient(135deg, rgba(126, 180, 255, 0.28), rgba(167, 139, 250, 0.2));
  color: #eaf0ff;
}
.script-lib-btn {
  border-color: rgba(167, 139, 250, 0.5);
  background: linear-gradient(135deg, rgba(167, 139, 250, 0.2), rgba(126, 180, 255, 0.14));
  color: #ddd6fe;
}
.script-lib-btn:hover {
  border-color: rgba(167, 139, 250, 0.85);
  background: linear-gradient(135deg, rgba(167, 139, 250, 0.34), rgba(126, 180, 255, 0.22));
  color: #f3efff;
}
.bulk-optimize-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--nb-ai-line);
  border-radius: 8px;
  background: var(--nb-ai-soft);
  color: var(--nb-ai);
  font-size: 11px;
  white-space: nowrap;
  transition: background 0.18s ease, color 0.18s ease;
  -webkit-app-region: no-drag;
  app-region: no-drag;
}
.bulk-optimize-btn:hover:not(:disabled) {
  background: rgba(125, 140, 255, 0.2);
  color: #d5dbff;
}
.bulk-optimize-btn:disabled { opacity: .65; cursor: wait; }
.empty-hint {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  color: var(--color-text-4);
  font-size: 13px;
  letter-spacing: 0.04em;
}
.ctx-mask {
  position: fixed;
  inset: 0;
  z-index: 9000;
}
.ctx-menu {
  position: fixed;
  z-index: 9001;
  min-width: 200px;
  padding: 6px;
  border-radius: 10px;
  border: 1px solid var(--color-border);
  background: var(--color-bg-1);
  box-shadow: var(--shadow-lg);
}
.ctx-menu button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  margin: 0;
  padding: 7px 10px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--color-text-1);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.ctx-menu button svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
  color: var(--color-text-3);
}
.ctx-menu button:hover {
  background: var(--color-fill);
}
.ctx-menu button:hover svg {
  color: var(--color-accent);
}
.ctx-menu button.danger {
  color: var(--color-error, #f87171);
}
.ctx-menu button.danger svg {
  color: var(--color-error, #f87171);
}
.ctx-menu button.danger:hover {
  background: rgba(248, 113, 113, 0.12);
}
.ctx-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--color-border);
}
.dock {
  width: 300px;
  flex-shrink: 0;
  border-left: 1px solid var(--color-border);
  background: var(--color-bg-1);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.dock-title {
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
  font-size: 12px;
  padding: 10px;
  color: var(--color-text-1);
  font-weight: 600;
}
.dock :deep(.insp) {
  width: auto;
  border-left: none;
  flex: 1;
  min-height: 0;
}
.body {
  flex: 1;
  display: flex;
  min-height: 0;
  position: relative;
}
.side-rail {
  width: 46px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 8px 0;
  border-right: 1px solid var(--color-border);
  background: var(--color-bg-1);
  z-index: 5;
}
.side-rail button {
  width: 32px;
  height: 32px;
  margin: 0;
  padding: 0;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--color-text-2);
  cursor: pointer;
}
.side-rail button:hover:not(:disabled) {
  background: var(--color-bg-3);
  color: var(--color-text-1);
}
.side-rail button:disabled {
  opacity: 0.35;
  cursor: default;
}
.rail-bottom {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.guide-mark {
  display: grid;
  place-items: center;
  width: 17px;
  height: 17px;
  border: 1.4px solid currentColor;
  border-radius: 50%;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
}
.agent-shell {
  position: relative;
  flex: 0 0 auto;
  min-width: 300px;
  max-width: min(760px, calc(100vw - 360px));
  min-height: 0;
  z-index: 4;
}
.agent-shell :deep(.agent) {
  width: 100%;
  height: 100%;
  border-right: none;
}
.agent-resizer {
  position: absolute;
  top: 0;
  right: -5px;
  bottom: 0;
  width: 10px;
  z-index: 8;
  cursor: col-resize;
  touch-action: none;
  outline: none;
}
.agent-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 4px;
  width: 2px;
  background: transparent;
  transition: background 0.15s ease, box-shadow 0.15s ease;
}
.agent-resizer:hover::after,
.agent-resizer:focus-visible::after,
.agent-shell.resizing .agent-resizer::after {
  background: var(--color-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 16%, transparent);
}
.flow-wrap {
  flex: 1;
  min-width: 0;
  position: relative;
}
.flow-wrap :deep(.vue-flow) {
  background-color: var(--nb-void);
  background-image:
    radial-gradient(1000px 560px at 30% 10%, var(--nb-accent-wash), transparent 60%),
    radial-gradient(circle, var(--nb-grid-dot) 1px, transparent 1.2px),
    linear-gradient(var(--nb-grid-line-2) 1px, transparent 1px),
    linear-gradient(90deg, var(--nb-grid-line-2) 1px, transparent 1px);
  background-size: auto, 24px 24px, 120px 120px, 120px 120px;
  background-repeat: no-repeat, repeat, repeat, repeat;
}
.flow-wrap :deep(.vue-flow__pane),
.flow-wrap :deep(.vue-flow__viewport) {
  background: transparent;
}
.flow-wrap :deep(.vue-flow__controls) {
  display: flex;
  flex-direction: row;
  gap: 2px;
  margin: 16px;
  padding: 4px;
  border-radius: 14px;
  border: 1px solid var(--nb-line-3);
  background: var(--nb-bg-2) !important;
  color: var(--nb-t2);
  color-scheme: inherit;
  box-shadow: var(--nb-e2, var(--shadow-md));
  backdrop-filter: blur(14px);
}
.flow-wrap :deep(.vue-flow__controls-button) {
  width: 30px;
  height: 30px;
  padding: 0;
  border: none !important;
  border-bottom: none !important;
  border-radius: 8px;
  background: transparent !important;
  color: var(--nb-t2);
  color-scheme: inherit;
  appearance: none;
  box-sizing: border-box;
}
.flow-wrap :deep(.vue-flow__controls-button svg),
.flow-wrap :deep(.vue-flow__controls-button svg path) {
  max-width: 14px;
  max-height: 14px;
  fill: currentColor !important;
}
.flow-wrap :deep(.vue-flow__controls-button:hover) {
  background: var(--nb-bg-3) !important;
  color: var(--nb-t1);
}
.flow-wrap :deep(.vue-flow__controls-button:hover svg),
.flow-wrap :deep(.vue-flow__controls-button:hover svg path) {
  fill: currentColor !important;
}
.flow-wrap :deep(.vue-flow__controls-button:disabled) {
  opacity: 0.35;
}
.flow-wrap :deep(.vue-flow__handle) {
  width: 1px !important;
  height: 1px !important;
  min-width: 0 !important;
  min-height: 0 !important;
  background: transparent !important;
  border: none !important;
  opacity: 0 !important;
  pointer-events: none !important;
}
.flow-wrap :deep(.vue-flow__pane.selection .vue-flow__node) {
  pointer-events: none;
}
.flow-wrap:has(.vue-flow__node.selected ~ .vue-flow__node.selected) :deep(.vue-flow__node .toolbar-wrap),
.flow-wrap:has(.vue-flow__node.selected ~ .vue-flow__node.selected) :deep(.vue-flow__node .prompt),
.flow-wrap:has(.vue-flow__node.selected ~ .vue-flow__node.selected) :deep(.vue-flow__node .anode .panel) {
  display: none;
}
.flow-wrap :deep(.vue-flow__node:hover:not(.vue-flow__node-groupFrame)) {
  z-index: 12 !important;
}
.flow-wrap :deep(.vue-flow__node) {
  overflow: visible !important;
  padding: 0;
  background: transparent;
  border: none;
  box-shadow: none;
}
.flow-wrap :deep(.vue-flow__node.selected) {
  z-index: 12 !important;
  outline: 1px solid var(--nb-accent);
  outline-offset: 3px;
  border-radius: 10px;
}
.flow-wrap :deep(.vue-flow__node.selected:has(.toolbar > .more)) {
  z-index: 13 !important;
}
.flow-wrap :deep(.vue-flow__node-groupFrame) {
  overflow: visible !important;
  margin: 0;
  width: auto;
  height: auto;
}
.flow-wrap :deep(.vue-flow__node-subject),
.flow-wrap :deep(.vue-flow__node-subjectProps),
.flow-wrap :deep(.vue-flow__node-scene),
.flow-wrap :deep(.vue-flow__node-sceneProps),
.flow-wrap :deep(.vue-flow__node-shotBoard),
.flow-wrap :deep(.vue-flow__node-shotImage),
.flow-wrap :deep(.vue-flow__node-shotVideo),
.flow-wrap :deep(.vue-flow__node-audio),
.flow-wrap :deep(.vue-flow__node-export),
.flow-wrap :deep(.vue-flow__node-final),
.flow-wrap :deep(.vue-flow__node-imageGen),
.flow-wrap :deep(.vue-flow__node-videoGen),
.flow-wrap :deep(.vue-flow__node-audioGen),
.flow-wrap :deep(.vue-flow__node-compose) {
  width: auto;
  height: auto;
}
.flow-wrap :deep(.vue-flow__edge-path),
.flow-wrap :deep(.vue-flow__connection-path) {
  stroke: var(--nb-edge) !important;
  stroke-width: 1.8 !important;
  transition: stroke 0.16s ease, stroke-width 0.16s ease, filter 0.16s ease;
}
.flow-wrap :deep(.vue-flow__edge.pipe-edge:hover),
.flow-wrap :deep(.vue-flow__edge:hover) {
  z-index: 20;
}
.flow-wrap :deep(.vue-flow__edge:hover .vue-flow__edge-path) {
  stroke: var(--nb-accent) !important;
  stroke-width: 2.2 !important;
  filter: drop-shadow(0 0 4px var(--nb-accent-glow));
}
.flow-wrap :deep(.vue-flow__edge .vue-flow__edgeupdater),
.flow-wrap :deep(.vue-flow__edge-interaction) {
  stroke-width: 28px;
  stroke: transparent;
}
.flow-wrap :deep(.vue-flow__connection-line) {
  stroke: var(--nb-accent) !important;
  stroke-width: 1.4 !important;
}
</style>
