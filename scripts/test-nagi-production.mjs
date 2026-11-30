import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { transform } from 'esbuild'
import { createPinia, setActivePinia } from 'pinia'
import { createServer } from 'vite'

const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true, value: { getItem: () => null, setItem() {} }
})
globalThis.window = { addEventListener() {} }

const vite = await createServer({
  configFile: false,
  envFile: false,
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  server: { middlewareMode: true, hmr: false }
})
after(async () => {
  await vite.close()
  delete globalThis.window
  delete globalThis.localStorage
  if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
})

const { buildTimelineFromShots, buildTimelineCaptionCues, clipAudioSelection, restoreMinimumLipSyncClips, resolveExportCaptionCues } =
  await vite.ssrLoadModule('/src/utils/timeline.ts')
const { useProjectStore } = await vite.ssrLoadModule('/src/stores/project.ts')
const { useSettingsStore } = await vite.ssrLoadModule('/src/stores/settings.ts')
const { getImageConfig } = await vite.ssrLoadModule('/src/services/ai/runtime.ts')
const { validateToolAction } = await vite.ssrLoadModule('/src/services/canvas/toolRegistry.ts')
const { recommendElevenLabsVoice } = await vite.ssrLoadModule('/src/services/ai/elevenLabsTts.ts')
const { translateShotDialogue } = await vite.ssrLoadModule('/src/services/ai/dialogueTranslation.ts')

test('기존 LTX 영상의 후반 더빙은 원음을 끄고 일반 샷 환경음은 유지합니다', () => {
  const shots = [
    { id: 'dub', index: 0, duration: 6, voiceover: '나기: 待って！', audioMode: 'tts', videoAssetId: 'source', audioAssetId: 'spoken' },
    { id: 'ambient', index: 1, duration: 5, voiceover: '', audioMode: 'none', videoAssetId: 'wide' }
  ]
  const project = { shots, timeline: [], pipelineMode: 'standard' }
  project.timeline = buildTimelineFromShots(project)
  assert.equal(clipAudioSelection(project, project.timeline[0], true).keepSource, false)
  assert.equal(clipAudioSelection(project, project.timeline[1], true).keepSource, true)
  assert.equal(buildTimelineCaptionCues(project)[0].text, '待って！')
  project.captionSrt = '1\n00:00:00,000 --> 00:00:05,000\n나기: 待って！\n\n2\n00:00:06,000 --> 00:00:07,000\n장면 전환'
  assert.deepEqual(resolveExportCaptionCues(project, project.timeline, true).map((cue) => cue.text), ['待って！', '장면 전환'])
})

test('1초 미만의 립싱크 대사는 원래 자막 길이를 유지하고 영상 컷은 2초 이상 표시합니다', () => {
  const shot = {
    id: 'short', index: 0, duration: 6, voiceover: '나기：うん。', audioMode: 'ltx-lip-sync',
    videoAssetId: 'synced', lipSyncVideos: { synced: 0.8 }
  }
  const project = { shots: [shot], timeline: [] }
  project.timeline = buildTimelineFromShots(project)
  assert.equal(project.timeline[0].duration, 2)
  const legacy = { ...project, timeline: [{ ...project.timeline[0], duration: 0.8 }] }
  assert.equal(restoreMinimumLipSyncClips(legacy)[0].duration, 2)
  const edited = { ...legacy, timeline: [{ ...legacy.timeline[0], duration: 0.7, sourceIn: 0.1 }] }
  assert.equal(restoreMinimumLipSyncClips(edited), edited.timeline)
  assert.deepEqual(buildTimelineCaptionCues(project).map(({ start, end, text }) => ({ start, end, text })),
    [{ start: 0, end: 0.8, text: 'うん。' }])
})

test('영상 비율은 프로젝트 값을 따르며 명시한 노드 비율을 보존합니다', () => {
  setActivePinia(createPinia())
  const project = useProjectStore()
  project.create()
  project.current.shots = [
    { id: 'legacy', index: 0, duration: 5, title: 'A' },
    { id: 'pinned', index: 1, duration: 5, title: 'B' }
  ]
  project.syncCanvasFromProject()
  project.patchCanvasNode('shotVideo:legacy', { aspectRatio: '16:9' })
  project.patchCanvasNode('shotVideo:pinned', { aspectRatio: '16:9', aspectRatioOverride: true })
  project.setAspectRatio('21:9')
  const data = (id) => project.current.canvas.nodes.find((n) => n.id === 'shotVideo:' + id).data
  assert.equal(data('legacy').aspectRatio, undefined)
  assert.equal(data('pinned').aspectRatio, '16:9')
  assert.equal(project.current.settings.width, 1680)
})

