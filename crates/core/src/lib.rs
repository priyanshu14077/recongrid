//! Domain types shared by every recongrid crate. No IO lives here.

use std::fmt;
use std::str::FromStr;

use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

/// Number of decimal places every amount is stored and compared at.
pub const MONEY_SCALE: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum MoneyError {
    #[error("invalid amount {0:?}: not a decimal number")]
    NotDecimal(String),
    #[error("invalid amount {0:?}: more than {MONEY_SCALE} decimal places")]
    TooPrecise(String),
    #[error("invalid currency {0:?}: expected a 3-letter uppercase ISO 4217 code")]
    BadCurrency(String),
}

/// ISO 4217 currency code, e.g. `USD`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Currency(String);

impl Currency {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl FromStr for Currency {
    type Err = MoneyError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let s = s.trim();
        if s.len() == 3 && s.bytes().all(|b| b.is_ascii_uppercase()) {
            Ok(Currency(s.to_owned()))
        } else {
            Err(MoneyError::BadCurrency(s.to_owned()))
        }
    }
}

impl TryFrom<String> for Currency {
    type Error = MoneyError;
    fn try_from(s: String) -> Result<Self, Self::Error> {
        s.parse()
    }
}

impl From<Currency> for String {
    fn from(c: Currency) -> Self {
        c.0
    }
}

impl fmt::Display for Currency {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// An exact amount (2 decimal places) in a specific currency.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Money {
    pub amount: Decimal,
    pub currency: Currency,
}

impl Money {
    /// Parse an amount string strictly: it must be a plain decimal with at most
    /// two decimal places. Nothing is rounded; extra precision is an error.
    pub fn parse(amount: &str, currency: &str) -> Result<Self, MoneyError> {
        let raw = amount.trim();
        let mut value =
            Decimal::from_str(raw).map_err(|_| MoneyError::NotDecimal(raw.to_owned()))?;
        if value.normalize().scale() > MONEY_SCALE {
            return Err(MoneyError::TooPrecise(raw.to_owned()));
        }
        value.rescale(MONEY_SCALE);
        Ok(Money {
            amount: value,
            currency: currency.parse()?,
        })
    }
}

impl fmt::Display for Money {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {}", self.amount, self.currency)
    }
}

/// One invoice the company expects to be paid.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LedgerEntry {
    pub doc_id: String,
    pub customer_id: String,
    pub customer_name: String,
    pub money: Money,
    pub posting_date: NaiveDate,
    pub due_date: NaiveDate,
}

/// One line from the bank statement.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BankLine {
    pub bank_ref: String,
    pub value_date: NaiveDate,
    pub narration: String,
    pub money: Money,
}

/// Work queue contract shared by ingest (publisher) and worker (consumer).
pub mod jobs {
    use serde::{Deserialize, Serialize};

    pub const STREAM: &str = "RECON_JOBS";
    pub const SUBJECT: &str = "recon.jobs";
    pub const CONSUMER: &str = "workers";

    /// Layer 3 queue: lines Layers 1-2 left in `needs_agent`.
    pub const AGENT_STREAM: &str = "RECON_AGENT";
    pub const AGENT_SUBJECT: &str = "recon.agent";
    pub const AGENT_CONSUMER: &str = "agents";

    /// One job = one bank line to reconcile.
    #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
    pub struct Job {
        pub job_id: String,
        pub bank_line_id: i64,
        pub bank_ref: String,
    }

    impl Job {
        /// The id is derived from the bank line, so republishing is deduplicated
        /// by JetStream and re-processing is caught by `match_groups.job_id UNIQUE`.
        pub fn for_bank_line(bank_line_id: i64, bank_ref: &str) -> Self {
            Job {
                job_id: format!("recon.job.bank.{bank_ref}"),
                bank_line_id,
                bank_ref: bank_ref.to_owned(),
            }
        }

        /// The Layer 3 job for the same line; its id is distinct from the
        /// Layer 1-2 job so each layer writes at most one group per line.
        pub fn for_agent(bank_line_id: i64, bank_ref: &str) -> Self {
            Job {
                job_id: format!("recon.agent.bank.{bank_ref}"),
                bank_line_id,
                bank_ref: bank_ref.to_owned(),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_two_decimal_amount() {
        let m = Money::parse("1234.50", "USD").unwrap();
        assert_eq!(m.amount, Decimal::new(123450, 2));
        assert_eq!(m.amount.scale(), 2);
        assert_eq!(m.currency.as_str(), "USD");
    }

    #[test]
    fn whole_and_one_decimal_amounts_are_rescaled_to_cents() {
        assert_eq!(
            Money::parse("10", "EUR").unwrap().amount.to_string(),
            "10.00"
        );
        assert_eq!(
            Money::parse("10.5", "EUR").unwrap().amount.to_string(),
            "10.50"
        );
    }

    #[test]
    fn trailing_zeros_beyond_cents_are_accepted() {
        assert_eq!(
            Money::parse("7.1000", "USD").unwrap().amount.to_string(),
            "7.10"
        );
    }

    #[test]
    fn rejects_more_than_two_decimals_instead_of_rounding() {
        assert_eq!(
            Money::parse("1.005", "USD"),
            Err(MoneyError::TooPrecise("1.005".into()))
        );
    }

    #[test]
    fn rejects_non_numeric_amount() {
        assert!(matches!(
            Money::parse("12,00", "USD"),
            Err(MoneyError::NotDecimal(_))
        ));
    }

    #[test]
    fn job_id_is_stable_and_unique_per_bank_line() {
        let a = jobs::Job::for_bank_line(1, "BNK-000001");
        assert_eq!(a, jobs::Job::for_bank_line(1, "BNK-000001"));
        assert_ne!(a.job_id, jobs::Job::for_bank_line(2, "BNK-000002").job_id);
        assert_eq!(a.job_id, "recon.job.bank.BNK-000001");
        let agent = jobs::Job::for_agent(1, "BNK-000001");
        assert_eq!(agent.job_id, "recon.agent.bank.BNK-000001");
        assert_ne!(agent.job_id, a.job_id);
    }

    #[test]
    fn rejects_bad_currency_codes() {
        for c in ["usd", "US", "USDX", "", "U$D"] {
            assert!(Money::parse("1.00", c).is_err(), "accepted {c:?}");
        }
    }
}
