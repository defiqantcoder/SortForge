//! Integration tests for `load_move_logs` and `undo_batch`.

mod common;

use common::{item, options, write};
use sortforge_lib::{execute_sort_batch, load_move_logs, undo_batch, MOVE_LOG_FILENAME};
use std::fs;
use std::path::Path;
use tempfile::tempdir;

fn base_str(p: &Path) -> String {
    p.to_string_lossy().to_string()
}

fn log_path(p: &Path) -> Option<String> {
    Some(p.join(MOVE_LOG_FILENAME).to_string_lossy().to_string())
}

#[test]
fn load_move_logs_returns_empty_when_no_log_exists() {
    let dir = tempdir().unwrap();
    assert!(load_move_logs(base_str(dir.path())).unwrap().is_empty());
}

#[test]
fn load_move_logs_tolerates_corrupt_json() {
    let dir = tempdir().unwrap();
    write(dir.path(), MOVE_LOG_FILENAME, b"{ not valid json");
    assert!(load_move_logs(base_str(dir.path())).unwrap().is_empty());
}

#[test]
fn load_move_logs_reads_camel_case_json_written_by_frontend_contract() {
    let dir = tempdir().unwrap();
    let json = r#"[{
        "batchId": "batch-1",
        "timestamp": "2026-01-01T00:00:00Z",
        "totalMoved": 1,
        "zipSubfolders": false,
        "zipIndividualExe": true,
        "operations": [{
            "fileId": "f-01",
            "originalName": "a.exe",
            "sourcePath": "C:\\in\\a.exe",
            "destinationFolder": "Executables",
            "destinationPath": "C:\\in\\Executables\\a.exe.zip",
            "action": "MOVE",
            "zipped": true
        }]
    }]"#;
    write(dir.path(), MOVE_LOG_FILENAME, json.as_bytes());

    let logs = load_move_logs(base_str(dir.path())).unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].batch_id, "batch-1");
    assert!(logs[0].zip_individual_exe);
    assert_eq!(logs[0].operations[0].original_name, "a.exe");
    assert!(logs[0].operations[0].sha256.is_none());
}

#[test]
fn undo_plain_move_restores_files_removes_empty_dirs_and_updates_log() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "tax.pdf", b"tax");
    write(base, "notes.txt", b"notes");
    write(base, "Documents/existing.txt", b"pre-existing");

    let log = execute_sort_batch(
        vec![
            item(base, "tax.pdf", "Documents/Finance/2026", "Move"),
            item(base, "notes.txt", "Documents", "Move"),
        ],
        options(base, false, false),
    )
    .unwrap();

    let result = undo_batch(Some(log.clone()), log_path(base)).unwrap();
    assert_eq!(result.undone_batch_id, log.batch_id);
    assert_eq!(result.reverted_count, 2);

    assert_eq!(fs::read(base.join("tax.pdf")).unwrap(), b"tax");
    assert_eq!(fs::read(base.join("notes.txt")).unwrap(), b"notes");
    assert!(
        !base.join("Documents/Finance").exists(),
        "empty dirs are cleaned up"
    );
    assert!(
        base.join("Documents/existing.txt").exists(),
        "non-empty dirs are kept"
    );
    assert!(load_move_logs(base_str(base)).unwrap().is_empty());
}

#[test]
fn undo_without_batch_uses_latest_entry_in_log_file() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "first.txt", b"1");
    write(base, "second.txt", b"2");

    let first = execute_sort_batch(
        vec![item(base, "first.txt", "A", "Move")],
        options(base, false, false),
    )
    .unwrap();
    let second = execute_sort_batch(
        vec![item(base, "second.txt", "B", "Move")],
        options(base, false, false),
    )
    .unwrap();

    let result = undo_batch(None, log_path(base)).unwrap();
    assert_eq!(result.undone_batch_id, second.batch_id);
    assert!(base.join("second.txt").exists());
    assert!(
        !base.join("first.txt").exists(),
        "older batch stays applied"
    );

    let remaining = load_move_logs(base_str(base)).unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].batch_id, first.batch_id);
}

