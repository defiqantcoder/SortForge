//! Integration tests for the `execute_sort_batch` command.

mod common;

use common::{item, options, read_zip_entry, write, zip_entry_names};
use sortforge_lib::{execute_sort_batch, load_move_logs, MOVE_LOG_FILENAME};
use std::fs;
use std::io::Cursor;
use tempfile::tempdir;

#[test]
fn moves_files_into_nested_destinations_and_persists_log() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "tax.pdf", b"tax");
    write(base, "notes.txt", b"notes");

    let plan = vec![
        item(base, "tax.pdf", "Documents/Finance", "Move"),
        item(base, "notes.txt", "Documents\\Notes", "Move"),
    ];
    let log = execute_sort_batch(plan, options(base, false, false)).unwrap();

    assert_eq!(log.total_moved, 2);
    assert!(!base.join("tax.pdf").exists());
    assert_eq!(
        fs::read(base.join("Documents/Finance/tax.pdf")).unwrap(),
        b"tax"
    );
    assert_eq!(
        fs::read(base.join("Documents/Notes/notes.txt")).unwrap(),
        b"notes"
    );

    let op = &log.operations[0];
    assert_eq!(op.action, "MOVE");
    assert!(!op.zipped);
    assert_eq!(op.source_path, base.join("tax.pdf").to_string_lossy());
    assert_eq!(
        op.destination_path,
        base.join("Documents")
            .join("Finance")
            .join("tax.pdf")
            .to_string_lossy()
    );

    assert!(base.join(MOVE_LOG_FILENAME).exists());
    let logs = load_move_logs(base.to_string_lossy().to_string()).unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].batch_id, log.batch_id);
}

#[test]
fn conflict_rename_keeps_existing_file_and_writes_renamed_copy() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "Documents/report.pdf", b"original");
    write(base, "report.pdf", b"incoming");

    let mut it = item(base, "report.pdf", "Documents", "Rename");
    it.final_name = "report_copy.pdf".to_string();
    let log = execute_sort_batch(vec![it], options(base, false, false)).unwrap();

    assert_eq!(
        fs::read(base.join("Documents/report.pdf")).unwrap(),
        b"original"
    );
    assert_eq!(
        fs::read(base.join("Documents/report_copy.pdf")).unwrap(),
        b"incoming"
    );
    assert!(!base.join("report.pdf").exists());
    assert_eq!(log.operations[0].action, "RENAME");
    assert!(log.operations[0]
        .destination_path
        .ends_with("report_copy.pdf"));
}

#[test]
fn conflict_rename_never_clobbers_when_renamed_target_also_exists() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "Documents/report.pdf", b"original");
    write(base, "Documents/report_copy.pdf", b"earlier copy");
    write(base, "report.pdf", b"incoming");

    let mut it = item(base, "report.pdf", "Documents", "Rename");
    it.final_name = "report_copy.pdf".to_string();
    let log = execute_sort_batch(vec![it], options(base, false, false)).unwrap();

    assert_eq!(
        fs::read(base.join("Documents/report.pdf")).unwrap(),
        b"original"
    );
    assert_eq!(
        fs::read(base.join("Documents/report_copy.pdf")).unwrap(),
        b"earlier copy"
    );
    assert_eq!(
        fs::read(base.join("Documents/report_copy_2.pdf")).unwrap(),
        b"incoming"
    );
    assert!(log.operations[0]
        .destination_path
        .ends_with("report_copy_2.pdf"));
}

#[test]
fn plain_move_onto_unexpected_existing_file_is_renamed_not_overwritten() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    // Destination appeared on disk after the dry run was computed.
    write(base, "Documents/a.txt", b"keep me");
    write(base, "a.txt", b"new");

    let log = execute_sort_batch(
        vec![item(base, "a.txt", "Documents", "Move")],
        options(base, false, false),
    )
    .unwrap();

    assert_eq!(fs::read(base.join("Documents/a.txt")).unwrap(), b"keep me");
    assert_eq!(fs::read(base.join("Documents/a_2.txt")).unwrap(), b"new");
    assert!(log.operations[0].destination_path.ends_with("a_2.txt"));
}

