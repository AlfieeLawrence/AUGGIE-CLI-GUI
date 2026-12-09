/**
 * Strict single-statement read-only SQL validator for Interactive+ local MCP.
 */

const WRITE_KEYWORDS =
  /\b(?:INSERT|UPDATE|DELETE|MERGE|ALTER|DROP|CREATE|TRUNCATE|GRANT|REVOKE|COPY|CALL|DO|SET|VACUUM|REPLACE|RENAME|COMMENT\s+ON|REFRESH\s+MATERIALIZED|LOCK|REINDEX|CLUSTER|ANALYZE)\b/i;

const READ_START = /^(?:WITH\b|SELECT\b|EXPLAIN\b|SHOW\b|TABLE\b|VALUES\b)/i;

export function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  const s = sql || '';
  while (i < s.length) {
    if (s[i] === '-' && s[i + 1] === '-') {
      while (i < s.length && s[i] !== '\n') i++;
      continue;
    }
    if (s[i] === '/' && s[i + 1] === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    // Skip string literals so comments/semicolons inside quotes don't confuse us.
    if (s[i] === "'" || s[i] === '"') {
      const q = s[i]!;
      out += q;
      i++;
      while (i < s.length) {
        out += s[i];
        if (s[i] === q && s[i + 1] === q) {
          out += s[i + 1];
          i += 2;
          continue;
        }
        if (s[i] === q) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += s[i];
    i++;
  }
  return out;
}

/**
 * True only for a single read-only statement:
 * - comments stripped
 * - no multi-statement `;` separators
 * - begins with SELECT / EXPLAIN (non-ANALYZE mutating) / SHOW / WITH…SELECT
 * - no write/DDL/admin keywords
 */
export function isReadOnlySql(sql: string): boolean {
  const stripped = stripSqlComments(sql).trim();
  if (!stripped) return false;

  // Reject multiple statements (semicolon not at end).
  const withoutTrailing = stripped.replace(/;+\s*$/, '');
  if (withoutTrailing.includes(';')) return false;

  if (!READ_START.test(withoutTrailing)) return false;

  // EXPLAIN ANALYZE can execute / mutate — require plain EXPLAIN only.
  if (/^EXPLAIN\s+ANALYZE\b/i.test(withoutTrailing)) return false;

  // Write CTE: WITH ... INSERT/UPDATE/DELETE
  if (/\bWITH\b[\s\S]*\b(?:INSERT|UPDATE|DELETE|MERGE)\b/i.test(withoutTrailing)) {
    return false;
  }

  if (WRITE_KEYWORDS.test(withoutTrailing)) return false;

  return true;
}
