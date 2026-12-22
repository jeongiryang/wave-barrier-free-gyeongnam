import { readFileSync } from "node:fs";
import { PRODUCTION_DATABASE_TARGET } from "../lib/deployment/database-preflight.js";

// Authentication is checked during the same read-only request. Only emit known
// failure categories here. The raw payload can contain private provider details.
const failureCodes = new Set([
  "database-target-mismatch", "database-schema-or-readonly-mismatch",
  "database-counts-invalid", "database-preflight-unavailable", "native-auth-preflight-failed",
]);
let reason = "invalid-response";
try {
  const report = JSON.parse(readFileSync(0, "utf8"));
  if (report.ok === false && failureCodes.has(report.reason)) reason = report.reason;
  else if (report.error && Array.isArray(report.fields)) reason = "production-environment";
  const counts = [report.totalPosts, report.activePosts, report.affected008];
  if (report.ok !== true || report.mode !== "inspect" || report.readOnly !== true
    || Object.entries(PRODUCTION_DATABASE_TARGET).some(([key, value]) => report.target?.[key] !== value)
    || counts.some((value) => !Number.isSafeInteger(value) || value < 0)
    || counts[2] > counts[1] || counts[1] > counts[0]
    || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(report.checkedAt)) throw new Error();
  // Construct a whitelist, rather than printing the raw server/CLI response.
  console.log(JSON.stringify({
    ok: true, mode: "inspect", readOnly: true, target: PRODUCTION_DATABASE_TARGET,
    totalPosts: counts[0], activePosts: counts[1], affected008: counts[2], checkedAt: report.checkedAt,
  }));
} catch {
  console.error(`Production DB read-only preflight failed (${reason}); no migration or promotion is authorised.`);
  process.exitCode = 1;
}
