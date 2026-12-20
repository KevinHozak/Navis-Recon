import StatementQueue from './StatementQueue'
import { statementQueue } from '../utils/statementQueue'
import { useEffect, useState, useRef } from 'react'
import { getStatementCoverage } from '../services/apiClient'
import { subscribeResourceChanges } from '../services/resourceChanges'
import { coverageGrid } from '../utils/statementCoverage'

const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const legend = {
  Period: ['P', 'Printed range', 'text-emerald-300 bg-emerald-400/10'],
  Dated: ['D', 'Statement date only', 'text-sky-300 bg-sky-400/10'],
  Gap: ['!', 'Probable gap', 'text-red-300 bg-red-500/20'],
  Expected: ['~', 'Expected after last statement', 'text-amber-200 bg-amber-400/10'],
  Changed: ['Δ', 'Changed or missing', 'text-orange-300 bg-orange-500/20'],
  Both: ['B', 'Check + filename', 'text-cyan-300 bg-cyan-400/10'],
  File: ['F', 'Filename only', 'text-amber-200 bg-amber-400/10'],
  Check: ['C', 'Check only', 'text-violet-300 bg-violet-400/10'],
  Unknown: ['?', 'Unknown', 'text-zinc-400 bg-white/5'],
  Open: ['–', 'Open or future', 'text-zinc-500']
}

export default function StatementCoverage() {
  const evidence = useRef(null)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [selected, select] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true, pending = false, queued = false
    async function scan() {
      if (pending) { queued = true; return }
      pending = true
      setBusy(true)
      try {
        const source = await getStatementCoverage()
        if (active) {
          const grid = coverageGrid(source)
          setData({...grid, queue:statementQueue(grid.cells), inbox:source.inbox, year:source.year, time:new Date().toLocaleTimeString()})
          setError('')
        }
      } catch (e) {
        if (active) setError(String(e))
      } finally {
        pending = false
        if (active) {
          setBusy(false)
          if (queued) { queued = false; void scan() }
        }
      }
    }
    const visible = () => { if (!document.hidden) void scan() }
    const timer = setInterval(visible, 300000)
    const stop = subscribeResourceChanges(ids => { if (ids.has('statements')) void scan() })
    window.addEventListener('focus', visible)
    const start = setTimeout(scan, 0)
    return () => { active=false; clearTimeout(start); clearInterval(timer); stop(); window.removeEventListener('focus', visible) }
  }, [refresh])
  const cells = data?.cells || []
  const detail = cells.find(c => c.name+c.month === selected) || cells.find(c => c.gap || c.warnings.length) || cells[0]
  return <section className="rounded-xl border border-white/10 bg-zinc-950 p-5 space-y-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="font-bold text-white text-lg">Statement coverage {data?.year}</h3>
      <button disabled={busy} onClick={() => setRefresh(x=>x+1)} className="text-cyan-300 hover:underline disabled:opacity-60">{busy ? 'Refreshing…' : 'Refresh coverage'}</button>
    </div>
    {error && <p role="alert" className="text-red-300">{data && 'Showing previous results. '}{error}</p>}
    {data && <>
      <p className="text-xs text-zinc-400">{cells.length/12} series · Updated {data.time} · Refreshes every 5 minutes while visible and on focus. Select a month to inspect its evidence.</p>
      <StatementQueue queue={data.queue} inbox={data.inbox} inspect={c=>{
        select(c.name+c.month)
        evidence.current?.focus()
        evidence.current?.scrollIntoView({block:'center'})
      }}/>
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs">{Object.entries(legend).map(([status,[symbol,label,color]])=>
        <span key={status} className={'rounded px-2 py-1 '+color}>{symbol} {label} · {cells.filter(c=>c.status===status).length}</span>)}</div>
      <p className="text-xs text-zinc-400">{cells.filter(c=>c.periods.some(p=>p.reviewed)).length} reviewed routes · Expected months are projections. Check for inactivity or a change of schedule.</p>
      {detail && <div ref={evidence} tabIndex={-1} className="rounded-lg bg-white/5 px-4 py-3 text-xs space-y-1 text-zinc-300" aria-live="polite">
        <strong className="text-white">{detail.name} · {detail.month} · {legend[detail.status][1]}</strong>
        <p>{detail.checked == null ? 'Outside checklist' : detail.checked ? 'Checklist marked' : 'Checklist unmarked'} · {detail.gap || detail.expected || 'Verify account and dates before reconciliation.'}</p>
        {detail.cadence && <p>{detail.cadence} · {detail.detected ? 'Gap between printed dates' : 'Based on statement closings'}</p>}
        {detail.warnings.map(w=><p className="text-orange-300" key={w}>{w}</p>)}
        {detail.periods.map(p=><p className="text-emerald-300" key={p.key}>{p.reviewed ? 'Verified routing' : p.automatic ? 'Extracted' : 'Saved evidence'} · {p.start ? p.start+' → '+p.end : 'As of '+p.end} · {p.key}</p>)}
        {detail.files.filter(f=>!detail.periods.some(p=>p.key===f)).map(f=><p key={f} className="break-all">{f}</p>)}
      </div>}
      <div className="max-h-80 overflow-auto"><table className="w-full text-xs text-left text-zinc-300">
        <thead className="sticky top-0 z-10 bg-zinc-950"><tr><th className="py-2">Institution / series</th>{months.map(m=><th className="text-center" key={m}>{m}</th>)}</tr></thead>
        <tbody>{cells.filter((_,i)=>i%12===0).map(({name},i)=><tr key={name}><th className="sticky left-0 bg-zinc-950 pr-4 whitespace-nowrap font-medium">{name}</th>
          {cells.slice(i*12,i*12+12).map(c=><td key={c.month} className="p-0.5"><button aria-label={name+' '+c.month+' '+legend[c.status][1]} aria-pressed={detail===c} onClick={()=>select(name+c.month)}
            className={'w-full min-w-8 rounded py-1.5 hover:ring-1 ring-cyan-300 aria-pressed:ring-1 '+legend[c.status][2]}>{legend[c.status][0]}</button></td>)}</tr>)}</tbody>
      </table></div>
      <p className="text-xs text-zinc-400">{cells.filter(c=>c.periods.some(p=>p.automatic)).length} months with automatically extracted dates · Grouped by period end or statement month</p>
      {data.issues.length>0 && <details className="text-xs text-amber-300"><summary className="cursor-pointer">Date scan issues ({data.issues.length})</summary>{data.issues.map(item=><p key={item}>{item}</p>)}</details>}
      <details className="text-xs text-zinc-400"><summary className="cursor-pointer">Unassigned inbox PDFs ({data.unassigned.length}) · Includes receipts and other documents</summary>
        <div className="max-h-48 overflow-auto py-2">{data.unassigned.map(k=><p className="break-all py-1" key={k}>{k}</p>)}</div>
      </details>
    </>}
  </section>
}
