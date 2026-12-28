package org.oryne;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** The whole payment, offline: a fake Stellar RPC, Oryne API and paid service. */
class FlowTest {
    static final Map<String, Object> V = ConformanceTest.V;
    final List<HttpServer> servers = new ArrayList<>();
    final List<String> apiAuth = new CopyOnWriteArrayList<>();
    final AtomicInteger simulations = new AtomicInteger();
    final AtomicInteger approvalPolls = new AtomicInteger();
    volatile String paymentHeader;
    volatile int serviceStatus = 200;
    volatile String serviceReason;
    volatile String network = "stellar-testnet";
    volatile String directoryPayTo;

    HttpServer rpc;
    HttpServer api;
    HttpServer service;
    Map<String, Object> unsigned;

    interface Handler {
        void handle(HttpExchange exchange) throws IOException;
    }

    static String s(String key) {
        return (String) V.get(key);
    }

    static byte[] read(HttpExchange exchange) throws IOException {
        return exchange.getRequestBody().readAllBytes();
    }

    static void reply(HttpExchange exchange, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("content-type", "application/json");
        exchange.sendResponseHeaders(status, bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }

    HttpServer start(Handler handler) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            try {
                handler.handle(exchange);
            } catch (RuntimeException e) {
                reply(exchange, 500, "{\"error\":\"" + e + "\"}");
            }
        });
        server.start();
        servers.add(server);
        return server;
    }

    static String url(HttpServer server) {
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    @BeforeEach
    void setUp() throws IOException {
        unsigned = ConformanceTest.obj(ConformanceTest.list(V.get("signEntry")).get(0)); // legacy credentials, valid until 61000100
        directoryPayTo = s("payee");
        long validUntil = (Long) unsigned.get("validUntil");

        rpc = start(exchange -> {
            Map<String, Object> call = Json.parseObject(new String(read(exchange), StandardCharsets.UTF_8));
            Map<String, Object> result = new LinkedHashMap<>();
            switch ((String) call.get("method")) {
                case "getLedgerEntries" -> result.put("entries", List.of(Map.of("xdr", ConformanceTest.obj(V.get("accountEntry")).get("xdr"))));
                case "getLatestLedger" -> result.put("sequence", validUntil - Payment.VALID_FOR_LEDGERS);
                case "simulateTransaction" -> {
                    simulations.incrementAndGet();
                    result.put("results", List.of(Map.of("auth", List.of(unsigned.get("unsigned")))));
                }
                default -> {
                    reply(exchange, 400, "{}");
                    return;
                }
            }
            reply(exchange, 200, Json.stringify(Map.of("jsonrpc", "2.0", "id", 1, "result", result)));
        });

        api = start(exchange -> {
            apiAuth.add(String.valueOf(exchange.getRequestHeaders().getFirst("x-oryne-agent")));
            String path = exchange.getRequestURI().getPath();
            String method = exchange.getRequestMethod();
            if (path.equals("/v1/agent") && method.equals("GET")) {
                Map<String, Object> agent = Map.of("publicKey", s("agentPublicKey"), "wallet", s("wallet"), "name", "Test");
                Map<String, Object> info = new LinkedHashMap<>();
                info.put("agent", agent);
                info.put("network", network);
                info.put("rpcUrl", url(rpc));
                info.put("networkPassphrase", s("passphrase"));
                info.put("token", s("token"));
                info.put("simulationSource", s("source"));
                info.put("walletBalance", "10");
                reply(exchange, 200, Json.stringify(info));
            } else if (path.equals("/v1/agent/approvals") && method.equals("POST")) {
                Map<String, Object> in = Json.parseObject(new String(read(exchange), StandardCharsets.UTF_8));
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("id", "apr_1");
                out.put("status", "pending");
                out.put("amount", in.get("amount"));
                out.put("payee", in.get("payTo"));
                out.put("description", in.get("description"));
                reply(exchange, 201, Json.stringify(out));
            } else if (path.equals("/v1/agent/approvals/apr_1")) {
                String status = approvalPolls.incrementAndGet() >= 3 ? "approved" : "pending";
                reply(exchange, 200, Json.stringify(Map.of("id", "apr_1", "status", status)));
            } else if (path.equals("/v1/services")) {
                Map<String, Object> listing = Map.of("url", url(service) + "/data", "payTo", directoryPayTo);
                reply(exchange, 200, Json.stringify(Map.of("services", List.of(listing))));
            } else {
                reply(exchange, 404, "{\"error\":\"Nothing here\"}");
            }
        });

        service = start(exchange -> {
            String header = exchange.getRequestHeaders().getFirst(Payment.PAYMENT_HEADER);
            if (header == null) {
                PaymentRequirements r = new PaymentRequirements("exact", "stellar-testnet", s("token"), "80000", s("payee"), exchange.getRequestURI().toString(), null, null, 0);
                reply(exchange, 402, Json.stringify(Map.of("x402Version", 1, "accepts", List.of(r.toMap()))));
                return;
            }
            paymentHeader = header;
            Map<String, Object> settle = new LinkedHashMap<>();
            settle.put("success", serviceStatus == 200);
            settle.put("transaction", "txhash");
            settle.put("payer", s("wallet"));
            if (serviceReason != null) settle.put("errorReason", serviceReason);
            exchange.getResponseHeaders().set(Payment.PAYMENT_RESPONSE_HEADER, Payment.encodeHeader(settle));
            String body = new String(read(exchange), StandardCharsets.UTF_8);
            reply(exchange, serviceStatus, serviceStatus == 200 ? "paid:" + body : "{\"error\":\"nope\"}");
        });
    }

    @AfterEach
    void tearDown() {
        servers.forEach(server -> server.stop(0));
    }

    Agent.Builder agentBuilder() {
        return Agent.builder().secret(s("agentSecret")).apiUrl(url(api));
    }

    static String text(HttpResponse<byte[]> response) {
        return new String(response.body(), StandardCharsets.UTF_8);
    }

    @Test
    void agentPaysA402() {
        List<String> events = new CopyOnWriteArrayList<>();
        Agent agent = agentBuilder().onPayment(e -> events.add(e.type() + ":" + e.amount())).build();
        HttpResponse<byte[]> res = agent.get(url(service) + "/data");
        assertEquals(200, res.statusCode());
        assertEquals("paid:", text(res));
        assertEquals(List.of("paying:0.008", "paid:0.008"), events);

        Map<String, Object> payload = ConformanceTest.obj(Payment.decodeHeader(paymentHeader));
        Map<String, Object> inner = ConformanceTest.obj(payload.get("payload"));
        // The entry the agent signed is exactly what the reference SDK signs.
        assertEquals(unsigned.get("signed"), inner.get("authorization"));
        assertEquals(s("wallet"), inner.get("from"));
        assertEquals("stellar-testnet", payload.get("network"));
        assertEquals("exact", payload.get("scheme"));
        assertEquals(1L, payload.get("x402Version"));
        assertEquals(1, simulations.get());
        for (String header : apiAuth) assertTrue(header.startsWith(s("agentPublicKey") + "."), header);
    }

    @Test
    void agentReplaysTheBody() {
        HttpRequest request = HttpRequest.newBuilder(URI.create(url(service) + "/data")).POST(HttpRequest.BodyPublishers.ofString("hello")).build();
        assertEquals("paid:hello", text(agentBuilder().build().send(request)));
    }

    @Test
    void agentLeavesOtherAnswersAlone() throws IOException {
        HttpServer plain = start(exchange -> reply(exchange, 200, "free"));
        assertEquals("free", text(agentBuilder().build().get(url(plain))));

        network = "stellar-mainnet"; // a 402 for a different network is handed back untouched
        HttpResponse<byte[]> res = agentBuilder().build().get(url(service) + "/data");
        assertEquals(402, res.statusCode());
        assertTrue(text(res).contains("accepts"));

        HttpServer odd = start(exchange -> reply(exchange, 402, "pay us somehow"));
        HttpResponse<byte[]> oddRes = agentBuilder().build().get(url(odd));
        assertEquals(402, oddRes.statusCode());
        assertEquals("pay us somehow", text(oddRes));
    }

    @Test
    void agentRefusesBeforeSigning() {
        List<String> seen = new CopyOnWriteArrayList<>();
        Map<String, Agent> cases = new LinkedHashMap<>();
        cases.put("above this client's maxPerRequest of 0.001", agentBuilder().maxPerRequest("0.001").onPayment(e -> seen.add(e.type())).build());
        cases.put("is not in this agent's allowed payees", agentBuilder().payees(PayeeRule.only(s("wallet"))).onPayment(e -> seen.add(e.type())).build());
        cases.put("not today", agentBuilder().beforePay(p -> {
            assertEquals("0.008", p.amount());
            assertEquals(s("payee"), p.requirements().payTo());
            return "not today";
        }).onPayment(e -> seen.add(e.type())).build());
        for (Map.Entry<String, Agent> c : cases.entrySet()) {
            PaymentRefusedException e = assertThrows(PaymentRefusedException.class, () -> c.getValue().get(url(service) + "/data"));
            assertEquals(PaymentRefusedException.Source.CLIENT, e.source());
            assertTrue(e.reason().contains(c.getKey()), e.reason());
        }
        // The most this one request may cost.
        HttpRequest request = HttpRequest.newBuilder(URI.create(url(service) + "/data")).build();
        PaymentRefusedException e = assertThrows(PaymentRefusedException.class, () -> agentBuilder().build().send(request, "0.005", null));
        assertTrue(e.reason().contains("above the 0.005 expected"));
        assertEquals(List.of("refused", "refused", "refused"), seen);
        assertEquals(0, simulations.get());
        assertNull(paymentHeader);
    }

    @Test
    void agentPayeeRules() {
        assertEquals(200, agentBuilder().payees(PayeeRule.only(s("payee"))).build().get(url(service) + "/data").statusCode());
        assertEquals(200, agentBuilder().payees(PayeeRule.directory()).build().get(url(service) + "/data").statusCode());
        directoryPayTo = s("wallet"); // the directory now lists a different address than the 402 asks for
        PaymentRefusedException e = assertThrows(PaymentRefusedException.class,
                () -> agentBuilder().payees(PayeeRule.directory()).build().get(url(service) + "/data"));
        assertTrue(e.reason().contains("directory listing pays"), e.reason());
    }

    @Test
    void walletRefusal() {
        serviceStatus = 402;
        serviceReason = "OverBudget";
        List<PaymentEvent> events = new CopyOnWriteArrayList<>();
        PaymentRefusedException e = assertThrows(PaymentRefusedException.class,
                () -> agentBuilder().onPayment(events::add).build().get(url(service) + "/data"));
        assertEquals(PaymentRefusedException.Source.WALLET, e.source());
        assertEquals("OverBudget", e.reason());
        assertEquals(s("payee"), e.requirements().payTo());
        assertEquals("refused", events.get(events.size() - 1).type());
    }

    @Test
    void apiErrorsAndMe() {
        Agent agent = agentBuilder().build();
        AgentInfo info = agent.me();
        assertEquals(s("wallet"), info.wallet());
        assertEquals(s("token"), info.token());
        ApiException e = assertThrows(ApiException.class, () -> agent.api("GET", "/nope", null));
        assertEquals(404, e.status());
        assertEquals("Nothing here", e.getMessage());
        assertThrows(IllegalArgumentException.class, () -> Agent.builder().secret("nonsense").build());
        assertThrows(IllegalArgumentException.class, () -> Agent.builder().build());
    }

    @Test
    void approvals() {
        Agent agent = agentBuilder().build();
        Approval pending = agent.requestApproval(s("payee"), "5", "big report", null, null);
        assertEquals("pending", pending.status());
        assertEquals("5", pending.amount());
        assertEquals("approved", agent.waitForApproval(pending.id(), Duration.ofSeconds(5), Duration.ofMillis(1)).status());
        approvalPolls.set(-1000);
        assertEquals("pending", agent.waitForApproval(pending.id(), Duration.ofMillis(30), Duration.ofMillis(5)).status());
    }

    @Test
    void rpcErrors() throws IOException {
        HttpServer failing = start(exchange -> {
            Map<String, Object> call = Json.parseObject(new String(read(exchange), StandardCharsets.UTF_8));
            Map<String, Object> result = switch ((String) call.get("method")) {
                case "getLedgerEntries" -> Map.of("entries", List.of(Map.of("xdr", ConformanceTest.obj(V.get("accountEntry")).get("xdr"))));
                case "getLatestLedger" -> Map.of("sequence", 5);
                default -> Map.of("error", "HostError: Error(Contract, #7)");
            };
            reply(exchange, 200, Json.stringify(Map.of("result", result)));
        });
        Rpc client = new Rpc(url(failing), HttpClient.newHttpClient());
        PaymentRequirements req = new PaymentRequirements("exact", "stellar-testnet", s("token"), "80000", s("payee"), null, null, null, 0);
        StellarException e = assertThrows(StellarException.class,
                () -> Payment.signPayment(client, s("passphrase"), ConformanceTest.agent(), s("wallet"), req, s("source")));
        assertEquals("OverPerTxLimit", e.contractError());

        Rpc dead = new Rpc("http://127.0.0.1:1", HttpClient.newHttpClient());
        assertThrows(OryneException.class, dead::latestLedger);
        PaymentRequirements zero = new PaymentRequirements("exact", "stellar-testnet", s("token"), "0", s("payee"), null, null, null, 0);
        assertThrows(OryneException.class,
                () -> Payment.signPayment(client, s("passphrase"), ConformanceTest.agent(), s("wallet"), zero, s("source")));
    }

    // ------------------------------------------------------------------ merchant

    HttpServer facilitator(Handler settle, AtomicInteger infoHits, List<String> settled) throws IOException {
        return start(exchange -> {
            String path = exchange.getRequestURI().getPath();
            if (path.equals("/v1/info")) {
                infoHits.incrementAndGet();
                reply(exchange, 200, Json.stringify(Map.of("network", "stellar-testnet", "token", s("token"), "tokenDecimals", 7)));
            } else if (path.equals("/v1/x402/settle")) {
                settled.add(new String(read(exchange), StandardCharsets.UTF_8));
                settle.handle(exchange);
            } else {
                reply(exchange, 404, "{}");
            }
        });
    }

    static String validHeader() {
        return Payment.encodeHeader(Map.of("x402Version", 1, "scheme", "exact", "network", "stellar-testnet", "payload", Map.of("from", "C", "authorization", "AAAA")));
    }

    @Test
    void paywallWrapsAHandler() throws Exception {
        AtomicInteger infoHits = new AtomicInteger();
        List<String> settled = new CopyOnWriteArrayList<>();
        HttpServer facilitator = facilitator(
                exchange -> reply(exchange, 200, Json.stringify(Map.of("success", true, "transaction", "txhash", "payer", s("wallet")))), infoHits, settled);
        Paywall paywall = Paywall.builder().payTo(s("payee")).facilitator(url(facilitator) + "/v1/x402").build();
        List<SettleResponse> seen = new CopyOnWriteArrayList<>();
        HttpServer shop = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        shop.createContext("/search", paywall.wrap(exchange -> {
            seen.add((SettleResponse) exchange.getAttribute(Paywall.SETTLEMENT_ATTRIBUTE));
            reply(exchange, 200, "the data");
        }, "0.05", "Search results"));
        shop.start();
        servers.add(shop);

        HttpClient client = HttpClient.newHttpClient();
        HttpResponse<String> unpaid = client.send(HttpRequest.newBuilder(URI.create(url(shop) + "/search?q=x")).build(), HttpResponse.BodyHandlers.ofString());
        assertEquals(402, unpaid.statusCode());
        Map<String, Object> challenge = Json.parseObject(unpaid.body());
        assertEquals("Payment required", challenge.get("error"));
        Map<String, Object> accepts = ConformanceTest.obj(ConformanceTest.list(challenge.get("accepts")).get(0));
        assertEquals(ConformanceTest.obj(V.get("requirements")).get("maxAmountRequired"), accepts.get("maxAmountRequired"));
        assertEquals(s("payee"), accepts.get("payTo"));
        assertEquals(s("token"), accepts.get("asset"));
        assertEquals("Search results", accepts.get("description"));
        assertEquals(url(facilitator) + "/v1/x402", accepts.get("facilitator"));
        assertEquals(url(shop) + "/search?q=x", accepts.get("resource"));

        HttpResponse<String> paid = client.send(
                HttpRequest.newBuilder(URI.create(url(shop) + "/search?q=x")).header(Payment.PAYMENT_HEADER, validHeader()).build(), HttpResponse.BodyHandlers.ofString());
        assertEquals(200, paid.statusCode());
        assertEquals("the data", paid.body());
        assertEquals("txhash", seen.get(0).transaction());
        assertTrue(paid.headers().firstValue(Payment.PAYMENT_RESPONSE_HEADER).isPresent());
        assertEquals(1, settled.size());
        assertTrue(settled.get(0).contains("\"payTo\":\"" + s("payee") + "\""));
        assertEquals(1, infoHits.get());

        HttpResponse<String> garbage = client.send(
                HttpRequest.newBuilder(URI.create(url(shop) + "/search")).header(Payment.PAYMENT_HEADER, "%%%").build(), HttpResponse.BodyHandlers.ofString());
        assertEquals(402, garbage.statusCode());
        assertEquals(1, settled.size()); // the facilitator was not bothered
    }

    @Test
    void paywallRefusals() throws IOException {
        Map<String, String> cases = new LinkedHashMap<>();
        cases.put("{\"errorReason\":\"OverBudget\"}", "OverBudget");
        cases.put("{}", "Payment was not accepted");
        cases.put("\"not an object\"", "unreadable");
        for (Map.Entry<String, String> c : cases.entrySet()) {
            AtomicInteger infoHits = new AtomicInteger();
            HttpServer f = facilitator(exchange -> reply(exchange, 200, c.getKey()), infoHits, new ArrayList<>());
            Paywall paywall = Paywall.builder().payTo(s("payee")).facilitator(url(f) + "/v1/x402/").network("stellar-testnet").asset(s("token")).build();
            Paywall.Result result = paywall.handle("0.05", "https://x.test/a", validHeader(), null);
            assertFalse(result.paid());
            assertEquals(402, result.status());
            assertTrue(((String) result.body().get("error")).contains(c.getValue()), c.getKey());
            assertEquals(0, infoHits.get()); // the network was given, so not asked for
        }
        HttpServer broken = facilitator(exchange -> reply(exchange, 500, "{}"), new AtomicInteger(), new ArrayList<>());
        Paywall.Result failed = Paywall.builder().payTo(s("payee")).facilitator(url(broken) + "/v1/x402").network("stellar-testnet").asset(s("token")).build()
                .handle("0.05", "https://x.test/a", validHeader(), null);
        assertTrue(((String) failed.body().get("error")).contains("Facilitator 500"));

        Paywall down = Paywall.builder().payTo(s("payee")).facilitator("http://127.0.0.1:1/v1/x402").network("stellar-testnet").asset(s("token")).build();
        assertTrue(((String) down.handle("0.05", "https://x.test/a", validHeader(), null).body().get("error")).contains("Facilitator unreachable"));

        // Without the network given, a facilitator that can't say makes the paywall unavailable, not open.
        Paywall blind = Paywall.builder().payTo(s("payee")).facilitator("http://127.0.0.1:1/v1/x402").build();
        assertThrows(OryneException.class, () -> blind.handle("1", "https://x.test/a", null, null));
        assertThrows(IllegalArgumentException.class, () -> Paywall.builder().build());
    }

    @Test
    void paywallPricing() {
        Paywall paywall = Paywall.builder().payTo(s("payee")).facilitator("http://x.test/v1/x402").network("stellar-testnet").asset(s("token")).decimals(6).build();
        assertEquals("1500000", paywall.requirements("1.5", "https://x.test/a", null).maxAmountRequired());
        assertThrows(IllegalArgumentException.class, () -> paywall.requirements("-1", "https://x.test/a", null));
        assertNotNull(paywall.requirements("1", "https://x.test/a", "x").facilitator());
    }
}
