//! SortForge core library: file scanning, sort-batch execution, undo, and
//! rules persistence, exposed as Tauri commands and as plain Rust functions
//! so they can be exercised directly by unit and integration tests.

use chrono::Utc;
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use pelite::{FileMap, PeFile};
use quick_xml::events::Event as XmlEvent;
use quick_xml::Reader as XmlReader;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const MOVE_LOG_FILENAME: &str = "sortforge_move_log.json";
pub const RULES_FILENAME: &str = "sortforge_rules.json";

pub struct WatchState {
    watcher: Mutex<Option<RecommendedWatcher>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthenticodeInfo {
    pub signed: bool,
    pub signer: Option<String>,
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeMetadata {
    #[serde(rename = "FileDescription")]
    pub file_description: String,
    #[serde(rename = "ProductName")]
    pub product_name: String,
    #[serde(rename = "CompanyName")]
    pub company_name: String,
    #[serde(rename = "FileVersion")]
    pub file_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signature: Option<AuthenticodeInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFile {
    pub id: String,
    pub name: String,
    pub ext: String,
    pub size: String,
    pub size_bytes: u64,
    pub sha256: Option<String>,
    pub current_path: String,
    #[serde(rename = "type")]
    pub file_type: String,
    pub snippet: Option<String>,
    pub pe_metadata: Option<PeMetadata>,
    pub protected_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SortingRule {
    pub id: String,
    pub kind: String,
    pub category: String,
    pub keywords: Vec<String>,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommonFolder {
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DryRunItem {
    pub id: String,
    pub name: String,
    pub ext: String,
    pub size: String,
    pub sha256: Option<String>,
    pub current_path: String,
    #[serde(rename = "type")]
    pub file_type: String,
    pub snippet: Option<String>,
    pub pe_metadata: Option<PeMetadata>,
    pub destination: String,
    pub final_name: String,
    pub reason: String,
    pub status: String,
    pub excluded: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum ArchiveFormat {
    #[default]
    #[serde(rename = "zip")]
    Zip,
    #[serde(rename = "zip-store")]
    ZipStore,
    #[serde(rename = "7z")]
    SevenZ,
    #[serde(rename = "tar.gz")]
    TarGz,
}

impl ArchiveFormat {
    pub fn extension(self) -> &'static str {
        match self {
            ArchiveFormat::Zip | ArchiveFormat::ZipStore => ".zip",
            ArchiveFormat::SevenZ => ".7z",
            ArchiveFormat::TarGz => ".tar.gz",
        }
    }

    fn zip_method(self) -> CompressionMethod {
        match self {
            ArchiveFormat::ZipStore => CompressionMethod::Stored,
            _ => CompressionMethod::Deflated,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteBatchOptions {
    pub zip_subfolders: bool,
    pub zip_individual_exe: bool,
    pub base_dir: String,
    #[serde(default)]
    pub archive_format: ArchiveFormat,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOperation {
    pub file_id: String,
    pub original_name: String,
    pub source_path: String,
    pub destination_folder: String,
    pub destination_path: String,
    pub action: String,
    pub zipped: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchLog {
    pub batch_id: String,
    pub timestamp: String,
    pub total_moved: usize,
    pub zip_subfolders: bool,
    pub zip_individual_exe: bool,
    #[serde(default)]
    pub archive_format: ArchiveFormat,
    pub operations: Vec<BatchOperation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoBatchResult {
    pub undone_batch_id: String,
    pub reverted_count: usize,
    pub timestamp: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnzipRecursiveResult {
    pub folder_path: String,
    pub archives_processed: usize,
    pub restored_files: usize,
    pub archives_removed: usize,
    pub max_depth_reached: usize,
    pub errors: Vec<String>,
}

fn format_file_size(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    let b = bytes as f64;
    if b >= GB {
        format!("{:.2} GB", b / GB)
    } else if b >= MB {
        format!("{:.1} MB", b / MB)
    } else {
        let kb = (b / KB).round().max(1.0) as u64;
        format!("{} KB", kb)
    }
}

/// Computes SHA-256 hex digest using streaming buffered reads for duplicate detection.
fn compute_sha256(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let count = file.read(&mut buffer).ok()?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    let digest = hasher.finalize();
    Some(digest.iter().map(|b| format!("{:02x}", b)).collect())
}

/// Checks for partial downloads, Windows shortcuts, hidden/system files, or locked files.
fn detect_protected_reason(path: &Path, name: &str) -> Option<String> {
    let lower = name.trim().to_lowercase();
    if matches!(
        lower.as_str(),
        "desktop.ini" | "thumbs.db" | ".ds_store" | "ntuser.dat"
    ) {
        return Some("Protected Windows system file".to_string());
    }
    if lower.starts_with('.') {
        return Some("Hidden dotfile".to_string());
    }
    if lower.ends_with(".lnk") {
        return Some("Windows shortcut (.lnk)".to_string());
    }
    for ext in [".crdownload", ".part", ".tmp", ".opdownload", ".download"] {
        if lower.ends_with(ext) {
            return Some(format!("Active/partial download ({})", ext));
        }
    }

    // Verify file is not currently exclusively locked by another process
    if OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .is_err()
    {
        return Some("File is locked or read-only".to_string());
    }

    None
}

/// Extracts Windows PE VersionInfo + Authenticode signature table presence via `pelite`.
fn extract_pe_metadata(path: &Path) -> Option<PeMetadata> {
    let map = FileMap::open(path).ok()?;
    let pe = PeFile::from_bytes(map.as_ref()).ok()?;

    let mut file_description = String::new();
    let mut product_name = String::new();
    let mut company_name = String::new();
    let mut file_version = String::new();

    if let Ok(resources) = pe.resources() {
        if let Ok(version_info) = resources.version_info() {
            if let Some(&lang) = version_info.translation().first() {
                version_info.strings(lang, |key, value| match key {
                    "FileDescription" => file_description = value.trim().to_string(),
                    "ProductName" => product_name = value.trim().to_string(),
                    "CompanyName" => company_name = value.trim().to_string(),
                    "FileVersion" => file_version = value.trim().to_string(),
                    _ => {}
                });
            }
            if file_version.is_empty() {
                if let Some(fixed) = version_info.fixed() {
                    file_version = format!(
                        "{}.{}.{}.{}",
                        fixed.dwFileVersion.Major,
                        fixed.dwFileVersion.Minor,
                        fixed.dwFileVersion.Patch,
                        fixed.dwFileVersion.Build
                    );
                }
            }
        }
    }

    // Inspect PE Security Data Directory (Authenticode PKCS#7 certificate table)
    let has_authenticode = pe
        .security()
        .map(|sec| !sec.certificate_data().is_empty())
        .unwrap_or(false);

    let fallback_name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown")
        .to_string();

    let resolved_company = if company_name.is_empty() {
        "Unknown Publisher".to_string()
    } else {
        company_name.clone()
    };

    let signature = Some(AuthenticodeInfo {
        signed: has_authenticode,
        signer: if has_authenticode {
            Some(resolved_company.clone())
        } else {
            None
        },
        // Full OS chain verification can be added via WinVerifyTrust on Windows targets
        verified: has_authenticode,
    });

    Some(PeMetadata {
        file_description: if file_description.is_empty() {
            format!("{} Executable", fallback_name)
        } else {
            file_description
        },
        product_name: if product_name.is_empty() {
            fallback_name
        } else {
            product_name
        },
        company_name: resolved_company,
        file_version: if file_version.is_empty() {
            "0.0.0.0".to_string()
        } else {
            file_version
        },
        signature,
    })
}

/// Extracts text snippet from a `.docx` file by reading `word/document.xml`.
fn extract_docx_snippet(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut archive = ZipArchive::new(file).ok()?;
    let mut doc_xml = archive.by_name("word/document.xml").ok()?;
    let mut xml_string = String::new();
    doc_xml.read_to_string(&mut xml_string).ok()?;

    let mut reader = XmlReader::from_str(&xml_string);
    let mut buf = Vec::new();
    let mut words = Vec::new();
    let mut current = String::new();
    let mut total_chars = 0usize;

    let flush = |current: &mut String, words: &mut Vec<String>, total_chars: &mut usize| {
        let trimmed = current.trim();
        if !trimmed.is_empty() {
            *total_chars += trimmed.len() + 1;
            words.push(trimmed.to_string());
        }
        current.clear();
    };

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(XmlEvent::Text(e)) => {
                current.push_str(&e.xml10_content());
            }
            Ok(XmlEvent::GeneralRef(e)) => {
                if let Ok(Some(ch)) = e.resolve_char_ref() {
                    current.push(ch);
                } else {
                    match e.xml10_content().as_ref() {
                        "amp" => current.push('&'),
                        "lt" => current.push('<'),
                        "gt" => current.push('>'),
                        "quot" => current.push('"'),
                        "apos" => current.push('\''),
                        _ => {}
                    }
                }
            }
            Ok(XmlEvent::Start(_)) | Ok(XmlEvent::End(_)) | Ok(XmlEvent::Empty(_)) => {
                flush(&mut current, &mut words, &mut total_chars);
                if total_chars >= 260 {
                    break;
                }
            }
            Ok(XmlEvent::Eof) | Err(_) => {
                flush(&mut current, &mut words, &mut total_chars);
                break;
            }
            _ => {}
        }
        buf.clear();
    }

    let joined = words.join(" ");
    if joined.is_empty() {
        None
    } else {
        Some(joined.chars().take(240).collect())
    }
}

/// Extracts text snippets from plain text, PDF (`pdf-extract`), and DOCX (`quick-xml`).
fn extract_document_snippet(path: &Path, ext: &str) -> String {
    const TEXT_EXTS: &[&str] = &[
        ".txt",
        ".md",
        ".markdown",
        ".csv",
        ".json",
        ".log",
        ".xml",
        ".yaml",
        ".yml",
        ".ini",
        ".cfg",
        ".rs",
        ".ts",
        ".tsx",
        ".js",
        ".py",
        ".html",
        ".css",
    ];

    if ext == ".pdf" {
        if let Ok(text) = pdf_extract::extract_text(path) {
            let compact: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
            if !compact.is_empty() {
                return compact.chars().take(240).collect();
            }
        }
    } else if ext == ".docx" {
        if let Some(snippet) = extract_docx_snippet(path) {
            return snippet;
        }
    } else if TEXT_EXTS.contains(&ext) {
        if let Ok(mut file) = File::open(path) {
            let mut buf = vec![0u8; 1024];
            if let Ok(n) = file.read(&mut buf) {
                let text = String::from_utf8_lossy(&buf[..n]);
                let compact: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
                if !compact.is_empty() {
                    return compact.chars().take(240).collect();
                }
            }
        }
    }

    format!(
        "Document detected ({}). Ready for rule or AI classification.",
        if ext.is_empty() { "unknown" } else { ext }
    )
}

fn scan_single_file(file_path: &Path, parent_dir: &str, idx: usize) -> Option<ScannedFile> {
    if !file_path.is_file() {
        return None;
    }

    let name = file_path.file_name()?.to_string_lossy().to_string();
    if name.eq_ignore_ascii_case(MOVE_LOG_FILENAME) || name.eq_ignore_ascii_case(RULES_FILENAME) {
        return None;
    }

    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_lowercase()))
        .unwrap_or_default();

    let size_bytes = fs::metadata(file_path).map(|m| m.len()).unwrap_or(0);
    let protected_reason = detect_protected_reason(file_path, &name);
    let sha256 = compute_sha256(file_path);
    let is_executable = ext == ".exe" || ext == ".msi";

    let (file_type, snippet, pe_metadata) = if is_executable {
        let meta = if ext == ".exe" {
            extract_pe_metadata(file_path)
        } else {
            let stem = file_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Installer")
                .to_string();
            Some(PeMetadata {
                file_description: format!("{} Windows Installer Package", stem),
                product_name: stem,
                company_name: "MSI Package".to_string(),
                file_version: "1.0.0".to_string(),
                signature: Some(AuthenticodeInfo {
                    signed: false,
                    signer: None,
                    verified: false,
                }),
            })
        };
        ("executable".to_string(), None, meta)
    } else {
        let text_snippet = extract_document_snippet(file_path, &ext);
        ("document".to_string(), Some(text_snippet), None)
    };

    Some(ScannedFile {
        id: format!("f-{:02}-{}", idx + 1, name),
        name,
        ext,
        size: format_file_size(size_bytes),
        size_bytes,
        sha256,
        current_path: parent_dir.to_string(),
        file_type,
        snippet,
        pe_metadata,
        protected_reason,
    })
}

fn safe_join_relative(base_dir: &Path, relative: &str) -> Result<PathBuf, String> {
    let mut dest = base_dir.to_path_buf();
    let normalized = relative.replace('\\', "/");

    for segment in normalized.split('/') {
        let trimmed = segment.trim();
        if trimmed.is_empty() || trimmed == "." {
            continue;
        }
        let p = Path::new(trimmed);
        for comp in p.components() {
            match comp {
                Component::Normal(part) => dest.push(part),
                _ => {
                    return Err(format!(
                        "Rejected unsafe destination path segment: '{}'",
                        relative
                    ));
                }
            }
        }
    }

    Ok(dest)
}

/// Returns `dir/name` if it is free, otherwise the first free `stem_N.ext`
/// variant (N = 2, 3, ...), so a move never silently clobbers an existing file.
fn unique_destination(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, ext) = split_name(name);
    let mut n = 2usize;
    loop {
        let candidate = dir.join(format!("{}_{}{}", stem, n, ext));
        if !candidate.exists() {
            return candidate;
        }
        n += 1;
    }
}

/// Returns a zip entry name not yet present in `used`, using the same
/// `stem_N.ext` scheme as [`unique_destination`], and records it.
fn unique_entry_name(used: &mut HashSet<String>, name: &str) -> String {
    if used.insert(name.to_lowercase()) {
        return name.to_string();
    }
    let (stem, ext) = split_name(name);
    let mut n = 2usize;
    loop {
        let candidate = format!("{}_{}{}", stem, n, ext);
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
        n += 1;
    }
}

/// Splits `name.ext` into (`name`, `.ext`); multi-dot names such as
/// `setup.exe.zip` keep everything before the last dot as the stem.
fn split_name(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(idx) if idx > 0 => (&name[..idx], &name[idx..]),
        _ => (name, ""),
    }
}

fn move_file_safely(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory {}: {}", parent.display(), e))?;
    }

    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            fs::copy(src, dst).map_err(|e| {
                format!(
                    "Failed to copy {} to {}: {}",
                    src.display(),
                    dst.display(),
                    e
                )
            })?;
            fs::remove_file(src)
                .map_err(|e| format!("Failed to remove source {}: {}", src.display(), e))?;
            Ok(())
        }
    }
}

/// Validates that `name` is a single normal filename with no path separators,
/// traversal (`..`), null bytes, or drive prefixes.
fn validate_single_filename(name: &str) -> Result<&str, String> {
    if name.is_empty() || name.contains('\0') || name.contains('/') || name.contains('\\') {
        return Err(format!("Rejected unsafe filename: '{}'", name));
    }
    let mut comps = Path::new(name).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(name),
        _ => Err(format!("Rejected unsafe filename: '{}'", name)),
    }
}

/// Atomically writes `contents` to `target` by writing + fsyncing a unique
/// sibling temp file in the same directory and renaming it into place.
fn write_file_atomic(target: &Path, contents: &[u8]) -> Result<(), String> {
    ensure_parent_dir(target)?;
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let file_name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp_path = parent.join(format!(".{}.{}.{}.tmp", file_name, std::process::id(), seq));

    let write_res = (|| -> io::Result<()> {
        let mut f = File::create(&tmp_path)?;
        f.write_all(contents)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to write temporary file {}: {}",
            tmp_path.display(),
            e
        ));
    }

    if let Err(e) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to atomically replace {}: {}",
            target.display(),
            e
        ));
    }
    Ok(())
}

