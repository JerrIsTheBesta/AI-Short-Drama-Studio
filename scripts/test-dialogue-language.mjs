import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createPinia, setActivePinia } from 'pinia'
import { createServer } from 'vite'

const vite = await createServer({
  configFile: false,
  envFile: false,
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  server: { middlewareMode: true, hmr: false }
})
after(() => vite.close())

const { dialogueLanguage, dialogueLanguagePrompt } = await vite.ssrLoadModule('/src/utils/dialogueLanguage.ts')
const { generatePlay } = await vite.ssrLoadModule('/src/services/ai/storyboard.ts')
const { useSettingsStore } = await vite.ssrLoadModule('/src/stores/settings.ts')
const { h3SpokenTag, sanitizeDTagContents } = await vite.ssrLoadModule('/src/services/ai/h3Prompt.ts')

test('언어가 없는 기존 프로젝트와 잘못된 설정은 한국어를 사용합니다', () => {
  assert.equal(dialogueLanguage(undefined), 'ko')
  assert.equal(dialogueLanguage('constructor'), 'ko')
  assert.equal(dialogueLanguage('ja'), 'ja')
  assert.equal(dialogueLanguage('en'), 'en')
})

test('생성 지시에서 대사 언어와 한국어 설명을 구분하고 기존 대사를 보존합니다', () => {
  assert.match(dialogueLanguagePrompt('ja'), /spoken dialogue and narration in Japanese/)
  assert.match(dialogueLanguagePrompt('ja'), /stage directions, and user-facing explanations in natural Korean/)
  assert.match(dialogueLanguagePrompt('ja'), /Keep supplied lines verbatim/)
  assert.match(dialogueLanguagePrompt('en'), /spoken dialogue and narration in English/)
})

test('H3 대사 태그가 대사의 원어를 보존합니다', () => {
  assert.equal(h3SpokenTag('大丈夫！', 'ja'), '<d>[Japanese] 大丈夫！</d>')
  assert.equal(sanitizeDTagContents('<d>[Chinese] 大丈夫！</d>', 'ja'), '<d>[Japanese] 大丈夫！</d>')
  assert.equal(h3SpokenTag('ここで待っていて。'), '<d>[Japanese] ここで待っていて。</d>')
  assert.equal(h3SpokenTag('Stay here.'), '<d>[English] Stay here.</d>')
  assert.equal(h3SpokenTag('여기서 기다려.'), '<d>[Korean] 여기서 기다려.</d>')
  assert.equal(sanitizeDTagContents('<d>[Chinese] またね。</d>'), '<d>[Japanese] またね。</d>')
})

test('대본 작성 요청에 일본어 대사 지시를 보내고 응답의 원문을 유지합니다', async (context) => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: () => null, setItem() {} }
  })
  globalThis.window = { addEventListener() {} }
  context.after(() => {
    delete globalThis.window
    delete globalThis.localStorage
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
  })
  setActivePinia(createPinia())
  useSettingsStore().addLlm({
    name: 'fixture', baseUrl: 'https://example.com/v1', apiKey: 'fake', model: 'fixture', models: ['fixture']
  })
  const screenplay = '# NAGI\n\n## 장면 1 | 역\n나기는 승강장에 멈춰 선다.\n\n**나기:**\n「ここで待っていて。」'
  const fetch = context.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.match(String(url), /^https:\/\/example\.com\//)
    const { messages } = JSON.parse(init.body)
    assert.match(messages.find(({ role }) => role === 'system').content, /spoken dialogue and narration in Japanese/)
    return Response.json({ choices: [{ message: { content: screenplay }, finish_reason: 'stop' }] })
  })
  const run = await generatePlay({
    topic: 'NAGI', content: '기차역에서의 약속', style: 'anime', shotDuration: 4,
    aspectRatio: '16:9', dialogueLanguage: 'ja'
  })
  assert.equal(run.result.playMarkdown, screenplay)
  assert.equal(fetch.mock.callCount(), 1)
})
