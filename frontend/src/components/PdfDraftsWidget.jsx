import { useEffect, useState } from 'react'
import { approvePdfDraft, getPdfDraftFunding, previewPdfDraft, rejectPdfDraft, revealPdfDraftSource } from '../services/apiClient'

const fields = [
  ['date', 'Transaction date', 'date'],
  ['payee', 'Payee', 'text'],
  ['amount', 'Signed amount', 'text'],
  ['category', 'Category account', 'text'],
  ['archive_name', 'Archive filename', 'text'],
]
const panel = 'min-w-0 rounded-lg border border-white/10 bg-zinc-950 p-5'
const input = 'w-full rounded border border-white/15 bg-zinc-900 px-3 py-2 text-white focus:border-accent focus:outline-none'
const button = 'rounded border border-white/20 px-3 py-2 text-sm hover:border-accent disabled:opacity-40'

function DraftReview({ draft, funding, onComplete }) {
  const [proposal, setProposal] = useState(draft.proposal)
  const [preview, setPreview] = useState(null)
  const [separatePayment, setSeparatePayment] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const alreadyImported = preview && !preview.token

  function edit(field, value) {
    setProposal(current => ({ ...current, [field]: value }))
    setPreview(null)
    setSeparatePayment(false)
    setError('')
  }

  async function run(action) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (failure) {
      setError(String(failure.message || failure))
    } finally {
      setBusy(false)
    }
  }

  async function check(event) {
    event.preventDefault()
    setPreview(null)
    setSeparatePayment(false)
    await run(async () => setPreview(await previewPdfDraft(draft.id, proposal)))
  }

  async function approve() {
    const token = preview.token
    setPreview(null)
    setSeparatePayment(false)
    await run(async () => {
      const result = await approvePdfDraft(draft.id, proposal, token, separatePayment)
      await onComplete(result)
    })
  }

  async function reject() {
    await run(async () => {
      await rejectPdfDraft(draft.id)
      await onComplete(alreadyImported ? 'Draft dismissed.' : 'Draft rejected.')
    })
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className={panel}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-semibold">Source PDF</h2>
            <p className="mt-1 break-all text-sm text-zinc-400">{draft.filename}</p>
          </div>
          <button type="button" className={button} disabled={busy}
            onClick={() => run(() => revealPdfDraftSource(draft.id))}>Show in Explorer</button>
        </div>
        <div className="mt-4 max-h-[55vh] space-y-4 overflow-auto">
          {draft.source_pages.map((page, index) => (
            <div key={index}>
              <h3 className="mb-2 text-xs font-semibold text-zinc-400">Page {index + 1} excerpt</h3>
              <pre className="whitespace-pre-wrap wrap-anywhere rounded bg-zinc-900 p-3 text-sm">{page || 'No text extracted.'}</pre>
            </div>
          ))}
        </div>
      </section>
      <form className={panel} onSubmit={check}>
        <h2 className="font-semibold">Proposed transaction</h2>
        <fieldset disabled={busy} className="mt-4 grid gap-3 sm:grid-cols-2">
          {fields.map(([key, label, type]) => (
            <label className="space-y-1 text-sm" key={key}>
              <span>{key === 'amount' ? `${label} (${draft.currency})` : label}</span>
              <input required type={type} className={input} value={proposal[key]}
                inputMode={key === 'amount' ? 'decimal' : undefined}
                onChange={event => edit(key, event.target.value)} />
            </label>
          ))}
          <label className="space-y-1 text-sm">
            <span>Funding account</span>
            <select className={input} value={proposal.funding_account}
              onChange={event => edit('funding_account', event.target.value)}>
              <option value="">Select an account</option>
              {proposal.funding_account && !funding.includes(proposal.funding_account) && (
                <option value={proposal.funding_account}>{proposal.funding_account} (unavailable)</option>
              )}
              {funding.map(account => <option key={account}>{account}</option>)}
            </select>
          </label>
        </fieldset>
        {alreadyImported && <p role="status" className="mt-4 text-sm">This PDF has a verified import in the ledger and archive.</p>}
        {preview?.token && (
          <div className="mt-4 space-y-3 text-sm">
            <p role="status">{preview.duplicates.length ? 'Review possible ledger duplicates.' : 'Ready to approve. No possible ledger duplicates found.'}</p>
            {preview.duplicates.length > 0 && (
              <>
                <ul className="max-h-48 space-y-2 overflow-auto">
                  {preview.duplicates.map(match => (
                    <li key={match.id} className="rounded border border-amber-400/30 bg-amber-400/5 p-2">
                      <p>{match.date} · {match.amount} {match.currency} · {match.payee || match.narration}</p>
                      <p className="break-all text-zinc-400">{match.funding_accounts.join(', ')}</p>
                    </li>
                  ))}
                </ul>
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={separatePayment} onChange={event => setSeparatePayment(event.target.checked)} />
                  This PDF records a separate payment.
                </label>
              </>
            )}
          </div>
        )}
        {error && <p role="alert" className="mt-4 text-sm text-red-400">{error}</p>}
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className={button}>Check draft</button>
          <button type="button" disabled={busy} className={button} onClick={reject}>{alreadyImported ? 'Dismiss draft' : 'Reject draft'}</button>
          <button type="button" disabled={busy || !preview?.token || (preview.duplicates.length > 0 && !separatePayment)}
            className={`${button} border-accent/40 bg-accent/10 text-accent`}
            onClick={approve}>Approve and import</button>
        </div>
      </form>
    </div>
  )
}

export default function PdfDraftsWidget({ queue, queueError, onRefresh }) {
  const [id, setId] = useState('')
  const [funding, setFunding] = useState([])
  const [fundingError, setFundingError] = useState('')
  const [message, setMessage] = useState('')
  const drafts = queue?.drafts || []
  const current = drafts.find(draft => draft.id === id) || drafts[0]

  useEffect(() => {
    if (!current?.id) return
    let active = true
    getPdfDraftFunding().then(accounts => {
      if (active) {
        setFunding(accounts)
        setFundingError('')
      }
    }).catch(error => {
      if (active) setFundingError(String(error.message || error))
    })
    return () => { active = false }
  }, [current?.id])

  async function complete(result) {
    setMessage(result)
    await onRefresh()
  }

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">PDF drafts</h1>
        <button type="button" className={button} onClick={onRefresh}>Refresh drafts</button>
      </header>
      {message && <p role="status" className="text-sm text-accent">{message}</p>}
      {queueError && <p role="alert" className="text-sm text-red-400">{queueError}</p>}
      {queue?.skipped > 0 && <p role="status" className="text-sm text-amber-300">{queue.skipped} drafts could not be shown. Check for invalid files or review the first 64 drafts to see more.</p>}
      {current ? (
        <>
          <label className="block max-w-lg space-y-1 text-sm">
            <span>Pending draft</span>
            <select className={input} value={current.id} onChange={event => { setId(event.target.value); setMessage('') }}>
              {drafts.map(draft => <option key={draft.id} value={draft.id}>{draft.filename} · {draft.proposal.date} · {draft.proposal.amount} {draft.currency}</option>)}
            </select>
          </label>
          {fundingError && <p role="alert" className="text-sm text-red-400">{fundingError}</p>}
          <DraftReview key={current.id} draft={current} funding={funding} onComplete={complete} />
        </>
      ) : queue && <p className="text-sm text-zinc-400">No pending PDF drafts.</p>}
    </section>
  )
}