#[test]
fn conflict_skip_leaves_source_in_place_and_logs_nothing() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "Documents/report.pdf", b"original");
    write(base, "report.pdf", b"incoming");

    let log = execute_sort_batch(
        vec![item(base, "report.pdf", "Documents", "Skip")],
        options(base, false, false),
    )
    .unwrap();

    assert_eq!(log.total_moved, 0);
    assert!(log.operations.is_empty());
    assert_eq!(fs::read(base.join("report.pdf")).unwrap(), b"incoming");
    assert_eq!(
        fs::read(base.join("Documents/report.pdf")).unwrap(),
        b"original"
    );
}

#[test]
fn conflict_overwrite_replaces_existing_destination() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "Documents/report.pdf", b"original");
    write(base, "report.pdf", b"incoming");

    let log = execute_sort_batch(
        vec![item(base, "report.pdf", "Documents", "Overwrite")],
        options(base, false, false),
    )
    .unwrap();

    assert_eq!(
        fs::read(base.join("Documents/report.pdf")).unwrap(),
        b"incoming"
    );
    assert!(!base.join("report.pdf").exists());
    assert!(!base.join("Documents/report_2.pdf").exists());
    assert_eq!(log.operations[0].action, "OVERWRITE");
}

#[test]
fn excluded_and_protected_items_are_not_touched() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "keep.txt", b"k");
    write(base, "dl.crdownload", b"d");
    write(base, "move.txt", b"m");

    let mut excluded = item(base, "keep.txt", "Documents", "Excluded");
    excluded.excluded = true;
    let protected = item(base, "dl.crdownload", "Documents", "Protected");

    let log = execute_sort_batch(
        vec![
            excluded,
            protected,
            item(base, "move.txt", "Documents", "Move"),
        ],
        options(base, false, false),
    )
    .unwrap();

    assert_eq!(log.total_moved, 1);
    assert!(base.join("keep.txt").exists());
    assert!(base.join("dl.crdownload").exists());
    assert!(base.join("Documents/move.txt").exists());
}

#[test]
fn zips_individual_executables() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    let exe_bytes = b"MZ\x90\x00fake executable payload".repeat(100);
    write(base, "setup.exe", &exe_bytes);
    write(base, "readme.txt", b"docs");

    let log = execute_sort_batch(
        vec![
            item(base, "setup.exe", "Executables/Installers", "Move"),
            item(base, "readme.txt", "Documents", "Move"),
        ],
        options(base, false, true),
    )
    .unwrap();

    let archive = base.join("Executables/Installers/setup.exe.zip");
    assert!(archive.exists());
    assert!(!base.join("setup.exe").exists());
    assert!(!base.join("Executables/Installers/setup.exe").exists());
    assert_eq!(zip_entry_names(&archive), ["setup.exe"]);
    assert_eq!(
        read_zip_entry(fs::File::open(&archive).unwrap(), "setup.exe"),
        exe_bytes
    );

    // Documents are moved as-is even when exe zipping is enabled.
    assert!(base.join("Documents/readme.txt").exists());

    let exe_op = log
        .operations
        .iter()
        .find(|o| o.original_name == "setup.exe")
        .unwrap();
    assert!(exe_op.zipped);
    assert!(exe_op.destination_path.ends_with("setup.exe.zip"));
    let doc_op = log
        .operations
        .iter()
        .find(|o| o.original_name == "readme.txt")
        .unwrap();
    assert!(!doc_op.zipped);
}

