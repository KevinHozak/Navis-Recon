"""Queue a proposed transaction for one local PDF. Reads proposals from stdin."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import sys
import tempfile


MAX_PDF = 20 * 1024 * 1024
PROPOSAL_FIELDS = {"date", "amount", "payee", "category", "archive_name", "funding_account"}


def reject_links(path):
    for part in (path, *path.parents):
        info = part.lstat()
        if part.is_symlink() or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("PDF draft paths cannot contain reparse points or symbolic links.")


def configured_path(config, key):
    path = Path(config[key])
    if not path.is_absolute():
        raise ValueError(f"The {key} setting must be an absolute path.")
    reject_links(path)
    return path.resolve(strict=True)


def read_pdf(path):
    from pypdf import PdfReader

    with path.open("rb") as source:
        data = source.read(MAX_PDF + 1)
    if len(data) > MAX_PDF or not data.startswith(b"%PDF-"):
        raise ValueError("Select a PDF of at most 20 MiB.")
    try:
        pdf = PdfReader(io.BytesIO(data))
    except Exception:
        raise ValueError("The PDF could not be read locally.") from None
    if pdf.is_encrypted:
        raise ValueError("Encrypted PDFs require a readable local copy.")
    try:
        pages = [(page.extract_text() or "").strip()[:3000] for page in pdf.pages[:2]]
    except Exception:
        raise ValueError("The PDF could not be read locally.") from None
    if not any(pages):
        raise ValueError("Pages 1–2 contain no extractable text.")
    return data, pages


def publish(queue, draft):
    data = json.dumps(draft, sort_keys=True, ensure_ascii=False).encode("utf-8")
    if len(data) > 64 * 1024:
        raise ValueError("The PDF draft exceeds the supported size.")
    draft_id = hashlib.sha256(data).hexdigest()
    destination = queue / f"{draft_id}.recon-pdf-draft"
    with tempfile.NamedTemporaryFile(dir=queue, prefix=".draft-", delete=False) as temp:
        scratch = Path(temp.name)
        try:
            temp.write(data)
            temp.flush()
            os.fsync(temp.fileno())
            temp.close()
            if os.name == "nt":
                # Windows rename publishes atomically and rejects an existing target.
                scratch.rename(destination)
            else:
                os.link(scratch, destination)
        except FileExistsError:
            reject_links(destination)
            with destination.open("rb") as existing:
                if existing.read(len(data) + 1) != data:
                    raise ValueError("A conflicting draft already uses this ID.")
        finally:
            temp.close()
            scratch.unlink(missing_ok=True)
    return draft_id


def prepare(config, filename, proposal):
    if not isinstance(proposal, dict) or proposal.keys() != PROPOSAL_FIELDS or any(
        not isinstance(value, str) or len(value) > 180 for value in proposal.values()
    ):
        raise ValueError("Supply the six proposal fields as JSON strings.")
    if (
        Path(filename).name != filename or ":" in filename or "/" in filename
        or "\\" in filename or not filename.lower().endswith(".pdf")
    ):
        raise ValueError("Supply one PDF filename from the root of the configured inbox.")
    queue = configured_path(config, "pdf_draft_path")
    inbox = configured_path(config, "sync_inbox_path")
    archive = configured_path(config, "statement_archive_path")
    ledger = configured_path(config, "ledger_path")
    if not (queue.is_dir() and inbox.is_dir() and archive.is_dir() and ledger.is_file()):
        raise ValueError("The queue, inbox, archive, and ledger must already exist.")
    if any((part / ".git").exists() for part in (queue, *queue.parents)):
        raise ValueError("Keep the draft folder outside Git checkouts.")
    if ledger.is_relative_to(queue) or any(
        root.is_relative_to(queue) or queue.is_relative_to(root) for root in (inbox, archive)
    ):
        raise ValueError("Keep the draft folder separate from the inbox, archive, and ledger.")
    source = inbox / filename
    reject_links(source)
    if not source.is_file():
        raise ValueError("The source is unavailable.")
    data, pages = read_pdf(source)
    return publish(queue, {
        "version": 1,
        "inbox": str(inbox).removeprefix("\\\\?\\"),
        "archive": str(archive).removeprefix("\\\\?\\"),
        "ledger": str(ledger).removeprefix("\\\\?\\"),
        "currency": config.get("ledger_currency", "USD"),
        "filename": filename,
        "source_hash": hashlib.sha256(data).hexdigest(),
        "source_size": len(data),
        "source_pages": pages,
        "proposal": proposal,
    })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True, help="The same private config file Recon uses")
    parser.add_argument("--pdf", required=True, help="One PDF basename in the configured inbox")
    args = parser.parse_args()
    try:
        config = json.loads(args.config.read_text(encoding="utf-8-sig"))
        if not isinstance(config, dict):
            raise ValueError("The config must be a JSON object.")
        proposal_text = sys.stdin.read(8193)
        if len(proposal_text) > 8192:
            raise ValueError("The proposal exceeds the supported size.")
        print(prepare(config, args.pdf, json.loads(proposal_text)))
    except (ValueError, OSError, KeyError, ImportError, TypeError) as error:
        # Paths and PDF content can be private. Only print our own validation messages.
        message = str(error) if type(error) is ValueError else "Check the local config, proposal JSON, paths, and pypdf installation."
        parser.exit(1, f"{message}\n")


if __name__ == "__main__":
    main()
