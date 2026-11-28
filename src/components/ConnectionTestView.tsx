import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, Search, ShieldCheck, Save, ArrowRightLeft } from 'lucide-react';
import {
  formatClause,
  type DecisionRightRow,
  type PolicyRuleRow,
  type RoutingConfigRow,
  type TableAuditRow,
} from '../lib/phase1Check';
import { getSupabaseClient } from '../lib/supabaseClient';
import {
  parseDateSafe,
  selectActivePolicyRules,
  getPolicyNumber,
  type OrderRecord,
} from '../lib/policyEngine';

export interface Phase1VerificationResult {
  configured: boolean;
  configError?: string;
  keyType?: string;
  supabaseUrl?: string;
  checkedAt?: string;
  policyRules: PolicyRuleRow[];
  decisionRights: DecisionRightRow[];
  routingConfig: RoutingConfigRow | null;
  tableAudit: TableAuditRow[];
  testEmailsStandardCount: number | null;
  testEmailsEvalCount: number | null;
  caseHistoryDeleteBlocked: boolean | null;
  error?: string;
}

interface ConnectionTestViewProps {
  result: Phase1VerificationResult | null;
  isLoading: boolean;
  onRetest: () => void;
}

type SubTab = 'policy_rules' | 'table_audit' | 'decision_rights' | 'routing_config';
type AuditFilter = 'verified' | 'all';

