//! Shared fixtures for SortForge integration tests.
#![allow(dead_code)]

use sortforge_lib::{ArchiveFormat, DryRunItem, ExecuteBatchOptions};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

/// Builds a minimal, valid single-page PDF that renders `text` in Helvetica.
/// Byte offsets for the xref table are computed so real PDF parsers accept it.
pub fn build_pdf(text: &str) -> Vec<u8> {
    let content = format!("BT /F1 18 Tf 72 720 Td ({}) Tj ET", text);
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_string(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R \
         /Resources << /Font << /F1 5 0 R >> >> >>"
            .to_string(),
        format!(
            "<< /Length {} >>\nstream\n{}\nendstream",
            content.len(),
            content
        ),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
            .to_string(),
    ];

    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, body).as_bytes());
    }
    let xref_pos = out.len();
    out.extend_from_slice(
        format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
    );
    for off in offsets {
        out.extend_from_slice(format!("{:010} 00000 n \n", off).as_bytes());
    }
    out.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            objects.len() + 1,
            xref_pos
        )
        .as_bytes(),
    );
    out
}

/// Builds a minimal `.docx` (zip with `word/document.xml`) with one run per paragraph.
pub fn build_docx(paragraphs: &[&str]) -> Vec<u8> {
    let body: String = paragraphs
        .iter()
        .map(|p| format!("<w:p><w:r><w:t>{}</w:t></w:r></w:p>", p))
        .collect();
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>{}</w:body></w:document>"#,
        body
    );
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default();
        zip.start_file("[Content_Types].xml", opts).unwrap();
        zip.write_all(br#"<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#)
            .unwrap();
        zip.start_file("word/document.xml", opts).unwrap();
        zip.write_all(xml.as_bytes()).unwrap();
        zip.finish().unwrap();
    }
    cursor.into_inner()
}

/// Returns the names of all entries in a zip archive on disk.
pub fn zip_entry_names(path: &Path) -> Vec<String> {
    let mut archive = ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
    (0..archive.len())
        .map(|i| archive.by_index(i).unwrap().name().unwrap().into_owned())
        .collect()
}

/// Reads one entry from a zip archive (on disk or in memory) into bytes.
pub fn read_zip_entry<R: Read + std::io::Seek>(reader: R, name: &str) -> Vec<u8> {
    let mut archive = ZipArchive::new(reader).unwrap();
    let mut entry = archive.by_name(name).unwrap();
    let mut buf = Vec::new();
    entry.read_to_end(&mut buf).unwrap();
    buf
}

/// Creates a plan item for `name` located in `dir`, routed to `destination`.
pub fn item(dir: &Path, name: &str, destination: &str, status: &str) -> DryRunItem {
    let ext = Path::new(name)
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy().to_lowercase()))
        .unwrap_or_default();
    let file_type = if ext == ".exe" || ext == ".msi" {
        "executable"
    } else {
        "document"
    };
    DryRunItem {
        id: format!("id-{}", name),
        name: name.to_string(),
        ext,
        size: "1 KB".to_string(),
        sha256: None,
        current_path: dir.to_string_lossy().to_string(),
        file_type: file_type.to_string(),
        snippet: None,
        pe_metadata: None,
        destination: destination.to_string(),
        final_name: name.to_string(),
        reason: "test".to_string(),
        status: status.to_string(),
        excluded: false,
    }
}

pub fn options(dir: &Path, zip_subfolders: bool, zip_individual_exe: bool) -> ExecuteBatchOptions {
    ExecuteBatchOptions {
        zip_subfolders,
        zip_individual_exe,
        base_dir: dir.to_string_lossy().to_string(),
        archive_format: ArchiveFormat::Zip,
    }
}

pub fn write(dir: &Path, rel: &str, contents: &[u8]) {
    let path = dir.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, contents).unwrap();
}
