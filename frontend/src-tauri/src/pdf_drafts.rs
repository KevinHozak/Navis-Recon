//! Local PDF proposals. Only the managed importer may publish financial effects.
use crate::{
    config,
    managed_import::{self, ImportConfig, PreparedPlan},
    money::Money,
    sync_duplicates::DuplicateMatch,
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const SUFFIX: &str = ".recon-pdf-draft";
const MAX_DRAFT: u64 = 64 * 1024;
const MAX_PDF: u64 = 20 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Proposal {
    date: String,
    amount: String,
    payee: String,
    category: String,
    archive_name: String,
    funding_account: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    version: u32,
    ledger: String,
    archive: String,
    inbox: String,
    filename: String,
    source_hash: String,
    source_size: u64,
    currency: String,
    source_pages: Vec<String>,
    proposal: Proposal,
}

#[derive(Serialize)]
pub(crate) struct DraftSummary {
    id: String,
    filename: String,
    currency: String,
    source_pages: Vec<String>,
    proposal: Proposal,
}

#[derive(Default, Serialize)]
pub(crate) struct Queue {
    enabled: bool,
    drafts: Vec<DraftSummary>,
    skipped: usize,
}

#[derive(Serialize)]
pub(crate) struct Preview {
    token: Option<String>,
    duplicates: Vec<DuplicateMatch>,
}

fn digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn pdf_name(s: &str) -> bool {
    managed_import::safe_name(s) && s.to_ascii_lowercase().ends_with(".pdf")
}

fn queue_path() -> Result<Option<PathBuf>, String> {
    let value = config::get("pdf_draft_path");
    if value.is_empty() {
        return Ok(None);
    }
    let root = Path::new(value);
    managed_import::reject_reparse_ancestry(root)?;
    if !root.is_absolute() {
        return Err("The PDF draft folder must be an absolute path.".into());
    }
    let root = fs::canonicalize(root).map_err(|_| "The PDF draft folder is unavailable.")?;
    if !root.is_dir() || root.ancestors().any(|p| p.join(".git").exists()) {
        return Err("The PDF draft folder must be a directory outside Git checkouts.".into());
    }
    Ok(Some(root))
}

fn require_queue() -> Result<PathBuf, String> {
    queue_path()?.ok_or_else(|| "PDF drafts are disabled.".into())
}

fn check_scope(root: &Path, cfg: &ImportConfig) -> Result<(), String> {
    if [&cfg.inbox, &cfg.archive]
        .iter()
        .any(|p| root.starts_with(p) || p.starts_with(root))
        || cfg.ledger.starts_with(root)
    {
        return Err(
            "The PDF draft folder must be separate from the inbox, archive, and ledger.".into(),
        );
    }
    Ok(())
}

fn read_file(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    managed_import::reject_reparse_ancestry(path)?;
    let info = fs::symlink_metadata(path).map_err(|_| "The draft or source is unavailable.")?;
    if !info.is_file() || info.len() > limit {
        return Err("The draft or source is outside supported file limits.".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|f| f.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|_| "The draft or source could not be read.")?;
    if bytes.len() as u64 > limit {
        return Err("The draft or source is too large.".into());
    }
    Ok(bytes)
}

fn marker(root: &Path, id: &str) -> PathBuf {
    root.join(format!("{id}.done"))
}

fn pending(root: &Path, id: &str) -> Result<Draft, String> {
    if !digest(id)
        || marker(root, id)
            .try_exists()
            .map_err(|_| "Draft status is unavailable.")?
    {
        return Err("The draft is no longer pending.".into());
    }
    let bytes = read_file(&root.join(format!("{id}{SUFFIX}")), MAX_DRAFT)?;
    if managed_import::hash(&bytes) != id {
        return Err("The draft changed. Prepare it again with the local tool.".into());
    }
    let draft: Draft = serde_json::from_slice(&bytes).map_err(|_| "Invalid PDF draft.")?;
    if draft.version != 1
        || !pdf_name(&draft.filename)
        || !digest(&draft.source_hash)
        || !(5..=MAX_PDF).contains(&draft.source_size)
        || !(1..=2).contains(&draft.source_pages.len())
    {
        return Err("Unsupported PDF draft.".into());
    }
    Ok(draft)
}

fn list(root: &Path) -> Result<Queue, String> {
    let mut queue = Queue {
        enabled: true,
        ..Queue::default()
    };
    let entries = fs::read_dir(root).map_err(|_| "The PDF draft folder could not be read.")?;
    for entry in entries {
        let entry = entry.map_err(|_| "A PDF draft directory entry could not be read.")?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|name| name.strip_suffix(SUFFIX)) else {
            continue;
        };
        if digest(id)
            && marker(root, id)
                .try_exists()
                .map_err(|_| "Draft status is unavailable.")?
        {
            continue;
        }
        if queue.drafts.len() >= 64 {
            queue.skipped += 1;
            continue;
        }
        match pending(root, id) {
            Ok(draft) => queue.drafts.push(DraftSummary {
                id: id.into(),
                filename: draft.filename,
                proposal: draft.proposal,
                currency: draft.currency,
                source_pages: draft.source_pages,
            }),
            Err(_) => queue.skipped += 1,
        }
    }
    queue
        .drafts
        .sort_by(|a, b| (&a.filename, &a.id).cmp(&(&b.filename, &b.id)));
    Ok(queue)
}

fn check_draft_scope(draft: &Draft, root: &Path, cfg: &ImportConfig) -> Result<(), String> {
    check_scope(root, cfg)?;
    for (configured, proposed) in [
        (&cfg.ledger, &draft.ledger),
        (&cfg.inbox, &draft.inbox),
        (&cfg.archive, &draft.archive),
    ] {
        let configured = configured.to_str().ok_or("Unsupported workspace path.")?;
        let configured = configured.strip_prefix(r"\\?\").unwrap_or(configured);
        if configured != proposed {
            return Err("This draft belongs to a different Recon workspace.".into());
        }
    }
    if draft.currency != cfg.currency() {
        return Err("The draft currency differs from the configured ledger currency.".into());
    }
    Ok(())
}

fn prepare(
    root: &Path,
    id: &str,
    proposal: &Proposal,
    cfg: &ImportConfig,
) -> Result<(PreparedPlan, Preview), String> {
    let draft = pending(root, id)?;
    check_draft_scope(&draft, root, cfg)?;
    if !pdf_name(&proposal.archive_name)
        || proposal.payee.trim().is_empty()
        || proposal.amount.len() > 40
        || Money::parse(&proposal.amount)?.is_zero()
    {
        return Err(
            "Enter a payee, a nonzero decimal amount, and an archive filename ending in .pdf."
                .into(),
        );
    }
    let item = serde_json::json!({
        "filename": draft.filename, "new_name": proposal.archive_name,
        "date": proposal.date, "amount": proposal.amount, "rule": proposal.payee,
        "category": proposal.category, "is_cleared": true, "was_encrypted": false
    });
    let plan =
        managed_import::prepare_pdf_draft(&item, cfg, &draft.source_hash, draft.source_size)?;
    if plan.already_imported() {
        return Ok((
            plan,
            Preview {
                token: None,
                duplicates: vec![],
            },
        ));
    }
    let plan = managed_import::assign_funding(plan, cfg, &proposal.funding_account)?;
    let duplicates = plan.duplicates().to_vec();
    let review = serde_json::to_vec(&(id, proposal, plan.ledger_revision(), &duplicates))
        .map_err(|_| "Unable to prepare the review.")?;
    let token = Some(managed_import::hash(&review));
    Ok((plan, Preview { token, duplicates }))
}

fn approve(
    root: &Path,
    id: &str,
    proposal: &Proposal,
    token: &str,
    separate_payment: bool,
    cfg: ImportConfig,
) -> Result<String, String> {
    check_scope(root, &cfg)?;
    managed_import::reject_reparse_ancestry(&root.join("journal.lock"))?;
    let _lock = managed_import::journal_lock(root)?;
    let (plan, review) = prepare(root, id, proposal, &cfg)?;
    if plan.already_imported() {
        fs::create_dir(marker(root, id))
            .map_err(|_| "The PDF was already imported. The draft could not be closed.")?;
        return Ok("This PDF was already imported.".into());
    }
    if review.token.as_deref() != Some(token) {
        return Err(
            "The ledger or proposed values changed. Check the draft again before approving.".into(),
        );
    }
    let decision = separate_payment.then_some("import_separately");
    let plan = managed_import::decide_duplicates(plan, decision)?;
    let outcomes =
        managed_import::commit_prepared(vec![(id.into(), plan)], &format!("pdf-{id}"), cfg);
    let outcome = outcomes
        .into_iter()
        .next()
        .ok_or("Managed import returned no outcome.")?;
    if outcome.state != "succeeded" {
        let guidance = if outcome.operation_id.is_some() {
            " Check Sync & Import for recovery."
        } else {
            ""
        };
        return Err(format!("{}{}", outcome.message, guidance));
    }
    if fs::create_dir(marker(root, id)).is_err() {
        return Ok("PDF imported. The draft could not be closed. Rechecking it will show the existing import.".into());
    }
    Ok("PDF imported and archived.".into())
}

fn reject(root: &Path, id: &str) -> Result<(), String> {
    managed_import::reject_reparse_ancestry(&root.join("journal.lock"))?;
    let _lock = managed_import::journal_lock(root)?;
    pending(root, id)?;
    fs::create_dir(marker(root, id)).map_err(|_| "The draft could not be dismissed.".into())
}

#[tauri::command]
pub(crate) async fn list_pdf_drafts() -> Result<Queue, String> {
    queue_path()?.map_or(Ok(Queue::default()), |root| list(&root))
}

#[tauri::command]
pub(crate) async fn pdf_draft_funding_accounts() -> Result<Vec<String>, String> {
    require_queue()?;
    managed_import::funding_accounts(&managed_import::runtime_config()?)
}

#[tauri::command]
pub(crate) async fn preview_pdf_draft(id: String, proposal: Proposal) -> Result<Preview, String> {
    let root = require_queue()?;
    prepare(&root, &id, &proposal, &managed_import::runtime_config()?).map(|(_, preview)| preview)
}

#[tauri::command]
pub(crate) async fn approve_pdf_draft(
    id: String,
    proposal: Proposal,
    token: String,
    separate_payment: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        approve(
            &require_queue()?,
            &id,
            &proposal,
            &token,
            separate_payment,
            managed_import::runtime_config()?,
        )
    })
    .await
    .map_err(|_| "The approval response was interrupted. Check the draft and Sync & Import.")?
}