test('프로젝트 이미지 연결은 앱 기본값이나 다른 프로젝트를 바꾸지 않습니다', () => {
  setActivePinia(createPinia())
  const settings = useSettingsStore()
  const project = useProjectStore()
  const appImage = settings.addImage({ name: 'Default', baseUrl: 'https://default.invalid', model: 'default' })
  const projectImage = settings.addImage({ name: 'Project', baseUrl: 'https://project.invalid', model: 'project' })
  settings.selectImage(appImage)
  project.create('A')
  project.setSettings({ imageProfileId: projectImage })
  assert.equal(getImageConfig().model, 'project')
  assert.equal(settings.config.activeImageId, appImage)
  project.create('B')
  assert.equal(getImageConfig().model, 'default')
})

test('내레이션 노드에 대한 대사 수정은 revise_shot으로 전달됩니다', () => {
  setActivePinia(createPinia())
  const project = useProjectStore()
  project.create()
  project.current.canvas.nodes.push({ id: 'audio:test', type: 'audio', data: { shotId: 'test' } })
  assert.deepEqual(validateToolAction({ tool: 'update_node', nodeId: 'audio:test', text: '나기: うん。' }),
    { tool: 'revise_shot', shotId: 'test', voiceover: '나기: うん。' })
})

test('추천은 대사 언어, 캐릭터 특징, 이미 배정된 목소리를 반영합니다', () => {
  const voices = [
    { id: 'english', name: 'Bright teen', languages: ['en', 'ja'], nativeLanguage: 'en', traits: 'female' },
    { id: 'calm', name: 'Low and Steady', languages: ['ja'], nativeLanguage: 'ja', traits: 'female middle-aged calm' },
    { id: 'bright', name: 'Bright Japanese', languages: ['ja'], nativeLanguage: 'ja', traits: 'female youthful' }
  ]
  assert.equal(recommendElevenLabsVoice('밝고 명랑한 10대 소녀', voices, undefined, 'ja')?.id, 'bright')
  assert.equal(recommendElevenLabsVoice('밝고 명랑한 10대 소녀', voices, new Set(['bright']), 'ja')?.id, 'calm')
})

test('대사 번역은 언어를 지정하고 원문과 화자 라벨을 보존하며 손상된 결과를 거부합니다', async (context) => {
  setActivePinia(createPinia())
  useSettingsStore().addLlm({ name: 'Fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'fixture', model: 'fixture' })
  const shots = [{ id: 'shot', voiceover: '나기: 기다려!\n하루: 응.' }]
  let voiceover = '나기：待って！\n하루：うん。'
  context.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { messages } = JSON.parse(init.body)
    assert.match(messages[0].content, /Japanese/)
    assert.deepEqual(JSON.parse(messages[1].content), shots)
    return Response.json({ choices: [{ message: { content: JSON.stringify({ shots: [{ id: 'shot', voiceover }] }) } }] })
  })
  assert.equal((await translateShotDialogue(shots, 'ja')).get('shot'), voiceover)
  assert.equal(shots[0].voiceover, '나기: 기다려!\n하루: 응.')
  voiceover = 'Nagi：待って！\n하루：うん。'
  await assert.rejects(translateShotDialogue(shots, 'ja'), /speaker labels/)
})

test('같은 프로젝트와 장면의 병렬 기준 이미지 요청은 하나로 합치고 실패 후 재시도할 수 있습니다', async () => {
  const source = readFileSync('src/services/canvas/runner.ts', 'utf8')
  const start = source.indexOf('const pendingScenePlates =')
  const end = source.indexOf('async function renderScenePlate(', start)
  assert.ok(start >= 0 && end > start)
  const compiled = await transform(
    `export function fixture(useProjectStore, renderScenePlate) { ${source.slice(start, end).replace('export function generateScenePlate', 'function generateScenePlate')} return generateScenePlate }`,
    { loader: 'ts', format: 'esm' }
  )
  const { fixture } = await import('data:text/javascript;base64,' + Buffer.from(compiled.code).toString('base64'))
  let calls = 0
  const project = { current: { id: 'a' } }
  const run = fixture(() => project, async () => {
    if (++calls === 1) throw new Error('fixture failure')
    return calls
  })
  const scene = { id: 'bridge' }
  const first = run(scene)
  assert.equal(run(scene), first)
  await assert.rejects(first, /fixture failure/)
  const retry = run(scene)
  project.current = { id: 'b' }
  assert.notEqual(run(scene), retry)
  assert.equal(await retry, 2)
  assert.equal(calls, 3)
})
