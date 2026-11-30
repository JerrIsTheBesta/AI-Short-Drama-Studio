import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { build, transform } from 'esbuild'

const { outputFiles: [ltx] } = await build({ entryPoints: ['src/services/ai/ltxOptions.ts'], bundle: true, write: false, format: 'esm' })
const { ltxGenerationAspect } = await import('data:text/javascript;base64,' + Buffer.from(ltx.contents).toString('base64'))

const DRAW_THINGS_PROVIDER = 'draw-things'
const source = readFileSync(new URL('../src/services/canvas/runner.ts', import.meta.url), 'utf8')
const start = source.indexOf('async function prepareLtxShotStart(')
const end = source.indexOf('  if (!(shot.compiledVideoPrompt', start)
assert.ok(start >= 0 && end > start)
const { code } = await transform(
  `export function createRunner(deps) {
    const { useProjectStore, useAssetsStore, refreshShot, canvasVideoNodeForShot, videoProfileById,
      canvasVideoModelForShot, isLtxTask, isLtxProfile, shotNodeAspect, tryLoadRefImageBlob,
      ltxGenerationAspect, getAIMode, getVideoConfig, isLtxDesktop, isDesktop, desktop, ltxDesktopError,
      getImageConfig, resolveImageAdapter, collectFrameRefBlobs, renderShotFrame, ensureNotCancelled,
      translate, aspectToSize, canvasVideoResolutionForShot, shotVideoAudio, generateVideo,
      setActiveProjectDir, nearestVideoDuration, videoDurationCapability, ltxShotSpeechTooFast,
      ltxShotPrompt, resolveShotSpeakerVoice, DRAW_THINGS_PROVIDER, openAiLipSyncLines, getTtsConfig,
      subjectsForShot, ltxLipSyncSpeaker, ltxLipSyncPrompt, generateSpeech, joinLipSyncWavs,
      ltxDesktopAudioMax, ltxDesktopAudioResolution, ltxLipSyncFramePrompt, sceneForShot } = deps
    ${source.slice(start, end).replace('export async function generateShotVideo', 'async function generateShotVideo')}
    }
    return generateShotVideo
  }`,
  { loader: 'ts', format: 'esm' }
)
const { createRunner } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))

function fixture({ firstFrameAssetId, imageAssetId, videoTaskId, imageKey = 'fixture', imageProvider, imageModel = 'fixture-model', lipSync = false, aspect = '9:16', checkResult } = {}) {
  const image = new Blob(['frame'])
  const wide = new Blob(['wide keyframe'])
  const speaker = { id: 'speaker', name: 'Minji' }
  const events = []
  const stored = new Map([['generated', image], ['existing', image], ['wide', wide]])
  const shot = { id: 'shot', index: 0, visualPrompt: 'Street scene', duration: 12, audioMode: lipSync ? 'ltx-lip-sync' : undefined, firstFrameAssetId, imageAssetId, videoTaskId }
  const project = {
    current: { id: 'p', subjects: [speaker, { id: 'other' }] },
    async checkShotLipSync() { return true },
    shotLipSyncLimit() { return 20 },
    updateShot(_id, patch) {
      Object.assign(shot, patch)
      if (patch.firstFrameAssetId) events.push('assign start')
    },
    async save() { events.push('save') },
    assignShotVideo() {},
    patchCanvasNode() {}
  }
  const node = { id: 'shotVideo:shot', data: {} }
  const run = createRunner({
    useProjectStore: () => project,
    useAssetsStore: () => ({ async add() { return { id: 'mp4' } } }),
    refreshShot: () => ({ ...shot }),
    canvasVideoNodeForShot: () => node,
    videoProfileById: () => ({ id: 'ltx', provider: 'ltx-desktop' }),
    canvasVideoModelForShot: () => 'h3',
    isLtxTask: (id) => id?.startsWith('ltx-desktop:'),
    isLtxProfile: () => true,
    ltxGenerationAspect,
    getAIMode: () => checkResult ? 'real' : 'demo',
    getVideoConfig: () => ({ provider: 'ltx-desktop', apiKey: 'fixture' }),
    isLtxDesktop: () => true,
    isDesktop: () => true,
    desktop: () => ({ async ltxDesktopRequest() { events.push('check'); return { kind: checkResult } } }),
    ltxDesktopError: (reply) => reply.kind,
    shotNodeAspect: () => aspect,
    tryLoadRefImageBlob: (id) => stored.get(id),
    DRAW_THINGS_PROVIDER,
    getImageConfig: () => ({
      apiKey: imageKey, model: imageModel, provider: imageProvider,
      baseUrl: imageProvider === DRAW_THINGS_PROVIDER ? 'http://127.0.0.1:7860' : 'https://example.com'
    }),
    resolveImageAdapter: () => 'openai-images',
    async collectFrameRefBlobs(_shot, referenceProject, _progress, videoNode, speakerFrame) {
      assert.equal(videoNode, node)
      if (lipSync) {
        assert.equal(speakerFrame, true)
        assert.deepEqual(referenceProject.subjects, [speaker])
      }
      return { blobs: [image], labels: ['scene'], refs: ['scene-image'] }
    },
    async renderShotFrame(_shot, which, blobs, labels, _progress, _signal, context) {
      assert.equal(which, 'start')
      assert.deepEqual(blobs, [image])
      assert.deepEqual(labels, ['scene'])
      assert.deepEqual(context, { referenceIds: ['scene-image'], aspectRatio: ltxGenerationAspect(aspect),
        ...(lipSync ? { prompt: 'Close-up of Minji at the station' } : {}) })
      events.push('render')
      return { id: 'generated' }
    },
    ensureNotCancelled: (signal) => signal?.throwIfAborted(),
    translate: (key) => key,
    aspectToSize: () => ({ width: 720, height: 1280 }),
    canvasVideoResolutionForShot: () => '720p',
    shotVideoAudio: () => true,
    async generateVideo(input) {
      assert.equal(input.aspectRatio, ltxGenerationAspect(aspect))
      events.push('video')
      assert.equal(input.imageBlob, videoTaskId ? undefined : image)
      assert.equal(input.resumeTaskId, videoTaskId)
      assert.equal(input.prompt, lipSync ? 'Minji speaks to the camera' : 'Street scene')
      assert.equal(Boolean(input.lipSyncWav), lipSync)
      return { blob: new Blob(['movie']), prompt: input.prompt }
    },
    nearestVideoDuration: (duration) => duration,
    videoDurationCapability: () => ({ durations: [5, 10], audioToVideo: lipSync }),
    openAiLipSyncLines: () => [{ speaker, speakerName: 'Minji', text: 'Test' }],
    getTtsConfig: () => ({ openAi: true }),
    subjectsForShot: () => [speaker],
    ltxLipSyncSpeaker: (subject) => subject.name,
    ltxLipSyncPrompt: (subject, focus) => {
      assert.equal(focus, !firstFrameAssetId)
      return `${subject} speaks to the camera`
    },
    generateSpeech: async () => ({ blob: new Blob(['speech']) }),
    joinLipSyncWavs: ([wav]) => ({ wav, duration: 2, uploadDuration: 50 / 24 }),
    ltxDesktopAudioMax: () => 20,
    ltxDesktopAudioResolution: (value) => value,
    ltxLipSyncFramePrompt: (subject, scene) => `Close-up of ${subject} at the ${scene}`,
    sceneForShot: () => ({ name: 'station' }),
    ltxShotSpeechTooFast: () => false,
    ltxShotPrompt: (shot) => shot.visualPrompt,
    resolveShotSpeakerVoice: () => undefined,
    setActiveProjectDir() {}
  })
  return { run: () => run(shot), events, shot }
}

