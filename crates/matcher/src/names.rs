//! Narration parsing and name normalisation.

/// Payment-rail prefixes banks put in front of the payer name.
const RAIL_PREFIXES: &[&str] = &[
    "NEFT/", "RTGS/", "IMPS/", "UPI/", "ACH CR ", "WIRE IN ", "BY TRF ",
];

/// Legal-form words mapped to the abbreviation banks print.
const ABBREVIATIONS: &[(&str, &str)] = &[
    ("PRIVATE", "PVT"),
    ("LIMITED", "LTD"),
    ("CORPORATION", "CORP"),
    ("COMPANY", "CO"),
    ("INCORPORATED", "INC"),
    ("INTERNATIONAL", "INTL"),
];

/// What we can read out of a bank narration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Narration {
    /// Payer name as printed (rail prefix and reference tokens removed).
    pub payer: String,
    /// Invoice number quoted after `INV`, if any.
    pub invoice_ref: Option<String>,
}

fn is_ref_token(t: &str) -> bool {
    t.len() > 3 && t.starts_with("REF") && t[3..].bytes().all(|b| b.is_ascii_digit())
}

/// Split a narration like `NEFT/ACME PVT LT INV 123 REF456` into payer + invoice ref.
pub fn parse_narration(raw: &str) -> Narration {
    let upper = raw.trim().to_ascii_uppercase();
    let mut rest = upper.as_str();
    for p in RAIL_PREFIXES {
        if let Some(r) = rest.strip_prefix(p) {
            rest = r;
            break;
        }
    }
    let tokens: Vec<&str> = rest.split_whitespace().collect();
    let mut payer = Vec::new();
    let mut invoice_ref = None;
    let mut i = 0;
    while i < tokens.len() {
        let t = tokens[i];
        if t == "INV" || t == "PMT" || is_ref_token(t) {
            if t == "INV" {
                if let Some(next) = tokens.get(i + 1) {
                    if next.bytes().all(|b| b.is_ascii_digit()) {
                        invoice_ref = Some((*next).to_owned());
                    }
                }
            }
            break;
        }
        payer.push(t);
        i += 1;
    }
    Narration {
        payer: payer.join(" "),
        invoice_ref,
    }
}

/// Canonical comparison key: uppercase, legal forms abbreviated, `AND`/`&` and
/// every non-alphanumeric character dropped, no spaces.
/// `"Wal-Mar Corporation"` and `"WAL MAR CORP"` both become `"WALMARCORP"`.
pub fn canonical(name: &str) -> String {
    let cleaned: String = name
        .to_ascii_uppercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect();
    cleaned
        .split_whitespace()
        .filter(|w| *w != "AND")
        .map(|w| {
            ABBREVIATIONS
                .iter()
                .find(|(long, _)| *long == w)
                .map_or(w, |(_, short)| short)
        })
        .collect()
}

/// Minimum key length for a prefix match; shorter keys must match exactly.
const MIN_PREFIX_LEN: usize = 3;

/// Exact match on canonical keys, allowing the bank to have truncated the name.
pub fn names_match(payer_key: &str, ledger_key: &str) -> bool {
    if payer_key.is_empty() {
        return false;
    }
    payer_key == ledger_key
        || (payer_key.len() >= MIN_PREFIX_LEN && ledger_key.starts_with(payer_key))
}

/// Jaro-Winkler similarity between the payer key and the ledger key cut to a
/// comparable length (banks truncate, so compare against prefixes).
pub fn name_similarity(payer_key: &str, ledger_key: &str) -> f64 {
    if payer_key.is_empty() || ledger_key.is_empty() {
        return 0.0;
    }
    let n = payer_key.len();
    let mut best = strsim::jaro_winkler(payer_key, ledger_key);
    for len in n.saturating_sub(1)..=n + 1 {
        if len > 0 && len < ledger_key.len() && ledger_key.is_char_boundary(len) {
            best = best.max(strsim::jaro_winkler(payer_key, &ledger_key[..len]));
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rail_prefix_invoice_ref_and_reference() {
        let n = parse_narration("NEFT/ACME PVT LT INV 1930438491 REF123456");
        assert_eq!(n.payer, "ACME PVT LT");
        assert_eq!(n.invoice_ref.as_deref(), Some("1930438491"));
    }

    #[test]
    fn parses_multiword_prefix_and_bulk_marker() {
        let n = parse_narration("WIRE IN WAL MAR SYSTEMS PMT 2 INV");
        assert_eq!(n.payer, "WAL MAR SYSTEMS");
        assert_eq!(n.invoice_ref, None);
    }

    #[test]
    fn narration_without_prefix_keeps_whole_name() {
        let n = parse_narration("INTERNAL TRF FROM SAVINGS");
        assert_eq!(n.payer, "INTERNAL TRF FROM SAVINGS");
    }

    #[test]
    fn canonical_abbreviates_and_strips_punctuation() {
        assert_eq!(canonical("Wal-Mar Corporation"), "WALMARCORP");
        assert_eq!(canonical("WAL MAR CORP"), "WALMARCORP");
        assert_eq!(canonical("Acme Private Limited"), "ACMEPVTLTD");
        assert_eq!(canonical("C&S WH systems"), "CSWHSYSTEMS");
        assert_eq!(canonical("Hooli and Sons"), "HOOLISONS");
    }

    #[test]
    fn truncated_payer_matches_full_ledger_name() {
        assert!(names_match("WALMARSY", "WALMARSYSTEMS"));
        assert!(names_match("WALMARSYSTEMS", "WALMARSYSTEMS"));
    }

    #[test]
    fn different_or_too_short_names_do_not_match() {
        assert!(!names_match("WALMARSY", "BENECORP"));
        assert!(!names_match("AM", "AMAZONINC"), "2-char keys need equality");
        assert!(names_match("AM", "AM"));
        assert!(!names_match("", "ANYTHING"));
    }

    #[test]
    fn similarity_tolerates_one_typo_on_truncated_name() {
        assert!(name_similarity("WALMARCROP", "WALMARCORP") > 0.9);
        assert!(name_similarity("WANYEENTERP", "WAYNEENTERPRISES") > 0.9);
        assert!(name_similarity("WALMARCROP", "KRAFTFOODS") < 0.6);
    }
}
