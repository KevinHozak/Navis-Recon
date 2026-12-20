# Local PDF draft review

Recon can review one proposed payment per PDF. Codex supplies the proposed values and the local draft tool records the source hash and excerpts. Recon owns approval, ledger entry creation, archival, and recovery.

## Set up the queue

Create an empty private folder on a local drive outside Git and separate from the ledger, inbox, and archive. Set the optional `pdf_draft_path` in the private Recon config to its absolute path and restart Recon. The draft tool takes the same config file explicitly. It uses Python with `pypdf` and expects the selected PDF at the top level of `sync_inbox_path`.

## Prepare one draft

Provide the proposed values as JSON strings. Use the ledger's sign for the category posting and leave `funding_account` empty if it needs review.

```powershell
@'
{"date":"2026-12-02","amount":"12.34","payee":"Sample Merchant","category":"Expenses:Supplies","archive_name":"Sample Merchant 2026-12-02.pdf","funding_account":""}
'@ | python scripts/prepare-pdf-draft.py --config C:/Example/config.local.json --pdf "Sample Receipt.pdf"
```

The tool prints a draft ID. Preparing identical inputs again gives the same ID. The queue contains plain-text financial proposals and excerpts from the first two PDF pages. Keep it private. Dismissed and completed drafts remain on disk with a `.done` directory for each ID. Remove the proposal file and its matching marker together if you want to purge that history.

## Review in Recon

Recon checks the queue at startup and when the window regains focus. Open **PDF drafts** to compare the excerpt with the editable proposal, or use **Show in Explorer** to find the full PDF. **Check draft** validates the transaction against the current ledger and lists possible duplicates. Editing the values requires another check. For a genuine separate payment, acknowledge the displayed possible matches before approving. **Reject draft** dismisses the proposal without financial effects.

**Approve and import** rechecks the proposed values, source hash, duplicate candidates, and checked ledger revision. Recon uses the managed importer to append a balanced entry and archive a byte-identical copy. A changed source needs a fresh draft. A changed ledger needs another check. If a managed import reports an interrupted operation, consult **Sync & Import** for its recovery status.

The first workflow supports text PDFs with readable text on one of the first two pages. It handles a single payment in the configured ledger currency through the existing managed import rules. Scanned or encrypted PDFs, email matching, multiple payments per PDF, and saved partial edits are outside this workflow.