#[test]
fn undo_restores_individually_zipped_executable() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "setup.exe", b"MZ installer");

    let log = execute_sort_batch(
        vec![item(base, "setup.exe", "Executables/Installers", "Move")],
        options(base, false, true),
    )
    .unwrap();
    assert!(base.join("Executables/Installers/setup.exe.zip").exists());

    let result = undo_batch(Some(log), log_path(base)).unwrap();
    assert_eq!(result.reverted_count, 1);
    assert_eq!(fs::read(base.join("setup.exe")).unwrap(), b"MZ installer");
    assert!(
        !base.join("Executables").exists(),
        "zip and empty dirs removed"
    );
}

#[test]
fn undo_restores_zipped_subfolders_including_nested_exe_archives() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "a.pdf", b"A");
    write(base, "b.txt", b"B");
    write(base, "tool.exe", b"MZ tool");

    let log = execute_sort_batch(
        vec![
            item(base, "a.pdf", "Documents", "Move"),
            item(base, "b.txt", "Documents", "Move"),
            item(base, "tool.exe", "Executables/Utilities", "Move"),
        ],
        options(base, true, true),
    )
    .unwrap();
    assert_eq!(log.total_moved, 3);
    assert!(base.join("Documents.zip").exists());
    assert!(base.join("Executables/Utilities.zip").exists());

    let result = undo_batch(None, log_path(base)).unwrap();
    assert_eq!(result.reverted_count, 3);
    assert_eq!(fs::read(base.join("a.pdf")).unwrap(), b"A");
    assert_eq!(fs::read(base.join("b.txt")).unwrap(), b"B");
    assert_eq!(fs::read(base.join("tool.exe")).unwrap(), b"MZ tool");
    assert!(!base.join("Documents.zip").exists());
    assert!(!base.join("Executables").exists());
    assert!(load_move_logs(base_str(base)).unwrap().is_empty());
}

#[test]
fn undo_restores_renamed_conflict_to_original_name() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "Documents/report.pdf", b"original");
    write(base, "report.pdf", b"incoming");

    let mut it = item(base, "report.pdf", "Documents", "Rename");
    it.final_name = "report_copy.pdf".into();
    let log = execute_sort_batch(vec![it], options(base, false, false)).unwrap();

    undo_batch(Some(log), log_path(base)).unwrap();
    assert_eq!(fs::read(base.join("report.pdf")).unwrap(), b"incoming");
    assert_eq!(
        fs::read(base.join("Documents/report.pdf")).unwrap(),
        b"original"
    );
    assert!(!base.join("Documents/report_copy.pdf").exists());
}

#[test]
fn undo_skips_operations_whose_destination_no_longer_exists() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "a.txt", b"a");
    write(base, "b.txt", b"b");

    let log = execute_sort_batch(
        vec![
            item(base, "a.txt", "Docs", "Move"),
            item(base, "b.txt", "Docs", "Move"),
        ],
        options(base, false, false),
    )
    .unwrap();
    fs::remove_file(base.join("Docs/a.txt")).unwrap();

    let result = undo_batch(Some(log), None).unwrap();
    assert_eq!(result.reverted_count, 1);
    assert!(base.join("b.txt").exists());
    // No log path supplied, so the on-disk log is left untouched.
    assert_eq!(load_move_logs(base_str(base)).unwrap().len(), 1);
}

#[test]
fn undo_errors_without_batch_or_log_and_on_empty_log() {
    let err = undo_batch(None, None).unwrap_err();
    assert!(err.contains("Either batchLog or logFilePath"), "{err}");

    let dir = tempdir().unwrap();
    write(dir.path(), MOVE_LOG_FILENAME, b"[]");
    let err = undo_batch(None, log_path(dir.path())).unwrap_err();
    assert!(err.contains("no batches to undo"), "{err}");
}
