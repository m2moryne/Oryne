package org.oryne;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The facilitator's answer, sent back in {@code X-PAYMENT-RESPONSE}.
 *
 * @param success whether the payment settled
 * @param transaction the transaction hash when settled
 * @param ledger the ledger it settled in
 * @param payer the paying wallet
 * @param errorReason a contract error name or another reason when not settled
 */
public record SettleResponse(boolean success, String transaction, long ledger, String payer, String errorReason) {

    static SettleResponse fromMap(Map<String, Object> m) {
        return new SettleResponse(
                Boolean.TRUE.equals(m.get("success")), Json.str(m, "transaction"), Json.num(m, "ledger", 0),
                Json.str(m, "payer"), Json.str(m, "errorReason"));
    }

    static SettleResponse failure(String reason) {
        return new SettleResponse(false, null, 0, null, reason);
    }

    Map<String, Object> toMap() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("success", success);
        if (transaction != null) m.put("transaction", transaction);
        if (ledger != 0) m.put("ledger", ledger);
        if (payer != null) m.put("payer", payer);
        if (errorReason != null) m.put("errorReason", errorReason);
        return m;
    }
}
