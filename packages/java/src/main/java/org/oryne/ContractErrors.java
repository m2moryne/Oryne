package org.oryne;

import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Names the contract errors a payment can hit. */
public final class ContractErrors {
    /** The agent-wallet contract's errors, by number. */
    private static final Map<Integer, String> WALLET = Map.ofEntries(
            Map.entry(1, "UnknownAgent"), Map.entry(2, "AgentPaused"), Map.entry(3, "AgentExpired"),
            Map.entry(4, "NotATransfer"), Map.entry(5, "WrongToken"), Map.entry(6, "PayeeNotAllowed"),
            Map.entry(7, "OverPerTxLimit"), Map.entry(8, "OverBudget"), Map.entry(9, "InvalidAmount"),
            Map.entry(10, "AgentExists"), Map.entry(11, "InvalidPolicy"), Map.entry(12, "NoPasskey"),
            Map.entry(13, "InvalidPasskeySignature"), Map.entry(14, "InvalidExpiry"), Map.entry(15, "AgentRemoved"),
            Map.entry(16, "OverWalletCap"), Map.entry(17, "NoRecoveryAddress"), Map.entry(18, "NoPendingRecovery"),
            Map.entry(19, "RecoveryNotReady"), Map.entry(20, "RecoveryExpired"), Map.entry(21, "InvalidOwner"));

    /** The Stellar Asset Contract's errors (the token, e.g. USDC) a payment can hit. */
    private static final Map<Integer, String> TOKEN = Map.of(
            6, "AccountMissing", 8, "NegativeAmount", 10, "InsufficientBalance", 11, "BalanceDeauthorized",
            12, "Overflow", 13, "TrustlineMissing");

    private static final Pattern CODE = Pattern.compile("Error\\(Contract, #(\\d+)\\)");
    private static final Pattern RAISED_BY =
            Pattern.compile("contract:(C[A-Z2-7]{55}), topics:\\[error, Error\\(Contract, #\\d+\\)\\]");

    private ContractErrors() {}

    /**
     * Finds {@code Error(Contract, #8)} in a simulation or submission error and names it
     * ({@code OverBudget}), or returns null. The wallet and the token number their errors
     * separately, so when the diagnostic log shows the error came from the contract
     * {@code transfer} was called on, it is named from the token's errors.
     */
    public static String name(String message) {
        if (message == null) return null;
        Matcher match = CODE.matcher(message);
        if (!match.find()) return null;
        int code = Integer.parseInt(match.group(1));
        Matcher raised = RAISED_BY.matcher(message);
        if (raised.find() && message.contains("topics:[fn_call, " + raised.group(1) + ", transfer]")) {
            String token = TOKEN.get(code);
            return token != null ? token : "TokenError" + code;
        }
        String wallet = WALLET.get(code);
        return wallet != null ? wallet : "ContractError" + code;
    }
}
