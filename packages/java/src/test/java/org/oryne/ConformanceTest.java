package org.oryne;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * Checks this library against vectors made by the reference SDK (packages/fixtures/conformance.json).
 * Every Oryne SDK passes the same ones.
 */
class ConformanceTest {
    static final Map<String, Object> V = load();

    static Map<String, Object> load() {
        try {
            return Json.parseObject(Files.readString(Path.of("../fixtures/conformance.json")));
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> obj(Object o) {
        return (Map<String, Object>) o;
    }

    @SuppressWarnings("unchecked")
    static List<Object> list(Object o) {
        return (List<Object>) o;
    }

    static String s(String key) {
        return (String) V.get(key);
    }

    static Keypair agent() {
        return Keypair.fromSecret(s("agentSecret"));
    }

    @Test
    void units() {
        Map<String, Object> units = obj(V.get("units"));
        for (Object c : list(units.get("valid"))) {
            List<Object> pair = list(c);
            assertEquals(Long.parseLong((String) pair.get(1)), Units.toBaseUnits((String) pair.get(0)), (String) pair.get(0));
        }
        for (Object bad : list(units.get("invalid"))) {
            assertThrows(IllegalArgumentException.class, () -> Units.toBaseUnits((String) bad), "\"" + bad + "\" should be refused");
        }
        for (Object c : list(units.get("format"))) {
            List<Object> pair = list(c);
            assertEquals(pair.get(1), Units.fromBaseUnits(Long.parseLong((String) pair.get(0))));
        }
        for (Object c : list(units.get("decimals6"))) {
            List<Object> pair = list(c);
            assertEquals(Long.parseLong((String) pair.get(1)), Units.toBaseUnits((String) pair.get(0), 6));
        }
        assertEquals("-0.008", Units.fromBaseUnits(-80000));
        assertEquals("922337203685.4775807", Units.fromBaseUnits(Long.MAX_VALUE));
        assertThrows(IllegalArgumentException.class, () -> Units.toBaseUnits(null));
        assertThrows(IllegalArgumentException.class, () -> Units.toBaseUnits("99999999999999999999"));
    }

    @Test
    void keys() {
        Keypair k = agent();
        assertEquals(s("agentPublicKey"), k.publicKey());
        assertEquals(s("agentPublicKeyHex"), HexFormat.of().formatHex(k.rawPublicKey()));
        assertEquals(s("agentSecret"), k.secret());
        Strkey.Address wallet = Strkey.parseAddress(s("wallet"));
        assertTrue(wallet.contract());
        assertEquals(s("walletHex"), HexFormat.of().formatHex(wallet.key()));
        assertEquals(s("wallet"), wallet.toString());
        String walletText = s("wallet");
        for (String bad : new String[] {"", "G", walletText.substring(0, walletText.length() - 1) + "A", "not a key", s("agentSecret")}) {
            assertTrue(!Strkey.isAddress(bad), "\"" + bad + "\" is not an address");
        }
        assertTrue(Strkey.isAddress(s("payee")));
        assertThrows(IllegalArgumentException.class, () -> Keypair.fromSecret(s("agentPublicKey")));
        assertNotEquals(Keypair.random().secret(), Keypair.random().secret());
    }

    @Test
    void contractErrorNames() {
        for (Object c : list(V.get("contractErrors"))) {
            Map<String, Object> m = obj(c);
            assertEquals(m.get("name"), ContractErrors.name((String) m.get("message")), (String) m.get("message"));
        }
        assertEquals("Simulation failed: OverBudget", new StellarException("Simulation failed", "HostError: Error(Contract, #8)").getMessage());
    }

    @Test
    void agentSignatureScVal() {
        Map<String, Object> c = obj(V.get("agentSignatureScval"));
        byte[] xdr = Xdr.agentSignatureScVal(HexFormat.of().parseHex((String) c.get("publicKeyHex")), HexFormat.of().parseHex((String) c.get("signatureHex")));
        assertEquals(c.get("xdr"), Base64.getEncoder().encodeToString(xdr));
    }

    @Test
    void transferTransaction() {
        for (Object o : list(V.get("transferTx"))) {
            Map<String, Object> c = obj(o);
            String got = Xdr.transferTransaction(s("source"), (Long) c.get("sequence"), s("token"), s("wallet"), s("payee"), (Long) c.get("amount"), (Long) c.get("maxTime"));
            assertEquals(c.get("xdr"), got, "sequence " + c.get("sequence"));
        }
    }

    @Test
    void signAuthEntry() {
        for (Object o : list(V.get("signEntry"))) {
            Map<String, Object> c = obj(o);
            String got = Xdr.signAuthEntry((String) c.get("unsigned"), agent(), (Long) c.get("validUntil"), s("passphrase"));
            assertEquals(c.get("signed"), got, (String) c.get("name"));
            // A signed entry is not signed twice.
            assertThrows(IllegalArgumentException.class, () -> Xdr.signAuthEntry((String) c.get("signed"), agent(), (Long) c.get("validUntil"), s("passphrase")));
        }
        assertThrows(IllegalArgumentException.class, () -> Xdr.signAuthEntry("not base64!", agent(), 1, s("passphrase")));
    }

    @Test
    void accountSequence() {
        Map<String, Object> entry = obj(V.get("accountEntry"));
        assertEquals(entry.get("sequence"), Xdr.accountSequence((String) entry.get("xdr")));
        assertThrows(IllegalArgumentException.class, () -> Xdr.accountSequence("AAAA"));
        assertTrue(!Xdr.accountLedgerKey(s("source")).isEmpty());
    }

    @Test
    void apiAuthHeader() {
        Map<String, Object> c = obj(V.get("apiAuth"));
        assertEquals(c.get("header"), Agent.apiAuthHeader(agent(), (String) c.get("method"), (String) c.get("pathname"), (Long) c.get("timestamp")));
    }

    @Test
    void headers() {
        Map<String, Object> h = obj(V.get("headers"));
        assertEquals(h.get("object"), Payment.decodeHeader((String) h.get("base64")));
        assertEquals(h.get("object"), Payment.decodeHeader(Payment.encodeHeader(h.get("object"))));
        assertThrows(IllegalArgumentException.class, () -> Payment.decodeHeader("%%%"));
    }

    @Test
    void json() {
        Object parsed = Json.parse("{\"a\": [1, -2, 3.5, true, null, \"x\\n\\u00e9\\\"\"], \"b\": {}}");
        assertEquals("{\"a\":[1,-2,3.5,true,null,\"x\\né\\\"\"],\"b\":{}}", Json.stringify(parsed));
        assertEquals(9007199254740993L, Json.parse("9007199254740993"));
        for (String bad : new String[] {"", "{", "[1,]", "{\"a\" 1}", "nul", "\"open", "1 2"}) {
            assertThrows(IllegalArgumentException.class, () -> Json.parse(bad), bad);
        }
    }

    @Test
    void connectUrl() {
        Map<String, Object> c = obj(V.get("connect"));
        Map<String, Object> o = obj(c.get("options"));
        List<String> payees = list(o.get("payees")).stream().map(String::valueOf).toList();
        Connect.Connection connection = Connect.connectWithOryne(new Connect.Options(
                (String) o.get("clientId"), (String) o.get("redirectUri"), (String) o.get("perTx"), (String) o.get("budget"),
                ((Number) o.get("windowDays")).doubleValue(), payees, (Long) o.get("expiresAt"), (String) o.get("name"),
                (String) o.get("state"), (String) c.get("secret"), (String) o.get("dashboardUrl")));
        URI uri = URI.create(connection.url());
        assertEquals(c.get("origin"), uri.getScheme() + "://" + uri.getAuthority());
        assertEquals(c.get("path"), uri.getPath());
        assertEquals(obj(c.get("query")), Connect.queryOf(connection.url()));
        assertEquals(c.get("publicKey"), connection.publicKey());
        assertEquals(o.get("state"), connection.state());
        assertEquals(c.get("secret"), connection.secret());
    }

    @Test
    void connectValidation() {
        Connect.Options base = Connect.Options.of("app_1", "https://example.com/cb", "2", "50");
        Connect.Connection defaults = Connect.connectWithOryne(base);
        assertEquals(32, defaults.state().length());
        assertTrue(defaults.secret().startsWith("S"));
        assertNotEquals(defaults.secret(), Connect.connectWithOryne(base).secret());
        assertThrows(IllegalArgumentException.class, () -> Connect.connectWithOryne(Connect.Options.of("app_1", "https://x.test/cb", "0", "50")));
        assertThrows(IllegalArgumentException.class, () -> Connect.connectWithOryne(Connect.Options.of("app_1", "https://x.test/cb", "60", "50")));
        assertThrows(IllegalArgumentException.class, () -> Connect.connectWithOryne(Connect.Options.of("app_1", "https://x.test/cb", "2", "lots")));
        assertThrows(IllegalArgumentException.class, () -> Connect.connectWithOryne(Connect.Options.of("", "https://x.test/cb", "2", "50")));
        assertThrows(IllegalArgumentException.class, () -> Connect.connectWithOryne(Connect.Options.of("app_1", "", "2", "50")));
    }

    @Test
    void connectCallbacks() {
        Map<String, Object> c = obj(V.get("connect"));
        for (Object o : list(c.get("callbacks"))) {
            Map<String, Object> cb = obj(o);
            String url = (String) cb.get("url");
            String state = (String) cb.get("state");
            if (cb.get("result") != null) {
                Map<String, Object> want = obj(cb.get("result"));
                Connect.Result got = Connect.parseConnectCallback(url, state);
                assertEquals(want.get("wallet"), got.wallet());
                assertEquals(want.get("agent"), got.agent());
                assertEquals(want.get("tx"), got.tx());
            } else if ("state_mismatch".equals(cb.get("error"))) {
                assertThrows(Connect.StateMismatchException.class, () -> Connect.parseConnectCallback(url, state), url);
            } else {
                Connect.ConnectException e = assertThrows(Connect.ConnectException.class, () -> Connect.parseConnectCallback(url, state), url);
                assertEquals(cb.get("error"), e.code());
            }
        }
        String first = (String) obj(list(c.get("callbacks")).get(0)).get("url");
        assertThrows(Connect.StateMismatchException.class, () -> Connect.parseConnectCallback(first, ""));
        assertNull(Connect.parseConnectCallback((String) obj(list(c.get("callbacks")).get(1)).get("url"), "statestatestate").tx());
    }

    @Test
    void completeConnection() {
        Map<String, Object> c = obj(V.get("connect"));
        Map<String, Object> cb = obj(list(c.get("callbacks")).get(0));
        Connect.Connected connected = Connect.completeConnection((String) cb.get("url"), (String) cb.get("state"), (String) c.get("secret"), "https://api.example.test");
        assertEquals(s("wallet"), connected.wallet());
        assertEquals(s("agentPublicKey"), connected.agent().publicKey());
        assertThrows(OryneException.class, () -> Connect.completeConnection((String) cb.get("url"), (String) cb.get("state"), Keypair.random().secret(), null));
    }
}
