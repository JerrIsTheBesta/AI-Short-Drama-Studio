import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false, envFile: false,
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  server: { middlewareMode: true, hmr: false }
})
after(() => vite.close())

const { dialogueLedger, validateLedgerCoverage, dialogueVerbatimIssues } =
  await vite.ssrLoadModule('/src/utils/dialogueVerbatim.ts')

const redBridge = JSON.parse(readFileSync(new URL('./fixtures/red-bridge-dialogue.json', import.meta.url), 'utf8'))

test('붉은 다리 대사 19줄에 번호를 매기고 기존 추출에서 누락된 대사를 찾습니다', () => {
  const names = ['나기', '하루', '여우 소녀']
  const ledger = dialogueLedger(redBridge.script, names)
  assert.deepEqual(ledger.map(line => line.id), Array.from({ length: 19 }, (_, index) => `D${index + 1}`))
  assert.equal(ledger[4].text, '응.')
  assert.match(ledger[15].scene, /도리이/)
  assert.deepEqual(validateLedgerCoverage(redBridge.shots, ledger).missing, ['D5', 'D6', 'D7'])
  assert.match(dialogueVerbatimIssues(redBridge.script, redBridge.shots, names)[0], /^Critical:.*D5.*D6.*D7/)
})

const { splitShotByCoverage } = await vite.ssrLoadModule('/src/services/ai/storyboardDuration.ts')
const { videoDurationCapability } = await vite.ssrLoadModule('/src/services/ai/capabilities/video.ts')
const { cutProfile } = videoDurationCapability({ profile: { provider: 'ltx-desktop' }, resolution: '540p' })

test('약속과 오이의 기존 분할 샷을 재구성해 화자 차례와 구도별로 나눕니다', () => {
  const original = JSON.parse(readFileSync(new URL('./fixtures/red-bridge-overlong-shot.json', import.meta.url), 'utf8'))
  const shots = splitShotByCoverage(original, cutProfile)
  assert.equal(shots.length, 7)
  assert.equal(shots.map(shot => shot.voiceover).join('\n'), original.voiceover)
  assert.equal(shots[3].voiceover.split('\n').length, 2)
  for (const [i, shot] of shots.entries()) {
    if (i > 0) assert.notEqual(shot.shotSize, shots[i - 1].shotSize)
    assert.ok(cutProfile.durations.includes(shot.duration))
    assert.match(shot.videoPrompt, /^Beat 1 \(0–/)
    assert.doesNotMatch(shot.videoPrompt, /Show only segment/)
    assert.doesNotMatch(shot.title, /\(\d+\/\d+\)/)
    const timeEnd = [...shot.videoPrompt.matchAll(/Beat \d+ \(\d+(?:\.\d+)?–(\d+(?:\.\d+)?)s\)/g)].at(-1)
    assert.equal(Number(timeEnd[1]), shot.duration)
  }
})

test('커버리지는 연결이 지원하면 2초 무대사 샷을 그대로 사용합니다', () => {
  const shot = { title: '다리', duration: 2, voiceover: '', visualPrompt: 'A red bridge in fog.' }
  assert.deepEqual(splitShotByCoverage(shot, cutProfile), [shot])
})