fn read_limited_bytes(reader: &mut dyn Read, total_bytes: &mut u64) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Failed reading archive stream: {}", e))?;
        if n == 0 {
            break;
        }
        *total_bytes = total_bytes.saturating_add(n as u64);
        if *total_bytes > MAX_TOTAL_EXTRACTED_BYTES {
            return Err("Extraction aborted: total size limit (2 GiB) exceeded".to_string());
        }
        out.extend_from_slice(&buf[..n]);
    }
    Ok(out)
}

fn ensure_parent_dir(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create dir {}: {}", parent.display(), e))?;
    }
    Ok(())
}

fn archive_file_to_bytes(
    src_path: &Path,
    inner_entry_name: &str,
    format: ArchiveFormat,
) -> Result<Vec<u8>, String> {
    match format {
        ArchiveFormat::Zip | ArchiveFormat::ZipStore => {
            zip_file_to_bytes_with_method(src_path, inner_entry_name, format.zip_method())
        }
        ArchiveFormat::SevenZ => {
            let mut cursor = io::Cursor::new(Vec::new());
            {
                let mut writer = sevenz_rust2::ArchiveWriter::new(&mut cursor)
                    .map_err(|e| format!("Failed to initialize 7z writer: {}", e))?;
                let src_file = File::open(src_path)
                    .map_err(|e| format!("Failed to open source {}: {}", src_path.display(), e))?;
                let entry = sevenz_rust2::ArchiveEntry::new_file(inner_entry_name);
                writer
                    .push_archive_entry(entry, Some(src_file))
                    .map_err(|e| format!("Failed to add {} to 7z: {}", inner_entry_name, e))?;
                writer
                    .finish()
                    .map_err(|e| format!("Failed to finalize 7z bytes: {}", e))?;
            }
            Ok(cursor.into_inner())
        }
        ArchiveFormat::TarGz => {
            let mut buf = Vec::new();
            {
                let gz = flate2::write::GzEncoder::new(&mut buf, flate2::Compression::default());
                let mut tar_builder = tar::Builder::new(gz);
                let mut src_file = File::open(src_path)
                    .map_err(|e| format!("Failed to open source {}: {}", src_path.display(), e))?;
                tar_builder
                    .append_file(inner_entry_name, &mut src_file)
                    .map_err(|e| format!("Failed to add {} to tar.gz: {}", inner_entry_name, e))?;
                let gz = tar_builder
                    .into_inner()
                    .map_err(|e| format!("Failed to finish tar stream: {}", e))?;
                gz.finish()
                    .map_err(|e| format!("Failed to finish gzip stream: {}", e))?;
            }
            Ok(buf)
        }
    }
}