test('시작 이미지가 없으면 참조로 만든 프레임을 저장한 뒤 LTX에 보내고 재실행 때 재사용합니다', async () => {
  const { run, events, shot } = fixture()
  await run()
  assert.equal(shot.firstFrameAssetId, 'generated')
  assert.deepEqual(events.slice(0, 4), ['render', 'assign start', 'save', 'video'])
  await run()
  assert.equal(events.filter((event) => event === 'render').length, 1)
})

test('21:9 LTX는 연결 확인 후 16:9 시작 프레임을 만들고 기존 격자는 사용하지 않습니다', async () => {
  const { run, events } = fixture({ aspect: '21:9', imageAssetId: 'wide', firstFrameAssetId: 'stale', checkResult: 'ready' })
  await run()
  assert.deepEqual(events.slice(0, 5), ['check', 'render', 'assign start', 'save', 'video'])
})

test('지원하지 않는 비율과 오프라인 연결은 시작 프레임 생성 전에 거부합니다', async () => {
  const unsupported = fixture({ aspect: '1:1', checkResult: 'ready' })
  await assert.rejects(unsupported.run(), /ltx.aspect/)
  assert.deepEqual(unsupported.events, [])
  const offline = fixture({ checkResult: 'offline' })
  await assert.rejects(offline.run(), /offline/)
  assert.deepEqual(offline.events, ['check'])
})

test('기존 LTX 작업 재조회에는 이미지 연결이 필요 없습니다', async () => {
  const { run, events } = fixture({ videoTaskId: 'ltx-desktop:job', imageKey: '' })
  await run()
  assert.deepEqual(events, ['video', 'save'])
})

test('이미지 연결이 없으면 설정 안내를 반환하고 영상을 제출하지 않습니다', async () => {
  const { run, events } = fixture({ imageKey: '' })
  await assert.rejects(run(), /ltx.startImageSettings/)
  assert.deepEqual(events, [])
})

test('키 없는 Draw Things 연결로 시작 프레임을 준비하고 LTX에 전달합니다', async () => {
  const options = { imageKey: '', imageProvider: DRAW_THINGS_PROVIDER }
  const { run, events, shot } = fixture({ ...options, imageModel: 'flux_2_klein_4b_q6p.ckpt' })
  await run()
  assert.equal(shot.firstFrameAssetId, 'generated')
  assert.deepEqual(events.slice(0, 4), ['render', 'assign start', 'save', 'video'])

  const missing = fixture({ ...options, imageModel: '' })
  await assert.rejects(missing.run(), /ltx.startImageSettings/)
  assert.deepEqual(missing.events, [])
})


test('립싱크는 일반 와이드 키프레임 대신 화자 단독 시작 프레임을 만들고 재사용합니다', async () => {
  const { run, events, shot } = fixture({ lipSync: true, imageAssetId: 'wide' })
  await run()
  assert.deepEqual(shot.lipSyncFrame, {
    assetId: 'generated', aspect: '9:16', prompt: 'Close-up of Minji at the station'
  })
  assert.equal(shot.firstFrameAssetId, undefined)
  assert.equal(shot.imageAssetId, 'wide')
  await run()
  assert.equal(events.filter((event) => event === 'render').length, 1)
})

test('립싱크에서 직접 지정한 시작 프레임은 그대로 사용합니다', async () => {
  const { run, events, shot } = fixture({ lipSync: true, imageAssetId: 'wide', firstFrameAssetId: 'existing' })
  await run()
  assert.equal(shot.lipSyncFrame, undefined)
  assert.deepEqual(events, ['video', 'save'])
})
