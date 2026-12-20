import portals from './statementPortals.json' with { type: 'json' }

export function statementQueue(cells) {
  function tier(status) {
    const groups = new Map()
    const items = cells.filter(c=>c.status === status)
    for (const cell of items) {
      const portal = portals.find(p=>cell.name === p.prefix || cell.name.startsWith(p.prefix+' '))
      const name = portal?.name ?? cell.name
      if (!groups.has(name)) groups.set(name, {name, url:portal?.url, rows:new Map(), count:0})
      const group = groups.get(name)
      if (!group.rows.has(cell.name)) group.rows.set(cell.name, [])
      group.rows.get(cell.name).push(cell)
      group.count++
    }
    const locations = [...groups.values()].sort((a,b)=>a.name.localeCompare(b.name))
    for (const group of locations) {
      group.rows = [...group.rows].sort(([a],[b])=>a.localeCompare(b))
      for (const [,months] of group.rows) months.sort((a,b)=>a.month.localeCompare(b.month))
    }
    return {count:items.length, locations}
  }
  return {gaps:tier('Gap'), projected:tier('Expected')}
}
