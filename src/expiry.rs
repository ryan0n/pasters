use std::ffi::CString;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use rocket::tokio::fs;
use time::{Date, Duration, OffsetDateTime};

/// Holds one hardlink per pending paste, in a directory named for the UTC date
/// the paste falls due.
pub const EXPIRE_DIR: &str = ".expire";

/// Holds expired content, in a directory named for the date it gets purged.
pub const JAIL_DIR: &str = ".jail";

const XATTR_NAME: &[u8] = b"user.paste.expires\0";

/// Selectable lifetimes, in dropdown order: (form value, label, days).
/// A `days` of 0 means "never".
pub const OPTIONS: &[(&str, &str, i64)] = &[
    ("1d", "1 day", 1),
    ("1w", "1 week", 7),
    ("1m", "1 month", 30),
    ("1y", "1 year", 365),
    ("never", "never", 0),
];

/// What an `expires` value that is not one of OPTIONS means. A typo or an unknown format such as `1` or `30d`
/// must not keep a paste forever, so it gets a month rather than "never".
pub const UNKNOWN_FALLBACK: &str = "1m";

/// The OPTIONS token a caller's `expires` value stands for: itself when known, else UNKNOWN_FALLBACK.
pub fn resolve(value: &str) -> &str {
    if OPTIONS.iter().any(|(token, _, _)| *token == value) { value } else { UNKNOWN_FALLBACK }
}

/// Days for a form value, or `None` for "never" and anything unrecognised.
pub fn days_for(value: &str) -> Option<i64> {
    OPTIONS.iter()
        .find(|(token, _, _)| *token == value)
        .map(|(_, _, days)| *days)
        .filter(|days| *days > 0)
}

pub fn today() -> Date {
    OffsetDateTime::now_utc().date()
}

/// `YYYY-MM-DD`, written out explicitly so a bucket name never depends on
/// `Display` details.
pub fn bucket_name(date: Date) -> String {
    format!("{:04}-{:02}-{:02}", date.year(), date.month() as u8, date.day())
}

pub fn parse_bucket(name: &str) -> Option<Date> {
    let mut parts = name.split('-');
    let year: i32 = parts.next()?.parse().ok()?;
    let month: u8 = parts.next()?.parse().ok()?;
    let day: u8 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }

    Date::from_calendar_date(year, time::Month::try_from(month).ok()?, day).ok()
}

pub fn expire_bucket(upload: &Path, date: Date) -> PathBuf {
    upload.join(EXPIRE_DIR).join(bucket_name(date))
}

pub fn jail_bucket(upload: &Path, date: Date) -> PathBuf {
    upload.join(JAIL_DIR).join(bucket_name(date))
}

/// The date a paste jailed today would be purged on.
pub fn jail_date(grace_days: i64) -> Date {
    today() + Duration::days(grace_days)
}

/// The label shown on a paste's page. Built here rather than in the template
/// because Tera treats `0` as falsy, which would hide the note on the very day
/// the paste falls due.
pub fn note(days: i64) -> String {
    match days {
        d if d <= 0 => "expires today".to_string(),
        1 => "expires in 1 day".to_string(),
        d => format!("expires in {d} days"),
    }
}

/// How many days ago the paste was written. mtime is a sound creation proxy
/// here: pastes are write-once, and neither `rename` nor `setxattr` touches it.
pub fn age_days(path: &Path) -> Option<i64> {
    let written = std::fs::metadata(path).ok()?.modified().ok()?;
    Some((today() - OffsetDateTime::from(written).date()).whole_days())
}

pub fn created_note(days: i64) -> String {
    match days {
        d if d <= 0 => "created today".to_string(),
        1 => "created 1 day ago".to_string(),
        d => format!("created {d} days ago"),
    }
}

/// Whole days from today until `date`; negative once it is past.
pub fn days_until(date: Date) -> i64 {
    (date - today()).whole_days()
}

// ── xattr ────────────────────────────────────────────────────────────────────
//
// The bucket directory is the source of truth for deletion; this xattr exists
// only so a paste's own page can show its remaining lifetime without scanning
// every bucket. If the two ever disagree the reaper still does the right thing.

