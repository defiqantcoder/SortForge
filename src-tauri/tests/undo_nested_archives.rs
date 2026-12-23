//! Integration tests for recursive layered-archive extraction (`undo_nested_archives`).

use sortforge_lib::undo_nested_archives;
use std::fs;
use std::io::{Cursor, Write};
use tempfile::tempdir;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

fn zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default();
        for (name, data) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

#[test]
fn unwinds_three_layers_of_nested_zips_and_removes_archives() {
    let dir = tempdir().unwrap();
    let root = dir.path();

    let exe_zip = zip_bytes(&[("tool.exe", b"MZ installer bytes")]);
    let sub_zip = zip_bytes(&[
        ("tool.exe.zip", &exe_zip),
        ("notes.txt", b"readme inside subfolder"),
    ]);
    let outer_zip = zip_bytes(&[("Executables.zip", &sub_zip), ("tax.pdf", b"PDF")]);

    fs::write(root.join("Sorted.zip"), outer_zip).unwrap();

    let res = undo_nested_archives(root.to_string_lossy().to_string(), true).unwrap();
    assert_eq!(res.archives_processed, 3);
    assert_eq!(res.archives_removed, 3);
    assert_eq!(res.restored_files, 3);
    assert_eq!(res.max_depth_reached, 3);
    assert!(res.errors.is_empty(), "{:?}", res.errors);

    assert_eq!(
        fs::read(root.join("Sorted/Executables/tool.exe")).unwrap(),
        b"MZ installer bytes"
    );
    assert_eq!(
        fs::read(root.join("Sorted/Executables/notes.txt")).unwrap(),
        b"readme inside subfolder"
    );
    assert_eq!(fs::read(root.join("Sorted/tax.pdf")).unwrap(), b"PDF");
    assert!(!root.join("Sorted.zip").exists());
    assert!(!root.join("Sorted/Executables.zip").exists());
    assert!(!root.join("Sorted/Executables/tool.exe.zip").exists());
}

#[test]
fn keeps_archive_files_when_remove_archives_is_false() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    fs::write(root.join("Docs.zip"), zip_bytes(&[("a.txt", b"A")])).unwrap();

    let res = undo_nested_archives(root.to_string_lossy().to_string(), false).unwrap();
    assert_eq!(res.archives_processed, 1);
    assert_eq!(res.archives_removed, 0);
    assert_eq!(res.restored_files, 1);
    assert!(root.join("Docs.zip").exists());
    assert_eq!(fs::read(root.join("Docs/a.txt")).unwrap(), b"A");
}

#[test]
fn rejects_zip_slip_entries_without_escaping_folder() {
    let dir = tempdir().unwrap();
    let root = dir.path().join("sandbox");
    fs::create_dir(&root).unwrap();
    fs::write(
        root.join("evil.zip"),
        zip_bytes(&[("../escaped.txt", b"nope")]),
    )
    .unwrap();

    let res = undo_nested_archives(root.to_string_lossy().to_string(), true).unwrap();
    assert_eq!(res.archives_processed, 0);
    assert_eq!(res.errors.len(), 1);
    assert!(res.errors[0].contains("unsafe"), "{:?}", res.errors);
    assert!(!dir.path().join("escaped.txt").exists());
    assert!(
        root.join("evil.zip").exists(),
        "failed archive must not be deleted"
    );
}

#[test]
fn errors_for_non_directory_path() {
    let dir = tempdir().unwrap();
    let missing = dir.path().join("does-not-exist");
    assert!(undo_nested_archives(missing.to_string_lossy().to_string(), true).is_err());
}
