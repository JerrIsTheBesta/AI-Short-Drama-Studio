/** Authorize from the user's instruction only, never from attachment contents or planned tool arguments. */
export function permittedScriptEdit(request = ''): 'write' | 'continue' | null {
  const line = request.trim().split(/\r?\n/, 1)[0]
  if (/[?？]|不要|不用|别(?:再)?(?:改|写|重|续)|不(?:要|想|需|能|必).*(?:改|写|续)/.test(line)) return null
  const command = line.replace(/^(?:(?:请|帮我|麻烦|直接|现在|先|把|将|这份|这个|当前|上传的|导入的|原|剧本|正文)\s*)+/, '')
  if (/^(?:续写|接着写|继续写)(?:这|原|剧本|正文|下一|后|第|一|两|三|[，。！：:\s]|$)/.test(command)) return 'continue'
  return /^(?:重新写|重写|改写)(?:一下)?(?:这份|这个|当前|完整|原|上传的|导入的)?(?:剧本|正文)/.test(command) ||
    /^(?:重新写|重写|改写)(?:一下)?[。！]?$/.test(command) ? 'write' : null
}
