package org.oryne;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

/**
 * An Oryne agent: an HTTP client that pays {@code 402 Payment Required} from the agent's wallet.
 * It is safe for concurrent use.
 *
 * <pre>{@code
 * Agent agent = Agent.builder().secret(System.getenv("ORYNE_AGENT_SECRET")).build();
 * HttpResponse<byte[]> res = agent.get("https://api.example.com/search?q=stellar");
 * }</pre>
 */
public final class Agent {
    /** The hosted Oryne API (Stellar testnet). */
    public static final String DEFAULT_API_URL = "https://testnet-apiv1.oryne.org";

    private static final Duration DIRECTORY_TTL = Duration.ofMinutes(5);

    private final Keypair keypair;
    private final String apiUrl;
    private final Long maxPerRequest;
    private final PayeeRule payees;
    private final BeforePay beforePay;
    private final Consumer<PaymentEvent> onPayment;
    private final HttpClient http;

    private final Object lock = new Object();
    private AgentInfo info;
    private final Map<String, Cached> listings = new HashMap<>();

    private record Cached(Instant at, List<PayeeRule.Listing> listings) {}

    private Agent(Builder b) {
        this.keypair = Keypair.fromSecret(b.secret);
        String url = b.apiUrl != null ? b.apiUrl : System.getenv("ORYNE_API_URL");
        this.apiUrl = (url == null || url.isEmpty() ? DEFAULT_API_URL : url).replaceAll("/+$", "");
        this.maxPerRequest = b.maxPerRequest == null ? null : Units.toBaseUnits(b.maxPerRequest);
        this.payees = b.payees == null ? PayeeRule.any() : b.payees;
        this.beforePay = b.beforePay;
        this.onPayment = b.onPayment;
        this.http = b.http != null
                ? b.http
                : HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15)).followRedirects(HttpClient.Redirect.NORMAL).build();
    }

    public static Builder builder() {
        return new Builder();
    }

    /** Options for an {@link Agent}. */
    public static final class Builder {
        private String secret;
        private String apiUrl;
        private String maxPerRequest;
        private PayeeRule payees;
        private BeforePay beforePay;
        private Consumer<PaymentEvent> onPayment;
        private HttpClient http;

        /** The agent's secret key ({@code S...}). Required. */
        public Builder secret(String secret) {
            this.secret = secret;
            return this;
        }

        /** The Oryne API. Defaults to {@code ORYNE_API_URL}, then the hosted testnet API. */
        public Builder apiUrl(String apiUrl) {
            this.apiUrl = apiUrl;
            return this;
        }

        /** The most this client pays for one request, whatever a service asks, in token units, e.g. {@code "1"}. */
        public Builder maxPerRequest(String maxPerRequest) {
            this.maxPerRequest = maxPerRequest;
            return this;
        }

        /** Who the agent may pay. Defaults to {@link PayeeRule#any()}. */
        public Builder payees(PayeeRule payees) {
            this.payees = payees;
            return this;
        }

        /** The last say before signing. */
        public Builder beforePay(BeforePay beforePay) {
            this.beforePay = beforePay;
            return this;
        }

        /** Told as payments progress: paying, paid and refused. */
        public Builder onPayment(Consumer<PaymentEvent> onPayment) {
            this.onPayment = onPayment;
            return this;
        }

        /** The HTTP client to use, for your own timeouts, proxy or TLS settings. */
        public Builder httpClient(HttpClient http) {
            this.http = http;
            return this;
        }

        public Agent build() {
            if (secret == null) throw new IllegalArgumentException("secret is required");
            return new Agent(this);
        }
    }

    /** The agent's {@code G...} address. */
    public String publicKey() {
        return keypair.publicKey();
    }

    // ------------------------------------------------------------------ Oryne API

    static String apiAuthHeader(Keypair key, String method, String pathname, long timestamp) {
        byte[] message = ("oryne-agent\n" + method + "\n" + pathname + "\n" + timestamp).getBytes(StandardCharsets.UTF_8);
        return key.publicKey() + "." + timestamp + "." + Base64.getEncoder().encodeToString(key.sign(message));
    }

    /**
     * Calls the Oryne agent API; each request is signed with the agent key. {@code body} may be
     * null; the answer is the parsed JSON object.
     */
    public Map<String, Object> api(String method, String path, Map<String, Object> body) {
        URI target = URI.create(apiUrl + "/v1/agent" + path);
        HttpRequest.Builder request = HttpRequest.newBuilder(target)
                .timeout(Duration.ofSeconds(60))
                .header("x-oryne-agent", apiAuthHeader(keypair, method.toUpperCase(), target.getPath(), Instant.now().getEpochSecond()));
        if (body != null) {
            request.header("content-type", "application/json");
            request.method(method, HttpRequest.BodyPublishers.ofString(Json.stringify(body)));
        } else {
            request.method(method, HttpRequest.BodyPublishers.noBody());
        }
        HttpResponse<String> response = send(request.build(), HttpResponse.BodyHandlers.ofString());
        Map<String, Object> data;
        try {
            data = response.body().isEmpty() ? Map.of() : Json.parseObject(response.body());
        } catch (IllegalArgumentException e) {
            data = Map.of();
        }
        if (response.statusCode() >= 400) {
            String message = Json.str(data, "error");
            throw new ApiException(message != null ? message : "Oryne API " + response.statusCode(), response.statusCode());
        }
        return data;
    }

    private <T> HttpResponse<T> send(HttpRequest request, HttpResponse.BodyHandler<T> handler) {
        try {
            return http.send(request, handler);
        } catch (IOException e) {
            throw new OryneException("Request failed: " + e.getMessage(), e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new OryneException("Interrupted", e);
        }
    }

    /** The agent, its wallet, its limits and what it has left. Cached after the first call. */
    public AgentInfo me() {
        return me(false);
    }

    public AgentInfo me(boolean refresh) {
        synchronized (lock) {
            if (info == null || refresh) info = AgentInfo.fromMap(api("GET", "", null));
            return info;
        }
    }

    private List<PayeeRule.Listing> directory(String origin) {
        synchronized (lock) {
            Cached cached = listings.get(origin);
            if (cached != null && Duration.between(cached.at(), Instant.now()).compareTo(DIRECTORY_TTL) < 0) return cached.listings();
        }
        String host = origin.substring(origin.indexOf("://") + 3);
        HttpRequest request = HttpRequest.newBuilder(URI.create(apiUrl + "/v1/services?host=" + URLEncoder.encode(host, StandardCharsets.UTF_8)))
                .timeout(Duration.ofSeconds(30))
                .build();
        HttpResponse<String> response = send(request, HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() >= 400) throw new ApiException("directory answered " + response.statusCode(), response.statusCode());
        List<PayeeRule.Listing> found = new java.util.ArrayList<>();
        for (Object service : Json.list(Json.parseObject(response.body()), "services")) {
            @SuppressWarnings("unchecked")
            Map<String, Object> s = (Map<String, Object>) service;
            found.add(new PayeeRule.Listing(Json.str(s, "url"), Json.str(s, "payTo")));
        }
        synchronized (lock) {
            listings.put(origin, new Cached(Instant.now(), found));
        }
        return found;
    }

    // ------------------------------------------------------------------ paying

    /** A GET that pays a 402 from the agent's wallet. */
    public HttpResponse<byte[]> get(String url) {
        return send(HttpRequest.newBuilder(URI.create(url)).GET().build());
    }

    /** Sends a request, paying a 402 from the agent's wallet and retrying. */
    public HttpResponse<byte[]> send(HttpRequest request) {
        return send(request, null, null);
    }

    /**
     * Sends a request, paying a 402 from the agent's wallet and retrying.
     *
     * @param maxPrice refuse to pay more than this for this request, in token units, e.g. {@code "0.10"}; or null
     * @param extra told about this request's payment as well as the agent's own hook; or null
     * @throws PaymentRefusedException when the payment isn't made
     */
    public HttpResponse<byte[]> send(HttpRequest request, String maxPrice, Consumer<PaymentEvent> extra) {
        Consumer<PaymentEvent> emit = event -> {
            if (onPayment != null) onPayment.accept(event);
            if (extra != null) extra.accept(event);
        };

        HttpResponse<byte[]> first = send(request, HttpResponse.BodyHandlers.ofByteArray());
        if (first.statusCode() != 402) return first;

        List<Object> accepts;
        try {
            accepts = Json.list(Json.parseObject(new String(first.body(), StandardCharsets.UTF_8)), "accepts");
        } catch (IllegalArgumentException e) {
            return first;
        }
        AgentInfo me = me();
        PaymentRequirements requirements = null;
        for (Object option : accepts) {
            @SuppressWarnings("unchecked")
            PaymentRequirements candidate = PaymentRequirements.fromMap((Map<String, Object>) option);
            if ("exact".equals(candidate.scheme()) && me.network().equals(candidate.network()) && me.token().equals(candidate.asset())) {
                requirements = candidate;
                break;
            }
        }
        if (requirements == null) return first;

        long units;
        try {
            units = Long.parseLong(requirements.maxAmountRequired());
        } catch (NumberFormatException e) {
            throw new PaymentRefusedException("The service asked for an invalid amount", PaymentRefusedException.Source.CLIENT, requirements);
        }
        String display = Units.fromBaseUnits(units);
        String refusal = refusal(first.request().uri().toString(), requirements, units, display, maxPrice);
        if (refusal != null) {
            emit.accept(new PaymentEvent("refused", display, requirements, null, refusal, PaymentRefusedException.Source.CLIENT));
            throw new PaymentRefusedException(refusal, PaymentRefusedException.Source.CLIENT, requirements);
        }

        emit.accept(new PaymentEvent("paying", display, requirements, null, null, null));
        Map<String, Object> payload = Payment.signPayment(
                new Rpc(me.rpcUrl(), http), me.networkPassphrase(), keypair, me.wallet(), requirements, me.simulationSource());
        HttpRequest retry = HttpRequest.newBuilder(request, (name, value) -> true)
                .header(Payment.PAYMENT_HEADER, Payment.encodeHeader(payload))
                .build();
        HttpResponse<byte[]> paid = send(retry, HttpResponse.BodyHandlers.ofByteArray());

        SettleResponse settlement = null;
        String receipt = paid.headers().firstValue(Payment.PAYMENT_RESPONSE_HEADER).orElse(null);
        if (receipt != null) {
            try {
                @SuppressWarnings("unchecked")
                Map<String, Object> decoded = (Map<String, Object>) Payment.decodeHeader(receipt);
                settlement = SettleResponse.fromMap(decoded);
            } catch (RuntimeException ignored) {
                // An unreadable receipt is treated as no receipt.
            }
        }
        if (paid.statusCode() == 402) {
            String reason = settlement != null ? settlement.errorReason() : null;
            if (reason == null || reason.isEmpty()) {
                try {
                    reason = Json.str(Json.parseObject(new String(paid.body(), StandardCharsets.UTF_8)), "error");
                } catch (IllegalArgumentException ignored) {
                    reason = null;
                }
            }
            if (reason == null || reason.isEmpty()) reason = "Payment was not accepted";
            emit.accept(new PaymentEvent("refused", display, requirements, settlement, reason, PaymentRefusedException.Source.WALLET));
            throw new PaymentRefusedException(reason, PaymentRefusedException.Source.WALLET, requirements);
        }
        if (settlement != null) emit.accept(new PaymentEvent("paid", display, requirements, settlement, null, null));
        return paid;
    }

    /** Why this agent shouldn't sign the payment, or null if it may. */
    private String refusal(String url, PaymentRequirements req, long units, String display, String maxPrice) {
        if (units <= 0) return "Asks a payment of " + display;
        if (maxPerRequest != null && units > maxPerRequest) {
            return "Asks " + display + ", above this client's maxPerRequest of " + Units.fromBaseUnits(maxPerRequest);
        }
        if (maxPrice != null) {
            long limit;
            try {
                limit = Units.toBaseUnits(maxPrice);
            } catch (IllegalArgumentException e) {
                return "Invalid max price \"" + maxPrice + "\"";
            }
            if (units > limit) return "Asks " + display + ", above the " + maxPrice + " expected for this request";
        }
        String payee = payees.refusal(url, req.payTo(), this::directory);
        if (payee != null) return payee;
        if (beforePay != null) {
            String answer = beforePay.check(new PaymentCheck(url, req, display));
            if (answer != null) return answer.isEmpty() ? "Refused by beforePay" : answer;
        }
        return null;
    }

    // ------------------------------------------------------------------ approvals

    /** Asks the owner to approve a payment the mandate refused. Returns the pending approval. */
    public Approval requestApproval(String payTo, String amount, String description, String resource, String reason) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("payTo", payTo);
        body.put("amount", amount);
        body.put("description", description);
        if (resource != null) body.put("resource", resource);
        if (reason != null) body.put("reason", reason);
        return Approval.fromMap(api("POST", "/approvals", body));
    }

    public Approval approval(String id) {
        return Approval.fromMap(api("GET", "/approvals/" + URLEncoder.encode(id, StandardCharsets.UTF_8), null));
    }

    /** Polls until the owner decides or the timeout passes. */
    public Approval waitForApproval(String id, Duration timeout, Duration interval) {
        Instant deadline = Instant.now().plus(timeout);
        while (true) {
            Approval approval = approval(id);
            if (!"pending".equals(approval.status()) || Instant.now().isAfter(deadline)) return approval;
            try {
                Thread.sleep(interval.toMillis());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new OryneException("Interrupted while waiting for the approval", e);
            }
        }
    }
}