fn set_xattr(path: &Path, value: &str) -> io::Result<()> {
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidInput, e))?;

    let rc = unsafe {
        libc::setxattr(
            c_path.as_ptr(),
            XATTR_NAME.as_ptr() as *const libc::c_char,
            value.as_ptr() as *const libc::c_void,
            value.len(),
            0,
        )
    };

    match rc {
        0 => Ok(()),
        _ => Err(io::Error::last_os_error()),
    }
}

fn get_xattr(path: &Path) -> Option<String> {
    let c_path = CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut buf = [0u8; 32];

    let len = unsafe {
        libc::getxattr(
            c_path.as_ptr(),
            XATTR_NAME.as_ptr() as *const libc::c_char,
            buf.as_mut_ptr() as *mut libc::c_void,
            buf.len(),
        )
    };

    if len <= 0 {
        return None;
    }

    String::from_utf8(buf[..len as usize].to_vec()).ok()
}

/// The date this paste falls due, if it has one.
pub fn expires_on(path: &Path) -> Option<Date> {
    get_xattr(path)
        .and_then(|value| parse_bucket(&value))
        .or_else(|| find_bucket(path))
}

/// Looks the date up in the buckets, for filesystems without xattrs. Only pastes
/// with a second link can be in one, so permanent pastes cost no directory scan.
fn find_bucket(path: &Path) -> Option<Date> {
    if std::fs::metadata(path).ok()?.nlink() < 2 {
        return None;
    }

    let buckets = std::fs::read_dir(path.parent()?.join(EXPIRE_DIR)).ok()?;
    buckets.flatten()
        .filter(|bucket| same_file(&bucket.path().join(path.file_name().unwrap_or_default()), path))
        .find_map(|bucket| parse_bucket(&bucket.file_name().to_string_lossy()))
}

/// True when both paths exist and are links to the same file.
pub fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::symlink_metadata(a), std::fs::symlink_metadata(b)) {
        (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    }
}

/// True once a paste due on `date` has had its full lifetime. Dates carry no
/// time of day, so that is only certain when the day is over.
pub fn is_over(date: Date) -> bool {
    date < today()
}

// ── scheduling ───────────────────────────────────────────────────────────────

/// Links `id` into the bucket it falls due in, and records the date on the file
/// for display. Returns the date.
pub async fn schedule(upload: &Path, id: &str, days: i64) -> io::Result<Date> {
    let date = today() + Duration::days(days);
    let bucket = expire_bucket(upload, date);
    fs::create_dir_all(&bucket).await?;

    let content = upload.join(id);
    match fs::hard_link(&content, bucket.join(id)).await {
        Ok(()) => {}
        // Left behind by an earlier paste with this ID.
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            fs::remove_file(bucket.join(id)).await?;
            fs::hard_link(&content, bucket.join(id)).await?;
        }
        Err(e) => return Err(e),
    }

    // Only a shortcut for `expires_on`, so a filesystem without xattrs is fine.
    let _ = set_xattr(&content, &bucket_name(date));
    Ok(date)
}