export function ConnectionTestView({ result, isLoading, onRetest }: ConnectionTestViewProps) {
  const [subTab, setSubTab] = useState<SubTab>('policy_rules');
  const [auditFilter, setAuditFilter] = useState<AuditFilter>('verified');
  const [searchQuery, setSearchQuery] = useState('');

  // Phase 4: Editable routing_config & Policy Revision Before/After live checker
  const [dateBasis, setDateBasis] = useState<RoutingConfigRow['policy_date_basis']>('delivery_date');
  const [autoSendConf, setAutoSendConf] = useState('0.85');
  const [agentHoldConf, setAgentHoldConf] = useState('0.6');
  const [qwDays, setQwDays] = useState('14');
  const [qwThreshold, setQwThreshold] = useState('3');
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMsg, setConfigMsg] = useState<string | null>(null);

  const [sampleOrders, setSampleOrders] = useState<OrderRecord[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [beforeTestDate, setBeforeTestDate] = useState('2026-10-15');
  const [afterTestDate, setAfterTestDate] = useState('2026-11-20');
  const [testChannel, setTestChannel] = useState('Website');

  useEffect(() => {
    if (result?.routingConfig) {
      setDateBasis(result.routingConfig.policy_date_basis);
      setAutoSendConf(String(result.routingConfig.auto_send_min_confidence));
      setAgentHoldConf(String(result.routingConfig.agent_hold_min_confidence));
      setQwDays(String(result.routingConfig.quality_watch_window_days));
      setQwThreshold(String(result.routingConfig.quality_watch_threshold));
    }
  }, [result?.routingConfig]);

  useEffect(() => {
    if (subTab !== 'routing_config' || !result?.configured) return;
    let cancelled = false;
    (async () => {
      try {
        const sb = await getSupabaseClient();
        const { data } = await sb
          .from('orders')
          .select('*')
          .order('order_date', { ascending: false })
          .limit(30);
        if (!cancelled && data) {
          const rows = data as OrderRecord[];
          setSampleOrders(rows);
          if (rows.length > 0 && !selectedOrderId) {
            setSelectedOrderId(rows[0].order_id);
          }
        }
      } catch {
        // Non-blocking
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [subTab, result?.configured, selectedOrderId]);

  async function handleSaveRoutingConfig() {
    setSavingConfig(true);
    setConfigMsg(null);
    try {
      const sb = await getSupabaseClient();
      const autoVal = Number(autoSendConf);
      const holdVal = Number(agentHoldConf);
      const daysVal = Number(qwDays);
      const threshVal = Number(qwThreshold);
      if (
        !Number.isFinite(autoVal) ||
        !Number.isFinite(holdVal) ||
        !Number.isFinite(daysVal) ||
        !Number.isFinite(threshVal)
      ) {
        throw new Error('All numeric config fields must be valid numbers.');
      }
      const { error: updErr } = await sb
        .from('routing_config')
        .update({
          policy_date_basis: dateBasis,
          auto_send_min_confidence: autoVal,
          agent_hold_min_confidence: holdVal,
          quality_watch_window_days: Math.round(daysVal),
          quality_watch_threshold: Math.round(threshVal),
        })
        .eq('config_id', 'default');
      if (updErr) throw new Error(updErr.message);
      setConfigMsg('Saved routing_config to Supabase.');
      onRetest();
    } catch (err) {
      setConfigMsg(err instanceof Error ? err.message : 'Failed to save routing_config.');
    } finally {
      setSavingConfig(false);
    }
  }

  const revisionComparison = useMemo(() => {
    const allRules = result?.policyRules ?? [];
    const selectedOrder = sampleOrders.find((o) => o.order_id === selectedOrderId) ?? null;
    const channel = selectedOrder?.channel || testChannel;

    const beforeDate = parseDateSafe(beforeTestDate) ?? new Date();
    const afterDate = parseDateSafe(afterTestDate) ?? new Date();

    const orderDateForBasis = selectedOrder ? parseDateSafe(selectedOrder.order_date) : null;
    const deliveryDateForBasis = selectedOrder ? parseDateSafe(selectedOrder.delivery_date) : null;

    const resolveBasisForOrder = (fallbackDate: Date) => {
      if (!selectedOrder) return fallbackDate;
      if (dateBasis === 'order_date' && orderDateForBasis) return orderDateForBasis;
      if (dateBasis === 'delivery_date' && deliveryDateForBasis) return deliveryDateForBasis;
      return fallbackDate;
    };

    const beforeRules = selectActivePolicyRules(allRules, beforeDate, channel, beforeDate);
    const afterRules = selectActivePolicyRules(allRules, afterDate, channel, afterDate);
    const orderRules = selectedOrder
      ? selectActivePolicyRules(
          allRules,
          resolveBasisForOrder(afterDate),
          selectedOrder.channel,
          orderDateForBasis
        )
      : [];

    const returnRuleRows = allRules.filter(
      (r) =>
        r.parameter === 'return_window_days' ||
        String(r.clause).startsWith('3.')
    );

    return {
      beforeReturn: getPolicyNumber(beforeRules, 'return_window_days', '3.1'),
      afterReturn: getPolicyNumber(afterRules, 'return_window_days', '3.1'),
      orderReturn: selectedOrder
        ? getPolicyNumber(orderRules, 'return_window_days', '3.1')
        : null,
      selectedOrder,
      returnRuleRows,
    };
  }, [result?.policyRules, sampleOrders, selectedOrderId, testChannel, beforeTestDate, afterTestDate, dateBasis]);

  const filteredRules = useMemo(() => {
    const rows = result?.policyRules ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.rule_id.toLowerCase().includes(q) ||
        String(r.clause).toLowerCase().includes(q) ||
        r.rule_name.toLowerCase().includes(q) ||
        r.parameter.toLowerCase().includes(q) ||
        r.section.toLowerCase().includes(q)
    );
  }, [result?.policyRules, searchQuery]);

  const auditSummary = useMemo(() => {
    const rows = result?.tableAudit ?? [];
    const passed = rows.filter((r) => r.status === 'ok' || r.status === 'guarded').length;
    const failed = rows.filter((r) => r.status === 'error').length;
    return { total: rows.length, passed, failed };
  }, [result?.tableAudit]);

  const visibleAuditRows = useMemo(() => {
    const rows = result?.tableAudit ?? [];
    if (auditFilter === 'verified') {
      return rows.filter((r) => r.status === 'ok' || r.status === 'guarded');
    }
    return rows;
  }, [result?.tableAudit, auditFilter]);

  if (isLoading && !result) {
    return (
      <div className="space-y-6">
        <div className="bg-white border border-slate-200 rounded-lg p-6">
          <div className="h-5 w-64 bg-slate-100 rounded animate-pulse" />
          <div className="mt-3 h-4 w-96 bg-slate-100 rounded animate-pulse" />
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-9 bg-slate-100 rounded animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (result && !result.configured) {
    return (
      <div className="max-w-3xl space-y-6">
        <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h1 className="text-lg font-semibold text-slate-900">
                Supabase public environment variables needed
              </h1>
              <p className="mt-1 text-sm text-slate-600 leading-relaxed">
                {result.configError ||
                  'Add your Supabase Project URL and public anon/publishable key in AI Studio Settings → Secrets to run the live Phase 1 connection test.'}
              </p>
            </div>
          </div>

          <div className="border-t border-slate-200 pt-4 text-sm text-slate-700 space-y-2">
            <p className="font-medium text-slate-900">Add these two Secrets in Google AI Studio:</p>
            <ul className="space-y-1.5 font-mono text-xs bg-slate-50 border border-slate-200 rounded-md p-4">
              <li>VITE_SUPABASE_URL = https://your-project-ref.supabase.co</li>
              <li>VITE_SUPABASE_ANON_KEY = your public anon / sb_publishable_ key</li>
            </ul>
            <p className="text-xs text-slate-500">
              Never add your Supabase service_role or secret key anywhere in AI Studio.
            </p>
          </div>

          <div className="pt-2">
            <button
              type="button"
              onClick={onRetest}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
            >
              Retry Connection Check
            </button>
          </div>
        </section>
      </div>
    );
  }

  const allTablesHealthy = auditSummary.total === 16 && auditSummary.failed === 0;

  return (
    <div className="space-y-6">
      {/* Phase 1 Status Summary Strip */}
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span>Phase 1 Database Audit</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{result?.keyType ?? 'anon'}</span>
              {result?.checkedAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{new Date(result.checkedAt).toLocaleTimeString()}</span>
                </>
              )}
            </div>
            <h1 className="mt-1.5 text-xl font-semibold text-slate-900">
              {allTablesHealthy
                ? 'Supabase Connected & Phase 1 Schema Verified'
                : 'Supabase Connected — Review Audit Details'}
            </h1>
            {result?.error && (
              <p className="mt-2 text-sm text-red-700">{result.error}</p>
            )}
          </div>

          <div className="flex items-center gap-2 text-sm font-medium">
            {allTablesHealthy ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-700">
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                <span>All 16 tables verified</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-amber-700">
                <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                <span>
                  {auditSummary.passed}/{auditSummary.total} tables ready
                </span>
              </span>
            )}
          </div>
        </div>

        <div className="mt-6 grid grid-cols-2 lg:grid-cols-4 gap-6 pt-5 border-t border-slate-200">
          <div>
            <div className="text-xs text-slate-500">Policy Rules Loaded</div>
            <div className="mt-1 text-2xl font-semibold font-mono text-slate-900">
              {result?.policyRules.length ?? 0}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Decision Rights Seeded</div>
            <div className="mt-1 text-2xl font-semibold font-mono text-slate-900">
              {result?.decisionRights.length ?? 0}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">test_emails Status</div>
            {result?.testEmailsStandardCount === 0 && result?.testEmailsEvalCount !== null ? (
              <div className="mt-1 text-sm font-medium text-emerald-700 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="font-mono">
                  RLS Guarded ({result.testEmailsEvalCount} eval)
                </span>
              </div>
            ) : result?.testEmailsEvalCount !== null && result?.testEmailsEvalCount !== undefined ? (
              <div className="mt-1 text-sm font-medium text-emerald-700 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="font-mono">
                  Verified ({result.testEmailsEvalCount} rows · open)
                </span>
              </div>
            ) : (
              <div className="mt-1 text-sm font-medium text-amber-700 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Unavailable</span>
              </div>
            )}
          </div>
          <div>
            <div className="text-xs text-slate-500">case_history Append-Only</div>
            <div className="mt-1 text-sm font-medium text-slate-900">
              {result?.caseHistoryDeleteBlocked === true
                ? 'Confirmed (DELETE blocked)'
                : result?.caseHistoryDeleteBlocked === false
                ? 'Warning: DELETE allowed'
                : 'Pending Phase 1 SQL'}
            </div>
          </div>
        </div>
      </section>

      {/* Segmented Navigation & Search */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div
          role="tablist"
          aria-label="Phase 1 inspection views"
          className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'policy_rules'}
            onClick={() => setSubTab('policy_rules')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'policy_rules'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Policy Rules ({result?.policyRules.length ?? 0})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'table_audit'}
            onClick={() => setSubTab('table_audit')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'table_audit'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            16-Table & RLS Audit ({auditSummary.passed}/{auditSummary.total})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'decision_rights'}
            onClick={() => setSubTab('decision_rights')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'decision_rights'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Decision Rights ({result?.decisionRights.length ?? 0})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'routing_config'}
            onClick={() => setSubTab('routing_config')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              subTab === 'routing_config'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Routing Config
          </button>
        </div>

        {subTab === 'policy_rules' && (
          <div className="relative w-full sm:w-72">
            <Search
              className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Filter policy rules"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search clause, parameter, rule..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900/15"
            />
          </div>
        )}

        {subTab === 'table_audit' && (
          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => setAuditFilter('verified')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                auditFilter === 'verified'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Verified Only ({auditSummary.passed})
            </button>
            <button
              type="button"
              onClick={() => setAuditFilter('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                auditFilter === 'all'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All Tables ({auditSummary.total})
            </button>
          </div>
        )}
      </div>

      {/* Tab Content */}
      {subTab === 'policy_rules' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse table-fixed">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="py-3 px-3 w-16 whitespace-nowrap">Rule</th>
                  <th className="py-3 px-3 w-16 whitespace-nowrap">Clause</th>
                  <th className="py-3 px-3 w-56">Rule Name</th>
                  <th className="py-3 px-3 w-44">Parameter</th>
                  <th className="py-3 px-3 w-44 text-right whitespace-nowrap">Value</th>
                  <th className="py-3 px-3 w-28 whitespace-nowrap">Channel</th>
                  <th className="py-3 px-3 w-40 whitespace-nowrap">Effective</th>
                  <th className="py-3 px-3 w-20 whitespace-nowrap">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filteredRules.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 px-4 text-center text-slate-500">
                      {result?.policyRules.length === 0
                        ? 'No rows returned from policy_rules. Check your RLS SELECT policy or CSV import.'
                        : 'No policy rules match your search.'}
                    </td>
                  </tr>
                ) : (
                  filteredRules.map((rule) => (
                    <tr key={rule.rule_id} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                        {rule.rule_id}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-900 whitespace-nowrap">
                        {formatClause(rule.clause)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-900">
                        <div className="font-medium truncate" title={rule.rule_name}>
                          {rule.rule_name}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate" title={rule.rule_text}>
                          {rule.rule_text}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-700 truncate" title={rule.parameter || ''}>
                        {rule.parameter && rule.parameter !== 'null' ? rule.parameter : '—'}
                      </td>
                      <td
                        className="py-2.5 px-3 font-mono text-right text-slate-900 truncate"
                        title={
                          rule.value && rule.value !== 'null'
                            ? `${rule.value}${rule.unit && rule.unit !== 'null' ? ' ' + rule.unit : ''}`
                            : '—'
                        }
                      >
                        {rule.value && rule.value !== 'null'
                          ? `${rule.value}${rule.unit && rule.unit !== 'null' ? ' ' + rule.unit : ''}`
                          : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 truncate" title={rule.applies_to_channel || 'All'}>
                        {rule.applies_to_channel || 'All'}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                        {rule.effective_from} → {rule.effective_to || 'open'}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={
                            rule.status?.toLowerCase() === 'active'
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-500'
                          }
                        >
                          {rule.status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {subTab === 'table_audit' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="py-3 px-4">Table</th>
                  <th className="py-3 px-4">Group</th>
                  <th className="py-3 px-4">Expected Access (anon)</th>
                  <th className="py-3 px-4 text-right">Row Count</th>
                  <th className="py-3 px-4">Check Status</th>
                  <th className="py-3 px-4">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {visibleAuditRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 px-4 text-center text-slate-500">
                      No verified tables found yet.
                    </td>
                  </tr>
                ) : (
                  visibleAuditRows.map((row) => (
                    <tr key={row.name} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-4 font-mono font-medium text-slate-900">{row.name}</td>
                      <td className="py-2.5 px-4 text-slate-600">{row.group}</td>
                      <td className="py-2.5 px-4 text-slate-600">{row.expectedAccess}</td>
                      <td className="py-2.5 px-4 font-mono text-right text-slate-900">
                        {row.rowCount === null ? '—' : row.rowCount}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        {row.status === 'ok' && (
                          <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Verified</span>
                          </span>
                        )}
                        {row.status === 'guarded' && (
                          <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>RLS Guarded</span>
                          </span>
                        )}
                        {row.status === 'error' && (
                          <span className="inline-flex items-center gap-1.5 text-red-700 font-medium">
                            <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Failed</span>
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">{row.detail}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {subTab === 'decision_rights' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="py-3 px-4">Decision Key</th>
                  <th className="py-3 px-4">Decision</th>
                  <th className="py-3 px-4 whitespace-nowrap">Tier</th>
                  <th className="py-3 px-4 whitespace-nowrap">Approver Role</th>
                  <th className="py-3 px-4 whitespace-nowrap">Clause</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {(result?.decisionRights ?? []).map((dr) => (
                  <tr key={dr.decision_key} className="hover:bg-slate-50/80">
                    <td className="py-2.5 px-4 font-mono text-slate-700 whitespace-nowrap">
                      {dr.decision_key}
                    </td>
                    <td className="py-2.5 px-4 text-slate-900">
                      <div className="font-medium">{dr.decision_label}</div>
                      {dr.notes && <div className="text-[11px] text-slate-500">{dr.notes}</div>}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-slate-800 whitespace-nowrap">
                      {dr.tier}
                    </td>
                    <td className="py-2.5 px-4 text-slate-900 whitespace-nowrap">{dr.approver_role}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                      {dr.handbook_clause || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {subTab === 'routing_config' && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Runtime Routing &amp; Policy Date Basis Config
                </h2>
                <p className="mt-1 text-xs text-slate-500">
                  Stored in Supabase <span className="font-mono">routing_config</span>. Switching{' '}
                  <span className="font-mono">policy_date_basis</span> controls whether policy
                  effective dates are checked against order date, delivery date, or email date.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleSaveRoutingConfig()}
                disabled={savingConfig || !result?.routingConfig}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{savingConfig ? 'Saving...' : 'Save Config'}</span>
              </button>
            </div>

            {result?.routingConfig ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 pt-4 border-t border-slate-200 text-xs">
                <div>
                  <label htmlFor="rc-date-basis" className="block text-slate-500 mb-1">
                    Policy date basis (Stage 3b)
                  </label>
                  <select
                    id="rc-date-basis"
                    value={dateBasis}
                    onChange={(e) =>
                      setDateBasis(e.target.value as RoutingConfigRow['policy_date_basis'])
                    }
                    className="w-full px-3 py-2 font-mono text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                  >
                    <option value="order_date">order_date (date of purchase)</option>
                    <option value="delivery_date">delivery_date (date delivered)</option>
                    <option value="request_date">request_date (email received date)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="rc-autosend" className="block text-slate-500 mb-1">
                    Auto-send min confidence
                  </label>
                  <input
                    id="rc-autosend"
                    type="number"
                    step="0.01"
                    min="0"
                    max="1"
                    value={autoSendConf}
                    onChange={(e) => setAutoSendConf(e.target.value)}
                    className="w-full px-3 py-2 font-mono text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="rc-agenthold" className="block text-slate-500 mb-1">
                    Agent-hold min confidence
                  </label>
                  <input
                    id="rc-agenthold"
                    type="number"
                    step="0.01"
                    min="0"
                    max="1"
                    value={agentHoldConf}
                    onChange={(e) => setAgentHoldConf(e.target.value)}
                    className="w-full px-3 py-2 font-mono text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="rc-qw-days" className="block text-slate-500 mb-1">
                    Quality Watch window (days)
                  </label>
                  <input
                    id="rc-qw-days"
                    type="number"
                    min="1"
                    value={qwDays}
                    onChange={(e) => setQwDays(e.target.value)}
                    className="w-full px-3 py-2 font-mono text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="rc-qw-thresh" className="block text-slate-500 mb-1">
                    Quality Watch threshold (complaints)
                  </label>
                  <input
                    id="rc-qw-thresh"
                    type="number"
                    min="2"
                    value={qwThreshold}
                    onChange={(e) => setQwThreshold(e.target.value)}
                    className="w-full px-3 py-2 font-mono text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
                <div>
                  <div className="text-slate-500 mb-1">Simulated &ldquo;as-of&rdquo; clock</div>
                  <div className="px-3 py-2 font-mono text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-700">
                    {result.routingConfig.simulated_as_of || 'Live / Latest ticket clock'}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-500">No routing_config row found.</p>
            )}

            {configMsg && (
              <p className="text-xs font-medium text-emerald-700">{configMsg}</p>
            )}
          </section>

          {/* Stage 3b: Before vs After Returns Policy Revision Tester */}
          <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <ArrowRightLeft className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Stage 3b Policy Revision Verification</span>
                </div>
                <h2 className="mt-1 text-base font-semibold text-slate-900">
                  Live Before vs. After Returns Rule Check
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Tests which <span className="font-mono">return_window_days</span> row in{' '}
                  <span className="font-mono">policy_rules</span> applies before vs. after a
                  policy revision effective date, with zero hardcoded rules.
                </p>
              </div>
              <button
                type="button"
                onClick={onRetest}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                Reload policy_rules
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 pt-3 border-t border-slate-200 text-xs">
              <div>
                <label htmlFor="rev-before-date" className="block text-slate-500 mb-1">
                  Earlier Date (Before revision)
                </label>
                <input
                  id="rev-before-date"
                  type="date"
                  value={beforeTestDate}
                  onChange={(e) => setBeforeTestDate(e.target.value)}
                  className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-lg text-slate-900"
                />
              </div>
              <div>
                <label htmlFor="rev-after-date" className="block text-slate-500 mb-1">
                  Later Date (After revision)
                </label>
                <input
                  id="rev-after-date"
                  type="date"
                  value={afterTestDate}
                  onChange={(e) => setAfterTestDate(e.target.value)}
                  className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-lg text-slate-900"
                />
              </div>
              <div>
                <label htmlFor="rev-channel" className="block text-slate-500 mb-1">
                  Channel
                </label>
                <select
                  id="rev-channel"
                  value={testChannel}
                  onChange={(e) => setTestChannel(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-slate-900"
                >
                  <option value="Website">Website</option>
                  <option value="Amazon">Amazon</option>
                  <option value="Flipkart">Flipkart</option>
                </select>
              </div>
              <div>
                <label htmlFor="rev-order" className="block text-slate-500 mb-1">
                  Test against live Order
                </label>
                <select
                  id="rev-order"
                  value={selectedOrderId}
                  onChange={(e) => setSelectedOrderId(e.target.value)}
                  className="w-full px-3 py-2 font-mono bg-white border border-slate-200 rounded-lg text-slate-900"
                >
                  <option value="">None selected</option>
                  {sampleOrders.map((o) => (
                    <option key={o.order_id} value={o.order_id}>
                      {o.order_id} ({o.channel} · {o.order_date})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              <div className="border border-slate-200 rounded-lg p-4">
                <div className="text-xs text-slate-500">
                  On {beforeTestDate} ({testChannel})
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-slate-900">
                  {revisionComparison.beforeReturn.rule
                    ? `${revisionComparison.beforeReturn.value ?? '—'} ${revisionComparison.beforeReturn.rule.unit || 'days'}`
                    : 'No matching rule'}
                </div>
                <div className="mt-1 text-[11px] font-mono text-slate-500">
                  Rule: {revisionComparison.beforeReturn.rule?.rule_id ?? '—'} · eff{' '}
                  {revisionComparison.beforeReturn.rule?.effective_from ?? '—'}
                </div>
              </div>

              <div className="border border-slate-200 rounded-lg p-4">
                <div className="text-xs text-slate-500">
                  On {afterTestDate} ({testChannel})
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-slate-900">
                  {revisionComparison.afterReturn.rule
                    ? `${revisionComparison.afterReturn.value ?? '—'} ${revisionComparison.afterReturn.rule.unit || 'days'}`
                    : 'No matching rule'}
                </div>
                <div className="mt-1 text-[11px] font-mono text-slate-500">
                  Rule: {revisionComparison.afterReturn.rule?.rule_id ?? '—'} · eff{' '}
                  {revisionComparison.afterReturn.rule?.effective_from ?? '—'}
                </div>
              </div>

              <div className="border border-slate-200 rounded-lg p-4">
                <div className="text-xs text-slate-500">
                  Selected Order ({dateBasis})
                </div>
                {revisionComparison.selectedOrder ? (
                  <>
                    <div className="mt-1 font-mono text-lg font-semibold text-slate-900">
                      {revisionComparison.orderReturn?.rule
                        ? `${revisionComparison.orderReturn.value ?? '—'} ${revisionComparison.orderReturn.rule.unit || 'days'}`
                        : 'No matching rule'}
                    </div>
                    <div className="mt-1 text-[11px] font-mono text-slate-500">
                      {revisionComparison.selectedOrder.order_id} · ord{' '}
                      {revisionComparison.selectedOrder.order_date} · del{' '}
                      {revisionComparison.selectedOrder.delivery_date || 'pending'} ·{' '}
                      {revisionComparison.orderReturn?.rule?.rule_id ?? '—'}
                    </div>
                  </>
                ) : (
                  <div className="mt-1 text-xs text-slate-500">Select an order above.</div>
                )}
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
