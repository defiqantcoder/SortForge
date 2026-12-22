//! Integration tests for rules persistence used by `load_rules` / `save_rules`.
//!
//! The Tauri commands only resolve the app-data directory and delegate to
//! `load_rules_from_dir` / `save_rules_to_dir`, which are tested here against a
//! temporary directory so the real user profile is never touched.

use sortforge_lib::{load_rules_from_dir, save_rules_to_dir, SortingRule, RULES_FILENAME};
use std::fs;
use tempfile::tempdir;

fn sample_rules() -> Vec<SortingRule> {
    vec![
        SortingRule {
            id: "r-1".into(),
            kind: "document".into(),
            category: "Documents/Finance".into(),
            keywords: vec!["invoice".into(), "tax".into(), "1040".into()],
            enabled: true,
        },
        SortingRule {
            id: "r-2".into(),
            kind: "executable".into(),
            category: "Executables/Networking".into(),
            keywords: vec!["vpn".into()],
            enabled: false,
        },
    ]
}

#[test]
fn load_returns_empty_when_rules_file_absent() {
    let dir = tempdir().unwrap();
    assert!(load_rules_from_dir(dir.path()).unwrap().is_empty());
    assert!(load_rules_from_dir(&dir.path().join("does-not-exist"))
        .unwrap()
        .is_empty());
}

#[test]
fn save_then_load_round_trips_all_fields() {
    let dir = tempdir().unwrap();
    let rules = sample_rules();
    save_rules_to_dir(dir.path(), &rules).unwrap();

    let loaded = load_rules_from_dir(dir.path()).unwrap();
    assert_eq!(loaded.len(), 2);
    for (a, b) in rules.iter().zip(&loaded) {
        assert_eq!(a.id, b.id);
        assert_eq!(a.kind, b.kind);
        assert_eq!(a.category, b.category);
        assert_eq!(a.keywords, b.keywords);
        assert_eq!(a.enabled, b.enabled);
    }
}

#[test]
fn save_creates_missing_app_data_directory() {
    let dir = tempdir().unwrap();
    let nested = dir.path().join("AppData").join("com.sortforge.desktop");
    save_rules_to_dir(&nested, &sample_rules()).unwrap();
    assert!(nested.join(RULES_FILENAME).is_file());
}

#[test]
fn save_overwrites_previous_rules_and_accepts_empty_list() {
    let dir = tempdir().unwrap();
    save_rules_to_dir(dir.path(), &sample_rules()).unwrap();
    save_rules_to_dir(dir.path(), &sample_rules()[..1]).unwrap();
    assert_eq!(load_rules_from_dir(dir.path()).unwrap().len(), 1);

    save_rules_to_dir(dir.path(), &[]).unwrap();
    assert!(load_rules_from_dir(dir.path()).unwrap().is_empty());
}

#[test]
fn saved_json_uses_camel_case_contract_and_is_pretty_printed() {
    let dir = tempdir().unwrap();
    save_rules_to_dir(dir.path(), &sample_rules()).unwrap();
    let raw = fs::read_to_string(dir.path().join(RULES_FILENAME)).unwrap();

    let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let first = &value[0];
    assert_eq!(first["id"], "r-1");
    assert_eq!(first["kind"], "document");
    assert_eq!(first["category"], "Documents/Finance");
    assert_eq!(first["enabled"], true);
    assert!(raw.contains('\n'), "rules file should be human-readable");
}

#[test]
fn load_reports_error_for_malformed_rules_json() {
    let dir = tempdir().unwrap();
    fs::write(dir.path().join(RULES_FILENAME), "{\"not\": \"an array\"}").unwrap();
    let err = load_rules_from_dir(dir.path()).unwrap_err();
    assert!(err.contains("Failed to parse rules JSON"), "{err}");

    fs::write(
        dir.path().join(RULES_FILENAME),
        "[{\"id\": \"missing fields\"}]",
    )
    .unwrap();
    assert!(load_rules_from_dir(dir.path()).is_err());
}
