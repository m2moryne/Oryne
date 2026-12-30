//! Errors, and the contract errors a payment can hit.

use crate::payment::PaymentRequirements;

/// The agent-wallet contract's errors, by number.
fn wallet_error(code: u32) -> Option<&'static str> {
    Some(match code {
        1 => "UnknownAgent",
        2 => "AgentPaused",
        3 => "AgentExpired",
        4 => "NotATransfer",
        5 => "WrongToken",
        6 => "PayeeNotAllowed",
        7 => "OverPerTxLimit",
        8 => "OverBudget",
        9 => "InvalidAmount",
        10 => "AgentExists",
        11 => "InvalidPolicy",
        12 => "NoPasskey",
        13 => "InvalidPasskeySignature",
        14 => "InvalidExpiry",
        15 => "AgentRemoved",
        16 => "OverWalletCap",
        17 => "NoRecoveryAddress",
        18 => "NoPendingRecovery",
        19 => "RecoveryNotReady",
        20 => "RecoveryExpired",
        21 => "InvalidOwner",
        _ => return None,
    })
}

/// The Stellar Asset Contract's errors (the token, e.g. USDC) a payment can hit.
fn token_error(code: u32) -> Option<&'static str> {
    Some(match code {
        6 => "AccountMissing",
        8 => "NegativeAmount",
        10 => "InsufficientBalance",
        11 => "BalanceDeauthorized",
        12 => "Overflow",
        13 => "TrustlineMissing",
        _ => return None,
    })
}

const ERROR_MARKER: &str = "Error(Contract, #";

/// Reads `<digits>)` at the start of `text`.
fn code_at(text: &str) -> Option<(u32, &str)> {
    let end = text.find(|c: char| !c.is_ascii_digit())?;
    if end == 0 || !text[end..].starts_with(')') {
        return None;
    }
    Some((text[..end].parse().ok()?, &text[end + 1..]))
}

/// The contract that raised an error, from `contract:C…, topics:[error, Error(Contract, #n)]`.
fn raised_by(message: &str) -> Option<&str> {
    let mut rest = message;
    while let Some(at) = rest.find("contract:C") {
        let candidate = &rest[at + "contract:".len()..];
        let id = candidate.get(..56)?;
        let valid = id.bytes().all(|b| b.is_ascii_uppercase() || (b'2'..=b'7').contains(&b));
        let after = &candidate[56..];
        if valid {
            if let Some(tail) = after.strip_prefix(", topics:[error, ").and_then(|t| t.strip_prefix(ERROR_MARKER)) {
                if code_at(tail).is_some_and(|(_, rest)| rest.starts_with(']')) {
                    return Some(id);
                }
            }
        }
        rest = &rest[at + 1..];
    }
    None
}

/// Finds `Error(Contract, #8)` in a simulation or submission error and names it (`OverBudget`).
///
/// The wallet and the token number their errors separately, so when the diagnostic log shows the
/// error came from the contract `transfer` was called on, it is named from the token's errors.
pub fn contract_error_name(message: &str) -> Option<String> {
    let start = message.find(ERROR_MARKER)? + ERROR_MARKER.len();
    let (code, _) = code_at(&message[start..])?;
    if let Some(contract) = raised_by(message) {
        if message.contains(&format!("topics:[fn_call, {contract}, transfer]")) {
            return Some(token_error(code).map_or_else(|| format!("TokenError{code}"), str::to_string));
        }
    }
    Some(wallet_error(code).map_or_else(|| format!("ContractError{code}"), str::to_string))
}

/// Who refused a payment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefusalSource {
    /// This client declined to sign: a limit set in code, or a hook.
    Client,
    /// The wallet's contract, or the service, did not accept it.
    Wallet,
}

/// A payment was not made. Nothing moved.
#[derive(Clone, Debug)]
pub struct PaymentRefused {
    /// Why, for example `OverBudget`.
    pub reason: String,
    /// Who refused.
    pub source: RefusalSource,
    /// What the service asked for.
    pub requirements: PaymentRequirements,
}

/// Everything this crate can fail with.
#[derive(Debug)]
#[non_exhaustive]
pub enum Error {
    /// Something you passed in was not valid.
    Invalid(String),
    /// An error answer from the Oryne API.
    Api {
        /// What the API said.
        message: String,
        /// The HTTP status.
        status: u16,
    },
    /// A failure from Stellar, with the contract error named when there is one.
    Stellar {
        /// What was being done.
        message: String,
        /// The raw error text from Stellar.
        detail: String,
        /// The named contract error, such as `OverBudget`.
        contract_error: Option<String>,
    },
    /// A payment was not made. Boxed, so `Result<_, Error>` stays small.
    PaymentRefused(Box<PaymentRefused>),
    /// The user said no (`code` is `access_denied`), or the connection failed.
    Connect {
        /// What went wrong.
        code: String,
    },
    /// The callback did not start from your app's request.
    StateMismatch,
    /// A request could not be made.
    Http(String),
    /// Anything else.
    Other(String),
}

impl Error {
    pub(crate) fn stellar(message: &str, detail: &str) -> Self {
        Self::Stellar {
            message: message.to_string(),
            detail: detail.to_string(),
            contract_error: contract_error_name(detail),
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid(message) | Self::Http(message) | Self::Other(message) => f.write_str(message),
            Self::Api { message, .. } => f.write_str(message),
            Self::Stellar { message, detail, contract_error } => match contract_error {
                Some(name) => write!(f, "{message}: {name}"),
                None => write!(f, "{message}: {}", detail.chars().take(300).collect::<String>()),
            },
            Self::PaymentRefused(refused) => f.write_str(&refused.reason),
            Self::Connect { code } if code == "access_denied" => f.write_str("The user declined to connect their wallet"),
            Self::Connect { code } => write!(f, "Connecting failed: {code}"),
            Self::StateMismatch => f.write_str("The state does not match: this did not start from your app"),
        }
    }
}

impl std::error::Error for Error {}

impl From<reqwest::Error> for Error {
    fn from(error: reqwest::Error) -> Self {
        Self::Http(format!("Request failed: {error}"))
    }
}
