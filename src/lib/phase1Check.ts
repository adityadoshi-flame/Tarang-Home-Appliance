export interface PolicyRuleRow {
  rule_id: string;
  clause: number | string;
  section: string;
  rule_name: string;
  rule_text: string;
  parameter: string;
  value: string;
  unit: string;
  applies_to_channel: string;
  order_date_from: string | null;
  order_date_to: string | null;
  effective_from: string;
  effective_to: string | null;
  status: string;
}

export interface DecisionRightRow {
  decision_key: string;
  decision_label: string;
  tier: 'AI_DECIDES' | 'AI_RECOMMENDS_PERSON_APPROVES' | 'PERSON_DECIDES';
  approver_role: string;
  handbook_clause: string | null;
  notes: string | null;
}

export interface RoutingConfigRow {
  config_id: string;
  auto_send_min_confidence: number;
  agent_hold_min_confidence: number;
  policy_date_basis: 'order_date' | 'delivery_date' | 'request_date';
  simulated_as_of: string | null;
  quality_watch_window_days: number;
  quality_watch_threshold: number;
}

export interface WorkingLogRow {
  log_id: string;
  entry_date: string;
  prompt_version: string | null;
  what_changed: string;
  why_changed: string;
  edited_by: string;
  updated_at: string;
}

export interface Phase1TableSpec {
  name: string;
  group: 'Data Pack (8)' | 'Resolution Desk (8)';
  expectedAccess: string;
}

export const PHASE1_TABLES: Phase1TableSpec[] = [
  { name: 'customers', group: 'Data Pack (8)', expectedAccess: 'Read-only (anon)' },
  { name: 'orders', group: 'Data Pack (8)', expectedAccess: 'Read-only (anon)' },
  { name: 'products', group: 'Data Pack (8)', expectedAccess: 'Read-only (anon)' },
  { name: 'product_faq', group: 'Data Pack (8)', expectedAccess: 'Read-only (anon)' },
  { name: 'service_visits', group: 'Data Pack (8)', expectedAccess: 'Read-only (anon)' },
  { name: 'policy_rules', group: 'Data Pack (8)', expectedAccess: 'Read-only (anon)' },
  { name: 'inbound_emails', group: 'Data Pack (8)', expectedAccess: 'Read + update status' },
  { name: 'test_emails', group: 'Data Pack (8)', expectedAccess: 'Eval screen header only' },
  { name: 'tickets', group: 'Resolution Desk (8)', expectedAccess: 'Read, insert, update' },
  { name: 'case_history', group: 'Resolution Desk (8)', expectedAccess: 'Append-only (select + insert)' },
  { name: 'decision_rights', group: 'Resolution Desk (8)', expectedAccess: 'Read-only (anon)' },
  { name: 'routing_config', group: 'Resolution Desk (8)', expectedAccess: 'Read + update' },
  { name: 'pattern_alerts', group: 'Resolution Desk (8)', expectedAccess: 'Read, insert, update' },
  { name: 'test_runs', group: 'Resolution Desk (8)', expectedAccess: 'Read, insert, update' },
  { name: 'test_results', group: 'Resolution Desk (8)', expectedAccess: 'Read, insert, update' },
  { name: 'working_log', group: 'Resolution Desk (8)', expectedAccess: 'Read, insert, update' },
];

export interface PublicKeyValidation {
  valid: boolean;
  keyType: 'anon_jwt' | 'publishable' | 'forbidden_secret' | 'invalid';
  reason?: string;
}

function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  if (typeof atob === 'function') {
    return atob(padded);
  }
  return Buffer.from(padded, 'base64').toString('utf-8');
}

export function validatePublicSupabaseKey(key: string | undefined | null): PublicKeyValidation {
  const trimmed = (key ?? '').trim();
  if (!trimmed) {
    return { valid: false, keyType: 'invalid', reason: 'Supabase public key is missing.' };
  }

  if (trimmed.startsWith('sb_secret_')) {
    return {
      valid: false,
      keyType: 'forbidden_secret',
      reason: 'Secret/service key detected. Remove it and use ONLY the public anon/publishable key.',
    };
  }

  if (trimmed.startsWith('sb_publishable_')) {
    return { valid: true, keyType: 'publishable' };
  }

  const parts = trimmed.split('.');
  if (parts.length === 3) {
    try {
      const payloadJson = decodeBase64Url(parts[1]);
      const payload = JSON.parse(payloadJson) as { role?: string };
      if (payload.role === 'service_role') {
        return {
          valid: false,
          keyType: 'forbidden_secret',
          reason: 'service_role JWT detected. Remove it and use ONLY the public anon key.',
        };
      }
      if (payload.role === 'anon') {
        return { valid: true, keyType: 'anon_jwt' };
      }
      return {
        valid: false,
        keyType: 'invalid',
        reason: `Unexpected JWT role "${payload.role ?? 'unknown'}". Expected "anon".`,
      };
    } catch {
      return { valid: false, keyType: 'invalid', reason: 'Malformed JWT key.' };
    }
  }

  return {
    valid: false,
    keyType: 'invalid',
    reason: 'Unrecognized key format. Expected a Supabase anon JWT or sb_publishable_ key.',
  };
}

export function validateSupabaseUrl(url: string | undefined | null): boolean {
  const trimmed = (url ?? '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function formatClause(clause: number | string | null | undefined): string {
  if (clause === null || clause === undefined || clause === '') return '—';
  const str = String(clause).trim();
  return str;
}

export interface TableAuditRow {
  name: string;
  group: 'Data Pack (8)' | 'Resolution Desk (8)';
  expectedAccess: string;
  status: 'ok' | 'guarded' | 'error';
  rowCount: number | null;
  detail: string;
}

export function classifyTestEmailsAudit(params: {
  stdError: string | null;
  stdCount: number | null;
  evalError: string | null;
  evalCount: number | null;
}): Pick<TableAuditRow, 'status' | 'rowCount' | 'detail'> {
  if (params.evalError) {
    return {
      status: 'error',
      rowCount: null,
      detail: params.evalError,
    };
  }

  const evalRows = params.evalCount ?? 0;
  const stdBlocked = Boolean(params.stdError) || (params.stdCount ?? 0) === 0;

  if (stdBlocked) {
    return {
      status: 'guarded',
      rowCount: evalRows,
      detail: `RLS guarded: standard anon sees 0 rows; Eval screen sees ${evalRows} rows`,
    };
  }

  return {
    status: 'ok',
    rowCount: evalRows,
    detail: `Accessible (${evalRows} rows). Drop any pre-existing permissive SELECT policy on test_emails to enforce Eval-only guard.`,
  };
}