/// Drops a paste's pending expiry, if it has one. Used when the paste is
/// removed ahead of time.
pub async fn unschedule(upload: &Path, id: &str, date: Date) {
    let _ = fs::remove_file(expire_bucket(upload, date).join(id)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_option_days() {
        assert_eq!(days_for("1d"), Some(1));
        assert_eq!(days_for("1w"), Some(7));
        assert_eq!(days_for("1m"), Some(30));
        assert_eq!(days_for("1y"), Some(365));
        assert_eq!(days_for("never"), None);
        assert_eq!(days_for("bogus"), None);
        assert_eq!(days_for(""), None);
    }

    #[test]
    fn unknown_values_resolve_to_a_month_not_never() {
        assert_eq!(resolve("1d"), "1d");
        assert_eq!(resolve("never"), "never");
        assert_eq!(resolve("1"), "1m");
        assert_eq!(resolve("30d"), "1m");
        assert_eq!(resolve("bogus"), "1m");
        assert_eq!(days_for(resolve("1")), Some(30));
        assert_eq!(days_for(resolve("never")), None);
    }

    #[test]
    fn bucket_names_round_trip() {
        for name in ["2026-09-20", "2027-01-01", "2028-02-29", "2026-12-31"] {
            let date = parse_bucket(name).expect(name);
            assert_eq!(bucket_name(date), name);
        }
    }

    #[test]
    fn bucket_names_are_zero_padded() {
        let date = Date::from_calendar_date(2027, time::Month::January, 5).unwrap();
        assert_eq!(bucket_name(date), "2027-01-05");
    }

    #[test]
    fn rejects_non_dates() {
        for name in ["", ".tmp", "2026-13-01", "2027-02-29", "2026-09", "2026-09-20-1", "x-y-z"] {
            assert_eq!(parse_bucket(name), None, "{name}");
        }
    }

    #[test]
    fn sorts_lexicographically_by_date() {
        // The reaper compares bucket names as strings, so padding must make
        // string order match date order.
        let mut names = ["2027-01-05", "2026-12-31", "2026-09-20", "2027-10-01"];
        names.sort();
        assert_eq!(names, ["2026-09-20", "2026-12-31", "2027-01-05", "2027-10-01"]);
    }

    #[test]
    fn days_until_counts_whole_days() {
        assert_eq!(days_until(today()), 0);
        assert_eq!(days_until(today() + Duration::days(365)), 365);
        assert_eq!(days_until(today() - Duration::days(1)), -1);
    }

    #[test]
    fn leap_day_arithmetic() {
        let feb28 = Date::from_calendar_date(2028, time::Month::February, 28).unwrap();
        assert_eq!(bucket_name(feb28 + Duration::days(1)), "2028-02-29");
        let year_before = Date::from_calendar_date(2028, time::Month::February, 29).unwrap();
        assert_eq!(bucket_name(year_before + Duration::days(365)), "2029-02-28");
    }

    #[test]
    fn note_reads_naturally_at_every_boundary() {
        assert_eq!(note(-3), "expires today");
        assert_eq!(note(0), "expires today");
        assert_eq!(note(1), "expires in 1 day");
        assert_eq!(note(2), "expires in 2 days");
        assert_eq!(note(365), "expires in 365 days");
    }

    #[test]
    fn created_note_reads_naturally() {
        assert_eq!(created_note(-1), "created today");
        assert_eq!(created_note(0), "created today");
        assert_eq!(created_note(1), "created 1 day ago");
        assert_eq!(created_note(2), "created 2 days ago");
        assert_eq!(created_note(514), "created 514 days ago");
    }

    #[test]
    fn age_of_a_fresh_file_is_zero() {
        let dir = std::env::temp_dir().join(format!("age-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("paste");
        std::fs::write(&file, b"x").unwrap();
        assert_eq!(age_days(&file), Some(0));
        assert_eq!(age_days(&dir.join("absent")), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_paste_lives_through_its_due_day() {
        assert!(!is_over(today() + Duration::days(1)));
        assert!(!is_over(today()));
        assert!(is_over(today() - Duration::days(1)));
    }

    #[test]
    fn due_date_is_found_without_xattrs() {
        let dir = std::env::temp_dir().join(format!("bucket-test-{}", std::process::id()));
        let date = today() + Duration::days(7);
        std::fs::create_dir_all(expire_bucket(&dir, date)).unwrap();
        let file = dir.join("paste");
        std::fs::write(&file, b"x").unwrap();
        assert_eq!(expires_on(&file), None);
        std::fs::hard_link(&file, expire_bucket(&dir, date).join("paste")).unwrap();
        assert_eq!(expires_on(&file), Some(date));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn xattr_round_trips() {
        let dir = std::env::temp_dir().join(format!("expiry-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("paste");
        std::fs::write(&file, b"x").unwrap();

        assert_eq!(expires_on(&file), None);
        set_xattr(&file, "2027-03-04").unwrap();
        assert_eq!(expires_on(&file), parse_bucket("2027-03-04"));

        // Survives the hardlink + rename the reaper performs.
        let linked = dir.join("linked");
        std::fs::hard_link(&file, &linked).unwrap();
        assert_eq!(expires_on(&linked), parse_bucket("2027-03-04"));
        let moved = dir.join("moved");
        std::fs::rename(&linked, &moved).unwrap();
        assert_eq!(expires_on(&moved), parse_bucket("2027-03-04"));

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
