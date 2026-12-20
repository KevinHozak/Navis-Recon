import { useState } from 'react'
import { openStatementPortal } from '../services/apiClient'

const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')

function Locations({tier, inspect}) {
  const [error, setError] = useState('')
  async function open(name) {
    setError('')
    try { await openStatementPortal(name) }
    catch { setError('Could not open '+name+'. Use the displayed portal address.') }
  }
  return <>
    {error && <p role="alert" className="text-red-300">{error}</p>}
    {tier.locations.map(({name,url,rows,count})=>
      <div key={name} className="grid gap-2 border-t border-white/10 py-3 lg:grid-cols-[14rem_1fr]">
        <div>
          <strong className="text-zinc-100">{name}</strong> · {count}
          {url ? <button type="button" onClick={()=>open(name)} title={url}
            aria-label={'Open '+name+' portal in browser'}
            className="block text-left text-cyan-300 hover:underline break-all">{new URL(url).hostname} ↗</button>
            : <p className="text-amber-200">Portal unavailable</p>}
        </div>
        <div className="space-y-2">{rows.map(([series,items])=>
          <div className="flex flex-wrap items-center gap-1.5" key={series}>
            <span className="w-40">{series}</span>
            {items.map(c=><button type="button" key={c.month} onClick={()=>inspect(c)}
              aria-label={'Inspect '+series+' '+c.month} title={c.gap || c.expected}
              className={'rounded px-2 py-1 font-medium hover:ring-1 hover:ring-cyan-300 '+
                (c.status==='Gap'?'bg-red-500/15 text-red-300':'bg-amber-400/10 text-amber-200')}>
              {months[Number(c.month.slice(-2))-1]}
            </button>)}
          </div>)}</div>
      </div>)}
  </>
}

export default function StatementQueue({queue, inbox, inspect}) {
  const {gaps,projected} = queue
  return <div role="region" aria-label="Statement collection queue" className="rounded-lg border border-white/10 bg-white/[0.025] px-4 py-3 text-xs text-zinc-300">
    <h4 className="text-sm font-bold text-white">Statement collection queue</h4>
    <p className="my-2 leading-5">Open a portal to find statements. Save PDFs to <code className="select-all break-all text-zinc-100">{inbox}</code>. Select a month to inspect its evidence.</p>
    <h5 className="mb-2 font-semibold text-red-300">Collect first · {gaps.count} probable gaps</h5>
    <Locations tier={gaps} inspect={inspect}/>
    <details className="border-t border-white/10 pt-3">
      <summary className="cursor-pointer font-semibold text-amber-200">Verify next · {projected.count} projected months across {projected.locations.length} portals or institutions</summary>
      <p className="my-2 text-zinc-400">These months follow the last statement on file. Confirm the account was active and a statement was issued.</p>
      <Locations tier={projected} inspect={inspect}/>
    </details>
  </div>
}
