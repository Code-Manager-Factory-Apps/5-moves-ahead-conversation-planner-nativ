use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Maximum allowed length for a PDF export filename.
const MAX_FILENAME_LEN: usize = 128;

/// Maximum allowed PDF payload size (10 MiB).
const MAX_PDF_BYTES: usize = 10 * 1024 * 1024;

/// Result returned to the frontend after saving or sharing a cheat sheet PDF.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharePdfResult {
    pub path: String,
    pub filename: String,
    pub bytes_written: usize,
    pub shared: bool,
}

/// Validates and sanitizes a PDF filename to prevent path traversal and invalid OS paths.
///
/// Rules:
/// - Length 5..=128 bytes (must have at least 1 character before `.pdf`)
/// - Only ASCII alphanumeric, `.`, `-`, and `_`
/// - Cannot start with `.` or contain `..`, `/`, `\`, or null bytes
/// - Must end with `.pdf` (case-insensitive)
pub fn validate_pdf_filename(raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.len() > MAX_FILENAME_LEN {
        return Err(format!(
            "Invalid PDF filename: length must be between 1 and {MAX_FILENAME_LEN}"
        ));
    }
    if raw.starts_with('.') || raw.contains("..") {
        return Err("Invalid PDF filename: leading '.' and '..' are not allowed".to_string());
    }
    if !raw
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_')
    {
        return Err(
            "Invalid PDF filename: only ASCII alphanumeric, '.', '-', and '_' are allowed"
                .to_string(),
        );
    }
    if !raw.to_ascii_lowercase().ends_with(".pdf") || raw.len() <= 4 {
        return Err("Invalid PDF filename: must end with '.pdf'".to_string());
    }
    Ok(raw.to_string())
}

/// Validates that the payload is a non-empty PDF document within size limits.
pub fn validate_pdf_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.is_empty() {
        return Err("Invalid PDF payload: bytes cannot be empty".to_string());
    }
    if bytes.len() > MAX_PDF_BYTES {
        return Err(format!(
            "Invalid PDF payload: exceeds maximum size of {MAX_PDF_BYTES} bytes"
        ));
    }
    if !bytes.starts_with(b"%PDF-") {
        return Err("Invalid PDF payload: missing %PDF- header".to_string());
    }
    Ok(())
}

/// Atomically writes validated PDF bytes to `dir/filename`.
pub fn write_pdf_to_dir(
    dir: &Path,
    filename: &str,
    pdf_bytes: &[u8],
) -> Result<PathBuf, String> {
    let safe_name = validate_pdf_filename(filename)?;
    validate_pdf_bytes(pdf_bytes)?;

    fs::create_dir_all(dir)
        .map_err(|e| format!("Failed to create PDF export directory: {e}"))?;

    let target = dir.join(&safe_name);
    let tmp_name = format!(".{safe_name}.{}.tmp", std::process::id());
    let tmp_path = dir.join(tmp_name);

    {
        let mut file = fs::File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temporary PDF file: {e}"))?;
        if let Err(e) = file.write_all(pdf_bytes) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Failed to write PDF bytes: {e}"));
        }
        if let Err(e) = file.sync_all() {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("Failed to sync PDF file: {e}"));
        }
    }

    if let Err(e) = fs::rename(&tmp_path, &target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to finalize PDF file: {e}"));
    }

    Ok(target)
}

fn resolve_save_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let resolver = app.path();
    let base = resolver
        .download_dir()
        .or_else(|_| resolver.document_dir())
        .or_else(|_| resolver.app_data_dir())
        .or_else(|_| resolver.app_cache_dir())
        .map_err(|e| format!("Failed to resolve save directory: {e}"))?;
    Ok(base.join("5-Moves-Ahead"))
}

