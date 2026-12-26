'use strict';

const SENSITIVE_KEY_RE = /(password|secret|apikey|api_key|api_secret|webhook_secret|token|authorization|cookie|photo|aadhaa?r|pan_no|pan_number|^pan$|^uid$|uidno|account_number|ekycxml|^dob$)/i;

function sanitizeMetadata(value, depth = 0) {
  if (depth > 3 || value === null || value === undefined) return value;
  if (typeof value === 'string') return value.slice(0, 240);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeMetadata(item, depth + 1));
  if (typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      clean[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : sanitizeMetadata(v, depth + 1);
    }
    return clean;
  }
  return String(value).slice(0, 120);
}

function logAudit(db, { actorUserId = null, action, entityType = null, entityId = null, ip = null, metadata = null }) {
  try {
    const safeMeta = metadata ? JSON.stringify(sanitizeMetadata(metadata)).slice(0, 1000) : null;
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, ip_address, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      actorUserId,
      String(action).slice(0, 80),
      entityType ? String(entityType).slice(0, 40) : null,
      entityId !== null && entityId !== undefined ? String(entityId).slice(0, 80) : null,
      ip ? String(ip).slice(0, 64) : null,
      safeMeta,
      new Date().toISOString()
    );
  } catch {
    // Audit failure should never crash a valid transaction path.
  }
}

module.exports = { logAudit, sanitizeMetadata };
