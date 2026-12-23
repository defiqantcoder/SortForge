//! Integration tests for the `scan_folder` command.

mod common;

use common::{build_docx, build_pdf, write};
use sortforge_lib::{scan_folder, ScannedFile, MOVE_LOG_FILENAME, RULES_FILENAME};
use std::fs;
use tempfile::tempdir;

fn scan(dir: &std::path::Path) -> Vec<ScannedFile> {
    scan_folder(dir.to_string_lossy().to_string()).expect("scan_folder should succeed")
}

fn find<'a>(files: &'a [ScannedFile], name: &str) -> &'a ScannedFile {
    files
        .iter()
        .find(|f| f.name == name)
        .unwrap_or_else(|| panic!("{} not found in scan results", name))
}

#[test]
fn extracts_pdf_text_snippet() {
    let dir = tempdir().unwrap();
    write(
        dir.path(),
        "Q4_Tax_Return.pdf",
        &build_pdf("Form 1040 Quarterly Tax Return"),
    );

    let files = scan(dir.path());
    let pdf = find(&files, "Q4_Tax_Return.pdf");

    assert_eq!(pdf.ext, ".pdf");
    assert_eq!(pdf.file_type, "document");
    let snippet = pdf.snippet.as_deref().unwrap();
    assert!(
        snippet.contains("Form 1040 Quarterly Tax Return"),
        "unexpected PDF snippet: {snippet:?}"
    );
    assert!(pdf.pe_metadata.is_none());
}

#[test]
fn corrupt_pdf_falls_back_to_placeholder_snippet() {
    let dir = tempdir().unwrap();
    write(
        dir.path(),
        "broken.pdf",
        b"%PDF-1.4\nthis is not really a pdf",
    );

    let files = scan(dir.path());
    let snippet = find(&files, "broken.pdf").snippet.clone().unwrap();
    assert!(
        snippet.starts_with("Document detected (.pdf)"),
        "{snippet:?}"
    );
}

#[test]
fn extracts_docx_text_snippet() {
    let dir = tempdir().unwrap();
    write(
        dir.path(),
        "Meeting_Notes.docx",
        &build_docx(&["Project Phoenix", "Kickoff agenda &amp; budget review"]),
    );

    let files = scan(dir.path());
    let docx = find(&files, "Meeting_Notes.docx");
    assert_eq!(
        docx.snippet.as_deref(),
        Some("Project Phoenix Kickoff agenda & budget review")
    );
}

#[test]
fn docx_snippet_is_truncated_to_240_chars() {
    let dir = tempdir().unwrap();
    let long = "lorem ipsum dolor sit amet ".repeat(20);
    write(dir.path(), "long.docx", &build_docx(&[&long, &long]));

    let files = scan(dir.path());
    let snippet = find(&files, "long.docx").snippet.clone().unwrap();
    assert_eq!(snippet.chars().count(), 240);
    assert!(snippet.starts_with("lorem ipsum"));
}

#[test]
fn docx_without_document_xml_falls_back_to_placeholder() {
    let dir = tempdir().unwrap();
    write(dir.path(), "empty.docx", b"PK not a zip");

    let files = scan(dir.path());
    assert_eq!(
        find(&files, "empty.docx").snippet.as_deref(),
        Some("Document detected (.docx). Ready for rule or AI classification.")
    );
}

#[test]
fn extracts_plain_text_snippet_with_collapsed_whitespace() {
    let dir = tempdir().unwrap();
    write(dir.path(), "notes.txt", b"hello\n\n   world\tagain");

    let files = scan(dir.path());
    assert_eq!(
        find(&files, "notes.txt").snippet.as_deref(),
        Some("hello world again")
    );
}

#[test]
fn computes_sha256_and_flags_identical_content_as_duplicates() {
    let dir = tempdir().unwrap();
    write(dir.path(), "Invoice_8842.pdf", b"hello world");
    write(dir.path(), "Invoice_8842 (1).pdf", b"hello world");
    write(dir.path(), "Other.pdf", b"hello world!");

    let files = scan(dir.path());
    let a = find(&files, "Invoice_8842.pdf").sha256.clone().unwrap();
    let b = find(&files, "Invoice_8842 (1).pdf").sha256.clone().unwrap();
    let c = find(&files, "Other.pdf").sha256.clone().unwrap();

    // Known SHA-256 of "hello world".
    assert_eq!(
        a,
        "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"
    );
    assert_eq!(a, b, "identical files must share a hash");
    assert_ne!(a, c, "different files must not share a hash");
}

