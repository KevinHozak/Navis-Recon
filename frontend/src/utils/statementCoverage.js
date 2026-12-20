// Only distinct, unambiguous printed closings can establish a schedule.
function applyCadence(row, policy, current) {
  if (policy?.disabled || row.some(c=>c.warnings.length)) return
  const anchors = row.filter(c=>c.periods.length)
  if (anchors.length < 2 || anchors.some(c=>new Set(c.periods.map(p=>p.end)).size > 1)) return
  const offsets = anchors.map(c=>row.indexOf(c))
  const intervals = offsets.slice(1).map((m,i)=>m-offsets[i])
  const step = policy?.months ?? Math.min(...intervals)
  if (![1,2,3,6].includes(step) || intervals.some(n=>n%step)) return
  const combined = anchors.flatMap(c=>c.periods).filter(p=>p.start &&
    Date.parse(p.end)-Date.parse(p.start) > step*40*86400000)
  const established = intervals.filter(n=>n===step).length >= 2
  if (!policy?.months && !established) return
  const label = step===1 ? 'Monthly' : 'Every '+step+' months'
  const last = offsets.at(-1)
  for (const c of row) c.cadence = combined.length ? label+' with combined periods' : label
  for (let i=offsets[0]+step; i<row.length; i+=step) {
    const c = row[i]
    if (c.month >= current || c.periods.length) continue
    // A combined statement can span an otherwise expected close.
    if (combined.some(p=>p.start.slice(0,7)<=c.month && p.end.slice(0,7)>c.month)) continue
    const before = anchors.filter(a=>a.month<c.month).at(-1).periods[0].end
    const after = anchors.find(a=>a.month>c.month)?.periods[0].end
    if (i < last) {
      c.detected = true
      c.gap ||= label+' statement expected between '+before+' and '+after+'. Check for a missing statement.'
    } else if (!combined.length && established && policy?.project !== false && !c.gap) {
      c.expected = label+' cadence since '+anchors[0].month+'. Last printed date '+before+'. Verify continued activity and collection.'
    }
  }
}

export function coverageGrid({year, statements, files, rules}, now = new Date()) {
  const names = new Set([...statements.map(s => s.institution), ...Object.keys(rules.series || {})])
  const aliases = new Map()
  const cells = new Map()
  for (const name of names) {
    for (const alias of [name, ...(rules.series?.[name] || [])]) aliases.set(alias.toLowerCase(), name)
    const marks = statements.find(s => s.institution === name)?.months
    for (let m = 1; m <= 12; m++) {
      const month = year + '-' + String(m).padStart(2, '0')
      cells.set(name + month, {name, month, checked: marks?.[m-1], files: [], periods: [], warnings: []})
    }
  }
  const seen = new Set()
  const unassigned = []
  const issues = []
  for (const {key, verified, printed, issue} of files) {
    seen.add(key)
    if (issue) issues.push(issue + ' • ' + key)
    const period = rules.periods?.[key]
    const conflict = printed && period && (printed.series !== period.series || printed.end !== period.end || (period.start && printed.start !== period.start))
    const automatic = printed && !conflict && verified !== false
    const hint = automatic ? {series:printed.series, month:printed.end.slice(0,7)} :
      period || (key.startsWith('Inbox/') && rules.sources?.[key.slice(6)])
    const filename = key.split('/').at(-1)
    const match = filename.match(/^(.+?) (\d{4}-\d{2})-\d{2}(?: .*)?\.pdf$/i)
    const filenameSeries = match && aliases.get(match[1].toLowerCase())
    const reviewed = verified === true && period?.reviewedRoute && !conflict
    if (!reviewed && automatic && match && filenameSeries !== printed.series && key.startsWith('Archive/')) {
      issues.push('Printed account differs from filename • ' + key + ' → ' + printed.series)
    }
    const series = hint?.series || filenameSeries
    const month = hint?.month || match?.[2]
    const cell = cells.get(series + month)
    if (!cell) {
      if (key.startsWith('Inbox/') && (!month || month.startsWith(String(year)))) unassigned.push(key)
      continue
    }
    cell.files.push(key)
    if (conflict) cell.warnings.push('Printed dates or account disagree with saved evidence • ' + key)
    else if (automatic) cell.periods.push({...printed, key, automatic:true, reviewed})
    else if (period && verified) cell.periods.push({ ...period, key })
    if (verified === false) cell.warnings.push('Changed PDF • ' + key)
  }
  for (const [key, p] of Object.entries(rules.periods || {})) {
    if (!seen.has(key)) cells.get(p.series+p.month)?.warnings.push('Missing PDF • ' + key)
  }
  for (const gap of rules.gaps || []) {
    const cell = cells.get(gap.series+gap.month)
    if (cell && !cell.periods.some(p=>p.start)) cell.gap = gap.action
  }
  const current = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0')
  for (const c of cells.values()) {
    if (new Set(c.periods.filter(p=>p.start).map(p=>p.start+' / '+p.end)).size>1) c.warnings.push('Different periods close in this month. Review both sources.')
  }
  for (const name of names) {
    const row = [...cells.values()].filter(c=>c.name===name)
    applyCadence(row, rules.cadence?.[name], current)
  }
  for (const c of cells.values()) {
    c.status = c.warnings.length ? 'Changed' : c.periods.some(p=>p.start) ? 'Period' : c.gap ? 'Gap' :
      c.periods.length ? 'Dated' : c.expected ? 'Expected' :
      c.files.length ? (c.checked ? 'Both' : 'File') : c.checked ? 'Check' :
      c.month >= current ? 'Open' : 'Unknown'
  }
  return {cells: [...cells.values()], unassigned, issues}
}
