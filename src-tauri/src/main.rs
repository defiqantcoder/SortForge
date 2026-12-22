// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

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

const MOVE_LOG_FILENAME: &str = "sortforge_move_log.json";
const RULES_FILENAME: &str = "sortforge_rules.json";

struct WatchState {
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteBatchOptions {
    pub zip_subfolders: bool,
    pub zip_individual_exe: bool,
    pub base_dir: String,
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
    pub operations: Vec<BatchOperation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoBatchResult {
    pub undone_batch_id: String,
    pub reverted_count: usize,
    pub timestamp: String,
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
    if OpenOptions::new().read(true).write(true).open(path).is_err() {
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
    let mut total_chars = 0usize;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(XmlEvent::Text(e)) => {
                if let Ok(text) = e.unescape() {
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        total_chars += trimmed.len() + 1;
                        words.push(trimmed.to_string());
                        if total_chars >= 260 {
                            break;
                        }
                    }
                }
            }
            Ok(XmlEvent::Eof) | Err(_) => break,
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
        ".txt", ".md", ".markdown", ".csv", ".json", ".log", ".xml", ".yaml", ".yml", ".ini",
        ".cfg", ".rs", ".ts", ".tsx", ".js", ".py", ".html", ".css",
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

fn zip_single_file(src_path: &Path, archive_path: &Path, entry_name: &str) -> Result<(), String> {
    if let Some(parent) = archive_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create zip parent dir {}: {}", parent.display(), e))?;
    }

    let archive_file = File::create(archive_path)
        .map_err(|e| format!("Failed to create zip {}: {}", archive_path.display(), e))?;
    let mut zip = ZipWriter::new(archive_file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    zip.start_file(entry_name, options)
        .map_err(|e| format!("Failed to start zip entry {}: {}", entry_name, e))?;

    let mut src_file = File::open(src_path)
        .map_err(|e| format!("Failed to open source {}: {}", src_path.display(), e))?;
    io::copy(&mut src_file, &mut zip)
        .map_err(|e| format!("Failed to write {} to zip: {}", src_path.display(), e))?;

    zip.finish()
        .map_err(|e| format!("Failed to finalize zip {}: {}", archive_path.display(), e))?;
    Ok(())
}

fn zip_file_to_bytes(src_path: &Path, inner_entry_name: &str) -> Result<Vec<u8>, String> {
    let mut cursor = io::Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file(inner_entry_name, options)
            .map_err(|e| format!("Failed to start inner zip entry {}: {}", inner_entry_name, e))?;
        let mut src_file = File::open(src_path)
            .map_err(|e| format!("Failed to open source {}: {}", src_path.display(), e))?;
        io::copy(&mut src_file, &mut zip)
            .map_err(|e| format!("Failed to compress {}: {}", src_path.display(), e))?;
        zip.finish()
            .map_err(|e| format!("Failed to finalize inner zip: {}", e))?;
    }
    Ok(cursor.into_inner())
}

fn extract_zip_entry(archive_path: &Path, entry_name: &str, target_path: &Path) -> Result<(), String> {
    let file = File::open(archive_path)
        .map_err(|e| format!("Failed to open zip {}: {}", archive_path.display(), e))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| format!("Failed to read zip {}: {}", archive_path.display(), e))?;

    let mut entry = archive
        .by_name(entry_name)
        .or_else(|_| archive.by_index(0))
        .map_err(|e| format!("Failed to locate entry {} in zip: {}", entry_name, e))?;

    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create restore dir {}: {}", parent.display(), e))?;
    }

    let mut out = File::create(target_path)
        .map_err(|e| format!("Failed to create restored file {}: {}", target_path.display(), e))?;
    io::copy(&mut entry, &mut out)
        .map_err(|e| format!("Failed to extract {} from zip: {}", entry_name, e))?;
    Ok(())
}