#[test]
fn zips_each_destination_subfolder_into_one_archive() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "a.pdf", b"A");
    write(base, "b.txt", b"B");
    write(base, "tool.exe", b"MZ tool");
    write(base, "skipme.txt", b"S");

    let log = execute_sort_batch(
        vec![
            item(base, "a.pdf", "Documents", "Move"),
            item(base, "b.txt", "Documents", "Move"),
            item(base, "tool.exe", "Executables/Utilities", "Move"),
            item(base, "skipme.txt", "Documents", "Skip"),
        ],
        options(base, true, false),
    )
    .unwrap();

    let docs_zip = base.join("Documents.zip");
    let exe_zip = base.join("Executables/Utilities.zip");
    let mut names = zip_entry_names(&docs_zip);
    names.sort();
    assert_eq!(names, ["a.pdf", "b.txt"]);
    assert_eq!(zip_entry_names(&exe_zip), ["tool.exe"]);
    assert_eq!(
        read_zip_entry(fs::File::open(&docs_zip).unwrap(), "a.pdf"),
        b"A"
    );

    for moved in ["a.pdf", "b.txt", "tool.exe"] {
        assert!(
            !base.join(moved).exists(),
            "{moved} should be removed after zipping"
        );
    }
    assert!(base.join("skipme.txt").exists());

    assert_eq!(log.total_moved, 3);
    assert!(log.zip_subfolders);
    assert!(log.operations.iter().all(|o| o.zipped));
    let op = log
        .operations
        .iter()
        .find(|o| o.original_name == "a.pdf")
        .unwrap();
    assert_eq!(op.destination_folder, "Documents.zip");
    assert!(op.destination_path.ends_with("Documents.zip\\a.pdf"));
}

#[test]
fn zip_subfolders_with_individual_exe_zip_nests_archives() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "app.exe", b"MZ app bytes");

    let log = execute_sort_batch(
        vec![item(base, "app.exe", "Executables", "Move")],
        options(base, true, true),
    )
    .unwrap();

    let outer = base.join("Executables.zip");
    assert_eq!(zip_entry_names(&outer), ["app.exe.zip"]);
    let nested = read_zip_entry(fs::File::open(&outer).unwrap(), "app.exe.zip");
    assert_eq!(
        read_zip_entry(Cursor::new(nested), "app.exe"),
        b"MZ app bytes"
    );
    assert!(log.operations[0].destination_path.ends_with("app.exe.zip"));
}

#[test]
fn zip_subfolders_deduplicates_entry_names_within_an_archive() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "one.txt", b"1");
    write(base, "two.txt", b"2");

    let mut a = item(base, "one.txt", "Documents", "Move");
    a.final_name = "same.txt".into();
    let mut b = item(base, "two.txt", "Documents", "Move");
    b.final_name = "same.txt".into();

    execute_sort_batch(vec![a, b], options(base, true, false)).unwrap();

    let mut names = zip_entry_names(&base.join("Documents.zip"));
    names.sort();
    assert_eq!(names, ["same.txt", "same_2.txt"]);
}

#[test]
fn rejects_path_traversal_destinations() {
    let dir = tempdir().unwrap();
    let base = dir.path().join("base");
    fs::create_dir(&base).unwrap();
    write(&base, "evil.txt", b"x");

    for dest in ["../escape", "Documents/../../escape", "..\\escape"] {
        let err = execute_sort_batch(
            vec![item(&base, "evil.txt", dest, "Move")],
            options(&base, false, false),
        )
        .unwrap_err();
        assert!(err.contains("unsafe destination"), "{dest}: {err}");
    }
    assert!(base.join("evil.txt").exists());
    assert!(!dir.path().join("escape").exists());
}

#[test]
fn errors_on_missing_base_dir_or_source_file() {
    let dir = tempdir().unwrap();
    let base = dir.path();

    let missing_base = base.join("missing");
    let err = execute_sort_batch(vec![], options(&missing_base, false, false)).unwrap_err();
    assert!(err.contains("Base directory does not exist"), "{err}");

    let err = execute_sort_batch(
        vec![item(base, "ghost.txt", "Documents", "Move")],
        options(base, false, false),
    )
    .unwrap_err();
    assert!(err.contains("Source file missing"), "{err}");
}