#[tauri::command]
pub(crate) async fn reject_pdf_draft(id: String) -> Result<(), String> {
    reject(&require_queue()?, &id)
}

#[tauri::command]
pub(crate) async fn reveal_pdf_draft_source(id: String) -> Result<(), String> {
    let root = require_queue()?;
    let draft = pending(&root, &id)?;
    let cfg = managed_import::runtime_config()?;
    check_draft_scope(&draft, &root, &cfg)?;
    let source = cfg.inbox.join(&draft.filename);
    let bytes = read_file(&source, draft.source_size)?;
    if bytes.len() as u64 != draft.source_size || managed_import::hash(&bytes) != draft.source_hash
    {
        return Err("The source PDF changed. Prepare a new draft from the current file.".into());
    }
    crate::sync::reveal_path(source)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{
        io::Write,
        process::{Command, Stdio},
    };

    struct Fixture(PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    // Generate a real one-page PDF with a Helvetica text stream and xref table.
    fn pdf(text: &str) -> Vec<u8> {
        let stream = format!("BT /F1 14 Tf 60 720 Td ({text}) Tj ET");
        let content = format!(
            "<< /Length {} >>\nstream\n{stream}\nendstream",
            stream.len()
        );
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>",
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            &content,
        ];
        let mut doc = "%PDF-1.4\n".to_owned();
        let mut table = "xref\n0 6\n0000000000 65535 f \n".to_owned();
        for (index, object) in objects.iter().enumerate() {
            table.push_str(&format!("{:010} 00000 n \n", doc.len()));
            doc.push_str(&format!("{} 0 obj\n{object}\nendobj\n", index + 1));
        }
        let start = doc.len();
        doc.push_str(&format!(
            "{table}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n"
        ));
        doc.into_bytes()
    }

    fn run_tool(config: &Path, name: &str, proposal: &Proposal) -> String {
        let script =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/prepare-pdf-draft.py");
        let mut process = Command::new("python")
            .arg(script)
            .arg("--config")
            .arg(config)
            .args(["--pdf", name])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        process
            .stdin
            .take()
            .unwrap()
            .write_all(&serde_json::to_vec(proposal).unwrap())
            .unwrap();
        let output = process.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    #[test]
    #[ignore = "requires local Python with pypdf; run explicitly for PDF draft acceptance"]
    fn pdf_draft_cli_to_managed_commit() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let scratch =
            std::env::temp_dir().join(format!("recon-pdf-draft-{}-{stamp}", std::process::id()));
        fs::create_dir(&scratch).unwrap();
        let _fixture = Fixture(scratch.clone());
        let scratch = fs::canonicalize(scratch).unwrap();
        let root = scratch.join("queue");
        let inbox = scratch.join("inbox");
        let archive = scratch.join("archive");
        let store = scratch.join("store");
        let ledger = scratch.join("ledger.beancount");
        let local_config = scratch.join("config.json");
        for dir in [&root, &inbox, &archive, &store] {
            fs::create_dir(dir).unwrap();
        }
        let source = inbox.join("receipt.pdf");
        let original_source = pdf("Sample merchant paid USD 12.34 on 2026-12-02");
        fs::write(&source, &original_source).unwrap();
        let original_ledger = concat!(
            "2026-01-01 open Assets:Bank USD\n",
            "2026-01-01 open Expenses:Supplies USD\n",
            "2026-01-02 * \"Synthetic opening\"\n",
            "  Expenses:Supplies 0 USD\n",
            "  Assets:Bank 0 USD\n",
        )
        .as_bytes();
        fs::write(&ledger, original_ledger).unwrap();
        fs::write(
            &local_config,
            serde_json::to_vec(&serde_json::json!({
                "pdf_draft_path": root, "sync_inbox_path": inbox, "statement_archive_path": archive,
                "ledger_path": ledger, "ledger_currency": "USD"
            }))
            .unwrap(),
        )
        .unwrap();
        let cfg = ImportConfig::injected(
            inbox.clone(),
            archive.clone(),
            ledger.clone(),
            store.clone(),
            "USD".into(),
            String::new(),
        );
        let mut proposal = Proposal {
            date: "2026-12-02".into(),
            amount: "12.34".into(),
            payee: "Sample merchant".into(),
            category: "Expenses:Supplies".into(),
            archive_name: "Sample merchant.pdf".into(),
            funding_account: "Assets:Bank".into(),
        };

        assert!(list(&root).unwrap().drafts.is_empty());
        let id = run_tool(&local_config, "receipt.pdf", &proposal);
        assert_eq!(run_tool(&local_config, "receipt.pdf", &proposal), id);
        let queue = list(&root).unwrap();
        assert_eq!(queue.drafts.len(), 1);
        assert!(queue.drafts[0].source_pages[0].contains("USD 12.34"));
        let (_, initial) = prepare(&root, &id, &proposal, &cfg).unwrap();
        let token = initial.token.unwrap();
        assert!(initial.duplicates.is_empty());
        assert_eq!(fs::read(&ledger).unwrap().as_slice(), original_ledger);
        assert_eq!(fs::read_dir(&archive).unwrap().count(), 0);
        assert_eq!(fs::read_dir(&store).unwrap().count(), 0);

        fs::write(&source, pdf("Changed source")).unwrap();
        assert!(approve(&root, &id, &proposal, &token, false, cfg.clone())
            .unwrap_err()
            .contains("source PDF changed"));
        fs::write(&source, &original_source).unwrap();
        let duplicate = b"2026-12-02 * \"Sample merchant\" \"Previously entered\"\n  Expenses:Supplies 12.34 USD\n  Assets:Bank -12.34 USD\n";
        let newer = [original_ledger, duplicate.as_slice()].concat();
        fs::write(&ledger, &newer).unwrap();
        assert!(approve(&root, &id, &proposal, &token, false, cfg.clone())
            .unwrap_err()
            .contains("ledger or proposed values changed"));
        let (_, revised) = prepare(&root, &id, &proposal, &cfg).unwrap();
        assert_eq!(revised.duplicates.len(), 1);
        assert!(approve(
            &root,
            &id,
            &proposal,
            &revised.token.unwrap(),
            false,
            cfg.clone()
        )
        .unwrap_err()
        .contains("explicitly choose separate payment"));
        assert_eq!(fs::read(&ledger).unwrap(), newer);
        assert_eq!(fs::read_dir(&archive).unwrap().count(), 0);
        fs::write(&ledger, original_ledger).unwrap();

        proposal.payee = "Edited merchant".into();
        assert!(approve(&root, &id, &proposal, &token, false, cfg.clone())
            .unwrap_err()
            .contains("proposed values changed"));
        let (_, reviewed) = prepare(&root, &id, &proposal, &cfg).unwrap();
        let reviewed_token = reviewed.token.unwrap();
        approve(&root, &id, &proposal, &reviewed_token, false, cfg.clone()).unwrap();
        let imported_ledger = fs::read_to_string(&ledger).unwrap();
        assert_eq!(imported_ledger.matches("navis_recon_import").count(), 1);
        assert!(imported_ledger.contains("\"Edited merchant\""));
        assert_eq!(
            fs::read(archive.join("Statements 2026/Sample merchant.pdf")).unwrap(),
            original_source
        );
        assert_eq!(fs::read(&source).unwrap(), original_source);
        assert!(list(&root).unwrap().drafts.is_empty());

        // Simulate a successful commit whose draft-closing marker was lost.
        fs::remove_dir(marker(&root, &id)).unwrap();
        assert!(prepare(&root, &id, &proposal, &cfg)
            .unwrap()
            .1
            .token
            .is_none());
        approve(&root, &id, &proposal, &reviewed_token, false, cfg.clone()).unwrap();
        assert_eq!(fs::read_to_string(&ledger).unwrap(), imported_ledger);
        assert_eq!(
            fs::read_dir(archive.join("Statements 2026"))
                .unwrap()
                .count(),
            1
        );

        fs::write(inbox.join("other.pdf"), pdf("Another payment")).unwrap();
        proposal.archive_name = "Another payment.pdf".into();
        let other = run_tool(&local_config, "other.pdf", &proposal);
        reject(&root, &other).unwrap();
        assert_eq!(run_tool(&local_config, "other.pdf", &proposal), other);
        assert!(list(&root).unwrap().drafts.is_empty());
        assert!(approve(&root, &other, &proposal, &reviewed_token, false, cfg).is_err());
        assert_eq!(fs::read_to_string(&ledger).unwrap(), imported_ledger);
        assert_eq!(
            fs::read_dir(archive.join("Statements 2026"))
                .unwrap()
                .count(),
            1
        );
    }
}
