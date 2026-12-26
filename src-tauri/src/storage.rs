use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Maximum allowed length for a sanitized collection or record key.
const MAX_KEY_LEN: usize = 128;

/// Envelope persisted per record on disk as atomic JSON.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredRecordEnvelope {
    pub id: String,
    pub updated_at: String,
    pub data: serde_json::Value,
}

/// Validates and sanitizes a collection or record key.
///
/// Only ASCII alphanumeric characters, `-`, and `_` are permitted (1..=128 chars).
/// Any path separator, `..`, null byte, or special character is rejected to prevent
/// directory traversal.
pub fn validate_safe_key(raw: &str, label: &str) -> Result<String, String> {
    if raw.is_empty() || raw.len() > MAX_KEY_LEN {
        return Err(format!(
            "Invalid {label}: length must be between 1 and {MAX_KEY_LEN}"
        ));
    }
    if !raw
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(format!(
            "Invalid {label}: only ASCII alphanumeric, '-' and '_' are allowed"
        ));
    }
    Ok(raw.to_string())
}

/// Resolves the root storage directory for a given collection inside `base_dir`.
fn collection_dir(base_dir: &Path, collection: &str) -> Result<PathBuf, String> {
    let safe_col = validate_safe_key(collection, "collection")?;
    Ok(base_dir.join("storage").join(safe_col))
}

/// Resolves the JSON file path for a given `(collection, key)` pair.
fn record_path(base_dir: &Path, collection: &str, key: &str) -> Result<PathBuf, String> {
    let safe_key = validate_safe_key(key, "key")?;
    Ok(collection_dir(base_dir, collection)?.join(format!("{safe_key}.json")))
}

/// Writes `bytes` atomically to `target` by creating a temporary file in the same
/// directory, flushing/syncing it, and renaming it over `target`.
fn atomic_write(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "Target path has no parent directory".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("Failed to create storage directory: {e}"))?;

    let file_stem = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("record");
    let pid = std::process::id();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_path = parent.join(format!(".{file_stem}.{pid}.{nanos}.tmp"));

    {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|e| format!("Failed to create temp file: {e}"))?;
        file.write_all(bytes)
            .map_err(|e| format!("Failed to write temp file: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("Failed to sync temp file: {e}"))?;
    }

    if let Err(e) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to atomically rename temp file: {e}"));
    }
    Ok(())
}

/// Pure-Rust implementation of listing all records in `collection`, sorted newest-first.
pub fn list_records_in_dir(
    base_dir: &Path,
    collection: &str,
) -> Result<Vec<StoredRecordEnvelope>, String> {
    let dir = collection_dir(base_dir, collection)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(&dir).map_err(|e| format!("Failed to read collection dir: {e}"))?;
    let mut records = Vec::new();
    for entry_res in entries {
        let entry = entry_res.map_err(|e| format!("Failed to read dir entry: {e}"))?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        // Skip hidden temp files if any were left behind.
        if path
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|name| name.starts_with('.'))
        {
            continue;
        }
        let raw = fs::read_to_string(&path)
            .map_err(|e| format!("Failed to read record {}: {e}", path.display()))?;
        let rec: StoredRecordEnvelope = serde_json::from_str(&raw)
            .map_err(|e| format!("Failed to parse record {}: {e}", path.display()))?;
        records.push(rec);
    }
    records.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(records)
}

/// Pure-Rust implementation of reading a single record from `collection`.
pub fn get_record_in_dir(
    base_dir: &Path,
    collection: &str,
    key: &str,
) -> Result<Option<StoredRecordEnvelope>, String> {
    let path = record_path(base_dir, collection, key)?;
    if !path.exists() {
        return Ok(None);
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Failed to read record: {e}"))?;
    let rec: StoredRecordEnvelope =
        serde_json::from_str(&raw).map_err(|e| format!("Failed to parse record: {e}"))?;
    Ok(Some(rec))
}

/// Pure-Rust implementation of atomically writing a record into `collection`.
pub fn put_record_in_dir(
    base_dir: &Path,
    collection: &str,
    key: &str,
    record: &StoredRecordEnvelope,
) -> Result<StoredRecordEnvelope, String> {
    let safe_key = validate_safe_key(key, "key")?;
    if record.id != safe_key {
        return Err("Record id must match sanitized key".to_string());
    }
    let path = record_path(base_dir, collection, &safe_key)?;
    let bytes =
        serde_json::to_vec_pretty(record).map_err(|e| format!("Failed to serialize record: {e}"))?;
    atomic_write(&path, &bytes)?;
    Ok(record.clone())
}

/// Pure-Rust implementation of deleting a record from `collection`.
pub fn delete_record_in_dir(
    base_dir: &Path,
    collection: &str,
    key: &str,
) -> Result<bool, String> {
    let path = record_path(base_dir, collection, key)?;
    if !path.exists() {
        return Ok(false);
    }
    fs::remove_file(&path).map_err(|e| format!("Failed to delete record: {e}"))?;
    Ok(true)
}

fn app_storage_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))
}

