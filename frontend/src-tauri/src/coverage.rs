//! Read-only inventory. Never open a path supplied by a coverage annotation.
use crate::{config, managed_import::reject_reparse_ancestry};
use serde_json::{json, Value};
use std::{fs, path::Path};

fn scan(
    root: &Path,
    label: &str,
    rules: &Value,
    year: &str,
    files: &mut Vec<Value>,
) -> Result<(), String> {
    let mut candidates = Vec::new();
    let error = || format!("{label} scan incomplete. Check folder access.");
    reject_reparse_ancestry(root)?;
    let mut dirs = vec![root.to_owned()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(&dir).map_err(|_| error())? {
            let entry = entry.map_err(|_| error())?;
            let path = entry.path();
            let ty = entry.file_type().map_err(|_| error())?;
            if ty.is_symlink() {
                return Err(error());
            }
            if ty.is_dir() {
                reject_reparse_ancestry(&path)?;
                dirs.push(path);
                continue;
            }
            if !ty.is_file()
                || !path
                    .extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("pdf"))
            {
                continue;
            }
            let rel = path
                .strip_prefix(root)
                .map_err(|_| error())?
                .to_str()
                .ok_or_else(error)?
                .replace('\\', "/");
            let key = format!("{label}/{rel}");
            // Misfiled statements can have unrelated names, even in the archive.
            if label == "Inbox" || rel.contains(year) {
                reject_reparse_ancestry(&path)?;
                candidates.push((files.len(), rel.clone()));
            }
            let verified = if let Some(expected) = rules["periods"][&key]["sha256"].as_str() {
                reject_reparse_ancestry(&path)?;
                let bytes = fs::read(&path).map_err(|_| error())?;
                Some(crate::document_store::hash(&bytes) == expected)
            } else {
                None
            };
            files.push(json!({"key":key,"verified":verified}));
        }
    }
    for batch in candidates.chunks(32) {
        let mut args = vec![
            "-B".into(),
            "-X".into(),
            "utf8".into(),
            "-c".into(),
            include_str!("statement_periods.py").into(),
            root.to_string_lossy().into_owned(),
        ];
        args.extend(batch.iter().map(|(_, name)| name.clone()));
        let mut results = Vec::new();
        let report = crate::sync_process::run(
            "python",
            &args,
            std::time::Duration::from_secs(90),
            || false,
            |stderr, line| {
                if !stderr {
                    results.push(serde_json::from_str::<Value>(line))
                }
            },
        );
        if report.exit_code != Some(0)
            || !report.ended
            || report.output_limited
            || report.timed_out
            || report.error.is_some()
            || results.len() != batch.len()
        {
            return Err("Printed date scan incomplete. Check local Python and pypdf.".into());
        }
        for ((index, rel), result) in batch.iter().zip(results) {
            let result = result.map_err(|_| error())?;
            let file = &mut files[*index];
            if let Some(period) = result.get("period").filter(|p| p.is_object()) {
                let path = root.join(rel);
                reject_reparse_ancestry(&path)?;
                let bytes = fs::read(path).map_err(|_| error())?;
                if period["digest"] != crate::document_store::hash(&bytes) {
                    return Err("Statement changed during date scan. Refresh coverage.".into());
                }
                let route = format!(
                    "{}:{}",
                    period["family"].as_str().unwrap_or_default(),
                    period["account"].as_str().unwrap_or_default()
                );
                if let Some(series) = rules["routes"][&route].as_str() {
                    file["printed"] =
                        json!({"series":series,"start":period["start"],"end":period["end"]});
                } else {
                    file["issue"] = json!("Unmapped statement account");
                }
            } else if result["issue"].is_string() {
                file["issue"] = result["issue"].clone();
            }
        }
    }
    Ok(())
}

fn read_coverage() -> Result<Value, String> {
    let path = config::get("coverage_evidence_path");
    let rules: Value = if path.is_empty() {
        json!({})
    } else {
        let bytes = fs::read(path).map_err(|_| "Coverage evidence unavailable")?;
        serde_json::from_slice(&bytes).map_err(|_| "Invalid coverage evidence")?
    };
    let checklist = crate::checklist::get_vault_checklist()?.payload;
    let mut files = Vec::new();
    let year = checklist.year.to_string().trim_matches('"').to_owned();
    scan(
        Path::new(config::get("statement_archive_path")),
        "Archive",
        &rules,
        &year,
        &mut files,
    )?;
    scan(
        Path::new(config::get("sync_inbox_path")),
        "Inbox",
        &rules,
        &year,
        &mut files,
    )?;
    Ok(
        json!({"inbox":config::get("sync_inbox_path"),"rules":rules,"files":files,"year":checklist.year,"statements":checklist.statements}),
    )
}

#[tauri::command]
pub async fn get_statement_coverage() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(read_coverage)
        .await
        .map_err(|_| "Coverage scan failed".to_owned())?
}

// Only built-in destinations are launchable. No URL or path from the webview.
#[tauri::command]
pub fn open_statement_portal(name: String) -> Result<(), String> {
    let portals: Vec<Value> =
        serde_json::from_str(include_str!("../../src/utils/statementPortals.json"))
            .map_err(|_| "Invalid statement portal directory")?;
    let url = portals
        .iter()
        .find(|p| p["name"] == name)
        .and_then(|p| p["url"].as_str())
        .filter(|url| url.starts_with("https://"))
        .ok_or("Unknown statement portal")?;
    std::process::Command::new("explorer.exe")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|_| "Unable to open the statement portal".to_string())
}