#[test]
fn successive_batches_are_prepended_to_the_log_with_unique_ids() {
    let dir = tempdir().unwrap();
    let base = dir.path();
    write(base, "1.txt", b"1");
    write(base, "2.txt", b"2");

    let first = execute_sort_batch(
        vec![item(base, "1.txt", "Documents", "Move")],
        options(base, false, false),
    )
    .unwrap();
    let second = execute_sort_batch(
        vec![item(base, "2.txt", "Documents", "Move")],
        options(base, false, false),
    )
    .unwrap();

    assert_ne!(first.batch_id, second.batch_id);
    let logs = load_move_logs(base.to_string_lossy().to_string()).unwrap();
    let ids: Vec<_> = logs.iter().map(|l| l.batch_id.clone()).collect();
    assert_eq!(ids, [second.batch_id, first.batch_id]);
}

#[test]
fn executes_and_undoes_7z_and_tar_gz_and_zip_store_batches() {
    use sortforge_lib::{undo_batch, ArchiveFormat};

    for (fmt, ext) in [
        (ArchiveFormat::ZipStore, ".zip"),
        (ArchiveFormat::SevenZ, ".7z"),
        (ArchiveFormat::TarGz, ".tar.gz"),
    ] {
        let dir = tempdir().unwrap();
        let base = dir.path();
        let payload = b"MZ compressible executable data ".repeat(200);
        write(base, "tool.exe", &payload);
        write(base, "notes.txt", b"hello archive");

        // Subfolder archive with nested exe archive
        let mut opts = options(base, true, true);
        opts.archive_format = fmt;
        let log = execute_sort_batch(
            vec![
                item(base, "tool.exe", "Executables", "Move"),
                item(base, "notes.txt", "Documents", "Move"),
            ],
            opts,
        )
        .unwrap();

        assert_eq!(log.archive_format, fmt);
        assert!(
            base.join(format!("Executables{ext}")).exists(),
            "{ext} missing"
        );
        assert!(
            base.join(format!("Documents{ext}")).exists(),
            "{ext} missing"
        );
        assert!(!base.join("tool.exe").exists());
        assert!(!base.join("notes.txt").exists());

        let undone = undo_batch(Some(log), None).unwrap();
        assert_eq!(undone.reverted_count, 2);
        assert_eq!(fs::read(base.join("tool.exe")).unwrap(), payload);
        assert_eq!(fs::read(base.join("notes.txt")).unwrap(), b"hello archive");
        assert!(!base.join(format!("Executables{ext}")).exists());
        assert!(!base.join(format!("Documents{ext}")).exists());

        // Individual exe archive without subfolder archive
        let mut ind_opts = options(base, false, true);
        ind_opts.archive_format = fmt;
        let ind_log = execute_sort_batch(
            vec![item(base, "tool.exe", "Executables", "Move")],
            ind_opts,
        )
        .unwrap();
        assert!(base
            .join("Executables")
            .join(format!("tool.exe{ext}"))
            .exists());
        assert!(!base.join("tool.exe").exists());

        let ind_undone = undo_batch(Some(ind_log), None).unwrap();
        assert_eq!(ind_undone.reverted_count, 1);
        assert_eq!(fs::read(base.join("tool.exe")).unwrap(), payload);
    }
}

#[test]
fn rejects_path_traversal_in_item_name_and_final_name() {
    let dir = tempdir().unwrap();
    let base = dir.path().join("base");
    fs::create_dir(&base).unwrap();
    write(&base, "ok.txt", b"safe");

    let mut bad_final = item(&base, "ok.txt", "Documents", "Move");
    bad_final.final_name = "../escape.txt".into();
    let err = execute_sort_batch(vec![bad_final], options(&base, false, false)).unwrap_err();
    assert!(err.contains("unsafe filename"), "{err}");
    assert!(!dir.path().join("escape.txt").exists());
    assert!(base.join("ok.txt").exists());

    let mut bad_src = item(&base, "../outside.txt", "Documents", "Move");
    bad_src.final_name = "ok.txt".into();
    let err = execute_sort_batch(vec![bad_src], options(&base, false, false)).unwrap_err();
    assert!(err.contains("unsafe filename"), "{err}");
}