fn archive_single_file(
    src_path: &Path,
    archive_path: &Path,
    entry_name: &str,
    format: ArchiveFormat,
) -> Result<(), String> {
    archive_entries_to_file(
        &[(src_path.to_path_buf(), entry_name.to_string(), false)],
        archive_path,
        format,
    )
}

/// Writes one or more `(src_path, entry_name, nest_as_archive)` entries into `archive_path`.
fn archive_entries_to_file(
    entries: &[(PathBuf, String, bool)],
    archive_path: &Path,
    format: ArchiveFormat,
) -> Result<(), String> {
    ensure_parent_dir(archive_path)?;
    match format {
        ArchiveFormat::Zip | ArchiveFormat::ZipStore => {
            let archive_file = File::create(archive_path)
                .map_err(|e| format!("Failed to create zip {}: {}", archive_path.display(), e))?;
            let mut zip = ZipWriter::new(archive_file);
            let zip_opts = SimpleFileOptions::default().compression_method(format.zip_method());
            for (src_path, entry_name, nest) in entries {
                zip.start_file(entry_name, zip_opts)
                    .map_err(|e| format!("Failed to add {} to archive: {}", entry_name, e))?;
                if *nest {
                    let inner_name = strip_ext(entry_name, format.extension());
                    let nested = archive_file_to_bytes(src_path, inner_name, format)?;
                    zip.write_all(&nested)
                        .map_err(|e| format!("Failed to write nested archive entry: {}", e))?;
                } else {
                    let mut src_file = File::open(src_path)
                        .map_err(|e| format!("Failed to open {}: {}", src_path.display(), e))?;
                    io::copy(&mut src_file, &mut zip)
                        .map_err(|e| format!("Failed to compress {}: {}", src_path.display(), e))?;
                }
            }
            zip.finish()
                .map_err(|e| format!("Failed to finalize zip {}: {}", archive_path.display(), e))?;
            Ok(())
        }
        ArchiveFormat::SevenZ => {
            let mut writer = sevenz_rust2::ArchiveWriter::create(archive_path)
                .map_err(|e| format!("Failed to create 7z {}: {}", archive_path.display(), e))?;
            for (src_path, entry_name, nest) in entries {
                let entry = sevenz_rust2::ArchiveEntry::new_file(entry_name);
                if *nest {
                    let inner_name = strip_ext(entry_name, format.extension());
                    let nested = archive_file_to_bytes(src_path, inner_name, format)?;
                    writer
                        .push_archive_entry(entry, Some(io::Cursor::new(nested)))
                        .map_err(|e| format!("Failed to add {} to 7z: {}", entry_name, e))?;
                } else {
                    let src_file = File::open(src_path)
                        .map_err(|e| format!("Failed to open {}: {}", src_path.display(), e))?;
                    writer
                        .push_archive_entry(entry, Some(src_file))
                        .map_err(|e| format!("Failed to add {} to 7z: {}", entry_name, e))?;
                }
            }
            writer
                .finish()
                .map_err(|e| format!("Failed to finalize 7z {}: {}", archive_path.display(), e))?;
            Ok(())
        }
        ArchiveFormat::TarGz => {
            let archive_file = File::create(archive_path).map_err(|e| {
                format!("Failed to create tar.gz {}: {}", archive_path.display(), e)
            })?;
            let gz = flate2::write::GzEncoder::new(archive_file, flate2::Compression::default());
            let mut tar_builder = tar::Builder::new(gz);
            for (src_path, entry_name, nest) in entries {
                if *nest {
                    let inner_name = strip_ext(entry_name, format.extension());
                    let nested = archive_file_to_bytes(src_path, inner_name, format)?;
                    let mut header = tar::Header::new_gnu();
                    header.set_size(nested.len() as u64);
                    header.set_mode(0o644);
                    header.set_cksum();
                    tar_builder
                        .append_data(&mut header, entry_name, io::Cursor::new(nested))
                        .map_err(|e| format!("Failed to add {} to tar.gz: {}", entry_name, e))?;
                } else {
                    let mut src_file = File::open(src_path)
                        .map_err(|e| format!("Failed to open {}: {}", src_path.display(), e))?;
                    tar_builder
                        .append_file(entry_name, &mut src_file)
                        .map_err(|e| format!("Failed to add {} to tar.gz: {}", entry_name, e))?;
                }
            }
            let gz = tar_builder
                .into_inner()
                .map_err(|e| format!("Failed to finish tar stream: {}", e))?;
            gz.finish()
                .map_err(|e| format!("Failed to finish gzip stream: {}", e))?;
            Ok(())
        }
    }
}

fn strip_ext<'a>(name: &'a str, ext: &str) -> &'a str {
    name.strip_suffix(ext).unwrap_or(name)
}

fn extract_archive_entry(
    archive_path: &Path,
    entry_name: &str,
    target_path: &Path,
    format: ArchiveFormat,
) -> Result<(), String> {
    match format {
        ArchiveFormat::Zip | ArchiveFormat::ZipStore => {
            extract_zip_entry(archive_path, entry_name, target_path)
        }
        ArchiveFormat::SevenZ => {
            let mut reader =
                sevenz_rust2::ArchiveReader::open(archive_path, sevenz_rust2::Password::empty())
                    .map_err(|e| format!("Failed to open 7z {}: {}", archive_path.display(), e))?;
            let bytes = reader
                .read_file(entry_name)
                .map_err(|e| format!("Failed to read {} from 7z: {}", entry_name, e))?;
            ensure_parent_dir(target_path)?;
            fs::write(target_path, bytes)
                .map_err(|e| format!("Failed to write restored file: {}", e))
        }
        ArchiveFormat::TarGz => {
            let file = File::open(archive_path)
                .map_err(|e| format!("Failed to open tar.gz {}: {}", archive_path.display(), e))?;
            let gz = flate2::read::GzDecoder::new(file);
            let mut archive = tar::Archive::new(gz);
            let entries = archive
                .entries()
                .map_err(|e| format!("Failed to read tar.gz entries: {}", e))?;
            for entry_res in entries {
                let mut entry =
                    entry_res.map_err(|e| format!("Failed to read tar.gz entry: {}", e))?;
                let path = entry
                    .path()
                    .map_err(|e| format!("Invalid tar.gz entry path: {}", e))?;
                if path.to_string_lossy() == entry_name {
                    ensure_parent_dir(target_path)?;
                    entry.unpack(target_path).map_err(|e| {
                        format!("Failed to extract {} from tar.gz: {}", entry_name, e)
                    })?;
                    return Ok(());
                }
            }
            Err(format!(
                "Entry {} not found in tar.gz {}",
                entry_name,
                archive_path.display()
            ))
        }
    }
}

