//! Token amounts: Stellar assets have 7 decimals, so 1 USDC is 10,000,000 base units.

use crate::Error;

/// The precision of Stellar assets.
pub const DECIMALS: u32 = 7;

/// `"0.008"` becomes `80000`. Amounts are strings on purpose, never floats: money should not
/// depend on 0.1 + 0.2 not being 0.3.
pub fn to_base_units(amount: &str) -> Result<i64, Error> {
    to_base_units_with(amount, DECIMALS)
}

/// [`to_base_units`] for an asset with another number of decimals.
pub fn to_base_units_with(amount: &str, decimals: u32) -> Result<i64, Error> {
    let (whole, fraction) = match amount.split_once('.') {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (amount, None),
    };
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    if !digits(whole) || fraction.is_some_and(|f| !digits(f)) {
        return Err(Error::Invalid(format!("Invalid amount: \"{amount}\"")));
    }
    let fraction = fraction.unwrap_or("");
    if fraction.len() > decimals as usize {
        return Err(Error::Invalid(format!("Too many decimals in \"{amount}\"")));
    }
    let padded = format!("{whole}{fraction}{}", "0".repeat(decimals as usize - fraction.len()));
    padded
        .parse::<i64>()
        .map_err(|_| Error::Invalid(format!("Amount out of range: \"{amount}\"")))
}

/// `80000` becomes `"0.008"`.
pub fn from_base_units(units: i64) -> String {
    from_base_units_with(units, DECIMALS)
}

/// [`from_base_units`] for an asset with another number of decimals.
pub fn from_base_units_with(units: i64, decimals: u32) -> String {
    let decimals = decimals as usize;
    let mut text = units.unsigned_abs().to_string();
    if text.len() <= decimals {
        text = format!("{}{text}", "0".repeat(decimals - text.len() + 1));
    }
    let (whole, fraction) = text.split_at(text.len() - decimals);
    let fraction = fraction.trim_end_matches('0');
    let sign = if units < 0 { "-" } else { "" };
    if fraction.is_empty() {
        format!("{sign}{whole}")
    } else {
        format!("{sign}{whole}.{fraction}")
    }
}