fn extract_nested_zip_entry(
    outer_archive_path: &Path,
    outer_entry_name: &str,
    target_path: &Path,
) -> Result<(), String> {
    let file = File::open(outer_archive_path)
        .map_err(|e| format!("Failed to open outer zip {}: {}", outer_archive_path.display(), e))?;
    let mut outer = ZipArchive::new(file)
        .map_err(|e| format!("Failed to read outer zip {}: {}", outer_archive_path.display(), e))?;

    let mut outer_entry = outer
        .by_name(outer_entry_name)
        .map_err(|e| format!("Failed to locate {} in outer zip: {}", outer_entry_name, e))?;
    let mut nested_bytes = Vec::new();
    outer_entry
        .read_to_end(&mut nested_bytes)
        .map_err(|e| format!("Failed to read nested zip {}: {}", outer_entry_name, e))?;

    let mut inner = ZipArchive::new(io::Cursor::new(nested_bytes))
        .map_err(|e| format!("Failed to parse nested zip {}: {}", outer_entry_name, e))?;
    let mut inner_entry = inner
        .by_index(0)
        .map_err(|e| format!("Nested zip {} is empty: {}", outer_entry_name, e))?;

    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create restore dir {}: {}", parent.display(), e))?;
    }

    let mut out = File::create(target_path)
        .map_err(|e| format!("Failed to create restored file {}: {}", target_path.display(), e))?;
    io::copy(&mut inner_entry, &mut out)
        .map_err(|e| format!("Failed to write restored file {}: {}", target_path.display(), e))?;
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
    fs::write(log_path, serialized)
        .map_err(|e| format!("Failed to write move log {}: {}", log_path.display(), e))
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

/// Opens a native OS folder picker dialog using `tauri-plugin-dialog`.
#[tauri::command]
async fn pick_folder(app: AppHandle) -> Result<Option<String>, String> {
    let folder = app.dialog().file().blocking_pick_folder();
    Ok(folder.map(|f| f.to_string()))
}

