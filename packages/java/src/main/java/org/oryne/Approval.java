package org.oryne;

import java.util.Map;

/**
 * A payment the owner is asked to allow beyond the agent's mandate.
 *
 * @param id the approval's ID
 * @param status pending, approved, declined, expired or used
 */
public record Approval(String id, String status, String amount, String payee, String description) {
    static Approval fromMap(Map<String, Object> m) {
        return new Approval(Json.str(m, "id"), Json.str(m, "status"), Json.str(m, "amount"), Json.str(m, "payee"), Json.str(m, "description"));
    }
}
