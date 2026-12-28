package org.oryne;

import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * "Connect with Oryne", for apps. Your app makes an agent key of its own and sends the user to
 * Oryne to approve it with limits. The user signs it onto their wallet; the contract enforces the
 * limits. You never see their money or their keys, and they can pause or remove your app at any
 * time.
 *
 * <pre>{@code
 * Connect.Connection c = Connect.connectWithOryne(Connect.Options.of(clientId, redirectUri, "2", "50"));
 * // store c.secret() and c.state() for this user, then redirect them to c.url()
 * // ...they approve, and Oryne sends them to redirectUri
 * Connect.Connected agent = Connect.completeConnection(callbackUrl, c.state(), c.secret(), null);
 * agent.agent().get("https://paid.example.com/data");
 * }</pre>
 */
public final class Connect {
    /** Where users approve connections. */
    public static final String DEFAULT_DASHBOARD_URL = "https://pay.oryne.org";

    private Connect() {}

    /**
     * The connection an app asks for.
     *
     * @param clientId your app's client ID, from the developer console under Apps
     * @param redirectUri where Oryne sends the user afterwards; one of the addresses registered for the app
     * @param perTx the most the app can pay in one payment, in USDC
     * @param budget the most the app can pay per period, in USDC
     * @param windowDays the period for the budget, in days (0 means 30)
     * @param payees the Stellar addresses the app may pay; empty allows any service
     * @param expiresAt Unix time (seconds) when the connection stops working; 0 for no end date
     * @param name what to call this connection in the user's dashboard; null for your app's name
     * @param state an unguessable value you keep per user and check on return; null to make one
     * @param secret reuse a key you already made; null to make a new one
     * @param dashboardUrl null for {@link #DEFAULT_DASHBOARD_URL}
     */
    public record Options(
            String clientId,
            String redirectUri,
            String perTx,
            String budget,
            double windowDays,
            List<String> payees,
            long expiresAt,
            String name,
            String state,
            String secret,
            String dashboardUrl) {

        /** The required options, with defaults for the rest. */
        public static Options of(String clientId, String redirectUri, String perTx, String budget) {
            return new Options(clientId, redirectUri, perTx, budget, 0, List.of(), 0, null, null, null, null);
        }
    }

    /**
     * A started connection.
     *
     * @param url where to send the user
     * @param secret the new agent's secret key; keep it server-side, per user; it is not stored anywhere else
     * @param publicKey the agent's {@code G...} key
     * @param state keep it and pass it to {@link #completeConnection} to check the user came back from your request
     */
    public record Connection(String url, String secret, String publicKey, String state) {}

    /**
     * What Oryne returns when the user approved.
     *
     * @param wallet the user's wallet ({@code C...})
     * @param agent the agent key that was connected ({@code G...})
     * @param tx the transaction that added it, when Oryne reports it; else null
     */
    public record Result(String wallet, String agent, String tx) {}

    /** An {@link Agent} connected to a user's wallet. */
    public record Connected(Agent agent, String wallet) {}

    /** The user said no, or the connection failed. {@link #code()} is {@code access_denied} when they declined. */
    public static class ConnectException extends OryneException {
        private static final long serialVersionUID = 1L;
        private final String code;

        public ConnectException(String code) {
            super("access_denied".equals(code) ? "The user declined to connect their wallet" : "Connecting failed: " + code);
            this.code = code;
        }

        public String code() {
            return code;
        }
    }

    /** The callback did not start from your app's request. */
    public static class StateMismatchException extends OryneException {
        private static final long serialVersionUID = 1L;

        public StateMismatchException() {
            super("The state does not match: this did not start from your app");
        }
    }

    private static String positive(String value, String field) {
        String text = value == null ? "" : value.trim();
        try {
            if (Units.toBaseUnits(text) <= 0) throw new IllegalArgumentException();
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException(field + " must be a positive amount like \"2\" or \"0.5\"");
        }
        return text;
    }

