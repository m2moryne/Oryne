package org.oryne;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Soroban RPC (JSON-RPC over HTTP): just what paying needs. */
final class Rpc {
    private final URI url;
    private final HttpClient http;

    Rpc(String url, HttpClient http) {
        this.url = URI.create(url);
        this.http = http;
    }

    private Map<String, Object> call(String method, Map<String, Object> params) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("jsonrpc", "2.0");
        body.put("id", 1);
        body.put("method", method);
        body.put("params", params);
        HttpRequest request = HttpRequest.newBuilder(url)
                .timeout(Duration.ofSeconds(30))
                .header("content-type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(Json.stringify(body)))
                .build();
        HttpResponse<String> response;
        try {
            response = http.send(request, HttpResponse.BodyHandlers.ofString());
        } catch (IOException e) {
            throw new OryneException("Stellar RPC unreachable: " + e.getMessage(), e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new OryneException("Interrupted while calling the Stellar RPC", e);
        }
        Map<String, Object> parsed;
        try {
            parsed = Json.parseObject(response.body());
        } catch (IllegalArgumentException e) {
            throw new OryneException("Stellar RPC answered " + response.statusCode() + " with something that is not JSON");
        }
        Map<String, Object> error = Json.obj(parsed, "error");
        if (error != null) throw new OryneException("Stellar RPC: " + Json.str(error, "message"));
        Map<String, Object> result = Json.obj(parsed, "result");
        return result == null ? Map.of() : result;
    }

    long latestLedger() {
        return Json.num(call("getLatestLedger", Map.of()), "sequence", 0);
    }

    long accountSequence(String account) {
        Map<String, Object> result = call("getLedgerEntries", Map.of("keys", List.of(Xdr.accountLedgerKey(account))));
        List<Object> entries = Json.list(result, "entries");
        if (entries.isEmpty()) {
            throw new OryneException("The simulation account " + account + " does not exist on this network");
        }
        @SuppressWarnings("unchecked")
        Map<String, Object> first = (Map<String, Object>) entries.get(0);
        return Xdr.accountSequence(Json.str(first, "xdr"));
    }

    /** The authorization entries the transaction needs signed. */
    List<String> simulate(String transaction) {
        Map<String, Object> result = call("simulateTransaction", Map.of("transaction", transaction));
        String error = Json.str(result, "error");
        if (error != null && !error.isEmpty()) throw new StellarException("Simulation failed", error);
        List<String> entries = new ArrayList<>();
        for (Object r : Json.list(result, "results")) {
            @SuppressWarnings("unchecked")
            Map<String, Object> item = (Map<String, Object>) r;
            for (Object auth : Json.list(item, "auth")) entries.add(String.valueOf(auth));
        }
        return entries;
    }
}