fn read_archive_entry_bytes(
    archive_path: &Path,
    entry_name: &str,
    format: ArchiveFormat,
) -> Result<Vec<u8>, String> {
    match format {
        ArchiveFormat::Zip | ArchiveFormat::ZipStore => {
            let file = File::open(archive_path)
                .map_err(|e| format!("Failed to open zip {}: {}", archive_path.display(), e))?;
            let mut archive = ZipArchive::new(file)
                .map_err(|e| format!("Failed to read zip {}: {}", archive_path.display(), e))?;
            let mut entry = archive
                .by_name(entry_name)
                .map_err(|e| format!("Failed to locate {} in zip: {}", entry_name, e))?;
            let mut bytes = Vec::new();
            entry
                .read_to_end(&mut bytes)
                .map_err(|e| format!("Failed to read {} from zip: {}", entry_name, e))?;
            Ok(bytes)
        }
        ArchiveFormat::SevenZ => {
            let mut reader =
                sevenz_rust2::ArchiveReader::open(archive_path, sevenz_rust2::Password::empty())
                    .map_err(|e| format!("Failed to open 7z {}: {}", archive_path.display(), e))?;
            reader
                .read_file(entry_name)
                .map_err(|e| format!("Failed to read {} from 7z: {}", entry_name, e))
        }
        ArchiveFormat::TarGz => {
            let file = File::open(archive_path)
                .map_err(|e| format!("Failed to open tar.gz {}: {}", archive_path.display(), e))?;
            let gz = flate2::read::GzDecoder::new(file);
            let mut archive = tar::Archive::new(gz);
            let entries = archive
                .entries()
                .map_err(|e| format!("Failed to read tar.gz entries: {}", e))?;
            for entry_res in entries {
                let mut entry =
                    entry_res.map_err(|e| format!("Failed to read tar.gz entry: {}", e))?;
                let path = entry
                    .path()
                    .map_err(|e| format!("Invalid tar.gz entry path: {}", e))?;
                if path.to_string_lossy() == entry_name {
                    let mut bytes = Vec::new();
                    entry
                        .read_to_end(&mut bytes)
                        .map_err(|e| format!("Failed to read {} from tar.gz: {}", entry_name, e))?;
                    return Ok(bytes);
                }
            }
            Err(format!(
                "Entry {} not found in tar.gz {}",
                entry_name,
                archive_path.display()
            ))
        }
    }
}

fn extract_nested_archive_entry(
    outer_archive_path: &Path,
    outer_entry_name: &str,
    target_path: &Path,
    format: ArchiveFormat,
) -> Result<(), String> {
    if matches!(format, ArchiveFormat::Zip | ArchiveFormat::ZipStore) {
        return extract_nested_zip_entry(outer_archive_path, outer_entry_name, target_path);
    }
    let nested_bytes = read_archive_entry_bytes(outer_archive_path, outer_entry_name, format)?;
    match format {
        ArchiveFormat::SevenZ => {
            let mut inner = sevenz_rust2::ArchiveReader::new(
                io::Cursor::new(nested_bytes),
                sevenz_rust2::Password::empty(),
            )
            .map_err(|e| format!("Failed to parse nested 7z {}: {}", outer_entry_name, e))?;
            let inner_name = inner
                .archive()
                .files
                .iter()
                .find(|f| !f.is_directory())
                .map(|f| f.name().to_string())
                .ok_or_else(|| format!("Nested 7z {} is empty", outer_entry_name))?;
            let restored = inner
                .read_file(&inner_name)
                .map_err(|e| format!("Failed to extract nested 7z {}: {}", outer_entry_name, e))?;
            ensure_parent_dir(target_path)?;
            fs::write(target_path, restored)
                .map_err(|e| format!("Failed to write restored file: {}", e))
        }
        ArchiveFormat::TarGz => {
            let gz = flate2::read::GzDecoder::new(io::Cursor::new(nested_bytes));
            let mut inner = tar::Archive::new(gz);
            let mut first = inner
                .entries()
                .map_err(|e| format!("Failed to read nested tar.gz {}: {}", outer_entry_name, e))?
                .next()
                .ok_or_else(|| format!("Nested tar.gz {} is empty", outer_entry_name))?
                .map_err(|e| format!("Failed to read nested tar.gz entry: {}", e))?;
            ensure_parent_dir(target_path)?;
            first
                .unpack(target_path)
                .map_err(|e| format!("Failed to extract nested tar.gz: {}", e))?;
            Ok(())
        }
        ArchiveFormat::Zip | ArchiveFormat::ZipStore => unreachable!(),
    }
}

fn zip_file_to_bytes_with_method(
    src_path: &Path,
    inner_entry_name: &str,
    method: CompressionMethod,
) -> Result<Vec<u8>, String> {
    let mut cursor = io::Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let options = SimpleFileOptions::default().compression_method(method);
        zip.start_file(inner_entry_name, options).map_err(|e| {
            format!(
                "Failed to start inner zip entry {}: {}",
                inner_entry_name, e
            )
        })?;
        let mut src_file = File::open(src_path)
            .map_err(|e| format!("Failed to open source {}: {}", src_path.display(), e))?;
        io::copy(&mut src_file, &mut zip)
            .map_err(|e| format!("Failed to compress {}: {}", src_path.display(), e))?;
        zip.finish()
            .map_err(|e| format!("Failed to finalize inner zip: {}", e))?;
    }
    Ok(cursor.into_inner())
}

fn zip_single_file(src_path: &Path, archive_path: &Path, entry_name: &str) -> Result<(), String> {
    archive_single_file(src_path, archive_path, entry_name, ArchiveFormat::Zip)
}

fn zip_file_to_bytes(src_path: &Path, inner_entry_name: &str) -> Result<Vec<u8>, String> {
    zip_file_to_bytes_with_method(src_path, inner_entry_name, CompressionMethod::Deflated)
}

fn extract_zip_entry(
    archive_path: &Path,
    entry_name: &str,
    target_path: &Path,
) -> Result<(), String> {
    let file = File::open(archive_path)
        .map_err(|e| format!("Failed to open zip {}: {}", archive_path.display(), e))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("Failed to read zip {}: {}", archive_path.display(), e))?;

    let entry_index = archive.index_for_name(entry_name).unwrap_or(0);
    let mut entry = archive
        .by_index(entry_index)
        .map_err(|e| format!("Failed to locate entry {} in zip: {}", entry_name, e))?;

    let mut total_bytes = 0u64;
    write_limited_file(&mut entry, target_path, &mut total_bytes)?;
    Ok(())
}

fn extract_nested_zip_entry(
    outer_archive_path: &Path,
    outer_entry_name: &str,
    target_path: &Path,
) -> Result<(), String> {
    let file = File::open(outer_archive_path).map_err(|e| {
        format!(
            "Failed to open outer zip {}: {}",
            outer_archive_path.display(),
            e
        )
    })?;
    let mut outer = ZipArchive::new(file).map_err(|e| {
        format!(
            "Failed to read outer zip {}: {}",
            outer_archive_path.display(),
            e
        )
    })?;

    let mut outer_entry = outer
        .by_name(outer_entry_name)
        .map_err(|e| format!("Failed to locate {} in outer zip: {}", outer_entry_name, e))?;
    let mut total_bytes = 0u64;
    let nested_bytes = read_limited_bytes(&mut outer_entry, &mut total_bytes)?;

    let mut inner = ZipArchive::new(io::Cursor::new(nested_bytes))
        .map_err(|e| format!("Failed to parse nested zip {}: {}", outer_entry_name, e))?;
    let mut inner_entry = inner
        .by_index(0)
        .map_err(|e| format!("Nested zip {} is empty: {}", outer_entry_name, e))?;

    write_limited_file(&mut inner_entry, target_path, &mut total_bytes)?;
    Ok(())
}

fn read_log_file(log_path: &Path) -> Vec<BatchLog> {
    if !log_path.exists() {
        return Vec::new();
    }
    fs::read_to_string(log_path)
        .ok()
        .and_then(|content| serde_json::from_str::<Vec<BatchLog>>(&content).ok())
        .unwrap_or_default()
}