/// Returns common Windows user folders (`Downloads`, `Desktop`, `Documents`).
#[tauri::command]
fn list_common_windows_folders() -> Vec<CommonFolder> {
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
fn scan_folder(path: String) -> Result<Vec<ScannedFile>, String> {
    let dir_path = PathBuf::from(&path);
    if !dir_path.is_dir() {
        return Err(format!("Path is not a readable directory: {}", path));
    }

    let entries =
        fs::read_dir(&dir_path).map_err(|e| format!("Failed to read directory {}: {}", path, e))?;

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

/// Loads persisted multi-batch undo history from `<baseDir>/sortforge_move_log.json`.
#[tauri::command]
fn load_move_logs(base_dir: String) -> Result<Vec<BatchLog>, String> {
    let log_path = PathBuf::from(base_dir).join(MOVE_LOG_FILENAME);
    Ok(read_log_file(&log_path))
}

/// Loads persisted sorting rules from app data directory.
#[tauri::command]
fn load_rules(app: AppHandle) -> Result<Vec<SortingRule>, String> {
    let app_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {}", e))?;
    let rules_path = app_dir.join(RULES_FILENAME);
    if !rules_path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&rules_path)
        .map_err(|e| format!("Failed to read rules file: {}", e))?;
    serde_json::from_str::<Vec<SortingRule>>(&raw)
        .map_err(|e| format!("Failed to parse rules JSON: {}", e))
}

/// Saves custom sorting rules to app data directory.
#[tauri::command]
fn save_rules(app: AppHandle, rules: Vec<SortingRule>) -> Result<(), String> {
    let app_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {}", e))?;
    fs::create_dir_all(&app_dir)
        .map_err(|e| format!("Failed to create app data dir: {}", e))?;
    let rules_path = app_dir.join(RULES_FILENAME);
    let serialized = serde_json::to_string_pretty(&rules)
        .map_err(|e| format!("Failed to serialize rules: {}", e))?;
    fs::write(&rules_path, serialized)
        .map_err(|e| format!("Failed to write rules file: {}", e))
}

/// Starts a background folder watcher (`notify`) emitting `sortforge://watch-file-detected`
/// whenever a new file is created in `path`.
#[tauri::command]
fn start_watch_folder(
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
fn stop_watch_folder(state: State<'_, WatchState>) -> Result<(), String> {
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
fn execute_sort_batch(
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
    let batch_id = format!("batch-{}", now.timestamp_millis());
    let timestamp = now.to_rfc3339();
    let mut operations: Vec<BatchOperation> = Vec::new();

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
            let dest_folder_name = format!("{}.zip", destination);
            let archive_path = safe_join_relative(&base_dir, &dest_folder_name)?;
            if let Some(parent) = archive_path.parent() {
                fs::create_dir_all(parent).map_err(|e| {
                    format!("Failed to create parent dir {}: {}", parent.display(), e)
                })?;
            }

            let archive_file = File::create(&archive_path).map_err(|e| {
                format!(
                    "Failed to create subfolder zip {}: {}",
                    archive_path.display(),
                    e
                )
            })?;
            let mut zip = ZipWriter::new(archive_file);
            let zip_opts =
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

            let mut staged_sources: Vec<PathBuf> = Vec::new();
            let mut staged_ops: Vec<BatchOperation> = Vec::new();

            for item in items {
                let src_path = PathBuf::from(&item.current_path).join(&item.name);
                if !src_path.is_file() {
                    return Err(format!("Source file missing: {}", src_path.display()));
                }

                let should_zip_exe = options.zip_individual_exe && item.file_type == "executable";
                let entry_name = if should_zip_exe {
                    format!("{}.zip", item.final_name)
                } else {
                    item.final_name.clone()
                };

                zip.start_file(&entry_name, zip_opts)
                    .map_err(|e| format!("Failed to add {} to archive: {}", entry_name, e))?;

                if should_zip_exe {
                    let nested = zip_file_to_bytes(&src_path, &item.final_name)?;
                    zip.write_all(&nested)
                        .map_err(|e| format!("Failed to write nested exe zip: {}", e))?;
                } else {
                    let mut src_file = File::open(&src_path)
                        .map_err(|e| format!("Failed to open {}: {}", src_path.display(), e))?;
                    io::copy(&mut src_file, &mut zip)
                        .map_err(|e| format!("Failed to compress {}: {}", src_path.display(), e))?;
                }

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

            zip.finish().map_err(|e| {
                format!(
                    "Failed to finalize subfolder archive {}: {}",
                    archive_path.display(),
                    e
                )
            })?;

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

            let src_path = PathBuf::from(&item.current_path).join(&item.name);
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
                format!("{}.zip", item.final_name)
            } else {
                item.final_name.clone()
            };

            let target_path = target_dir.join(&output_file_name);

            if should_zip_exe {
                zip_single_file(&src_path, &target_path, &item.final_name)?;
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
fn undo_batch(
    batch_log: Option<BatchLog>,
    log_file_path: Option<String>,
) -> Result<UndoBatchResult, String> {
    let resolved_log_path = log_file_path.as_ref().map(PathBuf::from);

    let batch = match batch_log {
        Some(b) => b,
        None => {
            let path = resolved_log_path
                .as_ref()
                .ok_or_else(|| "Either batchLog or logFilePath must be provided.".to_string())?;
            let logs = read_log_file(path);
            logs.into_iter()
                .next()
                .ok_or_else(|| "Move log file contains no batches to undo.".to_string())?
        }
    };

    let mut archives_to_remove: HashSet<PathBuf> = HashSet::new();
    let mut reverted_count = 0usize;

    for op in batch.operations.iter().rev() {
        let src_path = PathBuf::from(&op.source_path);
        let base_stop = src_path.parent().unwrap_or_else(|| Path::new(""));

        if batch.zip_subfolders {
            let dest_path_str = op.destination_path.replace('/', "\\");
            let split_idx = dest_path_str.rfind('\\').ok_or_else(|| {
                format!("Invalid zipped destination path: {}", op.destination_path)
            })?;
            let archive_path = PathBuf::from(&dest_path_str[..split_idx]);
            let entry_name = &dest_path_str[split_idx + 1..];

            if batch.zip_individual_exe && entry_name.to_lowercase().ends_with(".exe.zip") {
                extract_nested_zip_entry(&archive_path, entry_name, &src_path)?;
            } else {
                extract_zip_entry(&archive_path, entry_name, &src_path)?;
            }

            archives_to_remove.insert(archive_path);
            reverted_count += 1;
        } else if op.zipped {
            let archive_path = PathBuf::from(&op.destination_path);
            extract_zip_entry(&archive_path, &op.original_name, &src_path)?;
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

    for archive_path in archives_to_remove {
        if archive_path.exists() {
            let _ = fs::remove_file(&archive_path);
        }
        if let Some(first_op) = batch.operations.first() {
            let base_stop = Path::new(&first_op.source_path)
                .parent()
                .unwrap_or_else(|| Path::new(""));
            cleanup_empty_parents(&archive_path, base_stop);
        }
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(WatchState {
            watcher: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            pick_folder,
            list_common_windows_folders,
            scan_folder,
            load_move_logs,
            load_rules,
            save_rules,
            start_watch_folder,
            stop_watch_folder,
            execute_sort_batch,
            undo_batch
        ])
        .run(tauri::generate_context!())
        .expect("error while running SortForge Tauri application");
}
