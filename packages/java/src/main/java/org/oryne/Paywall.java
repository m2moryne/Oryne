package org.oryne;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Charge AI agents per request. Unpaid requests get {@code 402 Payment Required} with what to
 * pay; paid ones are settled through the Oryne facilitator (in about 5 seconds, final, no
 * chargebacks) before your handler runs. Any x402 client can pay, not only Oryne agents.
 *
 * <p>{@link #handle} decides what a request owes for any framework (Servlet, Spring, Javalin,
 * Vert.x...). {@link #wrap} does it for the JDK's built-in HTTP server.
 *
 * <pre>{@code
 * Paywall paywall = Paywall.builder()
 *     .payTo("G...your Stellar address")
 *     .facilitator("https://testnet-apiv1.oryne.org/v1/x402")
 *     .build();
 * server.createContext("/search", paywall.wrap(searchHandler, "0.05", "Search results"));
 * }</pre>
 */
public final class Paywall {
    private final String payTo;
    private final String facilitator;
    private final HttpClient http;
    private volatile Net resolved;

    private record Net(String network, String asset, int decimals) {}

    /** What to do with a request. */
    public record Result(boolean paid, int status, Map<String, Object> body, String receipt, SettleResponse settlement) {}

    private Paywall(Builder b) {
        if (b.payTo == null || b.payTo.isEmpty() || b.facilitator == null || b.facilitator.isEmpty()) {
            throw new IllegalArgumentException("payTo and facilitator are required");
        }
        this.payTo = b.payTo;
        this.facilitator = b.facilitator.replaceAll("/+$", "");
        this.http = b.http != null ? b.http : HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15)).build();
        if (b.network != null && b.asset != null) {
            this.resolved = new Net(b.network, b.asset, b.decimals == 0 ? Units.DECIMALS : b.decimals);
        }
    }

    public static Builder builder() {
        return new Builder();
    }

    /** Options for a {@link Paywall}. */
    public static final class Builder {
        private String payTo;
        private String facilitator;
        private String network;
        private String asset;
        private int decimals;
        private HttpClient http;

        /** Your Stellar address. A {@code G...} account needs a trustline to the token. */
        public Builder payTo(String payTo) {
            this.payTo = payTo;
            return this;
        }

        /** The Oryne facilitator, e.g. {@code https://testnet-apiv1.oryne.org/v1/x402}. */
        public Builder facilitator(String facilitator) {
            this.facilitator = facilitator;
            return this;
        }

        /** With {@link #asset}, skips asking the facilitator's API which network and token it uses. */
        public Builder network(String network) {
            this.network = network;
            return this;
        }

        public Builder asset(String asset) {
            this.asset = asset;
            return this;
        }

        /** The asset's decimals. Defaults to 7. */
        public Builder decimals(int decimals) {
            this.decimals = decimals;
            return this;
        }

        public Builder httpClient(HttpClient http) {
            this.http = http;
            return this;
        }

        public Paywall build() {
            return new Paywall(this);
        }
    }

    private HttpResponse<String> send(HttpRequest request) throws IOException {
        try {
            return http.send(request, HttpResponse.BodyHandlers.ofString());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("Interrupted", e);
        }
    }

    private Net network() {
        Net known = resolved;
        if (known != null) return known;
        synchronized (this) {
            if (resolved != null) return resolved;
            URI base = URI.create(facilitator);
            URI info = URI.create(base.getScheme() + "://" + base.getRawAuthority() + "/v1/info");
            try {
                HttpResponse<String> response = send(HttpRequest.newBuilder(info).timeout(Duration.ofSeconds(30)).build());
                if (response.statusCode() >= 400) throw new OryneException("Facilitator info answered " + response.statusCode());
                Map<String, Object> data = Json.parseObject(response.body());
                long decimals = Json.num(data, "tokenDecimals", Units.DECIMALS);
                resolved = new Net(Json.str(data, "network"), Json.str(data, "token"), (int) (decimals == 0 ? Units.DECIMALS : decimals));
                return resolved;
            } catch (IOException e) {
                throw new OryneException("The facilitator is unreachable: " + e.getMessage(), e);
            }
        }
    }

    /** The payment a request to {@code resource} must make, as in a 402's {@code accepts}. */
    public PaymentRequirements requirements(String price, String resource, String description) {
        Net net = network();
        return new PaymentRequirements(
                "exact", net.network(), net.asset(), String.valueOf(Units.toBaseUnits(price, net.decimals())), payTo,
                resource, description, facilitator, 60);
    }

    /** Settles a payment through the facilitator. It never throws for a bad payment: it says why instead. */
    public SettleResponse settle(String paymentHeader, PaymentRequirements required) {
        Object payload;
        try {
            payload = Payment.decodeHeader(paymentHeader);
        } catch (RuntimeException e) {
            return SettleResponse.failure("Malformed X-PAYMENT header");
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("paymentPayload", payload);
        body.put("paymentRequirements", required.toMap());
        HttpResponse<String> response;
        try {
            response = send(HttpRequest.newBuilder(URI.create(facilitator + "/settle"))
                    .timeout(Duration.ofSeconds(60))
                    .header("content-type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(Json.stringify(body)))
                    .build());
        } catch (IOException e) {
            return SettleResponse.failure("Facilitator unreachable: " + e.getMessage());
        }
        if (response.statusCode() >= 400) return SettleResponse.failure("Facilitator " + response.statusCode());
        try {
            return SettleResponse.fromMap(Json.parseObject(response.body()));
        } catch (IllegalArgumentException e) {
            return SettleResponse.failure("Facilitator sent an unreadable answer");
        }
    }

    private static Map<String, Object> challenge(PaymentRequirements required, String reason) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("x402Version", Payment.X402_VERSION);
        body.put("error", reason);
        body.put("accepts", List.of(required.toMap()));
        return body;
    }

    /**
     * Handles one request: a 402 with what to pay, or paid (settled) and let through.
     *
     * @param price in token units, e.g. {@code "0.05"}
     * @param url the address the client asked for
     * @param paymentHeader the request's {@code X-PAYMENT} header, or null
     * @throws OryneException only when the paywall itself can't work (the facilitator's network can't be found out)
     */
    public Result handle(String price, String url, String paymentHeader, String description) {
        PaymentRequirements required = requirements(price, url, description);
        if (paymentHeader == null || paymentHeader.isEmpty()) {
            return new Result(false, 402, challenge(required, "Payment required"), null, null);
        }
        SettleResponse settlement = settle(paymentHeader, required);
        String receipt = Payment.encodeHeader(settlement.toMap());
        if (!settlement.success()) {
            String reason = settlement.errorReason() == null || settlement.errorReason().isEmpty()
                    ? "Payment was not accepted"
                    : settlement.errorReason();
            return new Result(false, 402, challenge(required, reason), receipt, settlement);
        }
        return new Result(true, 200, null, receipt, settlement);
    }

    /** The attribute holding a paid request's {@link SettleResponse} inside a handler wrapped by {@link #wrap}. */
    public static final String SETTLEMENT_ATTRIBUTE = "oryne.settlement";

    /** Charges {@code price} for each request to {@code next}, on the JDK's built-in HTTP server. */
    public HttpHandler wrap(HttpHandler next, String price, String description) {
        return exchange -> {
            Result result;
            try {
                result = handle(price, resourceUrl(exchange), exchange.getRequestHeaders().getFirst(Payment.PAYMENT_HEADER), description);
            } catch (OryneException e) {
                respond(exchange, 503, "payments are unavailable right now", "text/plain; charset=utf-8");
                return;
            }
            if (result.receipt() != null) exchange.getResponseHeaders().set(Payment.PAYMENT_RESPONSE_HEADER, result.receipt());
            if (!result.paid()) {
                respond(exchange, result.status(), Json.stringify(result.body()), "application/json");
                return;
            }
            exchange.setAttribute(SETTLEMENT_ATTRIBUTE, result.settlement());
            next.handle(exchange);
        };
    }

    private static void respond(HttpExchange exchange, int status, String body, String type) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("content-type", type);
        exchange.sendResponseHeaders(status, bytes.length);
        try (var out = exchange.getResponseBody()) {
            out.write(bytes);
        }
    }

    /** The address the client asked for, including behind a proxy. */
    static String resourceUrl(HttpExchange exchange) {
        String forwarded = exchange.getRequestHeaders().getFirst("X-Forwarded-Proto");
        String scheme = forwarded != null && !forwarded.isEmpty()
                ? forwarded.split(",")[0].trim()
                : (exchange instanceof com.sun.net.httpserver.HttpsExchange ? "https" : "http");
        String host = exchange.getRequestHeaders().getFirst("Host");
        return scheme + "://" + host + exchange.getRequestURI();
    }
}
