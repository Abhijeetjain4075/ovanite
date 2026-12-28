/**
 * Safe, bounded operational error summaries.
 * Never return exception messages, stack traces, SQL, URLs, credentials,
 * response bodies or request values. Names and codes are explicitly allowlisted.
 */
export type DatabaseErrorCategory =
  | "authentication" | "connection" | "constraint" | "timeout" | "unavailable" | "unknown";
export type DatabaseErrorDescription = { name: string; code: string | null; category: DatabaseErrorCategory };

const SAFE_NAMES = new Set(["Error","TypeError","RangeError","SyntaxError","ReferenceError","URIError","AxiosError","DatabaseError"]);
const SAFE_CODES = new Set([
  "ER_ACCESS_DENIED_ERROR","ER_ACCESS_DENIED_NO_PASSWORD_ERROR","ER_DBACCESS_DENIED_ERROR",
  "ER_DUP_ENTRY","ER_NO_REFERENCED_ROW_2","ER_ROW_IS_REFERENCED_2","ER_BAD_NULL_ERROR",
  "ER_DATA_TOO_LONG",
  "ER_CON_COUNT_ERROR","ER_TOO_MANY_USER_CONNECTIONS","ER_LOCK_DEADLOCK","ER_LOCK_WAIT_TIMEOUT",
  "ER_NO_SUCH_TABLE","ER_BAD_FIELD_ERROR","ER_PARSE_ERROR","ETIMEDOUT","PROTOCOL_SEQUENCE_TIMEOUT",
  "ECONNREFUSED","ECONNRESET","EHOSTUNREACH","ENOTFOUND","EAI_AGAIN","PROTOCOL_CONNECTION_LOST",
]);

const ERRNO_TO_CODE: Record<number, string> = {
  1040: "ER_CON_COUNT_ERROR",
  1044: "ER_DBACCESS_DENIED_ERROR",
  1045: "ER_ACCESS_DENIED_ERROR",
  1048: "ER_BAD_NULL_ERROR",
  1054: "ER_BAD_FIELD_ERROR",
  1062: "ER_DUP_ENTRY",
  1064: "ER_PARSE_ERROR",
  1146: "ER_NO_SUCH_TABLE",
  1203: "ER_TOO_MANY_USER_CONNECTIONS",
  1205: "ER_LOCK_WAIT_TIMEOUT",
  1213: "ER_LOCK_DEADLOCK",
  1406: "ER_DATA_TOO_LONG",
  1451: "ER_ROW_IS_REFERENCED_2",
  1452: "ER_NO_REFERENCED_ROW_2",
};

const MAX_CAUSE_DEPTH = 5;

function readProperty(source: unknown, key: string): unknown {
  if (typeof source !== "object" || source === null) return undefined;
  try {
    return (source as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function readString(source: unknown, key: string): string | null {
  const value = readProperty(source, key);
  return typeof value === "string" ? value : null;
}

function readErrno(source: unknown): number | null {
  const value = readProperty(source, "errno");
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^\d{1,5}$/.test(value)) return Number(value);
  return null;
}

/**
 * Walk an error and its bounded `cause` chain (e.g. DrizzleQueryError wrapping
 * a mysql2 driver error) without exposing messages, SQL, or bound parameters.
 */
export function unwrapDatabaseError(error: unknown): {
  code: string | null;
  errno: number | null;
  name: string | null;
} {
  const seen = new Set<object>();
  let current: unknown = error;
  let code: string | null = null;
  let errno: number | null = null;
  let name: string | null = null;

  for (let depth = 0; depth <= MAX_CAUSE_DEPTH && typeof current === "object" && current !== null; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);

    if (name === null) {
      const candidateName = readString(current, "name");
      if (candidateName && SAFE_NAMES.has(candidateName)) name = candidateName;
    }

    const candidateErrno = readErrno(current);
    const candidateCode = readString(current, "code")?.toUpperCase() ?? null;
    const mappedCode = candidateCode && SAFE_CODES.has(candidateCode)
      ? candidateCode
      : candidateErrno !== null && Object.hasOwn(ERRNO_TO_CODE, candidateErrno)
        ? ERRNO_TO_CODE[candidateErrno]
        : null;

    if (errno === null && candidateErrno !== null) errno = candidateErrno;
    if (code === null && mappedCode !== null) code = mappedCode;
    if (code !== null && errno !== null) break;

    current = readProperty(current, "cause");
  }

  return { code, errno, name };
}

export function describeDatabaseError(error: unknown): DatabaseErrorDescription {
  const unwrapped = unwrapDatabaseError(error);
  const code = unwrapped.code;
  const name = unwrapped.name ?? "Error";

  let category: DatabaseErrorCategory = "unknown";
  if (code === "ER_ACCESS_DENIED_ERROR" || code === "ER_ACCESS_DENIED_NO_PASSWORD_ERROR" || code === "ER_DBACCESS_DENIED_ERROR") category = "authentication";
  else if (code === "ER_DUP_ENTRY" || code === "ER_NO_REFERENCED_ROW_2" || code === "ER_ROW_IS_REFERENCED_2" || code === "ER_BAD_NULL_ERROR" || code === "ER_DATA_TOO_LONG") category = "constraint";
  else if (code === "ETIMEDOUT" || code === "PROTOCOL_SEQUENCE_TIMEOUT" || code === "ER_LOCK_WAIT_TIMEOUT") category = "timeout";
  else if (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "EHOSTUNREACH" || code === "PROTOCOL_CONNECTION_LOST" || code === "ENOTFOUND" || code === "EAI_AGAIN") category = "connection";
  else if (code === "ER_CON_COUNT_ERROR" || code === "ER_TOO_MANY_USER_CONNECTIONS") category = "unavailable";
  return { name, code, category };
}

function safeOperationName(operation: string): string {
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(operation) ? operation : "operation";
}

export function describeDatabaseOperation(operation: string, error: unknown): string {
  const d = describeDatabaseError(error);
  return `[Database] ${safeOperationName(operation)} failed (name=${d.name}, code=${d.code ?? "none"}, category=${d.category})`;
}

export function describeOperationalFailure(operation: string, error: unknown): string {
  const d = describeDatabaseError(error);
  return `[Operation] ${safeOperationName(operation)} failed (name=${d.name}, code=${d.code ?? "none"}, category=${d.category})`;
}