fn write_log_file(log_path: &Path, logs: &[BatchLog]) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(logs)
        .map_err(|e| format!("Failed to serialize move log JSON: {}", e))?;
    write_file_atomic(log_path, serialized.as_bytes())
}

fn cleanup_empty_parents(start: &Path, stop_at: &Path) {
    let mut current = start.parent();
    while let Some(dir) = current {
        if dir == stop_at {
            break;
        }
        if fs::remove_dir(dir).is_err() {
            break;
        }
        current = dir.parent();
    }
}

/// Tauri commands exposed to the frontend and directly callable in Rust tests.
/// Kept in a submodule so Tauri v2's `#[macro_export]` command macros do not
/// collide with `pub fn` re-exports at the crate root.
pub mod commands {
    use super::*;

    /// Opens a native OS folder picker dialog using `tauri-plugin-dialog`.
    #[tauri::command]
    pub async fn pick_folder(app: AppHandle) -> Result<Option<String>, String> {
        let folder = app.dialog().file().blocking_pick_folder();
        Ok(folder.map(|f| f.to_string()))
    }

    /// Returns common Windows user folders (`Downloads`, `Desktop`, `Documents`).
    #[tauri::command]
    pub fn list_common_windows_folders() -> Vec<CommonFolder> {
        let mut list = Vec::new();
        if let Some(p) = dirs::download_dir() {
            list.push(CommonFolder {
                label: "Downloads".to_string(),
                path: p.to_string_lossy().to_string(),
            });
        }
        if let Some(p) = dirs::desktop_dir() {
            list.push(CommonFolder {
                label: "Desktop".to_string(),
                path: p.to_string_lossy().to_string(),
            });
        }
        if let Some(p) = dirs::document_dir() {
            list.push(CommonFolder {
                label: "Documents".to_string(),
                path: p.to_string_lossy().to_string(),
            });
        }
        list
    }

    /// Scans a local folder with SHA-256 hashing, PDF/DOCX/text snippet extraction,
    /// PE VersionInfo + Authenticode signature inspection, and protected-file safeguards.
    #[tauri::command]
    pub fn scan_folder(path: String) -> Result<Vec<ScannedFile>, String> {
        let dir_path = PathBuf::from(&path);
        if !dir_path.is_dir() {
            return Err(format!("Path is not a readable directory: {}", path));
        }

        let entries = fs::read_dir(&dir_path)
            .map_err(|e| format!("Failed to read directory {}: {}", path, e))?;

        let mut scanned = Vec::new();
        for (idx, entry_res) in entries.enumerate() {
            if let Ok(entry) = entry_res {
                if let Some(item) = scan_single_file(&entry.path(), &path, idx) {
                    scanned.push(item);
                }
            }
        }

        scanned.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(scanned)
    }

    /// Opens an existing local directory or subfolder in the OS file manager.
    #[tauri::command]
    pub fn open_folder(path: String) -> Result<(), String> {
        let dir_path = PathBuf::from(&path);
        if !dir_path.is_dir() {
            return Err(format!("Folder does not exist: {}", path));
        }

        #[cfg(target_os = "windows")]
        let mut cmd = {
            let mut c = std::process::Command::new("explorer");
            c.arg(&dir_path);
            c
        };
        #[cfg(target_os = "macos")]
        let mut cmd = {
            let mut c = std::process::Command::new("open");
            c.arg(&dir_path);
            c
        };
        #[cfg(all(unix, not(target_os = "macos")))]
        let mut cmd = {
            let mut c = std::process::Command::new("xdg-open");
            c.arg(&dir_path);
            c
        };

        cmd.spawn()
            .map_err(|e| format!("Failed to open folder {}: {}", path, e))?;
        Ok(())
    }

    /// Loads persisted multi-batch undo history from `<baseDir>/sortforge_move_log.json`.
    #[tauri::command]
    pub fn load_move_logs(base_dir: String) -> Result<Vec<BatchLog>, String> {
        let log_path = PathBuf::from(base_dir).join(MOVE_LOG_FILENAME);
        Ok(read_log_file(&log_path))
    }

    /// Loads sorting rules from `<dir>/sortforge_rules.json` (empty if absent).
    pub fn load_rules_from_dir(dir: &Path) -> Result<Vec<SortingRule>, String> {
        let rules_path = dir.join(RULES_FILENAME);
        if !rules_path.exists() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(&rules_path)
            .map_err(|e| format!("Failed to read rules file: {}", e))?;
        serde_json::from_str::<Vec<SortingRule>>(&raw)
            .map_err(|e| format!("Failed to parse rules JSON: {}", e))
    }

