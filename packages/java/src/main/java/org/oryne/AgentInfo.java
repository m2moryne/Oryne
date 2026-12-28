package org.oryne;

import java.util.Map;

/** The agent, its wallet, its limits and what it has left. */
public record AgentInfo(
        String publicKey,
        String wallet,
        String name,
        String status,
        String perTx,
        String budget,
        String remaining,
        String network,
        String rpcUrl,
        String networkPassphrase,
        String token,
        String simulationSource,
        String walletBalance) {

    static AgentInfo fromMap(Map<String, Object> m) {
        Map<String, Object> agent = Json.obj(m, "agent");
        return new AgentInfo(
                Json.str(agent, "publicKey"), Json.str(agent, "wallet"), Json.str(agent, "name"), Json.str(agent, "status"),
                Json.str(agent, "perTx"), Json.str(agent, "budget"), Json.str(agent, "remaining"), Json.str(m, "network"),
                Json.str(m, "rpcUrl"), Json.str(m, "networkPassphrase"), Json.str(m, "token"), Json.str(m, "simulationSource"),
                Json.str(m, "walletBalance"));
    }
}
