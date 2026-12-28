package org.oryne;

import java.net.URI;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.function.Function;

/**
 * Who the agent may pay. The wallet contract is the hard limit and refuses anything outside the
 * mandate; these checks sit in front of it and decide whether the agent should agree to a 402 at
 * all.
 */
public final class PayeeRule {
    /** A directory listing: a service's address and who it asks to be paid. */
    record Listing(String url, String payTo) {}

    private final boolean directory;
    private final List<String> addresses;

    private PayeeRule(boolean directory, List<String> addresses) {
        this.directory = directory;
        this.addresses = addresses;
    }

    /** Whoever the service names. The wallet's on-chain payee list still applies. */
    public static PayeeRule any() {
        return new PayeeRule(false, List.of());
    }

    /** Only services listed in the Oryne directory, and only at the address their listing gives for that host. */
    public static PayeeRule directory() {
        return new PayeeRule(true, List.of());
    }

    /** Only these Stellar addresses. */
    public static PayeeRule only(String... addresses) {
        return new PayeeRule(false, List.copyOf(Arrays.asList(addresses)));
    }

    private static String shorten(String address) {
        return address.length() <= 8 ? address : address.substring(0, 4) + "…" + address.substring(address.length() - 4);
    }

    /** {@code https://api.example.com:8443/x?y} becomes {@code https://api.example.com:8443}; null if it is not a web address. */
    static String originOf(String raw) {
        try {
            URI u = URI.create(raw);
            if (u.getScheme() == null || u.getHost() == null) return null;
            String host = u.getHost().contains(":") && !u.getHost().startsWith("[") ? "[" + u.getHost() + "]" : u.getHost();
            int port = u.getPort();
            boolean standard = port == -1 || (u.getScheme().equals("https") && port == 443) || (u.getScheme().equals("http") && port == 80);
            return u.getScheme() + "://" + host + (standard ? "" : ":" + port);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** Why the agent should not pay {@code payTo} for {@code target}, or null if it may. */
    String refusal(String target, String payTo, Function<String, List<Listing>> lookup) {
        if (directory) {
            String origin = originOf(target);
            if (origin == null) return "Can't tell which service " + target + " is";
            List<Listing> all;
            try {
                all = lookup.apply(origin);
            } catch (RuntimeException e) {
                return "Could not check the Oryne directory: " + e.getMessage();
            }
            String host = origin.substring(origin.indexOf("://") + 3);
            List<String> listed = new ArrayList<>();
            for (Listing listing : all) {
                if (!origin.equals(originOf(listing.url()))) continue;
                if (payTo.equals(listing.payTo())) return null;
                listed.add(shorten(listing.payTo()));
            }
            if (listed.isEmpty()) return host + " is not listed in the Oryne directory";
            return host + " asks to be paid at " + shorten(payTo) + ", but its directory listing pays " + String.join(", ", listed);
        }
        if (addresses.isEmpty() || addresses.contains(payTo)) return null;
        return "Payee " + shorten(payTo) + " is not in this agent's allowed payees";
    }
}
