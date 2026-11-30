export interface DialogueLine {
  id: string
  speaker: string
  text: string
  sourceIndex: number
  endIndex?: number
  scene?: string
}

const canonical = (text: string) => text.replace(/[\s「」“”『』]/gu, '')

/** 명시된 인물 표지만 읽는다. 지원하지 않는 대본 형식에서는 화자를 추측하지 않는다. */
export function dialogueLedger(script: string, names: string[]): DialogueLine[] {
  const rows: DialogueLine[] = []
  const lines = script.replace(/\*\*/g, '').split(/\r?\n/)
  let scene: string | undefined
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (/^#+\s*(?:\d|장면|场景|Scene)/i.test(line)) scene = line
    const match = line.match(/^([^：:\n]{1,24})[：:]\s*(.*)$/)
    const speaker = match?.[1].trim()
    if (!match || !speaker || !names.includes(speaker)) continue
    let body = match[2].trim()
    let endIndex = i
    if (!body) {
      let next = i + 1
      while (next < lines.length && !lines[next].trim()) next++
      if (next < lines.length && /^[「“『]/.test(lines[next].trim())) {
        body = lines[next].trim()
        endIndex = next
      }
    }
    body = body.replace(/^[（(][^）)]*[）)]\s*/, '').replace(/^[「“『]|[」”』]$/g, '')
    if (body) rows.push({ id: `D${rows.length + 1}`, speaker, text: body, sourceIndex: i, endIndex, scene })
  }
  return rows
}

export function validateLedgerCoverage(shots: Array<{ voiceover?: string }>, ledger: DialogueLine[]) {
  const names = [...new Set(ledger.map(line => line.speaker))]
  const cues = shots.flatMap((shot, index) =>
    dialogueLedger(shot.voiceover || '', names).map(line => ({ ...line, index }))
  )
  const byShot = new Map<string, number>()
  const duplicated: string[] = []
  const duplicateRows = new Map<number, Set<number>>()
  const candidates = ledger.map((line, order) => ({ ...line, key: canonical(line.text), order }))
  const outOfOrder: string[] = []
  let previous = -1
  for (let start = 0; start < cues.length; start++) {
    const speaker = cues[start].speaker
    let combined = ''
    const spoken = candidates.filter(line => line.speaker === speaker)
    for (let end = start; end < cues.length && cues[end].speaker === speaker; end++) {
      combined += canonical(cues[end].text)
      const prefixes = spoken.filter(line => line.key.startsWith(combined))
      if (!prefixes.length) break
      const matches = prefixes.filter(line => line.key === combined)
      if (!matches.length) continue
      const next = matches.find(line => !byShot.has(line.id) && line.order > previous)
        ?? matches.find(line => !byShot.has(line.id))
      if (next) {
        const { order } = next
        if (order < previous) outOfOrder.push(next.id)
        previous = Math.max(previous, order)
        byShot.set(next.id, cues[start].index)
      } else {
        duplicated.push(matches.at(-1)!.id)
        for (const cue of cues.slice(start, end + 1)) {
          const rows = duplicateRows.get(cue.index) || new Set<number>()
          for (let i = cue.sourceIndex; i <= (cue.endIndex ?? cue.sourceIndex); i++) rows.add(i)
          duplicateRows.set(cue.index, rows)
        }
      }
      start = end
      break
    }
  }
  return { missing: ledger.filter(line => !byShot.has(line.id)).map(line => line.id), duplicated, outOfOrder, byShot, duplicateRows }
}

export function dialogueVerbatimIssues(source: string, shots: Array<{ voiceover?: string }>, names: string[]): string[] {
  const ledger = dialogueLedger(source, names)
  const { missing, duplicated, outOfOrder } = validateLedgerCoverage(shots, ledger)
  const issues: string[] = []
  if (missing.length) issues.push(`Critical: Restore missing or altered source dialogue verbatim with the original speakers: ${missing.map(id => {
    const line = ledger.find(row => row.id === id)!
    return `${id} ${line.speaker}: ${line.text}`
  }).join(' / ')}`)
  if (duplicated.length) issues.push(`Critical: Remove duplicate dialogue: ${duplicated.join(', ')}.`)
  if (outOfOrder.length) issues.push(`Restore the original dialogue order: ${outOfOrder.join(', ')}.`)
  return issues
}