fn resolve_share_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let resolver = app.path();
    let base = resolver
        .app_cache_dir()
        .or_else(|_| resolver.app_data_dir())
        .map_err(|e| format!("Failed to resolve share cache directory: {e}"))?;
    Ok(base.join("exports"))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn trigger_native_open(path: &Path) -> bool {
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(path).spawn();
    #[cfg(target_os = "windows")]
    let status = std::process::Command::new("explorer")
        .arg(path)
        .spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let status = std::process::Command::new("xdg-open").arg(path).spawn();

    status.is_ok()
}

/// Saves a generated one-page cheat sheet PDF into the user's Downloads/Documents folder.
#[tauri::command]
pub fn save_cheat_sheet_pdf(
    app: AppHandle,
    filename: String,
    pdf_bytes: Vec<u8>,
) -> Result<SharePdfResult, String> {
    let dir = resolve_save_dir(&app)?;
    let path = write_pdf_to_dir(&dir, &filename, &pdf_bytes)?;
    Ok(SharePdfResult {
        path: path.to_string_lossy().into_owned(),
        filename,
        bytes_written: pdf_bytes.len(),
        shared: false,
    })
}

/// Writes a generated cheat sheet PDF to the app's share/cache directory and triggers
/// the native OS open/share handler where available.
#[tauri::command]
pub fn share_cheat_sheet_pdf(
    app: AppHandle,
    filename: String,
    pdf_bytes: Vec<u8>,
    _title: Option<String>,
) -> Result<SharePdfResult, String> {
    let dir = resolve_share_dir(&app)?;
    let path = write_pdf_to_dir(&dir, &filename, &pdf_bytes)?;

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let shared = trigger_native_open(&path);
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let shared = true;

    Ok(SharePdfResult {
        path: path.to_string_lossy().into_owned(),
        filename,
        bytes_written: pdf_bytes.len(),
        shared,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_test_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        std::env::temp_dir().join(format!("five-moves-ahead-share-test-{name}-{nanos}"))
    }

    #[test]
    fn rejects_unsafe_pdf_filenames() {
        let too_long = format!("{}.pdf", "a".repeat(125));
        let invalid = [
            "",
            ".pdf",
            ".hidden.pdf",
            "../escape.pdf",
            "sub/dir.pdf",
            "sub\\dir.pdf",
            "a..b.pdf",
            "bad\0.pdf",
            "notes.txt",
            "no_extension",
            "space in name.pdf",
            &too_long,
        ];

        for name in invalid {
            assert!(
                validate_pdf_filename(name).is_err(),
                "Expected filename '{name}' to be rejected"
            );
        }
    }

    #[test]
    fn accepts_valid_pdf_filenames() {
        assert_eq!(
            validate_pdf_filename("retainer-cheat-sheet.pdf").unwrap(),
            "retainer-cheat-sheet.pdf"
        );
        assert_eq!(
            validate_pdf_filename("Plan_01.PDF").unwrap(),
            "Plan_01.PDF"
        );
    }

    #[test]
    fn validates_pdf_bytes_header_and_limits() {
        assert!(validate_pdf_bytes(&[]).is_err());
        assert!(validate_pdf_bytes(b"NOT A PDF").is_err());
        assert!(validate_pdf_bytes(b"%PDF-1.4\n%%EOF").is_ok());
    }

    #[test]
    fn write_pdf_to_dir_writes_atomically_and_overwrites() {
        let dir = temp_test_dir("atomic");
        let sample_a = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF";
        let sample_b = b"%PDF-1.4\n1 0 obj\n<< /Count 1 >>\nendobj\n%%EOF";

        let path_a = write_pdf_to_dir(&dir, "cheat-sheet.pdf", sample_a).unwrap();
        assert_eq!(fs::read(&path_a).unwrap(), sample_a);

        let path_b = write_pdf_to_dir(&dir, "cheat-sheet.pdf", sample_b).unwrap();
        assert_eq!(path_a, path_b);
        assert_eq!(fs::read(&path_b).unwrap(), sample_b);

        // Ensure no leftover .tmp files remain
        let entries: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec!["cheat-sheet.pdf".to_string()]);

        let _ = fs::remove_dir_all(&dir);
    }
}
