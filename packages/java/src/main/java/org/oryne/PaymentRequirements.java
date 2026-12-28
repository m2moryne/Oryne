package org.oryne;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * What a service asks for, as in a 402's {@code accepts}.
 *
 * @param scheme always {@code exact}
 * @param network {@code stellar-testnet} or {@code stellar-mainnet}
 * @param asset the token contract ID
 * @param maxAmountRequired in base units, as a decimal string
 * @param payTo who gets paid
 * @param resource the address being paid for
 * @param description what it is, for the payer
 * @param facilitator where the service settles payments
 * @param maxTimeoutSeconds how long the payment stays valid for the service
 */
public record PaymentRequirements(
        String scheme,
        String network,
        String asset,
        String maxAmountRequired,
        String payTo,
        String resource,
        String description,
        String facilitator,
        int maxTimeoutSeconds) {

    static PaymentRequirements fromMap(Map<String, Object> m) {
        return new PaymentRequirements(
                Json.str(m, "scheme"), Json.str(m, "network"), Json.str(m, "asset"),
                Json.str(m, "maxAmountRequired"), Json.str(m, "payTo"), Json.str(m, "resource"),
                Json.str(m, "description"), Json.str(m, "facilitator"), (int) Json.num(m, "maxTimeoutSeconds", 0));
    }

    Map<String, Object> toMap() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("scheme", scheme);
        m.put("network", network);
        m.put("asset", asset);
        m.put("maxAmountRequired", maxAmountRequired);
        m.put("payTo", payTo);
        if (resource != null) m.put("resource", resource);
        if (description != null && !description.isEmpty()) m.put("description", description);
        if (facilitator != null) m.put("facilitator", facilitator);
        if (maxTimeoutSeconds > 0) m.put("maxTimeoutSeconds", maxTimeoutSeconds);
        return m;
    }
}
