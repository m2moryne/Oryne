package org.oryne;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The payment format Oryne speaks, modelled on x402.
 *
 * <ol>
 *   <li>A service answers {@code 402 Payment Required} with payment requirements.
 *   <li>The agent signs a Soroban authorization entry for {@code token.transfer(from = its wallet,
 *       to = payTo, amount)} with its own key and retries with the {@code X-PAYMENT} header.
 *   <li>The service hands the payload to a facilitator, which submits the transfer. The wallet
 *       contract's {@code __check_auth} enforces the mandate.
 * </ol>
 *
 * The agent's key never leaves the agent, and the facilitator can't change the payee or amount:
 * they are inside what the agent signed.
 */
public final class Payment {
    public static final String PAYMENT_HEADER = "X-PAYMENT";
    public static final String PAYMENT_RESPONSE_HEADER = "X-PAYMENT-RESPONSE";
    static final int X402_VERSION = 1;
    static final String SCHEME = "exact";
    /** How long a signed payment stays valid, in ledgers (about 5 seconds each). */
    static final int VALID_FOR_LEDGERS = 24;

    private Payment() {}

    /** Encodes a value as a base64 JSON header. */
    public static String encodeHeader(Object value) {
        return Base64.getEncoder().encodeToString(Json.stringify(value).getBytes(StandardCharsets.UTF_8));
    }

    /** Decodes a base64 JSON header into a JSON value (see {@link Json}). */
    public static Object decodeHeader(String header) {
        try {
            return Json.parse(new String(Base64.getDecoder().decode(header), StandardCharsets.UTF_8));
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Not a valid payment header");
        }
    }

    /**
     * Builds the transfer, simulates it to get the authorization entry the wallet must sign, and
     * signs it with the agent key. {@code simulationSource} is any funded account; it pays for nothing.
     */
    static Map<String, Object> signPayment(
            Rpc rpc, String passphrase, Keypair agent, String wallet, PaymentRequirements req, String simulationSource) {
        long amount;
        try {
            amount = Long.parseLong(req.maxAmountRequired());
        } catch (NumberFormatException e) {
            amount = 0;
        }
        if (amount <= 0) throw new OryneException("The service asked for an invalid amount");

        long sequence = rpc.accountSequence(simulationSource);
        long latest = rpc.latestLedger();
        String tx = Xdr.transferTransaction(
                simulationSource, sequence, req.asset(), wallet, req.payTo(), amount, System.currentTimeMillis() / 1000 + 120);
        Strkey.Address walletAddress = Strkey.parseAddress(wallet);
        for (String encoded : rpc.simulate(tx)) {
            Xdr.AuthEntry entry;
            try {
                entry = Xdr.parseAuthEntry(encoded);
            } catch (IllegalArgumentException e) {
                continue;
            }
            if (!entry.address().equals(walletAddress)) continue;
            String signed = Xdr.signAuthEntry(encoded, agent, latest + VALID_FOR_LEDGERS, passphrase);
            Map<String, Object> inner = new LinkedHashMap<>();
            inner.put("from", wallet);
            inner.put("authorization", signed);
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("x402Version", X402_VERSION);
            payload.put("scheme", SCHEME);
            payload.put("network", req.network());
            payload.put("payload", inner);
            return payload;
        }
        throw new OryneException("The transfer did not ask the wallet for authorization");
    }
}