#[test]
fn sha256_of_empty_and_large_files() {
    let dir = tempdir().unwrap();
    write(dir.path(), "empty.bin", b"");
    // Larger than the 64 KiB streaming buffer to exercise multi-chunk hashing.
    let big = vec![b'a'; 200_000];
    write(dir.path(), "big.bin", &big);
    write(dir.path(), "big_copy.bin", &big);

    let files = scan(dir.path());
    assert_eq!(
        find(&files, "empty.bin").sha256.as_deref(),
        Some("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    );
    assert_eq!(
        find(&files, "big.bin").sha256,
        find(&files, "big_copy.bin").sha256
    );
    assert_eq!(find(&files, "big.bin").size_bytes, 200_000);
    assert_eq!(find(&files, "big.bin").size, "195 KB");
}

#[test]
fn flags_protected_system_hidden_shortcut_and_partial_download_files() {
    let dir = tempdir().unwrap();
    for name in [
        "desktop.ini",
        "Thumbs.db",
        ".env",
        "App.lnk",
        "setup.exe.crdownload",
        "movie.part",
        "~scratch.tmp",
    ] {
        write(dir.path(), name, b"x");
    }
    write(dir.path(), "ok.txt", b"fine");

    let files = scan(dir.path());
    let reason = |n: &str| find(&files, n).protected_reason.clone();

    assert_eq!(
        reason("desktop.ini").as_deref(),
        Some("Protected Windows system file")
    );
    assert_eq!(
        reason("Thumbs.db").as_deref(),
        Some("Protected Windows system file")
    );
    assert_eq!(reason(".env").as_deref(), Some("Hidden dotfile"));
    assert_eq!(
        reason("App.lnk").as_deref(),
        Some("Windows shortcut (.lnk)")
    );
    assert_eq!(
        reason("setup.exe.crdownload").as_deref(),
        Some("Active/partial download (.crdownload)")
    );
    assert_eq!(
        reason("movie.part").as_deref(),
        Some("Active/partial download (.part)")
    );
    assert_eq!(
        reason("~scratch.tmp").as_deref(),
        Some("Active/partial download (.tmp)")
    );
    assert_eq!(reason("ok.txt"), None);
}

#[test]
#[allow(clippy::permissions_set_readonly_false)]
fn flags_read_only_file_as_protected() {
    let dir = tempdir().unwrap();
    write(dir.path(), "readonly.txt", b"cannot touch this");
    let path = dir.path().join("readonly.txt");
    let mut perms = fs::metadata(&path).unwrap().permissions();
    perms.set_readonly(true);
    fs::set_permissions(&path, perms.clone()).unwrap();

    let files = scan(dir.path());
    let f = find(&files, "readonly.txt");
    assert_eq!(
        f.protected_reason.as_deref(),
        Some("File is locked or read-only")
    );
    // Read-only files are still readable, so the hash must be present.
    assert!(f.sha256.is_some());

    perms.set_readonly(false);
    fs::set_permissions(&path, perms).unwrap();
}

#[cfg(windows)]
#[test]
fn flags_exclusively_locked_file_as_protected() {
    use std::os::windows::fs::OpenOptionsExt;

    let dir = tempdir().unwrap();
    write(dir.path(), "in_use.docx", b"locked by Word");
    let path = dir.path().join("in_use.docx");

    // share_mode(0) = no sharing: simulates another process holding an exclusive lock.
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode(0)
        .open(&path)
        .unwrap();

    let files = scan(dir.path());
    let f = find(&files, "in_use.docx");
    assert_eq!(
        f.protected_reason.as_deref(),
        Some("File is locked or read-only")
    );
    assert!(f.sha256.is_none(), "locked file cannot be hashed");

    drop(lock);
    let files = scan(dir.path());
    assert_eq!(find(&files, "in_use.docx").protected_reason, None);
}

#[test]
fn classifies_executables_and_msi_packages() {
    let dir = tempdir().unwrap();
    write(dir.path(), "not_really.exe", b"MZ but truncated");
    write(dir.path(), "WireGuard.msi", b"msi bytes");

    let files = scan(dir.path());
    let exe = find(&files, "not_really.exe");
    assert_eq!(exe.file_type, "executable");
    assert!(exe.snippet.is_none());
    assert!(
        exe.pe_metadata.is_none(),
        "invalid PE must not yield metadata"
    );

    let msi = find(&files, "WireGuard.msi");
    let meta = msi.pe_metadata.as_ref().unwrap();
    assert_eq!(meta.product_name, "WireGuard");
    assert_eq!(meta.company_name, "MSI Package");
    assert!(!meta.signature.as_ref().unwrap().signed);
}

#[test]
fn skips_subdirectories_and_internal_sortforge_files_and_sorts_by_name() {
    let dir = tempdir().unwrap();
    write(dir.path(), "b.txt", b"b");
    write(dir.path(), "A.txt", b"a");
    write(dir.path(), "c.txt", b"c");
    write(dir.path(), MOVE_LOG_FILENAME, b"[]");
    write(dir.path(), RULES_FILENAME, b"[]");
    fs::create_dir(dir.path().join("Subfolder")).unwrap();

    let files = scan(dir.path());
    let names: Vec<_> = files.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(names, ["A.txt", "b.txt", "c.txt"]);
    for f in &files {
        assert_eq!(f.current_path, dir.path().to_string_lossy());
        assert!(f.id.ends_with(&f.name));
    }
}

#[test]
fn errors_for_missing_directory_or_file_path() {
    let dir = tempdir().unwrap();
    let missing = dir.path().join("nope");
    assert!(scan_folder(missing.to_string_lossy().to_string()).is_err());

    write(dir.path(), "file.txt", b"x");
    let err = scan_folder(dir.path().join("file.txt").to_string_lossy().to_string()).unwrap_err();
    assert!(err.contains("not a readable directory"), "{err}");
}

#[test]
fn scan_folder_recursive_walks_nested_subfolders_with_exact_parent_paths() {
    use sortforge_lib::scan_folder_recursive;

    let dir = tempdir().unwrap();
    write(dir.path(), "root.txt", b"root");
    write(dir.path(), "SubA/alpha.txt", b"a");
    write(dir.path(), "SubA/Deep/beta.txt", b"b");
    write(dir.path(), MOVE_LOG_FILENAME, b"[]");

    let files = scan_folder_recursive(dir.path().to_string_lossy().to_string()).unwrap();
    let names: Vec<_> = files.iter().map(|f| f.name.as_str()).collect();
    assert!(names.contains(&"root.txt"));
    assert!(names.contains(&"alpha.txt"));
    assert!(names.contains(&"beta.txt"));
    assert!(!names.contains(&MOVE_LOG_FILENAME));

    let beta = find(&files, "beta.txt");
    assert_eq!(
        beta.current_path,
        dir.path().join("SubA").join("Deep").to_string_lossy()
    );
}

#[test]
fn scan_folder_recursive_keeps_portable_app_and_project_bundles_together() {
    use sortforge_lib::scan_folder_recursive;

    let dir = tempdir().unwrap();
    write(dir.path(), "Tax_Return.pdf", b"root file");
    // Simulate a portable app bundle like Ventoy.
    write(dir.path(), "ventoy-1.0.99/Ventoy2Disk.exe", b"MZ ventoy");
    write(dir.path(), "ventoy-1.0.99/ventoy.json", b"{}");
    write(dir.path(), "ventoy-1.0.99/plugin/theme.txt", b"theme");
    // Simulate a code project folder.
    write(dir.path(), "my-app/package.json", b"{}");
    write(dir.path(), "my-app/src/index.ts", b"console.log(1)");

    let files = scan_folder_recursive(dir.path().to_string_lossy().to_string()).unwrap();

    // Root file is free to be organized.
    assert_eq!(find(&files, "Tax_Return.pdf").protected_reason, None);

    // Every file inside ventoy (including nested plugin/) must stay protected together.
    for name in ["Ventoy2Disk.exe", "ventoy.json", "theme.txt"] {
        let reason = find(&files, name).protected_reason.as_deref().unwrap();
        assert!(reason.contains("Kept together"), "{name}: {reason}");
    }

    // Every file inside the project folder must also stay protected together.
    for name in ["package.json", "index.ts"] {
        let reason = find(&files, name).protected_reason.as_deref().unwrap();
        assert!(reason.contains("project/repository"), "{name}: {reason}");
    }
}