#[tauri::command]
pub fn storage_list(
    app: AppHandle,
    collection: String,
) -> Result<Vec<StoredRecordEnvelope>, String> {
    let root = app_storage_root(&app)?;
    list_records_in_dir(&root, &collection)
}

#[tauri::command]
pub fn storage_get(
    app: AppHandle,
    collection: String,
    key: String,
) -> Result<Option<StoredRecordEnvelope>, String> {
    let root = app_storage_root(&app)?;
    get_record_in_dir(&root, &collection, &key)
}

#[tauri::command]
pub fn storage_put(
    app: AppHandle,
    collection: String,
    key: String,
    record: StoredRecordEnvelope,
) -> Result<StoredRecordEnvelope, String> {
    let root = app_storage_root(&app)?;
    put_record_in_dir(&root, &collection, &key, &record)
}

#[tauri::command]
pub fn storage_delete(app: AppHandle, collection: String, key: String) -> Result<bool, String> {
    let root = app_storage_root(&app)?;
    delete_record_in_dir(&root, &collection, &key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_test_dir(name: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("fma_storage_test_{name}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn rejects_path_traversal_and_unsafe_keys() {
        let bad_inputs = [
            "",
            "../secret",
            "..\\secret",
            "a/b",
            "a\\b",
            "plan.json",
            "plan..id",
            "hello world",
            "key\0null",
            &"a".repeat(129),
        ];
        for bad in bad_inputs {
            assert!(
                validate_safe_key(bad, "key").is_err(),
                "Expected rejection for unsafe key: {bad:?}"
            );
        }

        let dir = temp_test_dir("traversal");
        let rec = StoredRecordEnvelope {
            id: "valid_id".into(),
            updated_at: "2026-12-26T00:00:00.000Z".into(),
            data: json!({"title": "test"}),
        };
        assert!(put_record_in_dir(&dir, "../escape", "valid_id", &rec).is_err());
        assert!(get_record_in_dir(&dir, "plans", "../../etc/passwd").is_err());
        assert!(delete_record_in_dir(&dir, "plans", "foo/bar").is_err());
        assert!(list_records_in_dir(&dir, "..").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_crud_and_overwrite_work() {
        let dir = temp_test_dir("crud");
        let rec1 = StoredRecordEnvelope {
            id: "plan_1".into(),
            updated_at: "2026-12-26T01:00:00.000Z".into(),
            data: json!({"title": "First"}),
        };
        let rec2 = StoredRecordEnvelope {
            id: "plan-2".into(),
            updated_at: "2026-12-26T02:00:00.000Z".into(),
            data: json!({"title": "Second"}),
        };

        put_record_in_dir(&dir, "plans", "plan_1", &rec1).unwrap();
        put_record_in_dir(&dir, "plans", "plan-2", &rec2).unwrap();

        let fetched = get_record_in_dir(&dir, "plans", "plan_1").unwrap().unwrap();
        assert_eq!(fetched, rec1);

        // Overwrite plan_1 atomically
        let rec1_updated = StoredRecordEnvelope {
            id: "plan_1".into(),
            updated_at: "2026-12-26T03:00:00.000Z".into(),
            data: json!({"title": "First Updated"}),
        };
        put_record_in_dir(&dir, "plans", "plan_1", &rec1_updated).unwrap();

        let list = list_records_in_dir(&dir, "plans").unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, "plan_1");
        assert_eq!(list[1].id, "plan-2");

        // No lingering .tmp files
        let entries: Vec<_> = fs::read_dir(dir.join("storage/plans"))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert!(entries.iter().all(|name| !name.ends_with(".tmp")));

        assert!(delete_record_in_dir(&dir, "plans", "plan_1").unwrap());
        assert!(!delete_record_in_dir(&dir, "plans", "plan_1").unwrap());
        assert!(get_record_in_dir(&dir, "plans", "plan_1").unwrap().is_none());

        let _ = fs::remove_dir_all(&dir);
    }
}