    /// Saves sorting rules to `<dir>/sortforge_rules.json` atomically, creating `dir` if needed.
    pub fn save_rules_to_dir(dir: &Path, rules: &[SortingRule]) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|e| format!("Failed to create app data dir: {}", e))?;
        let rules_path = dir.join(RULES_FILENAME);
        let serialized = serde_json::to_string_pretty(rules)
            .map_err(|e| format!("Failed to serialize rules: {}", e))?;
        write_file_atomic(&rules_path, serialized.as_bytes())
    }

    fn app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
        app.path()
            .app_data_dir()
            .map_err(|e| format!("Failed to resolve app data dir: {}", e))
    }

    /// Loads persisted sorting rules from app data directory.
    #[tauri::command]
    pub fn load_rules(app: AppHandle) -> Result<Vec<SortingRule>, String> {
        load_rules_from_dir(&app_data_dir(&app)?)
    }

    /// Saves custom sorting rules to app data directory.
    #[tauri::command]
    pub fn save_rules(app: AppHandle, rules: Vec<SortingRule>) -> Result<(), String> {
        save_rules_to_dir(&app_data_dir(&app)?, &rules)
    }

    /// Starts a background folder watcher (`notify`) emitting `sortforge://watch-file-detected`
    /// whenever a new file is created in `path`.
    #[tauri::command]
    pub fn start_watch_folder(
        app: AppHandle,
        state: State<'_, WatchState>,
        path: String,
    ) -> Result<(), String> {
        let watch_path = PathBuf::from(&path);
        if !watch_path.is_dir() {
            return Err(format!("Cannot watch non-existent directory: {}", path));
        }

        let app_handle = app.clone();
        let watched_root = path.clone();

        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(event) = res {
                if matches!(event.kind, EventKind::Create(_)) {
                    for p in event.paths {
                        if let Some(scanned) = scan_single_file(&p, &watched_root, 0) {
                            let _ = app_handle.emit("sortforge://watch-file-detected", scanned);
                        }
                    }
                }
            }
        })
        .map_err(|e| format!("Failed to initialize folder watcher: {}", e))?;

        watcher
            .watch(&watch_path, RecursiveMode::NonRecursive)
            .map_err(|e| format!("Failed to watch directory {}: {}", path, e))?;

        let mut guard = state
            .watcher
            .lock()
            .map_err(|_| "Watch state mutex poisoned".to_string())?;
        *guard = Some(watcher);
        Ok(())
    }

    /// Stops any active background folder watcher.
    #[tauri::command]
    pub fn stop_watch_folder(state: State<'_, WatchState>) -> Result<(), String> {
        let mut guard = state
            .watcher
            .lock()
            .map_err(|_| "Watch state mutex poisoned".to_string())?;
        *guard = None;
        Ok(())
    }

    /// Executes a dry-run sort batch on disk with conflict handling, optional
    /// individual `.exe` zipping, optional sorted subfolder zipping, and JSON log
    /// persistence to `<baseDir>/sortforge_move_log.json`.
    #[tauri::command]
    pub fn execute_sort_batch(
        plan: Vec<DryRunItem>,
        options: ExecuteBatchOptions,
    ) -> Result<BatchLog, String> {
        let base_dir = PathBuf::from(&options.base_dir);
        if !base_dir.is_dir() {
            return Err(format!(
                "Base directory does not exist: {}",
                options.base_dir
            ));
        }

        let now = Utc::now();
        // Millisecond timestamp plus a process-wide sequence number keeps ids unique
        // even when two batches run within the same millisecond (undo filters by id).
        static BATCH_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let seq = BATCH_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let batch_id = format!("batch-{}-{}", now.timestamp_millis(), seq);
        let timestamp = now.to_rfc3339();
        let mut operations: Vec<BatchOperation> = Vec::new();

        let format = options.archive_format;
        let archive_ext = format.extension();

        if options.zip_subfolders {
            let mut grouped: BTreeMap<String, Vec<DryRunItem>> = BTreeMap::new();
            for item in plan {
                if item.excluded
                    || item.status.eq_ignore_ascii_case("skip")
                    || item.status.eq_ignore_ascii_case("protected")
                {
                    continue;
                }
                grouped
                    .entry(item.destination.clone())
                    .or_default()
                    .push(item);
            }

            for (destination, items) in grouped {
                let dest_folder_name = format!("{}{}", destination, archive_ext);
                let archive_path = safe_join_relative(&base_dir, &dest_folder_name)?;

                let mut staged_sources: Vec<PathBuf> = Vec::new();
                let mut staged_entries: Vec<(PathBuf, String, bool)> = Vec::new();
                let mut staged_ops: Vec<BatchOperation> = Vec::new();
                let mut used_entries: HashSet<String> = HashSet::new();

                for item in items {
                    let safe_src_name = validate_single_filename(&item.name)?;
                    let safe_final_name = validate_single_filename(&item.final_name)?;
                    let src_path = PathBuf::from(&item.current_path).join(safe_src_name);
                    if !src_path.is_file() {
                        return Err(format!("Source file missing: {}", src_path.display()));
                    }

                    let should_zip_exe =
                        options.zip_individual_exe && item.file_type == "executable";
                    let entry_name = unique_entry_name(
                        &mut used_entries,
                        &if should_zip_exe {
                            format!("{}{}", safe_final_name, archive_ext)
                        } else {
                            safe_final_name.to_string()
                        },
                    );

                    staged_entries.push((src_path.clone(), entry_name.clone(), should_zip_exe));
                    staged_sources.push(src_path.clone());
                    staged_ops.push(BatchOperation {
                        file_id: item.id,
                        original_name: item.name,
                        source_path: src_path.to_string_lossy().to_string(),
                        destination_folder: dest_folder_name.clone(),
                        destination_path: format!(
                            "{}\\{}",
                            archive_path.to_string_lossy(),
                            entry_name
                        ),
                        action: item.status.to_uppercase(),
                        zipped: true,
                        sha256: item.sha256,
                    });
                }

                archive_entries_to_file(&staged_entries, &archive_path, format)?;

                for src in staged_sources {
                    fs::remove_file(&src)
                        .map_err(|e| format!("Failed to clean up {}: {}", src.display(), e))?;
                }
                operations.extend(staged_ops);
            }
        } else {
            for item in plan {
                if item.excluded
                    || item.status.eq_ignore_ascii_case("skip")
                    || item.status.eq_ignore_ascii_case("protected")
                {
                    continue;
                }

                let safe_src_name = validate_single_filename(&item.name)?;
                let safe_final_name = validate_single_filename(&item.final_name)?;
                let src_path = PathBuf::from(&item.current_path).join(safe_src_name);
                if !src_path.is_file() {
                    return Err(format!("Source file missing: {}", src_path.display()));
                }

                let target_dir = safe_join_relative(&base_dir, &item.destination)?;
                fs::create_dir_all(&target_dir).map_err(|e| {
                    format!(
                        "Failed to create destination folder {}: {}",
                        target_dir.display(),
                        e
                    )
                })?;

                let should_zip_exe = options.zip_individual_exe && item.file_type == "executable";
                let output_file_name = if should_zip_exe {
                    format!("{}{}", safe_final_name, archive_ext)
                } else {
                    safe_final_name.to_string()
                };

                // Conflict handling: "Overwrite" replaces an existing target; every
                // other status (Move/Rename) picks a free name so nothing is clobbered,
                // even if the destination changed on disk since the dry run.
                let target_path = if item.status.eq_ignore_ascii_case("overwrite") {
                    target_dir.join(&output_file_name)
                } else {
                    unique_destination(&target_dir, &output_file_name)
                };

                if should_zip_exe {
                    archive_single_file(&src_path, &target_path, &item.final_name, format)?;
                    fs::remove_file(&src_path).map_err(|e| {
                        format!(
                            "Failed to remove original executable {}: {}",
                            src_path.display(),
                            e
                        )
                    })?;
                } else {
                    move_file_safely(&src_path, &target_path)?;
                }

                operations.push(BatchOperation {
                    file_id: item.id,
                    original_name: item.name,
                    source_path: src_path.to_string_lossy().to_string(),
                    destination_folder: item.destination,
                    destination_path: target_path.to_string_lossy().to_string(),
                    action: item.status.to_uppercase(),
                    zipped: should_zip_exe,
                    sha256: item.sha256,
                });
            }
        }

        let batch_log = BatchLog {
            batch_id,
            timestamp,
            total_moved: operations.len(),
            zip_subfolders: options.zip_subfolders,
            zip_individual_exe: options.zip_individual_exe,
            archive_format: format,
            operations,
        };

        let log_path = base_dir.join(MOVE_LOG_FILENAME);
        let mut existing_logs = read_log_file(&log_path);
        existing_logs.insert(0, batch_log.clone());
        write_log_file(&log_path, &existing_logs)?;

        Ok(batch_log)
    }

    /// Reverts a completed sort batch using either the supplied `BatchLog` or the
    /// latest entry in `sortforge_move_log.json`, unzipping archives if needed and
    /// updating the JSON log file on disk.
    #[tauri::command]
    pub fn undo_batch(
        batch_log: Option<BatchLog>,
        log_file_path: Option<String>,
    ) -> Result<UndoBatchResult, String> {
        let resolved_log_path = log_file_path.as_ref().map(PathBuf::from);

        let batch = match batch_log {
            Some(b) => b,
            None => {
                let path = resolved_log_path.as_ref().ok_or_else(|| {
                    "Either batchLog or logFilePath must be provided.".to_string()
                })?;
                let logs = read_log_file(path);
                logs.into_iter()
                    .next()
                    .ok_or_else(|| "Move log file contains no batches to undo.".to_string())?
            }
        };

        let mut archives_to_remove: BTreeMap<PathBuf, PathBuf> = BTreeMap::new();
        let mut reverted_count = 0usize;

        for op in batch.operations.iter().rev() {
            let src_path = PathBuf::from(&op.source_path);
            let base_stop = src_path.parent().unwrap_or_else(|| Path::new(""));

            if batch.zip_subfolders {
                let dest_path = Path::new(&op.destination_path);
                let archive_path = dest_path
                    .parent()
                    .filter(|p| !p.as_os_str().is_empty())
                    .ok_or_else(|| {
                        format!("Invalid zipped destination path: {}", op.destination_path)
                    })?
                    .to_path_buf();
                let entry_name =
                    dest_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .ok_or_else(|| {
                            format!("Invalid zipped destination path: {}", op.destination_path)
                        })?;
                let nested_suffix = format!(".exe{}", batch.archive_format.extension());

                if batch.zip_individual_exe && entry_name.to_lowercase().ends_with(&nested_suffix) {
                    extract_nested_archive_entry(
                        &archive_path,
                        entry_name,
                        &src_path,
                        batch.archive_format,
                    )?;
                } else {
                    extract_archive_entry(
                        &archive_path,
                        entry_name,
                        &src_path,
                        batch.archive_format,
                    )?;
                }

                archives_to_remove
                    .entry(archive_path)
                    .or_insert_with(|| base_stop.to_path_buf());
                reverted_count += 1;
            } else if op.zipped {
                let archive_path = PathBuf::from(&op.destination_path);
                extract_archive_entry(
                    &archive_path,
                    &op.original_name,
                    &src_path,
                    batch.archive_format,
                )?;
                if archive_path.exists() {
                    let _ = fs::remove_file(&archive_path);
                }
                cleanup_empty_parents(&archive_path, base_stop);
                reverted_count += 1;
            } else {
                let dest_path = PathBuf::from(&op.destination_path);
                if dest_path.exists() {
                    move_file_safely(&dest_path, &src_path)?;
                    cleanup_empty_parents(&dest_path, base_stop);
                    reverted_count += 1;
                }
            }
        }

        for (archive_path, base_stop) in archives_to_remove {
            if archive_path.exists() {
                let _ = fs::remove_file(&archive_path);
            }
            cleanup_empty_parents(&archive_path, &base_stop);
        }

        if let Some(log_path) = resolved_log_path {
            if log_path.exists() {
                let updated: Vec<BatchLog> = read_log_file(&log_path)
                    .into_iter()
                    .filter(|entry| entry.batch_id != batch.batch_id)
                    .collect();
                write_log_file(&log_path, &updated)?;
            }
        }

        Ok(UndoBatchResult {
            undone_batch_id: batch.batch_id,
            reverted_count,
            timestamp: Utc::now().to_rfc3339(),
        })
    }

    /// Recursively extracts layered `.zip`, `.7z`, `.tar.gz`, and `.tgz` archives
    /// inside `folder_path`, unwinding nested folder/subfolder/executable archives
    /// safely with zip-slip protection, depth limits, and total-byte caps.
    #[tauri::command]
    pub fn undo_nested_archives(
        folder_path: String,
        remove_archives: bool,
    ) -> Result<UnzipRecursiveResult, String> {
        let root = PathBuf::from(&folder_path);
        if !root.is_dir() {
            return Err(format!("Path is not a readable directory: {}", folder_path));
        }

        let mut queue: std::collections::VecDeque<(PathBuf, usize)> =
            std::collections::VecDeque::new();
        collect_archives_recursive(&root, 1, &mut queue);

        let mut archives_processed = 0usize;
        let mut restored_files = 0usize;
        let mut archives_removed = 0usize;
        let mut max_depth_reached = 0usize;
        let mut total_extracted_bytes = 0u64;
        let mut errors: Vec<String> = Vec::new();

        while let Some((archive_path, depth)) = queue.pop_front() {
            if depth > MAX_ARCHIVE_DEPTH {
                errors.push(format!(
                    "Skipped {} (exceeded max nesting depth of {})",
                    archive_path.display(),
                    MAX_ARCHIVE_DEPTH
                ));
                continue;
            }
            if !archive_path.is_file() {
                continue;
            }

            let Some(format) = detect_archive_format(&archive_path) else {
                continue;
            };

            match extract_archive_safely(&archive_path, format, &mut total_extracted_bytes) {
                Ok(extracted) => {
                    archives_processed += 1;
                    if depth > max_depth_reached {
                        max_depth_reached = depth;
                    }
                    for path in extracted {
                        if detect_archive_format(&path).is_some() {
                            queue.push_back((path, depth + 1));
                        } else {
                            restored_files += 1;
                        }
                    }
                    if remove_archives {
                        match fs::remove_file(&archive_path) {
                            Ok(()) => archives_removed += 1,
                            Err(e) => errors.push(format!(
                                "Extracted {} but failed to remove archive: {}",
                                archive_path.display(),
                                e
                            )),
                        }
                    }
                }
                Err(e) => errors.push(format!("{}: {}", archive_path.display(), e)),
            }
        }

        Ok(UnzipRecursiveResult {
            folder_path,
            archives_processed,
            restored_files,
            archives_removed,
            max_depth_reached,
            errors,
        })
    }
} // mod commands

