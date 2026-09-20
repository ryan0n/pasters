use ring::hmac;

const ALPHABET: &[u8; 62] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/// Characters of keyed tag appended to a paste ID to form its delete ID.
/// 16 alphanumerics is ~95 bits, so a tag cannot be guessed.
pub const TAG_LEN: usize = 16;

/// Minimum accepted `delete_secret` length.
pub const MIN_SECRET_LEN: usize = 16;

/// Length-independent byte comparison. `ring`'s own helper is deprecated and
/// documents no side-channel guarantee, and `subtle` isn't in the tree.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }

    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= x ^ y;
    }

    std::hint::black_box(diff) == 0
}

fn tag(secret: &str, paste_id: &str) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    let sig = hmac::sign(&key, paste_id.as_bytes());
    sig.as_ref()[..TAG_LEN]
        .iter()
        .map(|b| ALPHABET[(b % 62) as usize] as char)
        .collect()
}

/// The delete ID for a paste: its ID with a keyed tag appended.
pub fn delete_id(secret: &str, paste_id: &str) -> String {
    let mut id = String::with_capacity(paste_id.len() + TAG_LEN);
    id.push_str(paste_id);
    id.push_str(&tag(secret, paste_id));
    id
}

/// Recovers the paste ID from a delete ID, or `None` if the tag doesn't verify.
/// The caller must still validate the returned ID with `PasteId::from_param`.
pub fn paste_id_from<'a>(secret: &str, delete_id: &'a str) -> Option<&'a str> {
    if delete_id.len() <= TAG_LEN || !delete_id.is_ascii() {
        return None;
    }

    let (paste_id, presented) = delete_id.split_at(delete_id.len() - TAG_LEN);
    match constant_time_eq(tag(secret, paste_id).as_bytes(), presented.as_bytes()) {
        true => Some(paste_id),
        false => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "a-test-secret-value";

    #[test]
    fn round_trips() {
        for id in ["aB3xZ", "0123456789abcdef0123456789abcdef", "x"] {
            let d = delete_id(SECRET, id);
            assert_eq!(d.len(), id.len() + TAG_LEN);
            assert_eq!(paste_id_from(SECRET, &d), Some(id));
        }
    }

    #[test]
    fn tag_is_alphanumeric() {
        assert!(delete_id(SECRET, "aB3xZ").chars().all(char::is_alphanumeric));
    }

    #[test]
    fn rejects_wrong_secret() {
        let d = delete_id(SECRET, "aB3xZ");
        assert_eq!(paste_id_from("another-secret", &d), None);
    }

    #[test]
    fn rejects_tampered_tag() {
        let d = delete_id(SECRET, "aB3xZ");
        let mut bad = d.clone();
        bad.pop();
        bad.push(if d.ends_with('A') { 'B' } else { 'A' });
        assert_eq!(paste_id_from(SECRET, &bad), None);
    }

    #[test]
    fn rejects_swapped_paste_id() {
        // A tag issued for one paste must not delete another.
        let d = delete_id(SECRET, "aB3xZ");
        let other = format!("qQ9wW{}", &d[5..]);
        assert_eq!(paste_id_from(SECRET, &other), None);
    }

    #[test]
    fn rejects_bare_paste_id_and_short_input() {
        assert_eq!(paste_id_from(SECRET, "aB3xZ"), None);
        assert_eq!(paste_id_from(SECRET, ""), None);
        assert_eq!(paste_id_from(SECRET, &"z".repeat(TAG_LEN)), None);
    }

    #[test]
    fn rejects_non_ascii() {
        let d = format!("{}{}", "é", "z".repeat(TAG_LEN));
        assert_eq!(paste_id_from(SECRET, &d), None);
    }

    #[test]
    fn constant_time_eq_matches_normal_eq() {
        for (a, b) in [
            (&b""[..], &b""[..]),
            (b"abc", b"abc"),
            (b"abc", b"abd"),
            (b"abc", b"ab"),
            (b"", b"a"),
        ] {
            assert_eq!(constant_time_eq(a, b), a == b, "{a:?} vs {b:?}");
        }
    }

    #[test]
    fn distinct_pastes_get_distinct_tags() {
        assert_ne!(delete_id(SECRET, "aaaaa")[5..], delete_id(SECRET, "bbbbb")[5..]);
    }
}