    private static String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }

    /** Starts a connection: makes the agent key and the address to send the user to. */
    public static Connection connectWithOryne(Options options) {
        if (options.clientId() == null || options.clientId().isEmpty()) throw new IllegalArgumentException("clientId is required");
        if (options.redirectUri() == null || options.redirectUri().isEmpty()) throw new IllegalArgumentException("redirectUri is required");
        String perTx = positive(options.perTx(), "perTx");
        String budget = positive(options.budget(), "budget");
        if (Units.toBaseUnits(perTx) > Units.toBaseUnits(budget)) throw new IllegalArgumentException("perTx cannot exceed budget");
        double windowDays = options.windowDays() == 0 ? 30 : options.windowDays();
        if (windowDays < 0) throw new IllegalArgumentException("windowDays must be positive");

        Keypair key = options.secret() != null ? Keypair.fromSecret(options.secret()) : Keypair.random();
        String state = options.state();
        if (state == null || state.isEmpty()) {
            byte[] random = new byte[16];
            new SecureRandom().nextBytes(random);
            state = HexFormat.of().formatHex(random);
        }
        String dashboard = options.dashboardUrl() != null ? options.dashboardUrl() : DEFAULT_DASHBOARD_URL;
        URI base = URI.create(dashboard);

        Map<String, String> query = new LinkedHashMap<>();
        query.put("client_id", options.clientId());
        query.put("redirect_uri", options.redirectUri());
        query.put("agent", key.publicKey());
        query.put("per_tx", perTx);
        query.put("budget", budget);
        query.put("window_days", windowDays == Math.rint(windowDays) ? String.valueOf((long) windowDays) : String.valueOf(windowDays));
        if (options.payees() != null && !options.payees().isEmpty()) query.put("payees", String.join(",", options.payees()));
        if (options.expiresAt() > 0) query.put("expires", String.valueOf(options.expiresAt()));
        if (options.name() != null && !options.name().isEmpty()) query.put("name", options.name());
        query.put("state", state);

        StringBuilder url = new StringBuilder(base.getScheme() + "://" + base.getRawAuthority() + "/app/connect?");
        boolean first = true;
        for (Map.Entry<String, String> entry : query.entrySet()) {
            if (!first) url.append('&');
            first = false;
            url.append(entry.getKey()).append('=').append(encode(entry.getValue()));
        }
        return new Connection(url.toString(), key.secret(), key.publicKey(), state);
    }

    static Map<String, String> queryOf(String callbackUrl) {
        Map<String, String> params = new LinkedHashMap<>();
        String raw = URI.create(callbackUrl).getRawQuery();
        if (raw == null) return params;
        for (String pair : raw.split("&")) {
            if (pair.isEmpty()) continue;
            int eq = pair.indexOf('=');
            String key = URLDecoder.decode(eq < 0 ? pair : pair.substring(0, eq), StandardCharsets.UTF_8);
            String value = eq < 0 ? "" : URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
            params.putIfAbsent(key, value);
        }
        return params;
    }

    /**
     * Reads the address the user was sent back to.
     *
     * @throws ConnectException if they declined
     * @throws StateMismatchException if {@code expectedState} is not what came back, which means
     *     the request didn't start from your app
     */
    public static Result parseConnectCallback(String callbackUrl, String expectedState) {
        Map<String, String> params = queryOf(callbackUrl);
        byte[] got = params.getOrDefault("state", "").getBytes(StandardCharsets.UTF_8);
        if (expectedState == null || expectedState.isEmpty()
                || !MessageDigest.isEqual(got, expectedState.getBytes(StandardCharsets.UTF_8))) {
            throw new StateMismatchException();
        }
        String error = params.get("error");
        if (error != null && !error.isEmpty()) throw new ConnectException(error);
        String wallet = params.get("wallet");
        String agent = params.get("agent");
        if (wallet == null || wallet.isEmpty() || agent == null || agent.isEmpty()) throw new ConnectException("invalid_response");
        return new Result(wallet, agent, params.get("tx"));
    }

    /**
     * Finishes a connection and returns an agent that pays from the user's wallet, inside the limits
     * they approved. {@code secret} must be the one from {@link #connectWithOryne} for this user.
     *
     * @param apiUrl the Oryne API, or null for the default
     */
    public static Connected completeConnection(String callbackUrl, String state, String secret, String apiUrl) {
        Result result = parseConnectCallback(callbackUrl, state);
        Agent agent = Agent.builder().secret(secret).apiUrl(apiUrl).build();
        if (!agent.publicKey().equals(result.agent())) {
            throw new OryneException("The secret does not belong to the connected agent");
        }
        return new Connected(agent, result.wallet());
    }
}
