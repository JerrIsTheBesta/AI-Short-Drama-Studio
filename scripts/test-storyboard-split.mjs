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