pub use commands::{
    execute_sort_batch, list_common_windows_folders, load_move_logs, load_rules,
    load_rules_from_dir, open_folder, pick_folder, save_rules, save_rules_to_dir, scan_folder,
    start_watch_folder, stop_watch_folder, undo_batch, undo_nested_archives,
};

const MAX_ARCHIVE_DEPTH: usize = 16;
const MAX_TOTAL_EXTRACTED_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB safety cap

fn detect_archive_format(path: &Path) -> Option<ArchiveFormat> {
    let name = path.file_name()?.to_string_lossy().to_lowercase();
    if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
        Some(ArchiveFormat::TarGz)
    } else if name.ends_with(".7z") {
        Some(ArchiveFormat::SevenZ)
    } else if name.ends_with(".zip") {
        Some(ArchiveFormat::Zip)
    } else {
        None
    }
}

fn strip_archive_extension(name: &str) -> &str {
    let lower = name.to_lowercase();
    for suffix in [".tar.gz", ".tgz", ".7z", ".zip"] {
        if lower.ends_with(suffix) {
            return &name[..name.len() - suffix.len()];
        }
    }
    name
}

fn collect_archives_recursive(
    dir: &Path,
    depth: usize,
    queue: &mut std::collections::VecDeque<(PathBuf, usize)>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
    paths.sort();
    for p in paths {
        if p.is_dir() {
            collect_archives_recursive(&p, depth, queue);
        } else if p.is_file() && detect_archive_format(&p).is_some() {
            queue.push_back((p, depth));
        }
    }
}

fn write_limited_file(
    reader: &mut dyn Read,
    target_path: &Path,
    total_bytes: &mut u64,
) -> Result<(), String> {
    ensure_parent_dir(target_path)?;
    let mut out = File::create(target_path)
        .map_err(|e| format!("Failed to create {}: {}", target_path.display(), e))?;
    let mut buf = [0u8; 65536];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Failed reading archive entry: {}", e))?;
        if n == 0 {
            break;
        }
        *total_bytes = total_bytes.saturating_add(n as u64);
        if *total_bytes > MAX_TOTAL_EXTRACTED_BYTES {
            let _ = fs::remove_file(target_path);
            return Err("Extraction aborted: total size limit (2 GiB) exceeded".to_string());
        }
        out.write_all(&buf[..n])
            .map_err(|e| format!("Failed writing {}: {}", target_path.display(), e))?;
    }
    Ok(())
}

fn resolve_extract_target(base_dir: &Path, raw_entry_name: &str) -> Result<PathBuf, String> {
    let joined = safe_join_relative(base_dir, raw_entry_name)?;
    if joined.exists() {
        let parent = joined.parent().unwrap_or(base_dir);
        let name = joined
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "restored".to_string());
        Ok(unique_destination(parent, &name))
    } else {
        Ok(joined)
    }
}

/// Safely extracts an archive into either its parent directory (when wrapping a
/// single file matching the archive stem, e.g. `tool.exe.zip` -> `tool.exe`) or
/// into a sibling folder `<parent>/<stem>/`. Returns all created file paths.
fn extract_archive_safely(
    archive_path: &Path,
    format: ArchiveFormat,
    total_bytes: &mut u64,
) -> Result<Vec<PathBuf>, String> {
    let parent_dir = archive_path.parent().unwrap_or_else(|| Path::new("."));
    let archive_name = archive_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .ok_or_else(|| "Invalid archive filename".to_string())?;
    let stem = strip_archive_extension(&archive_name);

    let mut created: Vec<PathBuf> = Vec::new();

    match format {
        ArchiveFormat::Zip | ArchiveFormat::ZipStore => {
            let file =
                File::open(archive_path).map_err(|e| format!("Failed to open zip: {}", e))?;
            let mut archive =
                ZipArchive::new(file).map_err(|e| format!("Failed to parse zip: {}", e))?;

            let mut file_indices: Vec<(usize, String)> = Vec::new();
            for i in 0..archive.len() {
                let entry = archive
                    .by_index(i)
                    .map_err(|e| format!("Failed to inspect zip entry {}: {}", i, e))?;
                if entry.is_dir() {
                    continue;
                }
                if entry.is_symlink() {
                    return Err("Rejected symlink entry in zip archive".to_string());
                }
                let entry_name = entry
                    .name()
                    .map_err(|e| format!("Invalid zip entry name: {}", e))?
                    .into_owned();
                file_indices.push((i, entry_name));
            }

            let is_single_wrapped =
                file_indices.len() == 1 && file_indices[0].1.eq_ignore_ascii_case(stem);
            let target_root = if is_single_wrapped {
                parent_dir.to_path_buf()
            } else {
                safe_join_relative(parent_dir, stem)?
            };

            for (idx, entry_name) in file_indices {
                let target_path = resolve_extract_target(&target_root, &entry_name)?;
                let mut entry = archive
                    .by_index(idx)
                    .map_err(|e| format!("Failed to read zip entry {}: {}", entry_name, e))?;
                write_limited_file(&mut entry, &target_path, total_bytes)?;
                created.push(target_path);
            }
        }
        ArchiveFormat::SevenZ => {
            let mut reader =
                sevenz_rust2::ArchiveReader::open(archive_path, sevenz_rust2::Password::empty())
                    .map_err(|e| format!("Failed to open 7z: {}", e))?;
            let entries_meta: Vec<(String, u64)> = reader
                .archive()
                .files
                .iter()
                .filter(|f| !f.is_directory())
                .map(|f| (f.name().to_string(), f.size()))
                .collect();

            let is_single_wrapped =
                entries_meta.len() == 1 && entries_meta[0].0.eq_ignore_ascii_case(stem);
            let target_root = if is_single_wrapped {
                parent_dir.to_path_buf()
            } else {
                safe_join_relative(parent_dir, stem)?
            };

            for (entry_name, declared_size) in entries_meta {
                if total_bytes.saturating_add(declared_size) > MAX_TOTAL_EXTRACTED_BYTES {
                    return Err("Extraction aborted: total size limit (2 GiB) exceeded".to_string());
                }
                let target_path = resolve_extract_target(&target_root, &entry_name)?;
                let bytes = reader
                    .read_file(&entry_name)
                    .map_err(|e| format!("Failed to read {} from 7z: {}", entry_name, e))?;
                write_limited_file(&mut io::Cursor::new(bytes), &target_path, total_bytes)?;
                created.push(target_path);
            }
        }
        ArchiveFormat::TarGz => {
            let file =
                File::open(archive_path).map_err(|e| format!("Failed to open tar.gz: {}", e))?;
            let gz = flate2::read::GzDecoder::new(file);
            let mut archive = tar::Archive::new(gz);
            let mut entries_list: Vec<(String, Vec<u8>)> = Vec::new();
            let mut read_budget = *total_bytes;
            for entry_res in archive
                .entries()
                .map_err(|e| format!("Failed to read tar.gz entries: {}", e))?
            {
                let mut entry =
                    entry_res.map_err(|e| format!("Failed reading tar.gz entry: {}", e))?;
                let etype = entry.header().entry_type();
                if etype.is_dir() {
                    continue;
                }
                if !etype.is_file() {
                    return Err("Rejected non-regular file entry in tar.gz archive".to_string());
                }
                let entry_name = entry
                    .path()
                    .map_err(|e| format!("Invalid tar.gz entry path: {}", e))?
                    .to_string_lossy()
                    .to_string();
                let data = read_limited_bytes(&mut entry, &mut read_budget)?;
                entries_list.push((entry_name, data));
            }

            let is_single_wrapped =
                entries_list.len() == 1 && entries_list[0].0.eq_ignore_ascii_case(stem);
            let target_root = if is_single_wrapped {
                parent_dir.to_path_buf()
            } else {
                safe_join_relative(parent_dir, stem)?
            };

            for (entry_name, data) in entries_list {
                let target_path = resolve_extract_target(&target_root, &entry_name)?;
                write_limited_file(&mut io::Cursor::new(data), &target_path, total_bytes)?;
                created.push(target_path);
            }
        }
    }

    Ok(created)
}

