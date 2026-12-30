<?php

declare(strict_types=1);

namespace Oryne;

/** Names the contract errors a payment can hit. */
final class ContractErrors
{
    /** The agent-wallet contract's errors, by number. */
    private const WALLET = [
        1 => 'UnknownAgent', 2 => 'AgentPaused', 3 => 'AgentExpired', 4 => 'NotATransfer', 5 => 'WrongToken',
        6 => 'PayeeNotAllowed', 7 => 'OverPerTxLimit', 8 => 'OverBudget', 9 => 'InvalidAmount', 10 => 'AgentExists',
        11 => 'InvalidPolicy', 12 => 'NoPasskey', 13 => 'InvalidPasskeySignature', 14 => 'InvalidExpiry', 15 => 'AgentRemoved',
        16 => 'OverWalletCap', 17 => 'NoRecoveryAddress', 18 => 'NoPendingRecovery', 19 => 'RecoveryNotReady',
        20 => 'RecoveryExpired', 21 => 'InvalidOwner',
    ];

    /** The Stellar Asset Contract's errors (the token, e.g. USDC) a payment can hit. */
    private const TOKEN = [
        6 => 'AccountMissing', 8 => 'NegativeAmount', 10 => 'InsufficientBalance', 11 => 'BalanceDeauthorized',
        12 => 'Overflow', 13 => 'TrustlineMissing',
    ];

    /**
     * Finds Error(Contract, #8) in a simulation or submission error and names it ("OverBudget"), or
     * returns null. The wallet and the token number their errors separately, so when the diagnostic log
     * shows the error came from the contract transfer was called on, it is named from the token's errors.
     */
    public static function name(string $message): ?string
    {
        if (!preg_match('/Error\(Contract, #(\d+)\)/', $message, $match)) {
            return null;
        }
        $code = (int) $match[1];
        if (
            preg_match('/contract:(C[A-Z2-7]{55}), topics:\[error, Error\(Contract, #\d+\)\]/', $message, $raised)
            && str_contains($message, 'topics:[fn_call, ' . $raised[1] . ', transfer]')
        ) {
            return self::TOKEN[$code] ?? "TokenError{$code}";
        }
        return self::WALLET[$code] ?? "ContractError{$code}";
    }
}