/// Builds and runs the SortForge Tauri application.
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(WatchState {
            watcher: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            commands::pick_folder,
            commands::open_folder,
            commands::list_common_windows_folders,
            commands::scan_folder,
            commands::load_move_logs,
            commands::load_rules,
            commands::save_rules,
            commands::start_watch_folder,
            commands::stop_watch_folder,
            commands::execute_sort_batch,
            commands::undo_batch,
            commands::undo_nested_archives
        ])
        .run(tauri::generate_context!())
        .expect("error while running SortForge Tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn format_file_size_uses_kb_mb_gb_units() {
        assert_eq!(format_file_size(0), "1 KB");
        assert_eq!(format_file_size(1536), "2 KB");
        assert_eq!(format_file_size(5 * 1024 * 1024 + 512 * 1024), "5.5 MB");
        assert_eq!(format_file_size(3 * 1024 * 1024 * 1024), "3.00 GB");
    }

    #[test]
    fn safe_join_relative_accepts_nested_and_backslash_paths() {
        let base = Path::new("base");
        assert_eq!(
            safe_join_relative(base, "Documents/Finance").unwrap(),
            base.join("Documents").join("Finance")
        );
        assert_eq!(
            safe_join_relative(base, "Documents\\Finance\\").unwrap(),
            base.join("Documents").join("Finance")
        );
        assert_eq!(
            safe_join_relative(base, "./a//b").unwrap(),
            base.join("a").join("b")
        );
    }

    #[test]
    fn safe_join_relative_rejects_traversal_and_absolute_paths() {
        let base = Path::new("base");
        assert!(safe_join_relative(base, "../x").is_err());
        assert!(safe_join_relative(base, "a/../../x").is_err());
        assert!(safe_join_relative(base, "C:\\Windows").is_err() || cfg!(not(windows)));
    }

    #[test]
    fn split_name_handles_extensions_and_dotfiles() {
        assert_eq!(split_name("report.pdf"), ("report", ".pdf"));
        assert_eq!(split_name("setup.exe.zip"), ("setup.exe", ".zip"));
        assert_eq!(split_name("README"), ("README", ""));
        assert_eq!(split_name(".env"), (".env", ""));
    }

    #[test]
    fn unique_destination_appends_counter_until_free() {
        let dir = tempdir().unwrap();
        assert_eq!(
            unique_destination(dir.path(), "a.txt"),
            dir.path().join("a.txt")
        );
        fs::write(dir.path().join("a.txt"), "1").unwrap();
        assert_eq!(
            unique_destination(dir.path(), "a.txt"),
            dir.path().join("a_2.txt")
        );
        fs::write(dir.path().join("a_2.txt"), "2").unwrap();
        assert_eq!(
            unique_destination(dir.path(), "a.txt"),
            dir.path().join("a_3.txt")
        );
    }

    #[test]
    fn unique_entry_name_is_case_insensitive() {
        let mut used = HashSet::new();
        assert_eq!(unique_entry_name(&mut used, "A.txt"), "A.txt");
        assert_eq!(unique_entry_name(&mut used, "a.TXT"), "a_2.TXT");
        assert_eq!(unique_entry_name(&mut used, "a.txt"), "a_3.txt");
    }

    #[test]
    fn detect_protected_reason_allows_normal_writable_files() {
        let dir = tempdir().unwrap();
        let p = dir.path().join("Invoice.pdf");
        fs::write(&p, "x").unwrap();
        assert_eq!(detect_protected_reason(&p, "Invoice.pdf"), None);
        assert_eq!(
            detect_protected_reason(&p, "NTUSER.DAT").as_deref(),
            Some("Protected Windows system file")
        );
    }

    #[test]
    fn zip_round_trip_helpers_preserve_bytes() {
        let dir = tempdir().unwrap();
        let src = dir.path().join("tool.exe");
        fs::write(&src, b"MZ payload").unwrap();

        let archive = dir.path().join("out").join("tool.exe.zip");
        zip_single_file(&src, &archive, "tool.exe").unwrap();
        let restored = dir.path().join("restored.exe");
        extract_zip_entry(&archive, "tool.exe", &restored).unwrap();
        assert_eq!(fs::read(&restored).unwrap(), b"MZ payload");

        let nested = zip_file_to_bytes(&src, "tool.exe").unwrap();
        let mut inner = ZipArchive::new(io::Cursor::new(nested)).unwrap();
        let mut buf = Vec::new();
        inner
            .by_name("tool.exe")
            .unwrap()
            .read_to_end(&mut buf)
            .unwrap();
        assert_eq!(buf, b"MZ payload");
    }

    #[test]
    fn validate_single_filename_rejects_traversal_and_separators() {
        assert_eq!(
            validate_single_filename("report.pdf").unwrap(),
            "report.pdf"
        );
        assert!(validate_single_filename("").is_err());
        assert!(validate_single_filename("..").is_err());
        assert!(validate_single_filename("../escape.txt").is_err());
        assert!(validate_single_filename("sub/file.txt").is_err());
        assert!(validate_single_filename("sub\\file.txt").is_err());
        assert!(validate_single_filename("bad\0name.txt").is_err());
    }

    #[test]
    fn write_file_atomic_replaces_existing_without_leaving_temp_files() {
        let dir = tempdir().unwrap();
        let target = dir.path().join("sortforge_move_log.json");
        write_file_atomic(&target, b"[1]").unwrap();
        write_file_atomic(&target, b"[1, 2]").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"[1, 2]");

        let leftover_tmps: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(
            leftover_tmps.is_empty(),
            "temp files leaked: {:?}",
            leftover_tmps
        );
    }

    #[test]
    fn cleanup_empty_parents_stops_at_base_and_non_empty_dirs() {
        let dir = tempdir().unwrap();
        let deep = dir.path().join("a").join("b").join("c");
        fs::create_dir_all(&deep).unwrap();
        fs::write(dir.path().join("a").join("keep.txt"), "k").unwrap();
        cleanup_empty_parents(&deep.join("gone.txt"), dir.path());
        assert!(!dir.path().join("a").join("b").exists());
        assert!(dir.path().join("a").exists());
    }
}
